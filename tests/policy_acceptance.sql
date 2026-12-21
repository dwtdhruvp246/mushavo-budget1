-- Controls 5, 10–24, 31, 58–59, 61–63, 72–76, 79–80, 94, 98–100, 104,
-- 107–108, 112–113, 119. Isolated users only, with no outgoing messages.
begin;
set constraints all immediate;
set local plpgsql.check_asserts=on;
create function pg_temp.k(n integer) returns uuid language sql immutable as $$
  select ('75000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
create function pg_temp.sign_in(n integer,assurance text default 'aal1',sid integer default null)
returns void language sql as $$
  select set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.k(n),
    'session_id',pg_temp.k(coalesce(sid,n+10)),'aal',assurance)::text,true)
$$;
create function pg_temp.denied() returns void language plpgsql as $$
begin
  begin perform public.policy_acceptance_status(); raise exception 'Unauthorized policy read';
  exception when insufficient_privilege then null; end;
  begin perform public.accept_policies('2026-12-21.2','2026-12-21.3'); raise exception 'Unauthorized agreement';
  exception when insufficient_privilege then null; end;
end $$;

do $$declare endpoint regprocedure; client text;
begin
  assert (select relrowsecurity from pg_class where oid='mushavo_internal.policy_acceptances'::regclass);
  foreach client in array array['anon','authenticated','service_role'] loop
    assert not has_table_privilege(client,'mushavo_internal.policy_acceptances','select,insert,update,delete,truncate');
  end loop;
  foreach endpoint in array array['public.policy_acceptance_status()'::regprocedure,
      'public.accept_policies(text,text)'::regprocedure,'mushavo_internal.policy_acceptance_status()'::regprocedure,
      'mushavo_internal.accept_policies(text,text)'::regprocedure] loop
    assert not has_function_privilege('anon',endpoint,'execute');
    assert not has_function_privilege('service_role',endpoint,'execute');
    assert has_function_privilege('authenticated',endpoint,'execute');
    assert (select prosecdef=(pronamespace='mushavo_internal'::regnamespace) from pg_proc where oid=endpoint);
  end loop;
end $$;

insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data)
  select pg_temp.k(n),'policies-'||n||'@example.invalid',now(),
    case when n in (3,4) then '{"staff_only":true}'::jsonb else '{}'::jsonb end
    from generate_series(1,5) n;
insert into auth.sessions(id,user_id,created_at)
  select pg_temp.k(n+10),pg_temp.k(n),now() from generate_series(1,5) n;
insert into public.staff(user_id,role) values(pg_temp.k(3),'Finance'),(pg_temp.k(5),'Support');
insert into auth.mfa_factors(user_id,id,factor_type,status,created_at,updated_at)
  select pg_temp.k(n),gen_random_uuid(),'totp','verified',now(),now() from (values(3),(5)) t(n);
-- The prior version must never imply agreement to the current pair.
insert into mushavo_internal.policy_acceptances(user_id,terms_version,privacy_version,accepted_at)
  values(pg_temp.k(1),'2026-12-21.1','2026-12-21.2',now()-interval '5 minutes'),
        (pg_temp.k(4),'2026-12-21.1','2026-12-21.2',now()-interval '5 minutes');
set local role anon;
select pg_temp.denied();
set local role authenticated;
select pg_temp.sign_in(1);
do $$declare a jsonb; bad record;
begin
  assert public.policy_acceptance_status()=jsonb_build_object('user_id',pg_temp.k(1),
    'terms_version','2026-12-21.2','privacy_version','2026-12-21.3','accepted_at',null);
  for bad in select * from (values
    (null,'2026-12-21.3'),('2026-12-21.2',null),('2026-12-21.1','2026-12-21.3'),
    ('2026-12-21.2','future-privacy'),('',''),('2026-12-21.2','2026-12-21.3 ')) t(terms,privacy)
  loop
    begin perform public.accept_policies(bad.terms,bad.privacy); raise exception 'Unexpected version accepted';
    exception when invalid_parameter_value then null; end;
  end loop;
  assert public.policy_acceptance_status()->>'accepted_at' is null;
  a:=public.accept_policies('2026-12-21.2','2026-12-21.3');
  assert a->>'user_id'=pg_temp.k(1)::text;
  assert (a->>'accepted_at')::timestamptz between now() and clock_timestamp();
  assert public.policy_acceptance_status()=a;
  assert public.accept_policies('2026-12-21.2','2026-12-21.3')=a;
  begin perform public.accept_policies('future','2026-12-21.3'); raise exception 'Stale retry accepted';
  exception when invalid_parameter_value then null; end;
end $$;
select pg_temp.sign_in(2);
do $$begin
  assert public.policy_acceptance_status()->>'accepted_at' is null;
  assert public.policy_acceptance_status()->>'user_id'=pg_temp.k(2)::text;
end $$;
select pg_temp.sign_in(2,'aal1',11);
select pg_temp.denied();
select pg_temp.sign_in(4);
select pg_temp.denied();

-- Both staff-only and dual-role sessions require verification, even if a
-- stale bearer token can still access unrelated customer endpoints.
do $$declare who int; route text;
begin
  foreach who in array array[3,5] loop
    perform pg_temp.sign_in(who);
    perform pg_temp.denied();
    foreach route in array array['/rpc/policy_acceptance_status','/rpc/accept_policies'] loop
      perform set_config('request.path',route,true);
      begin perform public.check_app_request(); raise exception 'Missing MFA gate';
      exception when sqlstate 'PT403' then null; end;
    end loop;
    perform pg_temp.sign_in(who,'aal2');
    perform public.check_app_request();
    assert public.accept_policies('2026-12-21.2','2026-12-21.3')->>'user_id'=pg_temp.k(who)::text;
    perform set_config('request.path','/rpc/policy_acceptance_status',true);
    perform public.check_app_request();
    assert public.policy_acceptance_status()->>'accepted_at' is not null;
  end loop;
end $$;
reset role;
delete from auth.sessions where id=pg_temp.k(11);
update auth.sessions set not_after=now()-interval '1 minute' where id=pg_temp.k(12);
delete from auth.users where id=pg_temp.k(4);
set local role authenticated;
select pg_temp.sign_in(1);
select pg_temp.denied();
select pg_temp.sign_in(2);
select pg_temp.denied();
reset role;
do $$begin
  assert (select count(*)=2 from mushavo_internal.policy_acceptances where user_id=pg_temp.k(1));
  assert exists(select from mushavo_internal.policy_acceptances where user_id=pg_temp.k(1)
    and terms_version='2026-12-21.1' and accepted_at=now()-interval '5 minutes');
  assert not exists(select from mushavo_internal.policy_acceptances where user_id in (pg_temp.k(2),pg_temp.k(4)));
end $$;
rollback;

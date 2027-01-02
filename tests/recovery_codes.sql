-- Controls 10–24, 58–59, 79–80, 119. Disposable backend only, after
-- separated signup. All mailbox values are fictional. Delivery stays off.
begin;
do $access$
begin
  if has_function_privilege('anon','public.password_recovery_key()','execute')
    or has_function_privilege('authenticated','public.password_recovery_key()','execute')
    or has_function_privilege('authenticated','mushavo_internal.password_recovery_key()','execute')
    or not has_function_privilege('service_role','public.password_recovery_key()','execute')
    or length(coalesce(public.password_recovery_key(),''))<>64 then
    raise exception 'Invalid access to recovery key';
  end if;
end $access$;
select mushavo_internal.activate_account_separation();
set local plpgsql.check_asserts=on;
set constraints all immediate;
do $$begin
  assert mushavo_internal.separated(), 'Simulate separated accounts first';
  assert not exists(select from mushavo_internal.notice_mail_config where enabled_at is not null);
  assert not has_function_privilege('authenticated','public.password_challenge(text,text,text,text)','execute');
  assert not has_function_privilege('anon','public.password_challenge(text,text,text,text)','execute');
  assert not has_function_privilege('authenticated','mushavo_internal.password_challenge(text,text,text,text)','execute');
  assert not has_table_privilege('authenticated','mushavo_internal.password_challenges','select,insert,update,delete');
  assert not has_table_privilege('service_role','mushavo_internal.password_challenges','select,insert,update,delete');
  assert has_function_privilege('service_role','public.password_challenge(text,text,text,text)','execute');
end $$;
create function pg_temp.rc(n integer) returns uuid language sql immutable as $$
  select ('127e0000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
insert into auth.users(id,email,email_confirmed_at,confirmation_sent_at,raw_app_meta_data,raw_user_meta_data)
 select pg_temp.rc(n),'rc-'||n||'@example.invalid',case when n<>3 then now() end,now()-interval '1 minute',
 case when n=4 then '{"provider":"email","staff_only":true}'::jsonb
 else '{"provider":"email"}'::jsonb end,
 case when n=2 then '{"business_signup":"join"}'::jsonb else '{}'::jsonb end
 from generate_series(1,5) n;
insert into public.staff(user_id,role) values(pg_temp.rc(4),'Super Admin');
insert into auth.sessions(id,user_id,created_at)
 select pg_temp.rc(n+100),pg_temp.rc(n),now()-interval '30 minutes' from generate_series(1,5) n;

-- A helper runs as the current caller, never as a more privileged role.
create function pg_temp.step(op text,n integer,proof text,ticket text default null)
returns jsonb language sql security invoker as $$
 select public.password_challenge(op,'rc-'||n||'@example.invalid',repeat(proof,64),repeat(ticket,64))
$$;
set local role service_role;
do $$begin
  assert pg_temp.step('request',3,'a') is null; -- unconfirmed
  assert pg_temp.step('request',4,'a') is null; -- staff only
  assert pg_temp.step('request',9,'a') is null; -- no account
  assert pg_temp.step('request',1,'a') is not null;
  assert pg_temp.step('request',2,'b') is not null;
  assert pg_temp.step('request',1,'c') is null; -- cooldown
  assert pg_temp.step('consume',1,'a') is null; -- a code never authorizes a password directly
  for n in 1..5 loop
    assert pg_temp.step('verify',1,'f','c') is null;
  end loop;
  assert pg_temp.step('verify',1,'a','c') is null;
  assert pg_temp.step('verify',2,'b','d')='{"verified":true}'::jsonb;
  assert pg_temp.step('verify',2,'b','e') is null;
  assert pg_temp.step('consume',1,'d') is null;
end $$;
reset role;
do $$begin
  assert (select failures=5 and code_mac is null and grant_mac is null from mushavo_internal.password_challenges where user_id=pg_temp.rc(1));
  assert (select code_mac is null and grant_mac is not null from mushavo_internal.password_challenges where user_id=pg_temp.rc(2));
end $$;
update mushavo_internal.password_challenges set sent_at=now()-interval '61 seconds';
set local role service_role;
do $$begin
  assert pg_temp.step('request',1,'b') is not null;
  assert pg_temp.step('request',2,'e') is not null;
  assert pg_temp.step('consume',2,'d') is null; -- resend replaced the grant
  assert pg_temp.step('verify',2,'b','f') is null;
  assert pg_temp.step('verify',2,'e','f') is not null;
  assert (pg_temp.step('consume',2,'f')->>'id')::uuid=pg_temp.rc(2);
  assert pg_temp.step('consume',2,'f') is null;
end $$;
reset role;
-- Simulate the Auth service's successful password write on this fixture.
update auth.users set encrypted_password='changed-for-rollback-only' where id=pg_temp.rc(2);
do $$begin
  assert (select reset_at is not null and grant_mac is null from mushavo_internal.password_challenges where user_id=pg_temp.rc(2));
end $$;
update mushavo_internal.password_challenges set expires_at=now()-interval '1 second',sent_at=now()-interval '61 seconds'
  where user_id=pg_temp.rc(1);
do $$begin
  assert pg_temp.step('verify',1,'b','f') is null;
  assert pg_temp.step('request',1,'a') is not null;
  assert pg_temp.step('verify',1,'a','c') is not null;
  update mushavo_internal.password_challenges set expires_at=now()-interval '1 second' where user_id=pg_temp.rc(1);
  assert pg_temp.step('consume',1,'c') is null;
  update mushavo_internal.password_challenges set requests=5,sent_at=now()-interval '61 seconds' where user_id=pg_temp.rc(1);
  assert pg_temp.step('request',1,'e') is null;
  assert pg_temp.step('request',5,'b') is not null;
  update auth.users set email='new-fixture@example.invalid' where id=pg_temp.rc(5);
  assert (select code_mac is null from mushavo_internal.password_challenges where user_id=pg_temp.rc(5));
end $$;

create function pg_temp.rc_login(n integer,s integer) returns void language sql as $$
 select set_config('request.jwt.claim.sub',pg_temp.rc(n)::text,true);
 select set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.rc(n),'role','authenticated',
 'email','rc-'||n||'@example.invalid','session_id',pg_temp.rc(s),'aal','aal1')::text,true)
$$;
insert into auth.sessions(id,user_id,created_at) values(pg_temp.rc(202),pg_temp.rc(2),clock_timestamp()+interval '1 second');
set local role authenticated;
select pg_temp.rc_login(1,101);
select public.check_app_request(); -- independent login stays active
select pg_temp.rc_login(2,102);
do $$begin
  perform public.check_app_request();
  raise exception 'Old login accepted after recovery';
exception when sqlstate 'PT401' then null;
end $$;
select pg_temp.rc_login(2,202);
select public.check_app_request();
reset role;
rollback;

-- Controls 10–24, 58–59, 79–80, 119. The pre-request hook only enforces
-- its route checks under the actual authenticated role. All data rolls back.
begin;
set local plpgsql.check_asserts=on;
set constraints all immediate;
create or replace function mushavo_internal.dispatch_reminder_worker() returns void
language plpgsql security invoker set search_path='' as $$begin return; end$$;
create function pg_temp.ca(n integer) returns uuid language sql immutable as $$
  select ('98050000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
create function pg_temp.ca_login(n integer,assurance text) returns void language plpgsql as $$
begin
  perform set_config('request.path','/rpc/closure_admin',true);
  perform set_config('request.jwt.claim.sub',pg_temp.ca(n)::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object(
    'sub',pg_temp.ca(n),'aal',assurance,'role','authenticated','session_id',pg_temp.ca(n+100))::text,true);
end$$;
insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data)
  select pg_temp.ca(n),'closure-role-'||n||'@example.invalid',now(),
    case when n<=3 then '{"staff_only":true}'::jsonb else '{}'::jsonb end from generate_series(1,5) n;
insert into auth.sessions(id,user_id,created_at)
  select pg_temp.ca(n+100),pg_temp.ca(n),now() from generate_series(1,5) n;
insert into public.staff(user_id,role)
  values(pg_temp.ca(1),'Support'),(pg_temp.ca(2),'Super Admin'),
        (pg_temp.ca(3),'Finance'),(pg_temp.ca(4),'Support');
insert into auth.mfa_factors(user_id,id,factor_type,status,created_at,updated_at)
  select pg_temp.ca(n),gen_random_uuid(),'totp','verified',now(),now() from generate_series(1,4) n;
insert into mushavo_internal.closures(id,user_id,kind,status,workspace_name)
  values(pg_temp.ca(6),pg_temp.ca(5),'account','Cancelled','Private test workspace');

set local role authenticated;
do $test$
declare n integer; report jsonb; problem text;
begin
  assert current_user='authenticated';
  assert not has_function_privilege('anon','public.closure_admin()','execute');
  for n in 1..2 loop
    perform pg_temp.ca_login(n,'aal2');
    assert (public.app_access()->>'customer')::boolean is false,'Fixture unexpectedly has customer access';
    assert public.app_access()->>'staff_role' in ('Support','Super Admin');
    perform public.check_app_request();
    report:=public.closure_admin();
    assert report @> jsonb_build_array(jsonb_build_object('id',pg_temp.ca(6),'status','Cancelled'));
    assert report::text not like '%Private test workspace%';
    perform set_config('request.path','/rpc/closure_export',true);
    begin
      perform public.check_app_request();
      assert false,'The staff route was broadened to the customer export';
    exception when sqlstate 'PT403' then null; end;
  end loop;

  -- A dual-role user would bypass the general staff-only route restriction.
  -- This case proves the independent MFA list was extended too.
  foreach n in array array[1,4] loop
    perform pg_temp.ca_login(n,'aal1');
    assert (public.app_access()->>'customer')::boolean=(n=4);
    assert (public.app_access()->>'staff_mfa_required')::boolean;
    begin
      perform public.check_app_request();
      assert false,'A second factor should be required before reading staff requests';
    exception when sqlstate 'PT403' then
      get stacked diagnostics problem=pg_exception_detail;
      assert problem='staff_mfa_required';
    end;
    begin
      perform public.closure_admin();
      assert false,'Unverified staff received the report';
    exception when insufficient_privilege then null; end;
  end loop;
  -- Both roles have ordinary API access but neither can read this report.
  foreach n in array array[3,5] loop
    perform pg_temp.ca_login(n,'aal2');
    perform public.check_app_request();
    begin
      perform public.closure_admin();
      assert false,'Finance or a customer saw administrative deletion requests';
    exception when insufficient_privilege then null; end;
  end loop;
end $test$;
rollback;

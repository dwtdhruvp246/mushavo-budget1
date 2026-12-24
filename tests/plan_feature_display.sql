-- Controls 10–28, 36, 44–47, 51–52, 58–59, 61–63, 79–80, 83–84, 113, 119.
-- Isolated staff, customers, plans and exact quotes. Leave the catalogue intact.
begin;
set local plpgsql.check_asserts=on;
set constraints all immediate;
create function pg_temp.pf(n integer) returns uuid language sql immutable as $$
  select ('10100000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
create function pg_temp.pf_login(n integer,assurance text default 'aal2') returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub',pg_temp.pf(n)::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object(
    'sub',pg_temp.pf(n),'aal',assurance,'role','authenticated','session_id',pg_temp.pf(n+100))::text,true);
end $$;
create function pg_temp.pf_denied() returns void language plpgsql as $$
begin
  begin
    perform public.staff_plan_features();
    assert false,'A restricted session received hidden features';
  exception when insufficient_privilege then null; end;
  begin
    perform public.save_plan_features('Free',0,'[]');
    assert false,'A restricted session changed a plan';
  exception when insufficient_privilege then null; end;
end $$;
do $$
declare client text; endpoint regprocedure;
begin
  assert (select relrowsecurity from pg_class where oid='mushavo_internal.plan_feature_display'::regclass);
  assert not exists(select from mushavo_internal.plan_feature_display);
  foreach client in array array['anon','authenticated','service_role'] loop
    assert not has_table_privilege(client,'mushavo_internal.plan_feature_display','select,insert,update,delete,truncate');
    assert not has_function_privilege(client,'mushavo_internal.plan_display_fields(text)','execute');
  end loop;
  foreach endpoint in array array['public.staff_plan_features()'::regprocedure,
      'public.save_plan_features(text,integer,jsonb)'::regprocedure,
      'mushavo_internal.staff_plan_features()'::regprocedure,
      'mushavo_internal.save_plan_features(text,integer,jsonb)'::regprocedure] loop
    assert not has_function_privilege('anon',endpoint,'execute');
    assert not has_function_privilege('service_role',endpoint,'execute');
    assert has_function_privilege('authenticated',endpoint,'execute');
    assert (select prosecdef=(pronamespace='mushavo_internal'::regnamespace) from pg_proc where oid=endpoint);
  end loop;
end $$;

insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data)
  select pg_temp.pf(n),'plan-role-'||n||'@example.invalid',now(),
    case when n<=3 then '{"staff_only":true}'::jsonb else '{}'::jsonb end from generate_series(1,6) n;
insert into auth.sessions(id,user_id,created_at)
  select pg_temp.pf(n+100),pg_temp.pf(n),now() from generate_series(1,6) n;
insert into public.staff(user_id,role) values
  (pg_temp.pf(1),'Super Admin'),(pg_temp.pf(2),'Finance'),(pg_temp.pf(3),'Support'),(pg_temp.pf(4),'Super Admin');
insert into auth.mfa_factors(user_id,id,factor_type,status,created_at,updated_at)
  select pg_temp.pf(n),gen_random_uuid(),'totp','verified',now(),now() from generate_series(1,4) n;
insert into public.prices(id,plan,cycle,currency,amount,included_seats,active)
  values (pg_temp.pf(10),'Personal','Annual','KWD',123.456,1,true),
         (pg_temp.pf(11),'Personal','Monthly','KWD',3.123,1,false);
create temporary table pf_catalog on commit drop as select * from public.billing_catalog;
create temporary table pf_prices on commit drop as select * from public.prices;

set local role authenticated;
do $test$
declare
  n integer;
  endpoint text;
  before_edit jsonb;
  after_edit jsonb;
  settings jsonb;
  bad jsonb;
  space_id uuid;
  quote_before jsonb;
  features constant jsonb:='[
    {"label":"  Private reports  ","scope":"  Per member  ","available":true,"visible":true},
    {"label":"Draft only","scope":"Hidden note","available":true,"visible":false},
    {"label":"Export & print","scope":"","available":false,"visible":true}
  ]';
  shown constant jsonb:='[
    {"label":"Private reports","scope":"Per member","available":true,"visible":true},
    {"label":"Export & print","scope":"","available":false,"visible":true}
  ]';
begin
  -- Staff-only and dual access must both pass the MFA check before either RPC.
  foreach n in array array[1,4] loop
    perform pg_temp.pf_login(n,'aal1');
    assert (public.app_access()->>'customer')::boolean=(n=4);
    foreach endpoint in array array['/rpc/staff_plan_features','/rpc/save_plan_features'] loop
      perform set_config('request.path',endpoint,true);
      begin
        perform public.check_app_request();
        assert false,'An unverified session bypassed the MFA route check';
      exception when sqlstate 'PT403' then null; end;
    end loop;
    perform pg_temp.pf_denied();
  end loop;
  foreach n in array array[2,3,5] loop
    perform pg_temp.pf_login(n);
    perform pg_temp.pf_denied();
  end loop;
  perform pg_temp.pf_login(5);
  select id into strict space_id from public.workspaces where owner_id=auth.uid() and kind='Personal';
  quote_before:=public.billing_quote(space_id,pg_temp.pf(10),'renew',1,null);
  assert (quote_before->>'amount')::numeric=123.456;
  before_edit:=public.public_plan_comparison();
  assert not exists(select from jsonb_array_elements(before_edit->'plans') x where x?'display_features');

  perform pg_temp.pf_login(1);
  perform set_config('request.path','/rpc/staff_plan_features',true);
  perform public.check_app_request();
  settings:=public.staff_plan_features();
  assert jsonb_array_length(settings->'plans')=4 and settings->'prices'=before_edit->'prices';
  assert settings#>>'{plans,1,revision}'='0' and settings#>'{plans,1,display_features}'='null'::jsonb;
  assert settings::text not like '%'||pg_temp.pf(11)::text||'%';
  perform set_config('request.path','/rpc/save_plan_features',true);
  perform public.check_app_request();
  for bad in select invalid from (values
      ('{}'::jsonb),('[{}]'::jsonb),('[null]'::jsonb),('["bad"]'::jsonb),
      (jsonb_build_array((features->0)-'available')),
      (jsonb_build_array((features->0)||'{"visible":"false"}'::jsonb)),
      (jsonb_build_array((features->0)||'{"label":"  "}'::jsonb)),
      (jsonb_build_array((features->0)||'{"label":"<b>bad</b>"}'::jsonb)),
      (jsonb_build_array((features->0)||jsonb_build_object('scope',E'a\nb'))),
      (jsonb_build_array((features->0)||jsonb_build_object('label',repeat('a',101)))),
      (jsonb_build_array((features->0)||jsonb_build_object('scope',repeat('a',161)))),
      (jsonb_build_array((features->0)||'{"amount":"199.99"}'::jsonb)),
      (features||jsonb_build_array((features->1)||'{"label":" dRAFT ONLY "}'::jsonb)),
      ((select jsonb_agg((features->0)||jsonb_build_object('label',s::text)) from generate_series(1,41) s))
    ) cases(invalid)
  loop
    begin
      perform public.save_plan_features('Free',0,bad);
      assert false,'Malformed feature rows were accepted';
    exception when invalid_parameter_value then null; end;
  end loop;
  begin
    perform public.save_plan_features('No such plan',0,features);
    assert false,'Invalid plan was accepted';
  exception when invalid_parameter_value then null; end;
  settings:=public.save_plan_features('Personal',0,features);
  assert settings#>>'{plans,1,revision}'='1' and settings#>>'{plans,1,display_features,1,scope}'='Hidden note';
  assert public.staff_plan_features()=settings;
  assert public.staff_price_detail(pg_temp.pf(10))#>'{catalog,display_features}'=shown;
  assert public.staff_price_detail(pg_temp.pf(11))->'catalog'='null'::jsonb;
  begin
    perform public.save_plan_features('Personal',0,'[]');
    assert false,'Duplicate first save overwrote a current revision';
  exception when serialization_failure then null; end;

  foreach n in array array[5,6] loop
    perform pg_temp.pf_login(n);
    select id into strict space_id from public.workspaces where owner_id=auth.uid() and kind='Personal';
    assert public.billing_quote(space_id,pg_temp.pf(10),'renew',1,null)->>'amount'=quote_before->>'amount';
    assert public.billing_summary(space_id)#>'{catalog,1,display_features}'=shown;
    assert public.billing_summary(space_id)::text not like '%Hidden note%';
    perform pg_temp.pf_denied();
  end loop;
  after_edit:=public.public_plan_comparison();
  assert after_edit#>'{plans,1,display_features}'=shown;
  assert (after_edit #- '{plans,1,display_features}')=before_edit;
end $test$;

reset role;
set local role anon;
select pg_temp.pf_denied();
do $$declare snapshot jsonb:=public.public_plan_comparison();
begin
  assert jsonb_array_length(snapshot#>'{plans,1,display_features}')=2;
  assert snapshot::text not like '%Draft only%' and snapshot::text not like '%Hidden note%';
  assert snapshot::text not like '%changed_by%' and snapshot::text not like '%revision%';
end $$;
reset role;
set local role authenticated;
do $$
declare settings jsonb;
begin
  perform pg_temp.pf_login(4);
  settings:=public.save_plan_features('Personal',1,'[]');
  assert settings#>>'{plans,1,revision}'='2' and settings#>'{plans,1,display_features}'='[]'::jsonb;
  assert public.public_plan_comparison()#>'{plans,1,display_features}'='[]'::jsonb;
  settings:=public.save_plan_features('Free',0,'[{"label":"Hidden","scope":"","available":false,"visible":false}]');
  assert public.public_plan_comparison()#>'{plans,0,display_features}'='[]'::jsonb;
  assert settings#>>'{plans,1,revision}'='2' and settings#>>'{plans,0,revision}'='1';
  settings:=public.save_plan_features('Personal',2,null);
  assert settings#>>'{plans,1,revision}'='3' and settings#>'{plans,1,display_features}'='null'::jsonb;
  assert not ((public.public_plan_comparison()#>'{plans,1}')?'display_features');
  -- Overrides are scoped by plan, including plans without any active price.
  perform public.save_plan_features('Family',0,'[{"label":"First","scope":"","available":true,"visible":true}]');
  perform public.save_plan_features('Business',0,'[{"label":"Team rules","scope":"","available":false,"visible":true}]');
  settings:=public.save_plan_features('Family',1,'[{"label":"Second","scope":"","available":true,"visible":true}]');
  assert settings#>>'{plans,2,revision}'='2' and settings#>>'{plans,3,revision}'='1';
  assert public.public_plan_comparison()#>>'{plans,2,display_features,0,label}'='Second';
  assert public.public_plan_comparison()#>>'{plans,3,display_features,0,label}'='Team rules';
  assert public.public_plan_comparison()#>'{plans,0,display_features}'='[]'::jsonb;
  begin
    perform public.save_plan_features('Personal',1,'[]');
    assert false,'Stale edit overwrote restored defaults';
  exception when serialization_failure then null; end;
end $$;
reset role;
update public.staff set role='Finance' where user_id=pg_temp.pf(4);
set local role authenticated;
select pg_temp.pf_denied();
reset role;
do $$begin
  assert (select count(*) from mushavo_internal.plan_feature_display)=4;
  assert not exists(select from mushavo_internal.plan_feature_display where changed_by<>pg_temp.pf(4));
  assert (select jsonb_agg(c order by plan) from public.billing_catalog c)=
         (select jsonb_agg(c order by plan) from pf_catalog c);
  assert (select jsonb_agg(p order by id) from public.prices p)=(select jsonb_agg(p order by id) from pf_prices p);
end $$;
rollback;

-- Isolated company editor. Controls 10–24, 36, 38–40, 51–52, 58–60, 79–80,
-- 83–84, 90–92, 97, 113 and 119. No delivery, no persistent customer records.
begin;
set constraints all immediate;
set local plpgsql.check_asserts=on;
create or replace function mushavo_internal.dispatch_reminder_worker() returns void
language plpgsql security invoker set search_path='' as $$begin return; end$$;
create function pg_temp.cs_id(n integer) returns uuid language sql immutable as $$
  select ('105a0000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
create function pg_temp.cs_login(n integer) returns void language sql as $$
  select set_config('request.jwt.claim.sub',pg_temp.cs_id(n)::text,true)
$$;
create function pg_temp.cs_snapshot(company uuid) returns jsonb language sql stable security invoker as $$
  select jsonb_build_object('name',w.name,'currency',w.currency,'additional_currencies',w.additional_currencies,
    'business_preferences',w.business_preferences,'draft',coalesce(s.draft,'{}'::jsonb),'draft_version',s.draft_version)
  from public.workspaces w left join public.business_setup s on s.workspace_id=w.id where w.id=company
$$;
insert into auth.users(id,email)
  select pg_temp.cs_id(n),'settings-'||n||'@example.invalid' from generate_series(1,5) n;
insert into public.workspaces(id,owner_id,kind,name,plan,currency,paid_through,seats,business_setup_complete,suspended)
  select pg_temp.cs_id(n),pg_temp.cs_id(boss),'Business','Test company '||n,'Business','USD',
         now()+case when n=13 then interval '-1 day' else interval '1 year' end,9,n<>12,n=14
    from (values (10,1),(11,5),(12,1),(13,1),(14,1)) w(n,boss);
insert into public.members(workspace_id,user_id,role)
  select pg_temp.cs_id(10),pg_temp.cs_id(id),designation from (values(2,'Reviewer'),(3,'Member'),(4,'Viewer')) m(id,designation);
do $$
declare endpoint regprocedure;
begin
  foreach endpoint in array array['public.save_company_settings(uuid,jsonb,jsonb)'::regprocedure,
      'mushavo_internal.save_company_settings(uuid,jsonb,jsonb)'::regprocedure] loop
    assert not has_function_privilege('anon',endpoint,'execute');
    assert not has_function_privilege('service_role',endpoint,'execute');
    assert has_function_privilege('authenticated',endpoint,'execute');
    assert (select prosecdef=(pronamespace='mushavo_internal'::regnamespace) from pg_proc where oid=endpoint);
  end loop;
end$$;
set local role authenticated;
do $$
declare
  w uuid:=pg_temp.cs_id(10); bank uuid:=gen_random_uuid(); opening uuid:=gen_random_uuid();
  original jsonb; reviewed jsonb; stale jsonb; saved jsonb; invalid jsonb; history jsonb;
  first_record jsonb:='{"draft_type":"Supplier bill","draft_title":"Unposted paper","draft_date":"2024-01-03",
                        "draft_currency":"ZAR","draft_amount":"91.40"}';
  posting_id uuid; financials jsonb;
begin
  perform pg_temp.cs_login(1);
  original:=pg_temp.cs_snapshot(w);
  -- Reviewer, Member, Viewer and unrelated owner cannot save even with an exact copy.
  for n in 2..5 loop
    perform pg_temp.cs_login(n);
    begin
      perform public.save_company_settings(w,original,'{"name":"Forbidden"}');
      assert false,'Only the authenticated owner may edit company settings';
    exception when insufficient_privilege then null; end;
  end loop;
  perform pg_temp.cs_login(1);
  for n in 11..14 loop
    begin
      perform public.save_company_settings(pg_temp.cs_id(n),original,'{"name":"Forbidden"}');
      assert false,'Foreign, incomplete, expired or suspended workspace accepted';
    exception when insufficient_privilege then null; end;
  end loop;
  assert pg_temp.cs_snapshot(w)=original;
  -- Established company without a setup row. No wizard replay or loss of other fields.
  perform public.save_company_settings(w,original,'{"name":"Paper shop","currency":"USD","enabled":"ZAR,EUR",
      "timezone":"Africa/Harare","year_start":"7","period_start":"1","categories":"Sale, Supplies","tags":"Store"}');
  reviewed:=pg_temp.cs_snapshot(w);
  assert reviewed->>'name'='Paper shop' and reviewed->'additional_currencies'='["ZAR","EUR"]'::jsonb;
  assert reviewed#>>'{business_preferences,year_start}'='7' and reviewed#>>'{draft,tags}'='Store';
  begin
    perform public.save_company_settings(w,original,'{"name":"Outdated"}');
    assert false,'Stale second tab accepted';
  exception when sqlstate 'MB409' then null; end;
  begin
    perform public.save_company_settings(w,null,'{"name":"No review"}');
    assert false,'Missing review accepted';
  exception when sqlstate 'MB409' then null; end;
  for invalid in select value from jsonb_array_elements('[
      {},null,[],{"name":"X"},{"owner_id":"other"},{"draft_title":"Overwrite"},{"tags":false},
      {"categories":["New"]},{"year_start":"13"},{"period_start":"0"},{"period_start":"29"},
      {"tags":"Test, test"},{"categories":"One,,Two"},{"timezone":"Not/AZone"},
      {"currency":"XYZ","enabled":""},{"currency":"USD"},{"enabled":"ZAR"},
      {"currency":"USD","enabled":"ZAR,USD"},{"currency":"USD","enabled":"EUR,EUR"},
      {"currency":"USD","enabled":"XYZ"}]'::jsonb)
      union all select jsonb_build_object('categories',repeat('x',1001))
  loop
    begin
      perform public.save_company_settings(w,reviewed,invalid);
      assert false,'Invalid settings accepted';
    exception when raise_exception then null; end;
  end loop;
  assert pg_temp.cs_snapshot(w)=reviewed;
  perform public.business_opening_action(w,opening,'save',jsonb_build_object(
    'version',null,'date','2024-01-01','assignments','[]'::jsonb,'accounts',jsonb_build_array(
      jsonb_build_object('id',bank,'name','Bank','kind','Current','currency','USD','opening','500','reference','Statement','verified',true))));
  perform public.business_opening_action(w,gen_random_uuid(),'activate',jsonb_build_object('version',opening,'confirmed',true));
  perform public.business_record(w,gen_random_uuid(),'Income received',jsonb_build_object('title','Sale',
    'party','Customer','amount','80.20','currency','USD','date','2024-01-03','source','Bank transfer','account',bank));
  insert into public.budgets(workspace_id,month,currency,amount) values(w,'2026-11-01','USD',300);
  financials:=public.business_book(w);
  -- An older app saved a draft without finishing it. Nothing pending should be applied in the background.
  perform public.save_business_setup(w,3,first_record||'{"name":"Draft name","tags":"Pending project"}'::jsonb,false);
  stale:=pg_temp.cs_snapshot(w);
  posting_id:=(stale->>'draft_version')::uuid;
  assert posting_id is not null;
  begin
    perform public.save_company_settings(w,reviewed,'{"tags":"Outdated"}');
    assert false,'Stale draft accepted';
  exception when sqlstate 'MB409' then null; end;
  begin
    perform public.save_company_settings(w,stale,'{"currency":"EUR","enabled":"USD"}');
    assert false,'Pending draft currency removed';
  exception when raise_exception then assert sqlerrm like 'Keep the saved draft currency%'; end;
  begin
    perform public.save_company_settings(w,stale,'{"currency":"EUR","enabled":"ZAR"}');
    assert false,'Active account currency removed';
  exception when raise_exception then assert sqlerrm like 'Keep the currency of each active account%'; end;
  assert pg_temp.cs_snapshot(w)=stale;
  perform public.save_company_settings(w,stale,'{"currency":"EUR","enabled":"USD,ZAR","period_start":"25","categories":""}');
  saved:=pg_temp.cs_snapshot(w);
  assert saved->>'name'='Paper shop' and saved#>>'{draft,name}'='Draft name';
  assert saved#>>'{business_preferences,tags}'='Store' and saved#>>'{draft,tags}'='Pending project';
  assert saved#>>'{business_preferences,categories}'='' and saved#>>'{draft,categories}'='';
  assert saved#>>'{business_preferences,period_start}'='25' and saved#>>'{draft,period_start}'='25';
  assert saved->>'currency'='EUR' and saved#>>'{draft,enabled}'='USD,ZAR';
  assert saved->'draft' @> first_record and (saved->>'draft_version')::uuid=posting_id;
  assert public.business_book(w)#>>'{setup,step}'='3';
  assert public.business_book(w)->'income'=financials->'income' and public.business_book(w)->'budgets'=financials->'budgets';
  assert public.business_book(w)#>'{cashbook,entries}'=financials#>'{cashbook,entries}';
  assert public.business_book(w)#>>'{cashbook,accounts,0,currency}'='USD'
    and (public.business_book(w)#>>'{cashbook,accounts,0,balance}')::numeric=580.20;
  history:=public.business_audit(w);
  assert exists(select from jsonb_array_elements(history) e where e->>'section'='Settings'
    and e->>'title'='Reporting currency' and e->>'before_value'='USD' and e->>'after_value'='EUR');
  assert history::text not like '%Unposted paper%' and history::text not like '%Pending project%';
  assert exists(select from jsonb_array_elements(public.business_notifications(w)->'items') e
    where e->>'kind'='reporting_currency' and e->>'tab'='Settings');
  perform public.save_company_settings(w,saved,'{"period_start":"25"}');
  assert jsonb_array_length(public.business_audit(w))=jsonb_array_length(history);
  perform public.save_company_settings(w,saved,'{"tags":"Workshop"}');
  assert pg_temp.cs_snapshot(w)#>>'{draft,tags}'='Workshop' and pg_temp.cs_snapshot(w)#>>'{draft,name}'='Draft name';
  -- New companies still complete the existing guided setup.
  w:=pg_temp.cs_id(12);
  perform public.save_business_setup(w,4,'{"name":"First setup","currency":"USD","timezone":"UTC","draft_title":"Legacy draft"}',true);
  reviewed:=pg_temp.cs_snapshot(w);
  assert reviewed->>'name'='First setup';
  begin
    perform public.save_company_settings(w,reviewed,'{"currency":"EUR","enabled":"USD"}');
    assert false,'Unlabelled legacy amount would silently change currency';
  exception when raise_exception then assert sqlerrm like 'Resolve the saved first record%'; end;
  begin
    perform public.save_company_settings(w,reviewed||jsonb_build_object('draft_version',gen_random_uuid()),'{"name":"Stale"}');
    assert false,'Mismatched posting ID was accepted';
  exception when sqlstate 'MB409' then null; end;
  assert pg_temp.cs_snapshot(w)=reviewed;
end$$;
rollback;

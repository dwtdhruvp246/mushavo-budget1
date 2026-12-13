-- Exercise the owner review through the ordinary authenticated commands.
begin;
set constraints all immediate;
do $$begin
  assert not has_function_privilege('anon','public.business_opening_action(uuid,uuid,text,jsonb)','execute');
  assert has_function_privilege('authenticated','public.business_opening_action(uuid,uuid,text,jsonb)','execute');
  assert not has_function_privilege('authenticated','mushavo_internal.business_account_action(uuid,uuid,text,jsonb)','execute');
  assert not has_function_privilege('authenticated','mushavo_internal.business_opening_sources(uuid,date)','execute');
  assert not has_table_privilege('authenticated','mushavo_internal.business_opening_drafts','SELECT,INSERT,UPDATE,DELETE');
  assert (select relrowsecurity from pg_class where oid='mushavo_internal.business_opening_drafts'::regclass);
end$$;
insert into auth.users(id,email)
  select ('da010000-0000-4000-8000-00000000000'||n)::uuid,'opening-'||n||'@example.invalid'
  from generate_series(1,5) n;
insert into public.workspaces(id,owner_id,kind,name,plan,paid_through,currency,additional_currencies,seats,business_setup_complete)
  select ('da020000-0000-4000-8000-00000000000'||n)::uuid,'da010000-0000-4000-8000-000000000001',
    'Business','Opening test '||n,'Business',now()+interval '1 year','USD',array['ZWG'],5,true
  from generate_series(1,2) n;
insert into public.members(workspace_id,user_id,role)
  select 'da020000-0000-4000-8000-000000000001'::uuid,('da010000-0000-4000-8000-00000000000'||n)::uuid,role
  from (values(2,'Reviewer'),(3,'Member'),(4,'Viewer')) t(n,role);

create function pg_temp.reject_opening(w uuid,op text,args jsonb,scenario text,cmd uuid default gen_random_uuid())
returns void language plpgsql as $$
begin
  begin
    -- A bad selection may be rejected immediately or on final confirmation.
    if op='review' then
      perform public.business_opening_action(w,cmd,'save',args);
      perform public.business_opening_action(w,gen_random_uuid(),'activate',jsonb_build_object('version',cmd,'confirmed',true));
    else
      perform public.business_opening_action(w,cmd,op,args);
    end if;
  exception when raise_exception or no_data_found or insufficient_privilege or check_violation or unique_violation then return;
  end;
  raise exception 'Unexpected success for %',scenario;
end$$;

set local role authenticated;
do $$
declare
  w uuid:='da020000-0000-4000-8000-000000000001'; other uuid:='da020000-0000-4000-8000-000000000002';
  boss uuid:='da010000-0000-4000-8000-000000000001';
  till uuid:=gen_random_uuid(); bank uuid:=gen_random_uuid(); wallet uuid:=gen_random_uuid();
  first_save uuid:=gen_random_uuid(); last_save uuid:=gen_random_uuid(); activation uuid:=gen_random_uuid();
  unfinished uuid:=gen_random_uuid(); discard_id uuid:=gen_random_uuid();
  receipt uuid:=gen_random_uuid(); outside uuid:=gen_random_uuid(); bill uuid:=gen_random_uuid();
  payment uuid:=gen_random_uuid(); late uuid:=gen_random_uuid(); reversed uuid:=gen_random_uuid();
  draft jsonb; ready jsonb; approve jsonb; income jsonb; paid jsonb; credit jsonb; debit jsonb;
  bk jsonb; entries jsonb; n int;
begin
  perform set_config('request.jwt.claim.sub',boss::text,true);
  draft:=jsonb_build_object('version',null,'date','2020-02-01','assignments','[]'::jsonb,'accounts',jsonb_build_array(
    jsonb_build_object('id',till,'name','Float','kind','Local cash box','currency','USD','opening','30','verified',false,'reference','Till count'),
    jsonb_build_object('id',bank,'name','Receipts','kind','Credit union','currency','USD','opening','0','verified',true,'reference','Statement'),
    jsonb_build_object('id',wallet,'name','Wallet','kind','Cooperative','currency','ZWG','opening','5','verified',true,'reference','Wallet check')));
  perform public.business_opening_action(w,unfinished,'save',jsonb_set(draft,'{accounts,0,opening}','""'));
  perform public.business_opening_action(w,discard_id,'discard',jsonb_build_object('version',unfinished));
  assert public.business_account_book(w)#>>'{opening_draft}' is null;
  perform public.business_opening_action(w,first_save,'save',draft);
  perform public.business_opening_action(w,first_save,'save',draft);
  perform public.business_opening_action(w,discard_id,'discard',jsonb_build_object('version',unfinished));
  perform pg_temp.reject_opening(w,'discard',jsonb_build_object('version',unfinished),'outdated discard');
  bk:=public.business_book(w)->'cashbook';
  assert bk#>>'{opening_draft,version}'=first_save::text and bk#>>'{opening_draft,date}'='2020-02-01';
  assert bk#>>'{opening_draft,accounts,0,kind}'='Local cash box';
  assert bk->'accounts'='[]' and bk->'entries'='[]';
  assert public.business_book(other)::text not like '%'||till::text||'%';
  approve:=jsonb_build_object('version',first_save,'confirmed',true);
  perform pg_temp.reject_opening(w,'activate',approve,'unverified first balance');
  perform pg_temp.reject_opening(w,'save',draft,'outdated first draft');
  perform pg_temp.reject_opening(w,'save',draft||'{"date":"2020-02-02"}','changed save retry',first_save);
  for n in 2..5 loop
    perform set_config('request.jwt.claim.sub','da010000-0000-4000-8000-00000000000'||n,true);
    assert coalesce(public.business_book(w)::text,'') not like '%'||till::text||'%';
    assert coalesce(public.business_account_book(w)::text,'') not like '%'||till::text||'%';
    perform pg_temp.reject_opening(w,'save',draft||jsonb_build_object('version',first_save),'non-owner saving');
    perform pg_temp.reject_opening(w,'discard',jsonb_build_object('version',first_save),'non-owner discarding');
  end loop;
  perform set_config('request.jwt.claim.sub',boss::text,true);
  ready:=jsonb_set(draft,'{accounts,0,verified}','true')||jsonb_build_object('version',first_save);
  perform pg_temp.reject_opening(w,'review',ready||'{"accounts":[]}','no accounts');
  perform pg_temp.reject_opening(w,'review',ready#-'{accounts,0,verified}','verification absent');
  perform pg_temp.reject_opening(w,'review',jsonb_set(ready,'{accounts,0,reference}','"  "'),'missing balance source');
  perform pg_temp.reject_opening(w,'review',jsonb_set(ready,'{accounts,0,opening}','""'),'unknown balance');
  perform pg_temp.reject_opening(w,'review',jsonb_set(ready,'{accounts,0,opening}','"-1"'),'negative opening');
  perform pg_temp.reject_opening(w,'review',jsonb_set(ready,'{accounts,0,opening}','"1.001"'),'invalid precision');
  perform pg_temp.reject_opening(w,'review',jsonb_set(ready,'{accounts,0,currency}','"EUR"'),'currency not enabled');
  perform pg_temp.reject_opening(w,'review',jsonb_set(ready,'{accounts,1,id}',to_jsonb(till)),'duplicate account ID');
  perform pg_temp.reject_opening(w,'review',jsonb_set(ready,'{accounts,1,name}','" float "'),'duplicate account name');
  perform pg_temp.reject_opening(w,'review',ready||'{"date":"2999-01-01"}','future opening');

  -- A draft must not change how receipts and partial payments are posted.
  -- Use the payment date, including when the bill was due before tracking.
  income:='{"title":"Sale","party":"Buyer","date":"2020-02-02","currency":"USD","amount":"80.20","source":"Cash","reference":"R1"}';
  perform public.business_record(w,gen_random_uuid(),'Income received',income||'{"date":"2020-01-31","amount":"5"}');
  perform public.business_record(w,receipt,'Income received',income);
  perform public.business_record(other,outside,'Income received',income);
  perform public.business_record(w,bill,'Supplier bill',
    '{"title":"Supplies","party":"Supplier","date":"2020-01-30","amount":"100","currency":"USD"}');
  paid:=jsonb_build_object('bill',bill,'date','2020-02-01','due','2020-01-30','amount','30','source','Card','reference','P1');
  perform public.business_record(w,payment,'settle',paid);
  perform public.business_record(w,reversed,'settle',paid||'{"amount":"10","reference":"P2"}');
  perform public.business_record(w,gen_random_uuid(),'reverse_settlement',jsonb_build_object('record',reversed,'reason','Duplicate'));
  credit:=jsonb_build_object('kind','income','source_id',receipt,'account',bank,'date','2020-02-02','amount','80.20','currency','USD');
  debit:=jsonb_build_object('kind','payment','source_id',payment,'account',till,'date','2020-02-01','amount','30','currency','USD');
  perform pg_temp.reject_opening(w,'review',ready||jsonb_build_object('assignments',jsonb_build_array(credit)),'missing payment');
  ready:=ready||jsonb_build_object('assignments',jsonb_build_array(credit,debit));
  perform pg_temp.reject_opening(w,'review',ready||jsonb_build_object('assignments',jsonb_build_array(credit,credit)),'duplicate source');
  perform pg_temp.reject_opening(w,'review',jsonb_set(ready,'{assignments,0,source_id}',to_jsonb(outside)),'other company receipt');
  perform pg_temp.reject_opening(w,'review',jsonb_set(ready,'{assignments,1,source_id}',to_jsonb(reversed)),'reversed payment');
  perform pg_temp.reject_opening(w,'review',jsonb_set(ready,'{assignments,0,account}',to_jsonb(gen_random_uuid())),'unknown account');
  perform pg_temp.reject_opening(w,'review',jsonb_set(ready,'{assignments,0,account}',to_jsonb(wallet)),'wrong account currency');
  perform pg_temp.reject_opening(w,'review',jsonb_set(ready,'{assignments,1,account}',to_jsonb(bank)),'negative day before receipt');
  perform pg_temp.reject_opening(w,'review',jsonb_set(ready,'{assignments,1,amount}','"3"'),'incorrect amount');
  perform pg_temp.reject_opening(w,'review',jsonb_set(ready,'{assignments,1,date}','"2020-02-02"'),'incorrect date');
  perform pg_temp.reject_opening(w,'review',jsonb_set(ready,'{assignments,1,currency}','"ZWG"'),'incorrect source currency');
  perform public.business_opening_action(w,last_save,'save',ready);
  perform pg_temp.reject_opening(w,'activate',approve,'outdated draft');
  approve:=jsonb_build_object('version',last_save,'confirmed',true);
  perform pg_temp.reject_opening(w,'activate',approve-'confirmed','missing final confirmation');
  perform pg_temp.reject_opening(w,'activate',approve||'{"accounts":[]}','substituting a changed plan at confirmation');
  perform set_config('request.jwt.claim.sub','da010000-0000-4000-8000-000000000002',true);
  perform pg_temp.reject_opening(w,'activate',approve,'reviewer activation');
  perform public.business_record(w,late,'Income received',income||'{"reference":"New receipt"}');
  perform set_config('request.jwt.claim.sub',boss::text,true);
  perform pg_temp.reject_opening(w,'activate',approve,'new receipt since review',activation);
  bk:=public.business_book(w)->'cashbook';
  assert bk->'accounts'='[]' and bk->'entries'='[]' and bk#>>'{opening_draft,version}'=last_save::text;
  assert jsonb_array_length(bk#>'{opening_draft,assignments}')=2;
  perform public.business_record(w,gen_random_uuid(),'void',jsonb_build_object('record',late,'reason','Wrong entry'));

  -- Retry the same activation and the original posting requests. The old records
  -- must remain linked to one entry each, with their original amounts and dates.
  perform public.business_opening_action(w,activation,'activate',approve);
  perform public.business_opening_action(w,activation,'activate',approve);
  perform pg_temp.reject_opening(w,'activate',approve,'second activation');
  perform pg_temp.reject_opening(w,'save',draft,'restart after activation');
  perform public.business_record(w,receipt,'Income received',income);
  perform public.business_record(w,payment,'settle',paid);
  bk:=public.business_book(w);
  assert bk#>>'{cashbook,opening_draft}' is null;
  assert jsonb_array_length(bk#>'{cashbook,accounts}')=3;
  assert jsonb_array_length(bk->'income')=3 and jsonb_array_length(bk->'payments')=1;
  assert bk#>>'{payments,0,id}'=payment::text and (bk#>>'{bills,0,amount}')::numeric=100;
  entries:=bk#>'{cashbook,entries}';
  assert jsonb_array_length(entries)=2;
  assert exists(select from jsonb_array_elements(entries) e where e->>'source_id'=receipt::text
    and e->>'account_id'=bank::text and e->>'value_date'='2020-02-02' and (e->>'amount')::numeric=80.20);
  assert exists(select from jsonb_array_elements(entries) e where e->>'source_id'=payment::text
    and e->>'account_id'=till::text and e->>'value_date'='2020-02-01' and (e->>'amount')::numeric=-30);
  assert (select sum((a->>'balance')::numeric)=80.20 from jsonb_array_elements(bk#>'{cashbook,accounts}') a where a->>'currency'='USD');
  assert (select sum((a->>'balance')::numeric)=5 from jsonb_array_elements(bk#>'{cashbook,accounts}') a where a->>'currency'='ZWG');
  perform public.business_record(w,gen_random_uuid(),'reverse_settlement',jsonb_build_object('record',payment,'reason','Adjust payment'));
  perform public.business_record(w,gen_random_uuid(),'void',jsonb_build_object('record',receipt,'reason','Adjust receipt'));
  bk:=public.business_account_book(w);
  assert (select count(*)=2 and bool_and(e->>'reversed_at' is not null) from jsonb_array_elements(bk->'entries') e);
  assert (select sum((a->>'balance')::numeric)=30 from jsonb_array_elements(bk->'accounts') a where a->>'currency'='USD');
  perform public.business_opening_action(other,'da030000-0000-4000-8000-000000000001','save',
    jsonb_build_object('version',null,'date','2020-02-03','assignments','[]'::jsonb,
      'accounts',jsonb_build_array((draft#>'{accounts,1}')||jsonb_build_object('id',gen_random_uuid()))));
end$$;

-- Re-check entitlement on activation even if the draft was saved while active.
reset role;
update public.workspaces set paid_through=now() where id='da020000-0000-4000-8000-000000000002';
set local role authenticated;
do $$
declare w uuid:='da020000-0000-4000-8000-000000000002';
begin
  perform set_config('request.jwt.claim.sub','da010000-0000-4000-8000-000000000001',true);
  perform pg_temp.reject_opening(w,'activate','{"version":"da030000-0000-4000-8000-000000000001","confirmed":true}','expired company');
end$$;
rollback;

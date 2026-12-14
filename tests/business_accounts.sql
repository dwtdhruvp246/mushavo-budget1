-- Two fictional companies. Every balance and role check goes through the customer's API.
begin;
set constraints all immediate;
do $$begin
  assert not has_function_privilege('anon','public.business_account_book(uuid)','execute');
  assert not has_function_privilege('anon','public.business_account_action(uuid,uuid,text,jsonb)','execute');
  assert not has_function_privilege('authenticated','mushavo_internal.business_record(uuid,uuid,text,jsonb)','execute');
  assert not exists(select from pg_class c join pg_namespace ns on ns.oid=c.relnamespace
    where ns.nspname='mushavo_internal' and c.relname in
      ('business_accounts','business_entries','business_checks','business_opening_history')
    and (not c.relrowsecurity or has_table_privilege('authenticated',c.oid,'SELECT,INSERT,UPDATE,DELETE')));
end$$;
insert into auth.users(id,email)
  select ('ca010000-0000-4000-8000-00000000000'||n)::uuid,'account-'||n||'@example.invalid'
  from generate_series(1,5) n;
insert into public.workspaces(id,owner_id,kind,name,plan,paid_through,currency,additional_currencies,seats,business_setup_complete)
  select ('ca020000-0000-4000-8000-00000000000'||n)::uuid,'ca010000-0000-4000-8000-000000000001',
    'Business','Demo '||n,'Business',now()+interval '1 year','USD',array['ZWG'],5,true
  from generate_series(1,2) n;
insert into public.members(workspace_id,user_id,role)
  select 'ca020000-0000-4000-8000-000000000001'::uuid,('ca010000-0000-4000-8000-00000000000'||n)::uuid,role
  from (values(2,'Reviewer'),(3,'Member'),(4,'Viewer')) t(n,role);

create function pg_temp.book_balance(w uuid,acct uuid) returns numeric language sql as $$
  select (a->>'balance')::numeric from jsonb_array_elements(public.business_book(w)#>'{cashbook,accounts}') a
  where a->>'id'=acct::text
$$;
-- Catch only business validation or permission failures. Missing functions,
-- invalid SQL and test failures must still fail the suite.
create function pg_temp.reject_action(w uuid,op text,args jsonb,test_case text,cmd uuid default gen_random_uuid())
returns void language plpgsql as $$
begin
  begin
    if op in ('Income received','settle','void','reverse_settlement') then
      perform public.business_record(w,cmd,op,args);
    else
      perform public.business_account_action(w,cmd,op,args);
    end if;
  exception when raise_exception or no_data_found or insufficient_privilege or unique_violation or check_violation then return;
  end;
  raise exception 'Unexpected success for %',test_case;
end$$;
create function pg_temp.start_accounts(w uuid,acct uuid,details jsonb) returns void language plpgsql as $$
declare version_id uuid:=gen_random_uuid();
begin
  perform public.business_opening_action(w,version_id,'save',jsonb_build_object(
    'version',null,'date',details->>'opening_date','assignments','[]'::jsonb,
    'accounts',jsonb_build_array((details-'opening_date')||jsonb_build_object('id',acct,'verified',true))));
  perform public.business_opening_action(w,gen_random_uuid(),'activate',jsonb_build_object('version',version_id,'confirmed',true));
end$$;
set local role authenticated;
do $$
declare
  w uuid:='ca020000-0000-4000-8000-000000000001'; other uuid:='ca020000-0000-4000-8000-000000000002';
  boss uuid:='ca010000-0000-4000-8000-000000000001'; reviewer uuid:='ca010000-0000-4000-8000-000000000002';
  employee uuid:='ca010000-0000-4000-8000-000000000003';
  bank uuid:=gen_random_uuid(); till uuid:=gen_random_uuid(); wallet uuid:=gen_random_uuid();
  zwg uuid:=gen_random_uuid(); outside uuid:=gen_random_uuid(); unused uuid:=gen_random_uuid();
  receipt uuid:=gen_random_uuid(); request_id uuid:=gen_random_uuid(); claim uuid:=gen_random_uuid();
  bill uuid:=gen_random_uuid(); payment uuid:=gen_random_uuid(); transfer uuid:=gen_random_uuid(); funds_id uuid;
  old_payment uuid:=gen_random_uuid(); draft_id uuid:=gen_random_uuid();
  account_data jsonb; income jsonb; payment_data jsonb; transfer_data jsonb; bk jsonb; closing jsonb; n int;
begin
  perform set_config('request.jwt.claim.sub',boss::text,true);
  -- Existing workspaces retain earlier history. Its value is already in the opening amount.
  income:='{"title":"Customer receipt","party":"Customer","amount":"80.20","currency":"USD","date":"2020-01-02","source":"Bank transfer"}';
  perform public.business_record(w,gen_random_uuid(),'Income received',income||'{"date":"2019-12-31","amount":"12.00"}');
  account_data:='{"name":"Trade account","kind":"Cooperative savings","currency":"USD","department":"Trading","opening":"350","opening_date":"2020-01-01","reference":"Fixture statement"}';
  perform pg_temp.reject_action(w,'create',account_data,'old form starting account tracking without review');
  perform pg_temp.start_accounts(w,bank,account_data);
  perform pg_temp.reject_action(w,'create',account_data||'{"opening_date":"2019-12-31","name":"Earlier"}','overlap with existing receipt');
  perform pg_temp.reject_action(w,'create',account_data||'{"name":"Empty type","kind":"  "}','empty account type');
  perform pg_temp.reject_action(w,'create',account_data||'{"name":"Overprecision","opening":"1.001"}','invalid USD precision');
  perform pg_temp.reject_action(w,'create',account_data||'{"name":" trade account "}','duplicate active name');
  -- A corrected payment from an older form already owns its ID even though
  -- there was no Business command and no company account at the time.
  perform public.business_record(other,bill,'Supplier bill',
    '{"title":"Paper","party":"Stationery","amount":"100","date":"2020-02-01","currency":"USD"}');
  perform public.record_payment(old_payment,bill,'2020-02-01','2020-02-01',30,'Cash','original');
  perform public.business_record(other,gen_random_uuid(),'reverse_settlement',
    jsonb_build_object('record',old_payment,'reason','Corrected before activation'));
  perform pg_temp.start_accounts(other,outside,account_data);
  perform pg_temp.reject_action(other,'settle',jsonb_build_object('account',outside,'bill',bill,'date','2020-02-01',
    'due','2020-02-01','source','Cash','amount','30','reference','original'),'reusing a corrected payment ID',old_payment);
  assert pg_temp.book_balance(other,outside)=350 and jsonb_array_length(public.business_book(other)->'payments')=0;
  perform public.business_account_action(w,till,'create',account_data||'{"name":"Petty cash","kind":"Cash box","opening":"100"}');
  perform public.business_account_action(w,till,'create',account_data||'{"name":"Petty cash","kind":"Cash box","opening":"100"}');
  perform pg_temp.reject_action(w,'create',account_data||'{"name":"Another","opening":"100"}','changed retry',till);
  perform public.business_account_action(w,wallet,'create',account_data||'{"name":"Wallet","kind":"Local wallet","opening":"50"}');
  perform public.business_account_action(w,zwg,'create',account_data||'{"name":"Local","kind":"Local wallet","currency":"ZWG","opening":"10"}');
  bk:=public.business_book(w)->'cashbook';
  assert jsonb_array_length(bk->'accounts')=4 and pg_temp.book_balance(w,bank)=350;
  assert exists(select from jsonb_array_elements(bk->'accounts') a where a->>'kind'='Cooperative savings'
    and a->>'name'='Trade account' and a->>'department'='Trading' and a->>'reference'='Fixture statement');
  assert bk::text not like '%'||outside::text||'%';
  -- Removing ZWG in Settings must not strand the active account.
  begin
    perform public.save_business_setup(w,4,'{"currency":"USD","enabled":"","name":"Demo business","timezone":"UTC"}',true);
    raise exception using errcode='XX000',message='Disabled the currency of an active account';
  exception when raise_exception then
    if sqlerrm not like 'Keep the currency%' then raise; end if;
  end;
  assert (select 'ZWG'=any(additional_currencies) from public.workspaces where id=w);
  perform set_config('request.jwt.claim.sub',reviewer::text,true);
  assert public.business_book(other) is null;
  perform pg_temp.reject_action(w,'create',account_data||'{"name":"Forbidden"}','reviewer account creation');
  perform pg_temp.reject_action(w,'Income received',income,'unassigned income');
  perform pg_temp.reject_action(w,'Income received',income||jsonb_build_object('account',zwg),'wrong currency');
  perform pg_temp.reject_action(w,'Income received',income||jsonb_build_object('account',outside),'receipt in another company');
  income:=income||jsonb_build_object('account',bank);
  perform pg_temp.reject_action(w,'Income received',income||'{"date":"2019-12-30"}','receipt before opening');
  perform public.business_record(w,receipt,'Income received',income);
  perform public.business_record(w,receipt,'Income received',income);
  assert pg_temp.book_balance(w,bank)=430.20;

  perform set_config('request.jwt.claim.sub',employee::text,true);
  perform public.business_record(w,request_id,'Spending request','{"title":"Stock","amount":"100","currency":"USD","date":"2020-01-03","reference":"PO-1"}');
  perform public.business_record(w,claim,'Employee claim','{"title":"Fare","amount":"17.50","currency":"USD","date":"2020-01-03","source":"Cash"}');
  perform set_config('request.jwt.claim.sub',reviewer::text,true);
  perform public.business_record(w,gen_random_uuid(),'review',jsonb_build_object('record',request_id,'decision','Approved'));
  perform public.business_record(w,gen_random_uuid(),'review',jsonb_build_object('record',claim,'decision','Approved'));
  perform public.business_record(w,gen_random_uuid(),'Supplier bill',jsonb_build_object('approved_request',request_id,
    'party','Supplier','title','Stock','amount','100','currency','USD','date','2020-01-03','reference','PO-1'));
  assert pg_temp.book_balance(w,bank)=430.20 and pg_temp.book_balance(w,till)=100;
  select bill_id into strict bill from public.requests where id=request_id;
  payment_data:=jsonb_build_object('bill',bill,'due','2020-01-03','date','2020-01-04','source','Bank transfer','amount','30','reference','PAY-1');
  perform pg_temp.reject_action(w,'settle',payment_data,'unassigned settlement');
  begin
    perform public.record_payment(gen_random_uuid(),bill,'2020-01-03','2020-01-04',30,'Bank transfer','old client');
    raise exception using errcode='XX000',message='Unassigned legacy payment accepted';
  exception when raise_exception or insufficient_privilege or no_data_found then null; end;
  begin
    perform public.record_purchase(gen_random_uuid(),w,'Old purchase',30,'USD','General','2020-01-04','Cash','Old purchase','',null::uuid);
    raise exception using errcode='XX000',message='Unassigned legacy purchase accepted';
  exception when raise_exception or insufficient_privilege or no_data_found then null; end;
  assert not exists(select from public.bills where workspace_id=w and name='Old purchase');
  payment_data:=payment_data||jsonb_build_object('account',bank);
  perform public.business_record(w,payment,'settle',payment_data);
  perform public.business_record(w,payment,'settle',payment_data);
  perform pg_temp.reject_action(w,'settle',payment_data,'fresh same-reference payment');
  assert pg_temp.book_balance(w,bank)=400.20;
  assert (select count(*)=1 and sum(amount)=30 from public.payments where bill_id=bill);
  select bill_id into strict bill from public.requests where id=claim;
  perform public.business_record(w,gen_random_uuid(),'settle',payment_data||
    jsonb_build_object('bill',bill,'source','Cash','amount','8.50','account',till,'reference','C1'));
  perform public.business_record(w,gen_random_uuid(),'settle',payment_data||
    jsonb_build_object('bill',bill,'source','Cash','amount','9.00','account',till,'reference','C2'));
  assert pg_temp.book_balance(w,till)=82.50;
  assert (select sum(amount)=17.50 from public.payments where bill_id=bill);
  assert (select count(*)=4 from jsonb_array_elements(public.business_book(w)#>'{cashbook,entries}') e
    where e->>'kind' in ('income','payment'));

  transfer_data:=jsonb_build_object('account',bank,'to',wallet,'amount','20','date','2020-01-05','reference','MOVE-1','fee','1.50');
  perform pg_temp.reject_action(w,'transfer',transfer_data||jsonb_build_object('to',outside),'cross-company transfer');
  perform pg_temp.reject_action(w,'transfer',transfer_data||jsonb_build_object('to',bank),'same account transfer');
  perform pg_temp.reject_action(w,'transfer',transfer_data||jsonb_build_object('to',zwg),'foreign currency transfer');
  perform pg_temp.reject_action(w,'transfer',transfer_data||'{"amount":"400"}','fee exceeds remaining funds');
  -- The later receipt does not fund an earlier withdrawal.
  perform pg_temp.reject_action(w,'transfer',transfer_data||'{"date":"2020-01-01","amount":"360"}','backdated overdraw');
  assert pg_temp.book_balance(w,bank)=400.20 and pg_temp.book_balance(w,wallet)=50;
  perform public.business_account_action(w,transfer,'transfer',transfer_data);
  perform public.business_account_action(w,transfer,'transfer',transfer_data);
  perform pg_temp.reject_action(w,'transfer',transfer_data||'{"reference":" move-1 "}','same transfer on a new form');
  assert pg_temp.book_balance(w,bank)=378.70 and pg_temp.book_balance(w,wallet)=70;
  bk:=public.business_book(w)->'cashbook';
  assert (select sum((a->>'balance')::numeric)=531.20 from jsonb_array_elements(bk->'accounts') a where a->>'currency'='USD');
  assert (select count(*)=2 and sum((e->>'amount')::numeric)=0 from jsonb_array_elements(bk->'entries') e
    where e->>'transfer_id'=transfer::text and e->>'kind'='transfer');
  assert (select count(*)=1 and sum((e->>'amount')::numeric)=-1.50 from jsonb_array_elements(bk->'entries') e
    where e->>'transfer_id'=transfer::text and e->>'kind'='fee');

  -- The employee sees their reimbursement but never the company's account identifiers.
  for n in 3..5 loop
    perform set_config('request.jwt.claim.sub','ca010000-0000-4000-8000-00000000000'||n,true);
    bk:=public.business_book(w);
    assert public.business_account_book(w) is null;
    if n=3 then assert jsonb_array_length(bk->'payments')=3; end if;
    if n=5 then assert bk is null; else
      assert coalesce(bk->'cashbook','null'::jsonb)='null'::jsonb and bk::text not like '%'||till::text||'%'
        and bk::text not like '%'||bank::text||'%' and bk::text not like '%Cooperative savings%';
    end if;
    perform pg_temp.reject_action(w,'transfer',transfer_data||'{"reference":"DENIED"}','non-finance transfer');
  end loop;

  perform set_config('request.jwt.claim.sub',reviewer::text,true);
  closing:=jsonb_build_object('account',bank,'date','2020-01-06','actual','378.70','notes','Statement checked',
    'basis','378.70','prior',null,'version',null,'items',(
      select jsonb_agg(jsonb_build_object('entry',e->>'id','cleared',true))
      from jsonb_array_elements(public.business_account_book(w)->'entries') e
      where e->>'account_id'=bank::text and e->>'reversed_at' is null and e->>'value_date'<='2020-01-06'));
  assert jsonb_array_length(closing->'items')=4;
  perform public.business_account_action(w,draft_id,'check',closing||'{"actual":"375.70"}');
  assert pg_temp.book_balance(w,bank)=378.70;
  assert exists(select from jsonb_array_elements(public.business_book(w)#>'{cashbook,checks}') c where c->>'status'='draft'
    and (c->>'expected')::numeric=378.70 and (c->>'actual')::numeric=375.70);
  closing:=closing||jsonb_build_object('close','yes','version',draft_id);
  perform pg_temp.reject_action(w,'check',closing,'reviewer closing period');
  perform set_config('request.jwt.claim.sub',boss::text,true);
  perform pg_temp.reject_action(w,'check',closing||'{"actual":"375.70"}','closing with unexplained difference');
  perform public.business_account_action(w,gen_random_uuid(),'check',closing);
  perform pg_temp.reject_action(w,'Income received',income,'receipt in a closed period');
  perform pg_temp.reject_action(w,'reverse_settlement',jsonb_build_object('record',payment,'reason','Wrong payment'),'closed payment reversal');
  perform pg_temp.reject_action(w,'reverse',jsonb_build_object('transfer',transfer,'reason','Wrong transfer'),'closed transfer reversal');
  perform pg_temp.reject_action(w,'correct_opening',jsonb_build_object('account',bank,'opening','100','reason','Old statement'),'locked opening');
  perform public.business_account_action(w,gen_random_uuid(),'reopen',jsonb_build_object('account',bank,'date','2020-01-06','reason','Recheck activity'));
  perform public.business_account_action(w,gen_random_uuid(),'reverse',jsonb_build_object('transfer',transfer,'reason','Wrong transfer','reverse_fee','yes'));
  assert pg_temp.book_balance(w,bank)=400.20 and pg_temp.book_balance(w,wallet)=50;
  assert (select count(*)=3 from jsonb_array_elements(public.business_book(w)#>'{cashbook,entries}') e
    where e->>'transfer_id'=transfer::text and e->>'reversed_at' is not null);
  perform public.business_record(w,gen_random_uuid(),'reverse_settlement',jsonb_build_object('record',payment,'reason','Wrong payment'));
  assert pg_temp.book_balance(w,bank)=430.20;
  perform public.business_record(w,gen_random_uuid(),'void',jsonb_build_object('record',receipt,'reason','Incorrect receipt'));
  assert pg_temp.book_balance(w,bank)=350;
  perform public.business_account_action(w,gen_random_uuid(),'correct_opening',jsonb_build_object('account',bank,'opening','352.25','reason','Verified statement'));
  assert pg_temp.book_balance(w,bank)=352.25;
  assert exists(select from jsonb_array_elements(public.business_account_book(w)->'corrections') h
    where h->>'account_id'=bank::text and (h->>'previous')::numeric=350 and (h->>'corrected')::numeric=352.25
      and h->>'actor'=boss::text and h->>'reason'='Verified statement');
  perform pg_temp.reject_action(w,'funds',jsonb_build_object('account',bank,'date','2020-01-07',
    'kind','contribution','amount','10','reference','C-1','notes','  '),'owner funds without an explanation');
  perform public.business_account_action(w,gen_random_uuid(),'funds',jsonb_build_object('account',bank,'date','2020-01-07',
    'kind','contribution','amount','10','reference','C-1','notes','Owner contribution'));
  assert pg_temp.book_balance(w,bank)=362.25;
  select (e->>'id')::uuid into strict funds_id from jsonb_array_elements(public.business_book(w)#>'{cashbook,entries}') e where e->>'kind'='contribution';
  perform public.business_account_action(w,gen_random_uuid(),'reverse_funds',jsonb_build_object('entry',funds_id,'reason','Contribution correction'));
  assert pg_temp.book_balance(w,bank)=352.25;
  -- Correcting the transfer need not reverse a fee the company actually paid.
  transfer:=gen_random_uuid();
  perform public.business_account_action(w,transfer,'transfer',transfer_data||'{"reference":"MOVE-2"}');
  perform public.business_account_action(w,gen_random_uuid(),'reverse',jsonb_build_object('transfer',transfer,'reason','Fee retained'));
  assert pg_temp.book_balance(w,bank)=350.75 and pg_temp.book_balance(w,wallet)=50;
  perform pg_temp.reject_action(w,'archive',jsonb_build_object('account',bank),'non-zero archive');
  perform public.business_account_action(w,unused,'create',account_data||'{"name":"Spare","opening":"0"}');
  perform public.business_account_action(w,gen_random_uuid(),'archive',jsonb_build_object('account',unused));
  assert exists(select from jsonb_array_elements(public.business_book(w)#>'{cashbook,accounts}') a where a->>'id'=unused::text and (a->>'archived')::boolean);
  perform pg_temp.reject_action(w,'Income received',income||jsonb_build_object('account',unused),'receipt to archived account');
end$$;

-- A ZWG transfer fee also needs a USD amount for this company’s reports.
do $$
declare
  w uuid:='ca020000-0000-4000-8000-000000000002';
  a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); cmd uuid:=gen_random_uuid();
  info jsonb:='{"name":"Local receipts","kind":"Cash","currency":"ZWG","opening":"100","opening_date":"2020-01-02"}';
  movement jsonb:=jsonb_build_object('account',a,'to',b,'amount','20','fee','1.50','date','2020-01-06','reference','WALLET-1');
begin
  perform set_config('request.jwt.claim.sub','ca010000-0000-4000-8000-000000000001',true);
  perform public.business_account_action(w,a,'create',info);
  perform public.business_account_action(w,b,'create',info||'{"name":"Second till","opening":"0"}');
  perform pg_temp.reject_action(w,'transfer',movement,'missing reporting fee',cmd);
  assert pg_temp.book_balance(w,a)=100 and pg_temp.book_balance(w,b)=0;
  perform public.business_account_action(w,cmd,'transfer',movement||'{"reporting_fee":"0.10"}');
  assert pg_temp.book_balance(w,a)=78.50 and pg_temp.book_balance(w,b)=20;
  assert exists(select from jsonb_array_elements(public.business_account_book(w)->'entries') e where e->>'kind'='fee'
    and (e->>'amount')::numeric=-1.50 and (e->>'reporting_amount')::numeric=-0.10 and e->>'reporting_currency'='USD');
end$$;

reset role;
update public.workspaces set paid_through=now() where id='ca020000-0000-4000-8000-000000000001';
set local role authenticated;
do $$
declare w uuid:='ca020000-0000-4000-8000-000000000001'; bk jsonb; n int;
begin
  for n in 1..4 loop
    perform set_config('request.jwt.claim.sub','ca010000-0000-4000-8000-00000000000'||n,true);
    bk:=public.business_book(w);
    assert (bk->>'read_only')::boolean;
    if n<=2 then assert jsonb_array_length(bk#>'{cashbook,accounts}')=5;
    else assert coalesce(bk->'cashbook','null'::jsonb)='null'::jsonb; end if;
    perform pg_temp.reject_action(w,'create','{"name":"Expired","kind":"Fund","opening":"0","opening_date":"2020-01-01","currency":"USD"}','expired write');
  end loop;
end$$;
reset role;
delete from public.members where workspace_id='ca020000-0000-4000-8000-000000000001' and user_id='ca010000-0000-4000-8000-000000000002';
set local role authenticated;
select set_config('request.jwt.claim.sub','ca010000-0000-4000-8000-000000000002',true);
do $$begin assert public.business_book('ca020000-0000-4000-8000-000000000001') is null; end$$;
rollback;

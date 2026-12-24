-- Rollback-only company. Audit controls 10–24, 29–32, 36, 38–43, 51–52,
-- 58–60, 79–80, 83–84, 90–92, 97, 99–100, 104, 112–113 and 119–121.
begin;
set local plpgsql.check_asserts=on;
set constraints all immediate;
create function pg_temp.af(n integer) returns uuid language sql immutable as $$
  select ('9700f000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
create function pg_temp.af_user(n integer) returns void language sql as $$
  select set_config('request.jwt.claim.sub',pg_temp.af(n)::text,true)
$$;
insert into auth.users(id,email,raw_user_meta_data)
  select pg_temp.af(n),'audit-finance-'||n||'@example.invalid',
    jsonb_build_object('full_name','Finance demo '||n) from generate_series(1,4) n;
insert into public.workspaces(id,owner_id,kind,plan,name,currency,seats,business_setup_complete,paid_through,business_preferences)
  values(pg_temp.af(10),pg_temp.af(1),'Business','Business','Audit example','USD',5,true,
    now()+interval '1 year','{"timezone":"Africa/Harare","period_start":1}');
insert into public.members(workspace_id,user_id,role)
  select pg_temp.af(10),pg_temp.af(n),r from (values(2,'Reviewer'),(3,'Member'),(4,'Viewer')) t(n,r);

set local role authenticated;
do $$
declare
  co uuid:=pg_temp.af(10); req uuid:=pg_temp.af(20); bill_id_ uuid; key_ text:='request/'||req;
  pay_1 uuid:=pg_temp.af(21); pay_2 uuid:=pg_temp.af(22); draft uuid:=pg_temp.af(23);
  till uuid:=pg_temp.af(24); bank uuid:=pg_temp.af(25); doc uuid:=pg_temp.af(26);
  active_day date:=(now() at time zone 'Africa/Harare')::date;
  input jsonb; events jsonb; before_count int; fee uuid;
begin
  perform pg_temp.af_user(1);
  perform public.business_opening_action(co,draft,'save',jsonb_build_object(
    'date','2020-01-01','version',null,'accounts',jsonb_build_array(jsonb_build_object(
      'id',till,'name','Cashbox','kind','Cash','opening','200','currency','USD',
      'reference','Initial count','verified',true)),'assignments','[]'::jsonb));
  perform public.business_opening_action(co,gen_random_uuid(),'activate',jsonb_build_object('version',draft,'confirmed',true));
  perform public.business_account_action(co,bank,'create',
    '{"name":"Operating bank","kind":"Bank","currency":"USD","opening":"0","opening_date":"2020-01-01"}');
  perform pg_temp.af_user(3);
  perform public.business_record(co,req,'Spending request',
    '{"title":"Paper","date":"2020-01-02","currency":"USD","amount":"100","reference":"PO-600"}');
  perform public.business_record(co,pg_temp.af(27),'Employee claim',
    '{"title":"Travel","date":"2020-01-02","currency":"USD","amount":"5","source":"Cash"}');
  perform public.withdraw_business_request(co,pg_temp.af(27),'Duplicate claim');
  perform public.withdraw_business_request(co,pg_temp.af(27),'Duplicate claim');
  perform pg_temp.af_user(2);
  perform public.business_record(co,gen_random_uuid(),'review',jsonb_build_object('record',req,'decision','Approved'));
  select bill_id into strict bill_id_ from public.requests where id=req;
  perform pg_temp.af_user(1);
  input:=jsonb_build_object('title','Paper invoice','date','2020-01-03','currency','USD','amount','100.00',
    'party','Stationery','reference','INV-700','approved_request',req);
  perform public.business_record(co,pg_temp.af(28),'Supplier bill',input);
  perform public.business_record(co,pg_temp.af(28),'Supplier bill',input);
  input:=jsonb_build_object('bill',bill_id_,'amount','40.00','account',till,'due','2020-01-03',
    'date','2020-01-03','source','Cash','reference','PAY-40');
  perform public.business_record(co,pay_1,'settle',input);
  perform public.business_record(co,pay_1,'settle',input);
  perform public.business_record(co,pay_2,'settle',input||'{"amount":"60","reference":"PAY-60"}');
  perform pg_temp.af_user(2);
  input:=jsonb_build_object('record',pay_2,'reason','Wrong payment');
  perform public.business_record(co,pg_temp.af(29),'reverse_settlement',input);
  perform public.business_record(co,pg_temp.af(29),'reverse_settlement',input);
  events:=public.business_audit(co,key_);
  assert jsonb_array_length(events)=6,'Expected submission, decision, match, two payments and one reversal';
  assert exists(select from jsonb_array_elements(events) e where e->>'action'='Invoice matched'
    and e->>'actor_name'='Finance demo 1' and e->>'reference' like '%PO-600%INV-700%'
    and (e->>'balance')::numeric=100 and e->>'before_value'='2020-01-02' and e->>'after_value'='2020-01-03');
  assert exists(select from jsonb_array_elements(events) e where e->>'action'='Payment recorded'
    and e->>'reference' like '%PAY-40%' and (e->>'balance')::numeric=60 and (e->>'amount')::numeric=40);
  assert exists(select from jsonb_array_elements(events) e where e->>'action'='Payment recorded'
    and e->>'reference' like '%PAY-60%' and (e->>'balance')::numeric=0);
  assert exists(select from jsonb_array_elements(events) e where e->>'action'='Payment reversed'
    and (e->>'balance')::numeric=60 and e->>'reason'='Wrong payment' and e->>'actor_name'='Finance demo 2');
  assert (select sum(amount)=40 from public.payments where bill_id=bill_id_ and voided_at is null);
  assert (select count(*)=1 from jsonb_array_elements(public.business_audit(co)) e where e->>'action'='Withdrawn');
  perform pg_temp.af_user(3);
  assert jsonb_array_length(public.business_audit(co,key_))=6;
  assert public.business_audit(co,key_)::text not like '%Cashbox%';
  assert public.business_audit(co)='[]'::jsonb;
  perform pg_temp.af_user(4);
  assert public.business_audit(co,key_)='[]'::jsonb;
  perform pg_temp.af_user(1);
  input:=jsonb_build_object('title','Service','date','2020-01-03','currency','USD','amount','75.00',
    'source','Cash','party','Example client','reference','SALE-1','account',till);
  perform public.business_record(co,doc,'Income received',input);
  before_count:=jsonb_array_length(public.business_audit(co));
  begin
    perform public.business_record(co,pg_temp.af(30),'Income received',input);
    assert false,'Duplicate receipt accepted';
  exception when sqlstate 'MB412' then null; end;
  assert jsonb_array_length(public.business_audit(co))=before_count,'Rejected transaction left an audit event';
  perform pg_temp.af_user(2);
  perform public.business_record(co,gen_random_uuid(),'void',jsonb_build_object('record',doc,'reason','Entered twice'));
  events:=public.business_audit(co,'income/'||doc);
  assert jsonb_array_length(events)=2;
  assert exists(select from jsonb_array_elements(events) e where e->>'action'='Income recorded' and e->>'actor_name'='Finance demo 1');
  assert exists(select from jsonb_array_elements(events) e where e->>'action'='Income voided' and e->>'actor_name'='Finance demo 2'
    and e->>'reason'='Entered twice' and (e->>'amount')::numeric=75);
  perform pg_temp.af_user(1);
  perform public.business_record(co,pg_temp.af(31),'Supplier bill',
    '{"title":"Rent","date":"2020-01-01","currency":"USD","amount":"50","party":"Example rentals","recurrence":"Monthly"}');
  perform public.end_business_schedule(co,pg_temp.af(31),active_day,'Lease ended');
  assert exists(select from jsonb_array_elements(public.business_audit(co)) e
    where e->>'action'='Schedule ended' and e->>'reason'='Lease ended');
  insert into public.budgets(workspace_id,month,currency,amount)
    values(co,date_trunc('month',active_day)::date,'USD',100);
  select id into strict draft from public.budgets where workspace_id=co;
  assert public.revise_business_budget(co,draft,pg_temp.af(32),0,'120.00','Additional stock')=1;
  assert public.revise_business_budget(co,draft,pg_temp.af(32),0,'120.00','Additional stock')=1;
  events:=public.business_audit(co,'budget/'||draft);
  assert jsonb_array_length(events)=2;
  assert exists(select from jsonb_array_elements(events) e where e->>'action'='Budget revised'
    and (e->>'before_value')::numeric=100 and (e->>'after_value')::numeric=120 and e->>'reason'='Additional stock');

  -- A transfer is one action even though it posts a debit and a credit.
  perform public.business_account_action(co,pg_temp.af(33),'transfer',jsonb_build_object(
    'account',till,'to',bank,'amount','20','date','2020-01-04','reference','TR-1','fee','2'));
  select (e->>'id')::uuid into strict fee from jsonb_array_elements(public.business_account_book(co)->'entries') e
    where e->>'kind'='fee';
  perform public.business_account_action(co,gen_random_uuid(),'reverse',
    jsonb_build_object('transfer',pg_temp.af(33),'reason','Transfer cancelled'));
  perform public.business_account_action(co,gen_random_uuid(),'reverse_fee',jsonb_build_object('entry',fee,'reason','Fee refunded'));
  events:=public.business_audit(co);
  assert jsonb_array_length(public.business_audit(co,'fee/'||fee))=4,'Transfer and fee corrections must link from either side';
  assert (select count(*)=1 from jsonb_array_elements(events) e where e->>'action'='Transfer recorded');
  assert (select count(*)=1 from jsonb_array_elements(events) e where e->>'action'='Transfer reversed');
  assert (select count(*)=1 from jsonb_array_elements(events) e where e->>'action'='Transfer fee reversed');
  assert (select (a->>'balance')::numeric=160 from jsonb_array_elements(public.business_account_book(co)->'accounts') a where a->>'id'=till::text);
  perform public.business_account_action(co,gen_random_uuid(),'correct_opening',
    jsonb_build_object('account',bank,'opening','10','reason','Opening count'));
  perform public.business_account_action(co,gen_random_uuid(),'check',jsonb_build_object(
    'account',bank,'date','2020-01-01','version',null,'prior',null,'basis','10','actual','10',
    'items','[]'::jsonb,'notes','Count verified','close','yes'));
  perform public.business_account_action(co,gen_random_uuid(),'reopen',
    jsonb_build_object('account',bank,'date','2020-01-01','reason','Recheck count'));
  events:=public.business_audit(co);
  assert exists(select from jsonb_array_elements(events) e where e->>'action'='Opening corrected'
    and (e->>'before_value')::numeric=0 and (e->>'after_value')::numeric=10);
  assert exists(select from jsonb_array_elements(events) e where e->>'action'='Period reopened'
    and e->>'reason'='Recheck count' and e->>'actor_name'='Finance demo 1');
end$$;
reset role;

-- Historical evidence with no creation, attachment or authorship date
-- remains incomplete, and a repeated projection cannot duplicate an event.
do $$
declare wid uuid:=pg_temp.af(10); j jsonb; i int;
begin
  perform pg_temp.af_user(1);
  j:=jsonb_build_object('id',pg_temp.af(55),'workspace_id',wid,'supplier','Past supplier','name','Prior bill',
     'amount','2.562','currency','KWD','due_date','2020-03-02','responsible',pg_temp.af(4),
     'proof_path','private-path-must-never-be-visible','recurrence','Once-off');
  for i in 1..2 loop
    perform mushavo_internal.audit_finance_row('bills',j,null,true);
  end loop;
  assert (select count(*)=2 and bool_and(legacy and happened_at is null and actor is null and actor_name is null)
    from mushavo_internal.business_audit_events where workspace_id=wid and ref='bill/'||pg_temp.af(55));
  assert exists(select from mushavo_internal.business_audit_events where workspace_id=wid and ref='bill/'||pg_temp.af(55)
    and section='Bills' and amount=2.562 and currency='KWD');
  assert public.business_audit(wid)::text not like '%private-path-must-never-be-visible%';
  assert not has_function_privilege('authenticated','mushavo_internal.audit_finance_row(text,jsonb,jsonb,boolean)','execute');
  assert not has_function_privilege('authenticated','mushavo_internal.capture_business_finance()','execute');
end$$;
rollback;

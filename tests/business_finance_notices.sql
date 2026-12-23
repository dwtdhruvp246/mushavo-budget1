-- Synthetic fixtures for the disposable backend. No worker or external channel.
begin;
set constraints all immediate;
set local plpgsql.check_asserts=on;

insert into auth.users(id,email)
  select ('bf930000-0000-4000-8000-00000000000'||n)::uuid,
    'finance-notices-'||n||'@example.invalid' from generate_series(1,5) n;
insert into public.workspaces(id,owner_id,kind,name,plan,paid_through,currency,additional_currencies,
  seats,business_setup_complete,business_preferences)
  select ('bf930001-0000-4000-8000-00000000000'||n)::uuid,'bf930000-0000-4000-8000-000000000001',
    'Business','Finance notices '||n,'Business',now()+interval '1 year','USD',array['KWD','JPY'],
    6,true,'{"timezone":"Africa/Johannesburg","period_start":1}'::jsonb
  from generate_series(1,2) n;
insert into public.members(workspace_id,user_id,role)
  select 'bf930001-0000-4000-8000-000000000001'::uuid,('bf930000-0000-4000-8000-00000000000'||n)::uuid,role
  from (values(2,'Reviewer'),(3,'Member'),(4,'Viewer'),(5,'Reviewer')) t(n,role);
insert into mushavo_internal.business_notice_routing(workspace_id,primary_reviewer,bill_handler,mode)
  values('bf930001-0000-4000-8000-000000000001','bf930000-0000-4000-8000-000000000002',
    'bf930000-0000-4000-8000-000000000005','all');

do $$
declare
  co uuid:='bf930001-0000-4000-8000-000000000001'; other uuid:='bf930001-0000-4000-8000-000000000002';
  boss uuid:='bf930000-0000-4000-8000-000000000001'; rev uuid:='bf930000-0000-4000-8000-000000000002';
  handler uuid:='bf930000-0000-4000-8000-000000000005';
  d date:=(now() at time zone 'Africa/Johannesburg')::date;
  at_nine timestamptz:=((d+1)+time '09:00') at time zone 'Africa/Johannesburg';
  mo date:=date_trunc('month',d+4)::date;
  bill uuid:=gen_random_uuid(); upcoming uuid:=gen_random_uuid(); due_now uuid:=gen_random_uuid();
  single uuid:=gen_random_uuid(); rev_payment uuid:=gen_random_uuid(); income uuid:=gen_random_uuid();
  sample public.bills; args jsonb; presaved uuid; item uuid; pay jsonb;
begin
  assert not has_function_privilege('authenticated','mushavo_internal.sync_business_finance(uuid,timestamptz)','execute');
  assert not has_function_privilege('anon','mushavo_internal.business_budget_used(uuid,text,date,date)','execute');
  assert not has_function_privilege('service_role','mushavo_internal.business_finance_change()','execute');
  assert not has_table_privilege('authenticated','mushavo_internal.business_notices','select');

  -- A leap-year anchor returns to the 31st after February. Calendar cutoffs are inclusive.
  sample.paused:=false; sample.purchase:=false; sample.recurrence:='Monthly'; sample.due_date:='2024-01-31';
  sample.business_repeat_through:='2024-03-31';
  assert (select array_agg(dat order by dat)=array['2024-02-29','2024-03-31']::date[]
    from mushavo_internal.business_notice_dates(sample,'2024-02-01','2024-04-30') s(dat));
  sample.recurrence:='Every N months'; sample.interval_count:=3;
  sample.business_repeat_through:='2024-10-31';
  assert (select array_agg(dat order by dat)=array['2024-04-30','2024-07-31','2024-10-31']::date[]
    from mushavo_internal.business_notice_dates(sample,'2024-02-01','2024-12-31') s(dat));

  perform set_config('request.jwt.claim.sub',boss::text,true);
  args:=jsonb_build_object('title','Lease','amount','100.00','currency','USD','party','Example property',
    'recurrence','Once-off','date',d+4,'reminder',3);
  perform public.business_record(co,bill,'Supplier bill',args);
  perform public.business_record(other,gen_random_uuid(),'Supplier bill',args);
  insert into public.budgets(workspace_id,month,currency,amount) values
    (co,mo,'USD',125),(co,mo,'KWD',1),(co,(mo-interval '1 month')::date,'USD',1);
  perform mushavo_internal.sync_business_finance(co,at_nine-interval '1 day');
  assert not exists(select from mushavo_internal.business_notices where workspace_id=co and kind='supplier_due');
  perform mushavo_internal.sync_business_finance(co,at_nine-interval '1 minute');
  assert (select count(*)=3 and bool_and(action and not mail)
    and count(*) filter(where push)=1 and bool_or(push and recipient=handler and send_after=at_nine)
    from mushavo_internal.business_notices where workspace_id=co and kind='supplier_due' and active);
  select id into strict presaved from mushavo_internal.business_notices
    where workspace_id=co and recipient=handler and kind='supplier_due';
  update mushavo_internal.business_notices set read_at=now() where id=presaved;
  pay:=jsonb_build_object('bill',bill,'amount','40.00','source','Cash','date',d,'due',d+4);
  perform public.business_record(co,gen_random_uuid(),'settle',pay);
  perform mushavo_internal.sync_business_finance(co,at_nine);
  assert exists(select from mushavo_internal.business_notices where id=presaved and read_at is not null
    and action and push and body like '%USD 60.00 outstanding.%' and ref='due/'||bill||'/'||(d+4));
  assert (select used=100 from mushavo_internal.business_budget_used(co,'USD',mo,(mo+interval '1 month')::date-1));
  perform mushavo_internal.sync_business_finance(co,at_nine+interval '3 days');
  assert exists(select from mushavo_internal.business_notices where id=presaved and active
    and not push and title='Supplier bill due today');
  assert (select count(*)=3 and bool_and(version='80' and not push and not mail and not action)
    from mushavo_internal.business_notices where workspace_id=co and active and kind='budget_warning');
  perform mushavo_internal.sync_business_finance(co,at_nine+interval '4 days');
  assert (select count(*)=3 and bool_and(action and version='overdue' and id<>presaved)
    and bool_and(push=(recipient=handler) and mail=(recipient=boss)) from mushavo_internal.business_notices
    where workspace_id=co and kind='supplier_due' and active);
  perform public.business_record(co,gen_random_uuid(),'settle',pay||'{"amount":"60.00"}');
  perform mushavo_internal.sync_business_finance(co,at_nine+interval '4 days');
  assert not exists(select from mushavo_internal.business_notices where workspace_id=co
    and kind='supplier_due' and (active or action or push or mail));
  assert not exists(select from mushavo_internal.business_notices where workspace_id=other and event_key like 'fin:%');

  -- Full paid value counts once. Exact 100% gets a push, only an overrun gets email.
  perform public.business_record(co,gen_random_uuid(),'Supplier bill',args||'{"title":"Utilities","amount":"25"}');
  perform mushavo_internal.sync_business_finance(co,at_nine+interval '3 days');
  assert (select count(*)=3 and bool_and(version='100' and not mail and push=(recipient in (boss,rev)))
    from mushavo_internal.business_notices where workspace_id=co and active and kind='budget_warning');
  select id into strict item from mushavo_internal.business_notices where workspace_id=co and recipient=boss
    and active and kind='budget_warning';
  assert (select mushavo_internal.business_finance_current(n,at_nine+interval '3 days')
    and not mushavo_internal.business_finance_current(n,at_nine+interval '3 days',true)
    from mushavo_internal.business_notices n where n.id=item);
  perform public.business_record(co,gen_random_uuid(),'Supplier bill',args||'{"title":"Cleaning","amount":"0.01"}');
  perform public.business_record(co,gen_random_uuid(),'Supplier bill',args||
    '{"title":"Import","currency":"KWD","amount":"1.001","reporting_amount":"3.24"}');
  perform mushavo_internal.sync_business_finance(co,at_nine+interval '3 days');
  assert exists(select from mushavo_internal.business_notices where id=item and mail and body like '%USD 0.01 over budget.%');
  assert (select count(*)=3 and bool_and(mail=(recipient=boss) and version='100')
    from mushavo_internal.business_notices where workspace_id=co and active and kind='budget_warning'
      and body like '%KWD 0.001 over budget.%');
  perform mushavo_internal.sync_business_finance(co,(mo+interval '1 month 1 day') at time zone 'Africa/Johannesburg');
  assert not exists(select from mushavo_internal.business_notices where workspace_id=co and active and kind='budget_warning');

  -- Zero lead, stopped series, and staff corrections are distinct notifications.
  perform public.business_record(co,due_now,'Supplier bill',args||
    jsonb_build_object('title','Due today','date',d+1,'reminder',0));
  perform public.business_record(co,upcoming,'Supplier bill',args||
    jsonb_build_object('title','Cancelled soon','date',d+2,'recurrence','Monthly'));
  perform mushavo_internal.sync_business_finance(co,at_nine);
  assert exists(select from mushavo_internal.business_notices where ref='due/'||due_now||'/'||(d+1)
    and push and send_after=at_nine and recipient=handler);
  assert exists(select from mushavo_internal.business_notices where ref='due/'||upcoming||'/'||(d+2) and active);
  perform set_config('request.jwt.claim.sub',rev::text,true);
  perform public.end_business_schedule(co,upcoming,d,'Supplier change');
  perform mushavo_internal.sync_business_finance(co,at_nine);
  assert not exists(select from mushavo_internal.business_notices where ref='due/'||upcoming||'/'||(d+2) and active);
  assert (select count(*)=2 and bool_and(not push and mail=(recipient=boss) and recipient<>rev)
    from mushavo_internal.business_notices where kind='schedule_ended' and ref='bill/'||upcoming);
  perform public.business_record(co,single,'Supplier bill',args||jsonb_build_object('title','Late','date',d-1));
  pay:=jsonb_build_object('bill',single,'amount','100','source','Cash','date',d,'due',d-1);
  perform public.business_record(co,rev_payment,'settle',pay);
  perform public.business_record(co,gen_random_uuid(),'reverse_settlement',
    jsonb_build_object('record',rev_payment,'reason','Wrong reference'));
  assert (select count(*)=2 and bool_and(recipient<>rev and push=(recipient=boss) and mail=(recipient=boss))
    from mushavo_internal.business_notices where ref='payment/'||rev_payment and kind='payment_reversed');
  perform public.business_record(co,gen_random_uuid(),'settle',pay);
  assert (select not mushavo_internal.business_finance_current(n,now())
    and mushavo_internal.business_finance_current(n,now(),true)
    from mushavo_internal.business_notices n where n.ref='payment/'||rev_payment and n.recipient=boss);
  perform mushavo_internal.sync_business_finance(co,now());
  assert not exists(select from mushavo_internal.business_notices where ref='payment/'||rev_payment and push);
  perform public.business_record(co,income,'Income received',jsonb_build_object('title','Sale','party','Example',
    'amount','95.75','currency','USD','source','Cash','date',d));
  perform public.business_record(co,gen_random_uuid(),'void',jsonb_build_object('record',income,'reason','Wrong day'));
  assert (select count(*)=2 and bool_and(recipient<>rev and not push and mail=(recipient=boss))
    from mushavo_internal.business_notices where ref='income/'||income and kind='income_voided');
  assert not exists(select from mushavo_internal.business_notices where event_key like 'fin:%'
    and workspace_id=co and recipient not in (rev,handler,boss));
end$$;

insert into public.members(workspace_id,user_id,role) values
 ('bf930001-0000-4000-8000-000000000002','bf930000-0000-4000-8000-000000000002','Reviewer');
do $$
declare
  co uuid:='bf930001-0000-4000-8000-000000000002'; boss uuid:='bf930000-0000-4000-8000-000000000001';
  rev uuid:='bf930000-0000-4000-8000-000000000002'; d date:=(now() at time zone 'Africa/Johannesburg')::date;
  acct uuid:=gen_random_uuid(); till uuid:=gen_random_uuid(); draft uuid:=gen_random_uuid();
  discrepancy uuid:=gen_random_uuid(); fixed uuid:=gen_random_uuid(); signed uuid:=gen_random_uuid();
  transfer_key uuid:=gen_random_uuid(); check_args jsonb; submitted timestamptz;
begin
  perform set_config('request.jwt.claim.sub',boss::text,true);
  perform public.business_opening_action(co,draft,'save',jsonb_build_object(
    'date',d-3,'version',null,'accounts',jsonb_build_array(jsonb_build_object(
      'id',acct,'name','Main','kind','Bank','opening','200','currency','USD',
      'reference','Opening statement','verified',true)),'assignments','[]'::jsonb));
  perform public.business_opening_action(co,gen_random_uuid(),'activate',jsonb_build_object('version',draft,'confirmed',true));
  perform public.business_account_action(co,till,'create',jsonb_build_object('name','Till','kind','Cash',
    'currency','USD','opening','0','opening_date',d-3));
  perform set_config('request.jwt.claim.sub',rev::text,true);
  check_args:=jsonb_build_object('account',acct,'date',d-2,'version',null,'prior',null,'basis','200',
    'actual','187.85','items','[]'::jsonb,'notes','Short count');
  perform public.business_account_action(co,discrepancy,'check',check_args);
  select created_at into strict submitted from mushavo_internal.business_checks where id=discrepancy;
  perform mushavo_internal.sync_business_finance(co,submitted+interval '23 hours 59 minutes');
  assert (select count(*)=2 and bool_and(action and push=(recipient=boss) and not mail
    and body like '%Short by USD 12.15%') from mushavo_internal.business_notices
    where workspace_id=co and kind='account_difference' and active);
  perform mushavo_internal.sync_business_finance(co,submitted+interval '24 hours');
  assert (select count(*)=2 and bool_and(mail=(recipient=boss)) from mushavo_internal.business_notices
    where workspace_id=co and kind='account_difference' and active);
  check_args:=check_args||jsonb_build_object('version',discrepancy,'actual','200','notes','Verified');
  perform public.business_account_action(co,fixed,'check',check_args);
  assert (select not mushavo_internal.business_finance_current(n,clock_timestamp(),true)
    from mushavo_internal.business_notices n where n.recipient=boss and n.kind='account_difference'
      and n.workspace_id=co and n.active);
  perform mushavo_internal.sync_business_finance(co,clock_timestamp());
  assert not exists(select from mushavo_internal.business_notices where workspace_id=co
    and kind='account_difference' and (active or action or push or mail));
  assert (select count(*)=2 and bool_and(action=(recipient=boss) and not push and not mail)
    from mushavo_internal.business_notices where workspace_id=co and kind='account_signoff' and active);
  perform set_config('request.jwt.claim.sub',boss::text,true);
  perform public.business_account_action(co,signed,'check',check_args||jsonb_build_object('version',fixed,'close','yes'));
  perform mushavo_internal.sync_business_finance(co,clock_timestamp());
  assert not exists(select from mushavo_internal.business_notices where workspace_id=co and kind='account_signoff' and active);
  assert exists(select from mushavo_internal.business_notices where workspace_id=co and recipient=rev and active
    and kind='account_checked' and not action);
  perform public.business_account_action(co,transfer_key,'transfer',jsonb_build_object(
    'account',acct,'to',till,'amount','20','date',d,'reference','MOVE','fee','2.50'));
  perform mushavo_internal.sync_business_finance(co,clock_timestamp());
  assert exists(select from mushavo_internal.business_notices where workspace_id=co and recipient=boss and active
    and kind='account_signoff' and action and title='New entries after sign-off');
  perform public.business_account_action(co,gen_random_uuid(),'reverse',jsonb_build_object(
    'transfer',transfer_key,'reason','Wrong transfer','reverse_fee','yes'));
  assert (select count(*)=1 and bool_and(recipient=rev and not mail and not push)
    from mushavo_internal.business_notices where workspace_id=co and kind='fee_corrected');
  perform mushavo_internal.sync_business_finance(co,clock_timestamp());
  assert not exists(select from mushavo_internal.business_notices where workspace_id=co and kind='account_signoff' and active);
  perform mushavo_internal.sync_business_finance(co,now()+interval '2 years');
  assert not exists(select from mushavo_internal.business_notices where workspace_id=co and active and event_key like 'fin:%');
end$$;
rollback;

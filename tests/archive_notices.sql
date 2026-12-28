-- Local fictional fixtures only. No external deliveries or account access.
begin;
set local timezone='UTC';
set local plpgsql.check_asserts=on;
set constraints all immediate;
do $$
declare
  customer uuid:=gen_random_uuid(); login_session uuid:=gen_random_uuid();
  personal uuid; family uuid:=gen_random_uuid(); company uuid:=gen_random_uuid();
  space_id uuid; kept uuid; cancelled uuid; preference_id uuid; bank uuid:=gen_random_uuid();
  supplier uuid:=gen_random_uuid(); advance uuid:=gen_random_uuid(); notice_id uuid;
  bundle uuid:=gen_random_uuid(); future uuid:=gen_random_uuid(); args jsonb;
  d date:=current_date; tick timestamptz:=current_date+time '12:00'; forecast jsonb;
  addr text:='archive-alerts@example.invalid';
begin
  assert not has_function_privilege('authenticated','mushavo_internal.retire_bill_reminders()','execute');
  insert into auth.users(id,email,email_confirmed_at) values(customer,addr,now());
  select id into strict personal from public.workspaces where owner_id=customer and kind='Personal';
  insert into public.workspaces(id,owner_id,name,kind,plan,currency,seats,paid_through)
    values(family,customer,'Family fixture','Family','Family','USD',5,now()+interval '1 year');
  insert into public.workspaces(id,owner_id,name,kind,plan,currency,seats,paid_through,business_setup_complete,business_preferences)
    values(company,customer,'Company fixture','Business','Business','USD',5,now()+interval '1 year',true,'{"timezone":"UTC"}');
  perform set_config('request.jwt.claim.sub',customer::text,true);
  insert into auth.sessions(id,user_id,created_at) values(login_session,customer,now());
  insert into mushavo_internal.android_push_devices(device,recipient,token,session_id,version,prefs)
    values(gen_random_uuid(),customer,'fixture-'||login_session,login_session,'1.3.36','{"enabled":true,"bills":true}');
  update mushavo_internal.android_push_config set overdue_from=now()-interval '10 days';
  perform public.create_cashbook_account(bank,personal,'Everyday','Bank','USD',100,d-5);
  perform public.save_payday(gen_random_uuid(),personal,'USD','plan',jsonb_build_object(
    'payday',d+15,'timezone','UTC','accounts',jsonb_build_array(jsonb_build_object('id',bank,'daily','0','reviewed',true))));

  foreach space_id in array array[personal,family] loop
    kept:=gen_random_uuid(); cancelled:=gen_random_uuid();
    insert into public.reminder_preferences(recipient,workspace_id,enabled,timezone,local_time,verified_at,verified_address_hash)
      values(customer,space_id,true,'UTC','00:00',now(),sha256(convert_to(addr,'UTF8'))) returning id into preference_id;
    perform public.save_dashboard_schedule(cancelled,false,space_id,'Cancelled bill',30,'USD','Other',
      case when space_id=family then customer end,'Every N days',7,d,0,'');
    if space_id=personal then
      perform public.save_payday(gen_random_uuid(),personal,'USD','fund',jsonb_build_object('account',bank,'bill',cancelled));
    end if;
    perform public.archive_payment_schedule(space_id,cancelled,true,'Supplier cancelled',d);
    assert cardinality(mushavo_internal.closure_blockers(space_id))=0, 'Cancelled installment blocked closure';
    perform public.save_dashboard_schedule(kept,false,space_id,'Kept bill',40,'USD','Other',
      case when space_id=family then customer end,'Every N days',7,d,0,'');
    if space_id=personal then
      perform public.save_payday(gen_random_uuid(),personal,'USD','fund',jsonb_build_object('account',bank,'bill',kept));
    end if;
    assert exists(select from mushavo_internal.reminder_candidates(tick,preference_id) where bill_id=kept);
    assert exists(select from mushavo_internal.android_scheduled_events(tick,customer,space_id::text) where event like 'due:%');
    insert into mushavo_internal.reminder_deliveries(preference,bill_id,nominal,local_day,kind,state)
      values(preference_id,kept,d,d,'due','waiting'),(preference_id,kept,d,d-1,'due','sent');
    perform public.archive_payment_schedule(space_id,kept,false,'',d);
    assert exists(select from mushavo_internal.reminder_deliveries where bill_id=kept and state='sent');
    assert exists(select from mushavo_internal.reminder_deliveries where bill_id=kept and state='cancelled');
    assert not exists(select from mushavo_internal.reminder_candidates(tick,preference_id));
    assert not exists(select from mushavo_internal.android_scheduled_events(tick,customer,space_id::text));
    assert not exists(select from mushavo_internal.android_scheduled_events(tick+interval '1 day',customer,space_id::text));
    if space_id=family then
      assert cardinality(mushavo_internal.closure_blockers(family))=1, 'Kept Family installment disappeared';
    else
      forecast:=public.payday_forecast(personal,'USD',jsonb_build_object(bank::text,'0'));
      assert (forecast->'days'->0->>'cash')::numeric=60 and (forecast->'days'->14->>'cash')::numeric=60,
        'The forecast must count only the retained debt, once';
    end if;
  end loop;

  -- A queued supplier reminder is retired even when the debt remains.
  update mushavo_internal.business_notice_install set launched=tick-interval '2 days';
  insert into mushavo_internal.business_notice_preferences(workspace_id,recipient,push,enabled_from)
    values(company,customer,true,tick-interval '2 days');
  args:=jsonb_build_object('title','Fixture lease','amount','100','currency','USD','party','Fixture property',
    'recurrence','Monthly','date',d,'reminder',0);
  perform public.business_record(company,supplier,'Supplier bill',args);
  perform public.business_record(company,gen_random_uuid(),'settle',jsonb_build_object(
    'bill',supplier,'amount','40','source','Cash','date',d,'due',d));
  perform mushavo_internal.sync_business_finance(company,tick);
  select id into strict notice_id from mushavo_internal.business_notices where workspace_id=company and active
    and kind='supplier_due' and ref='due/'||supplier||'/'||d;
  assert exists(select from mushavo_internal.business_outbox(tick,notice_id) where push);
  perform public.archive_payment_schedule(company,supplier,false,'',d);
  assert not exists(select from mushavo_internal.business_notices where id=notice_id and active);
  -- Simulate an already-running sweep completing late. Delivery rechecks the bill.
  update mushavo_internal.business_notices set active=true,push=true where id=notice_id;
  assert not exists(select from mushavo_internal.business_outbox(tick,notice_id));
  perform mushavo_internal.sync_business_finance(company,tick+interval '1 day');
  assert not exists(select from mushavo_internal.business_notices where id=notice_id and active);
  assert (select used=100 from mushavo_internal.business_budget_used(company,'USD',d,d+90));
  assert cardinality(mushavo_internal.closure_blockers(company))=1;
  perform public.business_record(company,gen_random_uuid(),'settle',jsonb_build_object(
    'bill',supplier,'amount','60','source','Cash','date',d,'due',d));
  assert cardinality(mushavo_internal.closure_blockers(company))=0;

  -- Cancelling a remaining obligation preserves actual spending. Prepaid
  -- services have no further commitment even with Keep selected.
  cancelled:=gen_random_uuid();
  perform public.business_record(company,cancelled,'Supplier bill',args||'{"title":"Fixture rental"}');
  perform public.business_record(company,gen_random_uuid(),'settle',jsonb_build_object(
    'bill',cancelled,'amount','25','source','Cash','date',d,'due',d));
  perform public.archive_payment_schedule(company,cancelled,true,'Balance forgiven',d);
  perform public.business_record(company,bundle,'Supplier bill',args||'{"title":"Prepaid line","due_basis":"payment"}');
  perform public.archive_payment_schedule(company,bundle,false,'',d);
  perform public.business_record(company,future,'Supplier bill',args||
    jsonb_build_object('title','Future invoice','date',d+1,'recurrence','Once-off'));
  perform public.archive_payment_schedule(company,future,false,'',d);
  assert (select used=125 from mushavo_internal.business_budget_used(company,'USD',d,d+90));
  assert cardinality(mushavo_internal.closure_blockers(company))=0;

  -- A deposit preserves that specific future installment, never the entire gap.
  perform public.business_record(company,advance,'Supplier bill',args||
    jsonb_build_object('title','Advance','date',d+7,'recurrence','Every N days','interval',7));
  perform public.business_record(company,gen_random_uuid(),'settle',jsonb_build_object(
    'bill',advance,'amount','10','source','Cash','date',d,'due',d+21));
  perform public.archive_payment_schedule(company,advance,false,'',d);
  assert (select used=0 from mushavo_internal.business_budget_used(company,'USD',d+1,d+20));
  assert (select used=100 from mushavo_internal.business_budget_used(company,'USD',d+21,d+90));
  assert cardinality(mushavo_internal.closure_blockers(company))=1;
end$$;
rollback;

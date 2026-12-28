-- Disposable fixtures only. Query the candidate projections without dispatching.
begin;
set local timezone='UTC';
set local plpgsql.check_asserts=on;
set constraints all immediate;
do $$
declare
  customer uuid:=gen_random_uuid(); login_session uuid:=gen_random_uuid();
  personal uuid; family uuid:=gen_random_uuid(); company uuid:=gen_random_uuid();
  space_id uuid; plan_id uuid; preference_id uuid; bank uuid:=gen_random_uuid();
  supplier_bill uuid:=gen_random_uuid(); notice_id uuid; next_expiry date;
  d date:=current_date; tick timestamptz:=current_date+time '12:00'; forecast jsonb;
  addr text:='renewal-notices@example.invalid';
begin
  assert not has_function_privilege('authenticated','mushavo_internal.business_budget_used(uuid,text,date,date,date)','execute');
  assert not has_function_privilege('anon','mushavo_internal.business_notice_dates(public.bills,date,date)','execute');
  insert into auth.users(id,email,email_confirmed_at) values(customer,addr,now());
  select id into strict personal from public.workspaces where owner_id=customer and kind='Personal';
  insert into public.workspaces(id,owner_id,name,kind,plan,currency,seats,paid_through)
    values(family,customer,'Family trial','Family','Family','USD',5,now()+interval '1 year');
  insert into public.workspaces(id,owner_id,name,kind,plan,currency,seats,paid_through,business_setup_complete,business_preferences)
    values(company,customer,'Company trial','Business','Business','USD',5,now()+interval '1 year',true,'{"timezone":"UTC"}');
  perform set_config('request.jwt.claim.sub',customer::text,true);
  insert into auth.sessions(id,user_id,created_at) values(login_session,customer,now());
  insert into mushavo_internal.android_push_devices(device,recipient,token,session_id,version,prefs)
    values(gen_random_uuid(),customer,'fixture-'||login_session,login_session,'1.3.35','{"enabled":true,"bills":true}');
  update mushavo_internal.android_push_config set overdue_from=now()-interval '10 days';

  foreach space_id in array array[personal,family] loop
    plan_id:=gen_random_uuid();
    insert into public.reminder_preferences(recipient,workspace_id,enabled,timezone,local_time,verified_at,verified_address_hash)
      values(customer,space_id,true,'UTC','00:00',now(),sha256(convert_to(addr,'UTF8'))) returning id into preference_id;
    perform public.save_dashboard_schedule(plan_id,false,space_id,'Phone bundle',20,'USD','Other',
      case when space_id=family then customer end,'Every N days',30,d-3,0,'',null,'payment');
    assert not exists(select from mushavo_internal.android_scheduled_events(tick-interval '2 days',customer,space_id::text)
      where event like 'overdue:%'), 'Expired service counted as debt';
    if space_id=family then
      assert cardinality(mushavo_internal.closure_blockers(family))=0, 'Expired bundle blocked Family closure';
    else
      perform public.create_cashbook_account(bank,personal,'Everyday','Bank','USD',100,d-5);
      perform public.save_payday(gen_random_uuid(),personal,'USD','plan',jsonb_build_object(
        'payday',d+31,'timezone','UTC','accounts',jsonb_build_array(jsonb_build_object('id',bank,'daily','0','reviewed',true))));
      perform public.save_payday(gen_random_uuid(),personal,'USD','fund',jsonb_build_object('account',bank,'bill',plan_id));
      forecast:=public.payday_forecast(personal,'USD',jsonb_build_object(bank::text,'0'));
      assert (forecast->'days'->30->>'cash')::numeric=100, 'Forecast counted an expired service';
    end if;
    perform public.pay_installment(gen_random_uuid(),plan_id,d-3,d,20,'Card','Fixture',null,null,
      (select plan_revision from public.bills where id=plan_id));
    assert not exists(select from mushavo_internal.reminder_candidates(tick+interval '27 days',preference_id));
    assert not exists(select from mushavo_internal.android_scheduled_events(tick+interval '27 days',customer,space_id::text));
    assert (select count(*)=1 from mushavo_internal.reminder_candidates(tick+interval '30 days',preference_id)
      where nominal=d+30 and bill_id=plan_id), 'Email should follow the payment date';
    assert (select count(*)=1 from mushavo_internal.android_scheduled_events(tick+interval '30 days',customer,space_id::text)
      where event like 'due:%'), 'Phone should follow the payment date';
    assert not exists(select from mushavo_internal.android_scheduled_events(tick+interval '31 days',customer,space_id::text));
    if space_id=personal then
      forecast:=public.payday_forecast(personal,'USD',jsonb_build_object(bank::text,'0'));
      assert (forecast->'days'->29->>'cash')::numeric=100 and (forecast->'days'->30->>'cash')::numeric=80,
        'Expected only the next renewal in the forecast';
    end if;
  end loop;

  -- A fixed debt in the same workspace must still block closure and trigger its own summary.
  perform public.save_dashboard_schedule(gen_random_uuid(),false,family,'Lease',100,'USD','Other',customer,'Monthly',1,d-1,0,'');
  assert cardinality(mushavo_internal.closure_blockers(family))=1;
  assert exists(select from mushavo_internal.android_scheduled_events(tick,customer,family::text) where event like 'overdue:%');

  insert into mushavo_internal.business_notice_preferences(workspace_id,recipient,push) values(company,customer,true);
  perform public.business_record(company,supplier_bill,'Supplier bill',jsonb_build_object('title','Prepaid line',
    'amount','20','currency','USD','party','Mobile provider','recurrence','Monthly','date',d-3,'reminder',0,'due_basis','payment'));
  perform mushavo_internal.sync_business_finance(company,tick);
  assert not exists(select from mushavo_internal.business_notices where workspace_id=company and kind='supplier_due' and active);
  assert cardinality(mushavo_internal.closure_blockers(company))=0;
  assert (select used=0 from mushavo_internal.business_budget_used(company,'USD',d-3,d+90));
  perform public.business_record(company,gen_random_uuid(),'settle',jsonb_build_object(
    'bill',supplier_bill,'amount','20','source','Cash','date',d,'due',d-3));
  next_expiry:=(d+interval '1 month')::date;
  assert (select used=40 from mushavo_internal.business_budget_used(company,'USD',d-3,d+90)),
    'Supplier budget should include one payment and one upcoming service renewal';
  assert (select used=20 from mushavo_internal.business_budget_used(company,'USD',d-3,d+90,next_expiry+1)),
    'A missed renewal is not a new commitment';
  tick:=next_expiry+time '12:00';
  perform mushavo_internal.sync_business_finance(company,tick);
  select id into strict notice_id from mushavo_internal.business_notices where workspace_id=company and active
    and kind='supplier_due' and title='Service expires today' and ref='due/'||supplier_bill||'/'||next_expiry;
  assert exists(select from mushavo_internal.business_outbox(tick,notice_id) where push and not mail);
  assert not exists(select from mushavo_internal.business_outbox(tick+interval '1 day',notice_id)),
    'A waiting expiry alert survived its delivery window';
  perform mushavo_internal.sync_business_finance(company,tick+interval '1 day');
  assert not exists(select from mushavo_internal.business_notices where workspace_id=company and kind='supplier_due' and active);
end$$;
rollback;

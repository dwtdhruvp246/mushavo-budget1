-- Isolated migration regression. Original receipt dates and amounts are never
-- rewritten when the next period starts. No external account or payment is used.
begin;
set local timezone='UTC';
set local plpgsql.check_asserts=on;
set constraints all immediate;
create function pg_temp.rkey(n int) returns uuid language sql immutable as $$
  select ('11000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
insert into auth.users(id,email,raw_user_meta_data) values
  (pg_temp.rkey(1),'renewal-owner@example.invalid','{"currency":"USD","full_name":"Example owner"}'),
  (pg_temp.rkey(2),'renewal-peer@example.invalid','{"currency":"USD"}');
update public.workspaces set plan='Personal',paid_through=now()+interval '1 year'
  where owner_id=pg_temp.rkey(1) and kind='Personal';
insert into public.workspaces(id,owner_id,name,kind,plan,currency,seats,paid_through)
  values(pg_temp.rkey(10),pg_temp.rkey(1),'Family trial','Family','Family','USD',5,now()+interval '1 year');
insert into public.workspaces(id,owner_id,name,kind,plan,currency,seats,paid_through,business_setup_complete,business_preferences)
  values(pg_temp.rkey(11),pg_temp.rkey(1),'Business trial','Business','Business','USD',5,now()+interval '1 year',true,'{"timezone":"UTC"}');

set local role authenticated;
select set_config('request.jwt.claim.sub',pg_temp.rkey(1)::text,true);
do $$
declare
  home uuid; family uuid:=pg_temp.rkey(10); co uuid:=pg_temp.rkey(11);
  rent uuid:=pg_temp.rkey(20); phone uuid:=pg_temp.rkey(21); bank uuid:=pg_temp.rkey(22);
  supplier uuid:=pg_temp.rkey(23); posted uuid:=pg_temp.rkey(24);
  space_id uuid; series uuid; row_case record; result jsonb; arg jsonb; revision_no bigint;
begin
  select id into strict home from public.workspaces where owner_id=auth.uid() and kind='Personal';
  assert not has_function_privilege('anon','public.save_dashboard_schedule(uuid,boolean,uuid,text,numeric,text,text,uuid,text,integer,date,integer,text,integer,text)','execute');
  assert not has_column_privilege('authenticated','public.bill_schedule_versions','renewal_due','UPDATE');

  -- Old clients omit both trailing parameters. Paying late leaves the
  -- original anchor and each separate month of rent intact.
  perform public.save_dashboard_schedule(rent,false,home,'Rent',300,'USD','Housing',null,'Monthly',1,'2024-01-02',3,'');
  perform public.record_payment(pg_temp.rkey(30),rent,'2024-01-02','2024-01-15',300,'Cash','Lease');
  assert (select due_basis='scheduled' from public.bills where id=rent);
  assert (select due_basis='scheduled' and renewal_due is null from public.bill_schedule_versions where bill_id=rent);

  -- A late payment, entered in two parts in reverse order. The final
  -- chronological paid date starts the new term. Retrying has no effect.
  for i in 1..2 loop
    perform public.save_dashboard_schedule(phone,false,home,'Prepaid',20,'USD','Other',null,
      'Every N days',30,'2024-01-02',0,'',null,'payment');
  end loop;
  perform public.record_payment(pg_temp.rkey(31),phone,'2024-01-02','2024-01-05',12,'Card','Later part');
  assert (select renewal_due=date '2024-01-02' from public.bill_schedule_versions where bill_id=phone);
  for i in 1..2 loop
    perform public.record_payment(pg_temp.rkey(32),phone,'2024-01-02','2024-01-03',8,'Card','Earlier part');
  end loop;
  assert (select count(*)=2 and sum(amount)=20 and max(paid_date)=date '2024-01-05'
    and bool_and(due_date=date '2024-01-02') from public.payments where bill_id=phone);
  select public.installment_plan(b) into strict result from public.bills b where b.id=phone;
  assert result->'versions'->0 @> '{"first_due":"2024-02-04","cadence":"Once-off","renewal_cadence":"Every N days","due_basis":"payment"}';
  assert result->'slots'->0->>'nominal_due'='2024-01-02';
  -- Correction changes the next expiry, reopening a short payment returns
  -- to the original due date, and completing it again advances only once.
  perform public.edit_personal_payment(pg_temp.rkey(31),0,gen_random_uuid(),12,'2024-01-06','Card','Corrected',null,null,null);
  assert (select renewal_due=date '2024-02-05' from public.bill_schedule_versions where bill_id=phone);
  perform public.edit_personal_payment(pg_temp.rkey(31),1,gen_random_uuid(),10,'2024-01-06','Card','Reopened',null,null,null);
  assert (select renewal_due=date '2024-01-02' from public.bill_schedule_versions where bill_id=phone);
  perform public.edit_personal_payment(pg_temp.rkey(31),2,gen_random_uuid(),12,'2024-01-05','Card','Complete',null,null,null);
  assert (select renewal_due=date '2024-02-04' from public.bill_schedule_versions where bill_id=phone);
  perform public.save_dashboard_schedule(phone,true,home,'Prepaid line',20,'USD','Other',null,
    'Every N days',30,'2024-01-02',0,'Updated from an older client');
  assert (select due_basis='payment' from public.bills where id=phone);
  begin
    perform public.record_payment(gen_random_uuid(),phone,'2024-02-01','2024-02-02',20,'Card','Stale');
    raise exception using errcode='XX000',message='Old calendar date accepted after renewal';
  exception when raise_exception then null; end;

  -- No charges for skipped months. A single linked Cash Out posts the
  -- renewal for the February expiry, paid on 20 April and valid to 20 May.
  perform public.create_cashbook_account(bank,home,'Trial wallet','Cash','USD',200,'2024-01-01');
  select plan_revision into strict revision_no from public.bills where id=phone;
  for i in 1..2 loop
    assert public.post_cashbook_payment(posted,bank,home,phone,'2024-02-04',revision_no,null,20,
      '2024-04-20','Cash','Bundle',null,null,null,20)=posted;
  end loop;
  assert (select count(*)=1 and sum(amount)=-20 from public.movements where payment_id=posted and account_id=bank);
  assert (select count(*)=3 and sum(amount)=40 from public.payments where bill_id=phone);
  begin
    perform public.edit_personal_payment(pg_temp.rkey(31),3,gen_random_uuid(),12,'2024-01-06','Card','Late edit',null,null,null);
    raise exception using errcode='XX000',message='Old correction separated a later paid renewal';
  exception when raise_exception then null; end;
  assert not exists(select from jsonb_array_elements(public.cashbook_payments(bank,home,'2024-03-01')->'unpaid') j
    where j->>'bill_id'=phone::text);
  assert exists(select from jsonb_array_elements(public.cashbook_payments(bank,home,'2024-05-01')->'unpaid') j
    where j->>'bill_id'=phone::text and j->>'due_date'='2024-05-20');

  -- Months are calendar months, with clamping at the destination month end.
  for row_case in select * from (values
    ('Monthly',1,date '2024-01-31',date '2024-02-29'),
    ('Every N months',2,date '2024-01-31',date '2024-03-31'),
    ('Quarterly',1,date '2024-01-31',date '2024-04-30'),
    ('Yearly',1,date '2024-02-29',date '2025-02-28'),
    ('Monthly',1,date '2024-01-05',date '2024-02-05'),
    ('Every N days',7,date '2024-01-01',date '2024-01-08')
  ) test(cadence,span,paid_on,expected) loop
    series:=gen_random_uuid();
    perform public.save_dashboard_schedule(series,false,home,'Calendar trial',5,'USD','Other',null,
      row_case.cadence,row_case.span,'2024-01-02',0,'',null,'payment');
    perform public.record_payment(gen_random_uuid(),series,'2024-01-02',row_case.paid_on,5,'Cash','Calendar');
    assert (select renewal_due=row_case.expected from public.bill_schedule_versions where bill_id=series),
      'Calendar interval failed for '||row_case.cadence;
  end loop;

  -- Starting a renewal at an unpaid date preserves both an earlier paid
  -- installment and a missed fixed installment in Personal and Family.
  foreach space_id in array array[home,family] loop
    series:=case when space_id=home then pg_temp.rkey(40) else pg_temp.rkey(41) end;
    perform public.save_dashboard_schedule(series,false,space_id,'Changing terms',10,'USD','Other',auth.uid(),
      'Monthly',1,'2024-01-02',0,'');
    perform public.record_payment(gen_random_uuid(),series,'2024-01-02','2024-01-06',10,'Cash','Before');
    perform public.edit_installment(gen_random_uuid(),series,'2024-03-02',0,'future',
      '{"cadence":"Every N days","interval":30,"date":"2024-03-02","due_basis":"payment","amount":12}');
    perform public.pay_installment(gen_random_uuid(),series,'2024-03-02','2024-03-05',12,'Cash','After',null,null,1);
    assert (select count(*)=2 and sum(amount)=22 from public.payments where bill_id=series);
    assert exists(select from public.payments where bill_id=series and due_date='2024-01-02' and paid_date='2024-01-06' and amount=10);
    assert exists(select from public.bill_schedule_versions where bill_id=series and starts='2024-03-02'
      and due_basis='payment' and renewal_due='2024-04-04');
  end loop;

  -- Supplier renewals use the same effective payment rule, including
  -- command retries and a reversal returning to the previous expiry.
  perform public.business_record(co,supplier,'Supplier bill','{"title":"Company line","amount":"25","currency":"USD",
    "party":"Test provider","recurrence":"Every N days","interval":30,"date":"2024-01-02","due_basis":"payment"}');
  arg:=jsonb_build_object('bill',supplier,'due','2024-01-02','amount','25','source','Cash','date','2024-01-05');
  for i in 1..2 loop
    perform public.business_record(co,pg_temp.rkey(50),'settle',arg);
  end loop;
  select j into strict result from jsonb_array_elements(public.business_book(co)->'bills') j where j->>'id'=supplier::text;
  assert result->>'due_basis'='payment' and result#>>'{installment_plan,versions,0,first_due}'='2024-02-04';
  begin
    perform public.business_record(co,gen_random_uuid(),'settle',arg||'{"due":"2024-02-01","date":"2024-02-08"}'::jsonb);
    raise exception using errcode='XX000',message='Business accepted an old scheduled date';
  exception when raise_exception then null; end;
  perform public.business_record(co,pg_temp.rkey(51),'settle',arg||'{"due":"2024-02-04","date":"2024-02-08"}'::jsonb);
  assert (select renewal_due=date '2024-03-09' from public.bill_schedule_versions where bill_id=supplier);
  begin
    perform public.business_record(co,gen_random_uuid(),'reverse_settlement',
      jsonb_build_object('record',pg_temp.rkey(50),'reason','Out of order correction'));
    raise exception using errcode='XX000',message='Earlier reversal detached a later paid renewal';
  exception when raise_exception then if sqlerrm not like 'Reverse the later renewal%' then raise; end if; end;
  perform public.business_record(co,gen_random_uuid(),'reverse_settlement',
    jsonb_build_object('record',pg_temp.rkey(51),'reason','Correct latest renewal'));
  select j into strict result from jsonb_array_elements(public.business_book(co)->'bills') j where j->>'id'=supplier::text;
  assert result#>>'{installment_plan,versions,0,first_due}'='2024-02-04';
  assert (select count(*)=2 and count(*) filter(where voided_at is null)=1 from public.payments where bill_id=supplier);
  perform set_config('request.jwt.claim.sub',pg_temp.rkey(2)::text,true);
  assert not exists(select from public.bill_schedule_versions where bill_id=phone);
  begin
    perform public.save_dashboard_schedule(gen_random_uuid(),false,home,'Not mine',1,'USD','Other',null,
      'Monthly',1,'2024-01-02',0,'',null,'payment');
    raise exception 'Another customer could create a renewal';
  exception when insufficient_privilege then null; end;
end$$;
reset role;

-- Inspect the private projections under the isolated database role.
do $$
declare series uuid;
begin
  assert not has_function_privilege('authenticated','mushavo_internal.refresh_renewal()','execute');
  assert (select array_agg(nominal order by nominal)=array['2024-01-02','2024-02-02','2024-03-02']::date[]
    from mushavo_internal.slots(pg_temp.rkey(20),'2024-01-01','2024-03-31'));
  assert (select sum(s.amount)-coalesce(sum(p.amount),0)=600 from mushavo_internal.slots(
      pg_temp.rkey(20),'2024-01-01','2024-03-31') s
    left join public.payments p on p.bill_id=pg_temp.rkey(20) and p.due_date=s.nominal);
  assert (select array_agg(nominal order by nominal)=array['2024-01-02','2024-02-04','2024-05-20']::date[]
    from mushavo_internal.slots(pg_temp.rkey(21),'2024-01-01','2025-12-31'));
  foreach series in array array[pg_temp.rkey(40),pg_temp.rkey(41)] loop
    assert (select array_agg(nominal order by nominal)=array['2024-01-02','2024-02-02','2024-03-02','2024-04-04']::date[]
      from mushavo_internal.slots(series,'2024-01-01','2025-12-31'));
    assert mushavo_internal.due_basis(series,'2024-02-02')='scheduled'
      and mushavo_internal.due_basis(series,'2024-03-02')='payment';
  end loop;
end$$;
rollback;

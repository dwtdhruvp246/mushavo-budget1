-- Disposable Personal and Family corrections. No live receipts, users or balances.
begin;
set constraints all immediate;
set local plpgsql.check_asserts=on;
create function pg_temp.rk(n int) returns uuid language sql immutable as $$
  select ('11300000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
create function pg_temp.rejected(w uuid,p uuid,why text,expected text) returns void language plpgsql as $$
begin
  perform public.reverse_payment(w,p,why);
  raise exception using errcode='XX000',message='Unexpectedly reversed payment';
exception when raise_exception or insufficient_privilege then
  if sqlerrm not ilike expected then raise; end if;
end $$;
do $$begin
  assert has_function_privilege('authenticated','public.reverse_payment(uuid,uuid,text)','execute');
  assert not has_function_privilege('anon','public.reverse_payment(uuid,uuid,text)','execute');
  assert not has_function_privilege('service_role','public.reverse_payment(uuid,uuid,text)','execute');
  assert not has_any_column_privilege('authenticated','public.payments','UPDATE');
end $$;
insert into auth.users(id,email,raw_user_meta_data) values
  (pg_temp.rk(1),'reverse-home@example.invalid','{"currency":"USD","full_name":"Trial Owner"}'),
  (pg_temp.rk(2),'reverse-contributor@example.invalid','{"currency":"USD","full_name":"Trial Payer"}'),
  (pg_temp.rk(3),'reverse-reviewer@example.invalid','{"currency":"USD","full_name":"Trial Reviewer"}'),
  (pg_temp.rk(4),'reverse-viewer@example.invalid','{"currency":"USD"}');
update public.workspaces set plan='Personal',paid_through=now()+interval '1 year'
  where kind='Personal' and owner_id=pg_temp.rk(1);
insert into public.workspaces(id,owner_id,name,kind,plan,currency,seats,paid_through) values
  (pg_temp.rk(10),pg_temp.rk(1),'Household','Family','Family','USD',5,now()+interval '1 year'),
  (pg_temp.rk(11),pg_temp.rk(1),'Company','Business','Business','USD',5,now()+interval '1 year');
insert into public.members(workspace_id,user_id,role) values
  (pg_temp.rk(10),pg_temp.rk(2),'Member'),(pg_temp.rk(10),pg_temp.rk(3),'Reviewer'),(pg_temp.rk(10),pg_temp.rk(4),'Viewer');

set local role authenticated;
select set_config('request.jwt.claim.sub',pg_temp.rk(1)::text,true);
do $$
declare
  home uuid; d date:=current_date; bank uuid:=pg_temp.rk(20);
  bill uuid:=pg_temp.rk(21); first_pay uuid:=pg_temp.rk(22); second_pay uuid:=pg_temp.rk(23);
  reserve uuid:=pg_temp.rk(24); receipt text:=first_pay||'/fixture.pdf'; before_pay public.payments;
  batch uuid; line_id uuid; result jsonb;
begin
  select id into strict home from public.workspaces where kind='Personal' and owner_id=auth.uid();
  perform public.create_cashbook_account(bank,home,'Trial bank','Bank','USD',500,d-1);
  perform public.save_dashboard_schedule(bill,false,home,'Rent',100,'USD','Housing',null,'Monthly',1,d,1,'');
  perform public.manage_set_aside(reserve,bill,d,'create',jsonb_build_object('account',bank,'by',d,'first',d));
  perform public.manage_set_aside(gen_random_uuid(),bill,d,'reserve','{"amount":40}');
  perform public.record_payment(first_pay,bill,d,d,60,'Card','Part one');
  perform public.record_payment(second_pay,bill,d,d,40,'Cash','Part two');
  insert into storage.objects(bucket_id,name,owner_id,metadata)
    values('payment-proofs',receipt,auth.uid()::text,'{"mimetype":"application/pdf","size":500}');
  perform public.attach_proof(first_pay,receipt);
  select * into strict before_pay from public.payments where id=first_pay;
  perform public.save_cashbook_entry(gen_random_uuid(),bank,'Cash Out',null,null,null,first_pay,null,null,'Original debit',null,null);
  assert (select sum(amount)=0 from public.set_aside_entries where target_id=reserve);
  perform pg_temp.rejected(home,first_pay,null,'%reason%');
  perform pg_temp.rejected(home,first_pay,E'\t  xx  ','%reason%');
  perform pg_temp.rejected(home,first_pay,repeat('x',501),'%reason%');
  perform pg_temp.rejected(pg_temp.rk(10),first_pay,'Wrong scope','%unavailable%');
  perform pg_temp.rejected(pg_temp.rk(11),first_pay,'Company','%unavailable%');

  -- Active bank evidence protects both ledgers. Detaching the evidence
  -- leaves the original payment available for an explicit correction.
  batch:=public.stage_statement(gen_random_uuid(),bank,repeat('a',64),'Trial Bank',
    jsonb_build_array(jsonb_build_object('date',d,'net','-60','currency','USD','description','Fixture debit')),
    jsonb_build_object('opening',500,'closing',440,'start',d,'end',d));
  select id into strict line_id from public.statement_lines where batch_id=batch;
  perform public.commit_statement(gen_random_uuid(),batch,
    jsonb_build_object(line_id::text,jsonb_build_object('action','payment','payment',first_pay)));
  assert (select reconciled from public.statement_imports where id=batch);
  perform pg_temp.rejected(home,first_pay,'Wrong debit','%statement match%');
  assert (select voided_at is null from public.payments where id=first_pay);
  assert (select reversal is null from public.movements where payment_id=first_pay);
  perform public.correct_statement_line(gen_random_uuid(),line_id,'Remove statement match');

  for i in 1..2 loop
    perform public.reverse_payment(home,first_pay,'  Incorrect payment  ');
  end loop;
  perform pg_temp.rejected(home,first_pay,'Different reason','%already been reversed%');
  assert (select voided_by=auth.uid() and voided_at is not null and voided_by_name='Trial Owner'
    and void_reason='Incorrect payment' and proof_path=receipt and occurrence_id=before_pay.occurrence_id
    and amount=60 and reference='Part one' and paid_date=d and payer=before_pay.payer
    and recorder=before_pay.recorder and created_at=before_pay.created_at from public.payments where id=first_pay);
  assert exists(select from storage.objects where name=receipt);
  assert (select count(*)=2 and sum(amount) filter(where voided_at is null)=40 from public.payments where bill_id=bill);
  assert (select count(*)=1 and sum(amount)=-60 and bool_and(reversal='Incorrect payment' and notes='Original debit')
    from public.movements where payment_id=first_pay);
  assert (select count(*) filter(where kind='restore')=1 and sum(amount)=40 from public.set_aside_entries where target_id=reserve);
  result:=public.cashbook_payments(bank,home,date_trunc('month',d)::date);
  assert (result->'unpaid'->0->>'amount')::numeric=60 and jsonb_array_length(result->'paid')=1;
  assert result->'paid'->0->>'id'=second_pay::text;
  perform public.record_payment(gen_random_uuid(),bill,d,d,60,'Cash','Replacement');
  assert (select sum(amount)=100 from public.payments where bill_id=bill and voided_at is null);

  -- A reversed purchase keeps its identity and never becomes an unpaid bill.
  perform public.record_purchase(pg_temp.rk(25),home,'Lunch',15,'USD','Food',d,'Cash','Shop','',null);
  perform public.reverse_payment(home,pg_temp.rk(25),'Duplicate purchase');
  perform public.reverse_payment(home,pg_temp.rk(25),'Duplicate purchase');
  assert (select purchase and paused from public.bills where id=pg_temp.rk(25));
  assert not exists(select from jsonb_array_elements(public.cashbook_payments(bank,home,date_trunc('month',d)::date)->'unpaid') j
    where j->>'bill_id'=pg_temp.rk(25)::text);
  perform public.record_purchase(pg_temp.rk(26),home,'Old purchase',9,'USD','Food',d-2,'Cash','Shop','',null);
  perform public.save_payday(gen_random_uuid(),home,'USD','treatment',
    jsonb_build_object('payment',pg_temp.rk(26),'kind','opening balance','account',bank));
  perform pg_temp.rejected(home,pg_temp.rk(26),'Wrong entry','%opening balance%');
  assert (select voided_at is null from public.payments where id=pg_temp.rk(26));

  -- Reversing the latest full payment reopens the original expiry.
  bill:=pg_temp.rk(27);
  perform public.save_dashboard_schedule(bill,false,home,'Phone',20,'USD','Other',null,'Every N days',30,d-60,1,'',null,'payment');
  perform public.record_payment(pg_temp.rk(28),bill,d-60,d-55,20,'Card','First period');
  perform public.record_payment(pg_temp.rk(29),bill,d-25,d-1,20,'Cash','Second period');
  perform pg_temp.rejected(home,pg_temp.rk(28),'Wrong period','%later installment%');
  assert (select renewal_due=d+29 from public.bill_schedule_versions where bill_id=bill);
  perform public.reverse_payment(home,pg_temp.rk(29),'Incorrect renewal');
  assert (select renewal_due=d-25 from public.bill_schedule_versions where bill_id=bill);
  perform public.record_payment(pg_temp.rk(30),bill,d-25,d,20,'Cash','Replacement renewal');
  assert (select renewal_due=d+30 from public.bill_schedule_versions where bill_id=bill);

  -- A correction cannot restart an archived renewal. A fixed installment
  -- paid in advance reopens only if the owner retained its balance.
  perform public.archive_payment_schedule(home,bill,false,null,d);
  perform public.reverse_payment(home,pg_temp.rk(30),'Duplicate renewal');
  assert not exists(select from jsonb_array_elements(public.cashbook_payments(bank,home,date_trunc('month',d-25)::date)->'unpaid') j
    where j->>'bill_id'=bill::text);
  for i in 1..2 loop
    bill:=pg_temp.rk(50+i);
    perform public.save_dashboard_schedule(bill,false,home,'Advance '||i,9,'USD','Other',null,'Monthly',1,d+5,0,'');
    perform public.record_payment(pg_temp.rk(60+i),bill,d+5,d,9,'Cash','Deposit');
    perform public.archive_payment_schedule(home,bill,i=2,'Service ended',d);
    perform public.reverse_payment(home,pg_temp.rk(60+i),'Deposit error');
    result:=public.cashbook_payments(bank,home,date_trunc('month',d+5)::date);
    assert (exists(select from jsonb_array_elements(result->'unpaid') j
      where j->>'bill_id'=bill::text and (j->>'amount')::numeric=9))=(i=1);
    assert (select archived_at is not null and archive_cancel=(i=2) from public.bills where id=bill);
  end loop;
end $$;

do $$
declare
  family uuid:=pg_temp.rk(10); house uuid:=pg_temp.rk(40); reserve uuid:=pg_temp.rk(41);
  wallet uuid:=pg_temp.rk(42); paid uuid:=pg_temp.rk(43); d date:=current_date;
  home uuid; member_home uuid;
begin
  select id into strict home from public.workspaces where kind='Personal' and owner_id=auth.uid();
  perform public.save_dashboard_schedule(house,false,family,'Water',12,'USD','Utilities',pg_temp.rk(2),'Monthly',1,d,1,'');
  perform public.manage_set_aside(reserve,house,d,'create',jsonb_build_object('by',d,'first',d));
  perform set_config('request.jwt.claim.sub',pg_temp.rk(2)::text,true);
  select id into strict member_home from public.workspaces where kind='Personal' and owner_id=auth.uid();
  perform public.create_cashbook_account(wallet,member_home,'Private wallet','Cash','USD',40,d-1);
  perform public.manage_set_aside(gen_random_uuid(),house,d,'reserve','{"amount":5}');
  perform public.post_cashbook_payment(paid,wallet,family,house,d,0,null,12,d,'Cash','Trial',null,'Private note',null,12);
  perform public.manage_set_aside(gen_random_uuid(),house,d,'use',jsonb_build_object('amount',5,'payment',paid));
  perform pg_temp.rejected(family,paid,'Member attempt','%unavailable%');
  perform pg_temp.rejected(home,pg_temp.rk(23),'Not my bill','%unavailable%');
  perform set_config('request.jwt.claim.sub',pg_temp.rk(4)::text,true);
  perform pg_temp.rejected(family,paid,'Viewer attempt','%unavailable%');
  perform set_config('request.jwt.claim.sub',pg_temp.rk(1)::text,true);
  perform pg_temp.rejected(family,paid,'Private debit','Ask the payer%');
  assert not exists(select from public.movements where payment_id=paid);
  assert (select voided_at is null from public.payments where id=paid);
  assert (select sum(amount)=0 from public.set_aside_entries where target_id=reserve);
  perform set_config('request.jwt.claim.sub',pg_temp.rk(2)::text,true);
  assert (select reversal is null and notes='Private note' from public.movements where payment_id=paid);
  perform public.reverse_cash((select id from public.movements where payment_id=paid),'Payer correction');
  perform set_config('request.jwt.claim.sub',pg_temp.rk(3)::text,true);
  perform public.reverse_payment(family,paid,'Household correction');
  perform public.reverse_payment(family,paid,'Household correction');
  assert (select voided_by_name='Trial Reviewer' and payer=pg_temp.rk(2) and voided_by=auth.uid()
    from public.payments where id=paid);
  assert (select sum(amount)=5 and count(*) filter(where kind='restore')=1
    from public.set_aside_entries where target_id=reserve and contributor=pg_temp.rk(2));
  perform set_config('request.jwt.claim.sub',pg_temp.rk(2)::text,true);
  assert (select reversal='Payer correction' and notes='Private note' from public.movements where payment_id=paid);
  perform set_config('request.jwt.claim.sub',pg_temp.rk(1)::text,true);
  perform public.record_payment(pg_temp.rk(44),house,d,d,12,'Card','Replacement');
  perform public.reverse_payment(family,pg_temp.rk(44),'Owner correction');
  assert (select voided_by=auth.uid() from public.payments where id=pg_temp.rk(44));
end $$;

-- Reopening a paid bill must not displace a different Free schedule.
select set_config('request.jwt.claim.sub',pg_temp.rk(4)::text,true);
do $$declare home uuid; d date:=current_date;
begin
  select id into strict home from public.workspaces where kind='Personal' and owner_id=auth.uid();
  perform public.save_dashboard_schedule(pg_temp.rk(70),false,home,'First',10,'USD','Other',null,'Once-off',1,d,0,'');
  perform public.record_payment(pg_temp.rk(71),pg_temp.rk(70),d,d,10,'Cash','Original');
  for i in 1..5 loop
    perform public.save_dashboard_schedule(pg_temp.rk(80+i),false,home,'Monthly '||i,2,'USD','Other',null,'Monthly',1,d,0,'');
  end loop;
  perform pg_temp.rejected(home,pg_temp.rk(71),'Incorrect payment','%Free plan%');
  assert (select voided_at is null from public.payments where id=pg_temp.rk(71));
  perform public.archive_payment_schedule(home,pg_temp.rk(81),true,'Duplicate schedule',d);
  perform public.reverse_payment(home,pg_temp.rk(71),'Incorrect payment');
  assert (select count(*)=5 and bool_and(active) from public.free_payment_states(home));
end $$;
rollback;

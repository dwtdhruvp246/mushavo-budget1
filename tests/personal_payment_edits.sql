-- Disposable owner, peer and shared workspace. No real receipts or account changes.
begin;
set constraints all immediate;
set local plpgsql.check_asserts=on;
create function pg_temp.k(n int) returns uuid language sql immutable as $$
  select ('55000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
create function pg_temp.deny_access(payment uuid) returns void language plpgsql as $$
begin
  begin
    perform public.personal_payment_edit_info(payment);
    raise exception 'Unexpected read access to payment %', payment;
  exception when insufficient_privilege then null; end;
  begin
    perform public.edit_personal_payment(payment,0,gen_random_uuid(),1,'2024-02-28','Cash','Invalid',null,null,null);
    raise exception 'Unexpected edit access to payment %', payment;
  exception when insufficient_privilege then null; end;
end $$;
create function pg_temp.reject_edit(payment uuid, amount numeric, paid date, expected text default '%',
  rev int default 0, intent uuid default gen_random_uuid(), method text default 'Card',
  ref text default 'Invalid', notes text default null) returns void language plpgsql as $$
begin
  perform public.edit_personal_payment(payment,rev,intent,amount,paid,method,ref,notes,null,null);
  raise exception using errcode='XX000',message='Unexpectedly accepted payment edit';
exception when raise_exception then
  if sqlerrm not ilike expected then raise; end if;
end $$;

do $$declare signature text;
begin
  foreach signature in array array['public.personal_payment_edit_info(uuid)',
    'public.edit_personal_payment(uuid,integer,uuid,numeric,date,text,text,text,text,text)'] loop
    assert has_function_privilege('authenticated',signature,'EXECUTE');
    assert not has_function_privilege('anon',signature,'EXECUTE');
  end loop;
  assert not has_any_column_privilege('authenticated','public.payments','INSERT,UPDATE');
  assert not has_table_privilege('authenticated','mushavo_internal.personal_payment_edits','SELECT,INSERT,UPDATE,DELETE');
  assert not has_table_privilege('anon','mushavo_internal.personal_payment_edits','SELECT,INSERT,UPDATE,DELETE');
end $$;
insert into auth.users(id,email,raw_user_meta_data)
  values(pg_temp.k(1),'edit-owner@example.invalid','{"full_name":"Fixture Owner","currency":"USD","currencies":["KWD"]}'),
    (pg_temp.k(2),'edit-peer@example.invalid','{}');
insert into public.workspaces(id,owner_id,name,kind,currency,plan,paid_through,seats)
  values(pg_temp.k(10),pg_temp.k(1),'Home','Family','USD','Family',now()+interval '1 year',5);

set local role authenticated;
select set_config('request.jwt.claim.sub',pg_temp.k(1)::text,true);
do $$
declare
  w uuid; bill uuid:=pg_temp.k(20); first_id uuid:=pg_temp.k(21); second_id uuid:=pg_temp.k(22);
  request_id uuid:=gen_random_uuid(); proof text:=first_id||'/fixture.pdf';
  due date:='2024-02-29'; saved public.payments; prior public.payments; account uuid:=pg_temp.k(30);
begin
  select id into strict w from public.workspaces where kind='Personal' and owner_id=auth.uid();
  perform public.save_dashboard_schedule(bill,false,w,'Water',20.345,'KWD','Utilities',null,'Monthly',1,due,1,'',31);
  perform public.record_payment(first_id,bill,due,due-1,4.567,'Cash','Original',null,'First');
  perform public.record_payment(second_id,bill,due,due,2.222,'Card','Second');
  perform public.record_payment(pg_temp.k(23),bill,'2024-03-31','2024-03-30',20.345,'Cash','Other month');
  insert into storage.objects(bucket_id,name,owner_id,metadata)
    values('payment-proofs',proof,auth.uid()::text,'{"mimetype":"application/pdf","size":500}');
  perform public.attach_proof(first_id,proof);
  select * into strict prior from public.payments where id=first_id;
  assert public.personal_payment_edit_info(first_id) @> '{"locked":false,"revision":0}'::jsonb;
  perform public.edit_personal_payment(first_id,0,gen_random_uuid(),4.567,due-1,'Cash','Original','First',null,null);
  assert (select edit_revision=0 from public.payments where id=first_id);

  -- The adjusted installment, not the original schedule, is the cap. Other months are independent.
  perform public.edit_installment(gen_random_uuid(),bill,due,0,'edit',
    jsonb_build_object('amount',18.345,'date',due,'reason','Updated quote'));
  perform pg_temp.reject_edit(first_id,16.124,due,'%exceeds%');
  perform pg_temp.reject_edit(first_id,1.2345,due,'%amount%');
  perform pg_temp.reject_edit(first_id,0,due,'%amount%');
  perform pg_temp.reject_edit(first_id,null,due,'%amount%');
  perform pg_temp.reject_edit(first_id,1,current_date+1,'%date%');
  perform pg_temp.reject_edit(first_id,1,due,method=>'Unknown');
  perform pg_temp.reject_edit(first_id,1,due,ref=>repeat('a',161));
  perform pg_temp.reject_edit(first_id,1,due,notes=>repeat('a',1001));
  for i in 1..2 loop
    perform public.edit_personal_payment(first_id,0,request_id,16.123,due+1,'EFT','Corrected','Updated',null,null);
  end loop;
  perform pg_temp.reject_edit(first_id,1,due,'%already used%',0,request_id);
  perform pg_temp.reject_edit(first_id,1,due,'%changed%');
  select * into strict saved from public.payments where id=first_id;
  assert (saved.edit_revision,saved.amount,saved.paid_date,saved.method,saved.reference,saved.notes)
    is not distinct from (1,16.123,due+1,'EFT'::text,'Corrected'::text,'Updated'::text);
  assert (saved.bill_id,saved.occurrence_id,saved.due_date,saved.effective_due,saved.payer,saved.recorder,
    saved.responsible_name,saved.payer_name,saved.recorder_name,saved.created_at,saved.proof_path)
    is not distinct from (bill,prior.occurrence_id,due,due,prior.payer,prior.recorder,
    prior.responsible_name,prior.payer_name,prior.recorder_name,prior.created_at,proof);
  assert exists(select from storage.objects where name=proof);
  assert (select count(*)=2 and sum(amount)=18.345 from public.payments where bill_id=bill and due_date=due);
  assert (select amount=20.345 and plan_revision=1 from public.bills where id=bill);
  assert (select count(*)=1 from public.bill_amount_adjustments where occurrence_id=saved.occurrence_id);

  -- Reduce a settled installment and pay the newly outstanding amount exactly once.
  perform public.edit_personal_payment(first_id,1,gen_random_uuid(),15.123,due+1,'EFT','Corrected',null,null,null);
  perform public.pay_installment(pg_temp.k(24),bill,due,due+2,1,'Cash','Rest',null,null,1);
  assert (select sum(amount)=18.345 from public.payments where bill_id=bill and due_date=due);
  perform pg_temp.reject_edit(first_id,15.124,due,'%exceeds%',2);
  -- A delayed retry cannot restore an obsolete amount.
  perform public.edit_personal_payment(first_id,0,request_id,16.123,due+1,'EFT','Corrected','Updated',null,null);
  assert (select edit_revision=2 and amount=15.123 from public.payments where id=first_id);

  -- An active linked debit fixes amount and paid date. Descriptive corrections leave the ledger intact.
  perform public.create_cashbook_account(account,w,'Fixture bank','Bank','KWD',300,due-2);
  perform public.save_cashbook_entry(gen_random_uuid(),account,'Cash Out',null,null,null,second_id,null,null,null,null,null);
  assert public.personal_payment_edit_info(second_id) @> '{"locked":true,"revision":0}'::jsonb;
  perform pg_temp.reject_edit(second_id,2,due,'%Cashbook%');
  perform pg_temp.reject_edit(second_id,2.222,due+1,'%Cashbook%');
  perform public.edit_personal_payment(second_id,0,gen_random_uuid(),2.222,due,'Bank deposit','New ref','New note',null,null);
  assert (select reference='New ref' and notes='New note' and edit_revision=1 from public.payments where id=second_id);
  assert (select count(*)=1 and sum(amount)=-2.222 and min(value_date)=due from public.movements where payment_id=second_id);
  perform public.reverse_cash((select id from public.movements where payment_id=second_id),'Debit reversed');
  assert public.personal_payment_edit_info(second_id) @> '{"locked":false,"revision":1}'::jsonb;

  -- Shared history is outside the Personal commands even for the same owner.
  perform public.save_dashboard_schedule(pg_temp.k(11),false,pg_temp.k(10),'Home',5,'USD','Other',auth.uid(),'Once-off',1,due,0,'');
  perform public.record_payment(pg_temp.k(12),pg_temp.k(11),due,due,3,'Cash','Household');
  perform pg_temp.deny_access(pg_temp.k(12));
  perform set_config('request.jwt.claim.sub',pg_temp.k(2)::text,true);
  perform pg_temp.deny_access(first_id);
  perform pg_temp.deny_access(gen_random_uuid());
  assert not exists(select from storage.objects where name=proof);
  assert not exists(select from public.payments where id=first_id);
end $$;

select set_config('request.jwt.claim.sub',pg_temp.k(1)::text,true);
do $$
declare
  w uuid; one_off uuid:=pg_temp.k(40); original uuid; account uuid:=pg_temp.k(41);
  d date:='2024-03-01'; intent uuid:=gen_random_uuid();
begin
  select id into strict w from public.workspaces where kind='Personal' and owner_id=auth.uid();
  perform public.record_purchase(one_off,w,'Snacks',12.34,'USD','Other',d,'Cash','Original','',null);
  select occurrence_id into strict original from public.payments where id=one_off;
  for i in 1..2 loop
    perform public.edit_personal_payment(one_off,0,intent,9.87,d-1,'Card','Shop','Buy food','Food shop','Groceries');
  end loop;
  assert (select name='Food shop' and category='Groceries' and due_date=d-1 and amount=9.87 and currency='USD'
    from public.bills where id=one_off and purchase=true);
  assert (select count(*)=1 and min(starts)=d-1 and min(first_due)=d-1 and sum(amount)=9.87
    from public.bill_schedule_versions where bill_id=one_off);
  assert (select id=original and nominal_due=d-1 and effective_due=d-1 and amount=9.87
    from public.bill_occurrences where bill_id=one_off);
  assert (select id=one_off and occurrence_id=original and due_date=d-1 and effective_due=d-1 and paid_date=d-1
    and amount=9.87 and edit_revision=1 from public.payments where bill_id=one_off);
  perform public.create_cashbook_account(account,w,'Fixture wallet','Bank','USD',300,d-1);
  perform public.save_payday(gen_random_uuid(),w,'USD','treatment',
    jsonb_build_object('payment',one_off,'kind','opening balance','account',account));
  assert public.personal_payment_edit_info(one_off) @> '{"locked":true,"revision":1}'::jsonb;
  begin
    perform public.edit_personal_payment(one_off,1,gen_random_uuid(),9.87,d,'Card','Shop','Buy food','Food shop','Groceries');
    raise exception 'Moved payment past opening balance';
  exception when raise_exception then if sqlerrm not ilike '%opening balance%' then raise; end if; end;
end $$;

reset role;
do $$begin
  assert (select count(*)=2 and max(revision)=2 from mushavo_internal.personal_payment_edits where payment_id=pg_temp.k(21));
  assert (select actor_id=pg_temp.k(1) and previous_amount=4.567 and previous_paid_date='2024-02-28'
    and previous_method='Cash' and previous_reference='Original' and previous_notes='First'
    from mushavo_internal.personal_payment_edits where payment_id=pg_temp.k(21) and revision=1);
  assert (select previous_name='Snacks' and previous_category='Other' and previous_amount=12.34
    from mushavo_internal.personal_payment_edits where payment_id=pg_temp.k(40) and revision=1);
  assert (select count(*)=4 from mushavo_internal.personal_payment_edits);
end $$;
-- A legacy Cash Out could have read the old payment before a concurrent edit committed.
do $$declare stale record;
begin
  for stale in select * from (values (-4.567,date '2024-03-01'),(-15.123,date '2024-02-28')) t(amount,paid) loop
    begin
      insert into public.movements(workspace_id,account_id,label,currency,value_date,amount,payment_id)
        select workspace_id,id,'Stale debit',currency,stale.paid,stale.amount,pg_temp.k(21)
        from public.accounts where id=pg_temp.k(30);
      raise exception 'Stale debit accepted';
    exception when raise_exception then if sqlerrm not ilike '%payment has changed%' then raise; end if; end;
  end loop;
  assert not exists(select from public.movements where payment_id=pg_temp.k(21));
end $$;
update public.payments set voided_at=now() where id=pg_temp.k(23);
set local role authenticated;
select pg_temp.deny_access(pg_temp.k(23));
reset role;
update public.bills set paused=true where id=pg_temp.k(20);
set local role authenticated;
select pg_temp.deny_access(pg_temp.k(21));
do $$declare w uuid;
begin
  select id into strict w from public.workspaces where owner_id=auth.uid() and kind='Personal';
  perform public.save_dashboard_schedule(pg_temp.k(50),false,w,'Paid',10,'USD','Other',null,'Once-off',1,'2024-03-01',0,'');
  perform public.record_payment(pg_temp.k(51),pg_temp.k(50),'2024-03-01','2024-03-01',10,'Cash','Settled');
  for i in 60..64 loop
    perform public.save_dashboard_schedule(pg_temp.k(i),false,w,'Active '||i,10,'USD','Other',null,'Monthly',1,'2024-03-01',0,'');
  end loop;
  perform pg_temp.reject_edit(pg_temp.k(51),9,'2024-03-01','%Free plan%');
  assert (select count(*)=5 from public.free_payment_states(w) where active);
  assert (select amount=10 and edit_revision=0 from public.payments where id=pg_temp.k(51));
end $$;
reset role;
update public.workspaces set suspended=true where owner_id=pg_temp.k(1) and kind='Personal';
set local role authenticated;
select pg_temp.deny_access(pg_temp.k(51));
rollback;

-- Disposable owner and peer. All entries, reservations and changes roll back.
begin;
set constraints all immediate;
set local plpgsql.check_asserts=on;
create function pg_temp.k(n int) returns uuid language sql immutable as $$
  select ('59000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
create function pg_temp.reject_change(item uuid, target uuid, magnitude numeric, posted date,
  expected text, rev int default 0, intent uuid default gen_random_uuid()) returns void language plpgsql as $$
begin
  perform public.edit_cashbook_entry(item,rev,intent,target,magnitude,posted,'Correction',null,null);
  raise exception using errcode='XX000',message='Unexpectedly accepted a Cashbook edit';
exception when raise_exception then
  if sqlerrm not ilike expected then raise; end if;
end $$;
create function pg_temp.deny_entry(item uuid) returns void language plpgsql as $$
begin
  begin
    perform public.cashbook_edit_info(item);
    raise exception 'Unexpected access to Cashbook edit information';
  exception when insufficient_privilege then null; end;
  begin
    perform public.edit_cashbook_entry(item,0,gen_random_uuid(),pg_temp.k(11),1,current_date,'Denied',null,null);
    raise exception 'Unexpected access to Cashbook editing';
  exception when insufficient_privilege then null; end;
end $$;
create function pg_temp.balance(a uuid) returns numeric language sql stable as $$
  select x.opening+coalesce((select sum(m.amount) from public.movements m
    where m.account_id=x.id and m.reversal is null and m.value_date<=current_date),0)
    from public.accounts x where x.id=a
$$;
do $$declare signature text;
begin
  foreach signature in array array['public.cashbook_edit_info(uuid)',
    'public.edit_cashbook_entry(uuid,integer,uuid,uuid,numeric,date,text,text,text)'] loop
    assert has_function_privilege('authenticated',signature,'EXECUTE');
    assert not has_function_privilege('anon',signature,'EXECUTE');
  end loop;
  assert not has_any_column_privilege('authenticated','public.movements','UPDATE');
  assert not has_table_privilege('authenticated','mushavo_internal.cashbook_edits','SELECT,INSERT,UPDATE,DELETE');
  assert not has_table_privilege('anon','mushavo_internal.cashbook_edits','SELECT,INSERT,UPDATE,DELETE');
end $$;

insert into auth.users(id,email,raw_user_meta_data) values
  (pg_temp.k(1),'cash-edit-owner@example.invalid','{"currency":"USD","currencies":["KWD"]}'),
  (pg_temp.k(2),'cash-edit-peer@example.invalid','{"currency":"USD"}');
insert into public.accounts(id,workspace_id,name,kind,currency,opening,balance_date,archived)
  select pg_temp.k(n),w.id,'Account '||n,'Bank',code,start_amount,current_date-30,n=14
    from (values (11,1,'USD',50),(12,1,'USD',200),(13,1,'KWD',0),(14,1,'USD',0),
      (15,2,'USD',0),(16,1,'USD',0),(17,1,'USD',0)) f(n,owner_no,code,start_amount)
    join public.workspaces w on w.owner_id=pg_temp.k(owner_no) and w.kind='Personal';
insert into public.movements(id,workspace_id,account_id,currency,value_date,amount,label,notes)
  select pg_temp.k(n),a.workspace_id,a.id,a.currency,current_date-5,value,'Entry '||n,'Previous'
    from (values (21,11,50),(22,11,-25),(23,13,1.001),(24,14,8),(25,17,5),(26,17,60),(27,16,70)) f(n,acct,value)
    join public.accounts a on a.id=pg_temp.k(acct);
insert into public.statement_imports(id,workspace_id,account_id,currency,digest,source,period_start,period_end,state,reconciled)
  select pg_temp.k(n),a.workspace_id,a.id,a.currency,repeat('b',64),'Fixture',current_date-10,current_date-4,'posted',true
    from (values (31,11),(32,12),(33,17)) f(n,acct) join public.accounts a on a.id=pg_temp.k(acct);
insert into public.statement_lines(id,batch_id,account_id,row_no,booked,net,description,source,decision)
  values(pg_temp.k(34),pg_temp.k(33),pg_temp.k(17),1,current_date-5,5,'Deposit','Fixture','income');
insert into public.statement_matches(line_id,account_id,part,movement_id,created_movement)
  values(pg_temp.k(34),pg_temp.k(17),'main',pg_temp.k(25),true);
insert into public.payday_plans(workspace_id,currency,next_payday,timezone)
  select workspace_id,currency,current_date+10,'UTC' from public.accounts where id=pg_temp.k(11);
insert into public.payday_plan_accounts(workspace_id,currency,account_id,checked_on)
  select workspace_id,currency,id,current_date from public.accounts where id in (pg_temp.k(11),pg_temp.k(12),pg_temp.k(17));
insert into public.expected_inflows(id,workspace_id,currency,account_id,due_on,amount,label,movement_id)
  select pg_temp.k(35),workspace_id,currency,id,current_date-5,60,'Expected',pg_temp.k(26)
    from public.accounts where id=pg_temp.k(17);

set local role authenticated;
select set_config('request.jwt.claim.sub',pg_temp.k(1)::text,true);
do $$
declare
  wallet uuid:=pg_temp.k(11); bank uuid:=pg_temp.k(12); income uuid:=pg_temp.k(21);
  debit uuid:=pg_temp.k(22); intent uuid:=gen_random_uuid(); d date:=current_date-5;
  stamp timestamptz:=(select created_at from public.movements where id=income);
begin
  assert public.cashbook_edit_info(income) @> '{"revision":0,"locked":false,"account_locked":false}'::jsonb;
  assert pg_temp.balance(wallet)=75 and pg_temp.balance(bank)=200;
  perform pg_temp.reject_change(income,bank,0,d,'%amount%');
  perform pg_temp.reject_change(income,bank,-1,d,'%amount%');
  perform pg_temp.reject_change(income,bank,1.001,d,'%amount%');
  perform pg_temp.reject_change(income,bank,10,null,'%date%');
  perform pg_temp.reject_change(income,pg_temp.k(13),1,d,'%same currency%');
  perform pg_temp.reject_change(income,pg_temp.k(14),1,d,'%active account%');
  perform pg_temp.reject_change(income,pg_temp.k(15),1,d,'%active account%');
  perform public.edit_cashbook_entry(income,0,gen_random_uuid(),wallet,50,d,'Entry 21',null,'Previous');
  assert (select edit_revision=0 from public.movements where id=income);
  for i in 1..2 loop
    perform public.edit_cashbook_entry(income,0,intent,bank,51.23,d+2,'Deposit','Salary','Private');
  end loop;
  assert pg_temp.balance(wallet)=25 and pg_temp.balance(bank)=251.23;
  assert (select edit_revision=1 and created_at=stamp and label='Deposit' and category='Salary'
    and notes='Private' and amount=51.23 and value_date=d+2 from public.movements where id=income);
  assert (select not reconciled from public.statement_imports where id=pg_temp.k(31));
  assert (select reconciled from public.statement_imports where id=pg_temp.k(32));
  assert (select count(*)=2 from public.payday_plan_accounts where account_id in (wallet,bank) and checked_on is null);
  perform pg_temp.reject_change(income,bank,52,d,'%already used%',0,intent);
  perform pg_temp.reject_change(income,bank,52,d,'%changed%');
  perform public.edit_cashbook_entry(income,1,gen_random_uuid(),bank,52,d,'Deposit','Salary',null);
  perform public.edit_cashbook_entry(income,0,intent,bank,51.23,d+2,'Deposit','Salary','Private');
  assert pg_temp.balance(bank)=252;
  assert (select not reconciled from public.statement_imports where id=pg_temp.k(32));
  perform public.edit_cashbook_entry(debit,0,gen_random_uuid(),wallet,10.01,d,'Food',null,null);
  assert pg_temp.balance(wallet)=39.99 and (select amount=-10.01 from public.movements where id=debit);
  perform public.edit_cashbook_entry(pg_temp.k(23),0,gen_random_uuid(),pg_temp.k(13),1.234,d,'Dinars',null,null);
  assert pg_temp.balance(pg_temp.k(13))=1.234;
end $$;

do $$
declare
  w uuid:=(select id from public.workspaces where kind='Personal');
  wallet uuid:=pg_temp.k(11); bank uuid:=pg_temp.k(12); paid uuid:=pg_temp.k(41);
  d date:=current_date-5; item uuid; account_id_value uuid;
begin
  -- Matched, forecast and archived records allow private annotations only.
  foreach item in array array[pg_temp.k(24),pg_temp.k(25),pg_temp.k(26)] loop
    assert public.cashbook_edit_info(item) @> '{"locked":true,"account_locked":true}'::jsonb;
    select account_id into strict account_id_value from public.movements where id=item;
    perform pg_temp.reject_change(item,account_id_value,40,d,'%');
    perform public.edit_cashbook_entry(item,0,gen_random_uuid(),account_id_value,
      (select abs(amount) from public.movements where id=item),d,'Private memo',null,'Updated');
  end loop;
  assert (select reconciled from public.statement_imports where id=pg_temp.k(33));
  assert (select checked_on=current_date from public.payday_plan_accounts where account_id=pg_temp.k(17));
  perform pg_temp.reject_change(pg_temp.k(25),wallet,5,d,'%statement%',1);
  perform pg_temp.reject_change(pg_temp.k(26),wallet,60,d,'%forecast%',1);

  perform public.record_purchase(paid,w,'Lunch',20,'USD','Other',d,'Cash','REF','Original',null);
  perform public.save_cashbook_entry(gen_random_uuid(),wallet,'Cash Out',null,null,null,paid,null,null,null,null,null);
  select id into strict item from public.movements where payment_id=paid;
  assert public.cashbook_edit_info(item) @> '{"locked":true,"account_locked":false}'::jsonb;
  perform pg_temp.reject_change(item,wallet,21,d,'%payment%');
  perform pg_temp.reject_change(item,wallet,20,d+1,'%payment%');
  perform public.edit_cashbook_entry(item,0,gen_random_uuid(),bank,20,d,'Takeaway','Personal','Private note');
  assert (select notes='Original' and amount=20 and paid_date=d from public.payments where id=paid);
  assert (select count(*)=1 and sum(amount)=-20 from public.movements where payment_id=paid);
  assert pg_temp.balance(wallet)=39.99 and pg_temp.balance(bank)=232;
  perform public.reverse_cash(item,'Incorrect posting');
  perform pg_temp.deny_entry(item);
  assert pg_temp.balance(bank)=252;

  -- A concurrent conversion invalidates a manual debit editor, including its notes.
  perform public.record_purchase(pg_temp.k(42),w,'Lunch two',10.01,'USD','Other',d,'Cash','','',null);
  perform public.save_cashbook_entry(gen_random_uuid(),wallet,'Cash Out',null,null,null,pg_temp.k(42),null,null,'Linked',null,pg_temp.k(22));
  perform pg_temp.reject_change(pg_temp.k(22),wallet,10.01,d,'%changed%',1);
  assert (select edit_revision=2 and notes='Linked' from public.movements where id=pg_temp.k(22));

  perform public.save_cashbook_entry(gen_random_uuid(),wallet,'Transfer',5,d,'Pair',null,bank,5,null,null,null);
  for item in select id from public.movements where transfer_id is not null loop
    perform pg_temp.deny_entry(item);
  end loop;
  assert (select count(*)=2 and sum(amount)=0 from public.movements where transfer_id is not null);

  -- Moving or deferring a deposit must not spend reserved money.
  perform public.save_dashboard_schedule(pg_temp.k(50),false,w,'Fees',65,'USD','Other',null,'Once-off',1,current_date,0,'');
  perform public.manage_set_aside(pg_temp.k(51),pg_temp.k(50),current_date,'create',
    jsonb_build_object('account',pg_temp.k(16),'first',current_date,'by',current_date));
  perform public.manage_set_aside(pg_temp.k(52),pg_temp.k(50),current_date,'reserve','{"amount":"65"}'::jsonb);
  perform pg_temp.reject_change(pg_temp.k(27),pg_temp.k(16),64,d,'%set aside%');
  perform pg_temp.reject_change(pg_temp.k(27),pg_temp.k(16),70,current_date+1,'%set aside%');
  perform pg_temp.reject_change(pg_temp.k(27),wallet,70,d,'%set aside%');
  assert pg_temp.balance(pg_temp.k(16))=70;
end $$;
select set_config('request.jwt.claim.sub',pg_temp.k(2)::text,true);
select pg_temp.deny_entry(pg_temp.k(21));
select pg_temp.deny_entry(gen_random_uuid());
reset role;
do $$begin
  assert (select count(*)=2 from mushavo_internal.cashbook_edits where movement_id=pg_temp.k(21));
  assert (select actor_id=pg_temp.k(1) and previous_amount=50 and previous_label='Entry 21'
    and previous_account=pg_temp.k(11) and previous_date=current_date-5 and previous_notes='Previous'
    from mushavo_internal.cashbook_edits where movement_id=pg_temp.k(21) and revision=1);
  assert (select previous_amount=-25 from mushavo_internal.cashbook_edits where movement_id=pg_temp.k(22));
end $$;
update public.workspaces set suspended=true where owner_id=pg_temp.k(1) and kind='Personal';
set local role authenticated;
select set_config('request.jwt.claim.sub',pg_temp.k(1)::text,true);
select pg_temp.deny_entry(pg_temp.k(21));
rollback;

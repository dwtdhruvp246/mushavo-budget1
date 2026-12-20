-- Disposable households, one private ledger and a three-decimal currency.
begin;
set constraints all immediate;
set local plpgsql.check_asserts=on;

create function pg_temp.k(n int) returns uuid language sql immutable as $$
  select ('60000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
create function pg_temp.reject_source(account_id uuid,source_id uuid) returns void language plpgsql as $$
begin
  begin
    perform public.cashbook_payments(account_id,source_id,'2024-03-01');
    raise exception 'Unexpected access to payment source';
  exception when insufficient_privilege then null; end;
  begin
    perform public.post_cashbook_payment(gen_random_uuid(),account_id,source_id,pg_temp.k(20),'2024-02-29',1,
      null,1,'2024-03-02','EFT',null,null,null,null,19);
    raise exception 'Unexpected write to unavailable payment source';
  exception when insufficient_privilege then null; end;
end $$;
create function pg_temp.pay(request_id int,amount numeric,remaining numeric,revision int default 1)
returns uuid language sql as $$
  select public.post_cashbook_payment(pg_temp.k(request_id),pg_temp.k(30),pg_temp.k(10),pg_temp.k(20),
    '2024-02-29',revision,null,amount,'2024-03-02','Card','Ref 46','Shared payment','Private cash note',null,remaining)
$$;
create function pg_temp.link(request_id int,account_no int,payment_no int,amount numeric,convert_id uuid default null)
returns uuid language sql as $$
  select public.post_cashbook_payment(pg_temp.k(request_id),pg_temp.k(account_no),pg_temp.k(10),pg_temp.k(20),
    '2024-02-29',0,pg_temp.k(payment_no),amount,'2024-03-01',null,null,null,null,convert_id,null)
$$;
do $$declare signature text;
begin
  foreach signature in array array['public.cashbook_payments(uuid,uuid,date)',
    'public.post_cashbook_payment(uuid,uuid,uuid,uuid,date,bigint,uuid,numeric,date,text,text,text,text,uuid,numeric)']
  loop
    assert has_function_privilege('authenticated',signature,'EXECUTE');
    assert not has_function_privilege('anon',signature,'EXECUTE');
    assert not has_function_privilege('service_role',signature,'EXECUTE');
  end loop;
  assert not has_function_privilege('authenticated','mushavo_internal.cashbook_payment_source(uuid,uuid)','EXECUTE');
end $$;
insert into auth.users(id,email,raw_user_meta_data) values
  (pg_temp.k(1),'fixture-owner@example.invalid','{"full_name":"Family owner","currency":"KWD"}'),
  (pg_temp.k(2),'fixture-member@example.invalid','{"full_name":"Assigned member","currency":"KWD"}'),
  (pg_temp.k(3),'fixture-other@example.invalid','{"full_name":"Other person","currency":"KWD"}');
insert into public.workspaces(id,owner_id,name,kind,plan,currency,seats,paid_through)
values (pg_temp.k(10),pg_temp.k(1),'Household','Family','Family','KWD',5,now()+interval '1 year'),
       (pg_temp.k(11),pg_temp.k(2),'Company','Business','Business','KWD',5,now()+interval '1 year');
insert into public.members(workspace_id,user_id,role) values(pg_temp.k(10),pg_temp.k(2),'Member');
insert into public.accounts(id,workspace_id,name,kind,currency,opening,balance_date)
select pg_temp.k(n),w.id,'Wallet '||n,'Cash',case when n=32 then 'USD' else 'KWD' end,50,'2024-03-01'
from public.workspaces w cross join generate_series(30,32) n
where w.owner_id=pg_temp.k(2) and w.kind='Personal';
insert into public.movements(id,workspace_id,account_id,label,currency,amount,value_date,notes)
select pg_temp.k(40),workspace_id,id,'Paid earlier','KWD',-1.234,'2024-03-01','Personal note'
from public.accounts where id=pg_temp.k(30);

set local role authenticated;
select set_config('request.jwt.claim.sub',pg_temp.k(1)::text,true);
do $$
declare f uuid:=pg_temp.k(10);
begin
  perform public.save_dashboard_schedule(pg_temp.k(20),false,f,'School fees',20.345,'KWD','School',
    pg_temp.k(2),'Once-off',1,'2024-02-29',2,'');
  perform public.save_dashboard_schedule(pg_temp.k(21),false,f,'Owner bill',9,'KWD','Other',
    pg_temp.k(1),'Once-off',1,'2024-03-02',2,'');
  perform public.edit_installment(gen_random_uuid(),pg_temp.k(20),'2024-02-29',0,'edit',
    '{"date":"2024-03-03","amount":20.345}');
  -- The owner records both. Responsibility, recorder and payer are distinct.
  perform public.pay_installment(pg_temp.k(50),pg_temp.k(20),'2024-02-29','2024-03-01',
    1.234,'EFT','Paid by member',pg_temp.k(2),'Fixture payment',1);
  perform public.pay_installment(pg_temp.k(51),pg_temp.k(20),'2024-02-29','2024-03-01',
    0.111,'EFT','Paid by owner',pg_temp.k(1),null,1);
  perform public.record_payment(pg_temp.k(52),pg_temp.k(21),'2024-03-02','2024-03-02',
    1,'Cash',null,pg_temp.k(2));
  perform pg_temp.reject_source(pg_temp.k(30),f);
end $$;
select set_config('request.jwt.claim.sub',pg_temp.k(2)::text,true);
do $$
declare
  f uuid:=pg_temp.k(10); wallet uuid:=pg_temp.k(30); due date:='2024-02-29';
  items jsonb; original public.payments; saved public.payments;
begin
  perform pg_temp.reject_source(wallet,pg_temp.k(11));
  assert public.cashbook_payments(pg_temp.k(32),f,'2024-03-01')='{"paid":[],"unpaid":[]}'::jsonb;
  assert public.cashbook_payments(wallet,f,'2024-02-01')->'unpaid'='[]'::jsonb;
  items:=public.cashbook_payments(wallet,f,'2024-03-01');
  assert jsonb_array_length(items->'paid')=2 and jsonb_array_length(items->'unpaid')=1;
  assert items->'unpaid'->0 @> '{"name":"School fees","due_date":"2024-02-29","effective_due":"2024-03-03",
    "revision":1,"currency":"KWD","responsible_name":"Assigned member","amount":"19.000","paid_amount":"1.345","total":"20.345"}';
  assert items->'paid'->0 @> '{"can_link":true,"amount":"1.234","method":"EFT","reference":"Paid by member",
    "notes":"Fixture payment","payer_name":"Assigned member","recorder_name":"Family owner","has_receipt":false}';
  assert items->'paid'->1 @> '{"can_link":false,"amount":"0.111","payer_name":"Family owner"}';
  assert not (items->'paid'->0 ? 'proof_path');
  begin
    perform pg_temp.link(60,30,51,0.111);
    raise exception 'Debited a different payer';
  exception when raise_exception then if sqlerrm not like 'This payment is unavailable%' then raise; end if; end;
  begin
    perform public.post_cashbook_payment(gen_random_uuid(),wallet,f,pg_temp.k(21),'2024-03-02',0,
      pg_temp.k(52),1,'2024-03-02',null,null,null,null,null,null);
    raise exception 'Payer linked a bill assigned to someone else';
  exception when insufficient_privilege then null; end;
  begin
    perform pg_temp.link(61,30,50,1.234);
    raise exception 'Doubled an existing debit';
  exception when raise_exception then if sqlerrm not like 'A matching manual%' then raise; end if; end;
  select * into strict original from public.payments where id=pg_temp.k(50);
  for i in 1..2 loop
    assert pg_temp.link(61,30,50,1.234,pg_temp.k(40))=pg_temp.k(50);
  end loop;
  select * into strict saved from public.payments where id=pg_temp.k(50);
  assert saved is not distinct from original;
  assert (select count(*)=1 from public.movements where account_id=wallet);
  assert (select notes='Personal note' and edit_revision=1 and source_name='School fees' and payment_id=pg_temp.k(50)
    from public.movements where id=pg_temp.k(40));
  begin
    perform pg_temp.link(62,31,50,1.234);
    raise exception 'Linked twice across accounts';
  exception when raise_exception then if sqlerrm<>'This payment is already linked.' then raise; end if; end;

  -- Roll back the new payment and its request key if the debit cannot post.
  begin
    perform public.post_cashbook_payment(pg_temp.k(63),wallet,f,pg_temp.k(20),due,1,
      null,9.1,'2024-03-02','Card',null,null,null,pg_temp.k(40),19);
    raise exception 'Accepted a stale converted debit';
  exception when raise_exception then if sqlerrm not like 'The selected manual%' then raise; end if; end;
  assert not exists(select from public.payments where id=pg_temp.k(63));
  begin
    perform pg_temp.pay(63,9.1,19,0);
    raise exception 'Stale schedule revision accepted';
  exception when raise_exception then if sqlerrm not like 'Refresh this installment%' then raise; end if; end;
  for i in 1..2 loop
    assert pg_temp.pay(63,9.1,19)=pg_temp.k(63);
  end loop;
  assert (select count(*)=1 from public.movements where payment_id=pg_temp.k(63) and amount=-9.1
    and notes='Private cash note' and source_due_date=due);
  assert (select amount=9.1 and reference='Ref 46' and method='Card' and notes='Shared payment'
    and payer=auth.uid() and recorder=auth.uid() and effective_due='2024-03-03'
    from public.payments where id=pg_temp.k(63));
  items:=public.cashbook_payments(wallet,f,'2024-03-01');
  assert jsonb_array_length(items->'paid')=1 and items->'paid'->0->>'can_link'='false';
  assert (items->'unpaid'->0->>'amount')::numeric=9.9;
  begin
    perform pg_temp.pay(63,1,9.9);
    raise exception 'Changed payload reused a request key';
  exception when raise_exception then if sqlerrm not like 'This request identifier%' then raise; end if; end;
  begin
    perform pg_temp.pay(64,1,19);
    raise exception 'Stale remaining amount accepted';
  exception when raise_exception then if sqlerrm not like 'The outstanding amount%' then raise; end if; end;
  perform pg_temp.pay(64,9.9,9.9);
  assert public.cashbook_payments(wallet,f,'2024-03-01')->'unpaid'='[]'::jsonb;
  assert (select sum(amount)=20.345 from public.payments where bill_id=pg_temp.k(20));
  assert (select sum(amount)=-20.234 from public.movements where account_id=wallet and reversal is null);
  perform public.reverse_cash(pg_temp.k(40),'Wrong account');
  begin
    perform pg_temp.link(61,30,50,1.234,pg_temp.k(40));
    raise exception 'Replayed a reversed debit';
  exception when raise_exception then if sqlerrm not like 'This posting has since changed%' then raise; end if; end;
  assert pg_temp.link(65,31,50,1.234)=pg_temp.k(50);
  assert (select count(*)=1 from public.movements where payment_id=pg_temp.k(50) and reversal is null);
end $$;

-- Personal links reject stale edits and respect the opening balance.
do $$
declare
  home uuid:=(select id from public.workspaces where owner_id=auth.uid() and kind='Personal');
  wallet uuid:=pg_temp.k(30); due date:='2024-03-01';
begin
  perform public.save_dashboard_schedule(pg_temp.k(22),false,home,'Water',6,'KWD','Utilities',null,'Monthly',1,due,1,'');
  perform public.post_cashbook_payment(pg_temp.k(66),wallet,home,pg_temp.k(22),due,0,
    null,2,due,'Cash',null,null,null,null,6);
  perform public.record_payment(pg_temp.k(53),pg_temp.k(22),due,due,1,'Cash','Original');
  perform public.record_payment(pg_temp.k(54),pg_temp.k(22),due,due,1,'Cash','Opening');
  perform public.save_payday(gen_random_uuid(),home,'KWD','treatment',
    jsonb_build_object('account',wallet,'payment',pg_temp.k(54),'kind','opening balance'));
  assert jsonb_array_length(public.cashbook_payments(wallet,home,due)->'paid')=1;
  begin
    perform public.post_cashbook_payment(gen_random_uuid(),wallet,home,pg_temp.k(22),due,0,
      pg_temp.k(54),1,due,null,null,null,null,null,null);
    raise exception 'Duplicated an opening balance';
  exception when raise_exception then if sqlerrm not like 'This payment is already accounted%' then raise; end if; end;
  begin
    perform public.save_cashbook_entry(gen_random_uuid(),wallet,'Cash Out',null,null,null,pg_temp.k(54),null,null,null,null,null);
    raise exception 'The previous Cashbook client duplicated an opening balance';
  exception when raise_exception then if sqlerrm not like 'This payment is already accounted%' then raise; end if; end;
  perform public.edit_personal_payment(pg_temp.k(53),0,gen_random_uuid(),1,due,'Cash','Updated',null,null,null);
  begin
    perform public.post_cashbook_payment(gen_random_uuid(),wallet,home,pg_temp.k(22),due,0,
      pg_temp.k(53),1,due,null,null,null,null,null,null);
    raise exception 'Accepted a stale payment';
  exception when raise_exception then if sqlerrm not like 'This payment is unavailable%' then raise; end if; end;
  perform public.post_cashbook_payment(gen_random_uuid(),wallet,home,pg_temp.k(22),due,1,
    pg_temp.k(53),1,due,null,null,null,null,null,null);
  assert public.cashbook_payments(wallet,home,due)->'paid'='[]'::jsonb;
end $$;

-- Expiration leaves a Viewer role. Removal retains the schedule assignment.
-- Neither state should allow loading or posting assigned Family payments.
reset role;
update public.workspaces set paid_through=now()-interval '1 day' where id=pg_temp.k(10);
set local role authenticated;
select pg_temp.reject_source(pg_temp.k(30),pg_temp.k(10));
reset role;
update public.workspaces set paid_through=now()+interval '1 year' where id=pg_temp.k(10);
set local role authenticated;
select set_config('request.jwt.claim.sub',pg_temp.k(1)::text,true);
do $$begin
  assert not exists(select from public.movements where account_id=pg_temp.k(30));
  assert not exists(select from public.accounts where id=pg_temp.k(30));
  assert (select notes='Shared payment' from public.payments where id=pg_temp.k(63));
  perform public.remove_member(pg_temp.k(10),pg_temp.k(2));
end $$;
select set_config('request.jwt.claim.sub',pg_temp.k(2)::text,true);
select pg_temp.reject_source(pg_temp.k(30),pg_temp.k(10));
do $$begin
  assert (select count(*)=1 from public.movements where payment_id=pg_temp.k(63) and amount=-9.1);
end $$;
rollback;

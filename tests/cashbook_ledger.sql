begin;
set constraints all immediate;
insert into auth.users(id,email) values
 ('14000000-0000-4000-a000-000000000001','ledger-owner@example.invalid'),
 ('14000000-0000-4000-a000-000000000002','ledger-other@example.invalid');

insert into public.accounts(id,workspace_id,name,kind,currency,opening,balance_date)
select account.id,w.id,account.name,'Bank',account.currency,account.opening,current_date
from public.workspaces w cross join (values
 ('14000000-0000-4000-b000-000000000001'::uuid,'Wallet','USD',500),
 ('14000000-0000-4000-b000-000000000002'::uuid,'Bank','USD',0),
 ('14000000-0000-4000-b000-000000000003'::uuid,'Dinars','KWD',0)
) account(id,name,currency,opening) where w.owner_id='14000000-0000-4000-a000-000000000001' and w.kind='Personal';

set local role authenticated;
select set_config('request.jwt.claim.sub','14000000-0000-4000-a000-000000000001',true);
select public.record_purchase('14000000-0000-4000-c000-000000000001',
 (select id from public.workspaces where kind='Personal'),'Fixture water',40,'USD','Utilities',current_date,'Cash','','',null);
do $$
declare
 workspace_id uuid:=(select id from public.workspaces where kind='Personal');
 intent uuid:=gen_random_uuid();
begin
 perform public.create_cashbook_account(intent,workspace_id,'New cash','Other','USD',-10,current_date);
 perform public.create_cashbook_account(intent,workspace_id,'New cash','Other','USD',-10,current_date);
 if (select count(*) from public.accounts where id=intent and opening=-10)<>1 then raise exception 'account creation replay';end if;
 begin
  perform public.create_cashbook_account(intent,workspace_id,'Changed','Other','USD',-10,current_date);
  raise exception 'expected account intent check';
 exception when others then if sqlerrm<>'This request was already used for another account.' then raise;end if;end;
 begin
  perform public.create_cashbook_account(gen_random_uuid(),workspace_id,'Unsupported','Cash','EUR',0,current_date);
  raise exception 'expected enabled currency check';
 exception when others then if sqlerrm<>'Choose an enabled workspace currency.' then raise;end if;end;
end;$$;
do $$
declare
 wallet uuid:='14000000-0000-4000-b000-000000000001';
 bank uuid:='14000000-0000-4000-b000-000000000002';
 kwd uuid:='14000000-0000-4000-b000-000000000003';
 paid uuid:='14000000-0000-4000-c000-000000000001';
 request_key uuid:=gen_random_uuid();
begin
 perform public.save_cashbook_entry(request_key,wallet,'Cash In',50,current_date,'Salary',null,null,null,'November','Income',null);
 perform public.save_cashbook_entry(request_key,wallet,'Cash In',50,current_date,'Salary',null,null,null,'November','Income',null);
 if (select count(*) from public.movements where account_id=wallet)<>1 then raise exception 'duplicate request'; end if;
 begin
  perform public.save_cashbook_entry(request_key,wallet,'Cash In',55,current_date,'Salary',null,null,null,'November','Income',null);
  raise exception 'expected fingerprint check';
 exception when others then if sqlerrm not like 'This request was already used%' then raise;end if;end;
 begin
  perform public.save_cashbook_entry(gen_random_uuid(),kwd,'Cash Out',null,null,null,paid,null,null,null,null,null);
  raise exception 'expected currency check';
 exception when others then if sqlerrm not like 'Choose a recorded payment%' then raise;end if;end;
 perform public.save_cashbook_entry(gen_random_uuid(),wallet,'Cash Out',null,null,null,paid,null,null,null,null,null);
 if (select sum(amount)+500 from public.movements where account_id=wallet and reversal is null)<>510 then raise exception 'wrong linked balance'; end if;
 if not exists(select from public.movements where payment_id=paid and source_name='Fixture water' and source_due_date=current_date and created_at is not null) then raise exception 'missing source';end if;
 perform public.reverse_cash((select id from public.movements where payment_id=paid),'Incorrect account');
 if (select sum(amount)+500 from public.movements where account_id=wallet and reversal is null)<>550 then raise exception 'wrong reversed balance'; end if;
 begin
  perform public.save_cashbook_entry(gen_random_uuid(),wallet,'Transfer',100,current_date,'Transfer',null,bank,99,null,null,null);
  raise exception 'expected equal currencies check';
 exception when others then if sqlerrm not like 'Choose a different receiving account%' then raise; end if;end;
 perform public.save_cashbook_entry(gen_random_uuid(),wallet,'Transfer',100,current_date,'Transfer',null,bank,100,null,null,null);
 if (select sum(amount)+500 from public.movements where account_id=wallet and reversal is null)<>450
   or (select sum(amount) from public.movements where account_id=bank and reversal is null)<>100 then raise exception 'wrong paired balances'; end if;
 perform public.reverse_cash((select id from public.movements where account_id=bank limit 1),'Void transfer');
 if (select count(*) from public.movements where transfer_id is not null and reversal='Void transfer')<>2 then raise exception 'incomplete paired reversal';end if;
 perform public.save_cashbook_entry(gen_random_uuid(),wallet,'Transfer',5,current_date,'Exchange',null,kwd,1.234,'FX desk',null,null);
 if (select sum(amount) from public.movements where account_id=kwd and reversal is null)<>1.234 then raise exception 'lost FX precision'; end if;
end;$$;

-- Exercise conversion of a pre-existing manual debit with the same account, paid date and amount.
reset role;
insert into public.movements(id,account_id,workspace_id,label,currency,value_date,amount)
select '14000000-0000-4000-d000-000000000001',id,workspace_id,'Earlier manual water','USD',current_date,-40
from public.accounts where id='14000000-0000-4000-b000-000000000001';
set local role authenticated;
do $$
declare
 wallet uuid:='14000000-0000-4000-b000-000000000001';
 paid uuid:='14000000-0000-4000-c000-000000000001';
 old_id uuid:='14000000-0000-4000-d000-000000000001';
 before_count int;
begin
 select count(*) into before_count from public.movements where account_id=wallet;
 begin
  perform public.save_cashbook_entry(gen_random_uuid(),wallet,'Cash Out',null,null,null,paid,null,null,'Confirmed',null,null);
  raise exception 'expected consent check';
 exception when others then if sqlerrm not like 'A matching manual Cash Out%' then raise;end if;end;
 perform public.save_cashbook_entry(gen_random_uuid(),wallet,'Cash Out',null,null,null,paid,null,null,'Confirmed',null,old_id);
 if (select count(*) from public.movements where account_id=wallet)<>before_count or
    not exists(select from public.movements where id=old_id and amount=-40 and payment_id=paid and notes='Confirmed') then
  raise exception 'conversion added a debit or lost the original'; end if;
 begin
  perform public.save_cashbook_entry(gen_random_uuid(),wallet,'Cash Out',null,null,null,paid,null,null,null,null,null);
  raise exception 'expected active link check';
 exception when others then if sqlerrm<>'This payment is already linked.' then raise;end if;end;
 perform public.archive_cashbook_account(wallet);
 begin
  perform public.save_cashbook_entry(gen_random_uuid(),wallet,'Cash In',1,current_date,'Archived',null,null,null,null,null,null);
  raise exception 'expected archived account check';
 exception when others then if sqlerrm<>'Choose an active Cashbook account.' then raise;end if;end;
end;$$;
select set_config('request.jwt.claim.sub','14000000-0000-4000-a000-000000000002',true);
do $$begin
 begin
  perform public.archive_cashbook_account('14000000-0000-4000-b000-000000000002');
  raise exception 'expected ownership check';
 exception when others then if sqlerrm<>'Cashbook account unavailable.' then raise;end if;end;
end;$$;
reset role;
delete from public.payments where id='14000000-0000-4000-c000-000000000001';
do $$begin
 if not exists(select from public.movements where id='14000000-0000-4000-d000-000000000001'
   and payment_id is null and source_name='Fixture water' and source_due_date=current_date and amount=-40) then
  raise exception 'deleting a source lost history'; end if;
end;$$;
rollback;

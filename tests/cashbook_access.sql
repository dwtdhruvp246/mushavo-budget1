-- Synthetic Personal and Family workspaces. Every change is rolled back.
begin;
set constraints all immediate;
set local plpgsql.check_asserts=on;
set local timezone='Pacific/Auckland';
-- Match the simulated phone to this session's calendar day. Without the
-- normal client header, UTC can still be yesterday in this expiry fixture.
select set_config('request.headers','{"x-client-info":"mushavo-budget/1 tz=Pacific/Auckland"}',true);
create function pg_temp.k(n int) returns uuid language sql immutable as $$
  select ('61000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
create function pg_temp.home() returns uuid language sql stable as $$
  select id from public.workspaces where owner_id=auth.uid() and kind='Personal'
$$;
create function pg_temp.check_cash(expected text,allowed boolean) returns void language plpgsql as $$
declare state jsonb:=public.cashbook_access(pg_temp.home());
begin
  assert state->>'reason'=expected and (state->>'allowed')::boolean=allowed;
  assert (state->>'server_time')::timestamptz=statement_timestamp();
  assert (state->>'expires_at')::timestamptz=(select cashbook_trial_ends_at from public.workspaces where id=pg_temp.home());
end $$;
create function pg_temp.block_cash() returns void language plpgsql as $$
begin
  perform public.save_cashbook_entry(pg_temp.k(21),pg_temp.k(10),'Cash In',7,current_date,
    'Retry deposit',null,null,null,null,null,null);
  raise exception 'Accepted a deposit without Cashbook access';
exception when insufficient_privilege then
  if sqlerrm not like 'Cashbook is read-only.%' then raise; end if;
end $$;

do $$ begin
  assert has_function_privilege('authenticated','public.cashbook_access(uuid)','EXECUTE');
  assert not has_function_privilege('anon','public.cashbook_access(uuid)','EXECUTE');
  assert not has_function_privilege('service_role','public.cashbook_access(uuid)','EXECUTE');
  assert not has_function_privilege('authenticated','mushavo_internal.guard_cashbook_change()','EXECUTE');
  assert not has_column_privilege('authenticated','public.workspaces','cashbook_trial_ends_at','INSERT,UPDATE');
end $$;
insert into auth.users(id,email,raw_user_meta_data) values
  (pg_temp.k(1),'trial-member@example.invalid','{"currency":"USD","cashbook_trial_ends_at":"2099-01-01"}'),
  (pg_temp.k(2),'trial-owner@example.invalid','{"currency":"USD"}');
insert into public.workspaces(id,owner_id,kind,plan,name,paid_through) values
  (pg_temp.k(3),pg_temp.k(2),'Family','Family','Shared home',now()+interval '1 year'),
  (pg_temp.k(4),pg_temp.k(1),'Business','Business','Office',now()+interval '1 year');
select set_config('test.other_home',(select id::text from public.workspaces
  where owner_id=pg_temp.k(2) and kind='Personal'),true);

set local role authenticated;
select set_config('request.jwt.claim.sub',pg_temp.k(1)::text,true);
select pg_temp.check_cash('trial',true);
do $$ declare state jsonb:=public.cashbook_access(pg_temp.home());
begin
  assert (state->>'days_left')::int=30;
  assert (state->>'expires_at')::timestamptz between now()+interval '720 hours' and statement_timestamp()+interval '720 hours';
  begin perform public.cashbook_access(current_setting('test.other_home')::uuid);
    raise exception 'Another Personal trial was visible';
  exception when insufficient_privilege then null; end;
  begin perform public.cashbook_access(pg_temp.k(4)); raise exception 'Business granted a Personal trial';
  exception when insufficient_privilege then null; end;
  begin update public.workspaces set cashbook_trial_ends_at=now()+interval '1 year' where id=pg_temp.home();
    raise exception 'Customer extended the trial';
  exception when insufficient_privilege then null; end;
end $$;
select public.create_cashbook_account(pg_temp.k(10),pg_temp.home(),'Bank','Bank','USD',100,current_date-1);
select public.create_cashbook_account(pg_temp.k(11),pg_temp.home(),'Wallet','Cash','USD',0,current_date-1);
select public.save_cashbook_entry(pg_temp.k(20),pg_temp.k(10),'Cash In',8,current_date,'Deposit',null,null,null,null,null,null);
select public.stage_statement(pg_temp.k(30),pg_temp.k(10),repeat('a',64),'Bank',
  jsonb_build_array(jsonb_build_object('currency','USD','date',current_date,'net',8,'description','Deposit')),'{}');
reset role;
update public.workspaces set cashbook_trial_ends_at=statement_timestamp()+interval '2 hours',created_at=null where id=pg_temp.home();
set local role authenticated;
do $$begin assert public.cashbook_access(pg_temp.home()) @> '{"reason":"trial","days_left":1,"allowed":true}'; end $$;
reset role;
update public.workspaces set cashbook_trial_ends_at=statement_timestamp() where id=pg_temp.home();
select set_config('test.deadline',(select cashbook_trial_ends_at::text from public.workspaces where id=pg_temp.home()),true);

-- The trial expired. Spending can still be recorded outside Cashbook. A
-- rejected combined payment must leave neither the payment nor the debit.
set local role authenticated;
select pg_temp.check_cash('expired',false);
select pg_temp.block_cash();
select public.save_dashboard_schedule(pg_temp.k(40),false,pg_temp.home(),'Bill',10,'USD','Other',
  null,'Once-off',1,current_date,0,'');
do $$
declare
  account uuid:=pg_temp.k(10);
  entry uuid:=(select id from public.movements where account_id=account);
  line_id uuid:=(select id from public.statement_lines where batch_id=pg_temp.k(30));
begin
  assert public.cashbook_access(pg_temp.home())->>'days_left'='0';
  assert entry is not null and line_id is not null;
  begin insert into public.accounts(workspace_id,name,kind,currency,opening,balance_date)
    values(pg_temp.home(),'Direct','Bank','USD',0,current_date);
    raise exception 'Direct insert bypassed expiry';
  exception when insufficient_privilege then null; end;
  begin perform public.create_cashbook_account(pg_temp.k(12),pg_temp.home(),'Extra','Cash','USD',0,current_date);
    raise exception 'Account created after expiry';
  exception when insufficient_privilege then null; end;
  begin perform public.archive_cashbook_account(account); raise exception 'Archived after expiry';
  exception when insufficient_privilege then null; end;
  begin perform public.cash_entry_once(pg_temp.k(22),account,'Cash In',1,current_date,'Old client',null,null,null);
    raise exception 'Legacy endpoint bypassed expiry';
  exception when insufficient_privilege then null; end;
  begin perform public.save_cashbook_entry(pg_temp.k(23),account,'Transfer',1,current_date,'Transfer',null,pg_temp.k(11),1,null,null,null);
    raise exception 'Transfer bypassed expiry';
  exception when insufficient_privilege then null; end;
  begin perform public.reverse_cash(entry,'Correction'); raise exception 'Reversed after expiry';
  exception when insufficient_privilege then null; end;
  begin perform public.edit_cashbook_entry(entry,0,pg_temp.k(24),account,10,current_date,'Updated',null,null);
    raise exception 'Edited after expiry';
  exception when insufficient_privilege then null; end;
  begin perform public.stage_statement(pg_temp.k(31),account,repeat('b',64),'Bank',
      jsonb_build_array(jsonb_build_object('currency','USD','date',current_date,'net',9,'description','Another')),'{}');
    raise exception 'Staged an import after expiry';
  exception when insufficient_privilege then null; end;
  begin perform public.commit_statement(pg_temp.k(32),pg_temp.k(30),jsonb_build_object(line_id::text,jsonb_build_object('action','ignore')));
    raise exception 'Posted a pending statement after expiry';
  exception when insufficient_privilege then null; end;
  begin perform public.post_cashbook_payment(pg_temp.k(41),account,pg_temp.home(),pg_temp.k(40),
      current_date,0,null,10,current_date,'Cash',null,null,null,null,10);
    raise exception 'New payment bypassed expiry';
  exception when insufficient_privilege then null; end;
  assert not exists(select from public.payments where id=pg_temp.k(41));
  perform public.record_payment(pg_temp.k(42),pg_temp.k(40),current_date,current_date,10,'Cash','Normal payment');
  begin perform public.save_cashbook_entry(pg_temp.k(25),account,'Cash Out',null,null,null,pg_temp.k(42),null,null,null,null,null);
    raise exception 'Linked an existing payment after expiry';
  exception when insufficient_privilege then null; end;
  assert (select count(*)=2 and not bool_or(archived) from public.accounts);
  assert (select count(*)=1 and sum(amount)=8 and max(edit_revision)=0 and max(reversal) is null from public.movements);
  assert (select count(*)=1 and bool_and(state='draft') from public.statement_imports);
  assert (select decision is null from public.statement_lines where id=line_id);
end $$;

-- A rejected request is safely reusable once a paid term starts. A repeated
-- acknowledgement of a previous success cannot create a second movement.
reset role;
update public.workspaces set plan='Personal',paid_through=now()+interval '1 day' where id=pg_temp.home();
set local role authenticated;
select pg_temp.check_cash('personal',true);
select public.save_cashbook_entry(pg_temp.k(21),pg_temp.k(10),'Cash In',7,current_date,'Retry deposit',null,null,null,null,null,null);
reset role;
update public.workspaces set paid_through=now()-interval '1 second' where id=pg_temp.home();
set local role authenticated;
select pg_temp.check_cash('expired',false);
select public.save_cashbook_entry(pg_temp.k(21),pg_temp.k(10),'Cash In',7,current_date,'Retry deposit',null,null,null,null,null,null);
do $$begin assert (select count(*)=2 and sum(amount)=15 from public.movements); end $$;

-- The Family owner and a verified viewer qualify. A pending invitation,
-- unverified session, expired term, suspension or removal cannot unlock it.
select set_config('request.jwt.claim.sub',pg_temp.k(2)::text,true);
select pg_temp.check_cash('family',true);
select public.family_invite(pg_temp.k(3),pg_temp.k(5),'trial-member@example.invalid','Adult');
select set_config('request.jwt.claim.sub',pg_temp.k(1)::text,true);
select pg_temp.check_cash('expired',false);
reset role;
update public.workspaces set plan='Free',paid_through=null where id=pg_temp.home();
insert into public.members(workspace_id,user_id,role,invitation_membership)
  values(pg_temp.k(3),pg_temp.k(1),'Viewer',true);
set local role authenticated;
select pg_temp.check_cash('expired',false);
do $$begin
  begin perform public.cash_entry(pg_temp.k(10),'Cash In',3,current_date,'Unverified',null,null,null);
    raise exception 'Privileged command skipped mailbox verification';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
update public.members set invitation_membership=false where workspace_id=pg_temp.k(3);
set local role authenticated;
select pg_temp.check_cash('family',true);
select public.cash_entry(pg_temp.k(10),'Cash In',3,current_date,'Viewer deposit',null,null,null);
do $$begin
  assert public.member_role(pg_temp.k(3))='Viewer';
  begin perform public.cashbook_payments(pg_temp.k(10),pg_temp.k(3),date_trunc('month',current_date)::date);
    raise exception 'Viewer gained a writable Family source';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
update public.workspaces set suspended=true where id=pg_temp.k(3);
set local role authenticated;
select pg_temp.check_cash('expired',false);
reset role;
update public.workspaces set suspended=false,paid_through=now() where id=pg_temp.k(3);
set local role authenticated;
select pg_temp.check_cash('expired',false);
reset role;
update public.workspaces set paid_through=now()+interval '1 year' where id=pg_temp.k(3);
delete from public.members where workspace_id=pg_temp.k(3);
set local role authenticated;
select pg_temp.check_cash('expired',false);
reset role;
insert into public.members(workspace_id,user_id,role) values(pg_temp.k(3),pg_temp.k(1),'Member');
set local role authenticated;
select pg_temp.check_cash('family',true);
do $$begin
  assert (public.cashbook_access(pg_temp.home())->>'expires_at')::timestamptz=current_setting('test.deadline')::timestamptz;
end $$;

-- The legacy API must not unlink a Family transaction from a suspended
-- private ledger. Preserve coverage of the earlier FK cleanup separately.
select set_config('request.jwt.claim.sub',pg_temp.k(2)::text,true);
select public.save_dashboard_schedule(pg_temp.k(50),false,pg_temp.k(3),'Household',4,'USD','Other',
  pg_temp.k(1),'Once-off',1,current_date,0,'');
select set_config('request.jwt.claim.sub',pg_temp.k(1)::text,true);
select public.post_cashbook_payment(pg_temp.k(51),pg_temp.k(10),pg_temp.k(3),pg_temp.k(50),
  current_date,0,null,4,current_date,'Cash',null,null,null,null,4);
reset role;
update public.workspaces set suspended=true where id=pg_temp.home();
set local role authenticated;
select pg_temp.check_cash('suspended',false);
select set_config('request.jwt.claim.sub',pg_temp.k(2)::text,true);
do $$begin
  begin perform public.family_delete(pg_temp.k(3),'Shared home');assert false;
  exception when sqlstate 'PT409' then null; end;
end$$;
reset role;
do $$begin
  assert exists(select from public.movements where source_name='Household' and payment_id is not null and amount=-4 and reversal is null);
end$$;
-- Simulate historic FK cleanup on this disposable record only.
delete from public.payments where bill_id=pg_temp.k(50);
set local role authenticated;
select set_config('request.jwt.claim.sub',pg_temp.k(1)::text,true);
do $$begin
  assert exists(select from public.movements where source_name='Household' and payment_id is null and amount=-4 and reversal is null);
  assert (select count(*)=4 and sum(amount)=14 from public.movements);
end $$;
rollback;

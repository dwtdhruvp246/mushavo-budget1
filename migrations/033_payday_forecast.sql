begin;
create table public.payday_plans(
  workspace_id uuid references public.workspaces on delete cascade,currency text not null,next_payday date not null check(isfinite(next_payday)),
  timezone text not null,primary key(workspace_id,currency)
);
create table public.payday_plan_accounts(
  workspace_id uuid not null,currency text not null,account_id uuid not null, daily_spend numeric,
  checked_on date,primary key(workspace_id,currency,account_id),
  check(daily_spend is null or (daily_spend>=0 and public.valid_currency_amount(currency,daily_spend))),
  foreign key(workspace_id,currency) references public.payday_plans on delete cascade,
  foreign key(workspace_id,account_id,currency) references public.accounts(workspace_id,id,currency) on delete cascade
);
create table public.bill_funding_rules(
  workspace_id uuid not null,currency text not null,bill_id uuid primary key,account_id uuid not null,
  foreign key(workspace_id,bill_id,currency) references public.bills(workspace_id,id,currency) on delete cascade,
  foreign key(workspace_id,account_id,currency) references public.accounts(workspace_id,id,currency) on delete cascade
);
create table public.expected_inflows(
  id uuid primary key,workspace_id uuid not null,currency text not null,account_id uuid not null,due_on date not null check(isfinite(due_on)),
  amount numeric not null check(amount>0 and public.valid_currency_amount(currency,amount)),label text not null check(length(trim(label)) between 1 and 160),
  movement_id uuid unique,cancelled boolean not null default false,
  foreign key(workspace_id,account_id,currency) references public.accounts(workspace_id,id,currency) on delete cascade,
  foreign key(account_id,movement_id) references public.movements(account_id,id)
);
create table public.payment_cash_treatments(
  payment_id uuid primary key references public.payments on delete cascade, workspace_id uuid not null, currency text not null,
  kind text not null check(kind in('outside accounts','opening balance')),account_id uuid,checked_at timestamptz not null default now(),
  foreign key(workspace_id,account_id,currency) references public.accounts(workspace_id,id,currency),
  check((kind='opening balance')=(account_id is not null))
);
create index paying_account on public.bill_funding_rules(account_id);
create index inflows_by_account on public.expected_inflows(account_id,due_on);
do $$ declare tbl text; begin
 foreach tbl in array array['payday_plans','payday_plan_accounts','bill_funding_rules','expected_inflows','payment_cash_treatments'] loop
   execute format('alter table public.%I enable row level security',tbl);
   execute format('revoke all on public.%I from public,anon,authenticated',tbl);
   execute format('grant select on public.%I to authenticated',tbl);
   execute format('create policy owner_read on public.%I for select to authenticated using(public.personal_planning_access(workspace_id))',tbl);
 end loop;
end $$;

create function mushavo_internal.invalidate_cash_review() returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.account_id is null or (tg_op='UPDATE' and (new.value_date,new.amount,new.reversal) is not distinct from (old.value_date,old.amount,old.reversal)) then return new; end if;
  update public.statement_imports set reconciled=false where account_id=new.account_id and reconciled and period_end>=new.value_date;
  update public.payday_plan_accounts set checked_on=null where account_id=new.account_id and checked_on>=new.value_date;
  return new;
end $$;
revoke all on function mushavo_internal.invalidate_cash_review() from public,anon,authenticated;
create trigger refresh_cash_review after insert or update of value_date,amount,reversal on public.movements for each row execute function mushavo_internal.invalidate_cash_review();

create function public.save_payday(p_id uuid,p_workspace uuid,p_currency text,p_action text,p_values jsonb) returns void
language plpgsql security definer set search_path='' as $$
declare a public.accounts; account_choice uuid; entry jsonb; pay public.payments; m public.movements; incoming public.expected_inflows; d date; zone text;
begin
 perform mushavo_internal.personal_owner(p_workspace,true);
 perform from public.workspaces where id=p_workspace for update;
 if not mushavo_internal.new_command(p_id,jsonb_build_array('payday',p_workspace,p_currency,p_action,p_values)) then return; end if;
 account_choice:=(p_values->>'account')::uuid;
 if account_choice is not null then
   select * into strict a from public.accounts where id=account_choice and workspace_id=p_workspace and currency=p_currency and not archived;
 end if;
 if p_action='plan' then
   d:=(p_values->>'payday')::date; zone:=p_values->>'timezone';
   if not exists(select from pg_timezone_names where name=zone) or d not between (now() at time zone zone)::date and (now() at time zone zone)::date+366
     or jsonb_typeof(p_values->'accounts') is distinct from 'array' or jsonb_array_length(p_values->'accounts')<1 then raise exception 'Choose a payday, time zone and at least one account.'; end if;
   insert into public.payday_plans values(p_workspace,p_currency,d,zone) on conflict(workspace_id,currency) do update set next_payday=excluded.next_payday,timezone=excluded.timezone;
   delete from public.payday_plan_accounts where workspace_id=p_workspace and currency=p_currency and account_id not in(
     select (value->>'id')::uuid from jsonb_array_elements(p_values->'accounts'));
   for entry in select value from jsonb_array_elements(p_values->'accounts') loop
     select * into strict a from public.accounts where id=(entry->>'id')::uuid and workspace_id=p_workspace and currency=p_currency and not archived;
     insert into public.payday_plan_accounts values(p_workspace,p_currency,a.id,(entry->>'daily')::numeric,
       case when (entry->>'reviewed')::boolean then (now() at time zone zone)::date end)
       on conflict(workspace_id,currency,account_id) do update set daily_spend=excluded.daily_spend,checked_on=coalesce(excluded.checked_on,payday_plan_accounts.checked_on);
   end loop;
 elsif p_action='fund' then
   if not exists(select from public.bills b where b.id=(p_values->>'bill')::uuid and b.workspace_id=p_workspace and b.currency=p_currency and not b.purchase)
     then raise exception 'Choose a bill in the account currency.'; end if;
   if a.id is null then delete from public.bill_funding_rules where bill_id=(p_values->>'bill')::uuid;
   else insert into public.bill_funding_rules values(p_workspace,p_currency,(p_values->>'bill')::uuid,a.id)
     on conflict(bill_id) do update set account_id=excluded.account_id; end if;
 elsif p_action='inflow' then
   insert into public.expected_inflows(id,workspace_id,currency,account_id,due_on,amount,label)
     values(p_id,p_workspace,p_currency,a.id,(p_values->>'date')::date,(p_values->>'amount')::numeric,trim(p_values->>'label'));
 elsif p_action in('realize','cancel') then
   select * into strict incoming from public.expected_inflows where id=(p_values->>'inflow')::uuid and workspace_id=p_workspace and currency=p_currency for update;
   if p_action='cancel' then update public.expected_inflows set cancelled=true where id=incoming.id;
   else
     select * into strict m from public.movements where id=(p_values->>'movement')::uuid and account_id=incoming.account_id and reversal is null
       and transfer_id is null and amount=incoming.amount;
     update public.expected_inflows set movement_id=m.id,cancelled=false where id=incoming.id;
   end if;
 elsif p_action='treatment' then
   select p.* into strict pay from public.payments p join public.bills b on b.id=p.bill_id where p.id=(p_values->>'payment')::uuid and b.workspace_id=p_workspace and b.currency=p_currency and p.voided_at is null;
   if exists(select from public.movements where payment_id=pay.id and reversal is null) then raise exception 'This payment already has a Cashbook debit.'; end if;
   if p_values->>'kind'='opening balance' and (a.id is null or pay.paid_date>a.balance_date) then raise exception 'The payment is after the opening balance.'; end if;
   insert into public.payment_cash_treatments values(pay.id,p_workspace,p_currency,p_values->>'kind',a.id,now())
     on conflict(payment_id) do update set kind=excluded.kind,account_id=excluded.account_id,checked_at=now();
 else raise exception 'Unknown forecast change.'; end if;
end $$;

create function public.payday_forecast(p_workspace uuid,p_currency text,p_today jsonb default '{}'::jsonb) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare plan public.payday_plans; day0 date; result jsonb;
begin
 perform mushavo_internal.personal_owner(p_workspace,false);
 select * into plan from public.payday_plans where workspace_id=p_workspace and currency=p_currency;
 if not found then return jsonb_build_object('state','setup'); end if;
 day0:=(now() at time zone plan.timezone)::date;
 if plan.next_payday<=day0 then return jsonb_build_object('state','renew','payday',plan.next_payday); end if;
 if jsonb_typeof(p_today)<>'object' or exists(select from jsonb_each_text(p_today) where not public.valid_currency_amount(p_currency,value::numeric) or value::numeric<0)
   then raise exception 'Check the remaining spending amounts for today.'; end if;
 with accounts as materialized (
   select a.*,pa.daily_spend,pa.checked_on,
     (case when a.balance_date<=day0 then a.opening else 0 end)+coalesce((select sum(m.amount) from public.movements m where m.account_id=a.id and m.reversal is null and m.value_date<=day0),0) as starting_cash,
     coalesce((select sum(e.amount) from public.set_aside_entries e join public.set_aside_targets t on t.id=e.target_id where t.account_id=a.id and e.posted_on<=day0),0) as starting_hold
   from public.payday_plan_accounts pa join public.accounts a on a.id=pa.account_id where pa.workspace_id=p_workspace and pa.currency=p_currency
 ), obligations as materialized (
   select b.id as bill,b.name,s.nominal,s.effective,s.estimated, f.account_id, public.plan_paused(b) as excluded,
     s.amount-coalesce(p.paid,0) as owed,case when t.account_id=f.account_id then greatest(coalesce(h.held,0),0) else 0 end as earmarked
   from public.bills b cross join lateral mushavo_internal.slots(b.id,least(b.due_date,coalesce((select min(x.effective_due) from public.bill_occurrences x where x.bill_id=b.id),b.due_date)),plan.next_payday) s
   left join lateral (select sum(amount) as paid from public.payments where bill_id=b.id and due_date=s.nominal and voided_at is null) p on true
   left join public.bill_funding_rules f on f.bill_id=b.id left join public.bill_occurrences o on o.bill_id=b.id and o.nominal_due=s.nominal
   left join public.set_aside_targets t on t.occurrence_id=o.id and not t.closed
   left join lateral (select sum(amount) as held from public.set_aside_entries where target_id=t.id and posted_on<=day0) h on true
   where b.workspace_id=p_workspace and b.currency=p_currency and not b.purchase and not b.paused and s.amount>coalesce(p.paid,0)
 ), inflows as materialized (
   select i.*,m.id as realized from public.expected_inflows i join accounts a on a.id=i.account_id
   left join public.movements m on m.id=i.movement_id and m.reversal is null where not i.cancelled
 ), events as (
   select account_id,greatest(day0,effective) as day,-owed as delta, -least(owed,earmarked) as hold_delta,name as label
     from obligations where not excluded and effective<plan.next_payday
   union all select m.account_id,m.value_date,m.amount,coalesce((select sum(e.amount) from public.set_aside_entries e where e.movement_id=m.id),0),m.label
     from public.movements m join accounts a on a.id=m.account_id where m.reversal is null and m.value_date>day0 and m.value_date<plan.next_payday
   union all select i.account_id,i.due_on,i.amount,0,i.label from inflows i where i.realized is null and i.due_on>=day0 and i.due_on<plan.next_payday
     and not exists(select from public.movements m where m.account_id=i.account_id and m.amount=i.amount and m.reversal is null and m.transfer_id is null and abs(m.value_date-i.due_on)<=3)
 ), days as (
   select a.id,a.name,a.starting_cash,a.starting_hold,day0+n as day,
     case when n=0 then coalesce((p_today->>a.id::text)::numeric,0) else coalesce(a.daily_spend,0) end as spending
     from accounts a cross join generate_series(0,plan.next_payday-day0-1) n
 ), daily as (
   select d.*,coalesce(e.outgoing,0)+d.spending as outgoing,coalesce(e.incoming,0) as incoming,coalesce(e.holds,0) as holds,e.items
   from days d left join lateral(select -sum(least(delta,0)) as outgoing,sum(greatest(delta,0)) as incoming,sum(hold_delta) as holds,
     jsonb_agg(jsonb_build_object('label',label,'amount',delta::text) order by delta,label) as items from events where account_id=d.id and day=d.day) e on true
 ), timeline as (
   select daily.*,starting_cash+sum(incoming-outgoing) over win as cash,starting_hold+sum(holds) over win as held
     from daily window win as(partition by id order by day rows unbounded preceding)
 ), issues as (
   select 'Assign a paying account' as reason,name as item,bill as id from obligations where not excluded and effective<plan.next_payday and account_id not in(select id from accounts)
   union all select 'Assign a paying account',name,bill from obligations where not excluded and effective<plan.next_payday and account_id is null
   union all select 'Confirm the bill amount',name,bill from obligations where estimated and effective<plan.next_payday
   union all select 'Bill paused by plan limit',name,bill from obligations where excluded and effective<plan.next_payday
   union all select 'Review this account balance',a.name,a.id from accounts a where a.archived or a.balance_date>day0 or
     (coalesce(a.checked_on,'-infinity'::date)<day0 and not exists(select from public.statement_imports i where i.account_id=a.id and i.reconciled and i.period_end>=day0))
   union all select 'Set an everyday spending allowance',name,id from accounts where daily_spend is null
   union all select 'Enter remaining spending for today',name,id from accounts where not(p_today ? id::text)
   union all select 'Reconcile the recorded payment',b.name,p.id from public.payments p join public.bills b on b.id=p.bill_id
     where b.workspace_id=p_workspace and b.currency=p_currency and p.voided_at is null and not exists(select from public.movements m where m.payment_id=p.id and m.reversal is null)
     and not exists(select from public.payment_cash_treatments tr where tr.payment_id=p.id)
   union all select 'Confirm overdue expected income',label,id from inflows where realized is null and due_on<day0
   union all select 'Match expected income to an existing Cash In',i.label,i.id from inflows i where i.realized is null and exists(select from public.movements m
     where m.account_id=i.account_id and m.amount=i.amount and m.reversal is null and m.transfer_id is null and abs(m.value_date-i.due_on)<=3)
 )
 select jsonb_build_object('state',case when exists(select from issues) then 'estimate' when exists(select from timeline where least(cash-incoming-held,starting_cash-starting_hold)<0) then 'short' else 'covered' end,
   'today',day0,'payday',plan.next_payday,'issues',coalesce((select jsonb_agg(to_jsonb(i)) from (select distinct * from issues) i),'[]'),
   'on_payday',coalesce((select jsonb_agg(jsonb_build_object('name',name,'amount',owed::text)) from obligations where effective=plan.next_payday),'[]'),
   'days',coalesce((select jsonb_agg(jsonb_build_object('account',id,'name',name,'day',day,'cash',cash::text,'held',held::text,'available',(cash-held)::text,
     'low',(case when day=day0 then least(cash-incoming-held,starting_cash-starting_hold) else cash-incoming-held end)::text,'spending',spending::text,'items',items) order by day,name,id) from timeline),'[]')) into result;
 return result;
end $$;
revoke all on function public.save_payday(uuid,uuid,text,text,jsonb),public.payday_forecast(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.save_payday(uuid,uuid,text,text,jsonb),public.payday_forecast(uuid,text,jsonb) to authenticated;
notify pgrst,'reload schema';
commit;

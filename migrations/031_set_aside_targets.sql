begin;
create table public.set_aside_targets (
  id uuid primary key, workspace_id uuid not null, occurrence_id uuid not null unique, currency text not null,
  account_id uuid, fund_by date not null check(isfinite(fund_by)), first_contribution date not null check(isfinite(first_contribution)),
  every_days integer not null check(every_days between 1 and 366), closed boolean not null default false,
  contribution_unit text not null default 'days' check(contribution_unit in('days','monthly')),
  foreign key(workspace_id,occurrence_id,currency) references public.bill_occurrences(workspace_id,id,currency) on delete cascade,
  foreign key(workspace_id,account_id,currency) references public.accounts(workspace_id,id,currency),
  check(first_contribution<=fund_by)
);
create index target_funding on public.set_aside_targets(account_id);
create table public.set_aside_entries (
  id uuid primary key default gen_random_uuid(), target_id uuid not null references public.set_aside_targets on delete cascade,
  contributor uuid not null, amount numeric not null check(amount<>0), kind text not null check(kind in('reserve','release','use','restore')),
  movement_id uuid references public.movements on delete set null, payment_id uuid references public.payments on delete set null,
  posted_on date not null default current_date, created_at timestamptz not null default now(),
  check((kind in('reserve','restore'))=(amount>0))
);
create index target_entries on public.set_aside_entries(target_id,contributor);
create unique index target_movement_action on public.set_aside_entries(target_id,movement_id,kind) where movement_id is not null;
create unique index family_payment_applied on public.set_aside_entries(payment_id) where kind='use' and movement_id is null and payment_id is not null;

create function public.personal_planning_access(p_workspace uuid) returns boolean language sql stable security invoker set search_path='' as $$
  select exists(select from public.workspaces w where w.id=p_workspace and w.kind='Personal' and w.owner_id=(select auth.uid()) and public.member_role(w.id) is not null)
$$;
alter table public.set_aside_targets enable row level security;
alter table public.set_aside_entries enable row level security;
revoke all on public.set_aside_targets,public.set_aside_entries from public,anon,authenticated;
grant select on public.set_aside_targets,public.set_aside_entries to authenticated;
create policy target_read on public.set_aside_targets for select to authenticated using(exists(select from public.bill_occurrences o where o.id=occurrence_id));
create policy contribution_read on public.set_aside_entries for select to authenticated using(exists(select from public.set_aside_targets t where t.id=target_id));
revoke all on function public.personal_planning_access(uuid) from public,anon,authenticated;
grant execute on function public.personal_planning_access(uuid) to authenticated;

create function public.manage_set_aside(p_id uuid,p_bill uuid,p_due date,p_action text,p_values jsonb) returns void
language plpgsql security definer set search_path='' as $$
declare b public.bills; o public.bill_occurrences; t public.set_aside_targets; a public.accounts; w public.workspaces;
  held numeric; own numeric; outstanding numeric; cash numeric; reserved numeric; amount_value numeric; paid public.payments; destination uuid;
begin
  select target.account_id into destination from public.set_aside_targets target join public.bill_occurrences slot on slot.id=target.occurrence_id
    where slot.bill_id=p_bill and slot.nominal_due=p_due;
  destination:=coalesce(destination,(p_values->>'account')::uuid);
  if destination is not null then
    select * into a from public.accounts ac where ac.id=destination and public.personal_planning_access(ac.workspace_id) for update;
    if a.id is null then raise insufficient_privilege using message='Funding account unavailable.'; end if;
  end if;
  b:=mushavo_internal.writable_bill(p_bill,p_action in('release','close'));
  if not mushavo_internal.new_command(p_id,jsonb_build_array('target',p_bill,p_due,p_action,p_values)) then return; end if;
  select * into strict w from public.workspaces where id=b.workspace_id;
  o:=mushavo_internal.materialize(b.id,p_due);
  select * into t from public.set_aside_targets where occurrence_id=o.id for update;
  select o.amount-coalesce(sum(amount),0) into outstanding from public.payments where occurrence_id=o.id and voided_at is null;
  if p_action in('create','close') and public.member_role(w.id) not in('Owner','Reviewer') then raise insufficient_privilege using message='Owner or Reviewer required.'; end if;
  if p_action='create' then
    if b.purchase or t.id is not null or o.skipped or outstanding<=0 or (p_values->>'by')::date>o.effective_due then raise exception 'Choose an unpaid installment and a funding deadline before it is due.'; end if;
    if (w.kind='Personal' and (a.id is null or a.workspace_id<>w.id or a.currency<>b.currency or a.archived))
      or (w.kind='Family' and destination is not null) then raise exception 'Check the funding account.'; end if;
    insert into public.set_aside_targets values(p_id,w.id,o.id,b.currency,destination,(p_values->>'by')::date,
      (p_values->>'first')::date,coalesce((p_values->>'days')::int,7),false,coalesce(p_values->>'unit','days'));
    return;
  end if;
  if t.id is null or t.closed then raise exception 'Choose an open target.'; end if;
  select coalesce(sum(amount),0),coalesce(sum(amount) filter(where contributor=auth.uid()),0) into held,own
    from public.set_aside_entries where target_id=t.id;
  if p_action='close' then
    insert into public.set_aside_entries(target_id,contributor,amount,kind)
      select t.id,contributor,-sum(amount),'release' from public.set_aside_entries where target_id=t.id group by contributor having sum(amount)>0;
    update public.set_aside_targets set closed=true where id=t.id; return;
  end if;
  amount_value:=(p_values->>'amount')::numeric;
  if not public.valid_currency_amount(b.currency,amount_value) or amount_value<=0 then raise exception 'Check the contribution amount.'; end if;
  if p_action='reserve' then
    if o.skipped or amount_value>outstanding-held then raise exception 'This exceeds the amount still needed.'; end if;
    if a.id is not null then
      if a.archived or a.balance_date>current_date then raise exception 'Choose an active account with a current opening balance.'; end if;
      select a.opening+coalesce(sum(m.amount),0) into cash from public.movements m where m.account_id=a.id and m.reversal is null and m.value_date<=current_date;
      select coalesce(sum(e.amount),0) into reserved from public.set_aside_entries e join public.set_aside_targets x on x.id=e.target_id where x.account_id=a.id;
      if amount_value>cash-reserved then raise exception 'There is not enough available cash to reserve this amount.'; end if;
    end if;
  elsif p_action in('release','use') then
    if amount_value>own then raise exception 'This exceeds your amount held.'; end if;
    if p_action='use' then
      select * into paid from public.payments where id=(p_values->>'payment')::uuid and occurrence_id=o.id and payer=auth.uid() and voided_at is null;
      if w.kind<>'Family' or paid.id is null or amount_value>paid.amount then raise exception 'Choose your own matching Family payment.'; end if;
    end if;
  else raise exception 'Unknown target action.'; end if;
  insert into public.set_aside_entries(id,target_id,contributor,amount,kind,payment_id)
    values(p_id,t.id,auth.uid(),case when p_action='reserve' then amount_value else -amount_value end,p_action,paid.id);
end $$;
create function mushavo_internal.apply_earmark() returns trigger language plpgsql security definer set search_path='' as $$
declare target public.set_aside_targets; held numeric; owner_id uuid;
begin
  if new.payment_id is null or new.amount>=0 then return new; end if;
  if tg_op='UPDATE' and old.payment_id is not distinct from new.payment_id and old.reversal is not distinct from new.reversal then return new; end if;
  select t.* into target from public.set_aside_targets t join public.payments p on p.occurrence_id=t.occurrence_id
    where p.id=new.payment_id and t.account_id=new.account_id for update of t;
  if target.id is null then return new; end if;
  if new.reversal is not null then
    insert into public.set_aside_entries(target_id,contributor,amount,kind,movement_id,payment_id)
      select target.id,e.contributor,-e.amount,'restore',new.id,new.payment_id from public.set_aside_entries e
      where e.target_id=target.id and e.movement_id=new.id and e.kind='use' and not target.closed on conflict do nothing;
  elsif not target.closed then
    select coalesce(sum(amount),0) into held from public.set_aside_entries where target_id=target.id;
    if held>0 then
      select w.owner_id into owner_id from public.workspaces w where w.id=target.workspace_id;
      insert into public.set_aside_entries(target_id,contributor,amount,kind,movement_id,payment_id,posted_on)
        values(target.id,owner_id,-least(held,-new.amount),'use',new.id,new.payment_id,new.value_date) on conflict do nothing;
    end if;
  end if;
  return new;
end $$;
create trigger apply_payment_earmark after insert or update of payment_id,reversal on public.movements for each row execute function mushavo_internal.apply_earmark();
create function mushavo_internal.check_target_date() returns trigger language plpgsql security definer set search_path='' as $$
begin
  if exists(select from public.set_aside_targets t where t.occurrence_id=old.id and not t.closed and (new.skipped or new.effective_due<t.fund_by)) then
    raise exception 'Release or close this target before skipping the bill or moving it before its funding deadline.'; end if;
  return new;
end $$;
create trigger protect_target before update of skipped,effective_due on public.bill_occurrences for each row execute function mushavo_internal.check_target_date();
revoke all on function public.manage_set_aside(uuid,uuid,date,text,jsonb) from public,anon,authenticated;
grant execute on function public.manage_set_aside(uuid,uuid,date,text,jsonb) to authenticated;
revoke all on function mushavo_internal.apply_earmark(),mushavo_internal.check_target_date() from public,anon,authenticated;
notify pgrst,'reload schema';
commit;

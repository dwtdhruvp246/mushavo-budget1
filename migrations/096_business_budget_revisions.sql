begin;

-- Existing target rows have no creation audit. Preserve their original
-- amount at the first revision without inventing a creation time or actor.
alter table public.budgets add column revision integer not null default 0 check(revision>=0);
create table mushavo_internal.business_budget_revisions (
  budget_id uuid not null references public.budgets,
  revision integer not null check(revision>0),
  request_id uuid not null,
  currency text not null,
  old_amount numeric not null check(old_amount>=0 and public.valid_currency_amount(currency,old_amount)),
  new_amount numeric not null check(new_amount>0 and public.valid_currency_amount(currency,new_amount)),
  used_amount numeric not null check(used_amount>=0),
  reason text not null check(length(reason) between 2 and 500),
  actor uuid not null references auth.users,
  actor_name text not null,
  changed_at timestamptz not null default now(),
  primary key(budget_id,revision),
  unique(actor,request_id),
  check(old_amount<>new_amount)
);
alter table mushavo_internal.business_budget_revisions enable row level security;
revoke all on mushavo_internal.business_budget_revisions from public,anon,authenticated,service_role;
revoke update,delete on public.budgets from public,anon,authenticated;

-- A target change can only follow the next matching history entry. Public
-- clients keep their existing insert permissions on the four original fields.
create function mushavo_internal.guard_business_budget_revision() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if tg_table_schema='mushavo_internal' then
    raise insufficient_privilege using message='Budget history is append-only.';
  end if;
  if (old.workspace_id,old.month,old.currency,old.business_period_start,old.business_period_end,old.id)
      is distinct from (new.workspace_id,new.month,new.currency,new.business_period_start,new.business_period_end,new.id)
    or new.revision<>old.revision+1 or not exists(
      select from mushavo_internal.business_budget_revisions h
      where h.budget_id=old.id and h.revision=new.revision and h.currency=old.currency
        and h.old_amount=old.amount and h.new_amount=new.amount and h.actor=auth.uid())
    then raise insufficient_privilege using message='Use Revise budget to change an amount.'; end if;
  return new;
end$$;
revoke all on function mushavo_internal.guard_business_budget_revision() from public,anon,authenticated,service_role;
create trigger protect_budget_history before update or delete on mushavo_internal.business_budget_revisions
  for each row execute function mushavo_internal.guard_business_budget_revision();
create trigger require_budget_history before update on public.budgets
  for each row execute function mushavo_internal.guard_business_budget_revision();

-- Only a sign-off covering the full period in the same currency locks a
-- current target. A mid-month bank check does not close an entire budget.
create function mushavo_internal.business_budget_locked(b public.budgets) returns boolean
language sql stable security invoker set search_path='' as $$
  select b.business_period_end is null or b.business_period_start is null
    or exists(select from public.workspaces w where w.id=b.workspace_id
      and b.business_period_end < (now() at time zone coalesce(w.business_preferences->>'timezone','UTC'))::date)
    or exists(select from mushavo_internal.business_accounts a
      join mushavo_internal.business_checks c on c.account_id=a.id
      where a.workspace_id=b.workspace_id and a.currency=b.currency
        and c.status='closed' and c.as_of>=b.business_period_end)
$$;
revoke all on function mushavo_internal.business_budget_locked(public.budgets) from public,anon,authenticated,service_role;

create function mushavo_internal.revise_business_budget(
  p_workspace uuid,p_budget uuid,p_request uuid,p_expected_revision integer,p_amount text,p_reason text)
returns integer language plpgsql security definer set search_path='' as $$
declare
  who uuid:=auth.uid(); who_name text; b public.budgets;
  prior mushavo_internal.business_budget_revisions; target numeric; used numeric;
  why text:=btrim(p_reason,E' \n\r\t'); raw_value text:=btrim(p_amount);
begin
  if who is null then raise insufficient_privilege; end if;
  -- Same lock order as approvals, account sign-off and the delivery sweep.
  perform from public.workspaces w where w.id=p_workspace and w.kind='Business'
    and w.owner_id=who and w.business_setup_complete and not w.suspended and w.paid_through>now()
    for update;
  if not found or public.member_role(p_workspace) is distinct from 'Owner'
      or not public.workspace_writable(p_workspace) then
    raise insufficient_privilege using message='Only the active company Owner can revise a budget.';
  end if;
  select * into b from public.budgets where id=p_budget and workspace_id=p_workspace for update;
  if not found then raise insufficient_privilege using message='Budget unavailable.'; end if;
  if p_request is null or p_expected_revision is null or p_expected_revision<0 then
    raise exception 'Reload this budget before revising it.'; end if;
  if why is null or length(why) not between 2 and 500 or why !~ '[^[:space:]].*[^[:space:]]' then
    raise exception 'Enter a reason between 2 and 500 characters.'; end if;
  if raw_value is null or raw_value !~ '^[0-9]{1,14}([.][0-9]{1,3})?$' then
    raise exception 'Enter a valid positive amount for %.',b.currency; end if;
  target:=raw_value::numeric;
  if target<=0 or scale(target)>public.currency_scale(b.currency)
    or not public.valid_currency_amount(b.currency,target) then
    raise exception 'Check the amount and decimal places for %.',b.currency; end if;

  -- A response lost in transit can be replayed, even after a later change.
  -- Replaying a request must not undo that change or duplicate an alert.
  select * into prior from mushavo_internal.business_budget_revisions
    where actor=who and request_id=p_request;
  if found then
    if prior.budget_id=p_budget and prior.revision=p_expected_revision+1
        and prior.new_amount=target and prior.reason=why then return prior.revision; end if;
    raise exception 'This action identifier was already used.';
  end if;
  if b.revision<>p_expected_revision then raise exception 'The budget changed. Refresh it before revising.'; end if;
  if mushavo_internal.business_budget_locked(b) then
    raise exception 'A past or signed-off budget cannot be revised.'; end if;
  if target=b.amount then raise exception 'Enter an amount different from the current budget.'; end if;

  select coalesce(nullif(btrim(u.raw_user_meta_data->>'full_name'),''),
    nullif(btrim(u.raw_user_meta_data->>'name'),''),'Owner') into strict who_name from auth.users u where u.id=who;
  select totals.used into strict used from mushavo_internal.business_budget_used(
    p_workspace,b.currency,b.business_period_start,b.business_period_end) totals;
  insert into mushavo_internal.business_budget_revisions
    (budget_id,revision,request_id,currency,old_amount,new_amount,used_amount,reason,actor,actor_name)
    values(b.id,b.revision+1,p_request,b.currency,b.amount,target,used,why,who,left(who_name,160));
  update public.budgets set amount=target,revision=b.revision+1 where id=b.id and workspace_id=p_workspace;
  -- Refresh before commit. Outstanding email and push leases recheck the
  -- same budget, and a recovered warning can no longer leave the outbox.
  perform mushavo_internal.sync_business_finance(p_workspace,now());
  return b.revision+1;
end$$;
create function public.revise_business_budget(
  p_workspace uuid,p_budget uuid,p_request uuid,p_expected_revision integer,p_amount text,p_reason text)
returns integer language sql security invoker set search_path=''
return mushavo_internal.revise_business_budget(p_workspace,p_budget,p_request,p_expected_revision,p_amount,p_reason);
revoke all on function public.revise_business_budget(uuid,uuid,uuid,integer,text,text),
  mushavo_internal.revise_business_budget(uuid,uuid,uuid,integer,text,text) from public,anon,authenticated,service_role;
grant execute on function public.revise_business_budget(uuid,uuid,uuid,integer,text,text),
  mushavo_internal.revise_business_budget(uuid,uuid,uuid,integer,text,text) to authenticated;

-- Match business_book's finance-only read policy even when called directly.
-- Amounts remain decimal strings. No request keys leave the private schema.
create function mushavo_internal.business_budget_details(p_workspace uuid,p_budget uuid)
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object(
    'original_amount',coalesce((select h.old_amount from mushavo_internal.business_budget_revisions h
      where h.budget_id=b.id and h.revision=1),b.amount)::text,
    'revision_locked',mushavo_internal.business_budget_locked(b),
    'revisions',coalesce((select jsonb_agg(jsonb_build_object(
        'revision',h.revision,'old_amount',h.old_amount::text,'new_amount',h.new_amount::text,
        'used_amount',h.used_amount::text,'reason',h.reason,'actor',h.actor,
        'actor_name',h.actor_name,'changed_at',h.changed_at) order by h.revision desc)
      from mushavo_internal.business_budget_revisions h where h.budget_id=b.id),'[]'::jsonb))
  from public.budgets b where b.workspace_id=p_workspace and b.id=p_budget
    and public.business_read_role(p_workspace) in ('Owner','Reviewer')
$$;
revoke all on function mushavo_internal.business_budget_details(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function mushavo_internal.business_budget_details(uuid,uuid) to authenticated;

-- Resolve the private function at definition time. A signed-in user's
-- business_book must never need USAGE on the private schema.
create function public.business_budget_details(p_workspace uuid,p_budget uuid)
returns jsonb language sql stable security invoker set search_path=''
return mushavo_internal.business_budget_details(p_workspace,p_budget);
revoke all on function public.business_budget_details(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.business_budget_details(uuid,uuid) to authenticated;

-- Only the budget fields change in the caller-scoped book. Keep all
-- existing receipt, claim, account and access checks. A reduced target
-- that newly reaches the limit or exceeds it is a fresh alert, even if
-- the last commitment is older than the delivery window. Other edits
-- cannot restart the alert clock. Reuse each recipient's existing stage.
do $migration$
declare change record; definition text;
begin
  for change in select * from (values
    ('public.business_book(uuid)'::regprocedure,
      $old$'budgets',coalesce((select jsonb_agg(to_jsonb(b)||jsonb_build_object('amount',b.amount::text))$old$,
      $new$'budgets',coalesce((select jsonb_agg(to_jsonb(b)||jsonb_build_object('amount',b.amount::text)
        ||public.business_budget_details(b.workspace_id,b.id))$new$),
    ('mushavo_internal.sync_business_finance(uuid,timestamptz)'::regprocedure,
      $old$b.business_period_start lo,b.business_period_end hi,u.used,u.last_change$old$,
      $new$b.business_period_start lo,b.business_period_end hi,u.used,
      greatest(u.last_change,(select max(h.changed_at) from mushavo_internal.business_budget_revisions h
        where h.budget_id=b.id and h.old_amount>h.new_amount
          and h.used_amount between h.new_amount and h.old_amount)) last_change$new$)
  ) as patches(proc,anchor,replacement) loop
    definition:=pg_get_functiondef(change.proc);
    if array_length(string_to_array(definition,change.anchor),1) is distinct from 2 then
      raise exception 'Review changed Business function %',change.proc;
    end if;
    execute replace(definition,change.anchor,change.replacement);
  end loop;
end $migration$;
notify pgrst,'reload schema';
commit;

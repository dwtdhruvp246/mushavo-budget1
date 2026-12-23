begin;
-- Keep the inclusive dates that determined a budget's original position.
-- Existing budgets use the same effective preference as the pre-upgrade UI.
alter table public.budgets
  add column business_period_start date,
  add column business_period_end date;
with periods as (
  select b.id,date_trunc('month',b.month)::date m,
    coalesce((w.business_preferences->>'period_start')::int,1)-1 offset_days
  from public.budgets b join public.workspaces w on w.id=b.workspace_id where w.kind='Business'
)
update public.budgets b set business_period_start=p.m+p.offset_days,
  business_period_end=(p.m+interval '1 month')::date+p.offset_days-1
from periods p where b.id=p.id;
alter table public.budgets add constraint business_period_dates check (
  (business_period_start is null and business_period_end is null) or
  (business_period_start is not null and business_period_end is not null and
    business_period_start<=business_period_end and isfinite(business_period_start) and isfinite(business_period_end))
);

create function mushavo_internal.set_business_budget_period() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  w public.workspaces; day_offset integer; previous_month date; next_month date;
begin
  select * into w from public.workspaces where id=new.workspace_id and kind='Business' for update;
  if not found then return new; end if;
  if auth.uid() is not null and (w.owner_id is distinct from auth.uid() or
      not public.workspace_writable(w.id)) then
    raise insufficient_privilege using message='Only the active company owner can set a budget.';
  end if;
  if not isfinite(new.month) or extract(day from new.month)<>1 then
    raise exception 'Choose a valid budget month.';
  end if;
  -- One company calendar across all currencies. A changed start day may
  -- shorten or extend the first new period, never overlap an existing one.
  select b.business_period_start,b.business_period_end into new.business_period_start,new.business_period_end
    from public.budgets b where b.workspace_id=w.id and b.month=new.month limit 1;
  if not found then
    day_offset:=coalesce((w.business_preferences->>'period_start')::integer,1)-1;
    previous_month:=(new.month-interval '1 month')::date;
    next_month:=(new.month+interval '1 month')::date;
    new.business_period_start:=coalesce((select b.business_period_end+1 from public.budgets b
      where b.workspace_id=w.id and b.month=previous_month limit 1),new.month+day_offset);
    new.business_period_end:=coalesce((select b.business_period_start-1 from public.budgets b
      where b.workspace_id=w.id and b.month=next_month limit 1),next_month+day_offset-1);
  end if;
  return new;
end$$;
revoke all on function mushavo_internal.set_business_budget_period() from public,anon,authenticated,service_role;
create trigger pin_business_period before insert on public.budgets
  for each row execute function mushavo_internal.set_business_budget_period();
commit;

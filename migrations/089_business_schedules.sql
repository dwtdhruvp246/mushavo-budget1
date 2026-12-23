begin;

-- End a supplier series without pausing the bill. Pausing would also hide
-- unpaid instalments and make them impossible to settle. The original
-- schedule, invoice, payments, proof and reversal records stay in place.
alter table public.bills
  add column business_repeat_through date,
  add column business_stopped_at timestamptz,
  add column business_stopped_by uuid,
  add column business_stopped_name text,
  add column business_stop_reason text,
  add constraint business_schedule_stop_complete check (
    (business_repeat_through is null and business_stopped_at is null
      and business_stopped_by is null and business_stopped_name is null and business_stop_reason is null)
    or (business_repeat_through is not null and isfinite(business_repeat_through)
      and recurrence<>'Once-off' and supplier is not null and not purchase
      and business_stopped_at is not null and business_stopped_by is not null
      and business_stop_reason is not null and length(btrim(business_stop_reason)) between 2 and 500)
  );

-- Use the same lock order as Business payments. A second submission can
-- acknowledge the exact change, but cannot replace its author or cutoff.
create function mushavo_internal.end_business_schedule(p_workspace uuid,p_bill uuid,p_through date,p_reason text)
returns void language plpgsql security definer set search_path='' as $$
declare
  actor_id uuid:=auth.uid();
  company public.workspaces;
  bill public.bills;
  reason text:=btrim(p_reason);
begin
  if actor_id is null or not exists(select from public.users where user_id=actor_id)
    then raise insufficient_privilege using message='Customer access required.'; end if;
  select * into company from public.workspaces w where w.id=p_workspace and w.kind='Business'
    and w.business_setup_complete and public.workspace_writable(w.id)
    and public.member_role(w.id) in ('Owner','Reviewer') for update;
  -- A membership change can commit while this statement waits on the company.
  -- Recheck permissions with a fresh snapshot after acquiring its lock.
  if not found or coalesce(public.member_role(company.id),'') not in ('Owner','Reviewer')
    or not coalesce(public.workspace_writable(company.id),false) then
    raise insufficient_privilege using message='Active company finance access required.';
  end if;
  select * into bill from public.bills b where b.workspace_id=company.id and b.id=p_bill
    and not b.paused and not b.purchase and b.supplier is not null and b.recurrence<>'Once-off'
    for update;
  if not found then raise exception 'Choose a recurring supplier bill in this company.'; end if;
  if bill.business_repeat_through is not null then
    if bill.business_repeat_through=p_through and bill.business_stopped_by=actor_id
      and bill.business_stop_reason=reason then return; end if;
    raise exception 'This schedule already has an end date. Refresh to check the bill.';
  end if;
  if p_through is null or not isfinite(p_through) or p_through>date '9999-12-31'
    or p_through<(now() at time zone coalesce(company.business_preferences->>'timezone','UTC'))::date
    then raise exception 'Choose today or a later date in the company time zone.'; end if;
  if reason is null or length(reason) not between 2 and 500 or reason !~ '[^[:space:]].*[^[:space:]]'
    then raise exception 'Enter a reason for ending this schedule.'; end if;
  -- Even a reversed advance payment has a due date in the audit history.
  if exists(select from public.payments p where p.bill_id=bill.id and p.due_date>p_through) then
    raise exception 'A later instalment has payment history. Keep that due date or choose a later date.';
  end if;
  update public.bills set business_repeat_through=p_through,
    business_stopped_at=now(), business_stopped_by=actor_id, business_stop_reason=reason,
    business_stopped_name=(select nullif(btrim(r.name),'') from public.roster(company.id) r where r.id=actor_id)
    where id=bill.id and workspace_id=company.id;
end $$;

create function public.end_business_schedule(p_workspace uuid,p_bill uuid,p_through date,p_reason text)
returns void language sql security invoker set search_path=''
return mushavo_internal.end_business_schedule(p_workspace,p_bill,p_through,p_reason);
revoke all on function public.end_business_schedule(uuid,uuid,date,text),
  mushavo_internal.end_business_schedule(uuid,uuid,date,text) from public,anon,authenticated,service_role;
grant execute on function public.end_business_schedule(uuid,uuid,date,text),
  mushavo_internal.end_business_schedule(uuid,uuid,date,text) to authenticated;

-- Enforce the same limit for both payment entry points and for stale
-- clients. A payment made after the cutoff against an older due is valid.
create function mushavo_internal.guard_business_payment_due()
returns trigger language plpgsql security definer set search_path='' as $$
declare cutoff date;
begin
  select b.business_repeat_through into cutoff from public.bills b
    join public.workspaces w on w.id=b.workspace_id and w.kind='Business'
    where b.id=new.bill_id for share of b;
  if new.due_date>cutoff then
    raise exception 'This due date is after the supplier schedule ended. Refresh the bill.';
  end if;
  return new;
end $$;
revoke all on function mushavo_internal.guard_business_payment_due() from public,anon,authenticated,service_role;
create trigger guard_business_payment_due before insert or update of bill_id,due_date on public.payments
  for each row execute function mushavo_internal.guard_business_payment_due();
notify pgrst,'reload schema';
commit;

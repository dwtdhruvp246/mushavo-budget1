-- Save a Personal or Family schedule. Lock the bill just as record_payment does, so
-- an edit cannot detach a paid occurrence or change its currency during recording.
alter table public.bills add column schedule_day integer check(schedule_day between 1 and 31);

create function public.save_dashboard_schedule(
  p_id uuid, p_edit boolean, p_workspace uuid, p_name text, p_amount numeric, p_currency text,
  p_category text, p_responsible uuid, p_recurrence text, p_interval integer, p_due date,
  p_reminder integer, p_notes text, p_day integer default null
) returns void language plpgsql security definer set search_path = '' as $$
declare
  space public.workspaces;
  old_bill public.bills;
begin
  select w.* into space from public.workspaces w
  where w.id=p_workspace and exists(select from public.users c where c.user_id=auth.uid())
    and ((w.kind='Personal' and w.owner_id=auth.uid() and public.member_role(w.id)='Owner') or
         (w.kind='Family' and w.paid_through>now() and public.member_role(w.id) in ('Owner','Reviewer','Member')));
  if not found then raise insufficient_privilege using message='Workspace write access required.'; end if;
  if space.kind='Family' and not exists(select from public.roster(space.id) where id=p_responsible) then
    raise exception 'Choose an active responsible member.';
  end if;
  if space.kind='Personal' then p_responsible := null; end if;
  if p_id is null or p_edit is null or p_category is null or length(trim(p_category)) not between 1 and 160
     or length(coalesce(p_notes,''))>1000 or p_due is null or not isfinite(p_due) then
    raise exception 'Check the payment details.';
  end if;
  if p_recurrence in ('Once-off','Every N days') then p_day:=null; end if;
  if p_day is not null and (p_day not between 1 and 31 or
     extract(day from p_due)::integer <> least(p_day,extract(day from date_trunc('month',p_due)+interval '1 month -1 day')::integer)) then
    raise exception 'Check the starting month and scheduled day.';
  end if;
  -- Keep ordinary dates representable exactly as in historical schedules.
  if p_day = extract(day from p_due)::integer then p_day:=null; end if;
  -- Check the stable client ID before insert triggers, including the Free plan's
  -- five-schedule limit. A lost acknowledgement on the fifth schedule is retryable.
  if p_edit then
    select * into old_bill from public.bills where id=p_id and workspace_id=space.id and not purchase and not paused for update;
  else
    perform from public.workspaces where id=space.id for update;
    select * into old_bill from public.bills where id=p_id and workspace_id=space.id and not purchase and not paused;
  end if;
  if not found then
    if p_edit then raise exception 'This schedule is unavailable.'; end if;
    insert into public.bills(id,workspace_id,name,amount,currency,category,responsible,recurrence,interval_count,due_date,reminder,notes,schedule_day)
    values(p_id,space.id,p_name,p_amount,p_currency,p_category,p_responsible,p_recurrence,p_interval,p_due,p_reminder,coalesce(p_notes,''),p_day);
    return;
  end if;
  if not p_edit then
    if (old_bill.name,old_bill.amount,old_bill.currency,old_bill.category,old_bill.responsible,old_bill.recurrence,
        old_bill.interval_count,old_bill.due_date,old_bill.reminder,old_bill.notes,old_bill.schedule_day) is not distinct from
       (p_name,p_amount,p_currency,p_category,p_responsible,p_recurrence,p_interval,p_due,p_reminder,coalesce(p_notes,''),p_day) then return; end if;
    raise exception 'This request identifier was already used.';
  end if;
  if (old_bill.amount,old_bill.currency,old_bill.recurrence,old_bill.interval_count,old_bill.due_date,old_bill.schedule_day) is distinct from
     (p_amount,p_currency,p_recurrence,p_interval,p_due,p_day) and exists(select from public.payments where bill_id=p_id) then
    raise exception 'Dates, currency and amount are fixed once a payment is recorded.';
  end if;
  update public.bills set name=p_name,amount=p_amount,currency=p_currency,category=p_category,responsible=p_responsible,
    recurrence=p_recurrence,interval_count=p_interval,due_date=p_due,schedule_day=p_day,reminder=p_reminder,notes=coalesce(p_notes,'') where id=p_id;
end;
$$;
revoke all on function public.save_dashboard_schedule(uuid,boolean,uuid,text,numeric,text,text,uuid,text,integer,date,integer,text,integer) from public,anon;
grant execute on function public.save_dashboard_schedule(uuid,boolean,uuid,text,numeric,text,text,uuid,text,integer,date,integer,text,integer) to authenticated;

-- Validate the same monthly anchor used by the occurrence calendar, including starts in shorter months.
create or replace function public.record_payment(p_id uuid,p_bill uuid,p_due date,p_date date,p_amount numeric,
  p_method text,p_reference text,p_payer uuid default null,p_notes text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare b public.bills; existing public.payments; cadence int; n int;
begin
  select bills.* into strict b from public.bills join public.workspaces w on w.id=bills.workspace_id
    where bills.id=p_bill and public.member_role(w.id) in ('Owner','Reviewer','Member') and not bills.paused
      and (w.kind='Personal' or w.paid_through>now()) for update of bills;
  select * into existing from public.payments where id=p_id;
  if found then
    if existing.bill_id=p_bill and existing.due_date=p_due and existing.amount=p_amount and existing.recorder=auth.uid() then return; end if;
    raise exception 'Request identifier already used';
  end if;
  cadence := case b.recurrence when 'Monthly' then 1 when 'Quarterly' then 3 when 'Yearly' then 12
    when 'Every N months' then b.interval_count when 'Every N days' then -1 else 0 end;
  n := (extract(year from p_due)-extract(year from b.due_date))*12+extract(month from p_due)-extract(month from b.due_date);
  if (cadence=-1 and (p_due<b.due_date or mod(p_due-b.due_date,b.interval_count)<>0)) or n<0
     or (cadence=0 and p_due<>b.due_date)
     or (cadence>0 and (mod(n,cadence)<>0 or extract(day from p_due)::integer<>least(coalesce(b.schedule_day,extract(day from b.due_date)::integer),
         extract(day from date_trunc('month',p_due)+interval '1 month -1 day')::integer)))
    then raise exception 'Invalid due occurrence'; end if;
  if not public.valid_currency_amount(b.currency,p_amount) then raise exception 'Check the amount for %.', b.currency; end if;
  if p_date>current_date or p_amount<=0 or
    p_amount>b.amount-coalesce((select sum(amount) from public.payments where bill_id=p_bill and due_date=p_due),0)
    then raise exception 'Check the paid date and current remaining balance'; end if;
  if p_payer is not null and not exists(select 1 from public.roster(b.workspace_id) where id=p_payer)
    then raise exception 'Payer must be an active member'; end if;
  insert into public.payments(id,bill_id,due_date,paid_date,amount,method,reference,recorder,payer,payer_name,recorder_name,notes)
    values(p_id,p_bill,p_due,p_date,p_amount,p_method,p_reference,auth.uid(),coalesce(p_payer,auth.uid()),
      (select name from public.roster(b.workspace_id) where id=coalesce(p_payer,auth.uid())),
      (select name from public.roster(b.workspace_id) where id=auth.uid()),p_notes);
end;
$$;


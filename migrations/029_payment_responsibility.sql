begin;

-- A schedule can be reassigned after it has been paid. Earlier installments
-- did not save the assignee at entry, so leave their historical name empty.
alter table public.payments add column responsible_name text;

-- Computed field on Family bills, selected explicitly by the client. Use
-- only the id from the composite argument. The persisted bill establishes
-- both the workspace to authorize and the assignment to resolve.
create function public.responsible_name(public.bills) returns text
language sql stable security definer set search_path='' as $$
  select coalesce(nullif(btrim(u.raw_user_meta_data->>'full_name'),''),
                  nullif(btrim(u.raw_user_meta_data->>'name'),''),nullif(u.email,''),former.display_name)
  from public.bills b
  join public.workspaces w on w.id=b.workspace_id and w.kind='Family'
  left join auth.users u on u.id=b.responsible and
    (b.responsible=w.owner_id or exists(select from public.members m
       where m.workspace_id=w.id and m.user_id=b.responsible))
  left join mushavo_internal.removed_family_members former on
    former.workspace_id=w.id and former.user_id=b.responsible
  where b.id=($1).id and public.member_role(w.id) is not null;
$$;
revoke all on function public.responsible_name(public.bills) from public,anon,authenticated;
grant execute on function public.responsible_name(public.bills) to authenticated;

-- Preserve the existing payment entry points, including their retry and
-- schedule-lock behavior. Capture the assigned name under that same lock.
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
  insert into public.payments(id,bill_id,due_date,paid_date,amount,method,reference,recorder,payer,payer_name,recorder_name,notes,responsible_name)
    values(p_id,p_bill,p_due,p_date,p_amount,p_method,p_reference,auth.uid(),coalesce(p_payer,auth.uid()),
      (select name from public.roster(b.workspace_id) where id=coalesce(p_payer,auth.uid())),
      (select name from public.roster(b.workspace_id) where id=auth.uid()),p_notes,
      case when b.responsible is not null then public.responsible_name(b) end);
end;
$$;

notify pgrst,'reload schema';
commit;

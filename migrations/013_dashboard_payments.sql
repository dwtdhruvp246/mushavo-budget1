-- Save a Personal or Family schedule. Lock the bill just as record_payment does, so
-- an edit cannot detach a paid occurrence or change its currency during recording.
create function public.save_dashboard_schedule(
  p_id uuid, p_edit boolean, p_workspace uuid, p_name text, p_amount numeric, p_currency text,
  p_category text, p_responsible uuid, p_recurrence text, p_interval integer, p_due date,
  p_reminder integer, p_notes text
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
    insert into public.bills(id,workspace_id,name,amount,currency,category,responsible,recurrence,interval_count,due_date,reminder,notes)
    values(p_id,space.id,p_name,p_amount,p_currency,p_category,p_responsible,p_recurrence,p_interval,p_due,p_reminder,coalesce(p_notes,''));
    return;
  end if;
  if not p_edit then
    if (old_bill.name,old_bill.amount,old_bill.currency,old_bill.category,old_bill.responsible,old_bill.recurrence,
        old_bill.interval_count,old_bill.due_date,old_bill.reminder,old_bill.notes) is not distinct from
       (p_name,p_amount,p_currency,p_category,p_responsible,p_recurrence,p_interval,p_due,p_reminder,coalesce(p_notes,'')) then return; end if;
    raise exception 'This request identifier was already used.';
  end if;
  if (old_bill.amount,old_bill.currency,old_bill.recurrence,old_bill.interval_count,old_bill.due_date) is distinct from
     (p_amount,p_currency,p_recurrence,p_interval,p_due) and exists(select from public.payments where bill_id=p_id) then
    raise exception 'Dates, currency and amount are fixed once a payment is recorded.';
  end if;
  update public.bills set name=p_name,amount=p_amount,currency=p_currency,category=p_category,responsible=p_responsible,
    recurrence=p_recurrence,interval_count=p_interval,due_date=p_due,reminder=p_reminder,notes=coalesce(p_notes,'') where id=p_id;
end;
$$;
revoke all on function public.save_dashboard_schedule(uuid,boolean,uuid,text,numeric,text,text,uuid,text,integer,date,integer,text) from public,anon;
grant execute on function public.save_dashboard_schedule(uuid,boolean,uuid,text,numeric,text,text,uuid,text,integer,date,integer,text) to authenticated;

begin;
-- Existing bills, historical rules and writes from installed apps retain the calendar.
alter table public.bills add column due_basis text not null default 'scheduled'
  check(due_basis='scheduled' or (due_basis='payment' and recurrence<>'Once-off' and not purchase));
grant insert(due_basis) on public.bills to authenticated;
alter table public.bill_schedule_versions
  add column due_basis text not null default 'scheduled',
  add column renewal_due date,
  add constraint renewal_window check (
    (due_basis='scheduled' and renewal_due is null) or
    (due_basis='payment' and cadence<>'Once-off' and renewal_due is not null
     and isfinite(renewal_due) and renewal_due>=starts));

create function mushavo_internal.due_basis(p_bill uuid,p_due date)
returns text language sql stable security invoker set search_path='' as $$
  select coalesce((select v.due_basis from public.bill_schedule_versions v
    where v.bill_id=p_bill and v.starts<=p_due order by v.starts desc limit 1),'scheduled')
$$;
revoke all on function mushavo_internal.due_basis(uuid,date) from public,anon,authenticated,service_role;

-- Keep the dates of the paid installments as receipt keys. This cursor advances
-- only when the current installment is fully settled. All writers lock the bill.
create function mushavo_internal.refresh_renewal() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  v public.bill_schedule_versions;
  due date;
  last_payment date;
  paid numeric;
  cost numeric;
  next_due date;
  reversing boolean:=false;
  correcting boolean:=false;
begin
  if tg_table_name='payments' then
    due:=new.due_date;
    reversing:=new.voided_at is not null;
    if tg_op='UPDATE' then
      if (new.amount,new.paid_date,new.voided_at) is not distinct from
         (old.amount,old.paid_date,old.voided_at) then return new; end if;
      correcting:=not reversing;
    end if;
  else
    due:=new.nominal_due;
  end if;
  select * into v from public.bill_schedule_versions s
    where s.bill_id=new.bill_id and s.starts<=due order by s.starts desc limit 1;
  if not found or v.due_basis<>'payment' then return new; end if;
  select * into strict v from public.bill_schedule_versions s
    where s.bill_id=new.bill_id and s.starts=v.starts for update;
  if reversing then
    if exists(select from public.payments p where p.bill_id=new.bill_id and p.due_date>due and p.voided_at is null)
      then raise exception 'Reverse the later renewal first.'; end if;
    next_due:=due;
  else
    if correcting then
      if exists(select from public.bill_occurrences o where o.bill_id=new.bill_id and o.nominal_due>due)
        or exists(select from public.bill_schedule_versions s where s.bill_id=new.bill_id and s.starts>due)
        then raise exception 'A later installment depends on this renewal.'; end if;
    elsif due<>v.renewal_due then raise exception 'This renewal has changed. Refresh the bill.'; end if;
    select coalesce(sum(p.amount),0),max(p.paid_date) into paid,last_payment
      from public.payments p where p.bill_id=new.bill_id and p.due_date=due and p.voided_at is null;
    select coalesce((select o.amount from public.bill_occurrences o where o.bill_id=new.bill_id and o.nominal_due=due),v.amount) into cost;
    if paid<cost then
      if correcting then update public.bill_schedule_versions set renewal_due=due where bill_id=new.bill_id and starts=v.starts; end if;
      return new;
    end if;
    next_due:=case v.cadence when 'Every N days' then last_payment+v.interval_count
      else (last_payment+make_interval(months=>case v.cadence when 'Monthly' then 1 when 'Quarterly' then 3
        when 'Yearly' then 12 when 'Every N months' then v.interval_count end))::date end;
    if next_due<=due or next_due>date '9999-12-31' or exists(
      select from public.bill_occurrences o where o.bill_id=new.bill_id and o.effective_due=next_due)
      then raise exception 'The next expiry must fall after this installment on a date without another payment. Check the paid date and interval.'; end if;
  end if;
  update public.bill_schedule_versions set renewal_due=next_due where bill_id=new.bill_id and starts=v.starts;
  return new;
end $$;
revoke all on function mushavo_internal.refresh_renewal() from public,anon,authenticated,service_role;
create trigger advance_renewal after insert or update of voided_at,amount,paid_date on public.payments
  for each row execute function mushavo_internal.refresh_renewal();
create trigger confirm_renewal_amount after update of amount on public.bill_occurrences
  for each row when (old.amount is distinct from new.amount) execute function mushavo_internal.refresh_renewal();

create or replace function mushavo_internal.sync_bill_rule() returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.due_basis='scheduled' and not exists(select from public.workspaces where id=new.workspace_id and kind in('Personal','Family')) then return new; end if;
  if tg_op='UPDATE' then
    if (old.amount,old.currency,old.due_date,old.recurrence,old.interval_count,old.schedule_day,old.due_basis)
      is not distinct from (new.amount,new.currency,new.due_date,new.recurrence,new.interval_count,new.schedule_day,new.due_basis) then return new; end if;
    if old.plan_revision>0 or exists(select from public.bill_occurrences where bill_id=old.id) then
      raise exception 'Edit the installment or its future schedule from the updated app.'; end if;
    delete from public.bill_schedule_versions where bill_id=old.id;
  end if;
  insert into public.bill_schedule_versions values(new.id,new.workspace_id,new.currency,new.due_date,new.due_date,new.recurrence,
    new.interval_count,coalesce(new.schedule_day,extract(day from new.due_date)::int),new.amount,false,new.due_basis,
    case when new.due_basis='payment' then new.due_date end);
  return new;
end $$;
drop trigger sync_installment_rule on public.bills;
create trigger sync_installment_rule after insert or update of amount,currency,due_date,recurrence,interval_count,schedule_day,due_basis
  on public.bills for each row execute function mushavo_internal.sync_bill_rule();

create or replace function mushavo_internal.slots(p_bill uuid,p_from date,p_until date)
returns table(nominal date,effective date,amount numeric,estimated boolean) language sql stable set search_path='' as $$
  with rules as (
    select v.starts,coalesce(v.renewal_due,v.first_due) first_due,
      case when v.due_basis='payment' then 'Once-off' else v.cadence end cadence,
      v.amount,v.estimated,v.anchor_day,v.interval_count,lead(starts) over(order by starts) as stop from public.bill_schedule_versions v where v.bill_id=p_bill
  ), periods as (
    select r.*,greatest(p_from,first_due) as lo,least(p_until,coalesce(stop-1,p_until)) as hi,
      case cadence when 'Monthly' then 1 when 'Quarterly' then 3 when 'Yearly' then 12 when 'Every N months' then interval_count end as months
    from rules r
  ), candidates as (
    select first_due as due,p.amount,p.estimated from periods p where cadence='Once-off' and first_due between lo and hi
    union all
    select first_due+i*interval_count,p.amount,p.estimated from periods p
      cross join lateral generate_series((lo-first_due+interval_count-1)/interval_count,(hi-first_due)/interval_count) i
      where cadence='Every N days' and lo<=hi and first_due+i*interval_count between lo and hi
    union all
    select d.due,p.amount,p.estimated from periods p
      cross join lateral generate_series(date_trunc('month',lo::timestamp),date_trunc('month',hi::timestamp),interval '1 month') m
      cross join lateral (select least(m::date+anchor_day-1,(m+interval '1 month')::date-1) as due) d
      where months>0 and d.due between lo and hi and
        mod((extract(year from m)::int-extract(year from first_due)::int)*12+extract(month from m)::int-extract(month from first_due)::int,months)=0
  )
  select c.due,c.due,c.amount,c.estimated from candidates c where not exists(
    select from public.bill_occurrences o where o.bill_id=p_bill and o.nominal_due=c.due)
  union all select o.nominal_due,o.effective_due,o.amount,o.estimated from public.bill_occurrences o
    where o.bill_id=p_bill and not o.skipped and o.effective_due between p_from and p_until
$$;

-- Give older clients a single current date too. The real cadence is kept
-- for the new editor. No client must extrapolate unpaid future renewals.
create or replace function public.installment_plan(b public.bills) returns jsonb
language sql stable security invoker set search_path='' as $$
  select case when exists(select from public.bills actual where actual.id=b.id
    and (actual.plan_revision>0 or actual.due_basis='payment'))
    then jsonb_build_object('versions',coalesce((select jsonb_agg(to_jsonb(v)||jsonb_build_object('amount',v.amount::text)||
      case when v.due_basis='payment' then jsonb_build_object('cadence','Once-off','renewal_cadence',v.cadence,
        'first_due',v.renewal_due,'anchor_day',extract(day from v.renewal_due)::int) else '{}'::jsonb end order by starts)
      from public.bill_schedule_versions v where v.bill_id=b.id),'[]'),
      'slots',coalesce((select jsonb_agg(to_jsonb(o)||jsonb_build_object('amount',o.amount::text) order by nominal_due)
      from public.bill_occurrences o where o.bill_id=b.id),'[]')) end
$$;

-- One unambiguous PostgREST signature with a trailing optional parameter.
drop function public.save_dashboard_schedule(uuid,boolean,uuid,text,numeric,text,text,uuid,text,integer,date,integer,text,integer);
create function public.save_dashboard_schedule(
  p_id uuid, p_edit boolean, p_workspace uuid, p_name text, p_amount numeric, p_currency text,
  p_category text, p_responsible uuid, p_recurrence text, p_interval integer, p_due date,
  p_reminder integer, p_notes text, p_day integer default null, p_due_basis text default null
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
    p_due_basis:=coalesce(p_due_basis,'scheduled');
    if p_edit then raise exception 'This schedule is unavailable.'; end if;
    insert into public.bills(id,workspace_id,name,amount,currency,category,responsible,recurrence,interval_count,due_date,reminder,notes,schedule_day,due_basis)
    values(p_id,space.id,p_name,p_amount,p_currency,p_category,p_responsible,p_recurrence,p_interval,p_due,p_reminder,coalesce(p_notes,''),p_day,p_due_basis);
    return;
  end if;
  -- On a metadata edit from an earlier client, preserve the stored choice.
  p_due_basis:=coalesce(p_due_basis,case when p_edit then old_bill.due_basis else 'scheduled' end);
  if not p_edit then
    if (old_bill.name,old_bill.amount,old_bill.currency,old_bill.category,old_bill.responsible,old_bill.recurrence,
        old_bill.interval_count,old_bill.due_date,old_bill.reminder,old_bill.notes,old_bill.schedule_day,old_bill.due_basis) is not distinct from
       (p_name,p_amount,p_currency,p_category,p_responsible,p_recurrence,p_interval,p_due,p_reminder,coalesce(p_notes,''),p_day,p_due_basis) then return; end if;
    raise exception 'This request identifier was already used.';
  end if;
  if (old_bill.amount,old_bill.currency,old_bill.recurrence,old_bill.interval_count,old_bill.due_date,old_bill.schedule_day,old_bill.due_basis) is distinct from
     (p_amount,p_currency,p_recurrence,p_interval,p_due,p_day,p_due_basis) and exists(select from public.payments where bill_id=p_id) then
    raise exception 'Dates, currency and amount are fixed once a payment is recorded.';
  end if;
  update public.bills set name=p_name,amount=p_amount,currency=p_currency,category=p_category,responsible=p_responsible,
    recurrence=p_recurrence,interval_count=p_interval,due_date=p_due,schedule_day=p_day,due_basis=p_due_basis,reminder=p_reminder,notes=coalesce(p_notes,'') where id=p_id;
end;
$$;
revoke all on function public.save_dashboard_schedule(uuid,boolean,uuid,text,numeric,text,text,uuid,text,integer,date,integer,text,integer,text) from public,anon,authenticated,service_role;
grant execute on function public.save_dashboard_schedule(uuid,boolean,uuid,text,numeric,text,text,uuid,text,integer,date,integer,text,integer,text) to authenticated,service_role;

create or replace function public.edit_installment(p_id uuid,p_bill uuid,p_due date,p_revision bigint,p_action text,p_values jsonb) returns void
language plpgsql security definer set search_path='' as $$
declare b public.bills; o public.bill_occurrences; paid numeric; amount_value numeric; new_date date; why text; cad text; estimated_value boolean; basis text; old_basis text;
begin
  b:=mushavo_internal.writable_bill(p_bill);
  if not mushavo_internal.new_command(p_id,jsonb_build_array('edit installment',p_bill,p_due,p_revision,p_action,p_values)) then return; end if;
  if b.plan_revision is distinct from p_revision or b.purchase then raise exception 'Refresh this schedule and try again.'; end if;
  old_basis:=mushavo_internal.due_basis(p_bill,p_due);
  if p_action='future' then
    if not exists(select from public.bill_occurrences where bill_id=b.id and nominal_due=p_due) and not exists(
      select from mushavo_internal.slots(b.id,p_due,p_due) where nominal=p_due) then raise exception 'Choose an existing installment.'; end if;
    new_date:=(p_values->>'date')::date; cad:=p_values->>'cadence';
    if new_date is null or new_date<p_due or not isfinite(new_date) then raise exception 'The new series starts on or after the selected installment.'; end if;
    if exists(select from public.bill_schedule_versions where bill_id=b.id and starts>p_due) then
      raise exception 'A later schedule change already exists. Edit its starting installment separately.'; end if;
    basis:=coalesce(p_values->>'due_basis',old_basis);
    if (basis='payment' or old_basis='payment') and (
      exists(select from public.bill_occurrences x where x.bill_id=b.id and x.nominal_due>=p_due
        and (x.nominal_due>p_due or x.skipped or new_date<>p_due or x.effective_due<>p_due))
      or exists(select from public.payments p where p.bill_id=b.id and p.due_date>=p_due and p.voided_at is null))
      then raise exception 'Change the renewal schedule on the next unpaid installment without later saved dates.'; end if;
    insert into public.bill_schedule_versions values(b.id,b.workspace_id,b.currency,p_due,new_date,cad,
      coalesce((p_values->>'interval')::int,1),coalesce((p_values->>'day')::int,extract(day from new_date)::int),
      (p_values->>'amount')::numeric,coalesce((p_values->>'estimated')::boolean,false),basis,case when basis='payment' then new_date end)
      on conflict(bill_id,starts) do update set first_due=excluded.first_due,cadence=excluded.cadence,interval_count=excluded.interval_count,
        anchor_day=excluded.anchor_day,amount=excluded.amount,estimated=excluded.estimated,
        due_basis=excluded.due_basis,renewal_due=excluded.renewal_due;
    if exists(select from public.bill_occurrences x cross join lateral mushavo_internal.slots(b.id,x.effective_due,x.effective_due) s
      where x.bill_id=b.id and not x.skipped and x.effective_due>=p_due and s.nominal<>x.nominal_due) then raise exception 'A preserved installment already falls on a new due date.'; end if;
  else
    o:=mushavo_internal.materialize(b.id,p_due);
    select coalesce(sum(amount),0) into paid from public.payments where occurrence_id=o.id and voided_at is null;
    if p_action='skip' then
      if old_basis='payment' then raise exception 'A renewal waits for payment and cannot be skipped.'; end if;
      if paid>0 then raise exception 'An installment with payments cannot be skipped.'; end if;
      update public.bill_occurrences set skipped=true where id=o.id;
    elsif p_action='edit' then
      amount_value:=(p_values->>'amount')::numeric; new_date:=(p_values->>'date')::date;
      estimated_value:=coalesce((p_values->>'estimated')::boolean,false);
      if o.skipped or amount_value is null or new_date is null or paid>=o.amount or amount_value<paid or
        (paid>0 and (new_date<>o.effective_due or estimated_value)) then raise exception 'Check the recorded payments and remaining amount.'; end if;
      if exists(select from mushavo_internal.slots(b.id,new_date,new_date) where nominal<>p_due) then raise exception 'Another installment falls on this date.'; end if;
      if paid>0 and o.amount<>amount_value then
        why:=trim(p_values->>'reason');
        insert into public.bill_amount_adjustments values(p_id,o.id,o.amount,amount_value,why,auth.uid(),now());
      end if;
      update public.bill_occurrences set effective_due=new_date,amount=amount_value,estimated=estimated_value where id=o.id;
    else raise exception 'Unknown installment change.'; end if;
  end if;
  update public.bills set plan_revision=plan_revision+1 where id=b.id;
end $$;

-- Keep existing Business write checks and idempotency fingerprints intact.
-- Fail closed if any of the expected production definitions has changed.
do $migration$
declare change record; definition text;
begin
  for change in select * from (values
    ('public.personal_payment_edit_info(uuid)'::regprocedure,
     $old$elsif o.id is null or o.skipped or o.estimated then$old$,
     $new$elsif mushavo_internal.due_basis(b.id,p.due_date)='payment' and (
      exists(select from public.bill_occurrences later where later.bill_id=b.id and later.nominal_due>p.due_date)
      or exists(select from public.bill_schedule_versions v where v.bill_id=b.id and v.starts>p.due_date)) then
    reason:='A later installment depends on this renewal. The payment amount and date are fixed.';
  elsif o.id is null or o.skipped or o.estimated then$new$),
    ('mushavo_internal.business_record(uuid,uuid,text,jsonb)'::regprocedure,
     $old$'Quarterly','Yearly','Every N months')$old$,
     $new$'Quarterly','Yearly','Every N months','Every N days')$new$),
    ('mushavo_internal.business_record(uuid,uuid,text,jsonb)'::regprocedure,
     $old$reminder,notes,responsible,supplier,business_reference,business_tag,reporting_amount,reporting_currency)$old$,
     $new$reminder,notes,responsible,supplier,business_reference,business_tag,reporting_amount,reporting_currency,due_basis)$new$),
    ('mushavo_internal.business_record(uuid,uuid,text,jsonb)'::regprocedure,
     $old$invoice_ref,p_values->>'tag',report,w.currency);$old$,
     $new$invoice_ref,p_values->>'tag',report,w.currency,coalesce(p_values->>'due_basis','scheduled'));$new$),
    ('public.record_payment_legacy_business(uuid,uuid,date,date,numeric,text,text,uuid,text)'::regprocedure,
     $old$if (cadence=-1$old$,
     $new$if b.due_basis='payment' then
    if not exists(select from mushavo_internal.slots(b.id,p_due,p_due) where nominal=p_due)
      then raise exception 'This renewal has changed. Refresh the bill.'; end if;
  elsif (cadence=-1$new$),
    ('public.business_book(uuid)'::regprocedure,
     $old$'bills',coalesce((select jsonb_agg(to_jsonb(b)||jsonb_build_object('amount',b.amount::text,'reporting_amount',b.reporting_amount::text))$old$,
     $new$'bills',coalesce((select jsonb_agg(to_jsonb(b)||jsonb_build_object('amount',b.amount::text,'reporting_amount',b.reporting_amount::text)
       ||case when b.due_basis='payment' then jsonb_build_object('installment_plan',public.installment_plan(b)) else '{}'::jsonb end)$new$)
  ) as patches(proc,anchor,replacement) loop
    definition:=pg_get_functiondef(change.proc);
    if array_length(string_to_array(definition,change.anchor),1) is distinct from 2 then
      raise exception 'Review changed renewal function %',change.proc;
    end if;
    execute replace(definition,change.anchor,change.replacement);
  end loop;
end $migration$;
notify pgrst,'reload schema';
commit;


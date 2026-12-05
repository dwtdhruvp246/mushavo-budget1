begin;

alter table public.bills add column plan_revision bigint not null default 0;
alter table public.bills add unique(workspace_id,id,currency);
alter table public.accounts add unique(workspace_id,id,currency);
alter table public.movements add unique(account_id,id);
create table public.bill_schedule_versions (
  bill_id uuid not null, workspace_id uuid not null, currency text not null,
  starts date not null, first_due date not null, cadence text not null,
  interval_count integer not null check(interval_count between 1 and 3650),
  anchor_day integer not null check(anchor_day between 1 and 31),
  amount numeric not null check(amount>0 and public.valid_currency_amount(currency,amount)),
  estimated boolean not null default false,
  primary key(bill_id,starts),
  foreign key(workspace_id,bill_id,currency) references public.bills(workspace_id,id,currency) on update cascade on delete cascade,
  check(isfinite(starts) and isfinite(first_due) and first_due>=starts),
  check(cadence in('Once-off','Monthly','Quarterly','Yearly','Every N days','Every N months')),
  check(cadence<>'Every N months' or interval_count<=120),
  check(cadence in('Once-off','Every N days') or extract(day from first_due)::int=least(anchor_day,extract(day from date_trunc('month',first_due)+interval '1 month - 1 day')::int))
);
create table public.bill_occurrences (
  id uuid primary key, bill_id uuid not null, workspace_id uuid not null, currency text not null,
  nominal_due date not null check(isfinite(nominal_due)), effective_due date not null check(isfinite(effective_due)),
  amount numeric not null check(amount>0 and public.valid_currency_amount(currency,amount)),
  skipped boolean not null default false, estimated boolean not null default false,
  unique(bill_id,nominal_due), unique(bill_id,id,nominal_due), unique(workspace_id,id,currency),
  foreign key(workspace_id,bill_id,currency) references public.bills(workspace_id,id,currency) on delete cascade
);
create index installment_calendar on public.bill_occurrences(workspace_id,effective_due);
create table public.bill_amount_adjustments (
  id uuid primary key, occurrence_id uuid not null references public.bill_occurrences on delete cascade,
  old_amount numeric not null, new_amount numeric not null, reason text not null check(length(trim(reason)) between 1 and 500),
  actor uuid not null, recorded_at timestamptz not null default now()
);
create index adjustment_for_occurrence on public.bill_amount_adjustments(occurrence_id);
alter table public.payments add column occurrence_id uuid, add column effective_due date, add column voided_at timestamptz;
alter table public.payments add foreign key(bill_id,occurrence_id,due_date) references public.bill_occurrences(bill_id,id,nominal_due);
create index payments_by_occurrence on public.payments(occurrence_id) where occurrence_id is not null;

insert into public.bill_schedule_versions
  select b.id,b.workspace_id,b.currency,b.due_date,b.due_date,b.recurrence,b.interval_count,
    coalesce(b.schedule_day,extract(day from b.due_date)::int),b.amount,false
  from public.bills b join public.workspaces w on w.id=b.workspace_id where w.kind in ('Personal','Family');
insert into public.bill_occurrences(id,bill_id,workspace_id,currency,nominal_due,effective_due,amount)
  select gen_random_uuid(),p.bill_id,b.workspace_id,b.currency,p.due_date,p.due_date,b.amount
  from (select distinct bill_id,due_date from public.payments) p join public.bills b on b.id=p.bill_id
  join public.workspaces w on w.id=b.workspace_id where w.kind in ('Personal','Family');
update public.payments p set occurrence_id=o.id,effective_due=o.effective_due from public.bill_occurrences o
  where o.bill_id=p.bill_id and o.nominal_due=p.due_date;

-- Remove the pristine old version before a currency FK cascade could validate its old amount in the new currency.
create function mushavo_internal.pristine_currency_change() returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.currency is distinct from old.currency and exists(select from public.bill_schedule_versions where bill_id=old.id) then
    if old.plan_revision>0 or exists(select from public.bill_occurrences where bill_id=old.id) then raise exception 'Use a new series for a different currency.'; end if;
    delete from public.bill_schedule_versions where bill_id=old.id;
  end if;
  return new;
end $$;
revoke all on function mushavo_internal.pristine_currency_change() from public,anon,authenticated;
create trigger prepare_schedule_currency before update of currency on public.bills for each row execute function mushavo_internal.pristine_currency_change();
create function mushavo_internal.sync_bill_rule() returns trigger language plpgsql security definer set search_path='' as $$
begin
  if not exists(select from public.workspaces where id=new.workspace_id and kind in('Personal','Family')) then return new; end if;
  if tg_op='UPDATE' then
    if (old.amount,old.currency,old.due_date,old.recurrence,old.interval_count,old.schedule_day)
      is not distinct from (new.amount,new.currency,new.due_date,new.recurrence,new.interval_count,new.schedule_day) then return new; end if;
    if old.plan_revision>0 or exists(select from public.bill_occurrences where bill_id=old.id) then
      raise exception 'Edit the installment or its future schedule from the updated app.'; end if;
    delete from public.bill_schedule_versions where bill_id=old.id;
  end if;
  insert into public.bill_schedule_versions values(new.id,new.workspace_id,new.currency,new.due_date,new.due_date,new.recurrence,
    new.interval_count,coalesce(new.schedule_day,extract(day from new.due_date)::int),new.amount,false);
  return new;
end $$;
create trigger sync_installment_rule after insert or update of amount,currency,due_date,recurrence,interval_count,schedule_day
  on public.bills for each row execute function mushavo_internal.sync_bill_rule();

-- Evaluate a bounded range of calendar dates once per version. Month-end dates always use the original anchor.
create function mushavo_internal.slots(p_bill uuid,p_from date,p_until date)
returns table(nominal date,effective date,amount numeric,estimated boolean) language sql stable set search_path='' as $$
  with rules as (
    select v.*,lead(starts) over(order by starts) as stop from public.bill_schedule_versions v where v.bill_id=p_bill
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
create or replace function mushavo_internal.free_items(w uuid)
returns table(id uuid,name text,active boolean) language sql stable security definer set search_path='' as $$
  select b.id,b.name,row_number() over(order by b.free_selected desc,b.created_at,b.id)<=5
  from public.bills b left join lateral(select v.cadence,v.first_due from public.bill_schedule_versions v where v.bill_id=b.id order by starts desc limit 1) last_rule on true
  where b.workspace_id=w and not b.paused and not b.purchase and (coalesce(last_rule.cadence,b.recurrence)<>'Once-off' or exists(
    select from mushavo_internal.slots(b.id,least(b.due_date,coalesce((select min(o.effective_due) from public.bill_occurrences o where o.bill_id=b.id),b.due_date)),
      greatest(b.due_date,last_rule.first_due,(select max(o.effective_due) from public.bill_occurrences o where o.bill_id=b.id))) s
    where s.amount>coalesce((select sum(p.amount) from public.payments p where p.bill_id=b.id and p.due_date=s.nominal and p.voided_at is null),0)))
  order by b.free_selected desc,b.created_at,b.id
$$;

create function mushavo_internal.materialize(p_bill uuid,p_due date) returns public.bill_occurrences
language plpgsql set search_path='' as $$
declare o public.bill_occurrences;
begin
  select * into o from public.bill_occurrences where bill_id=p_bill and nominal_due=p_due;
  if found then return o; end if;
  insert into public.bill_occurrences(id,bill_id,workspace_id,currency,nominal_due,effective_due,amount,estimated)
    select gen_random_uuid(),b.id,b.workspace_id,b.currency,s.nominal,s.effective,s.amount,s.estimated
    from public.bills b cross join lateral mushavo_internal.slots(b.id,p_due,p_due) s where b.id=p_bill and s.nominal=p_due
    returning * into o;
  if o.id is null then raise exception 'Invalid due occurrence'; end if;
  return o;
end $$;

create function mushavo_internal.writable_bill(p_bill uuid,p_release boolean default false) returns public.bills language plpgsql set search_path='' as $$
declare b public.bills;
begin
  select b0.* into b from public.bills b0 join public.workspaces w on w.id=b0.workspace_id
    where b0.id=p_bill and ((w.kind='Personal' and w.owner_id=auth.uid()) or w.kind='Family')
    and public.member_role(w.id) in('Owner','Reviewer','Member') and mushavo_internal.workspace_writable(w.id)
    and (p_release or (not b0.paused and not public.plan_paused(b0))) for update of b0;
  if b.id is null then raise insufficient_privilege using message='Active bill access is required.'; end if;
  return b;
end $$;
create function mushavo_internal.personal_owner(p_workspace uuid,p_write boolean) returns void language plpgsql stable set search_path='' as $$
begin
  if not exists(select from public.workspaces w where w.id=p_workspace and w.kind='Personal' and w.owner_id=auth.uid()
    and public.member_role(w.id) is not null and (not p_write or mushavo_internal.workspace_writable(w.id))) then
    raise insufficient_privilege using message='Personal workspace unavailable.'; end if;
end $$;
create function mushavo_internal.new_command(p_key uuid,p_payload jsonb) returns boolean language plpgsql set search_path='' as $$
declare fp bytea:=sha256(convert_to(p_payload::text,'UTF8'));
begin
  if auth.uid() is null or p_key is null then raise exception 'A signed-in request is required.'; end if;
  insert into mushavo_internal.cash_requests values(auth.uid(),p_key,fp) on conflict do nothing;
  if found then return true; end if;
  if not exists(select from mushavo_internal.cash_requests where actor_id=auth.uid() and request_id=p_key and fingerprint=fp)
    then raise exception 'This request identifier is already used.'; end if;
  return false;
end $$;

create function public.installment_plan(b public.bills) returns jsonb language sql stable security invoker set search_path='' as $$
  select case when exists(select from public.bills actual where actual.id=b.id and actual.plan_revision>0)
    then jsonb_build_object('versions',coalesce((select jsonb_agg(to_jsonb(v)||jsonb_build_object('amount',v.amount::text) order by starts) from public.bill_schedule_versions v where v.bill_id=b.id),'[]'),
      'slots',coalesce((select jsonb_agg(to_jsonb(o)||jsonb_build_object('amount',o.amount::text) order by nominal_due) from public.bill_occurrences o where o.bill_id=b.id),'[]')) end
$$;

create function public.edit_installment(p_id uuid,p_bill uuid,p_due date,p_revision bigint,p_action text,p_values jsonb) returns void
language plpgsql security definer set search_path='' as $$
declare b public.bills; o public.bill_occurrences; paid numeric; amount_value numeric; new_date date; why text; cad text; estimated_value boolean;
begin
  b:=mushavo_internal.writable_bill(p_bill);
  if not mushavo_internal.new_command(p_id,jsonb_build_array('edit installment',p_bill,p_due,p_revision,p_action,p_values)) then return; end if;
  if b.plan_revision is distinct from p_revision or b.purchase then raise exception 'Refresh this schedule and try again.'; end if;
  if p_action='future' then
    if not exists(select from public.bill_occurrences where bill_id=b.id and nominal_due=p_due) and not exists(
      select from mushavo_internal.slots(b.id,p_due,p_due) where nominal=p_due) then raise exception 'Choose an existing installment.'; end if;
    new_date:=(p_values->>'date')::date; cad:=p_values->>'cadence';
    if new_date is null or new_date<p_due or not isfinite(new_date) then raise exception 'The new series starts on or after the selected installment.'; end if;
    if exists(select from public.bill_schedule_versions where bill_id=b.id and starts>p_due) then
      raise exception 'A later schedule change already exists. Edit its starting installment separately.'; end if;
    insert into public.bill_schedule_versions values(b.id,b.workspace_id,b.currency,p_due,new_date,cad,
      coalesce((p_values->>'interval')::int,1),coalesce((p_values->>'day')::int,extract(day from new_date)::int),
      (p_values->>'amount')::numeric,coalesce((p_values->>'estimated')::boolean,false))
      on conflict(bill_id,starts) do update set first_due=excluded.first_due,cadence=excluded.cadence,interval_count=excluded.interval_count,
        anchor_day=excluded.anchor_day,amount=excluded.amount,estimated=excluded.estimated;
    if exists(select from public.bill_occurrences x cross join lateral mushavo_internal.slots(b.id,x.effective_due,x.effective_due) s
      where x.bill_id=b.id and not x.skipped and x.effective_due>=p_due and s.nominal<>x.nominal_due) then raise exception 'A preserved installment already falls on a new due date.'; end if;
  else
    o:=mushavo_internal.materialize(b.id,p_due);
    select coalesce(sum(amount),0) into paid from public.payments where occurrence_id=o.id and voided_at is null;
    if p_action='skip' then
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

alter function public.record_payment(uuid,uuid,date,date,numeric,text,text,uuid,text) rename to record_payment_legacy_business;
revoke all on function public.record_payment_legacy_business(uuid,uuid,date,date,numeric,text,text,uuid,text) from public,anon,authenticated;
create function public.pay_installment(p_id uuid,p_bill uuid,p_due date,p_date date,p_amount numeric,p_method text,p_reference text,
  p_payer uuid,p_notes text,p_revision bigint) returns void language plpgsql security definer set search_path='' as $$
declare b public.bills; o public.bill_occurrences; paid numeric; prior public.payments;
begin
  b:=mushavo_internal.writable_bill(p_bill);
  select * into prior from public.payments where id=p_id;
  if found then
    if (prior.bill_id,prior.due_date,prior.paid_date,prior.amount,prior.method,prior.reference,prior.payer,prior.recorder,prior.notes)
      is not distinct from (p_bill,p_due,p_date,p_amount,p_method,p_reference,coalesce(p_payer,auth.uid()),auth.uid(),p_notes)
      then return; end if;
    raise exception 'Request identifier already used';
  end if;
  if b.plan_revision<>p_revision or p_revision is null then raise exception 'Refresh this installment and review the revised amount.'; end if;
  o:=mushavo_internal.materialize(b.id,p_due);
  select coalesce(sum(amount),0) into paid from public.payments where occurrence_id=o.id and voided_at is null;
  if o.skipped or o.estimated or p_date is null or p_date>current_date or not isfinite(p_date) or
    not public.valid_currency_amount(b.currency,p_amount) or p_amount<=0 or p_amount>o.amount-paid then raise exception 'Check the amount, confirmed installment and paid date.'; end if;
  if p_payer is not null and not exists(select from public.roster(b.workspace_id) where id=p_payer) then raise exception 'Payer must be an active member'; end if;
  insert into public.payments(id,bill_id,due_date,paid_date,amount,method,reference,recorder,payer,payer_name,recorder_name,notes,responsible_name,occurrence_id,effective_due)
    values(p_id,b.id,p_due,p_date,p_amount,p_method,p_reference,auth.uid(),coalesce(p_payer,auth.uid()),
      (select name from public.roster(b.workspace_id) where id=coalesce(p_payer,auth.uid())),
      (select name from public.roster(b.workspace_id) where id=auth.uid()),p_notes,public.responsible_name(b),o.id,o.effective_due);
end $$;
create function public.record_payment(p_id uuid,p_bill uuid,p_due date,p_date date,p_amount numeric,p_method text,p_reference text,
  p_payer uuid default null,p_notes text default null) returns void language plpgsql security definer set search_path='' as $$
begin
  if exists(select from public.bills b join public.workspaces w on w.id=b.workspace_id where b.id=p_bill and w.kind='Business') then
    perform public.record_payment_legacy_business(p_id,p_bill,p_due,p_date,p_amount,p_method,p_reference,p_payer,p_notes);
  else perform public.pay_installment(p_id,p_bill,p_due,p_date,p_amount,p_method,p_reference,p_payer,p_notes,0); end if;
end $$;

alter table public.bill_schedule_versions enable row level security;
alter table public.bill_occurrences enable row level security;
alter table public.bill_amount_adjustments enable row level security;
revoke all on public.bill_schedule_versions,public.bill_occurrences,public.bill_amount_adjustments from public,anon,authenticated;
grant select on public.bill_schedule_versions,public.bill_occurrences,public.bill_amount_adjustments to authenticated;
create policy read_schedule_versions on public.bill_schedule_versions for select to authenticated using (
  exists(select from public.bills b where b.id=bill_id and b.workspace_id=bill_schedule_versions.workspace_id));
create policy read_installments on public.bill_occurrences for select to authenticated using (
  exists(select from public.bills b where b.id=bill_id and b.workspace_id=bill_occurrences.workspace_id));
create policy read_adjustments on public.bill_amount_adjustments for select to authenticated using (
  exists(select from public.bill_occurrences o where o.id=occurrence_id));
revoke all on function public.installment_plan(public.bills),public.edit_installment(uuid,uuid,date,bigint,text,jsonb),
  public.pay_installment(uuid,uuid,date,date,numeric,text,text,uuid,text,bigint),public.record_payment(uuid,uuid,date,date,numeric,text,text,uuid,text) from public,anon,authenticated;
grant execute on function public.installment_plan(public.bills),public.edit_installment(uuid,uuid,date,bigint,text,jsonb),
  public.pay_installment(uuid,uuid,date,date,numeric,text,text,uuid,text,bigint),public.record_payment(uuid,uuid,date,date,numeric,text,text,uuid,text) to authenticated;
revoke all on function mushavo_internal.sync_bill_rule(),mushavo_internal.slots(uuid,date,date),mushavo_internal.materialize(uuid,date),
  mushavo_internal.writable_bill(uuid,boolean),mushavo_internal.personal_owner(uuid,boolean),mushavo_internal.new_command(uuid,jsonb) from public,anon,authenticated;
notify pgrst,'reload schema';
commit;

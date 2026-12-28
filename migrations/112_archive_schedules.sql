begin;
-- End the active schedule, never remove a receipt, a payment or its cash entry.
alter table public.bills
  add column archived_at timestamptz,
  add column archived_by uuid,
  add column archive_through date,
  add column archive_cancel boolean not null default false,
  add column archive_reason text,
  add constraint schedule_archive_complete check (
    (archived_at is null and archived_by is null and archive_through is null and not archive_cancel and archive_reason is null)
    or (archived_at is not null and archived_by is not null and archive_through is not null
      and isfinite(archive_through) and (not archive_cancel or archive_reason is not null)
      and (archive_reason is null or length(btrim(archive_reason)) between 2 and 500)));

-- Fixed installments already due or paid in advance remain collectible.
-- Use the original payment key, even for a moved or reversed installment.
create function mushavo_internal.keep_due(b public.bills, nominal date, effective date)
returns boolean language sql stable set search_path='' as $$
  select b.archived_at is null or (
    not b.archive_cancel and not b.purchase and b.due_basis is not null
    and coalesce((select v.due_basis from public.bill_schedule_versions v
       where v.bill_id=b.id and v.starts<=nominal order by v.starts desc limit 1),b.due_basis)='scheduled'
    and (effective<=b.archive_through or exists(
       select from public.payments p where p.bill_id=b.id and p.due_date=nominal)))
$$;
revoke all on function mushavo_internal.keep_due(public.bills,date,date) from public,anon,authenticated,service_role;

create function mushavo_internal.archive_payment_schedule(p_workspace uuid,p_bill uuid,p_cancel boolean,p_reason text,p_through date)
returns void language plpgsql security definer set search_path='' as $$
declare
  actor uuid:=auth.uid(); w public.workspaces; b public.bills; target record;
  reason text:=nullif(btrim(p_reason),'');
begin
  if actor is null or not exists(select from public.users where user_id=actor)
    then raise insufficient_privilege using message='Sign in to manage payments.'; end if;
  select * into w from public.workspaces x where x.id=p_workspace
    and public.member_role(x.id) in ('Owner','Reviewer') for update;
  if not found or public.workspace_writable(w.id) is not true
    or coalesce(public.member_role(w.id),'') not in ('Owner','Reviewer')
    or (w.kind='Personal' and w.owner_id is distinct from actor)
    or (w.kind='Business' and w.business_setup_complete is not true)
    then raise insufficient_privilege using message='Active owner or reviewer access required.'; end if;
  select * into b from public.bills x where x.id=p_bill and x.workspace_id=w.id and not x.paused
    and (w.kind<>'Business' or (x.supplier is not null and x.supplier_matched_at is null and not x.purchase and not exists(
      select from public.requests r where r.workspace_id=w.id and r.bill_id=x.id))) for update nowait;
  if not found then raise exception 'Choose an active bill in this workspace.'; end if;
  if b.archived_at is not null then
    if (b.archived_by,b.archive_through,b.archive_cancel,b.archive_reason)
      is not distinct from (actor,p_through,p_cancel,reason) then return; end if;
    raise exception 'Payment already deleted. Refresh its history.';
  end if;
  if p_cancel is null or (p_cancel and reason is null) or (reason is not null and
      (length(reason) not between 2 and 500 or reason !~ '[^[:space:]].*[^[:space:]]')) then
    raise exception 'Choose a balance option and give a reason for cancellation (2–500 characters).'; end if;
  -- Business uses the configured company day. Other workspaces use the device day.
  if p_through is null or not isfinite(p_through) or
    (case when w.kind='Business' then p_through<>(now() at time zone coalesce(w.business_preferences->>'timezone','UTC'))::date
     else p_through not between (now() at time zone 'Etc/GMT+12')::date and (now() at time zone 'Pacific/Kiritimati')::date end)
    then raise exception 'The day has changed. Refresh and check the balance again.'; end if;
  update public.bills set archived_at=now(), archived_by=actor, archive_through=p_through,
    archive_cancel=p_cancel, archive_reason=reason, plan_revision=plan_revision+1
    where id=b.id returning * into b;
  -- Close only removed targets. Release reservations without creating a cash movement.
  for target in select t.id from public.set_aside_targets t join public.bill_occurrences o on o.id=t.occurrence_id
    where o.bill_id=b.id and not t.closed and not mushavo_internal.keep_due(b,o.nominal_due,o.effective_due)
    order by t.id for update of t loop
    insert into public.set_aside_entries(target_id,contributor,amount,kind)
      select target.id,e.contributor,-sum(e.amount),'release' from public.set_aside_entries e where e.target_id=target.id
        group by e.contributor having sum(e.amount)>0;
    update public.set_aside_targets set closed=true where id=target.id;
  end loop;
end $$;
create function public.archive_payment_schedule(p_workspace uuid,p_bill uuid,p_cancel boolean,p_reason text,p_through date)
returns void language sql security invoker set search_path=''
return mushavo_internal.archive_payment_schedule(p_workspace,p_bill,p_cancel,p_reason,p_through);
revoke all on function public.archive_payment_schedule(uuid,uuid,boolean,text,date),
  mushavo_internal.archive_payment_schedule(uuid,uuid,boolean,text,date) from public,anon,authenticated,service_role;
grant execute on function public.archive_payment_schedule(uuid,uuid,boolean,text,date),
  mushavo_internal.archive_payment_schedule(uuid,uuid,boolean,text,date) to authenticated;

create function mushavo_internal.guard_archived_due() returns trigger
language plpgsql security definer set search_path='' as $$
declare b public.bills; effective date;
begin
  select * into b from public.bills where id=new.bill_id for share;
  if b.archived_at is null then return new; end if;
  select o.effective_due into effective from public.bill_occurrences o where o.bill_id=b.id and o.nominal_due=new.due_date;
  if not mushavo_internal.keep_due(b,new.due_date,coalesce(effective,new.due_date)) then
    raise exception 'This payment was deleted and has no outstanding balance on this date.'; end if;
  return new;
end $$;
revoke all on function mushavo_internal.guard_archived_due() from public,anon,authenticated,service_role;
create trigger archive_payment_guard before insert or update of bill_id,due_date on public.payments
  for each row execute function mushavo_internal.guard_archived_due();

create function mushavo_internal.guard_archived_schedule() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if old.archived_at is not null and
      (new.name,new.currency,new.amount,new.recurrence,new.interval_count,new.due_basis,new.due_date,new.schedule_day,
       new.business_repeat_through,new.supplier_matched_at,new.category,new.notes,new.reminder,new.archived_at,new.archive_cancel,
       new.archive_reason,new.archive_through,new.archived_by)
      is distinct from
      (old.name,old.currency,old.amount,old.recurrence,old.interval_count,old.due_basis,old.due_date,old.schedule_day,
       old.business_repeat_through,old.supplier_matched_at,old.category,old.notes,old.reminder,old.archived_at,old.archive_cancel,
       old.archive_reason,old.archive_through,old.archived_by)
  then raise exception 'This schedule was deleted. Start a new schedule instead.'; end if;
  return new;
end $$;
revoke all on function mushavo_internal.guard_archived_schedule() from public,anon,authenticated,service_role;
create trigger archive_schedule_guard before update on public.bills for each row execute function mushavo_internal.guard_archived_schedule();

-- Reuse the deployed date engine for both household payment entry points.
-- Preserve existing permissions, idempotency keys and cross-workspace checks.
do $migration$
declare change record; definition text;
begin
  for change in select * from (values
    ('mushavo_internal.slots(uuid,date,date)'::regprocedure,
      $old$select c.due,c.due,c.amount,c.estimated from candidates c where not exists(
    select from public.bill_occurrences o where o.bill_id=p_bill and o.nominal_due=c.due)
  union all select o.nominal_due,o.effective_due,o.amount,o.estimated from public.bill_occurrences o
    where o.bill_id=p_bill and not o.skipped and o.effective_due between p_from and p_until$old$,
      $new$select t.* from (select c.due as nominal,c.due as effective,c.amount,c.estimated from candidates c where not exists(
    select from public.bill_occurrences o where o.bill_id=p_bill and o.nominal_due=c.due)
  union all select o.nominal_due,o.effective_due,o.amount,o.estimated from public.bill_occurrences o
    where o.bill_id=p_bill and not o.skipped and o.effective_due between p_from and p_until) t
      join public.bills b on b.id=p_bill where b.archived_at is null or mushavo_internal.keep_due(b,t.nominal,t.effective)$new$),
    ('public.installment_plan(public.bills)'::regprocedure,
      $old$to_jsonb(o)||jsonb_build_object('amount',o.amount::text)$old$,
      $new$to_jsonb(o)||jsonb_build_object('amount',o.amount::text)||
        case when b.archived_at is not null then jsonb_build_object('has_history',
          exists(select from public.payments p where p.bill_id=o.bill_id and p.due_date=o.nominal_due))
          else '{}'::jsonb end$new$),
    ('public.edit_installment(uuid,uuid,date,bigint,text,jsonb)'::regprocedure,
      $old$old_basis:=mushavo_internal.due_basis(p_bill,p_due);$old$,
      $new$if b.archived_at is not null and not (p_action='edit' and exists(
        select from mushavo_internal.slots(b.id,(p_values->>'date')::date,(p_values->>'date')::date) s
          where s.nominal=p_due and s.estimated and not coalesce((p_values->>'estimated')::boolean,false)))
        then raise exception 'This schedule was deleted. Only a retained estimate can be confirmed.'; end if;
      old_basis:=mushavo_internal.due_basis(p_bill,p_due);$new$),
    ('public.manage_set_aside(uuid,uuid,date,text,jsonb)'::regprocedure,
      $old$o:=mushavo_internal.materialize(b.id,p_due);$old$,
      $new$if b.archived_at is not null and p_action not in ('close','release')
        then raise exception 'This schedule was deleted. Release any remaining funds.'; end if;
      o:=mushavo_internal.materialize(b.id,p_due);$new$),
    ('mushavo_internal.free_items(uuid)'::regprocedure,
      $old$and not b.paused and not b.purchase$old$,
      $new$and b.archived_at is null and not b.paused and not b.purchase$new$),
    ('public.free_schedule_limit()'::regprocedure,
      $old$select count(*) from public.bills b where b.workspace_id=w.id and not b.paused and not b.purchase and (b.recurrence<>'Once-off' or b.amount>coalesce((select sum(amount) from public.payments where bill_id=b.id),0))$old$,
      $new$select count(*) from mushavo_internal.free_items(w.id)$new$),
    ('mushavo_internal.guard_schedule_change()'::regprocedure,
      $old$if (to_jsonb(new)-'free_selected')$old$,
      $new$if old.archived_at is null and new.archived_at is not null then return new; end if;
    if (to_jsonb(new)-'free_selected')$new$)
  ) as patches(proc,anchor,replacement) loop
    definition:=pg_get_functiondef(change.proc);
    if array_length(string_to_array(definition,change.anchor),1) is distinct from 2 then
      raise exception 'Review changed payment function %',change.proc;
    end if;
    execute replace(definition,change.anchor,change.replacement);
  end loop;
end $migration$;
notify pgrst,'reload schema';
commit;

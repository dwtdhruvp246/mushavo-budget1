begin;

-- Retire only pending due reminders. Keep sent messages, receipts, account
-- verification and payment corrections intact. Delivery workers also recheck
-- the current schedule in case a refresh races with the archive transaction.
create function mushavo_internal.retire_bill_reminders() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  update mushavo_internal.reminder_deliveries
    set state='cancelled'
    where bill_id=new.id and kind='due' and state='waiting';
  update mushavo_internal.business_notices
    set active=false,action=false,read_at=coalesce(read_at,new.archived_at),push=false,mail=false
    where workspace_id=new.workspace_id and kind='supplier_due' and active
      and split_part(ref,'/',2)=new.id::text;
  return new;
end $$;
revoke all on function mushavo_internal.retire_bill_reminders() from public,anon,authenticated,service_role;
create trigger retire_bill_reminders after update of archived_at on public.bills
  for each row when (old.archived_at is null and new.archived_at is not null)
  execute function mushavo_internal.retire_bill_reminders();

-- Keep current authorization, currency, routing and delivery checks. Only
-- replace a fragment when its original definition still matches exactly.
do $migration$
declare change record; definition text;
begin
  for change in select * from (values
    ('mushavo_internal.reminder_candidates(timestamptz,uuid)'::regprocedure,
      $old$join public.bills b on b.workspace_id=w.id and not b.paused and not b.purchase$old$,
      $new$join public.bills b on b.workspace_id=w.id and not b.paused and not b.purchase and b.archived_at is null$new$),
    ('mushavo_internal.android_scheduled_events(timestamptz,uuid,text)'::regprocedure,
      $old$where b.workspace_id=x.wid and not b.paused and not b.purchase$old$,
      $new$where b.workspace_id=x.wid and not b.paused and not b.purchase and b.archived_at is null$new$),
    -- The household calendar keeps the original terms of a paid installment.
    -- A cancelled residual or expired service is never an obligation.
    ('public.payday_forecast(uuid,text,jsonb)'::regprocedure,
      $old$and (s.effective>=day0 or mushavo_internal.due_basis(b.id,s.nominal)='scheduled')$old$,
      $new$and (s.effective>=day0 or mushavo_internal.due_basis(b.id,s.nominal)='scheduled')
     and (b.archived_at is null or (not b.archive_cancel and mushavo_internal.due_basis(b.id,s.nominal)='scheduled'))$new$),
    ('mushavo_internal.closure_blockers(uuid)'::regprocedure,
      $old$and mushavo_internal.due_basis(b.id,slot.nominal)='scheduled' and slot.amount>coalesce($old$,
      $new$and (b.archived_at is null or not b.archive_cancel)
        and mushavo_internal.due_basis(b.id,slot.nominal)='scheduled' and slot.amount>coalesce($new$),
    -- Business budget totals add actual payments independently. This calendar
    -- only determines remaining commitments. Include future deposits already
    -- recorded, even when reversed, without adding intervening installments.
    ('mushavo_internal.business_notice_dates(public.bills,date,date)'::regprocedure,
      $old$if b.due_basis='payment' then$old$,
      $new$if b.archived_at is not null then
    if b.archive_cancel or b.due_basis='payment' then return; end if;
    if hi>b.archive_through then
      return query select distinct p.due_date from public.payments p
        where p.bill_id=b.id and p.due_date between lo and hi and p.due_date>b.archive_through;
      hi:=b.archive_through;
      if lo>hi then return; end if;
    end if;
  end if;
  if b.due_basis='payment' then$new$),
    ('mushavo_internal.closure_blockers(uuid)'::regprocedure,
      $old$case when b.recurrence='Once-off' then b.due_date else today_local end) due(day)$old$,
      $new$case when b.archived_at is not null and not b.archive_cancel
        then greatest(today_local,(select max(p.due_date) from public.payments p where p.bill_id=b.id))
        when b.recurrence='Once-off' then b.due_date else today_local end) due(day)$new$),
    -- Kept debts remain payable, but deleting a bill stops new due alerts,
    -- including those already waiting to go out when deletion was confirmed.
    ('mushavo_internal.sync_business_finance(uuid,timestamptz)'::regprocedure,
      $old$where b.workspace_id=p_workspace and b.supplier is not null and not b.paused$old$,
      $new$where b.workspace_id=p_workspace and b.supplier is not null and not b.paused and b.archived_at is null$new$),
    ('mushavo_internal.business_outbox(timestamptz,uuid)'::regprocedure,
      $old$where b.workspace_id=w.id and split_part(n.ref,'/',2)=b.id::text and not b.paused$old$,
      $new$where b.workspace_id=w.id and split_part(n.ref,'/',2)=b.id::text and not b.paused and b.archived_at is null$new$),
    ('mushavo_internal.business_finance_change()'::regprocedure,
      $old$reopened:=bill.due_basis='scheduled' and left_to_pay>0$old$,
      $new$reopened:=bill.archived_at is null and bill.due_basis='scheduled' and left_to_pay>0$new$),
    ('mushavo_internal.business_finance_current(mushavo_internal.business_notices,timestamptz,boolean)'::regprocedure,
      $old$and (p_mail or (b.due_basis='scheduled' and not b.paused and not b.purchase and p.due_date<local_day$old$,
      $new$and (p_mail or (b.archived_at is null and b.due_basis='scheduled' and not b.paused and not b.purchase and p.due_date<local_day$new$)
  ) as patches(proc,anchor,replacement) loop
    definition:=pg_get_functiondef(change.proc);
    if array_length(string_to_array(definition,change.anchor),1) is distinct from 2 then
      raise exception 'Review changed payment alert function %',change.proc;
    end if;
    execute replace(definition,change.anchor,change.replacement);
  end loop;
end $migration$;
commit;

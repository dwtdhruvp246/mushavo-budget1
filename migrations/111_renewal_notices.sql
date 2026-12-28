begin;

-- A prepaid renewal is planned up to its expiry day. After that it is
-- optional. Keep the actual money paid, including partial payments, in
-- the original due period. Use the same company day as the alert worker.
create function mushavo_internal.business_budget_used(w uuid,cc text,lo date,hi date,as_of date)
returns table(used numeric,last_change timestamptz)
language sql stable security invoker set search_path='' as $$
  with paid as materialized (
    select p.bill_id,p.due_date,sum(p.amount) amount,max(p.created_at) changed
    from public.payments p join public.bills b on b.id=p.bill_id
    where b.workspace_id=w and b.currency=cc and p.voided_at is null and p.due_date between lo and hi
    group by p.bill_id,p.due_date
  ), amounts as (
    select p.amount,p.changed from paid p
    union all
    select greatest(0,b.amount-coalesce(p.amount,0)),b.created_at
    from public.bills b cross join lateral mushavo_internal.business_notice_dates(b,lo,hi) s(due)
    left join paid p on p.bill_id=b.id and p.due_date=s.due
    where b.workspace_id=w and b.currency=cc and b.due_date<=hi and not b.paused and not b.purchase
      and (b.due_basis='scheduled' or s.due>=as_of)
    union all
    select r.amount,coalesce(r.reviewed_at,r.created_at) from public.requests r
    where r.workspace_id=w and r.currency=cc and r.status='Approved' and r.bill_id is null
      and r.value_date between lo and hi
    union all
    select -e.amount,e.created_at from mushavo_internal.business_entries e
    where e.workspace_id=w and e.currency=cc and e.kind='fee' and e.amount<0
      and e.reversed_at is null and e.value_date between lo and hi
  )
  select coalesce(sum(amount),0),max(changed) from amounts
$$;
revoke all on function mushavo_internal.business_budget_used(uuid,text,date,date,date)
  from public,anon,authenticated,service_role;

create or replace function mushavo_internal.business_budget_used(w uuid,cc text,lo date,hi date)
returns table(used numeric,last_change timestamptz)
language sql stable security invoker set search_path='' as $$
  select * from mushavo_internal.business_budget_used(w,cc,lo,hi,
    (now() at time zone coalesce((select x.business_preferences->>'timezone'
      from public.workspaces x where x.id=w),'UTC'))::date)
$$;

-- Payment-based Business dates now depend on the payment history. Keep
-- the old calendar and its original end-of-month handling for fixed bills.
alter function mushavo_internal.business_notice_dates(public.bills,date,date) stable;

-- Preserve the existing permissions, validation, routing and delivery
-- checks. Abort rather than silently missing a change on a drifted schema.
do $migration$
declare change record; definition text;
begin
  for change in select * from (values
    ('mushavo_internal.business_notice_dates(public.bills,date,date)'::regprocedure,
      $old$if b.recurrence='Once-off' then$old$,
      $new$if b.due_basis='payment' then
    return query select s.nominal from mushavo_internal.slots(b.id,lo,hi) s;
  elsif b.recurrence='Once-off' then$new$),
    -- Both household email and push already ask slots for upcoming dates.
    -- Only push also sends an arrears summary for yesterday's unpaid bills.
    ('mushavo_internal.android_scheduled_events(timestamptz,uuid,text)'::regprocedure,
      $old$and (x.workspace_kind='Personal' or b.responsible=x.uid)$old$,
      $new$and (x.workspace_kind='Personal' or b.responsible=x.uid)
          and (not timing.late or mushavo_internal.due_basis(b.id,s.nominal)='scheduled')$new$),
    ('public.payday_forecast(uuid,text,jsonb)'::regprocedure,
      $old$and not b.paused and s.amount>coalesce(p.paid,0)$old$,
      $new$and not b.paused and s.amount>coalesce(p.paid,0)
     and (s.effective>=day0 or mushavo_internal.due_basis(b.id,s.nominal)='scheduled')$new$),
    -- An optional renewal cannot prevent a workspace closing. The basis
    -- at the original due date protects older fixed Family instalments.
    ('mushavo_internal.closure_blockers(uuid)'::regprocedure,
      $old$and not b.purchase and slot.amount>coalesce($old$,
      $new$and not b.purchase
        and mushavo_internal.due_basis(b.id,slot.nominal)='scheduled' and slot.amount>coalesce($new$),
    ('mushavo_internal.closure_blockers(uuid)'::regprocedure,
      $old$where b.workspace_id=w and b.amount>coalesce($old$,
      $new$where b.workspace_id=w and b.due_basis='scheduled' and b.amount>coalesce($new$),
    ('mushavo_internal.sync_business_finance(uuid,timestamptz)'::regprocedure,
      $old$select b.id,b.name,b.currency,b.amount,b.reminder,s.due,$old$,
      $new$select b.id,b.name,b.currency,b.amount,b.reminder,s.due,b.due_basis,$new$),
    ('mushavo_internal.sync_business_finance(uuid,timestamptz)'::regprocedure,
      $old$and b.due_date<=today_local+b.reminder and b.amount>coalesce(settled.paid,0)$old$,
      $new$and b.due_date<=today_local+b.reminder and b.amount>coalesce(settled.paid,0)
      and (b.due_basis='scheduled' or s.due>=today_local)$new$),
    ('mushavo_internal.sync_business_finance(uuid,timestamptz)'::regprocedure,
      $old$heading:=case when stage='overdue' then 'Overdue supplier bill'$old$,
      $new$heading:=case when x.due_basis='payment' then
      case when x.due=today_local then 'Service expires today' else 'Service expires soon' end
      when stage='overdue' then 'Overdue supplier bill'$new$),
    ('mushavo_internal.sync_business_finance(uuid,timestamptz)'::regprocedure,
      $old$detail:=x.name||' · Due '||x.due||' · '||x.currency||' '||
      round(x.remaining,public.currency_scale(x.currency))||' outstanding.';$old$,
      $new$detail:=x.name||case when x.due_basis='payment' then ' · Expires ' else ' · Due ' end||
      x.due||' · '||x.currency||' '||round(x.remaining,public.currency_scale(x.currency))||
      case when x.due_basis='payment' then ' to renew.' else ' outstanding.' end;$new$),
    ('mushavo_internal.sync_business_finance(uuid,timestamptz)'::regprocedure,
      $old$b.workspace_id,b.currency,b.business_period_start,b.business_period_end) u$old$,
      $new$b.workspace_id,b.currency,b.business_period_start,b.business_period_end,today_local) u$new$),
    ('mushavo_internal.business_finance_current(mushavo_internal.business_notices,timestamptz,boolean)'::regprocedure,
      $old$b.workspace_id,b.currency,b.business_period_start,b.business_period_end) u$old$,
      $new$b.workspace_id,b.currency,b.business_period_start,b.business_period_end,local_day) u$new$),
    -- A correction still has an audit notice, but it cannot reopen debt
    -- on an expired prepaid service.
    ('mushavo_internal.business_finance_change()'::regprocedure,
      $old$reopened:=left_to_pay>0$old$,
      $new$reopened:=bill.due_basis='scheduled' and left_to_pay>0$new$),
    ('mushavo_internal.business_finance_change()'::regprocedure,
      $old$'. Unpaid instalments through that date remain due. Open the bill to check balances.';$old$,
      $new$case when new.due_basis='payment' then '. No further renewals are scheduled after that date.'
        else '. Unpaid instalments through that date remain due. Open the bill to check balances.' end;$new$),
    ('mushavo_internal.business_finance_current(mushavo_internal.business_notices,timestamptz,boolean)'::regprocedure,
      $old$and (p_mail or (not b.paused and not b.purchase and p.due_date<local_day$old$,
      $new$and (p_mail or (b.due_basis='scheduled' and not b.paused and not b.purchase and p.due_date<local_day$new$),
    -- Recheck pending deliveries between sweeps in case payment, reversal
    -- or local midnight made the queued expiry stale.
    ('mushavo_internal.business_outbox(timestamptz,uuid)'::regprocedure,
      $old$and (b.business_repeat_through is null or b.business_repeat_through>=split_part(n.ref,'/',3)::date)$old$,
      $new$and (b.business_repeat_through is null or b.business_repeat_through>=split_part(n.ref,'/',3)::date)
            and (b.due_basis='scheduled' or (
              split_part(n.ref,'/',3)::date >= (p_clock at time zone coalesce(w.business_preferences->>'timezone','UTC'))::date
              and exists(select from mushavo_internal.business_notice_dates(
                b,split_part(n.ref,'/',3)::date,split_part(n.ref,'/',3)::date))))$new$)
  ) as patches(proc,anchor,replacement) loop
    definition:=pg_get_functiondef(change.proc);
    if array_length(string_to_array(definition,change.anchor),1) is distinct from 2 then
      raise exception 'Review changed renewal function %',change.proc;
    end if;
    execute replace(definition,change.anchor,change.replacement);
  end loop;
end $migration$;
commit;

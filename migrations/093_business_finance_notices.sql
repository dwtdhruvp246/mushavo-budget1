begin;

-- The Business ledger uses the original schedule and nominal due date. The
-- flexible installment slots for Personal/Family are a different calendar.
create function mushavo_internal.business_notice_dates(b public.bills,lo date,hi date)
returns setof date language plpgsql immutable security invoker set search_path='' rows 12 as $$
declare
  m date; anchor integer; cadence integer; due date;
begin
  lo:=greatest(lo,b.due_date);
  hi:=least(hi,b.business_repeat_through);
  if b.paused or b.purchase or lo>hi or not isfinite(lo) or not isfinite(hi) then return; end if;
  if b.recurrence='Once-off' then
    if b.due_date between lo and hi then return next b.due_date; end if;
  elsif b.recurrence='Every N days' then
    return query select b.due_date+n*b.interval_count from generate_series(
      (lo-b.due_date+b.interval_count-1)/b.interval_count,(hi-b.due_date)/b.interval_count) as s(n);
  else
    anchor:=coalesce(b.schedule_day,extract(day from b.due_date)::int);
    cadence:=case b.recurrence when 'Monthly' then 1 when 'Quarterly' then 3
      when 'Yearly' then 12 else b.interval_count end;
    -- Start at the first month in range even for a long-running schedule.
    m:=date_trunc('month',lo::timestamp)::date;
    m:=(m+make_interval(months=>mod(cadence-mod(
      (extract(year from m)::int-extract(year from b.due_date)::int)*12+
       extract(month from m)::int-extract(month from b.due_date)::int,cadence),cadence)))::date;
    while m<=hi loop
      due:=least(m+anchor-1,(m+interval '1 month')::date-1);
      if due between lo and hi then return next due; end if;
      m:=(m+make_interval(months=>cadence))::date;
    end loop;
  end if;
end$$;
revoke all on function mushavo_internal.business_notice_dates(public.bills,date,date)
  from public,anon,authenticated,service_role;

-- Match the dashboard's paid + committed amounts. Count payments in the
-- invoice's saved due period, even when paid on a different day. A matched
-- invoice is the same commitment as the approved request it replaced.
create function mushavo_internal.business_budget_used(w uuid,cc text,lo date,hi date)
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
revoke all on function mushavo_internal.business_budget_used(uuid,text,date,date)
  from public,anon,authenticated,service_role;

-- Capture change events at source so newly promoted Reviewers are never
-- sent past corrections. All amounts are private, in-app text only.
create function mushavo_internal.business_finance_change()
returns trigger language plpgsql security definer set search_path='' as $$
declare
  wid uuid; actor uuid; heading text; detail text; typ text; target text; recipient_row record;
  tab_name text:='Activity & Transactions'; bill public.bills; left_to_pay numeric;
  happened timestamptz; reopened boolean:=false; zone_name text;
begin
  case tg_table_name
    when 'payments' then
      select b.* into bill from public.bills b join public.workspaces w on w.id=b.workspace_id
        where b.id=new.bill_id and w.kind='Business';
      if not found or exists(select from public.requests r where r.bill_id=new.bill_id
          and r.workspace_id=bill.workspace_id and r.record_type='Employee claim') then
        return null; -- Claimant and finance notices are handled together.
      end if;
      wid:=bill.workspace_id;
      actor:=new.voided_by;
      happened:=new.voided_at;
      typ:='payment_reversed';
      heading:='Payment record reversed';
      target:='payment/'||new.id;
      select coalesce(w.business_preferences->>'timezone','UTC') into zone_name
        from public.workspaces w where w.id=wid;
      select bill.amount-coalesce(sum(p.amount),0) into left_to_pay from public.payments p
        where p.bill_id=new.bill_id and p.due_date=new.due_date and p.voided_at is null;
      reopened:=left_to_pay>0 and left_to_pay<=new.amount and not bill.purchase and not bill.paused
        and new.due_date<(happened at time zone zone_name)::date;
      detail:=bill.name||' · '||bill.currency||' '||round(new.amount,public.currency_scale(bill.currency))||
        ' reversed for '||new.due_date||'.';
    when 'business_income' then
      wid:=new.workspace_id;
      actor:=new.voided_by;
      happened:=new.voided_at;
      typ:='income_voided';
      heading:='Income record voided';
      target:='income/'||new.id;
      detail:=new.title||' · '||new.currency||' '||round(new.amount,public.currency_scale(new.currency))||
        ' on '||new.value_date||'.';
    when 'business_entries' then
      wid:=new.workspace_id;
      actor:=new.reversed_by;
      happened:=new.reversed_at;
      typ:='fee_corrected';
      heading:='Transfer fee corrected';
      target:='fee/'||new.id;
      detail:=new.currency||' '||round(abs(new.amount),public.currency_scale(new.currency))||
        ' fee reversed for '||new.value_date||'.';
    when 'bills' then
      wid:=new.workspace_id;
      actor:=new.business_stopped_by;
      happened:=new.business_stopped_at;
      typ:='schedule_ended';
      heading:='Supplier schedule end date set';
      tab_name:='Bills & Recurring';
      target:='bill/'||new.id;
      detail:=new.name||' · Ends '||new.business_repeat_through||
        '. Unpaid instalments through that date remain due. Open the bill to check balances.';
    else return null;
  end case;
  if happened<mushavo_internal.business_launch() or not exists(
    select from public.workspaces w where w.id=wid and w.kind='Business' and w.business_setup_complete
      and not w.suspended and w.paid_through>happened) then return null; end if;
  for recipient_row in select * from mushavo_internal.business_people(wid)
    where role in ('Owner','Reviewer') and uid is distinct from actor
  loop
    perform mushavo_internal.put_business_notice(wid,recipient_row.uid,'fin:'||typ||':'||new.id,
      typ,heading,detail,false,tab_name,target,reopened and recipient_row.role='Owner',
      recipient_row.role='Owner','',happened);
  end loop;
  return null;
end$$;
revoke all on function mushavo_internal.business_finance_change()
  from public,anon,authenticated,service_role;

create trigger business_payment_correction_notice after update of voided_at on public.payments
  for each row when (old.voided_at is null and new.voided_at is not null)
  execute function mushavo_internal.business_finance_change();
create trigger business_income_correction_notice after update of voided_at on public.business_income
  for each row when (old.voided_at is null and new.voided_at is not null)
  execute function mushavo_internal.business_finance_change();
create trigger business_fee_correction_notice after update of reversed_at on mushavo_internal.business_entries
  for each row when (new.kind='fee' and old.reversed_at is null and new.reversed_at is not null)
  execute function mushavo_internal.business_finance_change();
create trigger business_schedule_end_notice after update of business_stopped_at on public.bills
  for each row when (old.business_stopped_at is null and new.business_stopped_at is not null)
  execute function mushavo_internal.business_finance_change();

-- A payment, correction or sign-off may commit between the last sweep and
-- a send. The sender checks this projection again on every claim. A reversal
-- email is a record of a correction, whereas the push needs an unpaid sum.
create function mushavo_internal.business_finance_current(
  n mushavo_internal.business_notices,p_clock timestamptz,p_mail boolean default false)
returns boolean language plpgsql stable security invoker set search_path='' as $$
declare
  local_day date; latest mushavo_internal.business_checks;
begin
  if n.kind not in ('budget_warning','account_difference','payment_reversed') then return true; end if;
  select (p_clock at time zone coalesce(w.business_preferences->>'timezone','UTC'))::date
    into local_day from public.workspaces w
    where w.id=n.workspace_id and w.kind='Business' and not w.suspended and w.paid_through>p_clock
      and w.business_setup_complete;
  if not found then return false; end if;
  if n.kind='payment_reversed' then
    return exists(select from public.payments p join public.bills b on b.id=p.bill_id
      where b.workspace_id=n.workspace_id and n.ref='payment/'||p.id and p.voided_at is not null
        and (p_mail or (not b.paused and not b.purchase and p.due_date<local_day
          and b.amount>coalesce((select sum(t.amount) from public.payments t where t.bill_id=b.id
            and t.due_date=p.due_date and t.voided_at is null),0))));
  elsif n.kind='budget_warning' then
    return exists(
      select from public.budgets b cross join lateral mushavo_internal.business_budget_used(
        b.workspace_id,b.currency,b.business_period_start,b.business_period_end) u
      where b.workspace_id=n.workspace_id and n.ref='budget/'||b.id
        and local_day between b.business_period_start and b.business_period_end
        and u.used>0 and (u.used>b.amount or (not p_mail and u.used=b.amount)));
  end if;
  select c.* into latest from mushavo_internal.business_checks c
    join mushavo_internal.business_accounts a on a.id=c.account_id
    where a.workspace_id=n.workspace_id and not a.archived and n.ref='account/'||a.id
      and n.event_key='fin:check:'||a.id||':'||c.as_of
    order by c.created_at desc,c.id desc limit 1;
  return found and latest.status='draft' and latest.actual<>latest.expected and not exists(
    select from mushavo_internal.business_checks d
    where d.account_id=latest.account_id and d.status='closed' and d.as_of>=latest.as_of);
end$$;
revoke all on function mushavo_internal.business_finance_current(mushavo_internal.business_notices,timestamptz,boolean)
  from public,anon,authenticated,service_role;

-- Called by both inbox and delivery refreshes. A new stage gets its own
-- delivery identity. Reading the same stage or making a partial payment
-- changes neither its identity nor the obligation.
create function mushavo_internal.sync_business_finance(p_workspace uuid,p_clock timestamptz)
returns void language plpgsql security invoker set search_path='' as $$
declare
  started timestamptz:=clock_timestamp(); launched timestamptz:=mushavo_internal.business_launch();
  boss uuid; handler uuid; lead_user uuid; finance uuid[]; person uuid;
  zone_name text; today_local date; event_time timestamptz; key_text text; stage text;
  heading text; detail text; x record; a record; c record; previous_notice mushavo_internal.business_notices;
  scheduled date; dispatch boolean; high boolean; allow_alert boolean;
  diff numeric; issues integer; drafts integer; reopened boolean; balance_text text;
begin
  select w.owner_id,coalesce(w.business_preferences->>'timezone','UTC')
    into boss,zone_name from public.workspaces w
    where w.id=p_workspace and w.kind='Business' and not w.suspended and w.business_setup_complete
      and w.paid_through>p_clock;
  if not found then
    update mushavo_internal.business_notices n set active=false,action=false,read_at=coalesce(n.read_at,p_clock),
      push=false,mail=false where n.workspace_id=p_workspace and n.active and n.event_key like 'fin:%';
    return;
  end if;
  today_local:=(p_clock at time zone zone_name)::date;
  finance:=array(select uid from mushavo_internal.business_people(p_workspace) where role in ('Owner','Reviewer'));
  handler:=mushavo_internal.business_lead(p_workspace,null,true);
  lead_user:=mushavo_internal.business_lead(p_workspace);

  -- A reversal is still a reportable correction after a subsequent payment.
  -- If that payment has cleared the balance, cancel the pending phone alert.
  update mushavo_internal.business_notices n set push=false
    where n.workspace_id=p_workspace and n.kind='payment_reversed' and n.active and n.push
      and not mushavo_internal.business_finance_current(n,p_clock);

  for x in
    select b.id,b.name,b.currency,b.amount,b.reminder,s.due,
      b.amount-coalesce(settled.paid,0) as remaining,settled.reversed_today
    from public.bills b cross join lateral
      mushavo_internal.business_notice_dates(b,b.due_date,today_local+b.reminder) s(due)
    cross join lateral (
      select sum(p.amount) filter(where p.voided_at is null) paid,
        coalesce(bool_or((p.voided_at at time zone zone_name)::date=today_local),false) reversed_today
      from public.payments p where p.bill_id=b.id and p.due_date=s.due
    ) settled
    where b.workspace_id=p_workspace and b.supplier is not null and not b.paused
      and not b.purchase and b.due_date<=today_local+b.reminder and b.amount>coalesce(settled.paid,0)
  loop
    stage:=case when x.due<today_local then 'overdue' else 'due' end;
    scheduled:=case when stage='overdue' then x.due+1 else x.due-x.reminder end;
    event_time:=(scheduled+time '09:00') at time zone zone_name;
    dispatch:=scheduled=today_local and event_time>=launched;
    heading:=case when stage='overdue' then 'Overdue supplier bill'
      when x.due=today_local then 'Supplier bill due today' else 'Supplier bill due soon' end;
    detail:=x.name||' · Due '||x.due||' · '||x.currency||' '||
      round(x.remaining,public.currency_scale(x.currency))||' outstanding.';
    foreach person in array finance loop
      -- The Owner already received (or made) today's correction.
      allow_alert:=dispatch and not (x.reversed_today and person=boss);
      perform mushavo_internal.put_business_notice(p_workspace,person,'fin:bill:'||x.id||':'||x.due,
        'supplier_due',heading,detail,true,'Bills & Recurring','due/'||x.id||'/'||x.due,
        allow_alert and person=handler,allow_alert and stage='overdue' and person=boss,stage,event_time);
    end loop;
  end loop;

  for x in
    select b.id,b.amount,b.currency,b.business_period_start lo,b.business_period_end hi,u.used,u.last_change
    from public.budgets b cross join lateral mushavo_internal.business_budget_used(
      b.workspace_id,b.currency,b.business_period_start,b.business_period_end) u
    where b.workspace_id=p_workspace and today_local between b.business_period_start and b.business_period_end
  loop
    key_text:='fin:budget:'||x.id;
    -- Retain the same delivery identity if a corrected fee takes the budget
    -- below its warning level. Crossing the same level twice must not spam.
    if x.used=0 or x.used*5<x.amount*4 then
      update mushavo_internal.business_notices n set kind='budget_recovered',title='Budget below 80%',
        body=x.lo||' to '||x.hi||' · '||x.currency||' '||
          round(x.amount-x.used,public.currency_scale(x.currency))||' available.',
        read_at=coalesce(n.read_at,p_clock),push=false,mail=false,touched_at=clock_timestamp()
        where n.workspace_id=p_workspace and n.recipient=any(finance) and n.event_key=key_text and n.active;
      continue;
    end if;
    high:=x.used>=x.amount;
    event_time:=greatest(x.lo::timestamp at time zone zone_name,x.last_change);
    heading:=case when x.used>x.amount then 'Budget exceeded' when high then 'Budget reached 100%'
      else 'Budget reached 80%' end;
    balance_text:=x.currency||' '||round(abs(x.amount-x.used),public.currency_scale(x.currency))||
      case when x.used>x.amount then ' over budget.' else ' available.' end;
    detail:=x.lo||' to '||x.hi||' · Paid and committed '||x.currency||' '||
      round(x.used,public.currency_scale(x.currency))||' · '||balance_text;
    foreach person in array finance loop
      select n.* into previous_notice from mushavo_internal.business_notices n
        where n.workspace_id=p_workspace and n.recipient=person and n.event_key=key_text;
      stage:=case when high or previous_notice.version='100' then '100' else '80' end;
      perform mushavo_internal.put_business_notice(p_workspace,person,key_text,'budget_warning',
        heading,detail,false,'Budgets','budget/'||x.id,
        high and event_time>=launched and person in (boss,lead_user),
        x.used>x.amount and event_time>=launched and person=boss,stage,event_time);
    end loop;
  end loop;

  -- Mirror the Accounts page. Only the newest check for each statement
  -- date after the last closed period can still require attention.
  for a in
    select acc.id,acc.name,acc.currency,last_closed.as_of,last_closed.created_at,
      last_closed.id closed_id,unsigned.n,unsigned.latest_entry
    from mushavo_internal.business_accounts acc
    left join lateral (
      select d.id,d.as_of,d.created_at from mushavo_internal.business_checks d
        where d.account_id=acc.id and d.status='closed'
        order by d.as_of desc,d.created_at desc,d.id desc limit 1
    ) last_closed on true
    cross join lateral (
      select count(*) n,max(e.created_at) latest_entry from mushavo_internal.business_entries e
        where e.account_id=acc.id and e.reversed_at is null and e.value_date>last_closed.as_of
    ) unsigned
    where acc.workspace_id=p_workspace and not acc.archived
  loop
    issues:=0; drafts:=0; reopened:=false;
    for c in
      select distinct on (d.as_of) d.* from mushavo_internal.business_checks d
      where d.account_id=a.id and (a.as_of is null or d.as_of>a.as_of)
      order by d.as_of desc,d.created_at desc,d.id desc
    loop
      if c.status='reopened' then reopened:=true; continue; end if;
      if c.status<>'draft' then continue; end if;
      drafts:=drafts+1;
      diff:=c.actual-c.expected;
      if diff=0 then continue; end if;
      issues:=issues+1;
      key_text:='fin:check:'||a.id||':'||c.as_of;
      detail:=a.name||' · '||c.as_of||case when diff<0 then ' · Short by ' else ' · Over by ' end||
        a.currency||' '||round(abs(diff),public.currency_scale(a.currency))||'. Review the saved check.';
      foreach person in array finance loop
        select n.* into previous_notice from mushavo_internal.business_notices n
          where n.workspace_id=p_workspace and n.recipient=person and n.event_key=key_text and n.active;
        event_time:=coalesce(previous_notice.send_after,c.created_at);
        perform mushavo_internal.put_business_notice(p_workspace,person,key_text,'account_difference',
          'Account difference saved',detail,true,'Accounts','account/'||a.id,
          person=boss and event_time>=launched,
          person=boss and event_time>=launched and p_clock>=event_time+interval '24 hours','',event_time);
      end loop;
    end loop;
    if issues>0 then continue; end if;
    if reopened or drafts>0 or a.n>0 then
      stage:=case when reopened then 'reopened' when drafts>0 then 'draft' else 'entries' end;
      heading:=case when reopened then 'Account reopened for review'
        when drafts>0 then 'Account check awaiting sign-off' else 'New entries after sign-off' end;
      detail:=a.name||' · '||case when drafts>0 then 'Check the statement before sign-off.'
        else 'Review the latest entries before sign-off.' end;
      foreach person in array finance loop
        perform mushavo_internal.put_business_notice(p_workspace,person,'fin:sign:'||a.id,'account_signoff',
          heading,detail,person=boss,'Accounts','account/'||a.id,false,false,
          stage||':'||coalesce(a.closed_id::text,''),p_clock);
      end loop;
    elsif a.closed_id is not null and a.created_at>=launched then
      -- A completed check is an update for Reviewers, never a sign-off task.
      foreach person in array finance loop
        if person<>boss then
          perform mushavo_internal.put_business_notice(p_workspace,person,'fin:sign:'||a.id,'account_checked',
            'Account signed off',a.name||' · Checked through '||a.as_of||'.',false,'Accounts',
            'account/'||a.id,false,false,'closed:'||a.closed_id,a.created_at);
        end if;
      end loop;
    end if;
  end loop;

  update mushavo_internal.business_notices n
    set active=false,action=false,read_at=coalesce(n.read_at,p_clock),push=false,mail=false
    where n.workspace_id=p_workspace and n.active and n.event_key like 'fin:%'
      and (not (n.recipient=any(finance)) or
        (n.touched_at<started and n.kind in ('supplier_due','budget_warning','budget_recovered',
          'account_difference','account_signoff','account_checked')));
end$$;
revoke all on function mushavo_internal.sync_business_finance(uuid,timestamptz)
  from public,anon,authenticated,service_role;

commit;

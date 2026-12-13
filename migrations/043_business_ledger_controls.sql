-- Business ledger corrections. Keep existing command IDs, bill links and role boundaries.
-- Old clients only receive active payments in the original collection.
alter table public.bills
  add column supplier_matched_at timestamptz,
  add column supplier_matched_by uuid references auth.users;

-- Corrections preserve the original payment and proof, including its original recorder.
alter table public.payments
  add column voided_by uuid references auth.users,
  add column voided_by_name text,
  add column void_reason text;

-- The Business UI and older payment forms share this function. Lock in the same
-- order as business_record so concurrent submissions see the latest balance.
create or replace function public.record_payment_legacy_business(p_id uuid,p_bill uuid,p_due date,p_date date,p_amount numeric,
  p_method text,p_reference text,p_payer uuid default null,p_notes text default null)
returns void language plpgsql security definer set search_path='' as $$
declare b public.bills; w public.workspaces; existing public.payments; cadence int; n int; operating_day date;
begin
  select space.* into strict w from public.workspaces space join public.bills bill on bill.workspace_id=space.id
    where bill.id=p_bill and space.kind='Business' and public.member_role(space.id) in ('Owner','Reviewer')
      and public.workspace_writable(space.id) for update of space;
  select * into strict b from public.bills where id=p_bill and workspace_id=w.id and not paused for update;
  select * into existing from public.payments where id=p_id;
  if found then
    if (existing.bill_id,existing.due_date,existing.paid_date,existing.amount,existing.method,existing.reference,
        existing.payer,existing.recorder,existing.notes)
      is not distinct from (p_bill,p_due,p_date,p_amount,p_method,p_reference,coalesce(p_payer,auth.uid()),auth.uid(),p_notes)
      then return; end if;
    raise exception 'Request identifier already used';
  end if;
  operating_day:=(now() at time zone coalesce(w.business_preferences->>'timezone','UTC'))::date;
  if p_due is null or not isfinite(p_due) then raise exception 'Invalid due occurrence'; end if;
  cadence := case b.recurrence when 'Monthly' then 1 when 'Quarterly' then 3 when 'Yearly' then 12
    when 'Every N months' then b.interval_count when 'Every N days' then -1 else 0 end;
  n := (extract(year from p_due)-extract(year from b.due_date))*12+extract(month from p_due)-extract(month from b.due_date);
  if (cadence=-1 and (p_due<b.due_date or mod(p_due-b.due_date,b.interval_count)<>0)) or n<0
     or (cadence=0 and p_due<>b.due_date)
     or (cadence>0 and (mod(n,cadence)<>0 or extract(day from p_due)::integer<>least(coalesce(b.schedule_day,extract(day from b.due_date)::integer),
         extract(day from date_trunc('month',p_due)+interval '1 month -1 day')::integer)))
    then raise exception 'Invalid due occurrence'; end if;
  if not public.valid_currency_amount(b.currency,p_amount) then raise exception 'Check the amount for %.', b.currency; end if;
  -- A fresh command can still describe a repeated payment. An equal instalment
  -- for the same day and occurrence needs a distinct reference, even for cash.
  if exists(select from public.payments p
    where p.bill_id=p_bill and p.due_date=p_due and p.voided_at is null and p.paid_date=p_date and p.amount=p_amount
      and lower(regexp_replace(coalesce(p.reference,''),'[[:space:]]+','','g')) =
          lower(regexp_replace(coalesce(p_reference,''),'[[:space:]]+','','g'))) then
    raise exception 'Payment already recorded for this bill, date, amount and reference. Check payment history. For a separate instalment, use its own reference.';
  end if;
  if p_date is null or not isfinite(p_date) or p_date>operating_day or p_amount<=0 or
    p_amount>b.amount-coalesce((select sum(amount) from public.payments where bill_id=p_bill and due_date=p_due and voided_at is null),0)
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
revoke all on function public.record_payment_legacy_business(uuid,uuid,date,date,numeric,text,text,uuid,text) from public,anon,authenticated;

-- Save the employee and decision maker at the time of each action. The claimant
-- is independent of the payer and recorder, even after a member leaves.
alter table public.requests add column claimant_name text, add column reviewer_name text;
create function mushavo_internal.business_claim_names() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  if new.record_type<>'Employee claim' or auth.uid() is null then return new; end if;
  if tg_op='INSERT' then
    select nullif(btrim(name),'') into new.claimant_name
      from public.roster(new.workspace_id) where id=new.creator;
  elsif old.status='Pending' and new.status in ('Approved','Declined') then
    -- The earlier review entry point sets the status but has no reviewer fields.
    new.reviewed_by:=auth.uid();
    new.reviewed_at:=now();
    select nullif(btrim(name),'') into new.reviewer_name
      from public.roster(new.workspace_id) where id=new.reviewed_by;
  end if;
  return new;
end;
$$;
revoke all on function mushavo_internal.business_claim_names() from public,anon,authenticated;
create trigger business_claim_names before insert or update of status on public.requests
  for each row execute function mushavo_internal.business_claim_names();

-- Keep member_role() at Viewer for expired subscriptions. Only SELECTs use the
-- underlying role. The caller's membership, account and mailbox checks still apply.
create function public.business_read_role(p_workspace uuid)
returns text language sql stable security invoker set search_path='' as $$
  select case when w.owner_id=(select auth.uid()) then 'Owner'
    else (select m.role from public.members m where m.workspace_id=w.id and m.user_id=(select auth.uid())) end
  from public.workspaces w
  where w.id=p_workspace and w.kind='Business' and not w.suspended and w.paid_through is not null
    and public.member_role(w.id) is not null
$$;
revoke all on function public.business_read_role(uuid) from public,anon,service_role;
grant execute on function public.business_read_role(uuid) to authenticated;

alter policy business_income_finance on public.business_income
  using (public.business_read_role(workspace_id) in ('Owner','Reviewer'));
alter policy business_scope on public.bills using (
  not exists(select from public.workspaces w where w.id=bills.workspace_id and w.kind='Business')
  or (public.business_read_role(workspace_id) is not null and
      (public.business_read_role(workspace_id) in ('Owner','Reviewer') or responsible=(select auth.uid())
       or exists(select from public.requests r where r.bill_id=bills.id and r.workspace_id=bills.workspace_id
          and r.creator=(select auth.uid()))))
);
alter policy business_request_active on public.requests
  using(public.workspace_writable(workspace_id) or public.business_read_role(workspace_id) is not null);
create policy business_request_finance_read on public.requests for select to authenticated
  using(public.business_read_role(workspace_id) in ('Owner','Reviewer'));
alter policy business_budget_scope on public.budgets
  using((public.workspace_writable(workspace_id) and public.member_role(workspace_id) in ('Owner','Reviewer'))
    or public.business_read_role(workspace_id) in ('Owner','Reviewer'));

create or replace function public.business_book(p_workspace uuid) returns jsonb language sql stable security invoker set search_path='' as $$
select jsonb_build_object(
 'read_role',public.business_read_role(w.id),'read_only',not public.workspace_writable(w.id),
 'bills',coalesce((select jsonb_agg(to_jsonb(b)||jsonb_build_object('amount',b.amount::text,'reporting_amount',b.reporting_amount::text))
   from public.bills b where b.workspace_id=w.id),'[]'::jsonb),
 'payments',coalesce((select jsonb_agg(to_jsonb(p)||jsonb_build_object('amount',p.amount::text))
   from public.payments p join public.bills b on p.bill_id=b.id where b.workspace_id=w.id and p.voided_at is null),'[]'::jsonb),
 'reversed_payments',coalesce((select jsonb_agg(to_jsonb(p)||jsonb_build_object('amount',p.amount::text))
   from public.payments p join public.bills b on p.bill_id=b.id where b.workspace_id=w.id and p.voided_at is not null),'[]'::jsonb),
 'requests',coalesce((select jsonb_agg(to_jsonb(r)||jsonb_build_object('amount',r.amount::text,'reporting_amount',r.reporting_amount::text)
   -- Only legacy claims without snapshots require the current workspace roster.
   ||case when r.record_type='Employee claim' then jsonb_build_object(
     'claimant_name',coalesce(r.claimant_name,(select nullif(btrim(name),'') from public.roster(w.id) where id=r.creator)),
     'reviewer_name',case when r.reviewed_by is not null then coalesce(r.reviewer_name,
       (select nullif(btrim(name),'') from public.roster(w.id) where id=r.reviewed_by)) end) else '{}'::jsonb end)
   from public.requests r where r.workspace_id=w.id),'[]'::jsonb),
 'income',coalesce((select jsonb_agg(to_jsonb(i)||jsonb_build_object('amount',i.amount::text,'reporting_amount',i.reporting_amount::text))
   from public.business_income i where i.workspace_id=w.id),'[]'::jsonb),
 'budgets',coalesce((select jsonb_agg(to_jsonb(b)||jsonb_build_object('amount',b.amount::text))
   from public.budgets b where b.workspace_id=w.id),'[]'::jsonb),
 'setup',(select to_jsonb(s) from public.business_setup s where s.workspace_id=w.id)
) from public.workspaces w where w.id=p_workspace and w.kind='Business' and public.business_read_role(w.id) is not null;
$$;
revoke all on function public.business_book(uuid) from public,anon;
grant execute on function public.business_book(uuid) to authenticated;

create or replace function public.business_record(p_workspace uuid,p_id uuid,p_action text,p_values jsonb) returns void
language plpgsql security definer set search_path='' as $$
declare w public.workspaces; v_actor uuid:=auth.uid(); role_name text; finance boolean; submitted bytea;
  cc text; amt numeric; report numeric; dt date; operating_day date; typ text; source_name text; b uuid; r public.requests; target uuid; decision text; invoice_ref text; matched public.bills;
begin
  select * into strict w from public.workspaces where id=p_workspace and kind='Business' and business_setup_complete and public.workspace_writable(id) for update;
  role_name:=public.member_role(w.id); finance:=role_name in('Owner','Reviewer');
  if v_actor is null or role_name is null or role_name='Viewer' or p_id is null or p_values is null or octet_length(p_values::text)>12000 then raise exception 'This action requires company access.'; end if;
  submitted:=sha256(convert_to(jsonb_build_array(w.id,p_action,p_values)::text,'UTF8'));
  insert into mushavo_internal.business_commands values(v_actor,p_id,submitted) on conflict do nothing;
  if not found then
    if exists(select 1 from mushavo_internal.business_commands command where command.actor=v_actor and command.request_id=p_id and command.fingerprint=submitted) then return; end if;
    raise exception 'This action identifier was already used.';
  end if;
  operating_day:=(now() at time zone coalesce(w.business_preferences->>'timezone','UTC'))::date;
  if p_action in ('Income received','Company expense','Supplier bill','Spending request','Employee claim') then
    cc:=p_values->>'currency'; amt:=(p_values->>'amount')::numeric; dt:=(p_values->>'date')::date;
    report:=case when cc=w.currency then amt else (p_values->>'reporting_amount')::numeric end;
    source_name:=p_values->>'source';
    if not coalesce(cc=any(array_prepend(w.currency,w.additional_currencies)),false) or amt is null or amt<=0
      or not public.valid_currency_amount(cc,amt) or report is null or report<=0 or not public.valid_currency_amount(w.currency,report)
      or dt is null or coalesce(length(trim(p_values->>'title')),0) not between 1 and 160
      or length(coalesce(p_values->>'notes',''))>1000 then raise exception 'Check the title, currency, amount, reporting amount, date and notes.'; end if;
    if p_action in('Income received','Company expense','Employee claim') and dt>operating_day then raise exception 'Select an actual date through today.'; end if;
    if p_action in('Income received','Employee claim') and coalesce(source_name,'') not in ('Cash','Bank transfer','Mobile money','Card','Other') then raise exception 'Choose a payment source.'; end if;
    if p_action='Income received' then
      if not finance then raise exception 'Company finance access is required.'; end if;
      insert into public.business_income(id,workspace_id,title,party,amount,currency,reporting_amount,reporting_currency,value_date,source,category,tag,reference,notes,creator)
        values(p_id,w.id,p_values->>'title',p_values->>'party',amt,cc,report,w.currency,dt,source_name,coalesce(p_values->>'category','Income'),p_values->>'tag',p_values->>'reference',p_values->>'notes',v_actor);
    elsif p_action='Supplier bill' then
      if not finance or coalesce(length(trim(p_values->>'party')),0) not between 2 and 160 then raise exception 'Choose a supplier and an authorized finance account.'; end if;
      typ:=coalesce(p_values->>'recurrence','Once-off');
      if typ not in('Once-off','Monthly','Quarterly','Yearly','Every N months') then raise exception 'Choose a valid recurrence.'; end if;
      -- The workspace and command are already locked. A supplier invoice for an approved
      -- request completes the existing bill, preserving its ID, approved value and payments.
      target:=nullif(p_values->>'approved_request','')::uuid;
      invoice_ref:=nullif(btrim(p_values->>'reference',E' \t\n\r'),'');
      if target is not null then
        select * into r from public.requests where workspace_id=w.id and id=target
          and record_type='Spending request' and status='Approved' and bill_id is not null for update;
        select * into matched from public.bills where workspace_id=w.id and id=r.bill_id
          and supplier is null and not purchase and not paused and recurrence='Once-off' for update;
        if not found then raise exception 'Select an unmatched approved spending request in this company.'; end if;
        if typ<>'Once-off' or (amt,cc) is distinct from (r.amount,r.currency)
          or (amt,cc) is distinct from (matched.amount,matched.currency)
          or (matched.reporting_currency=w.currency and matched.reporting_amount is distinct from report) then
          raise exception 'Match the approved amount and currency on a once-off bill. Review differences before recording the invoice.';
        end if;
        if dt<>matched.due_date and exists(select from public.payments where bill_id=matched.id) then
          raise exception 'Keep the existing due date because this purchase has a payment history.';
        end if;
        invoice_ref:=coalesce(invoice_ref,nullif(btrim(r.reference,E' \t\n\r'),''));
      end if;
      if invoice_ref is not null and exists(
        select from public.bills x where x.workspace_id=w.id
          and lower(btrim(x.supplier,E' \t\n\r'))=lower(btrim(p_values->>'party',E' \t\n\r'))
          and lower(btrim(x.business_reference,E' \t\n\r'))=lower(invoice_ref)
          and (x.supplier_matched_at is not null or coalesce(p_values->>'duplicate','')<>'yes')
      ) then raise exception 'Possible duplicate supplier reference. Check existing bills first.'; end if;
      if invoice_ref is not null and lower(btrim(r.reference,E' \t\n\r')) is distinct from lower(invoice_ref) and exists(
        select from public.requests x where x.workspace_id=w.id and x.status='Approved'
          and x.record_type='Spending request' and x.bill_id is not null
          and lower(btrim(x.reference,E' \t\n\r'))=lower(invoice_ref)
      ) then raise exception 'Select the approved spending request with this reference or check its existing invoice.'; end if;
      -- A supplier may use an invoice number different from the purchase reference.
      -- Require a deliberate choice for a similar, still unmatched commitment.
      if target is null and typ='Once-off' and coalesce(p_values->>'duplicate','')<>'yes' and exists(
        select from public.requests x join public.bills y on y.id=x.bill_id and y.workspace_id=x.workspace_id
        where x.workspace_id=w.id and x.record_type='Spending request' and x.status='Approved'
          and y.supplier is null and not y.paused and not y.purchase and y.recurrence='Once-off'
          and y.currency=cc and y.amount=amt and lower(trim(x.title))=lower(trim(p_values->>'title'))
      ) then raise exception 'An approved request has the same title and amount. Match it or confirm this is a separate purchase.'; end if;
      if target is not null then
        update public.bills set supplier=trim(p_values->>'party'),supplier_matched_at=now(),supplier_matched_by=v_actor,
          business_reference=invoice_ref,due_date=dt,name=p_values->>'title',
          notes=coalesce(nullif(p_values->>'notes',''),matched.notes),reminder=coalesce((p_values->>'reminder')::int,matched.reminder)
          where id=matched.id;
      else
        insert into public.bills(id,workspace_id,name,amount,currency,category,due_date,recurrence,interval_count,reminder,notes,responsible,supplier,business_reference,business_tag,reporting_amount,reporting_currency)
          values(p_id,w.id,p_values->>'title',amt,cc,coalesce(p_values->>'category','Supplier'),dt,typ,coalesce((p_values->>'interval')::int,1),coalesce((p_values->>'reminder')::int,3),coalesce(p_values->>'notes',''),v_actor,trim(p_values->>'party'),invoice_ref,p_values->>'tag',report,w.currency);
      end if;
    else
      decision:='Pending';
      if p_action='Company expense' and p_values->>'owner_entry'='ready' and role_name='Owner' then
        decision:='Approved'; b:=p_id;
        insert into public.bills(id,workspace_id,name,amount,currency,category,due_date,recurrence,responsible,notes,business_tag,business_reference,reporting_amount,reporting_currency)
          values(b,w.id,p_values->>'title',amt,cc,coalesce(p_values->>'category','Expense'),dt,'Once-off',v_actor,coalesce(p_values->>'notes',''),p_values->>'tag',p_values->>'reference',report,w.currency);
      end if;
      insert into public.requests(id,workspace_id,creator,title,amount,currency,status,bill_id,record_type,value_date,category,tag,source,reference,notes,reporting_amount,reporting_currency,reviewed_at,reviewed_by)
        values(p_id,w.id,v_actor,p_values->>'title',amt,cc,decision,b,p_action,dt,p_values->>'category',p_values->>'tag',source_name,p_values->>'reference',p_values->>'notes',report,w.currency,
        case when b is not null then now() end, case when b is not null then v_actor end);
    end if;
    if role_name='Owner' and p_values->>'setup_draft'='yes' then
      update public.business_setup set draft=draft-'draft_title'-'draft_amount'-'draft_date'-'draft_currency'-'draft_type' where workspace_id=w.id;
    end if;
  elsif p_action='review' then
    if not finance then raise exception 'Review access is required.'; end if;
    target:=(p_values->>'record')::uuid;
    select * into strict r from public.requests where id=target and workspace_id=w.id and status='Pending' and creator<>v_actor for update;
    decision:=p_values->>'decision';
    if decision not in ('Approved','Declined') or decision is null then raise exception 'Choose a decision.'; end if;
    if decision='Declined' and coalesce(length(trim(p_values->>'reason')),0)<2 then raise exception 'Enter a reason.'; end if;
    if decision='Approved' then
      insert into public.bills(workspace_id,name,amount,currency,category,due_date,recurrence,responsible,notes,business_tag,business_reference,reporting_amount,reporting_currency)
        values(w.id,r.title,r.amount,r.currency,coalesce(r.category,'Business request'),coalesce(r.value_date,operating_day),'Once-off',r.creator,coalesce(r.notes,''),r.tag,r.reference,r.reporting_amount,r.reporting_currency) returning id into b;
    end if;
    update public.requests set status=decision,bill_id=b,reviewed_at=now(),reviewed_by=v_actor,review_reason=p_values->>'reason' where id=r.id;
  elsif p_action='settle' then
    if not finance or coalesce(p_values->>'source','') not in ('Cash','Bank transfer','Mobile money','Card','Other') then raise exception 'Finance access and a company payment source are required.'; end if;
    select id into strict b from public.bills where id=(p_values->>'bill')::uuid and workspace_id=w.id;
    perform public.record_payment(p_id,b,(p_values->>'due')::date,(p_values->>'date')::date,(p_values->>'amount')::numeric,p_values->>'source',p_values->>'reference',null,p_values->>'notes');
  elsif p_action='reverse_settlement' then
    if not finance or coalesce(length(btrim(p_values->>'reason')),0) not between 2 and 500
       or p_values->>'reason' !~ '[^[:space:]].*[^[:space:]]' then raise exception 'Finance access and a reason are required.'; end if;
    update public.payments p set voided_at=now(),voided_by=v_actor,void_reason=btrim(p_values->>'reason'),
      voided_by_name=(select name from public.roster(w.id) where id=v_actor)
      from public.bills bill
      where p.id=(p_values->>'record')::uuid and p.bill_id=bill.id and bill.workspace_id=w.id and p.voided_at is null;
    if not found then raise exception 'This payment is unavailable or already reversed.'; end if;
  elsif p_action='void' then
    if not finance or coalesce(length(trim(p_values->>'reason')),0) not between 2 and 500 then raise exception 'Finance access and a reason are required.'; end if;
    update public.business_income set voided_at=now(),voided_by=v_actor,void_reason=p_values->>'reason'
      where workspace_id=w.id and id=(p_values->>'record')::uuid and voided_at is null;
    if not found then raise exception 'This income is unavailable or already voided.'; end if;
  else raise exception 'Unknown company action.'; end if;
end$$;
revoke all on function public.business_record(uuid,uuid,text,jsonb) from public,anon;
grant execute on function public.business_record(uuid,uuid,text,jsonb) to authenticated;

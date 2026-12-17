begin;

-- Creation IDs, recorder and payer snapshots, and receipt paths stay on the
-- original payment. Keep prior values private and give them its deletion policy.
alter table public.payments add column edit_revision integer not null default 0;
create table mushavo_internal.personal_payment_edits (
  payment_id uuid not null references public.payments(id) on delete cascade,
  revision integer not null check (revision>0),
  actor_id uuid not null,
  request_id uuid not null,
  edited_at timestamptz not null default now(),
  previous_amount numeric not null,
  previous_paid_date date not null,
  previous_method text not null,
  previous_reference text,
  previous_notes text,
  previous_name text,
  previous_category text,
  primary key (payment_id,revision),
  unique (actor_id,request_id)
);
alter table mushavo_internal.personal_payment_edits enable row level security;
revoke all on mushavo_internal.personal_payment_edits from public,anon,authenticated;

-- Older Cashbook clients read the amount before posting without a row lock.
-- Serialize the snapshot with edits and reject an out-of-date debit, even if
-- the client started posting before an edit committed.
create or replace function mushavo_internal.cash_payment_snapshot() returns trigger
language plpgsql security definer set search_path='' as $$
declare p public.payments;
begin
  if new.payment_id is not null then
    select * into strict p from public.payments where id=new.payment_id for update;
    if p.edit_revision>0 and (new.amount,new.value_date) is distinct from (-p.amount,p.paid_date) then
      raise exception 'This payment has changed. Refresh before linking it to Cashbook.';
    end if;
    select b.name,p.due_date into strict new.source_name,new.source_due_date
      from public.bills b where b.id=p.bill_id;
  end if;
  return new;
end $$;

-- This is also the write-time check, run again after the payment is locked.
-- A financial lock still allows corrections to descriptive fields.
create function public.personal_payment_edit_info(p_payment uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  p public.payments;
  b public.bills;
  o public.bill_occurrences;
  reason text;
begin
  select pay.* into p from public.payments pay
    join public.bills bill on bill.id=pay.bill_id
    join public.workspaces w on w.id=bill.workspace_id
    where pay.id=p_payment and pay.voided_at is null and w.kind='Personal'
      and w.owner_id=auth.uid() and public.member_role(w.id)='Owner'
      and mushavo_internal.workspace_writable(w.id)
      and not bill.paused and not public.plan_paused(bill);
  if not found then raise insufficient_privilege using message='This Personal payment is unavailable.'; end if;
  select * into strict b from public.bills where id=p.bill_id;
  select * into o from public.bill_occurrences
    where id=p.occurrence_id and bill_id=b.id and nominal_due=p.due_date;

  if exists(select from public.movements m where m.payment_id=p.id and
      (m.reversal is null or exists(select from public.statement_matches s
        where s.movement_id=m.id and s.corrected_at is null))) then
    reason:='This payment is linked to Cashbook. Its amount and date are fixed until the posting is corrected.';
  elsif exists(select from public.payment_cash_treatments where payment_id=p.id and kind='opening balance') then
    reason:='This payment is included in an opening balance. Its amount and date are fixed.';
  elsif o.id is null or o.skipped or o.estimated then
    reason:='The original installment is unavailable. Its amount and date are fixed.';
  elsif b.purchase and (
    b.id<>p.id or b.recurrence<>'Once-off' or b.plan_revision<>0
    or b.amount<>p.amount or o.amount<>p.amount or b.due_date<>p.paid_date
    or o.nominal_due<>p.paid_date or o.effective_due<>p.paid_date
    or exists(select from public.payments where bill_id=b.id and id<>p.id)
    or exists(select from public.bill_occurrences where bill_id=b.id and id<>o.id)
    or exists(select from public.bill_amount_adjustments where occurrence_id=o.id)
    or exists(select from public.set_aside_targets where occurrence_id=o.id)
    or (select count(*) from public.bill_schedule_versions where bill_id=b.id)<>1
  ) then
    reason:='This purchase has additional history. Its amount and date are fixed.';
  end if;
  return jsonb_build_object('revision',p.edit_revision,'locked',reason is not null,'reason',reason);
end $$;

create function public.edit_personal_payment(
  p_payment uuid, p_revision integer, p_request uuid, p_amount numeric, p_date date,
  p_method text, p_reference text, p_notes text, p_name text, p_category text
) returns void language plpgsql security definer set search_path='' as $$
declare
  b public.bills;
  w public.workspaces;
  p public.payments;
  o public.bill_occurrences;
  info jsonb;
  financial_change boolean;
  paid_elsewhere numeric;
begin
  -- Serialize with pay_installment and edit_installment on the parent bill,
  -- with save_payday on the workspace and with Cashbook on the payment.
  select bill.* into b from public.bills bill
    join public.payments pay on pay.bill_id=bill.id
    join public.workspaces space on space.id=bill.workspace_id
    where pay.id=p_payment and space.kind='Personal' and space.owner_id=auth.uid()
      and public.member_role(space.id)='Owner'
    for update of bill;
  if not found then raise insufficient_privilege using message='This Personal payment is unavailable.'; end if;
  select * into strict w from public.workspaces where id=b.workspace_id for update;
  perform mushavo_internal.personal_owner(w.id,true);
  select * into p from public.payments where id=p_payment and bill_id=b.id for update;
  if not found then raise insufficient_privilege using message='This Personal payment is unavailable.'; end if;
  if not mushavo_internal.new_command(p_request,jsonb_build_array(
    'edit Personal payment',p_payment,p_revision,trim_scale(p_amount),p_date,p_method,p_reference,p_notes,p_name,p_category
  )) then return; end if;

  info:=public.personal_payment_edit_info(p.id);
  if p_revision is distinct from p.edit_revision then
    raise exception 'This payment has changed. Refresh and try again.';
  end if;
  if not public.valid_currency_amount(b.currency,p_amount) or p_amount<=0
     or p_date is null or not isfinite(p_date) or p_date>current_date then
    raise exception 'Check the amount and paid date.';
  end if;
  if p_method is null or (p_method<>p.method and p_method not in ('EFT','Cash','Card','Bank deposit','Other'))
    or length(p_reference)>160 or length(p_notes)>1000 then
    raise exception 'Check the payment method, reference and notes.';
  end if;
  if b.purchase then
    if nullif(btrim(p_name),'') is null or length(p_name)>160
      or nullif(btrim(p_category),'') is null or length(p_category)>160 then
      raise exception 'Check the purchase name and category.';
    end if;
  elsif p_name is not null or p_category is not null then
    raise exception 'Only a purchase can be renamed or recategorized here.';
  end if;

  financial_change:=(p_amount,p_date) is distinct from (p.amount,p.paid_date);
  if financial_change and (info->>'locked')::boolean then
    raise exception using message=info->>'reason';
  end if;
  if not financial_change and (p_method,p_reference,p_notes) is not distinct from (p.method,p.reference,p.notes)
    and (not b.purchase or (p_name,p_category) is not distinct from (b.name,b.category)) then return; end if;

  if financial_change then
    select * into strict o from public.bill_occurrences where id=p.occurrence_id for update;
    if not b.purchase then
      select coalesce(sum(amount),0) into paid_elsewhere from public.payments
        where bill_id=b.id and due_date=p.due_date and id<>p.id and voided_at is null;
      if p_amount+paid_elsewhere>o.amount then
        raise exception 'The payment exceeds the outstanding installment amount.';
      end if;
      -- Reopening a settled bill must not pause a different active schedule.
      if p_amount<p.amount and (w.plan='Free' or w.paid_through<=now()) and (
        select count(*) filter(where active)>=5 and not bool_or(id=b.id)
        from mushavo_internal.free_items(w.id)
      ) then
        raise exception 'The Free plan allows five active schedules. Free a slot before reopening this bill.';
      end if;
    end if;
  end if;

  insert into mushavo_internal.personal_payment_edits(
    payment_id,revision,actor_id,request_id,previous_amount,previous_paid_date,previous_method,
    previous_reference,previous_notes,previous_name,previous_category
  ) values (
    p.id,p.edit_revision+1,auth.uid(),p_request,p.amount,p.paid_date,p.method,
    p.reference,p.notes,case when b.purchase then b.name end,case when b.purchase then b.category end
  );

  if b.purchase and financial_change then
    -- Only a purchase with one payment, one rule and one plain occurrence can
    -- reach here. Temporarily detach the composite FK inside this transaction.
    -- The normal bill trigger rebuilds the rule. Keep both original IDs.
    update public.payments set occurrence_id=null where id=p.id;
    delete from public.bill_occurrences where id=o.id;
    update public.bills set name=p_name,category=p_category,amount=p_amount,due_date=p_date where id=b.id;
    insert into public.bill_occurrences(id,bill_id,workspace_id,currency,nominal_due,effective_due,amount)
      values(o.id,b.id,w.id,b.currency,p_date,p_date,p_amount);
    p.due_date:=p_date;
    p.effective_due:=p_date;
  elsif b.purchase and (p_name,p_category) is distinct from (b.name,b.category) then
    update public.bills set name=p_name,category=p_category where id=b.id;
  end if;
  update public.payments set amount=p_amount,paid_date=p_date,method=p_method,
    reference=p_reference,notes=p_notes,occurrence_id=p.occurrence_id,
    due_date=p.due_date,effective_due=p.effective_due,edit_revision=p.edit_revision+1
    where id=p.id;
end $$;

revoke all on function public.personal_payment_edit_info(uuid),
  public.edit_personal_payment(uuid,integer,uuid,numeric,date,text,text,text,text,text) from public,anon,authenticated;
grant execute on function public.personal_payment_edit_info(uuid),
  public.edit_personal_payment(uuid,integer,uuid,numeric,date,text,text,text,text,text) to authenticated;

commit;

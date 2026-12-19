begin;

-- The selected Cashbook always belongs to the signed-in person's Personal
-- workspace. The source may instead be an active Family they can write to.
create function mushavo_internal.cashbook_payment_source(p_account uuid,p_workspace uuid)
returns public.accounts language plpgsql stable set search_path='' as $$
declare a public.accounts;
begin
  select x.* into a from public.accounts x join public.workspaces w on w.id=x.workspace_id
    where x.id=p_account and not x.archived and w.kind='Personal' and w.owner_id=auth.uid()
      and public.member_role(w.id)='Owner' and mushavo_internal.workspace_writable(w.id);
  if not found or (p_workspace is distinct from a.workspace_id and not exists(
    select from public.workspaces f where f.id=p_workspace and f.kind='Family'
      and public.member_role(f.id) in ('Owner','Member','Reviewer') and mushavo_internal.workspace_writable(f.id)
  )) then raise insufficient_privilege using message='This Cashbook account or payment workspace is unavailable.'; end if;
  return a;
end $$;
revoke all on function mushavo_internal.cashbook_payment_source(uuid,uuid) from public,anon,authenticated,service_role;

-- Paid rows identify individual payments. Open installments use the scheduled
-- date as their key, even when moved to another calendar month. Keep all money
-- as decimal text and never send a receipt path to the Cashbook picker.
create function public.cashbook_payments(p_account uuid,p_workspace uuid,p_month date)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  a public.accounts:=mushavo_internal.cashbook_payment_source(p_account,p_workspace);
  personal boolean:=p_workspace=a.workspace_id;
  result jsonb;
begin
  if p_month is null or p_month not between date '0001-01-01' and date '9999-12-01'
     or extract(day from p_month)<>1 then raise exception 'Choose a valid payment month.'; end if;
  with eligible as materialized (
    select b.id,b.name,b.category,b.currency,b.plan_revision,b.paused,b as source_bill
    from public.bills b where b.workspace_id=p_workspace and b.currency=a.currency
      and (personal or b.responsible=auth.uid())
  ), recorded as (
    select p.id,b.id bill_id,b.name,b.category,b.currency,p.due_date,coalesce(p.effective_due,p.due_date) effective_due,
      p.amount::text amount,p.edit_revision revision,p.responsible_name,p.paid_date,p.method,
      p.reference,p.notes,p.payer_name,p.recorder_name,p.proof_path is not null has_receipt,
      (personal or coalesce(p.payer=auth.uid(),false)) can_link
    from eligible b join public.payments p on p.bill_id=b.id
    where p.voided_at is null
      and not exists(select from public.movements m where m.payment_id=p.id and m.reversal is null and m.workspace_id=a.workspace_id)
      and not exists(select from public.payment_cash_treatments t where t.payment_id=p.id)
  ), outstanding as (
    select b.id bill_id,b.name,b.category,b.currency,s.nominal due_date,s.effective effective_due,
      (s.amount-history.paid)::text amount,b.plan_revision revision,
      case when not personal then public.responsible_name(b.source_bill) end responsible_name,
      s.amount::text total,history.paid::text paid_amount
    from eligible b cross join lateral mushavo_internal.slots(b.id,p_month,(p_month+interval '1 month')::date-1) s
    cross join lateral (select coalesce(sum(p.amount),0) paid from public.payments p
      where p.bill_id=b.id and p.due_date=s.nominal and p.voided_at is null) history
    where not b.paused and not public.plan_paused(b.source_bill) and not s.estimated and s.amount>history.paid
  )
  select jsonb_build_object(
    'paid',coalesce((select jsonb_agg(to_jsonb(r) order by r.paid_date desc,r.id) from recorded r),'[]'::jsonb),
    'unpaid',coalesce((select jsonb_agg(to_jsonb(o) order by o.effective_due,o.name,o.bill_id,o.due_date)
      from outstanding o),'[]'::jsonb))
  into result;
  return result;
end $$;

create function public.post_cashbook_payment(
  p_request uuid,p_account uuid,p_workspace uuid,p_bill uuid,p_due date,p_revision bigint,p_payment uuid,
  p_amount numeric,p_date date,p_method text,p_reference text,p_notes text,p_cash_notes text,p_convert uuid,p_remaining numeric
) returns uuid language plpgsql security definer set search_path='' as $$
declare
  a public.accounts:=mushavo_internal.cashbook_payment_source(p_account,p_workspace);
  b public.bills;
  paid public.payments;
  installment public.bill_occurrences;
  already_paid numeric;
  debit public.movements;
  payment_key uuid:=coalesce(p_payment,p_request);
begin
  -- Follow the statement import's account lock and the payment editor's bill,
  -- workspace and payment order. Recheck access after waiting for other writers.
  perform from public.accounts where id=a.id for update;
  select bill.* into b from public.bills bill where bill.id=p_bill and bill.workspace_id=p_workspace
    and bill.currency=a.currency and (p_workspace=a.workspace_id or bill.responsible=auth.uid()) for update;
  if not found then raise insufficient_privilege using message='Choose an assigned bill in the account currency.'; end if;
  perform from public.workspaces where id=p_workspace for update;
  if p_workspace<>a.workspace_id then
    perform from public.workspaces where id=a.workspace_id for share;
    perform from public.members where workspace_id=p_workspace and user_id=auth.uid() for share;
  end if;
  a:=mushavo_internal.cashbook_payment_source(p_account,p_workspace);
  if not mushavo_internal.new_command(p_request,jsonb_build_array('post Cashbook payment',p_account,p_workspace,
    p_bill,p_due,p_revision,p_payment,trim_scale(p_amount),p_date,p_method,p_reference,p_notes,p_cash_notes,
    p_convert,trim_scale(p_remaining))) then
    if not exists(select from public.movements where account_id=a.id and payment_id=payment_key and reversal is null)
      then raise exception 'This posting has since changed. Refresh Cashbook.'; end if;
    return payment_key;
  end if;

  if p_due is null or not isfinite(p_due) or p_date is null or not isfinite(p_date)
     or not public.valid_currency_amount(a.currency,p_amount) or p_amount<=0 or length(p_cash_notes)>1000
    then raise exception 'Check the payment amount, dates and Cashbook notes.'; end if;
  if p_payment is null then
    if p_method is null or p_method not in ('EFT','Cash','Card','Bank deposit','Other')
       or length(p_reference)>160 or length(p_notes)>1000 or p_date>current_date
      then raise exception 'Check the payment date, method, reference and notes.'; end if;
    if p_revision is distinct from b.plan_revision or b.paused or public.plan_paused(b)
      then raise exception 'Refresh this installment and check the current schedule.'; end if;
    if exists(select from public.payments where id=p_request)
      then raise exception 'This payment identifier is already used.'; end if;
    installment:=mushavo_internal.materialize(b.id,p_due);
    select coalesce(sum(amount),0) into already_paid from public.payments
      where bill_id=b.id and due_date=p_due and voided_at is null;
    if p_remaining is distinct from installment.amount-already_paid or p_amount>p_remaining
      then raise exception 'The outstanding amount changed. Refresh the installment.'; end if;
    -- The normal payment path enforces schedule versions, active roles,
    -- confirmed installments, effective dates and the payer/recorder snapshot.
    perform public.pay_installment(payment_key,b.id,p_due,p_date,p_amount,p_method,p_reference,auth.uid(),p_notes,p_revision);
  elsif p_method is not null or p_reference is not null or p_notes is not null or p_remaining is not null then
    raise exception 'Link the existing payment without changing its details.';
  end if;

  select p.* into paid from public.payments p where p.id=payment_key and p.bill_id=b.id
    and p.due_date=p_due and p.voided_at is null and (p_workspace=a.workspace_id or p.payer=auth.uid()) for update;
  if not found or paid.amount is distinct from p_amount or paid.paid_date is distinct from p_date
     or (p_payment is not null and paid.edit_revision is distinct from p_revision) then
    raise exception 'This payment is unavailable or has changed. Refresh before linking it.';
  end if;
  if exists(select from public.payment_cash_treatments where payment_id=paid.id)
    then raise exception 'This payment is already accounted for.'; end if;
  if exists(select from public.movements where payment_id=paid.id and reversal is null)
    then raise exception 'This payment is already linked.'; end if;

  -- A matching legacy debit requires explicit confirmation. The linked_out
  -- unique index also protects concurrent posts to different accounts.
  select m.* into debit from public.movements m where m.account_id=a.id and m.workspace_id=a.workspace_id
    and m.payment_id is null and m.source_name is null and m.transfer_id is null and m.reversal is null
    and m.currency=a.currency and m.amount=-paid.amount and m.value_date=paid.paid_date
    and (p_convert is null or m.id=p_convert) order by m.id limit 1 for update;
  if p_convert is not null then
    if debit.id is null then raise exception 'The selected manual Cash Out no longer matches.'; end if;
    if exists(select from public.statement_matches where movement_id=debit.id and corrected_at is null)
      then raise exception 'Correct the statement match before converting this Cash Out.'; end if;
    -- The cashbook_link_revision trigger invalidates open movement editors.
    update public.movements set payment_id=paid.id,notes=coalesce(p_cash_notes,notes)
      where id=debit.id;
  elsif debit.id is not null then
    raise exception 'A matching manual Cash Out exists. Confirm its conversion before saving.';
  else
    insert into public.movements(workspace_id,account_id,label,currency,value_date,amount,payment_id,category,notes)
      values(a.workspace_id,a.id,b.name,a.currency,paid.paid_date,-paid.amount,paid.id,left(b.category,80),p_cash_notes);
  end if;
  return paid.id;
end $$;

revoke all on function public.cashbook_payments(uuid,uuid,date),
  public.post_cashbook_payment(uuid,uuid,uuid,uuid,date,bigint,uuid,numeric,date,text,text,text,text,uuid,numeric)
  from public,anon,authenticated,service_role;
grant execute on function public.cashbook_payments(uuid,uuid,date),
  public.post_cashbook_payment(uuid,uuid,uuid,uuid,date,bigint,uuid,numeric,date,text,text,text,text,uuid,numeric)
  to authenticated;
notify pgrst,'reload schema';
commit;

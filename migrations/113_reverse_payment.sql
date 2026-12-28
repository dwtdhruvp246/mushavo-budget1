begin;

-- An incorrect recorded payment is a different action from ending its bill.
-- Keep the original payment, receipt, Cashbook link and all prior edits.
create function mushavo_internal.reverse_payment(p_workspace uuid,p_payment uuid,p_reason text)
returns void language plpgsql security definer set search_path='' as $$
declare
  actor uuid:=auth.uid();
  why text:=btrim(p_reason,E' \t\n\r');
  w public.workspaces;
  b public.bills;
  p public.payments;
  debit public.movements;
  wallet public.accounts;
  actor_name text;
begin
  if actor is null or not exists(
    select from public.workspaces s where s.id=p_workspace and mushavo_internal.workspace_writable(s.id)
      and ((s.kind='Personal' and s.owner_id=actor and public.member_role(s.id)='Owner')
        or (s.kind='Family' and public.member_role(s.id) in ('Owner','Reviewer')))
  ) then raise insufficient_privilege using message='Payment reversal unavailable.'; end if;
  if why is null or length(why) not between 3 and 500 then
    raise exception 'Enter a reversal reason of 3–500 characters.';
  end if;

  -- Use the same account, bill, workspace and payment order as Cashbook
  -- posting. Statement imports acquire the account lock before matching.
  select a.* into wallet from public.movements m
    join public.accounts a on a.id=m.account_id and a.workspace_id=m.workspace_id
    join public.workspaces home on home.id=a.workspace_id
    join public.payments pay on pay.id=m.payment_id
    join public.bills bill on bill.id=pay.bill_id
    where m.payment_id=p_payment and m.reversal is null and bill.workspace_id=p_workspace
      and home.kind='Personal' and home.owner_id=actor for update of a;
  select bill.* into b from public.bills bill join public.payments pay on pay.bill_id=bill.id
    where pay.id=p_payment and bill.workspace_id=p_workspace for update of bill;
  if not found then raise insufficient_privilege using message='Payment reversal unavailable.'; end if;
  select * into strict w from public.workspaces where id=p_workspace for update;
  if w.kind='Family' then
    perform from public.members where workspace_id=w.id and user_id=actor for share;
  end if;
  if not mushavo_internal.workspace_writable(w.id) or
    ((w.kind='Personal' and w.owner_id=actor and public.member_role(w.id)='Owner')
      or (w.kind='Family' and public.member_role(w.id) in ('Owner','Reviewer'))) is not true then
    raise insufficient_privilege using message='Payment reversal unavailable.';
  end if;
  select * into p from public.payments where id=p_payment and bill_id=b.id for update;
  if not found then raise insufficient_privilege using message='Payment reversal unavailable.'; end if;
  if p.voided_at is not null then
    if p.voided_by=actor and p.void_reason=why then return; end if;
    raise exception 'This payment has already been reversed. Refresh its history.';
  end if;
  if b.paused or public.plan_paused(b) then raise exception 'This payment schedule is paused.'; end if;
  if w.kind='Personal' and not b.purchase and b.archived_at is null
    and (w.plan='Free' or w.paid_through<=now()) and (
      select count(*) filter(where active)>=5 and not bool_or(id=b.id) from mushavo_internal.free_items(w.id)
    ) then
    raise exception 'The Free plan allows five active schedules. Free a slot before reopening this bill.';
  end if;
  if mushavo_internal.due_basis(b.id,p.due_date)='payment' and (
    exists(select from public.bill_occurrences o where o.bill_id=b.id and o.nominal_due>p.due_date)
    or exists(select from public.bill_schedule_versions v where v.bill_id=b.id and v.starts>p.due_date)
  ) then raise exception 'A later installment depends on this renewal. Only the latest renewal can be reversed.'; end if;
  if exists(select from public.payment_cash_treatments t where t.payment_id=p.id and t.kind='opening balance')
    then raise exception 'This payment is included in an opening balance. Review its Cashbook treatment first.'; end if;

  -- A Family role never authorizes changes to another person's ledger.
  -- Do not expose their account, notes, reconciliation status or balance.
  if w.kind='Family' and p.payer is distinct from actor and exists(
    select from public.movements m where m.payment_id=p.id
      and (m.reversal is null or exists(select from public.statement_matches s
        where s.movement_id=m.id and s.corrected_at is null))) then
    raise exception 'Ask the payer to review this payment before reversing it.';
  end if;
  select * into debit from public.movements where payment_id=p.id and reversal is null for update nowait;
  if exists(select from public.statement_matches s where s.corrected_at is null and
      (s.created_payment=p.id or exists(select from public.movements m where m.id=s.movement_id and m.payment_id=p.id)))
    then raise exception 'Correct the statement match before reversing this payment.'; end if;
  if debit.id is not null then
    if wallet.id is null or debit.account_id is distinct from wallet.id or wallet.archived
      or debit.workspace_id is distinct from wallet.workspace_id
      or debit.transfer_id is not null or debit.currency<>b.currency or debit.amount<>-p.amount
      or (w.kind='Family' and p.payer is distinct from actor) then
      raise exception 'Review the linked Cashbook entry before reversing this payment.';
    end if;
    -- Reuse the original debit. The Cashbook access and earmark triggers
    -- check writability, restore open Personal reserves and refresh reviews.
    perform public.reverse_cash(debit.id,why);
  end if;
  if w.kind='Family' then
    -- Family contributions are reported directly, separate from any
    -- private Cashbook debit. Return used money to its original contributor.
    insert into public.set_aside_entries(target_id,contributor,amount,kind,payment_id)
      select t.id,e.contributor,-e.amount,'restore',p.id
      from public.set_aside_entries e join public.set_aside_targets t on t.id=e.target_id
      where t.workspace_id=w.id and not t.closed and e.payment_id=p.id
        and e.kind='use' and e.movement_id is null;
  end if;

  select r.name into actor_name from public.command_roster(w.id) r where r.id=actor;
  if w.kind='Family' then
    actor_name:=coalesce(nullif(mushavo_internal.former_family_name(actor_name),'Former member'),'Family member');
  end if;
  -- The renewal trigger rolls back the expiry for a corrected payment.
  -- Archived cutoff and cancellation rules remain on the original bill.
  update public.payments set voided_at=now(),voided_by=actor,voided_by_name=actor_name,void_reason=why where id=p.id;
  if b.purchase then
    update public.bills set paused=true where id=b.id;
  end if;
end $$;

create function public.reverse_payment(p_workspace uuid,p_payment uuid,p_reason text)
returns void language sql security invoker set search_path=''
return mushavo_internal.reverse_payment(p_workspace,p_payment,p_reason);
revoke all on function public.reverse_payment(uuid,uuid,text),mushavo_internal.reverse_payment(uuid,uuid,text)
  from public,anon,authenticated,service_role;
grant execute on function public.reverse_payment(uuid,uuid,text),mushavo_internal.reverse_payment(uuid,uuid,text)
  to authenticated;
notify pgrst,'reload schema';
commit;

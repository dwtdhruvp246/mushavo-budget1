-- Use the original employee's user ID, even if names, roles or the stated payer
-- change. The current and legacy payment forms both write to this table.
create index business_claim_bill on public.requests(bill_id,creator)
  where record_type='Employee claim' and bill_id is not null;

create function mushavo_internal.check_reimbursement_actor() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if tg_op='UPDATE' and old.voided_at is not distinct from new.voided_at then return new; end if;
  if exists (
    select from public.requests r
    join public.bills b on b.id=r.bill_id and b.workspace_id=r.workspace_id
    join public.workspaces w on w.id=r.workspace_id and w.kind='Business'
    where r.bill_id=new.bill_id and r.record_type='Employee claim' and r.creator=auth.uid()
  ) then
    raise exception 'Another Owner or Reviewer must record or reverse your reimbursement.';
  end if;
  return new;
end$$;
revoke all on function mushavo_internal.check_reimbursement_actor() from public,anon,authenticated,service_role;
create trigger business_reimbursement_actor before insert or update of voided_at on public.payments
  for each row execute function mushavo_internal.check_reimbursement_actor();

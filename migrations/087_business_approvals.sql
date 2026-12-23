begin;

-- The creator is the only person who can withdraw. Preserve the underlying
-- request, its original initiator and any linked receipt as company history.
alter table public.requests
  add column withdrawn_at timestamptz,
  add column withdrawal_reason text,
  add constraint business_withdrawal_details check (
    (status='Withdrawn' and withdrawn_at is not null and withdrawal_reason is not null
      and length(btrim(withdrawal_reason)) between 2 and 500 and bill_id is null
      and reviewed_by is null and reviewed_at is null)
    or (status<>'Withdrawn' and withdrawn_at is null and withdrawal_reason is null)
  );

-- A pending invitation alone is not membership. A customer must have an
-- enabled account, and a reviewer must belong to the same company. Never
-- depend on a colleague being online when someone submits a request.
create function mushavo_internal.has_company_reviewer(p_workspace uuid,p_creator uuid,p_exclude uuid)
returns boolean language sql stable security definer set search_path='' as $$
  select exists(
    select from (
      select w.owner_id as person from public.workspaces w
        where w.id=p_workspace and w.kind='Business'
      union all
      select m.user_id from public.members m
        join public.workspaces w on w.id=m.workspace_id and w.kind='Business'
        where m.workspace_id=p_workspace and m.role='Reviewer'
          and (not m.invitation_membership or exists(
            select from public.invites i where i.workspace_id=m.workspace_id
              and i.recipient_id=m.user_id and i.status='Accepted'))
    ) candidates
    join public.users c on c.user_id=candidates.person
    join auth.users u on u.id=c.user_id
    where candidates.person<>p_creator and candidates.person is distinct from p_exclude
      and u.deleted_at is null and (u.banned_until is null or u.banned_until<=now())
      and not coalesce(u.is_anonymous,false)
  )
$$;
revoke all on function mushavo_internal.has_company_reviewer(uuid,uuid,uuid)
  from public,anon,authenticated,service_role;

-- Return only a capability for this signed-in member, never the other
-- reviewers' identities or availability in other companies.
create function mushavo_internal.business_can_submit_for_review(p_workspace uuid)
returns boolean language sql stable security definer set search_path='' as $$
  select auth.uid() is not null and public.workspace_writable(p_workspace)
    and coalesce(public.member_role(p_workspace),'') in ('Owner','Reviewer','Member')
    and mushavo_internal.has_company_reviewer(p_workspace,auth.uid(),null)
$$;
create function public.business_can_submit_for_review(p_workspace uuid)
returns boolean language sql stable security invoker set search_path=''
return mushavo_internal.business_can_submit_for_review(p_workspace);
revoke all on function public.business_can_submit_for_review(uuid),
  mushavo_internal.business_can_submit_for_review(uuid) from public,anon,authenticated,service_role;
grant execute on function public.business_can_submit_for_review(uuid),
  mushavo_internal.business_can_submit_for_review(uuid) to authenticated;

-- Serialize new and legacy submissions with membership changes. The existing
-- owner expense shortcut is a direct entry, never a pending review decision.
create function mushavo_internal.guard_company_review() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if auth.uid() is null then return new; end if;
  if tg_op='UPDATE' then
    if old.status='Pending' and new.status in ('Approved','Declined') and old.creator=auth.uid() then
      raise exception 'Another Owner or Reviewer must decide your submission.';
    end if;
    return new;
  end if;
  if new.status<>'Pending' then return new; end if;
  perform from public.workspaces w where w.id=new.workspace_id and w.kind='Business'
    and public.member_role(w.id) in ('Owner','Reviewer','Member') for update;
  if not found or new.creator is distinct from auth.uid()
    or coalesce(public.member_role(new.workspace_id),'') not in ('Owner','Reviewer','Member')
    or not coalesce(public.workspace_writable(new.workspace_id),false) then
    raise insufficient_privilege using message='Company submission unavailable.';
  end if;
  if not public.business_can_submit_for_review(new.workspace_id) then
    raise exception 'An independent reviewer is needed. Ask the owner to assign an active Reviewer in Team.';
  end if;
  return new;
end$$;
revoke all on function mushavo_internal.guard_company_review() from public,anon,authenticated,service_role;
create trigger business_independent_review before insert or update of status on public.requests
  for each row execute function mushavo_internal.guard_company_review();

-- Older clients used to lock the request first. Acquire the company lock
-- first like business_record and withdrawal, then re-read permission and
-- pending state after any concurrent role change or withdrawal commits.
create or replace function public.review_request(p_id uuid,p_approve boolean)
returns void language plpgsql security definer set search_path='' as $$
declare company uuid; r public.requests; b uuid;
begin
  select w.id into strict company from public.workspaces w join public.requests q on q.workspace_id=w.id
    where q.id=p_id and q.status='Pending' and q.creator<>auth.uid() and w.kind='Business'
      and public.member_role(w.id) in ('Owner','Reviewer') for update of w;
  select * into strict r from public.requests where workspace_id=company and id=p_id
    and status='Pending' and creator<>auth.uid() and public.workspace_writable(company)
    and public.member_role(company) in ('Owner','Reviewer') for update;
  if p_approve then
    insert into public.bills(workspace_id,name,amount,currency,category,due_date,recurrence)
      values(r.workspace_id,r.title,r.amount,r.currency,'Business request',current_date,'Once-off') returning id into b;
  end if;
  update public.requests set status=case when p_approve then 'Approved' else 'Declined' end,bill_id=b where id=p_id;
end$$;

-- Role changes and removal already take the same company lock as posting.
-- Check the team remaining after the change, disregarding the departing
-- reviewer's own submissions. This does not alter Family member management.
create function mushavo_internal.guard_company_reviewer_departure() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if tg_op='UPDATE' and new.role='Reviewer' then return new; end if;
  perform from public.workspaces w where w.id=old.workspace_id and w.kind='Business'
    and w.owner_id=auth.uid() for update;
  if found then
    if exists(
      select from public.requests r where r.workspace_id=old.workspace_id and r.status='Pending'
        and r.creator<>old.user_id
        and not mushavo_internal.has_company_reviewer(r.workspace_id,r.creator,old.user_id)
    ) then
      raise exception 'This change would leave pending submissions without an independent reviewer. Assign another Reviewer or withdraw your pending submissions first.';
    end if;
    -- Under 045 the claimant cannot settle their own claim. An approved
    -- claim stays Approved after payment, so use the actual unreversed sum.
    if not mushavo_internal.has_company_reviewer(old.workspace_id,auth.uid(),old.user_id)
      and exists(
        select from public.requests r join public.bills b on b.id=r.bill_id and b.workspace_id=r.workspace_id
        where r.workspace_id=old.workspace_id and r.creator=auth.uid()
          and r.record_type='Employee claim' and r.status='Approved'
          and b.amount>coalesce((select sum(p.amount) from public.payments p
            where p.bill_id=b.id and p.due_date=b.due_date and p.voided_at is null),0)
      ) then
      raise exception 'Your approved claim still has a balance. Assign another Reviewer or have the current Reviewer record the reimbursement before changing the team.';
    end if;
  end if;
  if tg_op='DELETE' then return old; end if;
  return new;
end$$;
revoke all on function mushavo_internal.guard_company_reviewer_departure() from public,anon,authenticated,service_role;
create trigger business_reviewer_departure before update of role or delete on public.members
  for each row when (old.role='Reviewer') execute function mushavo_internal.guard_company_reviewer_departure();

-- The workspace and submission lock order matches business_record. A repeated
-- confirmation with the same reason succeeds without changing its audit time.
create function mushavo_internal.withdraw_business_request(p_workspace uuid,p_request uuid,p_reason text)
returns void language plpgsql security definer set search_path='' as $$
declare
  actor uuid:=auth.uid(); submission public.requests; reason text:=btrim(p_reason);
begin
  if actor is null or p_request is null or p_workspace is null then raise insufficient_privilege; end if;
  if coalesce(length(reason),0) not between 2 and 500 or reason !~ '[^[:space:]].*[^[:space:]]' then
    raise exception 'Enter a reason between 2 and 500 characters.';
  end if;
  perform from public.workspaces w where w.id=p_workspace and w.kind='Business'
    and w.business_setup_complete and public.workspace_writable(w.id)
    and public.member_role(w.id) in ('Owner','Reviewer','Member') for update;
  -- The role or access may have changed while the workspace lock was held
  -- by a team update. Recheck with the next statement's snapshot.
  if not found or coalesce(public.member_role(p_workspace),'') not in ('Owner','Reviewer','Member')
    or not coalesce(public.workspace_writable(p_workspace),false) then
    raise insufficient_privilege using message='Company submission unavailable.';
  end if;
  select * into submission from public.requests r where r.workspace_id=p_workspace
    and r.id=p_request and r.creator=actor for update;
  if not found then raise insufficient_privilege using message='Company submission unavailable.'; end if;
  if submission.status='Withdrawn' and submission.withdrawal_reason=reason then return; end if;
  if submission.status<>'Pending' or submission.bill_id is not null then
    raise exception 'This submission is no longer pending. Refresh to check its status.';
  end if;
  update public.requests set status='Withdrawn',withdrawn_at=now(),withdrawal_reason=reason
    where id=submission.id;
end$$;
create function public.withdraw_business_request(p_workspace uuid,p_request uuid,p_reason text)
returns void language sql security invoker set search_path=''
return mushavo_internal.withdraw_business_request(p_workspace,p_request,p_reason);
revoke all on function public.withdraw_business_request(uuid,uuid,text),
  mushavo_internal.withdraw_business_request(uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.withdraw_business_request(uuid,uuid,text),
  mushavo_internal.withdraw_business_request(uuid,uuid,text) to authenticated;

-- Keep the caller-scoped ledger from 044. Include the review check in the
-- same snapshot so opening the new-record dialog needs no extra round trip.
create or replace function public.business_book(p_workspace uuid) returns jsonb language sql stable security invoker set search_path='' as $$
select jsonb_build_object(
 'cashbook',public.business_account_book(w.id),
 'can_submit_for_review',public.business_can_submit_for_review(w.id),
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

-- Retain the exact receipt checks from 051, closing new uploads on a withdrawn
-- request while preserving reads of existing proof and cleanup of staged files.
create or replace function mushavo_internal.business_receipt_access(
  p_path text,p_owner text,p_action text,p_workspace uuid default null
) returns boolean language plpgsql volatile security invoker set search_path='' as $$
declare
  actor uuid:=auth.uid(); kind text; target uuid; company uuid;
  linked text; creator_id uuid; editable boolean; access_role text;
begin
  if actor is null or p_path is null or p_path !~
    '^business/(request|bill|income|payment)/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}[.](jpe?g|png|webp|pdf)$'
    then return false; end if;
  kind:=split_part(p_path,'/',2);
  target:=split_part(p_path,'/',3)::uuid;
  if p_action='discard' then
    if p_owner is distinct from actor::text then return false; end if;
    -- Serialize a Storage API cleanup with a late attach of the same object.
    -- This volatile function reads the linked path again after a waiting lock.
    perform pg_advisory_xact_lock(hashtextextended('payment-proofs/'||p_path,0));
  end if;
  if kind='request' then
    select workspace_id,proof_path,creator,status not in ('Declined','Withdrawn')
      into company,linked,creator_id,editable from public.requests where id=target;
  elsif kind='bill' then
    select workspace_id,proof_path,true into company,linked,editable from public.bills where id=target;
  elsif kind='income' then
    select workspace_id,proof_path,voided_at is null
      into company,linked,editable from public.business_income where id=target;
  else
    select b.workspace_id,p.proof_path,p.voided_at is null
      into company,linked,editable from public.payments p join public.bills b on b.id=p.bill_id where p.id=target;
  end if;
  if not found or public.business_read_role(company) is null then return false; end if;
  if p_action='read' then
    -- Only the uploader may inspect a staged file or a losing upload.
    return linked=p_path or p_owner=actor::text;
  elsif p_action='discard' then
    return linked is distinct from p_path;
  end if;
  access_role:=public.member_role(company);
  if p_owner is distinct from actor::text or not public.workspace_writable(company)
    or (access_role in ('Owner','Reviewer') or
        (access_role='Member' and kind='request' and creator_id=actor)) is not true
    then return false; end if;
  if p_action='stage' then return editable and linked is null; end if;
  if p_action='link' and company=p_workspace then
    if linked=p_path then return true; end if;
    if linked is not null then
      raise exception using errcode='MB409',message='Another receipt is already attached to this record.';
    end if;
    return editable;
  end if;
  return false;
end $$;

notify pgrst,'reload schema';
commit;

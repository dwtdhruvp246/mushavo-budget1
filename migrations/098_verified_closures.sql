begin;

-- Existing support reviews remain separate. A review or an old app cannot
-- authorise a deletion. Only a fresh two-step confirmation starts the clock.
-- One elapsed-time rule for confirmation, background scheduling and execution.
create function mushavo_internal.closure_delay() returns interval
language sql immutable security invoker set search_path='' as $$select interval '360 hours'$$;

create table mushavo_internal.closures(
  id uuid primary key default gen_random_uuid(),user_id uuid not null,kind text not null
    check(kind in ('account','workspace','transfer','accept','leave')),
  workspace_id uuid,workspace_name text not null default '',target_id uuid,parent_id uuid,
  signature text not null default '',status text not null check(status in
    ('Pending verification','Awaiting acceptance','Scheduled','Processing','Completed','Cancelled','Needs confirmation','Expired')),
  created_at timestamptz not null default now(),confirmed_at timestamptz,due_at timestamptz,
  detail text not null default '',mailbox bytea,code_hash bytea,attempts integer not null default 0,
  lease uuid,lease_until timestamptz,last_try timestamptz
);
create unique index one_closure_account on mushavo_internal.closures(user_id)
  where kind='account' and status in ('Scheduled','Processing');
create unique index one_closure_workspace on mushavo_internal.closures(workspace_id)
  where status in ('Scheduled','Processing','Awaiting acceptance') and workspace_id is not null;
create index closure_subject on mushavo_internal.closures(user_id,created_at desc);
create index closure_by_due on mushavo_internal.closures(status,due_at);
create table mushavo_internal.closure_events(
  id bigint generated always as identity primary key, request_id uuid not null references mushavo_internal.closures,
  at timestamptz not null default clock_timestamp(),action text not null,actor uuid);
create index closure_history on mushavo_internal.closure_events(request_id,id);
create table mushavo_internal.closure_notices(
  request_id uuid not null references mushavo_internal.closures,recipient uuid not null,event text not null,
  message text not null,at timestamptz not null default clock_timestamp(),primary key(request_id,recipient,event));
alter table mushavo_internal.closures enable row level security;
alter table mushavo_internal.closure_events enable row level security;
alter table mushavo_internal.closure_notices enable row level security;
revoke all on mushavo_internal.closures,mushavo_internal.closure_events,mushavo_internal.closure_notices
  from public,anon,authenticated,service_role;
create function mushavo_internal.closure_history_guard() returns trigger language plpgsql set search_path='' as $$
begin raise insufficient_privilege using message='Deletion history is read-only.'; end$$;
create trigger immutable_closure_history before update or delete or truncate on mushavo_internal.closure_events
  for each statement execute function mushavo_internal.closure_history_guard();
create function mushavo_internal.closure_history_write() returns trigger language plpgsql set search_path='' as $$
begin
  if tg_op='INSERT' or new.status is distinct from old.status then
    insert into mushavo_internal.closure_events(request_id,action,actor) values(new.id,new.status,auth.uid());
  end if;
  return null;
end$$;
create trigger record_closure_history after insert or update of status on mushavo_internal.closures
  for each row execute function mushavo_internal.closure_history_write();

-- Preserve immutable financial references in place. Closed rows cannot be
-- reclaimed, granted to another login or reopened by toggling suspension.
alter table public.workspaces alter column owner_id drop not null;
alter table public.workspaces add constraint closure_no_owner check(owner_id is not null or
  (suspended and paid_through is null and name='Closed workspace'));
create function mushavo_internal.closure_guard() returns trigger language plpgsql security definer set search_path='' as $$
declare person uuid;
begin
  if tg_table_name='workspaces' then
    if tg_op='UPDATE' and old.owner_id is null then raise exception 'This workspace is closed.'; end if;
    if tg_op='INSERT' or old.owner_id is distinct from new.owner_id then person:=new.owner_id; end if;
    if new.owner_id is null and (tg_op='INSERT' or not exists(select from mushavo_internal.closures c
        where c.user_id=old.owner_id and c.status='Processing' and (c.kind='account' or c.workspace_id=old.id)))
      then raise exception 'Use the verified closure process.'; end if;
  elsif tg_table_name='users' then
    if exists(select from mushavo_internal.closures where user_id=new.user_id and kind='account'
              and status in ('Processing','Completed')) then raise exception 'This account is closed.'; end if;
  else
    perform from public.workspaces where id=new.workspace_id and owner_id is not null for key share;
    if not found then raise exception 'This workspace is closed.'; end if;
    if tg_table_name='members' then person:=new.user_id; end if;
  end if;
  if person is not null then
    -- Serialize invitation acceptance and owner changes with the worker's
    -- customer lock, including the gap before Auth deletion finishes.
    perform from public.users where user_id=person for key share;
    if exists(select from mushavo_internal.closures where user_id=person and kind='account'
        and status in ('Processing','Completed')) then
      raise insufficient_privilege using message='This account is closed.';
    end if;
  end if;
  return new;
end$$;
create trigger closure_lock_company before insert or update on public.workspaces
  for each row execute function mushavo_internal.closure_guard();
create trigger closure_lock_customer before insert or update on public.users
  for each row execute function mushavo_internal.closure_guard();
create trigger closure_lock_members before insert or update on public.members
  for each row execute function mushavo_internal.closure_guard();
create trigger closure_lock_invites before insert or update on public.invites
  for each row execute function mushavo_internal.closure_guard();

create or replace function public.family_delete(p_workspace uuid,p_name text) returns void
language plpgsql security definer set search_path='' as $$
begin
  if not exists(select from public.workspaces where id=p_workspace and owner_id=auth.uid() and kind='Family')
    then raise no_data_found; end if;
  raise sqlstate 'PT409' using message='Open Account settings and confirm a 15-day Family deletion request.';
end$$;


-- Phase 5. Private helpers run inside the verified request/acceptance RPC or
-- the finalisation worker. Neither preview nor completion relies on client totals.
create function mushavo_internal.closure_blockers(w uuid) returns text[]
language plpgsql stable security invoker set search_path='' as $$
declare
  space public.workspaces; issues text[]:='{}'; today_local date;
begin
  select * into space from public.workspaces x where x.id=w;
  if not found or space.owner_id is null then return array['This workspace is unavailable.']; end if;
  if space.suspended then issues:=array_append(issues,'Contact Support to resolve the workspace suspension.'); end if;
  if exists(select from public.invoices i where i.status='In review' and
      (w in (i.workspace_id,i.source_workspace_id) or (space.kind='Personal' and i.user_id=space.owner_id))) then
    issues:=array_append(issues,'Wait for the subscription payment review to finish.');
  end if;
  -- Personal spending plans are records, not money owed to Mushavo.
  if space.kind='Personal' then return issues; end if;
  if exists(select from public.requests r where r.workspace_id=w and r.status='Pending') then
    issues:=array_append(issues,'Resolve pending requests and claims.');
  end if;
  if space.kind='Family' then
    -- Use flexible instalments, including date moves, skips and amount changes.
    -- Future household plans are not arrears. Compare each nominal due date separately.
    today_local:=(now() at time zone coalesce((select rp.timezone from public.reminder_preferences rp
      where rp.workspace_id=w and rp.recipient=space.owner_id),'UTC'))::date;
    if exists(
      select from public.bills b
      cross join lateral mushavo_internal.slots(b.id,least(b.due_date,today_local,
        (select min(v.first_due) from public.bill_schedule_versions v where v.bill_id=b.id),
        (select min(o.effective_due) from public.bill_occurrences o where o.bill_id=b.id)),today_local) slot
      where b.workspace_id=w and not b.paused and not b.purchase and slot.amount>coalesce(
        (select sum(p.amount) from public.payments p where p.bill_id=b.id
          and p.due_date=slot.nominal and p.voided_at is null),0)
    ) then issues:=array_append(issues,'Resolve unpaid Family instalments due through today.'); end if;
    return issues;
  end if;
  today_local:=(now() at time zone coalesce(space.business_preferences->>'timezone','UTC'))::date;
  -- The Business calendar is independent of the household instalment engine.
  -- Include future one-off invoices and all matched or approved payables once.
  if exists(
    select from public.bills b cross join lateral mushavo_internal.business_notice_dates(
      b,b.due_date,case when b.recurrence='Once-off' then b.due_date else today_local end) due(day)
    where b.workspace_id=w and b.amount>coalesce((select sum(p.amount) from public.payments p
      where p.bill_id=b.id and p.due_date=due.day and p.voided_at is null),0)
  ) then issues:=array_append(issues,'Settle outstanding supplier bills, approved expenses and reimbursements.'); end if;
  if exists(
    select from mushavo_internal.business_accounts a left join lateral (
      select c.as_of,c.items from mushavo_internal.business_checks c
      where c.account_id=a.id and c.status='closed'
      order by c.as_of desc,c.created_at desc,c.id desc limit 1
    ) last_check on true
    where a.workspace_id=w and not a.archived and (
      (a.opening<>0 and last_check.as_of is null)
      or exists(select from jsonb_array_elements(last_check.items) item where item->'cleared'='false'::jsonb)
      or exists(select from mushavo_internal.business_checks c where c.account_id=a.id and
        c.status<>'closed' and (last_check.as_of is null or c.as_of>last_check.as_of))
      or exists(select from mushavo_internal.business_entries e where e.account_id=a.id and
        e.reversed_at is null and (last_check.as_of is null or e.value_date>last_check.as_of))
    )
  ) then issues:=array_append(issues,'Clear carried items and finish signing off Business accounts.'); end if;
  return issues;
end$$;

-- A job may run without a user JWT. Recheck the actual roster and do not
-- rely on the reviewer departure trigger, which covers owner actions only.
create function mushavo_internal.leave_blockers(w uuid,subject uuid) returns text[]
language plpgsql stable security invoker set search_path='' as $$
declare
  space public.workspaces; member_role text; issues text[]:='{}';
begin
  select * into space from public.workspaces x where x.id=w and x.kind in ('Family','Business');
  if not found or space.owner_id is null then return array['This shared workspace is unavailable.']; end if;
  if space.owner_id=subject then return array['Transfer ownership or close the workspace first.']; end if;
  select m.role into member_role from public.members m where m.workspace_id=w and m.user_id=subject;
  if not found then return array['Membership has changed. Refresh the workspace list.']; end if;
  if space.kind='Business' then
    if exists(select from public.requests r where r.workspace_id=w and r.creator=subject and r.status='Pending')
      then issues:=array_append(issues,'Withdraw your pending submissions or wait for a decision.'); end if;
    if exists(select from public.requests r join public.bills b on b.id=r.bill_id and b.workspace_id=w
        where r.workspace_id=w and r.creator=subject and r.status='Approved' and r.record_type='Employee claim'
        and b.amount>coalesce((select sum(p.amount) from public.payments p where p.bill_id=b.id
          and p.due_date=b.due_date and p.voided_at is null),0))
      then issues:=array_append(issues,'Resolve your outstanding reimbursement before leaving.'); end if;
    if member_role='Reviewer' and exists(
        select from public.requests r where r.workspace_id=w and r.creator<>subject and (
          r.status='Pending' or (r.status='Approved' and r.record_type='Employee claim' and exists(
            select from public.bills b where b.workspace_id=w and b.id=r.bill_id and b.amount>
              coalesce((select sum(p.amount) from public.payments p where p.bill_id=b.id
                and p.due_date=b.due_date and p.voided_at is null),0))))
          and not mushavo_internal.has_company_reviewer(w,r.creator,subject))
      then issues:=array_append(issues,'The owner must resolve open reviews or appoint another Reviewer.'); end if;
  end if;
  return issues;
end$$;

-- Return names and member IDs only. Pending invitations, inactive identities
-- and minor Family roles are never ownership options.
create function mushavo_internal.transfer_candidates(w uuid) returns jsonb
language sql stable security invoker set search_path='' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id',u.id,'name',mushavo_internal.audit_member_label(u.id))
    order by m.joined_at,u.id),'[]'::jsonb)
  from public.workspaces x join public.members m on m.workspace_id=x.id and m.user_id<>x.owner_id
  join public.users c on c.user_id=m.user_id join auth.users u on u.id=c.user_id
  where x.id=w and x.kind in ('Family','Business') and mushavo_internal.workspace_writable(w)
    and (x.kind<>'Family' or m.relationship_role not in ('Child','Teen'))
    and mushavo_internal.notice_customer(u.id)
    and (not m.invitation_membership or exists(select from public.invites i where i.workspace_id=w
      and i.status='Accepted' and i.recipient_id=m.user_id and lower(i.email)=lower(u.email)))
    and not exists(select from public.invoices i where i.status='In review' and w in (i.workspace_id,i.source_workspace_id))
$$;

create function mushavo_internal.perform_leave(w uuid,subject uuid) returns void
language plpgsql security invoker set search_path='' as $$
declare space public.workspaces; member_row public.members; issues text[];
begin
  select * into space from public.workspaces x where x.id=w and x.kind in ('Family','Business') for update;
  if not found or subject is null or space.owner_id is null or space.owner_id=subject
      or (auth.uid() is not null and auth.uid()<>subject) then
    raise insufficient_privilege using message='Current shared workspace membership required.'; end if;
  select * into member_row from public.members m where m.workspace_id=w and m.user_id=subject for update;
  if not found then raise insufficient_privilege using message='Membership has changed. Refresh the workspace list.'; end if;
  issues:=mushavo_internal.leave_blockers(w,subject);
  if cardinality(issues)>0 then raise exception '%',issues[1]; end if;
  if space.kind='Family' then
    -- The historical identity is retained without a backup copy of contact details.
    insert into mushavo_internal.removed_family_members(workspace_id,user_id,relationship_role,joined_at,display_name)
    select w,subject,member_row.relationship_role,member_row.joined_at,
      coalesce(nullif(trim(u.raw_user_meta_data->>'full_name'),''),nullif(trim(u.raw_user_meta_data->>'name'),''),'Former member')
      from auth.users u where u.id=subject
    on conflict(workspace_id,user_id) do update set joined_at=excluded.joined_at,removed_at=now(),
      display_name=excluded.display_name,relationship_role=excluded.relationship_role,email=null,phone=null,colour=null;
    if mushavo_internal.workspace_writable(w) then
      update public.bills b set responsible=space.owner_id where b.workspace_id=w and b.responsible=subject
        and not b.paused and not b.purchase;
    end if;
  end if;
  delete from public.reminder_preferences rp where rp.workspace_id=w and rp.recipient=subject;
  delete from public.members m where m.workspace_id=w and m.user_id=subject;
end$$;

-- Called by the recipient only, after the outer RPC verifies the owner offer,
-- confirmation, deadline, current workspace snapshot and any competing closures.
create function mushavo_internal.perform_transfer(w uuid,subject uuid,new_owner uuid) returns void
language plpgsql security invoker set search_path='' as $$
declare space public.workspaces;
begin
  select * into space from public.workspaces x where x.id=w and x.kind in ('Family','Business') for update;
  if not found or subject is null or new_owner is null or subject=new_owner
    or auth.uid() is distinct from new_owner or space.owner_id is distinct from subject then
    raise insufficient_privilege using message='A current offer to this member is required.'; end if;
  perform from public.members m where m.workspace_id=w and m.user_id=new_owner for update;
  if not found or public.member_role(w) is null or not
     (mushavo_internal.transfer_candidates(w) @> jsonb_build_array(jsonb_build_object('id',new_owner))) then
    raise insufficient_privilege using message='The new owner is no longer eligible. Check membership, access and billing.'; end if;
  if space.kind='Business' and not mushavo_internal.has_company_reviewer(w,new_owner,subject) and exists(
    select from public.requests r where r.workspace_id=w and r.creator=new_owner and (
      r.status='Pending' or (r.status='Approved' and r.record_type='Employee claim' and exists(
        select from public.bills b where b.workspace_id=w and b.id=r.bill_id and b.amount>
          coalesce((select sum(p.amount) from public.payments p where p.bill_id=b.id
            and p.due_date=b.due_date and p.voided_at is null),0)))))
    then raise exception 'Resolve the proposed owner’s open reviews or appoint another independent Reviewer.'; end if;
  -- Swap one paid seat. Keep the workspace ID, subscription, billing payer,
  -- ledger, payment names and historical approvals intact.
  delete from public.members m where m.workspace_id=w and m.user_id=new_owner;
  update public.workspaces x set owner_id=new_owner where x.id=w and x.owner_id=subject;
  insert into public.members(workspace_id,user_id,role,invitation_membership)
    values(w,subject,'Member',false);
  delete from mushavo_internal.removed_family_members f where f.workspace_id=w and f.user_id in (new_owner,subject);
  if space.kind='Business' then
    -- The member deletion trigger retires prior routing. Neither party should
    -- receive an incorrect removal alert or read old owner-only notifications.
    delete from mushavo_internal.business_notices n where n.workspace_id=w and n.recipient in (subject,new_owner);
    delete from mushavo_internal.business_notice_preferences p where p.workspace_id=w and p.recipient=subject;
    update mushavo_internal.business_notice_routing r set primary_reviewer=nullif(r.primary_reviewer,subject),
      bill_handler=nullif(r.bill_handler,subject) where r.workspace_id=w and subject in (r.primary_reviewer,r.bill_handler);
    perform mushavo_internal.audit_business(w,'Team','Ownership transferred','member/'||new_owner,
      'Workspace owner',new_owner,p_before=>mushavo_internal.audit_member_label(subject),
      p_after=>mushavo_internal.audit_member_label(new_owner),p_links=>array['member/'||subject]);
  end if;
end$$;
revoke all on function mushavo_internal.closure_blockers(uuid),mushavo_internal.leave_blockers(uuid,uuid),
  mushavo_internal.transfer_candidates(uuid),mushavo_internal.perform_leave(uuid,uuid),
  mushavo_internal.perform_transfer(uuid,uuid,uuid) from public,anon,authenticated,service_role;

-- Transactional closure messages use the existing notice leases, five-minute
-- sweep and sender. Never copy a workspace name, balance or reason to mail.
alter table mushavo_internal.notice_mail drop constraint notice_mail_kind_check;
alter table mushavo_internal.notice_mail add constraint notice_mail_kind_check check(kind in
  ('welcome','cashbook_ending','cashbook_expired','family_invite','family_accepted','family_rejected',
   'ticket_submitted','ticket_closed','support_reply','deletion_completed','business_invite','business','closure'));
alter table mushavo_internal.notice_mail
  add column closure_request uuid,
  add column closure_workspace uuid,
  add column closure_event text,
  add column closure_due timestamptz,
  add column closure_code text check(closure_code is null or
    (kind='closure' and closure_event='verification' and closure_code ~ '^[0-9]{8}$')),
  add column closure_mailbox bytea;
-- A member who shares two affected workspaces needs only one generic email.
create unique index one_closure_notice on mushavo_internal.notice_mail(closure_request,recipient,closure_event)
  where closure_request is not null;

create function mushavo_internal.clear_closure_mail() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  if new.state not in ('waiting','sending') then
    new.closure_code:=null;
    new.closure_mailbox:=null;
    new.deleted_address:=null;
  end if;
  return new;
end $$;
create trigger clear_closure_mail before update of state on mushavo_internal.notice_mail
  for each row when (new.closure_request is not null) execute function mushavo_internal.clear_closure_mail();

-- Invalidate pending messages immediately, even if an expired verification
-- or a cancelled request has no further customer notification.
create function mushavo_internal.withdraw_closure_mail() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  update mushavo_internal.notice_mail set state='cancelled'
    where closure_request=new.id and state='waiting' and kind='closure'
      and ((closure_event='verification' and new.status<>'Pending verification')
        or (closure_event='offered' and new.status<>'Awaiting acceptance')
        or (closure_event in ('scheduled','week','day') and new.status<>'Scheduled'));
  return null;
end $$;
create trigger withdraw_closure_mail after update of status on mushavo_internal.closures
  for each row when (old.status is distinct from new.status) execute function mushavo_internal.withdraw_closure_mail();

-- Keep the single-use plaintext only inside the restricted, expiring delivery
-- queue. The caller stores its independent verification digest.
create function mushavo_internal.closure_code(p_source uuid,p_recipient uuid,p_code text)
returns void language plpgsql security invoker set search_path='' as $$
begin
  if p_code is null or p_code !~ '^[0-9]{8}$' then raise exception 'Invalid verification format.'; end if;
  insert into mushavo_internal.notice_mail(kind,source,recipient,closure_request,closure_event,closure_code,closure_mailbox,deadline)
    select 'closure',gen_random_uuid(),u.id,r.id,'verification',p_code,sha256(convert_to(lower(u.email),'UTF8')),
      least(now()+interval '15 minutes',r.created_at+interval '15 minutes')
    from mushavo_internal.closures r join auth.users u on u.id=r.user_id
    where r.id=p_source and r.user_id=p_recipient and r.status='Pending verification'
      and r.created_at>now()-interval '15 minutes' and mushavo_internal.notice_customer(u.id)
      and exists(select from mushavo_internal.notice_mail_config c where c.enabled_at<=now())
    on conflict do nothing;
  if not found then raise exception 'Verification email unavailable. Check your confirmed email or try again later.'; end if;
  perform mushavo_internal.wake_notice_mail();
end $$;

-- Reserve the same unique receipt used by the Auth deletion hook. It cannot
-- be claimed until the finalizer releases it. The existing expiry sweep drops
-- the address even if finalization fails or the mail provider is unavailable.
create function mushavo_internal.closure_completion_address(p_source uuid,p_recipient uuid)
returns void language plpgsql security invoker set search_path='' as $$
begin
  insert into mushavo_internal.notice_mail(kind,source,recipient,deleted_address,closure_request,closure_event,deadline,next_attempt)
    select 'deletion_completed',u.id,u.id,lower(u.email),r.id,'held',now()+interval '24 hours',now()+interval '24 hours'
    from mushavo_internal.closures r join auth.users u on u.id=r.user_id
    where r.id=p_source and r.user_id=p_recipient and r.kind='account' and r.status='Processing'
      and u.deleted_at is null and u.email_confirmed_at is not null and u.email is not null
      and not exists(select from public.staff s where s.user_id=u.id)
      and exists(select from mushavo_internal.notice_mail_config c where c.enabled_at<=now())
    on conflict do nothing;
end $$;

create function mushavo_internal.closure_notify(p_source uuid,p_recipient uuid,p_event text,
  p_workspace uuid default null,p_due timestamptz default null)
returns void language plpgsql security invoker set search_path='' as $$
declare r mushavo_internal.closures; due_time timestamptz;
begin
  select * into strict r from mushavo_internal.closures where id=p_source;
  if p_event not in ('scheduled','cancelled','completed','blocked','offered','accepted','declined','left')
    then raise exception 'Unexpected closure event.'; end if;
  if not exists(select from mushavo_internal.notice_mail_config where enabled_at<=now()) then return; end if;
  if r.kind='account' and p_recipient=r.user_id and p_event='completed' then
    if r.status='Completed' and not exists(select from auth.users where id=p_recipient and deleted_at is null) then
      update mushavo_internal.notice_mail set closure_event='completed',next_attempt=now()
        where kind='deletion_completed' and closure_request=r.id and recipient=p_recipient
          and state='waiting' and closure_event='held' and deadline>now();
      if found then perform mushavo_internal.wake_notice_mail(); end if;
    end if;
    return;
  end if;
  if not mushavo_internal.notice_customer(p_recipient) then return; end if;
  -- Voluntary departure and company closure have their own email. The
  -- separate in-app access record and its opted-in device alert can stay.
  if (p_event='left' and p_recipient=r.user_id) or (p_event='completed' and p_recipient<>r.user_id) then
    update mushavo_internal.business_notices set mail=false
      where workspace_id=coalesce(p_workspace,r.workspace_id) and recipient=p_recipient
        and event_key='private:access' and kind='removed' and mail;
  end if;
  due_time:=coalesce(p_due,r.due_at);
  insert into mushavo_internal.notice_mail(kind,source,recipient,closure_request,closure_workspace,closure_event,
    closure_due,closure_mailbox,next_attempt,deadline)
    select 'closure',gen_random_uuid(),u.id,r.id,coalesce(p_workspace,r.workspace_id),n.event,
      due_time,sha256(convert_to(lower(u.email),'UTF8')),greatest(n.start_at,now()),n.end_at
    from auth.users u cross join lateral (
      select p_event as event,now() as start_at,
        case when p_event in ('scheduled','offered') then least(due_time,now()+interval '24 hours')
          else now()+interval '24 hours' end as end_at
      union all select 'week',due_time-interval '168 hours',due_time-interval '144 hours' where p_event='scheduled'
      union all select 'day',due_time-interval '24 hours',due_time where p_event='scheduled'
    ) n where u.id=p_recipient and n.end_at>now()
    on conflict do nothing;
  if found then perform mushavo_internal.wake_notice_mail(); end if;
end $$;

-- Always recheck the request state, deadline, verified mailbox and membership
-- at lease time. Stale, expired and redirected events fail closed.
create function mushavo_internal.closure_mail_payload(d mushavo_internal.notice_mail,dest text)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare r mushavo_internal.closures; audience text; event_name text:=d.closure_event;
begin
  select * into r from mushavo_internal.closures where id=d.closure_request;
  if not found or d.closure_mailbox is distinct from sha256(convert_to(dest,'UTF8')) then return null; end if;
  if event_name='verification' then
    if r.status<>'Pending verification' or d.recipient<>r.user_id or d.closure_code is null
      or r.created_at<=now()-interval '15 minutes' then return null; end if;
    return jsonb_build_object('kind','closure','event',event_name,'to',dest,'action',r.kind,'code',d.closure_code);
  end if;
  audience:=case when d.recipient<>r.user_id then 'member' when r.kind='account' then 'account' else 'owner' end;
  if event_name in ('scheduled','week','day') then
    if r.status<>'Scheduled' or r.due_at is null or r.due_at is distinct from d.closure_due or r.due_at<=now()
      or (event_name='week' and now() not between r.due_at-interval '168 hours' and r.due_at-interval '144 hours')
      or (event_name='day' and now()<r.due_at-interval '24 hours') then return null; end if;
  elsif event_name='offered' then
    if r.status<>'Awaiting acceptance' or r.due_at is null or r.due_at<=now() or r.target_id is null
      or d.recipient not in (r.user_id,r.target_id)
      or not exists(select from public.members where workspace_id=r.workspace_id and user_id=r.target_id)
      then return null; end if;
  elsif event_name='cancelled' and r.status<>'Cancelled' then return null;
  elsif event_name='blocked' and r.status<>'Needs confirmation' then return null;
  elsif event_name='declined' and r.status not in ('Cancelled','Expired') then return null;
  elsif event_name in ('accepted','left','completed') and r.status<>'Completed' then return null;
  end if;
  if r.kind='transfer' and event_name='cancelled' then event_name:='declined'; end if;
  if audience='member' and event_name in ('scheduled','day','week','cancelled','blocked')
     and not exists(select from public.members m join public.workspaces w on w.id=m.workspace_id
       where m.user_id=d.recipient and w.id=d.closure_workspace and w.owner_id=r.user_id) then return null; end if;
  return jsonb_strip_nulls(jsonb_build_object('kind','closure','event',event_name,'to',dest,
    'audience',audience,'expires_at',case when event_name in ('scheduled','day','week','offered') then d.closure_due end));
end $$;

revoke all on function mushavo_internal.clear_closure_mail(),mushavo_internal.withdraw_closure_mail(),mushavo_internal.closure_code(uuid,uuid,text),
  mushavo_internal.closure_completion_address(uuid,uuid),mushavo_internal.closure_notify(uuid,uuid,text,uuid,timestamptz),
  mushavo_internal.closure_mail_payload(mushavo_internal.notice_mail,text)
  from public,anon,authenticated,service_role;

do $closure_payload$
declare definition text; replacement text;
begin
  definition:=pg_get_functiondef('mushavo_internal.notice_payload(mushavo_internal.notice_mail)'::regprocedure);
  replacement:=replace(definition,$old$      when d.kind='welcome' then$old$,
    $new$      when d.kind='closure' then
        return mushavo_internal.closure_mail_payload(d,dest);
      when d.kind='welcome' then$new$);
  if replacement=definition then raise exception 'Unexpected customer mail payload definition.'; end if;
  definition:=replacement;
  replacement:=replace(definition,$old$    if d.deleted_address is null or exists(select from auth.users u where u.deleted_at is null$old$,
    $new$    if d.closure_request is not null and (d.closure_event is distinct from 'completed' or not exists(
      select from mushavo_internal.closures r where r.id=d.closure_request and r.kind='account'
        and r.status='Completed' and r.user_id=d.recipient)) then return null; end if;
    if d.deleted_address is null or exists(select from auth.users u where u.deleted_at is null$new$);
  if replacement=definition then raise exception 'Unexpected receipt payload definition.'; end if;
  execute replacement;
end $closure_payload$;


-- Only the server computes the scope. Recheck it before sending the code,
-- on confirmation and again under the final workspace locks.
create function mushavo_internal.closure_signature(subject uuid,w uuid) returns text
language sql stable security invoker set search_path='' as $$
  select encode(sha256(convert_to(jsonb_build_array(subject,
    (select lower(u.email) from auth.users u where u.id=subject),
    (select jsonb_agg(jsonb_build_array(x.id,x.name,x.owner_id,x.kind,x.paid_through,x.suspended,
      (select jsonb_agg(jsonb_build_array(m.user_id,m.role,m.relationship_role,m.joined_at) order by m.user_id)
        from public.members m where m.workspace_id=x.id),
      (select jsonb_agg(i.id order by i.id) from public.invites i where i.workspace_id=x.id and i.status='Pending')
      ) order by x.id) from public.workspaces x where (w is null or x.id=w)
       and (x.owner_id=subject or exists(select from public.members m where m.workspace_id=x.id and m.user_id=subject)))
    )::text,'UTF8')),'hex')
$$;

create function mushavo_internal.closure_issues(subject uuid,w uuid,k text,temporary_proof boolean default false) returns text[]
language plpgsql stable security invoker set search_path='' as $$
declare problems text[]:='{}'; x record; reasons text[];
begin
  if not mushavo_internal.notice_customer(subject) then
    return array['A confirmed customer email and a non-staff account are required.'];
  end if;
  if k='account' and exists(select from public.invoices where user_id=subject and status='In review') then
    problems:=array_append(problems,'Resolve your pending subscription payment first.');
  end if;
  if k='account' and exists(select from mushavo_internal.account_deletion_requests where user_id=subject and status='Pending review') then
    problems:=array_append(problems,'Cancel the earlier Support review on the privacy page first.');
  end if;
  if exists(select from mushavo_internal.closures c where c.status in ('Scheduled','Processing','Awaiting acceptance')
      and (c.user_id=subject or c.target_id=subject) and (w is null or c.kind='account' or c.workspace_id=w)
      and not(c.kind=k and c.user_id=subject and c.workspace_id is not distinct from w)
      and not(k='accept' and c.kind='transfer' and c.target_id=subject and c.workspace_id=w)) then
    problems:=array_append(problems,'Resolve the other deletion or ownership request first.');
  end if;
  if k='workspace' and not exists(select from public.workspaces where id=w and kind<>'Personal' and owner_id=subject)
    then return array['Only the owner may close a shared workspace.']; end if;
  if k='leave' then return problems||mushavo_internal.leave_blockers(w,subject); end if;
  if k in ('accept','transfer') then return problems; end if;
  for x in select z.* from public.workspaces z where (w is null or z.id=w) and
    (z.owner_id=subject or exists(select from public.members m where m.workspace_id=z.id and m.user_id=subject)) loop
    if x.owner_id=subject then reasons:=mushavo_internal.closure_blockers(x.id);
    else
      if not temporary_proof and auth.uid()=subject and public.member_role(x.id) is null then
        problems:=array_append(problems,'Verify access to all shared workspaces on the privacy page first.');
        continue;
      end if;
      reasons:=mushavo_internal.leave_blockers(x.id,subject);
    end if;
    if cardinality(reasons)>0 then
      problems:=array_append(problems,case when temporary_proof and x.owner_id<>subject then
        'Review outstanding shared workspace responsibilities in your signed-in session.'
        else x.name||' · '||array_to_string(reasons,' ') end);
    end if;
  end loop;
  return problems;
end$$;

create function mushavo_internal.closure_feed(subject uuid,admin_view boolean) returns jsonb
language sql stable security invoker set search_path='' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id',r.id,'kind',r.kind,'workspace_id',r.workspace_id,
    'workspace_name',case when not admin_view then r.workspace_name end,
    'status',case when r.status in ('Pending verification','Awaiting acceptance') and r.due_at<=now() then 'Expired' else r.status end,
    'user_code',case when admin_view then right(r.user_id::text,12) end,'created_at',r.created_at,'due_at',r.due_at,
    'detail',r.detail,'incoming',r.target_id=subject and r.kind='transfer',
    'can_cancel',r.user_id=subject and r.status in ('Pending verification','Awaiting acceptance','Scheduled') and r.due_at>now(),
    'can_confirm',r.user_id=subject and r.status='Pending verification' and r.due_at>now(),
    'events',(select jsonb_agg(jsonb_build_object('at',h.at,'action',h.action) order by h.id)
      from mushavo_internal.closure_events h where h.request_id=r.id)) order by r.created_at desc),'[]'::jsonb)
    from mushavo_internal.closures r where admin_view or r.user_id=subject or
      (r.target_id=subject and r.kind='transfer' and r.status<>'Pending verification' and r.confirmed_at is not null
        and public.member_role(r.workspace_id) is not null)
$$;
create function mushavo_internal.closure_session() returns void language plpgsql stable security invoker set search_path='' as $$
begin
  if not exists(select from auth.sessions s where s.user_id=auth.uid() and s.id::text=auth.jwt()->>'session_id'
      and (s.not_after is null or s.not_after>now())) then
    raise insufficient_privilege using message='Sign in again to manage your data.';
  end if;
end$$;
create function public.closure_centre() returns jsonb language plpgsql stable security definer set search_path='' as $$
declare me uuid:=auth.uid(); spaces jsonb;
begin
  perform mushavo_internal.closure_session();
  if not exists(select from public.users where user_id=me) then raise insufficient_privilege; end if;
  select coalesce(jsonb_agg(jsonb_build_object('id',w.id,'kind',w.kind,'name',w.name,'owned',w.owner_id=me,
    'signature',mushavo_internal.closure_signature(me,w.id),
    'blockers',case when w.owner_id=me and w.kind<>'Personal' then mushavo_internal.closure_issues(me,w.id,'workspace') else '{}'::text[] end,
    'leave_blockers',case when w.owner_id<>me then mushavo_internal.closure_issues(me,w.id,'leave') else '{}'::text[] end,
    'members',case when w.owner_id=me then mushavo_internal.transfer_candidates(w.id) else '[]'::jsonb end,
    'member_count',(select count(*) from public.members m where m.workspace_id=w.id and m.user_id<>w.owner_id),
    'invitations',(select count(*) from public.invites i where i.workspace_id=w.id and i.status='Pending'))
    order by w.kind,w.id),'[]'::jsonb) into spaces from public.workspaces w where public.member_role(w.id) is not null;
  return jsonb_build_object('account',jsonb_build_object('signature',case when not exists(
      select from public.members where user_id=me and public.member_role(workspace_id) is null)
      then mushavo_internal.closure_signature(me,null) end,
    'blockers',mushavo_internal.closure_issues(me,null,'account')),'workspaces',spaces,
    'requests',mushavo_internal.closure_feed(me,false),'notices',
    (select coalesce(jsonb_agg(jsonb_build_object('at',n.at,'message',n.message) order by n.at desc),'[]'::jsonb)
       from (select * from mushavo_internal.closure_notices where recipient=me order by at desc limit 30) n));
end$$;
create function public.closure_admin() returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  perform mushavo_internal.closure_session();
  if coalesce(public.app_access()->>'staff_role','') not in ('Super Admin','Support') then raise insufficient_privilege; end if;
  return mushavo_internal.closure_feed(null,true);
end$$;

create function mushavo_internal.closure_alert(r mushavo_internal.closures,ev text) returns void
language plpgsql security invoker set search_path='' as $$
declare dest record; label text;
begin
  label:=case ev when 'scheduled' then 'Deletion scheduled for '||to_char(r.due_at at time zone 'UTC','DD Mon YYYY HH24:MI')||' UTC.'
    when 'blocked' then 'Deletion stopped. A new request is required.'
    when 'completed' then 'Deletion completed. Access has ended.' when 'cancelled' then 'Request cancelled.'
    when 'offered' then 'An ownership transfer is awaiting acceptance.' when 'accepted' then 'Ownership transfer completed.'
    when 'declined' then 'Ownership transfer ended without changing ownership.' when 'left' then 'Workspace membership ended.' end;
  for dest in select distinct on (person) person,wid from (
    select r.user_id person,r.workspace_id wid
    union all select r.target_id,r.workspace_id where r.kind='transfer'
    union all select w.owner_id,w.id from public.workspaces w where r.kind='leave' and w.id=r.workspace_id
    union all select m.user_id,w.id from public.workspaces w join public.members m on m.workspace_id=w.id
      where r.kind in ('account','workspace') and w.owner_id=r.user_id and (r.workspace_id is null or r.workspace_id=w.id)
    union all select n.recipient,r.workspace_id from mushavo_internal.closure_notices n
      where n.request_id=r.id and n.event='scheduled' and ev='completed'
  ) a where person is not null order by person,wid nulls first loop
    insert into mushavo_internal.closure_notices(request_id,recipient,event,message)
      values(r.id,dest.person,ev,case when r.kind in ('workspace','account') and dest.person<>r.user_id
        then 'Shared workspace · ' else '' end||label) on conflict do nothing;
    perform mushavo_internal.closure_notify(r.id,dest.person,ev,dest.wid,r.due_at);
  end loop;
end$$;

create function mushavo_internal.closure_expire() returns void language plpgsql security invoker set search_path='' as $$
declare r mushavo_internal.closures;
begin
  for r in update mushavo_internal.closures set status='Expired',code_hash=null where status in ('Pending verification','Awaiting acceptance')
      and due_at<=clock_timestamp() returning * loop
    if r.kind='transfer' and r.confirmed_at is not null then perform mushavo_internal.closure_alert(r,'declined'); end if;
  end loop;
end$$;

-- Password proof comes from a separate, fresh Auth session. The emailed
-- challenge is single-use, rate-limited, bound to the subject, scope and action.
create function public.closure_command(p_action text,p_workspace uuid default null,p_target uuid default null,
  p_id uuid default null,p_signature text default null,p_code text default null) returns jsonb
language plpgsql security definer set search_path='' as $$
declare me uuid:=auth.uid(); r mushavo_internal.closures; offer mushavo_internal.closures; mail bytea;
  claims jsonb:=auth.jwt(); pin text; sig text; problems text[]; title text:=''; ws public.workspaces; ev text;
begin
  perform pg_advisory_xact_lock(721304,98);
  perform mushavo_internal.closure_session();
  perform from public.users where user_id=me for update;
  if not found then raise insufficient_privilege; end if;
  perform mushavo_internal.closure_expire();
  select sha256(convert_to(lower(email),'UTF8')) into mail from auth.users where id=me and deleted_at is null;
  if p_action in ('cancel','decline','confirm') then
    select * into r from mushavo_internal.closures where id=p_id and (user_id=me or
      (p_action='decline' and target_id=me and kind='transfer' and confirmed_at is not null)) for update;
    if not found then raise insufficient_privilege; end if;
    if p_action<>'confirm' then
      if p_action='decline' and (r.target_id is distinct from me or r.status<>'Awaiting acceptance') then raise insufficient_privilege;end if;
      if r.status not in ('Pending verification','Scheduled','Awaiting acceptance') or r.due_at<=clock_timestamp() then
        raise exception 'This request can no longer be cancelled.'; end if;
      ev:=case when r.status='Pending verification' then null when p_action='decline' then 'declined' else 'cancelled' end;
      update mushavo_internal.closures set status='Cancelled',code_hash=null where id=r.id returning * into r;
      if ev is not null then perform mushavo_internal.closure_alert(r,ev); end if;
      return jsonb_build_object('id',r.id,'status',r.status);
    end if;
    if r.status<>'Pending verification' then return jsonb_build_object('id',r.id,'status',r.status); end if;
    if r.mailbox is distinct from mail or mail is null or not mushavo_internal.notice_customer(me) then
      raise exception 'Reopen this request with your verified address.'; end if;
    if p_code is null or p_code !~ '^[0-9]{8}$' or
       r.code_hash is distinct from sha256(convert_to(r.id::text||p_code,'UTF8')) then
      update mushavo_internal.closures set attempts=attempts+1,status=case when attempts>=4 then 'Expired' else status end,
        code_hash=case when attempts>=4 then null else code_hash end where id=r.id returning * into r;
      return jsonb_build_object('id',r.id,'status',case when r.status='Expired' then r.status else 'Invalid code' end);
    end if;
  else
    if p_action is null or p_action not in ('account','workspace','transfer','leave','accept')
      or (p_action='account')<>(p_workspace is null) then raise exception 'Choose a valid management action.';end if;
    if not exists(select from jsonb_array_elements(claims->'amr') m where m->>'method'='password'
        and jsonb_typeof(m->'timestamp')='number' and (m->>'timestamp')::numeric between
        extract(epoch from clock_timestamp())-300 and extract(epoch from clock_timestamp())+5)
      then raise insufficient_privilege using message='Confirm your password again.'; end if;
    if not mushavo_internal.notice_customer(me) or mail is null then raise exception 'Use a verified customer email.';end if;
    if (select count(*) from mushavo_internal.closures where user_id=me and created_at>now()-interval '1 hour')>=8
      then raise sqlstate 'PT429' using message='Too many verification requests. Try again later.';end if;
    r.id:=gen_random_uuid();r.user_id:=me;r.kind:=p_action;r.workspace_id:=p_workspace;r.signature:=p_signature;
    if p_action='transfer' then r.target_id:=p_target; end if;
    if p_action='accept' then r.parent_id:=p_id; end if;
  end if;
  if r.workspace_id is not null then
    select * into ws from public.workspaces where id=r.workspace_id and kind in ('Family','Business') for update;
    if not found or (p_action='confirm' and public.member_role(ws.id) is null) or
       (ws.owner_id<>me and not exists(select from public.members where workspace_id=ws.id and user_id=me)) or (r.kind in ('workspace','transfer'))<>(ws.owner_id=me)
       then raise insufficient_privilege using message='Workspace access changed.'; end if;
    title:=ws.name;
    if r.kind='transfer' and not exists(select from jsonb_array_elements(mushavo_internal.transfer_candidates(ws.id)) v
      where v->>'id'=r.target_id::text) then raise exception 'Select an eligible current member.';end if;
    if r.kind='accept' then
      select * into offer from mushavo_internal.closures where id=r.parent_id and kind='transfer' and target_id=me
        and workspace_id=ws.id and user_id=ws.owner_id and status='Awaiting acceptance' and due_at>clock_timestamp() for update;
      if not found or offer.signature is distinct from mushavo_internal.closure_signature(ws.owner_id,ws.id)
        then raise exception 'The transfer offer expired or the workspace changed.';end if;
    end if;
  end if;
  sig:=mushavo_internal.closure_signature(me,r.workspace_id);
  if sig is distinct from r.signature then raise sqlstate 'PT409' using message='Workspace access changed. Start a new review.';end if;
  problems:=mushavo_internal.closure_issues(me,r.workspace_id,r.kind,p_action<>'confirm');
  if cardinality(problems)>0 then raise exception '%',problems[1];end if;
  if exists(select from mushavo_internal.closures c where c.user_id=me and c.kind=r.kind and
       c.workspace_id is not distinct from r.workspace_id and c.status in ('Scheduled','Processing','Awaiting acceptance'))
     then raise exception 'A request for this action is already active.';end if;
  if p_action<>'confirm' then
    update mushavo_internal.closures set status='Cancelled',code_hash=null where user_id=me
      and kind=r.kind and workspace_id is not distinct from r.workspace_id and status='Pending verification';
    pin:=lpad((('x'||left(replace(gen_random_uuid()::text,'-',''),12))::bit(48)::bigint%100000000)::text,8,'0');
    insert into mushavo_internal.closures(id,user_id,kind,workspace_id,workspace_name,signature,status,mailbox,
        due_at,code_hash,parent_id,target_id)
      values(r.id,me,r.kind,r.workspace_id,title,sig,'Pending verification',mail,now()+interval '15 minutes',
        sha256(convert_to(r.id::text||pin,'UTF8')),r.parent_id,r.target_id);
    perform mushavo_internal.closure_code(r.id,me,pin);
    return jsonb_build_object('id',r.id,'status','Pending verification');
  end if;
  if r.kind='leave' then
    perform mushavo_internal.perform_leave(ws.id,me);ev:='left';
  elsif r.kind='accept' then
    perform mushavo_internal.perform_transfer(ws.id,offer.user_id,me);
    update mushavo_internal.closures set status='Completed' where id=offer.id returning * into offer;
    perform mushavo_internal.closure_alert(offer,'accepted');
  elsif r.kind='transfer' then ev:='offered';
  else ev:='scheduled';
  end if;
  update mushavo_internal.closures set confirmed_at=now(),code_hash=null,
    status=case when ev='scheduled' then 'Scheduled' when ev='offered' then 'Awaiting acceptance' else 'Completed' end,
    due_at=case when ev='scheduled' then now()+mushavo_internal.closure_delay() when ev='offered' then now()+interval '168 hours' else null end
    where id=r.id returning * into r;
  if ev is not null then perform mushavo_internal.closure_alert(r,ev);end if;
  return jsonb_build_object('id',r.id,'status',r.status);
end$$;

-- The export accepts no user, workspace or role parameter. Whitelist the fields
-- explicitly so new internal columns, private object paths and proof tokens cannot
-- leak through future schema additions. Decimal amounts travel as exact strings.
create function mushavo_internal.closure_export() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  person uuid:=auth.uid(); profile jsonb; space public.workspaces;
  spaces jsonb:='[]'; item jsonb; owns boolean;
begin
  perform mushavo_internal.closure_session();
  select jsonb_build_object('email',u.email,
    'name',coalesce(u.raw_user_meta_data->>'full_name',u.raw_user_meta_data->>'name'),
    'created_at',u.created_at) into profile
  from auth.users u join public.users c on c.user_id=u.id
  where u.id=person and mushavo_internal.notice_customer(person)
    and not exists(select from mushavo_internal.closures d where d.user_id=person
      and d.kind='account' and d.status in ('Processing','Completed'));
  if not found then raise insufficient_privilege using message='Sign in to your active customer account.'; end if;
  for space in
    select x.* from public.workspaces x
    where x.owner_id is not null and not x.suspended
      and (x.owner_id=person or exists(select from public.members m where m.workspace_id=x.id and m.user_id=person))
      and public.member_role(x.id) is not null
      and (x.kind<>'Business' or public.business_read_role(x.id) is not null)
      and not exists(select from mushavo_internal.closures d where d.status='Processing'
        and ((d.workspace_id=x.id and d.kind='workspace') or (d.kind='account' and d.user_id=x.owner_id)))
    order by x.kind,x.name,x.id
  loop
    owns:=space.owner_id=person;
    item:=jsonb_build_object('id',space.id,'name',space.name,'kind',space.kind,
      'currency',space.currency,'other_currencies',space.additional_currencies,
      'role',case when owns then 'Owner' else public.member_role(space.id) end,
      'reminders',(select jsonb_build_object('enabled',r.enabled,'timezone',r.timezone,'time',r.local_time)
        from public.reminder_preferences r where r.workspace_id=space.id and r.recipient=person),
      'requests',coalesce((select jsonb_agg(jsonb_build_object('id',r.id,'type',r.record_type,'date',r.value_date,
        'title',r.title,'currency',r.currency,'amount',r.amount::text,'status',r.status,'bill',r.bill_id,
        'category',r.category,'tag',r.tag,'submitted_at',r.created_at,'reviewed_at',r.reviewed_at,
        'review_reason',r.review_reason,'withdrawn_at',r.withdrawn_at,'has_attachment',r.proof_path is not null)
        order by r.created_at,r.id) from public.requests r where r.workspace_id=space.id and (owns or r.creator=person)),'[]'::jsonb),
      'bills',coalesce((select jsonb_agg(jsonb_build_object('id',b.id,'name',b.name,'currency',b.currency,
        'amount',b.amount::text,'category',b.category,'tag',b.business_tag,'first_due',b.due_date,
        'recurrence',b.recurrence,'interval_count',b.interval_count,'repeat_through',b.business_repeat_through,
        'paused',b.paused,'purchase',b.purchase,'has_attachment',b.proof_path is not null,
        'reporting_currency',b.reporting_currency,'reporting_amount',b.reporting_amount::text)
        order by b.due_date,b.id) from public.bills b where b.workspace_id=space.id and
          (owns or b.responsible=person or exists(select from public.requests r where
            r.workspace_id=space.id and r.bill_id=b.id and r.creator=person))),'[]'::jsonb),
      'payments',coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'bill',p.bill_id,
        'nominal_due',p.due_date,'effective_due',p.effective_due,'paid_date',p.paid_date,
        'amount',p.amount::text,'currency',b.currency,'method',p.method,'voided_at',p.voided_at,
        'reference',case when owns or p.recorder=person then p.reference end,
        'has_attachment',p.proof_path is not null,'recorded_by_me',p.recorder=person)
        order by p.paid_date,p.id) from public.payments p join public.bills b on b.id=p.bill_id
        where b.workspace_id=space.id and (owns or ((p.recorder=person or p.payer=person) and
          (space.kind='Family' or public.business_read_role(space.id)='Reviewer' or b.responsible=person
            or exists(select from public.requests r where r.workspace_id=space.id and r.bill_id=b.id and r.creator=person))))),'[]'::jsonb));
    item:=item||jsonb_build_object(
          'support',coalesce((select jsonb_agg(jsonb_build_object('subject',t.subject,'message',t.message,
            'category',t.category,'status',t.status,'opened',t.created_at,'replies',coalesce((
              select jsonb_agg(jsonb_build_object('body',r.body,'sent',r.created_at,'by_me',r.author=person)
                order by r.created_at,r.id) from public.ticket_messages r where r.ticket_id=t.id),'[]'::jsonb))
            order by t.created_at,t.id) from public.tickets t where t.workspace_id=space.id and
               (exists(select from mushavo_internal.ticket_requester tr where tr.ticket_id=t.id and tr.requester=person)
                or (space.kind='Personal' and not exists(select from mushavo_internal.ticket_requester tr where tr.ticket_id=t.id)))),'[]'::jsonb));
    if owns then
      item:=item||jsonb_build_object('plan',space.plan,'paid_through',space.paid_through,
        'budgets',coalesce((select jsonb_agg(jsonb_build_object('id',b.id,'month',b.month,
          'currency',b.currency,'amount',b.amount::text,'starts',b.business_period_start,
          'ends',b.business_period_end,'revision',b.revision) order by b.month,b.id)
          from public.budgets b where b.workspace_id=space.id),'[]'::jsonb));
      if space.kind='Business' then
        item:=item||jsonb_build_object(
          'income',coalesce((select jsonb_agg(jsonb_build_object('id',i.id,'title',i.title,
            'date',i.value_date,'amount',i.amount::text,'currency',i.currency,'category',i.category,
            'tag',i.tag,'reference',i.reference,'source',i.source,'voided_at',i.voided_at,
            'reporting_currency',i.reporting_currency,'reporting_amount',i.reporting_amount::text,
            'has_attachment',i.proof_path is not null) order by i.value_date,i.id)
            from public.business_income i where i.workspace_id=space.id),'[]'::jsonb),
          'accounts',coalesce((select jsonb_agg(jsonb_build_object('id',a.id,'name',a.name,'kind',a.kind,
            'currency',a.currency,'opening',a.opening::text,'opening_date',a.opening_date,'archived',a.archived)
            order by a.name,a.id) from mushavo_internal.business_accounts a where a.workspace_id=space.id),'[]'::jsonb),
          'movements',coalesce((select jsonb_agg(jsonb_build_object('id',e.id,'account',e.account_id,
            'currency',e.currency,'amount',e.amount::text,'date',e.value_date,'kind',e.kind,'source',e.source_id,
            'transfer',e.transfer_id,'label',e.label,'reference',e.reference,'reversed_at',e.reversed_at)
            order by e.value_date,e.id) from mushavo_internal.business_entries e where e.workspace_id=space.id),'[]'::jsonb),
          'checks',coalesce((select jsonb_agg(jsonb_build_object('account',c.account_id,'date',c.as_of,
            'expected',c.expected::text,'actual',c.actual::text,'status',c.status) order by c.as_of,c.created_at)
            from mushavo_internal.business_checks c join mushavo_internal.business_accounts a on a.id=c.account_id
            where a.workspace_id=space.id),'[]'::jsonb),
          'financial_history',coalesce((select jsonb_agg(jsonb_build_object('section',e.section,
            'action',e.action,'record',e.ref,'date',e.happened_at,'currency',e.currency,'amount',e.amount::text,
            'balance',e.balance::text,'earlier_record',e.legacy) order by e.happened_at,e.id)
            from mushavo_internal.business_audit_events e where e.workspace_id=space.id
            and e.section not in ('Team','Settings')),'[]'::jsonb));
      else
        item:=item||jsonb_build_object(
          'schedule_rules',coalesce((select jsonb_agg(jsonb_build_object('bill',v.bill_id,
            'starts',v.starts,'first_due',v.first_due,'amount',v.amount::text,'currency',v.currency,
            'recurrence',v.cadence,'interval_count',v.interval_count,'anchor_day',v.anchor_day,
            'estimate',v.estimated) order by v.starts,v.bill_id)
            from public.bill_schedule_versions v where v.workspace_id=space.id),'[]'::jsonb),
          'instalments',coalesce((select jsonb_agg(jsonb_build_object('id',o.id,'bill',o.bill_id,
            'nominal_due',o.nominal_due,'effective_due',o.effective_due,'amount',o.amount::text,
            'currency',o.currency,'skipped',o.skipped,'estimate',o.estimated) order by o.effective_due,o.id)
            from public.bill_occurrences o where o.workspace_id=space.id),'[]'::jsonb),
          'savings_goals',coalesce((select jsonb_agg(jsonb_build_object('name',g.name,'currency',g.currency,
            'target',g.target::text,'due',g.due_on,'archived',g.archived,'actions',coalesce(
             (select jsonb_agg(jsonb_build_object('action',v.action,'change',v.delta::text,'at',v.recorded_at)
              order by v.revision) from mushavo_internal.savings_goal_actions v where v.goal_id=g.id),'[]'::jsonb))
            order by g.created_at,g.id) from mushavo_internal.savings_goals g where g.workspace_id=space.id),'[]'::jsonb));
      end if;
      if space.kind='Personal' then
        item:=item||jsonb_build_object(
          'accounts',coalesce((select jsonb_agg(jsonb_build_object('id',a.id,'name',a.name,'kind',a.kind,
            'currency',a.currency,'opening',a.opening::text,'opening_date',a.balance_date,'archived',a.archived)
            order by a.name,a.id) from public.accounts a where a.workspace_id=space.id),'[]'::jsonb),
          'movements',coalesce((select jsonb_agg(jsonb_build_object('id',m.id,'account',m.account_id,
            'label',m.label,'currency',m.currency,'category',m.category,'amount',m.amount::text,
            'date',m.value_date,'notes',m.notes,'transfer',m.transfer_id,'payment',m.payment_id,
            'reversal',m.reversal) order by m.value_date,m.id)
            from public.movements m where m.workspace_id=space.id),'[]'::jsonb),
          'statements',coalesce((select jsonb_agg(jsonb_build_object('account',s.account_id,
            'currency',s.currency,'state',s.state,'opening',s.opening::text,'closing',s.closing::text,
            'from',s.period_start,'to',s.period_end,'reconciled',s.reconciled,'lines',coalesce((
              select jsonb_agg(jsonb_build_object('date',l.booked,'net',l.net::text,'fee',l.fee::text,
                'description',l.description,'reference',l.reference,'decision',l.decision) order by l.row_no)
              from public.statement_lines l where l.batch_id=s.id),'[]'::jsonb)) order by s.created_at,s.id)
            from public.statement_imports s where s.workspace_id=space.id),'[]'::jsonb),
          'reserves',coalesce((select jsonb_agg(jsonb_build_object('instalment',t.occurrence_id,
            'currency',t.currency,'account',t.account_id,'fund_by',t.fund_by,'closed',t.closed,
            'entries',coalesce((select jsonb_agg(jsonb_build_object('kind',e.kind,'amount',e.amount::text,
              'posted',e.posted_on) order by e.created_at,e.id) from public.set_aside_entries e where e.target_id=t.id),
              '[]'::jsonb)) order by t.fund_by,t.id) from public.set_aside_targets t where t.workspace_id=space.id),'[]'::jsonb),
          'paydays',coalesce((select jsonb_agg(jsonb_build_object('currency',p.currency,
            'next_payday',p.next_payday,'timezone',p.timezone) order by p.currency)
            from public.payday_plans p where p.workspace_id=space.id),'[]'::jsonb),
          'expected_inflows',coalesce((select jsonb_agg(jsonb_build_object('currency',i.currency,
            'account',i.account_id,'date',i.due_on,'amount',i.amount::text,'label',i.label,'cancelled',i.cancelled)
            order by i.due_on,i.id) from public.expected_inflows i where i.workspace_id=space.id),'[]'::jsonb));
      end if;
    end if;
    spaces:=spaces||jsonb_build_array(item);
  end loop;
  return jsonb_build_object('generated_at',now(),'account',profile,'workspaces',spaces,
    'billing',coalesce((select jsonb_agg(jsonb_build_object('id',i.id,'plan',i.plan,'cycle',i.cycle,
      'amount',i.amount::text,'currency',i.currency,'status',i.status,'type',i.purchase_type,
      'submitted',i.created_at,'reviewed',i.reviewed_at,'method',i.method,'term_start',i.term_start,
      'term_end',i.term_end,'has_attachment',i.proof_path is not null) order by i.created_at,i.id)
      from public.invoices i where i.user_id=person),'[]'::jsonb),
    'deletion_requests',coalesce((select jsonb_agg(jsonb_build_object('type',d.kind,'status',d.status,
      'created',d.created_at,'scheduled_for',d.due_at) order by d.created_at,d.id)
      from mushavo_internal.closures d where d.user_id=person),'[]'::jsonb));
end$$;
create function public.closure_export() returns jsonb language sql stable security invoker set search_path=''
return mushavo_internal.closure_export();
revoke all on function public.closure_export(),mushavo_internal.closure_export()
  from public,anon,authenticated,service_role;
grant execute on function public.closure_export(),mushavo_internal.closure_export() to authenticated;

-- No scheduled task accepts an account identifier from an end user. The
-- authenticated scheduler can only claim due work, and cannot set its date.
create function mushavo_internal.closure_detach(w uuid,subject uuid) returns void
language plpgsql security invoker set search_path='' as $$
begin
  if not exists(select from public.workspaces where id=w and owner_id=subject for update)
    then raise exception 'The workspace owner changed.'; end if;
  delete from public.reminder_preferences where workspace_id=w;
  delete from public.invites where workspace_id=w;
  delete from public.members where workspace_id=w;
  delete from mushavo_internal.removed_family_members where workspace_id=w;
  delete from mushavo_internal.business_notice_preferences where workspace_id=w;
  delete from mushavo_internal.business_notice_routing where workspace_id=w;
  delete from mushavo_internal.business_notices where workspace_id=w;
  delete from mushavo_internal.business_opening_drafts where workspace_id=w;
  delete from public.business_setup where workspace_id=w;
  delete from mushavo_internal.subscription_mail where workspace_id=w and state='waiting';
  update public.workspaces set suspended=true,owner_id=null,name='Closed workspace',paid_through=null,
    next_seats=null,next_seats_at=null,next_cycle=null,next_currency=null,business_setup_complete=false,
    business_preferences='{}',monthly_expected_payments=0 where id=w and owner_id=subject;
  if not found then raise exception 'Workspace ownership changed.'; end if;
  update mushavo_internal.closures set workspace_name='' where workspace_id=w;
end$$;

-- Only discarded uploads are removed. A linked proof is evidence even if its
-- original uploader has left. Never delete storage metadata directly.
create function mushavo_internal.closure_files(subject uuid) returns jsonb
language sql stable security invoker set search_path='' as $$
  select coalesce(jsonb_agg(jsonb_build_object('bucket',o.bucket_id,'path',o.name)),'[]'::jsonb) from (
    select s.bucket_id,s.name from storage.objects s where s.owner_id=subject::text
      and s.bucket_id in ('payment-proofs','billing-proofs')
      and not exists(select from public.invoices i where i.proof_path=s.name)
      and not exists(select from public.payments p where p.proof_path=s.name)
      and not exists(select from public.requests q where q.proof_path=s.name)
      and not exists(select from public.bills b where b.proof_path=s.name)
      and not exists(select from public.business_income b where b.proof_path=s.name)
      order by s.bucket_id,s.name limit 100) o
$$;

create function public.closure_work() returns jsonb language plpgsql security definer set search_path='' as $$
declare r mushavo_internal.closures; subject uuid; wid uuid; problems text[]; address text; removed boolean;
begin
  perform pg_advisory_xact_lock(721304,98);
  perform mushavo_internal.closure_expire();
  select * into r from mushavo_internal.closures
    where kind in ('workspace','account') and due_at<=now() and confirmed_at is not null
      and due_at>=confirmed_at+mushavo_internal.closure_delay() and confirmed_at>=created_at
      and (status='Scheduled' or (status='Processing' and coalesce(lease_until,'-infinity')<=now()))
    order by last_try nulls first,due_at,id for update skip locked limit 1;
  if not found then return null; end if;
  -- A fault in one workspace must roll back all of its changes without
  -- pinning later requests behind the same first row on every tick.
  begin
  subject:=r.user_id;
  if r.status='Scheduled' then
    perform from public.users where user_id=subject for update;
    select lower(email) into address from auth.users where id=subject and deleted_at is null for update;
    perform from public.workspaces w where w.id=r.workspace_id or (r.kind='account' and (w.owner_id=subject or
      exists(select from public.members where user_id=subject and workspace_id=w.id))) order by w.id for update;
    perform from public.members m where m.user_id=subject or m.workspace_id in
      (select id from public.workspaces where owner_id=subject) order by workspace_id,user_id for update;
    problems:=mushavo_internal.closure_issues(subject,r.workspace_id,r.kind);
    if address is null or r.mailbox is distinct from sha256(convert_to(address,'UTF8'))
       or r.signature is distinct from mushavo_internal.closure_signature(subject,r.workspace_id)
       or cardinality(problems)>0 or (r.kind='workspace')<>(r.workspace_id is not null) then
      update mushavo_internal.closures set status='Needs confirmation',
        detail='Access, verification or financial responsibilities changed. Review the current requirements and submit a new request.'
        where id=r.id returning * into r;
      perform mushavo_internal.closure_alert(r,'blocked');
      return jsonb_build_object('status',r.status);
    end if;
    update mushavo_internal.closures set status='Processing',last_try=now(),detail='' where id=r.id returning * into r;
    if r.kind='account' then
      perform mushavo_internal.closure_completion_address(r.id,subject);
      for wid in select m.workspace_id from public.members m join public.workspaces x on x.id=m.workspace_id
         where m.user_id=subject and x.owner_id<>subject order by 1 loop
        perform mushavo_internal.perform_leave(wid,subject);
      end loop;
    end if;
    for wid in select id from public.workspaces where owner_id=subject and (r.kind='account' or id=r.workspace_id) order by id loop
      perform mushavo_internal.closure_detach(wid,subject);
    end loop;
    if r.kind='workspace' then
      update mushavo_internal.closures set status='Completed' where id=r.id returning * into r;
      perform mushavo_internal.closure_alert(r,'completed');
      return jsonb_build_object('status','Completed');
    end if;
    -- Cut off all app access before the network call. Any still-valid JWT has
    -- no customer grant, workspace, devices or memberships from this point.
    delete from public.reminder_preferences where recipient=subject;
    delete from public.invites where recipient_id=subject or lower(email)=address;
    delete from mushavo_internal.removed_family_members where user_id=subject;
    delete from mushavo_internal.invitation_mailboxes where user_id=subject;
    delete from mushavo_internal.android_push_queue where recipient=subject;
    delete from mushavo_internal.android_push_devices where recipient=subject;
    delete from mushavo_internal.business_notice_preferences where recipient=subject;
    delete from mushavo_internal.business_invitation_settings where recipient=subject;
    delete from mushavo_internal.business_notices where recipient=subject;
    delete from mushavo_internal.business_opening_drafts where saved_by=subject;
    delete from mushavo_internal.pending_signup_agreements where user_id=subject;
    delete from mushavo_internal.notice_mail where recipient=subject and kind<>'deletion_completed';
    update mushavo_internal.closures set workspace_name='',mailbox=null,code_hash=null,signature='',
      status=case when status='Pending verification' then 'Cancelled' else status end where user_id=subject;
    delete from public.users where user_id=subject;
  end if;
  if r.kind<>'account' or exists(select from public.staff where user_id=subject) or
    exists(select from public.users where user_id=subject) or exists(select from public.workspaces where owner_id=subject)
      then raise exception 'The customer is still active.';end if;
  select exists(select from auth.users where id=subject and deleted_at is not null) into removed;
  update mushavo_internal.closures set lease=gen_random_uuid(),last_try=now(),lease_until=now()+interval '5 minutes',detail=''
    where id=r.id returning * into r;
  return jsonb_build_object('status','Processing','id',r.id,'subject',subject,'lease',r.lease,
    'removed',removed,'files',mushavo_internal.closure_files(subject));
  exception when others then
    update mushavo_internal.closures set last_try=clock_timestamp(),
      detail='Processing could not finish. A retry is pending.' where id=r.id;
    return jsonb_build_object('status','Retry');
  end;
end$$;

create function public.closure_finish(p_id uuid,p_lease uuid) returns boolean
language plpgsql security definer set search_path='' as $$
declare r mushavo_internal.closures;
begin
  perform pg_advisory_xact_lock(721304,98);
  select * into r from mushavo_internal.closures where id=p_id and status='Processing'
    and kind='account' and lease=p_lease and lease_until>=now() for update;
  if not found then return false;end if;
  if not exists(select from auth.users where id=r.user_id and deleted_at is not null)
    or exists(select from public.users where user_id=r.user_id) or exists(select from public.members where user_id=r.user_id)
    or exists(select from public.workspaces where owner_id=r.user_id)
    or mushavo_internal.closure_files(r.user_id)<>'[]'::jsonb then return false;end if;
  update mushavo_internal.closures set status='Completed',lease=null,lease_until=null where id=r.id returning * into r;
  perform mushavo_internal.closure_alert(r,'completed');
  delete from mushavo_internal.closure_notices where recipient=r.user_id;
  return true;
end$$;
revoke all on function public.closure_work(),public.closure_finish(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.closure_work(),public.closure_finish(uuid,uuid) to service_role;

-- Extend the existing staff-only and second-factor route lists together.
-- closure_admin separately limits the result to Support and Super Admin.
do $guard$
declare
  src text:=pg_get_functiondef('public.check_app_request()'::regprocedure);
  marker constant text:=$match$'rpc/accept_policies'$match$;
begin
  if array_length(string_to_array(src,marker),1) is distinct from 3 or strpos(src,'rpc/closure_admin')>0 then
    raise exception 'Review the staff request allowlist before deploying verified closures';
  end if;
  execute replace(src,marker,marker||$extra$,'rpc/closure_admin'$extra$);
end $guard$;

-- Keep the existing five-minute cron and six-hour idle transport probe.
-- A confirmed closure or an expired worker lease also needs a wake on quiet
-- installations. No target or instruction to delete is sent. The authenticated
-- worker still checks its separate opt-in before asking for an eligible job.
alter table mushavo_internal.reminder_transport add column closure_wake_slot timestamptz;
create or replace function mushavo_internal.reminder_tick() returns void
language plpgsql security definer set search_path='' as $$
declare
  subscription_due boolean:=false; payment_due boolean:=false; notice_due boolean:=false;
  wake_slot timestamptz;
begin
  perform mushavo_internal.enqueue_reminders();
  begin
    subscription_due:=mushavo_internal.enqueue_subscription_mail();
  exception when others then
    raise warning 'Subscription notifications deferred (SQLSTATE %)',sqlstate;
  end;
  begin
    payment_due:=mushavo_internal.enqueue_payment_mail();
  exception when others then
    raise warning 'Payment notifications deferred (SQLSTATE %)',sqlstate;
  end;
  begin
    notice_due:=mushavo_internal.enqueue_notice_mail();
  exception when others then
    raise warning 'Customer notices deferred (SQLSTATE %)',sqlstate;
  end;
  if not notice_due and not subscription_due and not payment_due
    and not exists(select from mushavo_internal.reminder_deliveries where state='waiting' and next_attempt<=now())
    and exists(select from mushavo_internal.reminder_transport where probed_at>now()-interval '6 hours') then
    -- Match closure_work without claiming, updating, or locking requests.
    if not exists(select from mushavo_internal.closures
      where kind in ('workspace','account') and due_at<=now() and confirmed_at is not null
        and due_at>=confirmed_at+mushavo_internal.closure_delay() and confirmed_at>=created_at
        and (status='Scheduled' or (status='Processing' and coalesce(lease_until,'-infinity')<=now())))
      then return; end if;
    -- The singleton update coalesces concurrent or repeated closure-only
    -- ticks. A dispatch error rolls it back. Never defer unrelated mail.
    wake_slot:=date_bin(interval '5 minutes',now(),timestamptz '2000-01-01 00:00:00+00');
    update mushavo_internal.reminder_transport set closure_wake_slot=wake_slot
      where singleton and (closure_wake_slot is null or closure_wake_slot<wake_slot);
    if not found then return; end if;
  end if;
  perform mushavo_internal.dispatch_reminder_worker();
end $$;
revoke all on function mushavo_internal.reminder_tick() from public,anon,authenticated,service_role;

-- Helpers are only reached from the scoped RPCs above.
do $priv$ declare f record;begin
 for f in select oid::regprocedure as fn from pg_proc where pronamespace='mushavo_internal'::regnamespace and proname<>'closure_export'
   and proname like 'closure\_%' escape '\' loop
  execute format('revoke all on function %s from public,anon,authenticated,service_role',f.fn);
 end loop;
end $priv$;
revoke all on function public.closure_centre(),public.closure_command(text,uuid,uuid,uuid,text,text),
  public.closure_admin() from public,anon,authenticated,service_role;
grant execute on function public.closure_centre(),public.closure_command(text,uuid,uuid,uuid,text,text),
  public.closure_admin() to authenticated;
notify pgrst,'reload schema';
commit;

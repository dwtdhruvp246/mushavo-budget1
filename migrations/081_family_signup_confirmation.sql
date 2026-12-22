begin;

-- The installed app asks if it can display the rows from family_notifications.
-- Keep that UI signal separate from the proof used for Business and deletion.
-- Only an actual email signup with both a sent and subsequent confirmation
-- qualifies for Family reuse. An automatically confirmed timestamp is insufficient.
create function mushavo_internal.invitation_access(p_family boolean) returns boolean
language sql stable security definer set search_path='' as $$
  select auth.uid() is not null and (
    exists(select from mushavo_internal.invitation_mailboxes v
      join auth.users u on u.id=v.user_id and lower(u.email)=v.email
      where v.user_id=auth.uid() and v.session_id=(auth.jwt()->>'session_id')::uuid
        and v.email=lower(auth.jwt()->>'email'))
    or (p_family and exists(
      select from auth.users u
      join public.users c on c.user_id=u.id
      join auth.sessions s on s.user_id=u.id and s.id=(auth.jwt()->>'session_id')::uuid
      where u.id=auth.uid() and lower(u.email)=lower(auth.jwt()->>'email')
        and mushavo_internal.is_customer_signup(u) and u.raw_app_meta_data->>'provider'='email'
        and u.confirmation_sent_at is not null and u.email_confirmed_at>=u.confirmation_sent_at
        and s.created_at>=u.email_confirmed_at and (s.not_after is null or s.not_after>now())
        and u.invited_at is null and not coalesce(u.is_sso_user,false)
        and not exists(select from mushavo_internal.mailbox_changes changed where changed.user_id=u.id)
    ))
  )
$$;
revoke all on function mushavo_internal.invitation_access(boolean) from public,anon,authenticated,service_role;
-- The raw invite read policy calls this with false and keeps the original proof.
grant execute on function mushavo_internal.invitation_access(boolean) to authenticated;

alter policy invited on public.invites using(exists(select from public.users where user_id=auth.uid()) and
  (public.member_role(workspace_id)='Owner' or (recipient_id=auth.uid() and
    lower(email)=lower(auth.jwt()->>'email') and (select mushavo_internal.invitation_access(false)))));

-- Reviewing an account for deletion still requires the separate session proof.
create or replace function public.account_deletion_preview() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare subject uuid:=auth.uid(); impact jsonb; request jsonb; restricted boolean;
begin
  if not exists(select from public.users where user_id=subject) then
    raise insufficient_privilege using message='Sign in to your customer account to review a deletion request.';
  end if;
  impact:=mushavo_internal.deletion_impact(subject);
  select jsonb_build_object('id',r.id,'status',r.status,'submitted_at',r.submitted_at,
    'stale',(r.status='Pending review' and r.scope_signature<>(impact->>'signature')))
    into request from mushavo_internal.account_deletion_requests r
    where r.user_id=subject order by r.submitted_at desc,r.id desc limit 1;
  -- The confirmation digest covers hidden memberships for stale-review checks.
  -- Expose it to the client only after it can see the entire list being confirmed.
  restricted:=(impact->>'requires_mailbox')::boolean and not mushavo_internal.invitation_access(false);
  return jsonb_build_object('scope',(impact-'requires_mailbox') || jsonb_build_object(
    'restricted',restricted,'signature',case when not restricted then impact->>'signature' end,
    'review_session',case when (impact->>'requires_mailbox')::boolean and not restricted then auth.jwt()->>'session_id' end
  ),'request',request);
end $$;

-- The app reloads its workspace list immediately after accepting. A matching
-- membership and accepted Family invitation must both still exist.
create or replace function public.member_role(w uuid)
returns text language sql stable security definer set search_path='' as $$
  select case when r.role is null then null when x.suspended or (x.kind<>'Personal' and (x.paid_through is null or x.paid_through<=now())) then 'Viewer' else r.role end
  from public.workspaces x cross join lateral (select case when x.owner_id=auth.uid() then 'Owner'
    else (select m.role from public.members m where m.workspace_id=w and m.user_id=auth.uid() and (
      not m.invitation_membership or (select mushavo_internal.invitation_access(false))
      or (x.kind='Family' and (select mushavo_internal.invitation_access(true)) and exists(
        select from public.invites i where i.workspace_id=m.workspace_id and i.recipient_id=m.user_id
        and i.status='Accepted' and lower(i.email)=lower(auth.jwt()->>'email')
      )))) end as role) r
  where x.id=w and exists(select from public.users where user_id=auth.uid())
$$;

alter policy own on public.members using(user_id=auth.uid() and
  (not invitation_membership or public.member_role(workspace_id) is not null));

create or replace function public.accept_invite(p_id uuid) returns void language plpgsql security definer set search_path='' as $$
declare i public.invites; w public.workspaces;
begin
  if not exists(select 1 from public.users where user_id=auth.uid()) then raise exception 'Customer access required'; end if;
  select w0.* into strict w from public.invites i0 join public.workspaces w0 on w0.id=i0.workspace_id where i0.id=p_id and
    ((i0.recipient_id=auth.uid() or (w0.kind='Business' and i0.recipient_id is null)) and
      lower(i0.email)=lower(auth.jwt()->>'email') and mushavo_internal.invitation_access(w0.kind='Family')) for update of w0;
  -- Recheck the recipient on the locked row as well as on the workspace lookup.
  select * into strict i from public.invites where id=p_id and workspace_id=w.id
    and (recipient_id=auth.uid() or (w.kind='Business' and recipient_id is null))
    and lower(email)=lower(auth.jwt()->>'email') for update;
  if i.status='Accepted' then return; end if;
  if i.status<>'Pending' then raise exception 'Invitation unavailable'; end if;
  if not mushavo_internal.workspace_writable(w.id) then raise exception 'This workspace is unavailable'; end if;
  if mushavo_internal.used_workspace_seats(w.id)>least(mushavo_internal.effective_workspace_seats(w.id),coalesce(w.next_seats,100)) then
    raise exception 'This workspace has reached its reserved place limit';
  end if;
  insert into public.members(workspace_id,user_id,role,relationship_role,invitation_membership) values(w.id,auth.uid(),i.role,i.relationship_role,true) on conflict do nothing;
  delete from mushavo_internal.removed_family_members where workspace_id=w.id and user_id=auth.uid();
  update public.invites set status='Accepted',recipient_id=auth.uid() where id=p_id;
end$$;

create or replace function public.manage_invite(p_id uuid,p_status text) returns void language plpgsql security definer set search_path='' as $$
declare i public.invites;
begin
  if not exists(select 1 from public.users where user_id=auth.uid()) then raise exception 'Customer access required'; end if;
  select i0.* into strict i from public.invites i0 join public.workspaces w on w.id=i0.workspace_id where i0.id=p_id and
    ((p_status='Cancelled' and public.member_role(w.id)='Owner' and (w.kind<>'Family' or mushavo_internal.family_writable(w.id)))
      or (p_status='Declined' and ((i0.recipient_id=auth.uid() or (w.kind='Business' and i0.recipient_id is null)) and
      lower(i0.email)=lower(auth.jwt()->>'email') and mushavo_internal.invitation_access(w.kind='Family'))))
    for update of i0;
  if i.status=p_status then return; end if;
  if i.status<>'Pending' then raise exception 'Invitation unavailable'; end if;
  update public.invites set status=p_status where id=p_id;
end$$;

create or replace function mushavo_internal.family_invitations(p_owner_workspace uuid,p_pending_only boolean) returns jsonb
language sql stable security definer set search_path='' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id',i.id,'workspace_id',w.id,'workspace_name',w.name,'email',i.email,
    'role',i.relationship_role,'incoming',i.recipient_id=auth.uid(),'status',i.status,'created_at',i.created_at,
    'can_cancel',w.owner_id=auth.uid() and w.id=p_owner_workspace and mushavo_internal.family_writable(w.id),
    'can_accept',mushavo_internal.family_writable(w.id)
  ) order by i.created_at desc nulls last,i.id desc),'[]'::jsonb)
  from public.invites i join public.workspaces w on w.id=i.workspace_id
  where exists(select 1 from public.users where user_id=auth.uid()) and w.kind='Family' and ((i.recipient_id=auth.uid() and lower(i.email)=lower(auth.jwt()->>'email') and (select mushavo_internal.invitation_access(true))) or (w.id=p_owner_workspace and w.owner_id=auth.uid()))
    and (not p_pending_only or i.status='Pending');
$$;

create or replace function public.family_hub(p_workspace uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  w public.workspaces; owns boolean; editable boolean; active_count int:=0; pending_count int:=0;
  place_count int:=0; owned int; allowance int; subscribed boolean; total int:=0; people jsonb:='[]'::jsonb;
begin
  select * into strict w from public.workspaces x where x.id=p_workspace and exists(select 1 from public.users where user_id=auth.uid()) and x.kind in ('Family','Personal')
    and (x.owner_id=auth.uid() or (x.kind='Family' and public.member_role(x.id) is not null));
  owns:=w.kind='Family' and w.owner_id=auth.uid();
  editable:=owns and mushavo_internal.family_writable(w.id);
  select count(*),coalesce(bool_or(not suspended and paid_through>now()),false) into owned,subscribed
    from public.workspaces where owner_id=auth.uid() and kind='Family';
  select greatest(owned,coalesce((select family_workspace_allowance from public.users where user_id=auth.uid()),0)) into allowance;
  if w.kind='Family' then
    select 1+count(*) into active_count from public.members where workspace_id=w.id;
    select count(*) into pending_count from public.invites where workspace_id=w.id and status='Pending';
    place_count:=mushavo_internal.effective_workspace_seats(w.id);
    select count(*) into total from public.bills where workspace_id=w.id and not paused;
    with active_rows as (
      select w.owner_id id,'Owner'::text role,'-infinity'::timestamptz joined_at
      union all select user_id,relationship_role,joined_at from public.members where workspace_id=w.id
    ), roster_rows as (
      select r.id,r.role,r.joined_at,'Active'::text status,
        coalesce(nullif(trim(u.raw_user_meta_data->>'full_name'),''),nullif(trim(u.raw_user_meta_data->>'name'),''),u.email,'Family member') display_name,
        u.email,coalesce(nullif(u.phone,''),u.raw_user_meta_data->>'phone') phone,coalesce(u.raw_user_meta_data->>'colour',u.raw_user_meta_data->>'color') colour
      from active_rows r join auth.users u on u.id=r.id
      union all select user_id,relationship_role,joined_at,'Removed',display_name,email,phone,colour
        from mushavo_internal.removed_family_members where workspace_id=w.id
    ), workload as (
      select responsible,count(*) assigned from public.bills where workspace_id=w.id and not paused group by responsible
    )
    select coalesce(jsonb_agg(jsonb_build_object('id',r.id,'role',r.role,'status',r.status,'name',r.display_name,
        'email',r.email,'phone',r.phone,'colour',r.colour,'assigned',coalesce(a.assigned,0)
      ) order by (r.role='Owner') desc,r.joined_at nulls first,r.id),'[]'::jsonb) into people
    from roster_rows r left join workload a on a.responsible=r.id;
  end if;
  return jsonb_build_object('owner',owns,'editable',editable,'owned',owned,'limit',allowance,'subscribed',subscribed,
    'family_offer',case
      when not exists(select from public.prices where plan='Family' and active) then 'coming_soon'
      when exists(select from public.billing_catalog where plan='Family' and available) then 'available'
      else 'unavailable' end,
    'can_create',subscribed and owned<allowance,'paid',place_count,'active',active_count,'pending',pending_count,
    'available',greatest(0,place_count-active_count-pending_count),'payments',total,
    'started',case when w.next_seats_at<=now() then w.next_seats_at else w.term_started_at end,'paid_through',w.paid_through,
    'pending_seats',owns and exists(select 1 from public.invoices where workspace_id=w.id and purchase_type in('seats','renew') and status='In review'),
    'pending_new',exists(select 1 from public.invoices where user_id=auth.uid() and plan='Family' and purchase_type='new' and status='In review'),
    'mailbox_verified',mushavo_internal.invitation_access(true),'people',people,'invitations',mushavo_internal.family_invitations(case when owns then w.id end,false),
    'pending_cleanup',exists(select 1 from mushavo_internal.family_receipt_cleanup where owner_id=auth.uid()));
end$$;

create or replace function public.family_notifications() returns jsonb language sql stable security definer set search_path='' as $$
  select case when (select mushavo_internal.invitation_access(true)) then (
    with notices as (
      select value as notice from jsonb_array_elements(mushavo_internal.family_invitations(null,true))
      union all
      select jsonb_build_object('id',i.id,'workspace_id',w.id,'workspace_name',w.name,'kind','Business','email',i.email,'role',i.role,
        'incoming',true,'status',i.status,'created_at',i.created_at,'can_cancel',false,
        'can_accept',mushavo_internal.workspace_writable(w.id) and mushavo_internal.used_workspace_seats(w.id)<=
          least(mushavo_internal.effective_workspace_seats(w.id),coalesce(w.next_seats,100)))
      from public.invites i join public.workspaces w on w.id=i.workspace_id
      where w.kind='Business' and i.status='Pending' and (i.recipient_id=auth.uid() or i.recipient_id is null) and lower(i.email)=lower(auth.jwt()->>'email')
        and (select mushavo_internal.invitation_access(false)) and exists(select from public.users where user_id=auth.uid())
    ) select coalesce(jsonb_agg(notice order by notice->>'created_at' desc nulls last,notice->>'id' desc),'[]'::jsonb) from notices
  ) when exists (
    select from public.invites i
    join public.users c on c.user_id=i.recipient_id
    join auth.users u on u.id=c.user_id
    join auth.sessions s on s.user_id=u.id and s.id=(auth.jwt()->>'session_id')::uuid
    left join mushavo_internal.mailbox_changes changed on changed.user_id=u.id
    where i.recipient_id=auth.uid() and i.family_invitation and i.status='Pending'
      and lower(i.email)=lower(u.email) and lower(u.email)=lower(auth.jwt()->>'email')
      and u.email_confirmed_at is not null and u.deleted_at is null
      and not coalesce(u.is_anonymous,false) and (u.banned_until is null or u.banned_until<=now())
      and (s.not_after is null or s.not_after>now())
      and s.created_at>coalesce(changed.changed_at,'-infinity'::timestamptz)
      and mushavo_internal.family_writable(i.workspace_id)
  ) then '[{"verification_required":true}]'::jsonb else '[]'::jsonb end
$$;

-- Both website and installed Android clients gate the bell on this result.
-- No pending Family row means the original Business verification link stays
-- available. No membership, invitation mutation or deletion relies on this flag.
create or replace function public.invitation_mailbox_verified() returns boolean
language sql stable security definer set search_path='' as $$
  select mushavo_internal.invitation_access(false) or (
    mushavo_internal.invitation_access(true) and exists (
      select from public.invites i join public.workspaces w on w.id=i.workspace_id
      where i.recipient_id=auth.uid() and lower(i.email)=lower(auth.jwt()->>'email')
        and w.kind='Family' and i.status='Pending'
    )
  )
$$;

commit;

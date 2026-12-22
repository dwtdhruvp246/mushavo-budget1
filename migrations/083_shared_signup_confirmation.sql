begin;

-- Reuse the existing verified-signup check for both kinds of shared workspace.
-- This signal belongs to the signed-in customer, even when the inbox is empty.
-- No session proof is minted. Deletion and direct invite reads keep using the
-- separate magic-link check in 081.
create or replace function public.invitation_mailbox_verified() returns boolean
language sql stable security definer set search_path='' as $$
  select mushavo_internal.invitation_access(true)
$$;

-- A signup can expose an invitation membership only when both the membership
-- and a matching accepted invitation still exist. Keep the assigned role.
create or replace function public.member_role(w uuid)
returns text language sql stable security definer set search_path='' as $$
  select case when r.role is null then null when x.suspended or (x.kind<>'Personal' and (x.paid_through is null or x.paid_through<=now())) then 'Viewer' else r.role end
  from public.workspaces x cross join lateral (select case when x.owner_id=auth.uid() then 'Owner'
    else (select m.role from public.members m where m.workspace_id=w and m.user_id=auth.uid() and (
      not m.invitation_membership or (select mushavo_internal.invitation_access(false))
      or (x.kind in ('Family','Business') and (select mushavo_internal.invitation_access(true)) and exists(
        select from public.invites i where i.workspace_id=m.workspace_id and i.recipient_id=m.user_id
        and i.status='Accepted' and lower(i.email)=lower(auth.jwt()->>'email')
      )))) end as role) r
  where x.id=w and exists(select from public.users where user_id=auth.uid())
$$;

-- Company invitations normally have a recipient bound by migration 017.
-- Legacy unbound rows still require the independent mailbox link. Repeat
-- the recipient and proof checks while locking the invitation itself.
create or replace function public.accept_invite(p_id uuid) returns void language plpgsql security definer set search_path='' as $$
declare i public.invites; w public.workspaces;
begin
  if not exists(select 1 from public.users where user_id=auth.uid()) then raise exception 'Customer access required'; end if;
  select w0.* into strict w from public.invites i0 join public.workspaces w0 on w0.id=i0.workspace_id where i0.id=p_id and
    lower(i0.email)=lower(auth.jwt()->>'email') and (
        (i0.recipient_id=auth.uid() and w0.kind in ('Family','Business') and mushavo_internal.invitation_access(true))
        or (w0.kind='Business' and i0.recipient_id is null and mushavo_internal.invitation_access(false))
      ) for update of w0;
  -- Recheck the recipient on the locked row as well as on the workspace lookup.
  select * into strict i from public.invites where id=p_id and workspace_id=w.id
    and lower(email)=lower(auth.jwt()->>'email') and (
        (recipient_id=auth.uid() and w.kind in ('Family','Business') and mushavo_internal.invitation_access(true))
        or (w.kind='Business' and recipient_id is null and mushavo_internal.invitation_access(false))
      ) for update;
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
      or (p_status='Declined' and lower(i0.email)=lower(auth.jwt()->>'email') and (
        (i0.recipient_id=auth.uid() and w.kind in ('Family','Business') and mushavo_internal.invitation_access(true))
        or (w.kind='Business' and i0.recipient_id is null and mushavo_internal.invitation_access(false))
      )))
    for update of i0;
  if i.status=p_status then return; end if;
  if i.status<>'Pending' then raise exception 'Invitation unavailable'; end if;
  update public.invites set status=p_status where id=p_id;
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
      where w.kind='Business' and i.status='Pending' and lower(i.email)=lower(auth.jwt()->>'email')
        and (i.recipient_id=auth.uid() or (i.recipient_id is null and (select mushavo_internal.invitation_access(false))))
        and exists(select from public.users where user_id=auth.uid())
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

commit;

begin;

-- Keep the existing array contract for the website and installed Android clients.
-- One generic notice is enough to light the bell. No invitation data, number of
-- invitations or actions are available until this session proves mailbox control.
create or replace function public.family_notifications() returns jsonb language sql stable security definer set search_path='' as $$
  select case when (select public.invitation_mailbox_verified()) then (
    with notices as (
      select value as notice from jsonb_array_elements(mushavo_internal.family_invitations(null,true))
      union all
      select jsonb_build_object('id',i.id,'workspace_id',w.id,'workspace_name',w.name,'kind','Business','email',i.email,'role',i.role,
        'incoming',true,'status',i.status,'created_at',i.created_at,'can_cancel',false,
        'can_accept',mushavo_internal.workspace_writable(w.id) and mushavo_internal.used_workspace_seats(w.id)<=
          least(mushavo_internal.effective_workspace_seats(w.id),coalesce(w.next_seats,100)))
      from public.invites i join public.workspaces w on w.id=i.workspace_id
      where w.kind='Business' and i.status='Pending' and (i.recipient_id=auth.uid() or i.recipient_id is null) and lower(i.email)=lower(auth.jwt()->>'email')
        and (select public.invitation_mailbox_verified()) and exists(select from public.users where user_id=auth.uid())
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

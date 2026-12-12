begin;

-- Preserve the installed access, mailbox, retry and former-member rules. These
-- functions intentionally find no row when the caller may not see the resource.
-- The public RPCs give absent and inaccessible rows the same response.
alter function public.accept_invite(uuid) rename to accept_visible_invitation;
alter function public.accept_visible_invitation(uuid) set schema mushavo_internal;
alter function public.manage_invite(uuid,text) rename to manage_visible_invitation;
alter function public.manage_visible_invitation(uuid,text) set schema mushavo_internal;
alter function public.family_hub(uuid) rename to read_visible_family_hub;
alter function public.read_visible_family_hub(uuid) set schema mushavo_internal;

revoke all on function mushavo_internal.accept_visible_invitation(uuid),
  mushavo_internal.manage_visible_invitation(uuid,text),mushavo_internal.read_visible_family_hub(uuid)
  from public,anon,authenticated,service_role;

create function public.accept_invite(p_id uuid) returns void
language plpgsql security definer set search_path='' as $$
begin
  perform mushavo_internal.accept_visible_invitation(p_id);
exception when no_data_found then
  raise sqlstate 'PT404' using message='This invitation is unavailable. Check your email verification and reopen your invitations.';
end $$;

create function public.manage_invite(p_id uuid,p_status text) returns void
language plpgsql security definer set search_path='' as $$
begin
  perform mushavo_internal.manage_visible_invitation(p_id,p_status);
exception when no_data_found then
  raise sqlstate 'PT404' using message='This invitation is unavailable. Reopen your invitations to see the current list.';
end $$;

create function public.family_hub(p_workspace uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  return mushavo_internal.read_visible_family_hub(p_workspace);
exception when no_data_found then
  raise sqlstate 'PT404' using message='This workspace is unavailable. Select another workspace.';
end $$;

revoke all on function public.accept_invite(uuid),public.manage_invite(uuid,text),public.family_hub(uuid)
  from public,anon;
grant execute on function public.accept_invite(uuid),public.manage_invite(uuid,text),public.family_hub(uuid)
  to authenticated;

commit;

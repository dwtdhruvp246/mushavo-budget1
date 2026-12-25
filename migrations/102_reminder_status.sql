begin;

-- A disabled preference retains its time and zone, even after a cancellation.
-- Read the signed-in customer's current state without returning private verification fields.
create function public.reminder_status(p_workspace uuid)
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object(
    'active',mushavo_internal.workspace_writable(w.id),
    'timezone',p.timezone,'local_time',p.local_time,
    'status',case
      when p.enabled and p.verified_address_hash=sha256(convert_to(lower(u.email),'UTF8')) then 'enabled'
      when v.expires>now() and v.attempts<5 then 'pending'
      when v.preference is not null or p.enabled then 'expired'
      else 'disabled'
    end,
    'retry_seconds',case when not p.enabled and v.requested_at>now()-interval '2 minutes'
      then ceil(extract(epoch from (v.requested_at+interval '2 minutes'-now())))::integer else 0 end
  )
  from public.workspaces w
  join auth.users u on u.id=auth.uid()
  left join public.reminder_preferences p on p.workspace_id=w.id and p.recipient=u.id
  left join mushavo_internal.reminder_verification v on v.preference=p.id
    and v.address_hash=sha256(convert_to(lower(u.email),'UTF8'))
  where w.id=p_workspace and w.kind in ('Personal','Family') and public.member_role(w.id) is not null
$$;
revoke all on function public.reminder_status(uuid) from public,anon,authenticated,service_role;
grant execute on function public.reminder_status(uuid) to authenticated;
commit;

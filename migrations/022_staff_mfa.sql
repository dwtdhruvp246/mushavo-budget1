begin;

-- Report the current caller's effective role only. Auth supplies the assurance
-- claim; both staff membership and verified factors are checked live.
create or replace function public.app_access()
returns jsonb language sql stable security definer set search_path='' as $$
  with staff_state as (
    select s.role,
      coalesce(auth.jwt()->>'aal','aal1') <> 'aal2' and exists (
        select from auth.mfa_factors f where f.user_id=s.user_id and f.status='verified'
      ) as needs_code
    from public.staff s where s.user_id=(select auth.uid())
  )
  select jsonb_build_object(
    'staff_role',(select role from staff_state where not needs_code),
    'customer',exists(select from public.users where user_id=(select auth.uid()))
  ) || case when exists(select from staff_state where needs_code)
    then '{"staff_mfa_required":true}'::jsonb else '{}'::jsonb end;
$$;
revoke all on function public.app_access() from public,anon;
grant execute on function public.app_access() to authenticated;

-- This also covers independent Storage and Data API policies that consult
-- the staff table. Auth's separate admission role can still issue sessions.
create policy staff_second_factor on public.staff as restrictive for select to authenticated
  using ((select public.app_access()->>'staff_role') is not null);

-- Old security-definer procedures bypass RLS. Keep their operations and role
-- checks private; every API entry now requires the same effective role above.
alter function public.platform_directory() set schema mushavo_internal;
alter function public.customer_access_directory() set schema mushavo_internal;
alter function public.staff_family_allowance(uuid,integer) set schema mushavo_internal;
alter function public.staff_grant(text,text,text,date,integer) set schema mushavo_internal;
alter function public.billing_review(uuid,boolean,text) set schema mushavo_internal;
revoke all on function mushavo_internal.platform_directory(),mushavo_internal.customer_access_directory(),
  mushavo_internal.staff_family_allowance(uuid,integer),mushavo_internal.staff_grant(text,text,text,date,integer),
  mushavo_internal.billing_review(uuid,boolean,text) from public,anon,authenticated,service_role;

create function mushavo_internal.require_session_role(allowed text[]) returns void
language plpgsql stable security invoker set search_path='' as $$
begin
  if ((public.app_access()->>'staff_role') = any(allowed)) is not true then
    raise insufficient_privilege using message='An authorised staff role and verified session are required.';
  end if;
end $$;
revoke all on function mushavo_internal.require_session_role(text[]) from public,anon,authenticated;

create function public.platform_directory()
returns table(wid uuid,workspace text,kind text,plan text,email text,display_name text)
language plpgsql stable security definer set search_path='' as $$
begin
  if (public.app_access()->>'staff_role')='Super Admin' then
    return query select * from mushavo_internal.platform_directory();
  end if;
end $$;
create function public.customer_access_directory()
returns table(user_id uuid,email text,approved boolean,confirmed boolean)
language plpgsql stable security definer set search_path='' as $$
begin
  perform mushavo_internal.require_session_role(array['Super Admin']);
  return query select * from mushavo_internal.customer_access_directory();
end $$;
create function public.staff_family_allowance(p_user_id uuid,p_limit integer default null) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  perform mushavo_internal.require_session_role(array['Super Admin']);
  return mushavo_internal.staff_family_allowance(p_user_id,p_limit);
end $$;
create function public.staff_grant(p_email text,p_kind text,p_name text,p_until date,p_seats integer) returns void
language plpgsql security definer set search_path='' as $$
begin
  perform mushavo_internal.require_session_role(array['Super Admin']);
  perform mushavo_internal.staff_grant(p_email,p_kind,p_name,p_until,p_seats);
end $$;
create function public.billing_review(p_id uuid,p_approve boolean,p_reason text) returns void
language plpgsql security definer set search_path='' as $$
begin
  perform mushavo_internal.require_session_role(array['Finance','Super Admin']);
  perform mushavo_internal.billing_review(p_id,p_approve,p_reason);
end $$;
-- Retain the old invoice API's delegation through the guarded review function.
create or replace function public.review_invoice(p_id uuid,p_approve boolean) returns void
language sql security definer set search_path='' as $$
  select public.billing_review(p_id,p_approve,case when not p_approve then 'Declined in legacy review' end);
$$;
revoke all on function public.platform_directory(), public.customer_access_directory(), public.staff_family_allowance(uuid,integer),
  public.staff_grant(text,text,text,date,integer), public.billing_review(uuid,boolean,text) from public,anon;
grant execute on function public.platform_directory(), public.customer_access_directory(), public.staff_family_allowance(uuid,integer),
  public.staff_grant(text,text,text,date,integer), public.billing_review(uuid,boolean,text) to authenticated;

-- Only the access probe is available to a staff-only login awaiting
-- verification. A dual-role account retains its own customer entitlements.
create or replace function public.check_app_request()
returns void language plpgsql stable security invoker set search_path='' as $$
declare access_record jsonb; endpoint text;
begin
  if current_user<>'authenticated' then return; end if;
  access_record:=public.app_access();
  endpoint:=trim(both '/' from coalesce(current_setting('request.path',true),''));
  if (access_record->>'staff_mfa_required')::boolean then
    if endpoint='rpc/app_access' then return; end if;
    if endpoint='rpc/staff_navigation' or (access_record->>'customer')::boolean is not true then
      raise sqlstate 'PT403' using message='Verify your staff sign-in.', detail='staff_mfa_required';
    end if;
  end if;
  if (access_record->>'customer')::boolean then return; end if;
  if access_record->>'staff_role' is null then
    raise sqlstate 'PT403' using message='Access to this account is unavailable.';
  end if;
  if endpoint not in('rpc/app_access','rpc/staff_navigation','staff','prices','billing_catalog','enquiries','tickets','ticket_messages',
     'invoices','rpc/platform_directory','rpc/staff_grant','rpc/review_invoice','rpc/billing_review','rpc/staff_family_allowance','rpc/customer_access_directory')
    then raise sqlstate 'PT403' using message='This account has staff access. Open the staff console.'; end if;
end $$;
notify pgrst,'reload schema';
commit;

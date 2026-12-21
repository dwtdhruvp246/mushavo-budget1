begin;

-- Each row records one explicit agreement to the Terms and acknowledgment of
-- the Privacy Policy. No signup, visit, prior version or notification opt-in
-- creates a row. Keep earlier pairs when the current versions change.
create table mushavo_internal.policy_acceptances (
  user_id uuid not null references auth.users(id) on delete cascade,
  terms_version text not null,
  privacy_version text not null,
  accepted_at timestamptz not null default clock_timestamp(),
  primary key (user_id,terms_version,privacy_version)
);
alter table mushavo_internal.policy_acceptances enable row level security;
revoke all on mushavo_internal.policy_acceptances from public,anon,authenticated,service_role;

create function mushavo_internal.policy_acceptance_status()
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  actor uuid:=auth.uid();
  sid text:=auth.jwt()->>'session_id';
  access_state jsonb:=public.app_access();
  terms constant text:='2026-12-21.1';
  privacy constant text:='2026-12-21.2';
  stamp timestamptz;
begin
  -- Validate the current user and session on every read and write, including
  -- staff-only and dual-role logins. Never read an actor ID from the request.
  if actor is null or sid is null
    or (access_state->>'staff_mfa_required')::boolean is true
    or ((access_state->>'customer')::boolean is not true and access_state->>'staff_role' is null)
    or not exists (
      select from auth.sessions s join auth.users u on u.id=s.user_id
      where s.user_id=actor and s.id::text=sid and (s.not_after is null or s.not_after>now())
        and u.deleted_at is null and u.email_confirmed_at is not null
        and not coalesce(u.is_anonymous,false) and (u.banned_until is null or u.banned_until<=now())
        and (access_state->>'staff_role' is not null or mushavo_internal.is_customer_signup(u))
    ) then
    raise insufficient_privilege using message='Sign in and verify your account before reviewing the policies.';
  end if;
  select a.accepted_at into stamp from mushavo_internal.policy_acceptances a
    where a.user_id=actor and a.terms_version=terms and a.privacy_version=privacy;
  return jsonb_build_object('user_id',actor,'terms_version',terms,'privacy_version',privacy,'accepted_at',stamp);
end $$;

create function mushavo_internal.accept_policies(p_terms text,p_privacy text)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  state jsonb:=mushavo_internal.policy_acceptance_status();
begin
  if p_terms is distinct from (state->>'terms_version')
    or p_privacy is distinct from (state->>'privacy_version') then
    raise invalid_parameter_value using message='These policies have changed. Refresh the page and review the current versions.';
  end if;
  if state->>'accepted_at' is not null then return state; end if;
  -- A second tab or retry returns the original server timestamp.
  insert into mushavo_internal.policy_acceptances(user_id,terms_version,privacy_version)
    values(auth.uid(),p_terms,p_privacy) on conflict do nothing;
  return mushavo_internal.policy_acceptance_status();
end $$;

create function public.policy_acceptance_status()
returns jsonb language sql stable security invoker set search_path=''
return mushavo_internal.policy_acceptance_status();
create function public.accept_policies(p_terms text,p_privacy text)
returns jsonb language sql volatile security invoker set search_path=''
return mushavo_internal.accept_policies(p_terms,p_privacy);
revoke all on function public.policy_acceptance_status(),public.accept_policies(text,text),
  mushavo_internal.policy_acceptance_status(),mushavo_internal.accept_policies(text,text)
  from public,anon,authenticated,service_role;
grant execute on function public.policy_acceptance_status(),public.accept_policies(text,text),
  mushavo_internal.policy_acceptance_status(),mushavo_internal.accept_policies(text,text)
  to authenticated;

-- Extend only the two request lists (staff MFA and staff-only access).
do $guard$
declare
  src text:=pg_get_functiondef('public.check_app_request()'::regprocedure);
  marker constant text:=$match$'rpc/staff_subscription_activity'$match$;
begin
  if array_length(string_to_array(src,marker),1) is distinct from 3
    or strpos(src,'rpc/policy_acceptance_status')>0 or strpos(src,'rpc/accept_policies')>0 then
    raise exception 'Review the staff request allowlist before deploying policy tracking';
  end if;
  execute replace(src,marker,marker||$extra$,'rpc/policy_acceptance_status','rpc/accept_policies'$extra$);
end $guard$;
notify pgrst,'reload schema';
commit;

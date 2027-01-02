begin;

-- Controls 10–24, 58–59, 79–80, 119. Only the trusted password-recovery
-- function knows the HMAC secret. Keep no raw codes, reset grants, addresses
-- or passwords in this table. One row per account serializes all devices.
create table mushavo_internal.password_challenges (
  user_id uuid primary key references auth.users(id) on delete cascade,
  sent_at timestamptz,
  window_start timestamptz,
  requests integer not null default 0 check (requests between 0 and 5),
  code_mac text check (code_mac ~ '^[0-9a-f]{64}$'),
  failures integer not null default 0 check (failures between 0 and 5),
  expires_at timestamptz,
  grant_mac text check (grant_mac ~ '^[0-9a-f]{64}$'),
  applying_until timestamptz,
  reset_at timestamptz,
  check(code_mac is null or grant_mac is null)
);
alter table mushavo_internal.password_challenges enable row level security;
revoke all on mushavo_internal.password_challenges from public,anon,authenticated,service_role;

-- Provision a dedicated, random signing secret in the project's encrypted
-- vault. No deployment script, public client or backup receives this value.
do $key$
begin
  if not exists(select from vault.secrets where name='password_recovery_hmac_v1') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32),'hex'),'password_recovery_hmac_v1');
  end if;
end $key$;
create function mushavo_internal.password_recovery_key()
returns text language sql security definer set search_path='' as $$
  select decrypted_secret from vault.decrypted_secrets where name='password_recovery_hmac_v1'
$$;
create function public.password_recovery_key()
returns text language sql security invoker set search_path='' return mushavo_internal.password_recovery_key();
revoke all on function public.password_recovery_key(),mushavo_internal.password_recovery_key()
  from public,anon,authenticated,service_role;
grant execute on function public.password_recovery_key(),mushavo_internal.password_recovery_key() to service_role;

-- Never return membership, workspace type or identifiers to the browser.
-- The service authenticates to the Data API and receives only the result
-- needed for its next operation. User identities are determined here.
create function mushavo_internal.password_challenge(
  p_action text,p_email text,p_mac text,p_grant_mac text
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  who uuid;
  address text;
  current_challenge mushavo_internal.password_challenges;
  stamp timestamptz;
begin
  if p_action is null or p_action not in ('request','verify','consume')
      or p_email is null or length(p_email)>254 or p_email<>lower(btrim(p_email))
      or p_mac is null or p_mac !~ '^[0-9a-f]{64}$'
      or (p_action='verify' and (p_grant_mac is null or p_grant_mac !~ '^[0-9a-f]{64}$'))
      or (p_action<>'verify' and p_grant_mac is not null) then
    return null;
  end if;
  -- Auth takes the user lock first when updating a password or email.
  select u.id,lower(u.email) into who,address
    from auth.users u
    where lower(u.email)=p_email and not coalesce(u.is_sso_user,false)
      and not coalesce(u.is_super_admin,false) and mushavo_internal.notice_customer(u.id)
      and not exists(select from auth.mfa_factors f where f.user_id=u.id and f.status='verified')
    for no key update of u;
  if not found then return null;end if;
  if p_action='request' then
    insert into mushavo_internal.password_challenges(user_id) values(who) on conflict do nothing;
  end if;
  select * into current_challenge from mushavo_internal.password_challenges where user_id=who for update;
  if not found then return null; end if;
  stamp:=clock_timestamp();
  if current_challenge.applying_until>stamp then return null;end if;
  if p_action='request' then
    if current_challenge.sent_at>stamp-interval '60 seconds' then return null;end if;
    if current_challenge.window_start is null or current_challenge.window_start<=stamp-interval '1 hour' then
      current_challenge.window_start:=stamp;
      current_challenge.requests:=0;
    end if;
    if current_challenge.requests>=5 then return null;end if;
    update mushavo_internal.password_challenges
       set sent_at=stamp, window_start=current_challenge.window_start,requests=current_challenge.requests+1,
           code_mac=p_mac,grant_mac=null,failures=0,expires_at=stamp+interval '10 minutes',applying_until=null
     where user_id=who;
    return jsonb_build_object('email',address);
  end if;
  if current_challenge.expires_at is null or current_challenge.expires_at<=stamp then return null; end if;
  if p_action='verify' then
    if current_challenge.code_mac is null or current_challenge.failures>=5 then return null;end if;
    if current_challenge.code_mac<>p_mac then
      -- Returning normally persists the failed attempt, even on attempt five.
      update mushavo_internal.password_challenges
        set failures=failures+1, code_mac=case when failures<4 then code_mac end
        where user_id=who;
      return null;
    end if;
    update mushavo_internal.password_challenges set code_mac=null,grant_mac=p_grant_mac,
        expires_at=least(expires_at,stamp+interval '5 minutes') where user_id=who;
    return jsonb_build_object('verified',true);
  end if;
  -- No retries after ambiguous Auth responses. The grant is spent before
  -- making the single password update and only authorizes this one identity.
  if current_challenge.grant_mac is distinct from p_mac then return null;end if;
  update mushavo_internal.password_challenges set grant_mac=null,expires_at=null,applying_until=stamp+interval '30 seconds'
    where user_id=who;
  return jsonb_build_object('id',who,'email',address);
end $$;

create function public.password_challenge(p_action text,p_email text,p_mac text,p_grant_mac text)
returns jsonb language sql security invoker set search_path=''
  return mushavo_internal.password_challenge(p_action,p_email,p_mac,p_grant_mac);
revoke all on function public.password_challenge(text,text,text,text),
  mushavo_internal.password_challenge(text,text,text,text) from public,anon,authenticated,service_role;
grant execute on function public.password_challenge(text,text,text,text),
  mushavo_internal.password_challenge(text,text,text,text) to service_role;

-- Changing the address, or replacing the password by any other supported
-- method, invalidates all outstanding recovery proofs. Keep the password
-- operation itself inside Supabase Auth. Its admin password update revokes
-- all refresh sessions. Do not write to Auth-managed tables here.
create function mushavo_internal.recovery_credentials_changed() returns trigger
language plpgsql security definer set search_path='' as $$
declare applying boolean;
begin
  select applying_until>clock_timestamp() into applying
    from mushavo_internal.password_challenges where user_id=new.id for update;
  if not found then return null;end if;
  if applying and (new.email is distinct from old.email or not mushavo_internal.notice_customer(new.id)
        or exists(select from auth.mfa_factors f where f.user_id=new.id and f.status='verified')) then
    raise insufficient_privilege using message='Account changed during password recovery.';
  end if;
  update mushavo_internal.password_challenges
    set code_mac=null,grant_mac=null,expires_at=null,applying_until=null,
        reset_at=case when applying then clock_timestamp() else reset_at end
    where user_id=new.id;
  return null;
end $$;
revoke all on function mushavo_internal.recovery_credentials_changed() from public,anon,authenticated,service_role;
create trigger customer_recovery_credentials after update of encrypted_password,email on auth.users
  for each row when (old.encrypted_password is distinct from new.encrypted_password or old.email is distinct from new.email)
  execute function mushavo_internal.recovery_credentials_changed();

-- A signed access JWT may outlive the revoked refresh session. Only users
-- who have completed this recovery need the extra live-session check.
create function mushavo_internal.require_recovered_session() returns void
language plpgsql stable security definer set search_path='' as $$
declare who uuid:=auth.uid(); cutoff timestamptz;
begin
  select reset_at into cutoff from mushavo_internal.password_challenges where user_id=who;
  if cutoff is not null and not exists (
    select from auth.sessions s where s.user_id=who and s.id::text=auth.jwt()->>'session_id'
      and s.created_at>=cutoff and (s.not_after is null or s.not_after>statement_timestamp())
  ) then
    raise sqlstate 'PT401' using message='Please sign in again.';
  end if;
end $$;
create function public.require_recovered_session() returns void language sql stable security invoker set search_path=''
  return mushavo_internal.require_recovered_session();
revoke all on function public.require_recovered_session(),mushavo_internal.require_recovered_session()
  from public,anon,authenticated,service_role;
grant execute on function public.require_recovered_session(),mushavo_internal.require_recovered_session() to authenticated;

do $patch$
declare
  src text:=pg_get_functiondef('public.check_app_request()'::regprocedure);
  marker constant text:='access_record:=public.app_access();';
begin
  if array_length(string_to_array(src,marker),1) is distinct from 2 then
    raise exception 'Review current access checks before applying recovery.';
  end if;
  execute replace(src,marker,'perform public.require_recovered_session(); '||marker);
end $patch$;
notify pgrst,'reload schema';
commit;

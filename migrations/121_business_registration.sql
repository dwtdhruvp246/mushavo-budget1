-- Phase 3. Registration records an entry preference, never a role, company,
-- invitation acceptance or paid term. Cutover remains an operator action in 120.
begin;

create table mushavo_internal.business_registration (
  user_id uuid primary key references mushavo_internal.identity_scope(user_id) on delete cascade,
  mode text not null check(mode in ('create','join')),
  price_id uuid references public.prices(id) on delete set null,
  check (mode='create' or price_id is null)
);
alter table mushavo_internal.business_registration enable row level security;
revoke all on mushavo_internal.business_registration
  from public,anon,authenticated,service_role,supabase_auth_admin;

-- Keep 012's deferred INSERT trigger and 078's agreement trigger ordering.
-- NEW is the immutable registration request. Read the final trusted flags
-- separately because Auth can finish assigning them later in this transaction.
create or replace function mushavo_internal.register_new_customer()
returns trigger language plpgsql security definer set search_path='' as $$
declare
  customer auth.users;
  requested text:=new.raw_user_meta_data->>'business_signup';
  selected text;
  offer uuid;
  enabled boolean;
  trusted_type text;
begin
  -- Follow the activation procedure's lock order. A signup either completes
  -- on the old policy or starts on the new one, never halfway through both.
  lock table public.users in row exclusive mode;
  select separated into strict enabled from mushavo_internal.account_policy where singleton for share;
  select u.* into customer from auth.users u
    where u.id=new.id and mushavo_internal.is_customer_signup(u)
      and not exists(select from public.staff s where s.user_id=u.id)
    for no key update;
  if not found then return null; end if;
  trusted_type:=customer.raw_app_meta_data->>'account_type';

  -- A client enabled too early must never turn a Business request into a
  -- Personal workspace while the database is still in compatibility mode.
  if not enabled and new.raw_user_meta_data ? 'business_signup' then
    raise invalid_parameter_value using message='Business registration is not available yet.';
  end if;
  if enabled and trusted_type is null and new.raw_user_meta_data ? 'business_signup' then
    if requested is null or requested not in ('create','join')
       or customer.raw_app_meta_data->>'provider' is distinct from 'email'
       or customer.invited_at is not null or customer.is_sso_user or customer.is_super_admin is true
       or lower(customer.email) is distinct from lower(new.email) then
      raise invalid_parameter_value using message='Choose a valid account registration option.';
    end if;
    if requested='create' then
      selected:=new.raw_user_meta_data->>'signup_price';
      select p.id into offer from public.prices p join public.billing_catalog c on c.plan=p.plan
        where p.plan='Business' and p.cycle='Annual' and p.active and p.amount>0 and c.available
          and (selected is null or p.id::text=selected)
        order by (p.currency=coalesce(new.raw_user_meta_data->>'currency','USD')) desc,
                 (p.currency='USD') desc,p.id limit 1 for share of p,c;
      if not found then raise exception 'Select an available annual Business plan.'; end if;
    end if;
    -- Join never queries an invitation or a price to decide admission. A
    -- person can register before an invitation exists or while sales are off.
    -- Only this initial registration may insert the server-defined binding.
    insert into mushavo_internal.identity_scope(user_id,account_type) values(customer.id,'business');
    insert into mushavo_internal.business_registration(user_id,mode,price_id)
      values(customer.id,requested,offer);
  elsif enabled and trusted_type='business' then
    -- Preserve trusted bootstrap, including a non-paying team account.
    -- bind_account reads the final Auth app metadata on the profile insert.
    null;
  else
    -- Preserve 048 for staged deployments. After cutover a Business price
    -- alone cannot turn a private signup into a Business login.
    selected:=case when enabled then new.raw_user_meta_data->>'signup_price'
                  else customer.raw_user_meta_data->>'signup_price' end;
    if selected is null then
      perform from public.billing_catalog c where c.plan='Free' and c.available for share;
    else
      perform from public.prices p join public.billing_catalog c on c.plan=p.plan
        where p.id::text=selected and p.active and c.available and (not enabled or p.plan<>'Business')
        for share of p,c;
    end if;
    if not found then raise exception 'Select an available plan before signing up.'; end if;
  end if;
  insert into public.users(user_id) values(customer.id) on conflict (user_id) do nothing;
  return null;
end $$;
revoke all on function mushavo_internal.register_new_customer()
  from public,anon,authenticated,service_role,supabase_auth_admin;

-- Return NULL for a missing, expired, revoked or wrong-account session.
-- A live but unconfirmed sign-in can see only the verification prompt.
create function mushavo_internal.business_confirmation()
returns boolean language sql stable security invoker set search_path='' as $$
  select u.email_confirmed_at is not null
    from auth.users u
    join public.users c on c.user_id=u.id
    join mushavo_internal.identity_scope a on a.user_id=u.id and a.account_type='business'
    join auth.sessions s on s.user_id=u.id and s.id::text=auth.jwt()->>'session_id'
    where u.id=auth.uid() and mushavo_internal.separated()
      and lower(u.email)=lower(auth.jwt()->>'email')
      and (s.not_after is null or s.not_after>statement_timestamp())
      and mushavo_internal.is_customer_signup(u) and u.is_super_admin is not true
      and not exists(select from public.staff t where t.user_id=u.id)
$$;
create function mushavo_internal.business_signup_session()
returns boolean language sql stable security invoker set search_path='' as $$
  select mushavo_internal.business_confirmation() is true
$$;
revoke all on function mushavo_internal.business_confirmation(),mushavo_internal.business_signup_session()
  from public,anon,authenticated,service_role,supabase_auth_admin;

-- Keep the verified-signup and independent mailbox proofs in 081. For a
-- separated Business identity, neither proof survives session revocation,
-- loss of confirmation, suspension of the login or loss of customer access.
-- Apply this to the existing bell, invitation decisions and membership reads.
do $guard$
declare
  src text:=pg_get_functiondef('mushavo_internal.invitation_access(boolean)'::regprocedure);
  marker text:='select auth.uid() is not null and (';
begin
  if array_length(string_to_array(src,marker),1)<>2 then raise exception 'Review invitation verification'; end if;
  execute replace(src,marker,$guarded$select auth.uid() is not null
    and (not mushavo_internal.separated() or not exists(
      select from mushavo_internal.identity_scope where user_id=auth.uid() and account_type='business'
    ) or mushavo_internal.business_signup_session()) and ($guarded$);
end $guard$;

-- 083 can also handle old unbound offers after independent mailbox proof.
-- Require a Business login for both accepting and declining one at cutover.
-- Preserve the workspace lock, seat checks, assigned role, owner cancellation,
-- Family behaviour and idempotent retries. No additional mutation RPCs.
do $guard$
declare
  src text:=pg_get_functiondef('public.accept_invite(uuid)'::regprocedure);
  marker text:='lower(i0.email)=lower(auth.jwt()->>''email'') and (';
  locked text:='lower(email)=lower(auth.jwt()->>''email'') and (';
begin
  if array_length(string_to_array(src,marker),1)<>2 or array_length(string_to_array(src,locked),1)<>2
    then raise exception 'Review invitation acceptance'; end if;
  src:=replace(src,marker,$condition$lower(i0.email)=lower(auth.jwt()->>'email')
    and (w0.kind<>'Business' or not mushavo_internal.separated() or mushavo_internal.business_signup_session()) and ($condition$);
  execute replace(src,locked,$condition$lower(email)=lower(auth.jwt()->>'email')
    and (w.kind<>'Business' or not mushavo_internal.separated() or mushavo_internal.business_signup_session()) and ($condition$);
  src:=pg_get_functiondef('public.manage_invite(uuid,text)'::regprocedure);
  if array_length(string_to_array(src,marker),1)<>2 then raise exception 'Review invitation decline'; end if;
  execute replace(src,marker,$condition$lower(i0.email)=lower(auth.jwt()->>'email')
    and (w.kind<>'Business' or not mushavo_internal.separated() or mushavo_internal.business_signup_session()) and ($condition$);
end $guard$;

create function mushavo_internal.business_onboarding()
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  who uuid:=auth.uid();
  confirmed boolean:=mushavo_internal.business_confirmation();
  verified boolean;
  preference mushavo_internal.business_registration;
  owns boolean;
  employed boolean;
  purchasing boolean;
  offer uuid;
  invitations jsonb:='[]';
begin
  if confirmed is null then raise insufficient_privilege using message='Sign in to your Business account.'; end if;
  select * into preference from mushavo_internal.business_registration where user_id=who;
  verified:=confirmed and mushavo_internal.invitation_access(true);
  if confirmed then
    select exists(select from public.workspaces where kind='Business' and owner_id=who),
      exists(select from public.members m join public.workspaces w on w.id=m.workspace_id
        where m.user_id=who and w.kind='Business'),
      exists(select from public.invoices i where i.user_id=who and i.plan='Business'
        and i.purchase_type='new' and i.status='In review') into owns,employed,purchasing;
    if not employed and not purchasing then
      select p.id into offer from public.prices p join public.billing_catalog c on c.plan=p.plan
        where p.plan='Business' and p.cycle='Annual' and p.active and p.amount>0 and c.available
        order by (p.id=preference.price_id) desc nulls last,(p.currency='USD') desc,p.id limit 1;
    end if;
    if verified then
      -- Use the existing verified inbox projection. Do not expose other email
      -- addresses, roster details or any company content before acceptance.
      select coalesce(jsonb_agg(jsonb_build_object(
        'id',v->'id','workspace_id',v->'workspace_id','workspace_name',v->'workspace_name',
        'role',v->'role','created_at',v->'created_at',
        'can_accept',not owns and not employed and not purchasing and (v->>'can_accept')::boolean)
        order by seq),'[]'::jsonb) into invitations
        from jsonb_array_elements(public.family_notifications()) with ordinality notices(v,seq)
        where v->>'kind'='Business' and v->>'status'='Pending';
    end if;
  end if;
  return jsonb_build_object('mode',coalesce(preference.mode,case when owns then 'create' else 'join' end),
    'email_confirmed',confirmed,'mailbox_verified',verified,'can_create',offer is not null,'invitations',invitations)
    ||case when offer is not null then jsonb_build_object('price_id',offer) else '{}'::jsonb end;
end $$;
create function public.business_onboarding() returns jsonb
language sql stable security invoker set search_path='' return mushavo_internal.business_onboarding();
revoke all on function public.business_onboarding(),mushavo_internal.business_onboarding()
  from public,anon,authenticated,service_role,supabase_auth_admin;
grant execute on function public.business_onboarding(),mushavo_internal.business_onboarding() to authenticated;
notify pgrst,'reload schema';
commit;

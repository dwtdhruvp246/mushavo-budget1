-- A public signup creates a customer account. Only a separate staff assignment grants staff access.
-- Auth may apply trusted admin metadata after inserting the identity, in the same transaction.
create function mushavo_internal.is_customer_signup(identity_row auth.users)
returns boolean language sql stable security invoker set search_path = '' as $$
  select nullif(btrim(identity_row.email), '') is not null
    and identity_row.deleted_at is null
    and not coalesce(identity_row.is_anonymous, false)
    and (identity_row.banned_until is null or identity_row.banned_until <= now())
    and (identity_row.raw_app_meta_data->'staff_only') is distinct from 'true'::jsonb;
$$;
revoke all on function mushavo_internal.is_customer_signup(auth.users) from public, anon, authenticated;

create function mushavo_internal.register_new_customer()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.users(user_id)
    select u.id from auth.users u
    where u.id = new.id and mushavo_internal.is_customer_signup(u)
      and not exists (select from public.staff s where s.user_id = u.id)
    on conflict (user_id) do nothing;
  return null;
end;
$$;
revoke all on function mushavo_internal.register_new_customer() from public, anon, authenticated;
create constraint trigger register_new_customer after insert on auth.users
  deferrable initially deferred for each row execute function mushavo_internal.register_new_customer();

-- Under the previous gate, waiting signups had never signed in and never received a Personal
-- workspace. Removing customer access retained that workspace. Preserve those revocations,
-- former staff who previously signed in, existing staff-only accounts and saved preferences.
insert into public.users(user_id)
  select u.id from auth.users u
  where mushavo_internal.is_customer_signup(u) and u.last_sign_in_at is null
    and not exists (select from public.users c where c.user_id = u.id)
    and not exists (select from public.staff s where s.user_id = u.id)
    and not exists (select from public.workspaces w where w.owner_id = u.id and w.kind = 'Personal')
  on conflict (user_id) do nothing;

-- Keep the configured Auth hook and live row checks for accounts whose access is revoked.
create or replace function public.mushavo_access_token_hook(event jsonb)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare
  subject uuid := (event->>'user_id')::uuid;
begin
  if exists (select from public.staff where user_id = subject)
     or exists (select from public.users where user_id = subject) then
    return jsonb_build_object('claims', event->'claims');
  end if;
  return jsonb_build_object('error', jsonb_build_object(
    'http_code', 403, 'message', 'Access to this account is unavailable.'));
end;
$$;

create or replace function public.check_app_request()
returns void language plpgsql stable security invoker set search_path = '' as $$
declare
  access_record jsonb;
  endpoint text;
begin
  if current_user <> 'authenticated' then return; end if;
  access_record := public.app_access();
  if (access_record->>'customer')::boolean then return; end if;
  if access_record->>'staff_role' is null then
    raise sqlstate 'PT403' using message = 'Access to this account is unavailable.';
  end if;
  endpoint := trim(both '/' from coalesce(current_setting('request.path', true), ''));
  if endpoint not in ('rpc/app_access', 'staff', 'prices', 'enquiries', 'tickets', 'ticket_messages',
                      'invoices', 'rpc/platform_directory', 'rpc/staff_grant', 'rpc/review_invoice',
                      'rpc/customer_access_directory') then
    raise sqlstate 'PT403' using message = 'This account has staff access. Open the staff console.';
  end if;
end;
$$;

-- Keep the directory response shape compatible with older staff-console builds.
create or replace function public.customer_access_directory()
returns table(user_id uuid, email text, approved boolean, confirmed boolean)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (select from public.staff s where s.user_id = auth.uid() and s.role = 'Super Admin') then
    raise insufficient_privilege using message = 'Super Admin access required.';
  end if;
  return query
    select u.id, u.email::text, true, u.email_confirmed_at is not null
    from public.users c join auth.users u on u.id = c.user_id
    where u.deleted_at is null and u.email is not null
    order by u.email, u.id;
end;
$$;

drop function public.approve_customer(uuid);
notify pgrst, 'reload schema';

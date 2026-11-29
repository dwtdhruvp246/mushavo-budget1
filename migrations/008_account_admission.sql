-- An Auth identity and an approved customer or staff account have different lifecycles.
create table public.users (
  user_id uuid primary key references auth.users(id) on delete cascade
);
alter table public.users enable row level security;
revoke all on public.users from public, anon, authenticated;
grant select on public.users to authenticated;
grant select, insert, delete on public.users to service_role;
create policy read_own_approval on public.users for select to authenticated
  using (user_id = (select auth.uid()));

drop trigger new_account on auth.users;
drop function public.new_personal();
create function mushavo_internal.provision_customer_workspace()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.workspaces(owner_id, name, currency)
    select u.id, 'Personal workspace',
      case when u.raw_user_meta_data->>'currency' = 'USD' then 'USD' else 'ZAR' end
    from auth.users u where u.id = new.user_id
    on conflict (owner_id, kind) do nothing;
  return new;
end;
$$;
revoke all on function mushavo_internal.provision_customer_workspace() from public, anon, authenticated;
create trigger approved_customer after insert on public.users
  for each row execute function mushavo_internal.provision_customer_workspace();

-- The Auth service reads only the identity columns it needs before issuing or refreshing a token.
grant usage on schema public to supabase_auth_admin;
grant select (user_id) on public.users, public.staff to supabase_auth_admin;
create policy auth_customer_admission on public.users for select to supabase_auth_admin using (true);
create policy auth_staff_admission on public.staff for select to supabase_auth_admin using (true);

create function public.mushavo_access_token_hook(event jsonb)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare
  subject uuid := (event->>'user_id')::uuid;
begin
  if exists (select 1 from public.staff where user_id = subject)
     or exists (select 1 from public.users where user_id = subject) then
    return jsonb_build_object('claims', event->'claims');
  end if;
  return jsonb_build_object('error', jsonb_build_object(
    'http_code', 403, 'message', 'Your account is waiting for access approval.'));
end;
$$;
revoke all on function public.mushavo_access_token_hook(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.mushavo_access_token_hook(jsonb) to supabase_auth_admin;

create function public.app_access()
returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'staff_role', (select role from public.staff where user_id = (select auth.uid())),
    'customer', exists (select 1 from public.users where user_id = (select auth.uid()))
  );
$$;
revoke all on function public.app_access() from public, anon;
grant execute on function public.app_access() to authenticated;

-- Recheck live assignments for existing bearer sessions, including privileged RPC calls.
create function public.check_app_request()
returns void language plpgsql stable security invoker set search_path = '' as $$
declare
  access_record jsonb;
  endpoint text;
begin
  if current_user <> 'authenticated' then return; end if;
  access_record := public.app_access();
  if (access_record->>'customer')::boolean then return; end if;
  if access_record->>'staff_role' is null then
    raise sqlstate 'PT403' using message = 'Your account is waiting for access approval.';
  end if;
  endpoint := trim(both '/' from coalesce(current_setting('request.path', true), ''));
  if endpoint not in ('rpc/app_access', 'staff', 'prices', 'enquiries', 'tickets', 'ticket_messages',
                      'invoices', 'rpc/platform_directory', 'rpc/staff_grant', 'rpc/review_invoice',
                      'rpc/customer_access_directory', 'rpc/approve_customer') then
    raise sqlstate 'PT403' using message = 'This account has staff access. Open the staff console.';
  end if;
end;
$$;
revoke all on function public.check_app_request() from public;
grant execute on function public.check_app_request() to anon, authenticated, service_role;
alter role authenticator set pgrst.db_pre_request = 'public.check_app_request';

-- Require customer approval when financial rows are read through RLS.
do $$
declare relation_name text;
begin
  foreach relation_name in array array['workspaces','bills','payments','movements','accounts','members','invites','requests','budgets'] loop
    execute format(
      'create policy customer_approval on public.%I as restrictive to authenticated
       using (exists (select 1 from public.users where user_id = (select auth.uid())))
       with check (exists (select 1 from public.users where user_id = (select auth.uid())))', relation_name);
  end loop;
end;
$$;

-- Storage does not run PostgREST's pre-request hook. Require customer approval at the object boundary.
create policy approved_payment_proof on storage.objects as restrictive to authenticated
  using (bucket_id <> 'payment-proofs' or exists (select 1 from public.users where user_id = (select auth.uid())))
  with check (bucket_id <> 'payment-proofs' or exists (select 1 from public.users where user_id = (select auth.uid())));

create function public.customer_access_directory()
returns table(user_id uuid, email text, approved boolean, confirmed boolean)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.staff s where s.user_id = auth.uid() and s.role = 'Super Admin') then
    raise insufficient_privilege using message = 'Super Admin access required.';
  end if;
  return query
    select u.id, u.email::text, c.user_id is not null, u.email_confirmed_at is not null
    from auth.users u left join public.users c on c.user_id = u.id
    where u.deleted_at is null and u.email is not null
      and (c.user_id is not null or not exists (select 1 from public.staff s where s.user_id = u.id))
    order by c.user_id is not null, u.created_at, u.id;
end;
$$;

create function public.approve_customer(p_user_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.staff s where s.user_id = auth.uid() and s.role = 'Super Admin') then
    raise insufficient_privilege using message = 'Super Admin access required.';
  end if;
  if not exists (select 1 from auth.users u where u.id = p_user_id and u.deleted_at is null and u.email is not null)
     or exists (select 1 from public.staff s where s.user_id = p_user_id) then
    raise exception 'This identity is unavailable for customer approval.';
  end if;
  insert into public.users(user_id) values (p_user_id) on conflict (user_id) do nothing;
end;
$$;
revoke all on function public.customer_access_directory(), public.approve_customer(uuid) from public, anon;
grant execute on function public.customer_access_directory(), public.approve_customer(uuid) to authenticated;
notify pgrst, 'reload config';
notify pgrst, 'reload schema';

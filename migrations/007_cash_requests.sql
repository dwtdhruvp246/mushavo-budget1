create schema if not exists mushavo_internal;
revoke all on schema mushavo_internal from public, anon, authenticated;

create table mushavo_internal.cash_requests (
  actor_id uuid not null references auth.users(id) on delete cascade,
  request_id uuid not null,
  fingerprint bytea not null,
  primary key (actor_id, request_id)
);
alter table mushavo_internal.cash_requests enable row level security;
revoke all on mushavo_internal.cash_requests from public, anon, authenticated;

create function public.cash_entry_once(
  p_request_id uuid, p_account uuid, p_kind text, p_amount numeric, p_date date,
  p_label text, p_payment uuid, p_target uuid, p_received numeric
) returns void language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  submitted bytea;
  original bytea;
begin
  if actor is null or p_request_id is null then
    raise exception 'Sign in and provide a request identifier.';
  end if;
  if not exists (
    select 1 from public.accounts a join public.workspaces w on w.id = a.workspace_id
    where a.id = p_account and w.kind = 'Personal' and w.owner_id = actor
  ) then
    raise exception 'Cashbook account unavailable.';
  end if;

  submitted := sha256(convert_to(jsonb_build_array(
    p_account, p_kind, trim_scale(p_amount), p_date, p_label, p_payment,
    p_target, trim_scale(p_received)
  )::text, 'UTF8'));
  -- The unique key serializes concurrent retries. A rejected ledger write also rolls back the key.
  insert into mushavo_internal.cash_requests(actor_id, request_id, fingerprint)
    values (actor, p_request_id, submitted)
    on conflict (actor_id, request_id) do nothing;
  if not found then
    select fingerprint into strict original from mushavo_internal.cash_requests
      where actor_id = actor and request_id = p_request_id;
    if original <> submitted then
      raise exception 'This request identifier was already used for a different movement.';
    end if;
    return;
  end if;

  perform public.cash_entry(p_account, p_kind, p_amount, p_date, p_label, p_payment, p_target, p_received);
end;
$$;
revoke all on function public.cash_entry_once(uuid,uuid,text,numeric,date,text,uuid,uuid,numeric) from public, anon, authenticated;
grant execute on function public.cash_entry_once(uuid,uuid,text,numeric,date,text,uuid,uuid,numeric) to authenticated;

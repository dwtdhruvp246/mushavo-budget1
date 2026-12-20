begin;

-- A stable default gives every existing Personal workspace the same launch
-- deadline, including those with no creation date. New ones start on creation.
-- Only Personal rows use this field. It survives renewal, membership changes
-- and data-only restores. Client UPDATE grants cover currency preferences only.
alter table public.workspaces add column cashbook_trial_ends_at timestamptz
  not null default (statement_timestamp() + interval '720 hours');

create function public.cashbook_access(p_workspace uuid)
returns jsonb language plpgsql stable security invoker set search_path='' set timezone='UTC' as $$
declare
  actor uuid := auth.uid();
  instant timestamptz := statement_timestamp();
  home public.workspaces;
  reason text;
begin
  select * into home from public.workspaces w
    where w.id=p_workspace and w.kind='Personal' and w.owner_id=actor
      and exists(select from public.users u where u.user_id=actor);
  if not found then raise insufficient_privilege using message='Personal Cashbook unavailable.'; end if;

  -- Check current membership even when called from a privileged accounting
  -- function. A pending invitation or an unverified mailbox grants nothing.
  -- Viewer membership unlocks the private ledger only, never Family writes.
  if home.suspended then reason:='suspended';
  elsif home.plan='Personal' and home.paid_through>instant then reason:='personal';
  elsif exists(
    select from public.workspaces f
    where f.kind='Family' and not f.suspended and f.paid_through>instant
      and (f.owner_id=actor or f.id in (select m.workspace_id from public.members m where m.user_id=actor))
      and public.member_role(f.id) is not null
  ) then reason:='family';
  elsif home.cashbook_trial_ends_at>instant then reason:='trial';
  else reason:='expired';
  end if;

  return jsonb_build_object('allowed',reason in ('personal','family','trial'),'reason',reason,
    'expires_at',home.cashbook_trial_ends_at,'server_time',instant,
    'days_left',greatest(0,ceil(extract(epoch from home.cashbook_trial_ends_at-instant)/86400)::integer));
end $$;
revoke all on function public.cashbook_access(uuid) from public,anon,authenticated,service_role;
grant execute on function public.cashbook_access(uuid) to authenticated;

-- Enforce at the write boundary so older account inserts, legacy cash_entry,
-- transfers, statement imports and the combined payment command all agree.
-- An expired account retains its history and ordinary workspace permissions.
create function mushavo_internal.guard_cashbook_change()
returns trigger language plpgsql security definer set search_path='' as $$
declare
  home_id uuid;
  access_state jsonb;
begin
  if tg_table_name='statement_lines' then
    select i.workspace_id into strict home_id from public.statement_imports i where i.id=new.batch_id;
  else
    home_id:=new.workspace_id;
  end if;
  if tg_table_name='movements' then
    -- A payment deleted with its source workspace triggers ON DELETE SET NULL.
    -- Preserve the private debit and its snapshot even if its owner's plan
    -- has expired or their Personal workspace is suspended. Trigger 059
    -- increments the revision when the link changes.
    if tg_op='UPDATE' and pg_trigger_depth()>1 then
      if old.payment_id is not null and new.payment_id is null
        and (to_jsonb(old)-'payment_id'-'edit_revision')=(to_jsonb(new)-'payment_id'-'edit_revision')
        and not exists(select from public.payments p where p.id=old.payment_id)
        then return new; end if;
    end if;
    -- Keep the row lock and writability check from migration 015.
    perform from public.workspaces where id=home_id for share;
    if not mushavo_internal.workspace_writable(home_id) then raise exception 'Workspace is read-only'; end if;
    -- Legacy submissions and statement imports must respect the same
    -- opening-balance decisions as the payment picker.
    if new.payment_id is not null and new.reversal is null and
       (tg_op='INSERT' or new.payment_id is distinct from old.payment_id) and
       exists(select from public.payment_cash_treatments where payment_id=new.payment_id) then
      raise exception 'This payment is already accounted for.';
    end if;
  end if;
  -- Maintenance and fixture loads can run outside an end-user session.
  if auth.uid() is null and current_setting('role') not in ('anon','authenticated') then return new; end if;
  access_state:=public.cashbook_access(home_id);
  if (access_state->>'allowed')::boolean is not true then
    raise insufficient_privilege using message='Cashbook is read-only. Check your subscription or Family access.';
  end if;
  return new;
end $$;
revoke all on function mushavo_internal.guard_cashbook_change() from public,anon,authenticated,service_role;

create trigger require_cashbook_access before insert or update on public.accounts
  for each row execute function mushavo_internal.guard_cashbook_change();
drop trigger enforce_workspace_access on public.movements;
create trigger enforce_workspace_access before insert or update on public.movements
  for each row execute function mushavo_internal.guard_cashbook_change();
-- A staged statement may predate expiry. Cover decisions, including matches
-- without new movements, without impeding automatic reconciliation flags.
create trigger require_cashbook_access before insert or update of state on public.statement_imports
  for each row execute function mushavo_internal.guard_cashbook_change();
create trigger require_cashbook_access before update of decision on public.statement_lines
  for each row execute function mushavo_internal.guard_cashbook_change();

notify pgrst,'reload schema';
commit;

begin;

-- Reports has its own launch date. Leave existing Cashbook trials, payment
-- records, billing terms and the permissions of shared workspaces untouched.
alter table public.workspaces add column reports_trial_ends_at timestamptz;

-- One common start for existing Free customers, including imported budgets
-- with no created_at. A lapsed subscription must never generate a second trial.
update public.workspaces w
   set reports_trial_ends_at=statement_timestamp()+interval '720 hours'
 where w.kind='Personal' and w.plan='Free' and w.owner_id is not null
   and w.paid_through is null and w.term_started_at is null
   and not exists(select from mushavo_internal.billing_history h
                   where h.workspace_id=w.id and h.plan='Personal');

-- The original signup creates exactly one Personal workspace. Subsequent
-- changes cannot start a trial, even if a paid account returns to Free.
create function mushavo_internal.reports_trial_lifecycle() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  if new.kind<>'Personal' or new.plan<>'Free' or new.paid_through is not null
     or new.term_started_at is not null then
    new.reports_trial_ends_at:=null;
  elsif tg_op='INSERT' then
    new.reports_trial_ends_at:=statement_timestamp()+interval '720 hours';
  end if;
  return new;
end $$;
revoke all on function mushavo_internal.reports_trial_lifecycle() from public,anon,authenticated,service_role;
create trigger reports_trial_lifecycle before insert or update of kind,plan,paid_through,term_started_at
  on public.workspaces for each row execute function mushavo_internal.reports_trial_lifecycle();

-- This action controls the private Reports page including exports. It does
-- not grant access to anyone else's records, or gate Dashboard / Payments.
create function public.reports_access(p_workspace uuid)
returns jsonb language plpgsql stable security invoker set search_path='' set timezone='UTC' as $$
declare
  actor uuid:=auth.uid();
  instant timestamptz:=statement_timestamp();
  home public.workspaces;
  reason text;
  deadline timestamptz;
begin
  select * into home from public.workspaces w
    where w.id=p_workspace and w.kind='Personal' and w.owner_id=actor
      and exists(select from public.users u where u.user_id=actor);
  if not found then raise insufficient_privilege using message='Personal Reports unavailable.'; end if;

  if home.plan='Personal' then deadline:=home.paid_through;
  elsif home.plan='Free' and home.paid_through is null and home.term_started_at is null then
    deadline:=home.reports_trial_ends_at;
  end if;

  if home.suspended then reason:='suspended';
  elsif deadline is null or deadline<=instant then reason:='expired';
  elsif home.plan='Personal' then reason:='personal';
  else reason:='trial';
  end if;

  return jsonb_build_object('allowed',reason in ('trial','personal'),'reason',reason,
    'expires_at',deadline,'server_time',instant,
    'days_left',case when reason in ('trial','personal')
      then ceil(extract(epoch from deadline-instant)/86400)::integer else 0 end);
end $$;
revoke all on function public.reports_access(uuid) from public,anon,authenticated,service_role;
grant execute on function public.reports_access(uuid) to authenticated;
notify pgrst,'reload schema';
commit;

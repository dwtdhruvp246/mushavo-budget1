begin;

-- One bounded set of Zimbabwe calendar dates per customer. The existing
-- customer FK cascades on removal. Never infer dates from sign-ins or old visits.
alter table mushavo_internal.customer_usage
  add column active_days date[] not null default '{}',
  add constraint customer_usage_month check (cardinality(active_days)<=30);

-- Use the first confirmed receipt covering this disclosure. Future notice
-- revisions retain that start date. Older signup markers cannot enable it.
create function mushavo_internal.usage_since(subject uuid) returns date
language sql stable security invoker set search_path='' as $$
  select (min(greatest(a.accepted_at,a.signup_confirmed_at)) at time zone 'Africa/Harare')::date
  from mushavo_internal.policy_acceptances a
  where a.user_id=subject and a.privacy_version >= '2026-12-26.1';
$$;
revoke all on function mushavo_internal.usage_since(uuid) from public,anon,authenticated,service_role;

-- Drop expired dates even for dormant accounts. Both read and write paths
-- also enforce the cutoff independently of the maintenance job.
create function mushavo_internal.prune_usage_days() returns void
language sql volatile security invoker set search_path='' as $$
  update mushavo_internal.customer_usage c
  set active_days=array(select d from unnest(c.active_days) d
    where d>=(statement_timestamp() at time zone 'Africa/Harare')::date-29 order by d)
  where c.active_days[1]<(statement_timestamp() at time zone 'Africa/Harare')::date-29;
$$;
revoke all on function mushavo_internal.prune_usage_days() from public,anon,authenticated,service_role;
-- Hosted pg_cron uses UTC. The isolated recovery stack can run without cron.
do $schedule$
begin
  if exists(select from pg_catalog.pg_extension where extname='pg_cron') then
    perform cron.schedule('mushavo-usage-retention','0 22 * * *',
      'select mushavo_internal.prune_usage_days()');
  end if;
end $schedule$;

CREATE OR REPLACE FUNCTION public.record_workspace_visit(p_workspace uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  subject uuid := auth.uid();
  visited timestamptz := statement_timestamp();
  visit_day date := (visited at time zone 'Africa/Harare')::date;
  days date[] := '{}';
begin
  if subject is null or public.member_role(p_workspace) is null then
    raise insufficient_privilege using message='Workspace access required.';
  end if;
  if mushavo_internal.usage_since(subject)<=visit_day then days:=array[visit_day]; end if;

  insert into mushavo_internal.workspace_usage as w (workspace_id,last_used_at) values (p_workspace,visited)
    on conflict (workspace_id) do update set last_used_at=excluded.last_used_at
    where w.last_used_at <= visited - interval '1 minute'
       or (w.last_used_at at time zone 'Africa/Harare')::date < visit_day;
  insert into mushavo_internal.customer_usage as c (user_id,last_used_at,active_days)
    values (subject,visited,days)
    on conflict (user_id) do update set last_used_at=visited,
      active_days=case when days <@ c.active_days then c.active_days
        else array(select d from unnest(c.active_days) d where d between visit_day-29 and visit_day-1 order by d) || days end
    where c.last_used_at<=visited and (
      c.last_used_at <= visited - interval '1 minute'
      or (c.last_used_at at time zone 'Africa/Harare')::date < visit_day
      or not (days <@ c.active_days));
end $function$;

CREATE OR REPLACE FUNCTION public.staff_directory_detail(p_kind text, p_id uuid, p_offset integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  access_state jsonb := public.app_access();
  response jsonb := jsonb_build_object('role',access_state->'staff_role','customer',access_state->'customer',
    'record',null,'invoices','[]'::jsonb,'invoice_total',0);
  detail jsonb;
  history_page jsonb;
  history_total bigint;
  today date := (statement_timestamp() at time zone 'Africa/Harare')::date;
  since_day date;
begin
  if access_state->>'staff_role' is distinct from 'Super Admin' then return response; end if;
  if p_kind='workspace' then
    select jsonb_build_object(
      'id',w.id,'name',w.name,'kind',w.kind,'plan',w.plan,'currency',w.currency,
      'created_at',w.created_at,'last_used_at',activity.last_used_at,
      'owner_id',owner.id,'owner_email',owner.email,
      'owner_profile_available',owner.deleted_at is null and owner.email is not null
        and exists(select from public.users c where c.user_id=owner.id),
      'owner_name',coalesce(nullif(trim(owner.raw_user_meta_data->>'full_name'),''),nullif(trim(owner.raw_user_meta_data->>'name'),'')),
      'status',case when w.suspended then 'Suspended'
        when w.paid_through<=now() or (w.kind<>'Personal' and w.paid_through is null) then 'Expired' else 'Active' end,
      'paid_through',w.paid_through,
      'billing_cycle',case when w.next_seats_at<=now() then w.next_cycle else w.billing_cycle end,
      'billing_currency',case when w.next_seats_at<=now() then w.next_currency else w.billing_currency end,
      'seats',case when w.kind='Personal' then 1 else mushavo_internal.effective_workspace_seats(w.id) end,
      'member_count',jsonb_array_length(roster.people),'members',roster.people
    ) into detail
    from public.workspaces w join auth.users owner on owner.id=w.owner_id
    left join mushavo_internal.workspace_usage activity on activity.workspace_id=w.id
    cross join lateral (
      select jsonb_agg(jsonb_build_object('id',u.id,'email',u.email,
        'name',coalesce(nullif(trim(u.raw_user_meta_data->>'full_name'),''),nullif(trim(u.raw_user_meta_data->>'name'),'')),
        'role',m.role,'joined_at',m.joined_at,'profile_available',u.deleted_at is null and u.email is not null
          and exists(select from public.users c where c.user_id=u.id)) order by (m.role='Owner') desc,lower(u.email),u.id) as people
      from (
        select w.owner_id as user_id,'Owner'::text as role,w.created_at as joined_at
        union all
        select user_id,role,joined_at from public.members where workspace_id=w.id and user_id<>w.owner_id
      ) m join auth.users u on u.id=m.user_id
    ) roster where w.id=p_id;
  elsif p_kind='user' then
    since_day:=mushavo_internal.usage_since(p_id);
    select jsonb_build_object(
      'id',u.id,'email',u.email,
      'name',coalesce(nullif(trim(u.raw_user_meta_data->>'full_name'),''),nullif(trim(u.raw_user_meta_data->>'name'),'')),
      'joined_at',u.created_at,'last_sign_in_at',u.last_sign_in_at,'last_used_at',activity.last_used_at,
      'activity',case when since_day is not null then (
        select jsonb_build_object('since',since_day,'today',today,
          'days_7',count(distinct d) filter (where d>=today-6),'days_30',count(distinct d))
        from unnest(activity.active_days) d where d between greatest(today-29,since_day) and today
      ) end,
      'confirmed',u.email_confirmed_at is not null,'workspaces',membership.spaces,'workspace_count',jsonb_array_length(membership.spaces)
    ) into detail
    from public.users c join auth.users u on u.id=c.user_id
    left join mushavo_internal.customer_usage activity on activity.user_id=c.user_id
    cross join lateral (
      select coalesce(jsonb_agg(to_jsonb(s) order by (s.role='Owner') desc,lower(s.name),s.id),'[]'::jsonb) as spaces
      from (
        select w.id,w.name,w.kind,w.plan,'Owner'::text as role,w.created_at as joined_at
          from public.workspaces w where w.owner_id=u.id
        union all
        select w.id,w.name,w.kind,w.plan,m.role,m.joined_at
          from public.members m join public.workspaces w on w.id=m.workspace_id
          where m.user_id=u.id and w.owner_id<>u.id
      ) s
    ) membership where c.user_id=p_id and u.deleted_at is null and u.email is not null;
  end if;
  if detail is null then return response; end if;

  -- A Personal workspace can initiate a purchase for a new shared workspace.
  -- Once provisioned, an invoice belongs to its billed workspace. Account
  -- history follows the actual invoice account, independent of memberships.
  with related as not materialized (
    select i.id,i.plan,i.cycle,i.currency,i.amount::text,i.status,i.reference,i.created_at,i.payment_date,
      i.workspace_id,i.source_workspace_id,i.workspace_name,
      case when p_kind='workspace' then
        case when i.workspace_id=p_id then 'Billed workspace' else 'Requested from this workspace' end
      end as relation
    from public.invoices i
    where (p_kind='user' and i.user_id=p_id)
      or (p_kind='workspace' and (i.workspace_id=p_id or (i.workspace_id is null and i.source_workspace_id=p_id)))
  ), page as (
    select * from related order by created_at desc nulls last,id desc limit 20 offset greatest(0,coalesce(p_offset,0))
  )
  select (select count(*) from related),
    coalesce(jsonb_agg(to_jsonb(page) order by created_at desc nulls last,id desc),'[]'::jsonb)
    into history_total,history_page from page;

  return response || jsonb_build_object('record',detail,'invoices',history_page,'invoice_total',history_total);
end $function$;

notify pgrst,'reload schema';
commit;

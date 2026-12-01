begin;

-- Older workspaces have no creation timestamp. A "new" billing-history event
-- is written in the transaction that creates the workspace and approves its invoice.
alter table public.workspaces add column created_at timestamptz;
alter table public.workspaces alter column created_at set default now();
update public.workspaces w set created_at = created.at
from (
  select h.workspace_id,min(i.reviewed_at) as at
  from mushavo_internal.billing_history h
  join public.invoices i on i.id=h.invoice_id
  where h.purchase_type='new' and i.status='Approved' and i.reviewed_at is not null
  group by h.workspace_id
) created where w.id=created.workspace_id;

-- Keep only the latest usage timestamp per workspace and per customer. No
-- browsing history or per-person trail through multiple workspaces is retained.
create table mushavo_internal.workspace_usage (
  workspace_id uuid primary key references public.workspaces(id) on delete cascade,
  last_used_at timestamptz not null
);
create table mushavo_internal.customer_usage (
  user_id uuid primary key references public.users(user_id) on delete cascade,
  last_used_at timestamptz not null
);
alter table mushavo_internal.workspace_usage enable row level security;
alter table mushavo_internal.customer_usage enable row level security;
revoke all on mushavo_internal.workspace_usage,mushavo_internal.customer_usage from public,anon,authenticated;

create function public.record_workspace_visit(p_workspace uuid) returns void
language plpgsql security definer set search_path='' as $$
declare
  subject uuid := auth.uid();
  visited timestamptz := statement_timestamp();
begin
  -- Includes live customer access, current membership, and invitation mailbox checks.
  if subject is null or public.member_role(p_workspace) is null then
    raise insufficient_privilege using message='Workspace access required.';
  end if;
  insert into mushavo_internal.workspace_usage as w (workspace_id,last_used_at) values (p_workspace,visited)
    on conflict (workspace_id) do update set last_used_at=excluded.last_used_at
    where w.last_used_at <= excluded.last_used_at - interval '5 minutes';
  insert into mushavo_internal.customer_usage as c (user_id,last_used_at) values (subject,visited)
    on conflict (user_id) do update set last_used_at=excluded.last_used_at
    where c.last_used_at <= excluded.last_used_at - interval '5 minutes';
end $$;

create index members_by_user_workspace on public.members(user_id,workspace_id);
create index invoices_by_customer_recent on public.invoices(user_id,created_at desc,id desc);

create function public.staff_directory_detail(p_kind text,p_id uuid,p_offset integer default 0) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  access_state jsonb := public.app_access();
  response jsonb := jsonb_build_object('role',access_state->'staff_role','customer',access_state->'customer',
    'record',null,'invoices','[]'::jsonb,'invoice_total',0);
  detail jsonb;
  history_page jsonb;
  history_total bigint;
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
    select jsonb_build_object(
      'id',u.id,'email',u.email,
      'name',coalesce(nullif(trim(u.raw_user_meta_data->>'full_name'),''),nullif(trim(u.raw_user_meta_data->>'name'),'')),
      'joined_at',u.created_at,'last_sign_in_at',u.last_sign_in_at,'last_used_at',activity.last_used_at,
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
end $$;

revoke all on function public.record_workspace_visit(uuid),public.staff_directory_detail(text,uuid,integer) from public,anon,authenticated;
grant execute on function public.record_workspace_visit(uuid),public.staff_directory_detail(text,uuid,integer) to authenticated;
notify pgrst,'reload schema';
commit;

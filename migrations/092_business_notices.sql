begin;

-- No historical delivery on installation. The inbox and payment records
-- have separate lifecycles. A read receipt never changes a financial row.
create table mushavo_internal.business_notice_install (
  singleton boolean primary key default true check(singleton),
  launched timestamptz not null default now()
);
insert into mushavo_internal.business_notice_install default values;
create table mushavo_internal.business_notice_routing (
  workspace_id uuid primary key references public.workspaces on delete cascade,
  mode text not null default 'primary' check(mode in ('primary','all')),
  primary_reviewer uuid references auth.users on delete set null,
  bill_handler uuid references auth.users on delete set null
);
create table mushavo_internal.business_notice_preferences (
  workspace_id uuid references public.workspaces on delete cascade,
  recipient uuid references auth.users on delete cascade,
  push boolean not null default false, email boolean not null default true,
  decisions boolean not null default false, digest boolean not null default false,
  enabled_from timestamptz not null default now(),
  primary key(workspace_id,recipient)
);
create table mushavo_internal.business_invitation_settings (
  recipient uuid primary key references auth.users on delete cascade,
  invite_push boolean not null default false
);
create table mushavo_internal.business_notices (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces on delete cascade,
  recipient uuid not null references auth.users on delete cascade,
  event_key text not null, kind text not null,
  title text not null, body text not null,
  action boolean not null, tab text not null, ref text not null default '',
  active boolean not null default true, read_at timestamptz,
  push boolean not null default false, mail boolean not null default false,
  version text not null default '', created_at timestamptz not null default now(),
  send_after timestamptz not null default now(),
  touched_at timestamptz not null default clock_timestamp(),
  unique(workspace_id,recipient,event_key)
);
create index business_inbox_recipient on mushavo_internal.business_notices(recipient,workspace_id,created_at desc) where active;
create index business_inbox_send on mushavo_internal.business_notices(send_after) where active and (push or mail);
alter table mushavo_internal.business_notice_install enable row level security;
alter table mushavo_internal.business_notice_preferences enable row level security;
alter table mushavo_internal.business_notice_routing enable row level security;
alter table mushavo_internal.business_invitation_settings enable row level security;
alter table mushavo_internal.business_notices enable row level security;
revoke all on mushavo_internal.business_notice_install,mushavo_internal.business_notice_preferences,
 mushavo_internal.business_notice_routing,mushavo_internal.business_invitation_settings,
 mushavo_internal.business_notices from public,anon,authenticated,service_role;

create function mushavo_internal.business_launch() returns timestamptz language sql stable set search_path='' as $$
  select launched from mushavo_internal.business_notice_install where singleton
$$;
create function mushavo_internal.business_invite_push(p_user uuid) returns boolean
language sql stable set search_path='' as $$
  select coalesce((select invite_push from mushavo_internal.business_invitation_settings where recipient=p_user),false)
$$;
-- Outbound jobs have no end-user session. Recheck the actual account and
-- accepted invitation, independently of the authenticated read checks.
create function mushavo_internal.business_people(p_workspace uuid)
returns table(uid uuid,role text) language sql stable set search_path='' as $$
  select person,access_role from (
    select w.owner_id as person,'Owner'::text as access_role from public.workspaces w
      where w.id=p_workspace and w.kind='Business' and not w.suspended
    union all
    select m.user_id,m.role from public.members m
      join public.workspaces w on w.id=m.workspace_id and w.kind='Business' and not w.suspended
      where m.workspace_id=p_workspace and m.user_id<>w.owner_id
        and (not m.invitation_membership or exists(select from public.invites i
          where i.workspace_id=m.workspace_id and i.recipient_id=m.user_id and i.status='Accepted'))
  ) team join public.users c on c.user_id=person join auth.users u on u.id=c.user_id
  where u.deleted_at is null and (u.banned_until is null or u.banned_until<=now()) and not coalesce(u.is_anonymous,false)
$$;

-- Owner-selected primary, otherwise a deterministic first Reviewer. If the
-- named person is ineligible, try the Owner and then a different Reviewer.
create function mushavo_internal.business_lead(p_workspace uuid,p_exclude uuid default null,p_bills boolean default false)
returns uuid language sql stable set search_path='' as $$
  select p.uid from mushavo_internal.business_people(p_workspace) p
    left join mushavo_internal.business_notice_routing r on r.workspace_id=p_workspace
    where p.role in ('Owner','Reviewer') and p.uid is distinct from p_exclude
    order by case when p.uid=case when p_bills then r.bill_handler else r.primary_reviewer end then 0
      when not p_bills and r.primary_reviewer is null and p.role='Reviewer' then 1
      when p.role='Owner' then 2 else 3 end,p.uid limit 1
$$;

-- A stable event key represents one item. Changing its stage rotates the
-- delivery id, so an obsolete notification cannot mark its successor read.
create function mushavo_internal.put_business_notice(p_workspace uuid,p_user uuid,p_key text,p_kind text,
  p_title text,p_body text,p_action boolean,p_tab text,p_ref text default '',p_push boolean default false,
  p_mail boolean default false,p_version text default '',p_at timestamptz default now())
returns void language sql set search_path='' as $$
  insert into mushavo_internal.business_notices as n
    (workspace_id,recipient,event_key,kind,title,body,action,tab,ref,push,mail,version,created_at,send_after)
    values(p_workspace,p_user,p_key,p_kind,p_title,coalesce(p_body,''),p_action,p_tab,coalesce(p_ref,''),
      coalesce(p_push,false),coalesce(p_mail,false),coalesce(p_version,''),least(p_at,now()),coalesce(p_at,now()))
  on conflict(workspace_id,recipient,event_key) do update set
    (kind,title,body,action,tab,ref,push,mail,version,send_after,touched_at,active)=
    (excluded.kind,excluded.title,excluded.body,excluded.action,excluded.tab,excluded.ref,excluded.push,
      excluded.mail,excluded.version,excluded.send_after,clock_timestamp(),true),
    id=case when n.version<>excluded.version or not n.active then excluded.id else n.id end,
    read_at=case when n.version<>excluded.version or not n.active then null else n.read_at end,
    created_at=case when n.version<>excluded.version or not n.active then excluded.created_at else n.created_at end
$$;
revoke all on function mushavo_internal.business_launch(),mushavo_internal.business_invite_push(uuid),
 mushavo_internal.business_people(uuid),mushavo_internal.business_lead(uuid,uuid,boolean),
 mushavo_internal.put_business_notice(uuid,uuid,text,text,text,text,boolean,text,text,boolean,boolean,text,timestamptz)
 from public,anon,authenticated,service_role;
-- A configured company clock takes precedence. Unconfigured companies use the
-- same owner preference fallback on both channels, including during DST.
create function mushavo_internal.business_term_zone(w public.workspaces) returns text
language sql stable security invoker set search_path='' as $$
  select coalesce(w.business_preferences->>'timezone',
    (select r.timezone from public.reminder_preferences r where r.workspace_id=w.id and r.recipient=w.owner_id),
    (select r.timezone from public.workspaces h join public.reminder_preferences r
      on r.workspace_id=h.id and r.recipient=w.owner_id where h.kind='Personal' and h.owner_id=w.owner_id),'UTC')
$$;

revoke all on function mushavo_internal.business_term_zone(public.workspaces)
  from public,anon,authenticated,service_role;
commit;

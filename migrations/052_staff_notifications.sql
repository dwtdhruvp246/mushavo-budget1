begin;

-- One current event for each work item. Keep bodies, addresses and proof links
-- in their existing protected screens. Read receipts never change work status.
create sequence mushavo_internal.staff_alert_revision;
create table mushavo_internal.staff_alerts (
  kind text not null check(kind in ('invoice','instructions','ticket','enquiry','deletion',
    'role','price','plan','method','signups','sales','payment_mail','subscription_mail','reminder_mail')),
  source text not null,
  version bigint not null unique default nextval('mushavo_internal.staff_alert_revision'),
  occurred timestamptz not null,
  meta jsonb not null default '{}',
  state text not null check(state in ('action','resolved','info')),
  primary key(kind,source)
);
create index staff_alert_work on mushavo_internal.staff_alerts(kind,occurred) where state='action';
create table mushavo_internal.staff_alert_reads (
  reader uuid references public.staff(user_id) on delete cascade,
  kind text not null, source text not null, version bigint not null,
  primary key(reader,kind,source),
  foreign key(kind,source) references mushavo_internal.staff_alerts on delete cascade
);
create table mushavo_internal.staff_alert_preferences (
  reader uuid primary key references public.staff(user_id) on delete cascade,
  changes boolean not null default true,
  delivery boolean not null default true,
  daily boolean not null default true
);
alter table mushavo_internal.staff_alerts enable row level security;
alter table mushavo_internal.staff_alert_reads enable row level security;
alter table mushavo_internal.staff_alert_preferences enable row level security;
revoke all on mushavo_internal.staff_alerts,mushavo_internal.staff_alert_reads,
  mushavo_internal.staff_alert_preferences from public,anon,authenticated,service_role;
revoke all on sequence mushavo_internal.staff_alert_revision from public,anon,authenticated,service_role;

create function mushavo_internal.staff_alert(p_kind text,p_source text,p_occurred timestamptz,
  p_meta jsonb default '{}'::jsonb,p_state text default 'info') returns void
language sql security definer set search_path='' as $$
  insert into mushavo_internal.staff_alerts(kind,source,occurred,meta,state)
    values(p_kind,p_source,coalesce(p_occurred,clock_timestamp()),p_meta,p_state)
    on conflict(kind,source) do update set occurred=excluded.occurred,meta=excluded.meta,
      state=excluded.state,version=excluded.version;
$$;

-- The payment instruction feed must match the Finance queue, even after
-- suspension, a mailbox change or the removal of a customer's app profile.
create view mushavo_internal.visible_instruction_requests with (security_invoker=true) as
  select r.id,u.email,r.plan,r.cycle,r.currency,r.country,r.created_at,r.closed_at
    from mushavo_internal.payment_instruction_requests r
    join public.users cu on cu.user_id=r.owner_id
    join auth.users u on u.id=cu.user_id and u.email_confirmed_at is not null and mushavo_internal.is_customer_signup(u)
    join public.workspaces w on w.id=r.workspace_id and w.owner_id=r.owner_id and not w.suspended;
revoke all on mushavo_internal.visible_instruction_requests from public,anon,authenticated,service_role;

create function mushavo_internal.capture_staff_work() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  k text:=tg_argv[0]; sid text; details jsonb:='{}'; active boolean; stamp timestamptz:=clock_timestamp();
begin
  if tg_op='DELETE' then
    delete from mushavo_internal.staff_alerts
      where source=old.id::text and (kind=k or (k='enquiry' and kind='deletion'));
    return null;
  end if;
  sid:=new.id::text;
  if k='ticket_reply' then
    -- Runs after the existing reply trigger reopens a waiting ticket. A
    -- staff response on its own must never create an inbound notification.
    if exists(select from public.tickets t join public.workspaces w on w.id=t.workspace_id
       where t.id=new.ticket_id and t.status='Open' and
       (w.owner_id=new.author or exists(select from public.members m
         where m.workspace_id=w.id and m.user_id=new.author))) then
      perform mushavo_internal.staff_alert('ticket',new.ticket_id::text,stamp,'{"reply":true}','action');
    end if;
    return null;
  elsif k='instructions' then
    if tg_op='UPDATE' and (old.closed_at is null)=(new.closed_at is null) then return null; end if;
    active:=new.closed_at is null;
    details:=jsonb_build_object('country',new.country,'plan',new.plan);
  elsif k='deletion' then
    -- The enquiry is created just before its verified deletion-review record.
    delete from mushavo_internal.staff_alerts where kind='enquiry' and source=sid;
    active:=new.status='Pending review';
  else
    if tg_op='UPDATE' and new.status=old.status then return null; end if;
    if k='invoice' then
      active:=new.status='In review';
      details:=jsonb_build_object('plan',new.plan,'purchase_type',new.purchase_type);
    elsif k='enquiry' then
      if exists(select from mushavo_internal.account_deletion_requests where id=new.id) then
        -- See the private review trigger. Only verified requests receive priority.
        return null;
      end if;
      active:=new.status in ('Open','New');
      if tg_op='UPDATE' and active and old.status in ('Open','New') then return null; end if;
    elsif k='ticket' then
      active:=new.status='Open';
      details:='{"reply":false}';
    end if;
  end if;
  if active then
    perform mushavo_internal.staff_alert(k,sid,stamp,details,'action');
  else
    update mushavo_internal.staff_alerts set state='resolved'
      where kind=k and source=sid and state='action';
  end if;
  return null;
exception when others then
  -- A notice is secondary to a customer submission or financial decision.
  raise warning 'Staff notification not recorded (SQLSTATE %)',sqlstate;
  return null;
end $$;

create trigger staff_invoice_alert after insert or update of status or delete on public.invoices
  for each row execute function mushavo_internal.capture_staff_work('invoice');
create trigger staff_instruction_alert after insert or update of closed_at or delete on mushavo_internal.payment_instruction_requests
  for each row execute function mushavo_internal.capture_staff_work('instructions');
create trigger staff_enquiry_alert after insert or update of status or delete on public.enquiries
  for each row execute function mushavo_internal.capture_staff_work('enquiry');
create trigger staff_deletion_alert after insert or update of status or delete on mushavo_internal.account_deletion_requests
  for each row execute function mushavo_internal.capture_staff_work('deletion');
create trigger staff_ticket_alert after insert or update of status or delete on public.tickets
  for each row execute function mushavo_internal.capture_staff_work('ticket');
create trigger staff_ticket_reply after insert on public.ticket_messages
  for each row execute function mushavo_internal.capture_staff_work('ticket_reply');

-- Start with outstanding work only. Never enqueue mail or revive prior decisions.
create function mushavo_internal.seed_staff_alerts() returns void
language sql security invoker set search_path='' as $$
insert into mushavo_internal.staff_alerts(kind,source,occurred,meta,state)
 select 'invoice',i.id::text,coalesce(e.entered_at,i.created_at,now()),
   jsonb_build_object('plan',i.plan,'purchase_type',i.purchase_type),'action'
   from public.invoices i left join mushavo_internal.payment_review_entry e on e.invoice_id=i.id
   where i.status='In review'
 union all
 select 'instructions',id::text,created_at,jsonb_build_object('country',country,'plan',plan),'action'
   from mushavo_internal.payment_instruction_requests where closed_at is null
 union all
 select case when r.id is null then 'enquiry' else 'deletion' end,e.id::text,
   coalesce(r.submitted_at,e.created_at,now()),'{}'::jsonb,'action'
   from public.enquiries e left join mushavo_internal.account_deletion_requests r on r.id=e.id
   where e.status in ('New','Open') and (r.id is null or r.status='Pending review')
 union all
 select 'ticket',t.id::text,coalesce(t.created_at,now()),'{"reply":false}'::jsonb,'action'
   from public.tickets t where t.status='Open'
 on conflict(kind,source) do nothing;
$$;
revoke all on function mushavo_internal.seed_staff_alerts() from public,anon,authenticated,service_role;
select mushavo_internal.seed_staff_alerts();

create function mushavo_internal.alert_preferences() returns jsonb
language sql stable security invoker set search_path='' as $$
  select coalesce((select to_jsonb(p)-'reader' from mushavo_internal.staff_alert_preferences p
     where reader=auth.uid()),'{"changes":true,"delivery":true,"daily":true}'::jsonb)
$$;

-- Both reads and writes use this same role-scoped feed. Caller identity and
-- permissions come from the current verified session, never a client argument.
create function mushavo_internal.visible_staff_alerts(p_role text,p_prefs jsonb)
returns table(kind text,source text,version bigint,occurred timestamptz,meta jsonb,state text,seen boolean)
language sql stable security invoker set search_path='' as $$
  select a.kind,a.source,a.version,a.occurred,a.meta,a.state,
    (a.state='resolved' or r.version is not distinct from a.version) as seen
  from mushavo_internal.staff_alerts a
    left join mushavo_internal.staff_alert_reads r on r.reader=(select auth.uid()) and r.kind=a.kind and r.source=a.source
  where case
    when a.kind in ('invoice','instructions') then p_role in ('Finance','Super Admin')
    when a.kind in ('ticket','enquiry','deletion') then p_role in ('Support','Super Admin')
    when a.kind in ('role','price','method','plan') then p_role='Super Admin' and (p_prefs->>'changes')::boolean
    when a.kind in ('payment_mail','subscription_mail','reminder_mail') then p_role='Super Admin' and (p_prefs->>'delivery')::boolean
    when a.kind in ('sales','signups') then p_role='Super Admin' and (p_prefs->>'daily')::boolean
    else false end
  and (a.kind<>'instructions' or exists(select from mushavo_internal.visible_instruction_requests i where i.id::text=a.source))
$$;

create function public.staff_notifications(p_filter text default 'All',p_offset integer default 0)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  who text:=public.app_access()->>'staff_role'; prefs jsonb:='{}'; response jsonb;
begin
  perform mushavo_internal.require_session_role(array['Super Admin','Finance','Support']);
  if p_filter is null or p_filter not in ('All','Unread','Needs action','Resolved','Count') or p_offset is null or p_offset<0
    then raise invalid_parameter_value using message='Choose a valid notification filter and page.'; end if;
  if who='Super Admin' then prefs:=mushavo_internal.alert_preferences(); end if;
  with feed as materialized (
    select a.*,case when a.state='action' and a.kind='deletion' then 0
      when a.state='action' and a.occurred<=now()-interval '24 hours' then 1
      when a.state='action' then 2 else 3 end as priority
    from mushavo_internal.visible_staff_alerts(who,prefs) a
  ), filtered as (
    select * from feed where p_filter='All' or (p_filter='Unread' and not seen)
      or (p_filter='Needs action' and state='action') or (p_filter='Resolved' and state='resolved')
  ), page as (
    select *,case when state='action' then occurred end as waiting from filtered
      order by priority,waiting,occurred desc,version desc limit 25 offset p_offset
  )
  select jsonb_build_object('role',who,'preferences',prefs,'unread',(select count(*) from feed where not seen),
    'watermark',(select coalesce(max(version),0)::text from feed),
    'total',case when p_filter='Count' then (select count(*) from feed) else (select count(*) from filtered) end,
    'items',coalesce((select jsonb_agg(jsonb_build_object('kind',kind,'source',source,'version',version::text,
      'at',occurred,'state',state,'read',seen,'meta',meta) order by priority,waiting,occurred desc,version desc) from page),'[]'::jsonb))
    into response;
  return response;
end $$;

create function public.read_staff_notifications(p_version text,p_all boolean default false)
returns void language plpgsql security definer set search_path='' as $$
declare who text:=public.app_access()->>'staff_role'; v bigint;
begin
  perform mushavo_internal.require_session_role(array['Super Admin','Finance','Support']);
  if p_version is null or p_version !~ '^[0-9]{1,19}$' or p_all is null then
    raise invalid_parameter_value using message='Check the notification version.';
  end if;
  v:=p_version::bigint;
  insert into mushavo_internal.staff_alert_reads as r(reader,kind,source,version)
    select auth.uid(),a.kind,a.source,a.version from mushavo_internal.visible_staff_alerts(who,mushavo_internal.alert_preferences()) a
    where not a.seen and (a.version=v or (p_all and a.version<=v))
    order by a.kind,a.source
    on conflict(reader,kind,source) do update set version=excluded.version where r.version<excluded.version;
end $$;

create function public.save_staff_notification_preferences(p_changes boolean,p_delivery boolean,p_daily boolean)
returns void language plpgsql security definer set search_path='' as $$
begin
  perform mushavo_internal.require_session_role(array['Super Admin']);
  if p_changes is null or p_delivery is null or p_daily is null then raise invalid_parameter_value; end if;
  insert into mushavo_internal.staff_alert_preferences(reader,changes,delivery,daily) values(auth.uid(),p_changes,p_delivery,p_daily)
   on conflict(reader) do update set changes=excluded.changes,delivery=excluded.delivery,daily=excluded.daily;
end $$;

-- Direct destinations must still be accessible if not on the first list page.
-- Only disclose existing staff detail fields, after the same permission checks.
create function public.staff_alert_detail(p_kind text,p_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare access_state jsonb:=public.app_access(); item jsonb;
begin
  if p_kind='instructions' then
    perform mushavo_internal.require_session_role(array['Finance','Super Admin']);
    select to_jsonb(i) into item from mushavo_internal.visible_instruction_requests i where i.id=p_id;
  elsif p_kind in ('ticket','enquiry','deletion') then
    perform mushavo_internal.require_session_role(array['Support','Super Admin']);
    if p_kind='ticket' then
      select jsonb_build_object('id',t.id,'subject',t.subject,'message',t.message,'status',t.status,'created_at',t.created_at)
        into item from public.tickets t where t.id=p_id;
    else
      select jsonb_build_object('id',e.id,'name',e.name,'topic',e.topic,'email',e.email,'country',e.country,
        'status',e.status,'message',e.message,'created_at',e.created_at)
        into item from public.enquiries e where e.id=p_id and
          (p_kind='deletion')=exists(select from mushavo_internal.account_deletion_requests r where r.id=e.id);
    end if;
  else raise invalid_parameter_value using message='Invalid notification type.'; end if;
  if item is null then raise sqlstate 'PT404' using message='This record is no longer available.'; end if;
  return jsonb_build_object('role',access_state->>'staff_role','customer',access_state->'customer','item',item);
end $$;

revoke all on function mushavo_internal.staff_alert(text,text,timestamptz,jsonb,text),
  mushavo_internal.capture_staff_work(),mushavo_internal.alert_preferences(),
  mushavo_internal.visible_staff_alerts(text,jsonb) from public,anon,authenticated,service_role;
revoke all on function public.staff_notifications(text,integer),public.read_staff_notifications(text,boolean),
  public.save_staff_notification_preferences(boolean,boolean,boolean),public.staff_alert_detail(text,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.staff_notifications(text,integer),public.read_staff_notifications(text,boolean),
  public.save_staff_notification_preferences(boolean,boolean,boolean),public.staff_alert_detail(text,uuid)
  to authenticated;

-- Extend both staff-only endpoint checks from migration 042. Individual functions
-- above enforce the effective staff role, including for dual customer accounts.
create or replace function public.check_app_request()
returns void language plpgsql stable security invoker set search_path='' as $$
declare access_record jsonb; endpoint text;
begin
  if current_user<>'authenticated' then return; end if;
  access_record:=public.app_access();
  endpoint:=trim(both '/' from coalesce(current_setting('request.path',true),''));
  if (access_record->>'staff_mfa_required')::boolean then
    if endpoint='rpc/app_access' then return; end if;
    if endpoint in ('rpc/staff_navigation','rpc/staff_finance_navigation','rpc/close_payment_request','rpc/staff_invoice_detail','rpc/staff_directory_detail','rpc/staff_price_detail','rpc/staff_payment_methods','rpc/save_payment_method',
      'rpc/staff_notifications','rpc/read_staff_notifications','rpc/save_staff_notification_preferences','rpc/staff_alert_detail')
       or (access_record->>'customer')::boolean is not true then
      raise sqlstate 'PT403' using message='Verify your staff sign-in.', detail='staff_mfa_required';
    end if;
  end if;
  if (access_record->>'customer')::boolean then return; end if;
  if access_record->>'staff_role' is null then
    raise sqlstate 'PT403' using message='Access to this account is unavailable.';
  end if;
  if endpoint not in('rpc/app_access','rpc/staff_navigation','rpc/staff_finance_navigation','rpc/close_payment_request','staff','prices','billing_catalog','enquiries','tickets','ticket_messages',
     'invoices','rpc/platform_directory','rpc/staff_grant','rpc/review_invoice','rpc/billing_review','rpc/staff_family_allowance','rpc/customer_access_directory',
     'rpc/staff_invoice_detail','rpc/staff_directory_detail','rpc/staff_price_detail','rpc/staff_payment_methods','rpc/save_payment_method',
      'rpc/staff_notifications','rpc/read_staff_notifications','rpc/save_staff_notification_preferences','rpc/staff_alert_detail')
    then raise sqlstate 'PT403' using message='This account has staff access. Open the staff console.'; end if;
end $$;
notify pgrst,'reload schema';
commit;

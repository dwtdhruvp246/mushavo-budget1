begin;

-- No sender and no device is enrolled by this migration. Keep installations,
-- tokens, audit history and dispatch leases outside the REST-exposed schema.
create table mushavo_internal.android_push_config(
  singleton boolean primary key default true check(singleton),
  enabled boolean not null default false
);
insert into mushavo_internal.android_push_config default values;
create table mushavo_internal.android_push_devices(
  device uuid primary key,
  recipient uuid not null references auth.users on delete cascade,
  session_id uuid not null references auth.sessions on delete cascade,
  token text not null unique check(octet_length(token) between 20 and 2048 and token !~ '[[:space:][:cntrl:]]'),
  version text not null check(version collate "C" ~ '^(0|[1-9][0-9]{0,3})([.](0|[1-9][0-9]{0,3})){2}$'),
  zone text not null default 'UTC',
  prefs jsonb not null,
  staff_role text,
  confirmed_mfa boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index android_devices_recipient on mushavo_internal.android_push_devices(recipient);
create index android_devices_session on mushavo_internal.android_push_devices(session_id);
create table mushavo_internal.android_announcements(
  id uuid primary key,
  author uuid not null,
  audience text not null check(audience in ('all','staff','Free','Personal','Family','Business','individual')),
  target uuid,
  email text,
  title text not null,
  body text not null,
  created_at timestamptz not null default now(),
  scheduled_at timestamptz not null,
  expanded_at timestamptz,
  cancelled_at timestamptz,
  check((audience='individual')=(target is not null) and (email is not null)=(target is not null))
);
create index android_scheduled on mushavo_internal.android_announcements(scheduled_at)
  where expanded_at is null and cancelled_at is null;
create table mushavo_internal.android_push_queue(
  id uuid primary key default gen_random_uuid(),
  device uuid not null,
  recipient uuid not null references auth.users on delete cascade,
  kind text not null check(kind in ('bills','payments','subscription','support','invitations','updates','admin','announcements')),
  route text not null check(route collate "C" ~ '^[a-z_]{1,40}$'),
  reference text not null check(length(reference)<=80),
  event text not null check(length(event) between 1 and 200),
  announcement uuid references mushavo_internal.android_announcements on delete cascade,
  due_at timestamptz not null,
  expires_at timestamptz not null,
  state text not null default 'waiting' check(state in ('waiting','sending','accepted','failed','skipped')),
  attempts int not null default 0,
  lease uuid,
  lease_until timestamptz,
  -- Save a fingerprint only while leased, to avoid invalidating a rotated token.
  fingerprint bytea,
  completed_at timestamptz,
  unique(device,recipient,kind,event)
);
create index android_push_due on mushavo_internal.android_push_queue(due_at) where state='waiting';
create index android_push_leases on mushavo_internal.android_push_queue(lease_until) where state='sending';
create index android_push_recipient on mushavo_internal.android_push_queue(recipient);
create index android_push_campaign on mushavo_internal.android_push_queue(announcement);
create index android_push_cleanup on mushavo_internal.android_push_queue(completed_at);
alter table mushavo_internal.android_push_config enable row level security;
alter table mushavo_internal.android_push_devices enable row level security;
alter table mushavo_internal.android_announcements enable row level security;
alter table mushavo_internal.android_push_queue enable row level security;
revoke all on mushavo_internal.android_push_config,mushavo_internal.android_push_devices,
  mushavo_internal.android_announcements,mushavo_internal.android_push_queue
  from public,anon,authenticated,service_role;

-- Event-specific collection and revalidation are installed in the next
-- migration. Fail closed while they are absent.
create function mushavo_internal.collect_android_push() returns void
language plpgsql security invoker set search_path='' as $$begin return; end$$;
create function mushavo_internal.check_android_event(p_recipient uuid,p_kind text,p_route text,
  p_reference text,p_event text,p_version text,p_session uuid) returns boolean
language sql stable security invoker set search_path='' as $$select false$$;
create function mushavo_internal.android_event_copy(p_route text) returns jsonb
language sql immutable security invoker set search_path='' as $$select null::jsonb$$;
create function mushavo_internal.queue_android_push(p_recipient uuid,p_kind text,p_route text,
  p_reference text,p_event text,p_due timestamptz default now(),p_expiry timestamptz default now()+interval '1 day')
returns void language sql security invoker set search_path='' as $$
  insert into mushavo_internal.android_push_queue(device,recipient,kind,route,reference,event,due_at,expires_at)
    select d.device,d.recipient,p_kind,p_route,p_reference,p_event,p_due,p_expiry
    from mushavo_internal.android_push_devices d
    where d.recipient=p_recipient and p_kind<>'announcements'
      and d.prefs->>'enabled'='true' and d.prefs->>p_kind='true' and p_expiry>now()
      and exists(select from mushavo_internal.android_push_config where enabled)
    on conflict(device,recipient,kind,event) do nothing
$$;

-- The access token must refer to a live session. Never let clients specify
-- their own user id, role, MFA state or topic membership.
create function mushavo_internal.push_identity(p_user uuid) returns boolean
language sql stable security invoker set search_path='' as $$
  select exists(select from auth.users u where u.id=p_user and u.deleted_at is null
    and u.email_confirmed_at is not null and not coalesce(u.is_anonymous,false)
    and (u.banned_until is null or u.banned_until<=now())
    and (exists(select from public.staff where user_id=u.id) or
      (mushavo_internal.is_customer_signup(u) and exists(select from public.users where user_id=u.id))))
$$;
create function mushavo_internal.push_active(d mushavo_internal.android_push_devices) returns boolean
language sql stable security invoker set search_path='' as $$
  select d.prefs->>'enabled'='true' and d.updated_at>now()-interval '90 days'
    and mushavo_internal.push_identity(d.recipient)
    and exists(select from auth.sessions s where s.id=d.session_id and s.user_id=d.recipient
      and (s.not_after is null or s.not_after>now()))
    and (select role from public.staff where user_id=d.recipient) is not distinct from d.staff_role
    and (d.staff_role is null or d.confirmed_mfa or
      not exists(select from auth.mfa_factors where user_id=d.recipient and status='verified'))
$$;

create function mushavo_internal.android_push_device(p_action text,p_device uuid,p_token text,
  p_version text,p_prefs jsonb,p_zone text default 'UTC') returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  who uuid:=auth.uid(); sid uuid:=(auth.jwt()->>'session_id')::uuid;
  initial constant jsonb:='{"enabled":false,"bills":true,"payments":true,"subscription":true,"support":true,"invitations":true,"updates":true,"admin":true,"announcements":false}';
  blank jsonb:=jsonb_build_object('registered',false,'prefs',initial);
  access_record jsonb:=public.app_access();
  existing mushavo_internal.android_push_devices;
  zone_name text:=coalesce(nullif(p_zone,''),'UTC');
  factor boolean:=coalesce(auth.jwt()->>'aal'='aal2',false);
begin
  if who is null or sid is null or p_device is null then raise insufficient_privilege; end if;
  if p_action='remove' then
    delete from mushavo_internal.android_push_devices
      where recipient=who and device=p_device and session_id=sid;
    return blank;
  end if;
  if not mushavo_internal.push_identity(who) or (access_record->>'staff_mfa_required')::boolean is true
    or not exists(select from auth.sessions where id=sid and user_id=who and (not_after is null or not_after>now()))
    then raise insufficient_privilege; end if;
  if p_action is null or p_action not in ('get','sync','save') then
    raise invalid_parameter_value using message='Unknown notification action.';
  end if;
  if p_action='get' then
    select * into existing from mushavo_internal.android_push_devices
      where device=p_device and recipient=who and session_id=sid;
    if not found then return blank; end if;
    return jsonb_build_object('registered',true,'prefs',existing.prefs);
  end if;
  if p_token is null or octet_length(p_token) not between 20 and 2048 or p_token~'[[:space:][:cntrl:]]'
    or p_version is null or p_version collate "C" !~ '^(0|[1-9][0-9]{0,3})([.](0|[1-9][0-9]{0,3})){2}$' then
    raise invalid_parameter_value using message='Invalid Android registration.';
  end if;
  if p_action='save' and (jsonb_typeof(p_prefs) is distinct from 'object'
      or exists(select from jsonb_object_keys(initial) k where jsonb_typeof(p_prefs->k) is distinct from 'boolean')
      or (p_prefs-array(select jsonb_object_keys(initial)))<>'{}'::jsonb) then
    raise invalid_parameter_value using message='Review your notification settings.';
  end if;
  if zone_name<>'UTC' and (length(zone_name)>80 or not exists(select from pg_catalog.pg_timezone_names where name=zone_name)) then
    zone_name:='UTC';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('android-user:'||who::text,0));
  perform pg_advisory_xact_lock(hashtextextended('android-registration:'||p_token,0));
  -- An installation rotates its device UUID on account changes. Do not let
  -- knowledge of the UUID alone displace another account's subscription.
  select * into existing from mushavo_internal.android_push_devices where device=p_device for update;
  if found and existing.recipient<>who and existing.token<>p_token then raise insufficient_privilege; end if;
  delete from mushavo_internal.android_push_devices
    where token=p_token and (device<>p_device or recipient<>who);
  if existing.recipient is distinct from who then
    if p_action='sync' then return blank; end if;
    delete from mushavo_internal.android_push_devices where recipient=who and updated_at<=now()-interval '90 days';
    if (select count(*) from mushavo_internal.android_push_devices where recipient=who)>=12 then
      raise invalid_parameter_value using message='Remove an older device before registering another one.';
    end if;
    insert into mushavo_internal.android_push_devices(device,recipient,token,version,zone,prefs,session_id,staff_role,confirmed_mfa)
      values(p_device,who,p_token,p_version,zone_name,p_prefs,sid,access_record->>'staff_role',factor)
      returning * into existing;
  else
    if existing.session_id<>sid and p_action='sync' then
      delete from mushavo_internal.android_push_devices where device=p_device and recipient=who;
      return blank;
    end if;
    update mushavo_internal.android_push_devices set token=p_token,version=p_version,session_id=sid,
        zone=zone_name,prefs=case when p_action='save' then p_prefs else prefs end,
        updated_at=clock_timestamp(),staff_role=access_record->>'staff_role',confirmed_mfa=factor
      where device=p_device and recipient=who returning * into existing;
  end if;
  if p_action='save' then
    update mushavo_internal.android_push_queue q set state='skipped',completed_at=now()
      where q.device=p_device and q.recipient=who and q.state='waiting'
        and (existing.prefs->>'enabled'='false' or existing.prefs->>q.kind='false');
  end if;
  return jsonb_build_object('registered',true,'prefs',existing.prefs);
end $$;

-- An individual announcement resolves the current confirmed address at creation
-- and checks it against the same identity at send time. Never retarget a reused address.
create function mushavo_internal.push_target(p_audience text,p_email text) returns uuid
language plpgsql stable security invoker set search_path='' as $$
declare who uuid;
begin
  if p_audience is null or p_audience not in ('all','staff','Free','Personal','Family','Business','individual') then
    raise invalid_parameter_value using message='Choose a valid audience.';
  end if;
  if p_audience='individual' then
    select u.id into who from auth.users u where lower(u.email)=lower(btrim(p_email))
      and mushavo_internal.push_identity(u.id);
    if who is null then raise invalid_parameter_value using message='Enter the verified email of an active account.'; end if;
  elsif nullif(btrim(p_email),'') is not null then
    raise invalid_parameter_value using message='Only an individual announcement can use an email address.';
  end if;
  return who;
end $$;

create function mushavo_internal.push_audience(d mushavo_internal.android_push_devices,
  p_audience text,p_target uuid,p_email text) returns boolean
language sql stable security invoker set search_path='' as $$
  select d.prefs->>'announcements'='true' and mushavo_internal.push_active(d)
    and case p_audience
      when 'all' then true
      when 'staff' then d.staff_role is not null
      when 'individual' then d.recipient=p_target and
        exists(select from auth.users u where u.id=p_target and lower(u.email)=lower(btrim(p_email)))
      when 'Free' then exists(select from public.users where user_id=d.recipient)
        and exists(select from public.workspaces w where w.owner_id=d.recipient and not suspended)
        and not exists(select from public.workspaces w where w.owner_id=d.recipient
          and not suspended and w.plan<>'Free' and paid_through>now())
      else exists(select from public.users where user_id=d.recipient)
        and exists(select from public.workspaces w where w.owner_id=d.recipient and not suspended
          and w.plan=p_audience and paid_through>now())
    end
$$;

create function mushavo_internal.preview_android_announcement(p_audience text,p_email text) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare target_id uuid;
begin
  perform mushavo_internal.require_session_role(array['Super Admin']);
  target_id:=mushavo_internal.push_target(p_audience,p_email);
  return (select jsonb_build_object('users',count(distinct d.recipient),'devices',count(*))
    from mushavo_internal.android_push_devices d
    where mushavo_internal.push_audience(d,p_audience,target_id,p_email));
end $$;

create function mushavo_internal.post_android_announcement(p_id uuid,p_title text,p_body text,
  p_audience text,p_email text,p_when timestamptz) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  actor uuid:=auth.uid(); target_id uuid;
  existing mushavo_internal.android_announcements;
  address text:=nullif(lower(btrim(p_email)),'');
begin
  perform mushavo_internal.require_session_role(array['Super Admin']);
  perform pg_advisory_xact_lock(hashtextextended('android-announcement:'||actor::text,0));
  select * into existing from mushavo_internal.android_announcements where id=p_id;
  if found then
    if existing.author=actor and existing.title=btrim(p_title) and existing.body=btrim(p_body)
      and existing.audience=p_audience and existing.email is not distinct from address
      and existing.scheduled_at=coalesce(p_when,existing.created_at)
      then return jsonb_build_object('id',p_id); end if;
    raise invalid_parameter_value using message='This announcement identifier was already used.';
  end if;
  if not exists(select from mushavo_internal.android_push_config where enabled) then
    raise invalid_parameter_value using message='Sending is paused.';
  end if;
  if p_id is null or p_title is null or p_body is null or p_title~'[[:cntrl:]]' or p_body~'[[:cntrl:]]'
      or (p_title||p_body) collate "C" ~ U&'[\202A-\202E\2066-\2069]'
      or length(btrim(p_title)) not between 1 and 60 or length(btrim(p_body)) not between 1 and 200
      or p_title!~'[^[:space:]]' or p_body!~'[^[:space:]]' then
    raise invalid_parameter_value using message='Enter a title of up to 60 characters and a message of up to 200 characters. Use one line each.';
  end if;
  if p_when is not null and (p_when<=now() or p_when>now()+interval '90 days') then
    raise invalid_parameter_value using message='Select a time in the next 90 days.';
  end if;
  if (select count(*) from mushavo_internal.android_announcements where author=actor and created_at>now()-interval '1 hour')>=20 then
    raise invalid_parameter_value using message='You have reached the hourly announcement limit.';
  end if;
  target_id:=mushavo_internal.push_target(p_audience,address);
  if p_when is null and not exists(select from mushavo_internal.android_push_devices d
      where mushavo_internal.push_audience(d,p_audience,target_id,address)) then
    raise invalid_parameter_value using message='No devices have opted in for this audience.';
  end if;
  insert into mushavo_internal.android_announcements(id,author,title,body,audience,target,email,scheduled_at)
    values(p_id,actor,btrim(p_title),btrim(p_body),p_audience,target_id,address,coalesce(p_when,now()));
  return jsonb_build_object('id',p_id);
end $$;

create function mushavo_internal.cancel_android_announcement(p_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  perform mushavo_internal.require_session_role(array['Super Admin']);
  update mushavo_internal.android_announcements set cancelled_at=coalesce(cancelled_at,now())
    where id=p_id and expanded_at is null and (scheduled_at>now() or cancelled_at is not null);
  if not found then raise invalid_parameter_value using message='The announcement is no longer scheduled. Refresh the history.'; end if;
  return jsonb_build_object('id',p_id);
end $$;

create function mushavo_internal.android_push_centre() returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  perform mushavo_internal.require_session_role(array['Super Admin']);
  return jsonb_build_object(
   'ready',exists(select from mushavo_internal.android_push_config where enabled),
   'devices',(mushavo_internal.preview_android_announcement('all',null)->'devices'),
   'history',coalesce((select jsonb_agg(jsonb_build_object(
      'id',a.id,'title',a.title,'body',a.body,'audience',a.audience,'email',a.email,
      'scheduled_at',a.scheduled_at,'created_at',a.created_at,
      'status',case when a.cancelled_at is not null then 'cancelled' when a.scheduled_at>now() then 'scheduled'
         when a.expanded_at is null or stats.pending>0 then 'queued' else 'complete' end,
      'accepted',stats.accepted,'pending',stats.pending,'failed',stats.failed,'skipped',stats.skipped)
      order by a.created_at desc,a.id)
    from (select * from mushavo_internal.android_announcements where scheduled_at>now() and cancelled_at is null
          union all (select * from mushavo_internal.android_announcements
            where scheduled_at<=now() or cancelled_at is not null order by created_at desc,id limit 50)) a
    cross join lateral (select count(*) filter(where q.state='accepted') accepted,
      count(*) filter(where q.state in ('waiting','sending')) pending,
      count(*) filter(where q.state='failed') failed,
      count(*) filter(where q.state='skipped') skipped
      from mushavo_internal.android_push_queue q where q.announcement=a.id) stats),'[]'::jsonb));
end $$;

-- Only the backend uses these RPCs. Leases make simultaneous timer ticks safe.
-- A successful FCM submission means accepted, not read or delivered.
create function mushavo_internal.claim_android_push(p_limit int) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  batch jsonb:='[]'; q mushavo_internal.android_push_queue;
  a mushavo_internal.android_announcements; d mushavo_internal.android_push_devices;
  cap integer:=greatest(1,least(20,coalesce(p_limit,10)));
  copy_text jsonb; ticket uuid; valid boolean;
begin
  if not exists(select from mushavo_internal.android_push_config where enabled) then return batch; end if;
  if pg_try_advisory_xact_lock(hashtextextended('android-push-collector',0)) then
    delete from mushavo_internal.android_push_devices where updated_at<now()-interval '90 days';
    delete from mushavo_internal.android_announcements where scheduled_at<now()-interval '90 days';
    delete from mushavo_internal.android_push_queue where completed_at<now()-interval '35 days' and announcement is null;
    update mushavo_internal.android_push_queue set state='failed',completed_at=now(),lease=null,lease_until=null,fingerprint=null
      where (state='waiting' or (state='sending' and lease_until<=now())) and (expires_at<=now() or attempts>=5);
    update mushavo_internal.android_push_queue set state='waiting',lease=null,lease_until=null,fingerprint=null
      where state='sending' and lease_until<=now();
    begin
      perform mushavo_internal.collect_android_push();
    exception when others then
      raise warning 'Android event collection deferred (SQLSTATE %)',sqlstate;
    end;
    for a in select * from mushavo_internal.android_announcements
       where cancelled_at is null and expanded_at is null and scheduled_at<=now()
       order by scheduled_at limit 10 for update skip locked loop
      if a.scheduled_at<=now()-interval '1 day' or not mushavo_internal.push_identity(a.author)
         or not exists(select from public.staff where user_id=a.author and role='Super Admin') then
        update mushavo_internal.android_announcements set cancelled_at=now() where id=a.id;
      else
        insert into mushavo_internal.android_push_queue(device,recipient,kind,route,reference,event,announcement,due_at,expires_at)
          select x.device,x.recipient,'announcements','announcement','',a.id::text,a.id,now(),a.scheduled_at+interval '1 day'
          from mushavo_internal.android_push_devices x
          where mushavo_internal.push_audience(x,a.audience,a.target,a.email)
          on conflict(device,recipient,kind,event) do nothing;
        update mushavo_internal.android_announcements set expanded_at=now() where id=a.id;
      end if;
    end loop;
  end if;
  for q in select * from mushavo_internal.android_push_queue
        where state='waiting' and due_at<=now() and expires_at>now() and attempts<5
        order by due_at,id limit cap*5 for update skip locked loop
    select * into d from mushavo_internal.android_push_devices where device=q.device and recipient=q.recipient;
    valid:=found and mushavo_internal.push_active(d) and d.prefs->>q.kind='true';
    copy_text:=null;
    if valid and q.announcement is not null then
      select * into a from mushavo_internal.android_announcements where id=q.announcement;
      if found and a.cancelled_at is null and mushavo_internal.push_identity(a.author)
         and exists(select from public.staff where user_id=a.author and role='Super Admin')
         and mushavo_internal.push_audience(d,a.audience,a.target,a.email) then
        copy_text:=jsonb_build_object('title',a.title,'body',a.body);
      end if;
    elsif valid and mushavo_internal.check_android_event(q.recipient,q.kind,q.route,q.reference,q.event,d.version,d.session_id) then
      copy_text:=mushavo_internal.android_event_copy(q.route);
    end if;
    if nullif(copy_text->>'title','') is null or nullif(copy_text->>'body','') is null then
      update mushavo_internal.android_push_queue set state='skipped',completed_at=now() where id=q.id;
      continue;
    end if;
    ticket:=gen_random_uuid();
    update mushavo_internal.android_push_queue set lease=ticket,lease_until=now()+interval '3 minutes',
      fingerprint=sha256(convert_to(d.token,'UTF8')),state='sending',attempts=attempts+1 where id=q.id;
    batch:=batch||jsonb_build_array(jsonb_build_object('id',q.id,'lease',ticket,'token',d.token,
      'device',d.device,'binding',d.device,'kind',q.kind,'route',q.route,'reference',q.reference,
      'ttl',least(3600,greatest(1,floor(extract(epoch from q.expires_at-now()))::int)),
      'title',copy_text->>'title','body',copy_text->>'body'));
    exit when jsonb_array_length(batch)>=cap;
  end loop;
  return batch;
end $$;

create function mushavo_internal.finish_android_push(p_id uuid,p_lease uuid,p_result text,p_retry_after int)
returns boolean language plpgsql security definer set search_path='' as $$
declare
  q mushavo_internal.android_push_queue; at_time timestamptz; outcome text;
begin
  if p_result is null or p_result not in ('accepted','retry','invalid','failed')
      or coalesce(p_retry_after,0) not between 0 and 86400 then raise invalid_parameter_value; end if;
  select * into q from mushavo_internal.android_push_queue
    where id=p_id and lease=p_lease and state='sending' for update;
  if not found then return false; end if;
  at_time:=now()+make_interval(secs=>greatest(60*(1 << (q.attempts-1)),coalesce(p_retry_after,0)));
  outcome:=case when p_result='accepted' then 'accepted'
     when p_result='retry' and q.attempts<5 and at_time<q.expires_at then 'waiting' else 'failed' end;
  update mushavo_internal.android_push_queue
    set lease=null,lease_until=null,fingerprint=null,state=outcome,
        due_at=case when outcome='waiting' then at_time else due_at end,
        completed_at=case when outcome<>'waiting' then now() end
    where id=q.id;
  if p_result='invalid' then
    delete from mushavo_internal.android_push_devices where device=q.device and recipient=q.recipient
      and sha256(convert_to(token,'UTF8'))=q.fingerprint;
  end if;
  return true;
end $$;

revoke all on function mushavo_internal.collect_android_push(),
  mushavo_internal.check_android_event(uuid,text,text,text,text,text,uuid),
  mushavo_internal.android_event_copy(text),
  mushavo_internal.queue_android_push(uuid,text,text,text,text,timestamptz,timestamptz),
  mushavo_internal.push_identity(uuid),
  mushavo_internal.push_active(mushavo_internal.android_push_devices),
  mushavo_internal.push_target(text,text),
  mushavo_internal.push_audience(mushavo_internal.android_push_devices,text,uuid,text)
  from public,anon,authenticated,service_role;

-- SQL-standard RETURN binds the helpers without granting access to the private schema.
create function public.android_push_device(p_action text,p_device uuid,p_token text,p_version text,p_prefs jsonb,p_zone text default 'UTC') returns jsonb
language sql security invoker set search_path=''
return mushavo_internal.android_push_device(p_action,p_device,p_token,p_version,p_prefs,p_zone);
revoke all on function public.android_push_device(text,uuid,text,text,jsonb,text),mushavo_internal.android_push_device(text,uuid,text,text,jsonb,text)
  from public,anon,authenticated,service_role;
grant execute on function public.android_push_device(text,uuid,text,text,jsonb,text),mushavo_internal.android_push_device(text,uuid,text,text,jsonb,text)
  to authenticated;

create function public.android_push_centre() returns jsonb
language sql stable security invoker set search_path=''
return mushavo_internal.android_push_centre();
revoke all on function public.android_push_centre(),mushavo_internal.android_push_centre()
  from public,anon,authenticated,service_role;
grant execute on function public.android_push_centre(),mushavo_internal.android_push_centre()
  to authenticated;

create function public.preview_android_announcement(p_audience text,p_email text) returns jsonb
language sql stable security invoker set search_path=''
return mushavo_internal.preview_android_announcement(p_audience,p_email);
revoke all on function public.preview_android_announcement(text,text),mushavo_internal.preview_android_announcement(text,text)
  from public,anon,authenticated,service_role;
grant execute on function public.preview_android_announcement(text,text),mushavo_internal.preview_android_announcement(text,text)
  to authenticated;

create function public.post_android_announcement(p_id uuid,p_title text,p_body text,p_audience text,p_email text,p_when timestamptz) returns jsonb
language sql security invoker set search_path=''
return mushavo_internal.post_android_announcement(p_id,p_title,p_body,p_audience,p_email,p_when);
revoke all on function public.post_android_announcement(uuid,text,text,text,text,timestamptz),mushavo_internal.post_android_announcement(uuid,text,text,text,text,timestamptz)
  from public,anon,authenticated,service_role;
grant execute on function public.post_android_announcement(uuid,text,text,text,text,timestamptz),mushavo_internal.post_android_announcement(uuid,text,text,text,text,timestamptz)
  to authenticated;

create function public.cancel_android_announcement(p_id uuid) returns jsonb
language sql security invoker set search_path=''
return mushavo_internal.cancel_android_announcement(p_id);
revoke all on function public.cancel_android_announcement(uuid),mushavo_internal.cancel_android_announcement(uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.cancel_android_announcement(uuid),mushavo_internal.cancel_android_announcement(uuid)
  to authenticated;

create function public.claim_android_push(p_limit int) returns jsonb
language sql security invoker set search_path=''
return mushavo_internal.claim_android_push(p_limit);
revoke all on function public.claim_android_push(int),mushavo_internal.claim_android_push(int)
  from public,anon,authenticated,service_role;
grant execute on function public.claim_android_push(int),mushavo_internal.claim_android_push(int)
  to service_role;

create function public.finish_android_push(p_id uuid,p_lease uuid,p_result text,p_retry_after int) returns boolean
language sql security invoker set search_path=''
return mushavo_internal.finish_android_push(p_id,p_lease,p_result,p_retry_after);
revoke all on function public.finish_android_push(uuid,uuid,text,int),mushavo_internal.finish_android_push(uuid,uuid,text,int)
  from public,anon,authenticated,service_role;
grant execute on function public.finish_android_push(uuid,uuid,text,int),mushavo_internal.finish_android_push(uuid,uuid,text,int)
  to service_role;

-- Preserve the current staff-only and second-factor checks from 062.
create or replace function public.check_app_request()
returns void language plpgsql stable security invoker set search_path='' as $$
declare access_record jsonb; endpoint text;
begin
  if current_user<>'authenticated' then return; end if;
  access_record:=public.app_access();
  endpoint:=trim(both '/' from coalesce(current_setting('request.path',true),''));
  if (access_record->>'staff_mfa_required')::boolean then
    if endpoint='rpc/app_access' then return; end if;
    if endpoint in ('rpc/staff_navigation','rpc/staff_ticket_reply','rpc/staff_finance_navigation','rpc/staff_finance_report','rpc/close_payment_request','rpc/staff_invoice_detail','rpc/staff_directory_detail','rpc/staff_price_detail','rpc/staff_payment_methods','rpc/save_payment_method',
      'rpc/staff_notifications','rpc/read_staff_notifications','rpc/save_staff_notification_preferences','rpc/staff_alert_detail',
      'rpc/android_release_settings','rpc/save_android_release',
      'rpc/android_push_device','rpc/android_push_centre','rpc/preview_android_announcement','rpc/post_android_announcement','rpc/cancel_android_announcement')
       or (access_record->>'customer')::boolean is not true then
      raise sqlstate 'PT403' using message='Verify your staff sign-in.', detail='staff_mfa_required';
    end if;
  end if;
  if (access_record->>'customer')::boolean then return; end if;
  if access_record->>'staff_role' is null then
    raise sqlstate 'PT403' using message='Access to this account is unavailable.';
  end if;
  if endpoint not in('rpc/app_access','rpc/staff_navigation','rpc/staff_ticket_reply','rpc/staff_finance_navigation','rpc/staff_finance_report','rpc/close_payment_request','staff','prices','billing_catalog','enquiries','tickets','ticket_messages',
     'invoices','rpc/platform_directory','rpc/staff_grant','rpc/review_invoice','rpc/billing_review','rpc/staff_family_allowance','rpc/customer_access_directory',
     'rpc/staff_invoice_detail','rpc/staff_directory_detail','rpc/staff_price_detail','rpc/staff_payment_methods','rpc/save_payment_method',
      'rpc/staff_notifications','rpc/read_staff_notifications','rpc/save_staff_notification_preferences','rpc/staff_alert_detail',
      'rpc/android_release_notice','rpc/android_release_settings','rpc/save_android_release',
      'rpc/android_push_device','rpc/android_push_centre','rpc/preview_android_announcement','rpc/post_android_announcement','rpc/cancel_android_announcement')
    then raise sqlstate 'PT403' using message='This account has staff access. Open the staff console.'; end if;
end $$;
notify pgrst,'reload schema';
commit;

begin;

-- Subscription changes require separate, affirmative per-device consent.
-- Leave the existing subscription switch for renewal/expiry reminders.
-- An explicit 069 test also stays independent of the app-update switch.
create function mushavo_internal.android_preference_key(p_kind text,p_route text)
returns text language sql immutable security invoker set search_path='' as $$
  select case when p_kind='subscription' and p_route='subscription_changed'
    then 'grants' when p_kind='updates' and p_route='test' then 'enabled' else p_kind end
$$;
revoke all on function mushavo_internal.android_preference_key(text,text)
  from public,anon,authenticated,service_role;

-- Keep the 063 API and its required Boolean fields. Grants is optional.
create or replace function mushavo_internal.android_push_device(p_action text,p_device uuid,p_token text,
  p_version text,p_prefs jsonb,p_zone text default 'UTC') returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  who uuid:=auth.uid(); sid uuid:=(auth.jwt()->>'session_id')::uuid;
  initial constant jsonb:='{"enabled":false,"bills":true,"payments":true,"subscription":true,"support":true,"invitations":true,"updates":true,"admin":true,"announcements":false}';
  -- Older clients keep the same preferences response. New clients see
  -- grants off by default even if this registration predates this release.
  defaults jsonb:=case when p_version collate "C" ~ '^(0|[1-9][0-9]{0,3})([.](0|[1-9][0-9]{0,3})){2}$'
    then case when string_to_array(p_version,'.')::int[]>=array[1,3,10] then '{"grants":false}'::jsonb else '{}'::jsonb end
    else '{}'::jsonb end;
  blank jsonb:=jsonb_build_object('registered',false,'prefs',initial||defaults);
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
    return jsonb_build_object('registered',true,'prefs',defaults||existing.prefs);
  end if;
  if p_token is null or octet_length(p_token) not between 20 and 2048 or p_token~'[[:space:][:cntrl:]]'
    or p_version is null or p_version collate "C" !~ '^(0|[1-9][0-9]{0,3})([.](0|[1-9][0-9]{0,3})){2}$' then
    raise invalid_parameter_value using message='Invalid Android registration.';
  end if;
  if p_action='save' and (jsonb_typeof(p_prefs) is distinct from 'object'
      or exists(select from jsonb_object_keys(initial) k where jsonb_typeof(p_prefs->k) is distinct from 'boolean')
      or (p_prefs ? 'grants' and jsonb_typeof(p_prefs->'grants') is distinct from 'boolean')
      or ((p_prefs-'grants')-array(select jsonb_object_keys(initial)))<>'{}'::jsonb) then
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
    -- An older client can save its own switches without resetting consent
    -- on the same device/session. Never transfer consent across sessions.
    if p_action='save' and existing.session_id=sid and existing.prefs ? 'grants' and not (p_prefs ? 'grants') then
      p_prefs:=p_prefs||jsonb_build_object('grants',existing.prefs->'grants');
    end if;
    update mushavo_internal.android_push_devices set token=p_token,version=p_version,session_id=sid,
        zone=zone_name,prefs=case when p_action='save' then p_prefs else prefs end,
        updated_at=clock_timestamp(),staff_role=access_record->>'staff_role',confirmed_mfa=factor
      where device=p_device and recipient=who returning * into existing;
  end if;
  if p_action='save' then
    update mushavo_internal.android_push_queue q set state='skipped',completed_at=now()
      where q.device=p_device and q.recipient=who and q.state='waiting'
        and (existing.prefs->>'enabled'='false' or existing.prefs->>
          mushavo_internal.android_preference_key(q.kind,q.route) is distinct from 'true');
  end if;
  return jsonb_build_object('registered',true,'prefs',defaults||existing.prefs);
end $$;

-- The grant transaction already serializes changes for this workspace.
-- Capture only new terms and extensions. Replayed grants and seat-only
-- changes at the same expiry do not produce a second alert. The queue
-- carries a staff grant ID internally, never a staff name or reason.
create function mushavo_internal.android_staff_grant() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.paid_through is null or new.paid_through<=now()
    or not exists(select from mushavo_internal.android_push_config where enabled)
    or public.app_access()->>'staff_role' is distinct from 'Super Admin'
    or exists(select from mushavo_internal.billing_history prior
      where prior.workspace_id=new.workspace_id and prior.id<new.id
        and prior.paid_through>=new.paid_through) then
    return null;
  end if;
  insert into mushavo_internal.android_push_queue(device,recipient,kind,route,reference,event,due_at,expires_at)
    select d.device,d.recipient,'subscription','subscription_changed',w.id::text,
      'grant:'||new.id,now(),least(now()+interval '1 day',new.paid_through)
    from public.workspaces w join public.users u on u.user_id=w.owner_id
      join mushavo_internal.android_push_devices d on d.recipient=w.owner_id
    where w.id=new.workspace_id and not w.suspended and w.plan=new.plan and w.plan=w.kind
      and w.paid_through=new.paid_through and d.prefs->'grants'='true'::jsonb
      and mushavo_internal.push_active(d)
    on conflict(device,recipient,kind,event) do nothing;
  return null;
exception when others then
  -- An unavailable notification channel must never undo a staff decision.
  raise warning 'Subscription alert skipped (SQLSTATE %)',sqlstate;
  return null;
end $$;
revoke all on function mushavo_internal.android_staff_grant() from public,anon,authenticated,service_role;
create trigger android_staff_grant after insert on mushavo_internal.billing_history
  for each row when (new.purchase_type='Staff grant' and new.invoice_id is null)
  execute function mushavo_internal.android_staff_grant();

-- Patch only the consent key, dispatch recheck and wording. Keep 068/069's
-- tap destinations, isolated test dispatch, leases and role checks intact.
do $migration$
declare
  change record;
  definition text;
begin
  for change in select * from (values
    ('mushavo_internal.claim_android_push(integer)'::regprocedure,
      $old$d.prefs->>q.kind='true'$old$,
      $new$d.prefs->>mushavo_internal.android_preference_key(q.kind,q.route)='true'$new$),
    ('mushavo_internal.check_android_event(uuid,text,text,text,text,text,uuid)'::regprocedure,
      $old$  if p_kind in ('bills','subscription') then$old$,
      $new$  if p_route='subscription_changed' then
    -- Ownership, eligibility and the current expiry may have changed while
    -- waiting. Only the newest effective grant may reach this workspace.
    return p_kind='subscription' and exists(
      select from mushavo_internal.billing_history h
        join public.workspaces w on w.id=h.workspace_id
        join public.users u on u.user_id=w.owner_id
      where h.id=split_part(p_event,':',2)::bigint and p_event='grant:'||h.id
        and h.purchase_type='Staff grant' and h.invoice_id is null
        and w.id::text=p_reference and w.owner_id=p_recipient and not w.suspended
        and w.plan=h.plan and w.plan=w.kind and w.paid_through=h.paid_through
        and w.paid_through>now());
  end if;
  if p_kind in ('bills','subscription') then$new$),
    ('mushavo_internal.android_event_copy(text)'::regprocedure,
      $old$    ('expiring','Renewal reminder',$old$,
      $new$    ('subscription_changed','Subscription update','Your subscription has changed. Open Mushavo Budget to view it.'),
    ('expiring','Renewal reminder',$new$)
  ) as changes(proc,anchor,replacement) loop
    definition:=pg_catalog.pg_get_functiondef(change.proc);
    if array_length(string_to_array(definition,change.anchor),1) is distinct from 2
      or strpos(definition,change.replacement)>0 then
      raise exception 'Check changed Android dispatch function %',change.proc;
    end if;
    execute replace(definition,change.anchor,change.replacement);
  end loop;
end $migration$;

notify pgrst,'reload schema';
commit;

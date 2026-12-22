begin;

-- One bounded startup reservation shared by both schedules. This is separate
-- from the per-delivery leases and carries no device or credential data.
alter table mushavo_internal.android_push_config add column wake_pending_until timestamptz;

-- Run exactly the maintenance/collection step of 063 before deciding whether
-- to call the sender. Both callers hold the same transaction advisory lock.
-- The minute job must discover scheduled reminders even with an empty queue.
create function mushavo_internal.prepare_android_push() returns void
language plpgsql security invoker set search_path='' as $$
declare a mushavo_internal.android_announcements;
begin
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
end $$;
revoke all on function mushavo_internal.prepare_android_push() from public,anon,authenticated,service_role;

-- Retain direct service claims and all current routing, permission, token,
-- retry and lease checks (including 069 and 070). A scheduled claim consumes
-- the reservation instead of running collection twice for one delivery.
do $migration$
declare
  src text:=pg_get_functiondef('mushavo_internal.claim_android_push(integer)'::regprocedure);
  first_line constant text:=$start$  if pg_try_advisory_xact_lock(hashtextextended('android-push-collector',0)) then
$start$;
  last_line constant text:=$stop$
  end if;
  for q in select * from mushavo_internal.android_push_queue$stop$;
  old_block text:=split_part(split_part(src,first_line,2),last_line,1);
  replacement constant text:=$new$    update mushavo_internal.android_push_config set wake_pending_until=null
      where wake_pending_until is not null;
    if not found then perform mushavo_internal.prepare_android_push(); end if;$new$;
begin
  if old_block='' or array_length(string_to_array(src,first_line),1)<>2
    or array_length(string_to_array(src,last_line),1)<>2
    or strpos(pg_get_functiondef('mushavo_internal.prepare_android_push()'::regprocedure),old_block)=0 then
    raise exception 'Review changed Android collection before moving the worker check';
  end if;
  execute replace(src,first_line||old_block||last_line,first_line||replacement||last_line);
end $migration$;

-- Keep the existing Vault checks, fixed destination and explicit validation
-- path. Only the private, privileged scheduler can call this transport.
create function mushavo_internal.send_android_push_wake(p_validate boolean) returns bigint
language plpgsql security invoker set search_path='' as $$
declare endpoint text; bearer text;
begin
 select decrypted_secret into endpoint from vault.decrypted_secrets where name='android_push_endpoint';
 if endpoint is distinct from 'https://bjmtgskdsuvkkseiarrk.supabase.co/functions/v1/android-push'
   or not exists(select from vault.secrets where name='android_push_fcm') then return null; end if;
 select decrypted_secret into strict bearer from vault.decrypted_secrets where name='android_push_cron';
 return net.http_post(url:=endpoint,headers:=jsonb_build_object('Content-Type','application/json','Authorization','Bearer '||bearer),
   body:=case when p_validate then '{"validate_only":true}'::jsonb else '{}'::jsonb end,timeout_milliseconds:=80000);
end $$;
revoke all on function mushavo_internal.send_android_push_wake(boolean) from public,anon,authenticated,service_role;

create or replace function mushavo_internal.android_push_tick(p_validate boolean default false) returns bigint
language plpgsql security definer set search_path='' as $$
declare request_id bigint;
begin
  if p_validate is null then return null; end if;
  if p_validate then return mushavo_internal.send_android_push_wake(true); end if;
  if not pg_try_advisory_xact_lock(hashtextextended('android-push-collector',0)) then return null; end if;
  if not exists(select from mushavo_internal.android_push_config where enabled) then return null; end if;

  perform mushavo_internal.prepare_android_push();
  -- Keep collecting a reminder that just became due across a minute boundary,
  -- even when another invocation has already started the sender.
  if exists(select from mushavo_internal.android_push_config
      where wake_pending_until>clock_timestamp()) then return null; end if;
  if not exists(select from mushavo_internal.android_push_queue
      where state='waiting' and due_at<=now() and expires_at>now() and attempts<5) then return null; end if;

  request_id:=mushavo_internal.send_android_push_wake(false);
  if request_id is not null then
    -- pg_net sends after commit. Coalesce adjacent fast and minute ticks until
    -- claim, or expire before the next five-second pass if startup fails.
    update mushavo_internal.android_push_config
      set wake_pending_until=clock_timestamp()+interval '4 seconds';
  end if;
  return request_id;
end $$;
revoke all on function mushavo_internal.android_push_tick(boolean) from public,anon,authenticated,service_role;

-- 077 still filters fast checks cheaply. Both existing cron jobs keep their
-- schedules. No client, Edge Function, endpoint or public RPC changes.
commit;

begin;
do $$begin
 if public.android_push_credentials('wrong') is not null or public.android_push_credentials(null) is not null
    or has_function_privilege('anon','public.android_push_credentials(text)','execute')
    or has_function_privilege('authenticated','public.android_push_credentials(text)','execute')
    or has_function_privilege('authenticated','mushavo_internal.android_push_tick(boolean)','execute')
    or has_function_privilege('service_role','mushavo_internal.android_push_tick(boolean)','execute')
    or not has_function_privilege('service_role','public.android_push_credentials(text)','execute')
    or mushavo_internal.android_push_tick(false) is not null
    or mushavo_internal.android_push_tick(true) is not null then
    raise exception 'Android scheduler not isolated';
 end if;
 if public.android_push_credentials((select decrypted_secret from vault.decrypted_secrets where name='android_push_cron'))
   is distinct from '{}'::jsonb then raise exception 'unexpected Firebase configuration'; end if;
end$$;

-- Only on the isolated stack. Replace the HTTP worker with a marker for the
-- duration of this transaction. Do not enqueue requests or install credentials.
create or replace function mushavo_internal.android_push_tick(p_validate boolean default false)
returns bigint language sql security invoker set search_path='' as $$
  select case when not p_validate then 77::bigint end
$$;
create function pg_temp.check_wake(expected boolean, scenario text)
returns void language plpgsql as $$
begin
  if mushavo_internal.android_push_fast_tick() is distinct from
     (case when expected then 77::bigint end) then
    raise exception 'Android dispatch check failed for %',scenario;
  end if;
end $$;
do $$
declare
  actor uuid:=gen_random_uuid(); sid uuid:=gen_random_uuid(); phone uuid:=gen_random_uuid();
  notice uuid:=gen_random_uuid(); qid uuid:=gen_random_uuid();
begin
  if not exists(select from cron.job where active and jobname='mushavo-android-push'
        and schedule='* * * * *' and command like '%android_push_tick()%')
    or not exists(select from cron.job where active and jobname='mushavo-android-push-fast'
        and schedule='5 seconds' and command like '%android_push_fast_tick()%')
    or has_function_privilege('anon','mushavo_internal.android_push_fast_tick()','execute')
    or has_function_privilege('authenticated','mushavo_internal.android_push_fast_tick()','execute')
    or has_function_privilege('service_role','mushavo_internal.android_push_fast_tick()','execute') then
    raise exception 'Missing scheduler or client access to Android dispatch';
  end if;
  insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data)
    values(actor,'dispatch-fixture@example.invalid',now(),'{}');
  insert into auth.sessions(id,user_id,created_at) values(sid,actor,now());
  insert into mushavo_internal.android_changes(event) values('signup:'||actor);
  update mushavo_internal.android_push_config set enabled=true;
  perform pg_temp.check_wake(false,'unregistered installation');
  insert into mushavo_internal.android_push_devices(device,recipient,session_id,token,version,prefs)
    values(phone,actor,sid,'fixture-'||phone,'1.3.13','{"enabled":true}');
  perform pg_temp.check_wake(true,'new event');
  delete from mushavo_internal.android_changes where event='signup:'||actor;
  perform pg_temp.check_wake(false,'idle device');

  insert into mushavo_internal.android_push_queue(id,device,recipient,kind,route,reference,event,due_at,expires_at)
    values(qid,phone,actor,'updates','test','','test:'||sid||':fixture',now(),now()+interval '10 minutes');
  update mushavo_internal.android_push_config set enabled=false;
  perform pg_temp.check_wake(false,'sender disabled');
  update mushavo_internal.android_push_config set enabled=true;
  perform pg_temp.check_wake(true,'immediate test');
  update mushavo_internal.android_push_queue set state='sending',lease_until=now()+interval '3 minutes' where id=qid;
  perform pg_temp.check_wake(false,'in flight');
  update mushavo_internal.android_push_queue set state='waiting',attempts=1,due_at=now()+interval '1 minute' where id=qid;
  perform pg_temp.check_wake(false,'retry backoff');
  update mushavo_internal.android_push_queue set due_at=now() where id=qid;
  perform pg_temp.check_wake(true,'retry due');
  update mushavo_internal.android_push_queue set attempts=5 where id=qid;
  perform pg_temp.check_wake(false,'attempts exhausted');
  update mushavo_internal.android_push_queue set attempts=1,expires_at=now() where id=qid;
  perform pg_temp.check_wake(false,'expired');

  delete from mushavo_internal.android_push_devices where device=phone;
  insert into mushavo_internal.android_announcements(id,author,audience,title,body,scheduled_at)
    values(notice,actor,'all','Fixture','Fixture',now()+interval '2 minutes');
  perform pg_temp.check_wake(false,'future announcement');
  update mushavo_internal.android_announcements set scheduled_at=now() where id=notice;
  perform pg_temp.check_wake(true,'due announcement with empty audience');
  update mushavo_internal.android_announcements set cancelled_at=now() where id=notice;
  perform pg_temp.check_wake(false,'cancelled announcement');
  update mushavo_internal.android_announcements set cancelled_at=null,expanded_at=now() where id=notice;
  perform pg_temp.check_wake(false,'expanded announcement');
end $$;
rollback;

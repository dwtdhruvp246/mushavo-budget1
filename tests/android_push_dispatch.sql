begin;
set local timezone='UTC';
-- A real worker sees committed signups. Finish the deferred profile trigger
-- in this rolled-back fixture before testing device eligibility.
set constraints all immediate;
do $$begin
 if public.android_push_credentials('wrong') is not null or public.android_push_credentials(null) is not null
    or has_function_privilege('anon','public.android_push_credentials(text)','execute')
    or has_function_privilege('authenticated','public.android_push_credentials(text)','execute')
    or has_function_privilege('authenticated','mushavo_internal.android_push_tick(boolean)','execute')
    or has_function_privilege('service_role','mushavo_internal.android_push_tick(boolean)','execute')
    or not has_function_privilege('service_role','public.android_push_credentials(text)','execute')
    or mushavo_internal.android_push_tick(false) is not null
     or mushavo_internal.android_push_tick(true) is not null
     or exists(select from unnest(array['anon','authenticated','service_role']) as r(role_name)
       where has_function_privilege(role_name,'mushavo_internal.prepare_android_push()','execute')
          or has_function_privilege(role_name,'mushavo_internal.send_android_push_wake(boolean)','execute')
          or has_function_privilege(role_name,'mushavo_internal.android_push_tick(boolean)','execute'))
     or not has_function_privilege('service_role','public.claim_android_push(integer)','execute') then
    raise exception 'Android scheduler not isolated';
 end if;
 if public.android_push_credentials((select decrypted_secret from vault.decrypted_secrets where name='android_push_cron'))
   is distinct from '{}'::jsonb then raise exception 'unexpected Firebase configuration'; end if;
end$$;

-- Replace only the transport. Both real schedule paths, collection,
-- validation routing and leases run without sending a single HTTP request.
create or replace function mushavo_internal.send_android_push_wake(p_validate boolean)
returns bigint language sql security invoker set search_path='' as $$
  select case when p_validate then 78::bigint else 77::bigint end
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
  manager uuid:=gen_random_uuid(); family uuid:=gen_random_uuid();
  batch jsonb; first_lease uuid;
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
  if mushavo_internal.android_push_tick(true) is distinct from 78::bigint
     or mushavo_internal.android_push_tick(null) is not null then
    raise exception 'Explicit transport validation must remain independent of the schedule';
  end if;
  insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data)
    values(actor,'dispatch-fixture@example.invalid',now(),'{}');
  if not mushavo_internal.push_identity(actor) then
    raise exception 'Test customer has no eligible profile'; end if;
  insert into auth.sessions(id,user_id,created_at) values(sid,actor,now());
  insert into mushavo_internal.android_changes(event) values('signup:'||actor);
  update mushavo_internal.android_push_config set enabled=true;
  perform pg_temp.check_wake(false,'unregistered installation');
  insert into mushavo_internal.android_push_devices(device,recipient,session_id,token,version,prefs)
    values(phone,actor,sid,'fixture-'||phone,'1.3.13','{"enabled":true}');
  perform pg_temp.check_wake(false,'event with no eligible recipient');
  if exists(select from mushavo_internal.android_changes where event='signup:'||actor) then
    raise exception 'An untargeted change must still be consumed locally';
  end if;
  perform pg_temp.check_wake(false,'idle device');
  for n in 1..60 loop
    if mushavo_internal.android_push_tick() is not null then
      raise exception 'Idle registered device woke the minute sender';
    end if;
  end loop;

  insert into mushavo_internal.android_push_queue(id,device,recipient,kind,route,reference,event,due_at,expires_at)
    values(qid,phone,actor,'updates','test','','test:'||sid||':fixture',now(),now()+interval '10 minutes');
  update mushavo_internal.android_push_config set enabled=false;
  perform pg_temp.check_wake(false,'sender disabled');
  if mushavo_internal.android_push_tick() is not null then raise exception 'Sender disabled'; end if;
  update mushavo_internal.android_push_config set enabled=true;
  perform pg_temp.check_wake(true,'immediate test');
  perform pg_temp.check_wake(false,'overlapping fast ticks');
  if mushavo_internal.android_push_tick() is not null then raise exception 'Overlapping minute wake'; end if;
  update mushavo_internal.android_push_config set wake_pending_until=clock_timestamp()-interval '1 second';
  perform pg_temp.check_wake(true,'wake lost before claim');
  batch:=public.claim_android_push(10);
  first_lease:=(batch->0->>'lease')::uuid;
  if exists(select from mushavo_internal.android_push_config where wake_pending_until is not null)
     then raise exception 'The claim did not consume its startup reservation'; end if;
  if jsonb_array_length(batch)<>1 or (batch->0->>'id')::uuid is distinct from qid or first_lease is null
     then raise exception 'Eligible test notification did not receive a delivery lease'; end if;
  perform pg_temp.check_wake(false,'in flight');
  if mushavo_internal.android_push_tick() is not null then raise exception 'Active lease woke sender'; end if;
  update mushavo_internal.android_push_queue set lease_until=now()-interval '1 second' where id=qid;
  if mushavo_internal.android_push_tick() is distinct from 77::bigint then raise exception 'Lost expired lease'; end if;
  batch:=public.claim_android_push(10);
  if (batch->0->>'id')::uuid is distinct from qid or (batch->0->>'lease')::uuid=first_lease
      or public.finish_android_push(qid,first_lease,'accepted',0) then raise exception 'Reused stale lease'; end if;
  if not public.finish_android_push(qid,(batch->0->>'lease')::uuid,'retry',120) then
    raise exception 'Retry was not saved'; end if;
  perform pg_temp.check_wake(false,'retry backoff');
  if mushavo_internal.android_push_tick() is not null then raise exception 'Wake before retry deadline'; end if;
  update mushavo_internal.android_push_queue set due_at=now() where id=qid;
  perform pg_temp.check_wake(true,'retry due');
  perform public.claim_android_push(10);
  update mushavo_internal.android_push_queue set state='waiting',lease=null,lease_until=null,attempts=5 where id=qid;
  perform pg_temp.check_wake(false,'attempts exhausted');
  if mushavo_internal.android_push_tick() is not null then raise exception 'Exhausted retry woke sender'; end if;
  if not exists(select from mushavo_internal.android_push_queue where id=qid and state='failed') then
    raise exception 'Exhausted delivery was not finalized'; end if;
  update mushavo_internal.android_push_queue set state='waiting',completed_at=null,attempts=1,expires_at=now() where id=qid;
  perform pg_temp.check_wake(false,'expired');
  if mushavo_internal.android_push_tick() is not null then raise exception 'Expired work woke sender'; end if;
  if not exists(select from mushavo_internal.android_push_queue where id=qid and state='failed') then
    raise exception 'Expired delivery was not finalized'; end if;

  -- Even with no queued event, the minute job must discover the scheduled
  -- three-day renewal reminder. Midnight UTC makes this independent of CI time.
  update mushavo_internal.android_push_devices set prefs='{"enabled":true,"subscription":true}' where device=phone;
  insert into public.workspaces(id,owner_id,name,kind,currency,plan,paid_through,seats)
    values(family,actor,'Fixture family','Family','USD','Family',current_date+3,5);
  if mushavo_internal.android_push_tick() is distinct from 77::bigint then
    raise exception 'Scheduled renewal was not collected'; end if;
  batch:=public.claim_android_push(10);
  if jsonb_array_length(batch)<>1 or batch->0->>'route' is distinct from 'expiring' then
    raise exception 'Scheduled reminder claim failed'; end if;
  perform public.finish_android_push((batch->0->>'id')::uuid,(batch->0->>'lease')::uuid,'accepted',0);
  if mushavo_internal.android_push_tick() is not null then raise exception 'Repeated scheduled reminder'; end if;

  delete from mushavo_internal.android_push_devices where device=phone;
  insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data)
    values(manager,'manager-dispatch@example.invalid',now(),'{"staff_only":true}');
  insert into public.staff(user_id,role) values(manager,'Super Admin');
  insert into mushavo_internal.android_announcements(id,author,audience,title,body,scheduled_at)
    values(notice,manager,'all','Fixture','Fixture',now()+interval '2 minutes');
  perform pg_temp.check_wake(false,'future announcement');
  update mushavo_internal.android_announcements set scheduled_at=now() where id=notice;
  perform pg_temp.check_wake(false,'due announcement with empty audience');
  if not exists(select from mushavo_internal.android_announcements where id=notice and expanded_at is not null) then
    raise exception 'Empty audience announcement must be closed locally'; end if;
  update mushavo_internal.android_announcements set cancelled_at=now() where id=notice;
  perform pg_temp.check_wake(false,'cancelled announcement');
  update mushavo_internal.android_announcements set cancelled_at=null,expanded_at=now() where id=notice;
  perform pg_temp.check_wake(false,'expanded announcement');

  -- A matching new change is collected by the fast path, without waiting a minute.
  sid:=gen_random_uuid();
  insert into auth.sessions(id,user_id,created_at) values(sid,manager,now());
  insert into mushavo_internal.android_push_devices(device,recipient,session_id,token,version,prefs,staff_role,confirmed_mfa)
    values(phone,manager,sid,'fixture-'||phone,'1.3.13','{"enabled":true,"admin":true}','Super Admin',true);
  insert into mushavo_internal.android_changes(event) values('signup:'||actor);
  perform pg_temp.check_wake(true,'new eligible signup event');
  batch:=public.claim_android_push(10);
  if jsonb_array_length(batch)<>1 or batch->0->>'route' is distinct from 'staff_signup' then
    raise exception 'New event did not reach the intended admin'; end if;
  perform pg_temp.check_wake(false,'already leased event');
end $$;
rollback;

-- Controls 10–24, 48–49, 58–59, 78–89, 96, 106–119.
-- Isolated database only. Replace the transport before any queue operation.
begin;
set local timezone='UTC';
set local plpgsql.check_asserts=on;
set constraints all immediate;
create temp table closure_wakes(observed_at timestamptz default now()) on commit drop;
create or replace function mushavo_internal.dispatch_reminder_worker() returns void
language plpgsql security invoker set search_path='' as $$
begin
  insert into pg_temp.closure_wakes default values;
  update mushavo_internal.reminder_transport set probed_at=now() where singleton;
end $$;

do $test$
declare
  req uuid:=gen_random_uuid(); person uuid:=gen_random_uuid(); receipt uuid:=gen_random_uuid();
  team_req uuid:=gen_random_uuid();
begin
  assert not exists(select from unnest(array['anon','authenticated','service_role']) as x(role_name)
    where has_function_privilege(role_name,'mushavo_internal.reminder_tick()','execute'));
  update mushavo_internal.reminder_transport set probed_at=now(),closure_wake_slot=null;
  update mushavo_internal.notice_mail_config set enabled_at=now()-interval '1 hour';
  perform mushavo_internal.reminder_tick();
  assert not exists(select from pg_temp.closure_wakes),'Healthy idle transport woke';

  -- Ineligible records must not generate empty worker requests.
  insert into mushavo_internal.closures(user_id,kind,status,created_at,confirmed_at,due_at)
    values(gen_random_uuid(),'account','Pending verification',now()-interval '31 days',null,now()),
      (gen_random_uuid(),'workspace','Cancelled',now()-interval '31 days',now()-interval '30 days',now()),
      (gen_random_uuid(),'account','Scheduled',now()-interval '31 days',null,now()),
      (gen_random_uuid(),'account','Scheduled',now()-interval '31 days',now()-interval '29 days',now()),
      (gen_random_uuid(),'account','Scheduled',now()-interval '29 days',now()-interval '30 days',now()),
      (gen_random_uuid(),'account','Scheduled',now()-interval '31 days',now()-interval '30 days',now()+interval '1 minute'),
      (gen_random_uuid(),'transfer','Awaiting acceptance',now()-interval '31 days',now()-interval '30 days',now());
  perform mushavo_internal.reminder_tick();
  assert not exists(select from pg_temp.closure_wakes),'Ineligible request woke worker';

  insert into mushavo_internal.closures(id,user_id,kind,status,created_at,confirmed_at,due_at)
    values(req,person,'account','Scheduled',now()-interval '31 days',now()-interval '30 days',now());
  perform mushavo_internal.reminder_tick();
  perform mushavo_internal.reminder_tick();
  assert (select count(*)=1 from pg_temp.closure_wakes),'Missing or duplicate closure-only wake';
  assert (select status='Scheduled' and lease is null from mushavo_internal.closures where id=req),
    'Scheduler claimed a deletion';

  update mushavo_internal.closures set status='Processing',lease=gen_random_uuid(),
    lease_until=now()+interval '5 minutes' where id=req;
  insert into mushavo_internal.notice_mail(id,kind,source,recipient,deleted_address,closure_request,closure_event,deadline,next_attempt)
    values(receipt,'deletion_completed',person,person,'receipt@example.invalid',req,'held',
      now()+interval '24 hours',now()+interval '24 hours');
  update mushavo_internal.reminder_transport set closure_wake_slot=closure_wake_slot-interval '5 minutes';
  perform mushavo_internal.reminder_tick();
  assert (select count(*)=1 from pg_temp.closure_wakes),'Active lease or held receipt woke worker';
  update mushavo_internal.closures set lease_until=now() where id=req;
  perform mushavo_internal.reminder_tick();
  assert (select count(*)=2 from pg_temp.closure_wakes),'Expired lease missed a quiet retry';
  assert (select state='waiting' and closure_event='held' and deadline=now()+interval '24 hours'
    from mushavo_internal.notice_mail where id=receipt),'Retry released or extended receipt';

  -- A prolonged outage cannot extend address retention. The job still retries.
  update mushavo_internal.notice_mail set created_at=now()-interval '24 hours',deadline=now(),next_attempt=now() where id=receipt;
  update mushavo_internal.reminder_transport set closure_wake_slot=closure_wake_slot-interval '5 minutes';
  perform mushavo_internal.reminder_tick();
  assert (select count(*)=3 from pg_temp.closure_wakes),'Receipt expiry stopped retries';
  assert (select state='cancelled' and deleted_address is null from mushavo_internal.notice_mail where id=receipt),
    'Expired receipt retained an address';
  update mushavo_internal.closures set status='Completed' where id=req;
  perform mushavo_internal.closure_notify(req,person,'completed');
  assert (select state='cancelled' and deleted_address is null from mushavo_internal.notice_mail where id=receipt),
    'Completion revived expired receipt';

  insert into mushavo_internal.closures(id,user_id,kind,workspace_id,status,created_at,confirmed_at,due_at)
    values(team_req,gen_random_uuid(),'workspace',gen_random_uuid(),'Scheduled',
      now()-interval '31 days',now()-interval '30 days',now());
  update mushavo_internal.reminder_transport set closure_wake_slot=closure_wake_slot-interval '5 minutes';
  perform mushavo_internal.reminder_tick();
  assert (select count(*)=4 from pg_temp.closure_wakes),'Due workspace missed a quiet wake';
  -- Existing mail takes priority even in a slot that already had a closure.
  insert into mushavo_internal.notice_mail(kind,source,recipient,deadline)
    values('welcome',gen_random_uuid(),gen_random_uuid(),now()+interval '1 hour');
  perform mushavo_internal.reminder_tick();
  assert (select count(*)=5 from pg_temp.closure_wakes),'Closure rate limit blocked regular mail';
  update mushavo_internal.notice_mail set state='cancelled' where state='waiting' and kind='welcome';
  update mushavo_internal.closures set status='Completed' where id=team_req;
  update mushavo_internal.reminder_transport set probed_at=now()-interval '6 hours';
  perform mushavo_internal.reminder_tick();
  assert (select count(*)=6 from pg_temp.closure_wakes),'Idle transport probe no longer runs';
end $test$;
rollback;

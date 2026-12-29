-- Controls 10–24, 36, 38–40, 48–49, 58–59, 78–82, 96, 106–116 and 119.
-- Use fictional customers and replace only the wake, never contact a sender.
begin;
set local timezone='Pacific/Auckland';
set local plpgsql.check_asserts=on;
set constraints all immediate;
create temp table minute_wakes(called boolean default true) on commit drop;
create or replace function mushavo_internal.dispatch_reminder_worker() returns void
language plpgsql security invoker set search_path='' as $$
begin
  insert into pg_temp.minute_wakes default values;
end $$;

do $$
declare
  actor uuid:=gen_random_uuid(); home uuid; family uuid:=gen_random_uuid();
  rent uuid:=gen_random_uuid(); paid uuid:=gen_random_uuid(); shared_bill uuid:=gen_random_uuid();
  addr text:='minute-reminders@example.invalid';
  local_day_1 date:='2026-10-31';
  tick timestamptz:='2026-10-31 23:59:02 Asia/Kathmandu';
begin
  assert exists(select from cron.job where active and jobname='mushavo-bill-reminders-minute'
    and schedule='* * * * *' and command like '%reminder_minute_tick()%');
  assert exists(select from cron.job where active and jobname='mushavo-bill-reminders'
    and schedule='*/5 * * * *' and command like '%reminder_tick()%');
  assert not exists(select from unnest(array['anon','authenticated','service_role']) as x(role_name)
    where has_function_privilege(role_name,'mushavo_internal.reminder_minute_tick(timestamptz)','execute'));

  insert into auth.users(id,email,email_confirmed_at) values(actor,addr,now());
  select id into strict home from public.workspaces where owner_id=actor and kind='Personal';
  insert into public.workspaces(id,owner_id,name,kind,plan,currency,seats,paid_through)
    values(family,actor,'Family fixture','Family','Family','USD',5,now()+interval '1 year');
  perform set_config('request.jwt.claim.sub',actor::text,true);
  perform public.save_dashboard_schedule(rent,false,home,'Fixture',20,'USD','Other',null,
    'Once-off',1,local_day_1+1,1,'');
  perform public.save_dashboard_schedule(paid,false,home,'Paid fixture',10,'USD','Other',null,
    'Once-off',1,local_day_1,0,'');
  perform public.record_payment(gen_random_uuid(),paid,local_day_1,local_day_1,10,'Cash','Settled');
  perform public.save_dashboard_schedule(shared_bill,false,family,'Family fixture',5,'USD','Other',actor,
    'Once-off',1,local_day_1+2,2,'');
  insert into public.reminder_preferences(recipient,workspace_id,enabled,timezone,local_time,verified_at,verified_address_hash)
    values(actor,home,true,'Asia/Kathmandu','23:59',now(),sha256(convert_to(addr,'UTF8'))),
          (actor,family,true,'America/New_York','01:01',now(),sha256(convert_to(addr,'UTF8')));
  -- Ignore any unrelated account welcome wake from fixture creation.
  truncate pg_temp.minute_wakes;

  -- The main sweep cannot reach 23:59. Run twice in that minute, then step
  -- across local midnight into the next day and through the end of the window.
  perform mushavo_internal.reminder_minute_tick(tick-interval '24 hours');
  perform mushavo_internal.reminder_minute_tick(tick-interval '1 minute');
  assert not exists(select from pg_temp.minute_wakes);
  perform mushavo_internal.reminder_minute_tick(tick);
  perform mushavo_internal.reminder_minute_tick(tick+interval '40 seconds');
  perform mushavo_internal.reminder_minute_tick(tick+interval '1 minute');
  assert (select count(*)=1 from pg_temp.minute_wakes);
  assert exists(select from mushavo_internal.reminder_deliveries
    where bill_id=rent and local_day=local_day_1 and nominal=local_day_1+1 and state='waiting');
  perform mushavo_internal.reminder_minute_tick(tick+interval '24 hours');
  perform mushavo_internal.reminder_minute_tick(tick+interval '48 hours');
  assert (select count(*)=2 from mushavo_internal.reminder_deliveries where bill_id=rent);
  assert not exists(select from mushavo_internal.reminder_deliveries where bill_id=paid);
  assert (select count(*)=2 from pg_temp.minute_wakes);

  -- In New York the clock repeats 01:01 on November 1. A single eligible
  -- bill gets one reminder per day despite the extra hour.
  perform mushavo_internal.reminder_minute_tick('2026-10-31 05:01:00+00');
  perform mushavo_internal.reminder_minute_tick('2026-11-01 05:01:00+00');
  perform mushavo_internal.reminder_minute_tick('2026-11-01 06:01:00+00');
  perform mushavo_internal.reminder_minute_tick('2026-11-02 05:01:00+00');
  assert (select count(*)=2 from mushavo_internal.reminder_deliveries where bill_id=shared_bill);
  perform mushavo_internal.reminder_minute_tick('2026-11-02 06:01:00+00');
  assert (select count(distinct local_day)=3 from mushavo_internal.reminder_deliveries where bill_id=shared_bill);
  assert (select count(*)=5 from pg_temp.minute_wakes);

  -- At a five-minute boundary only the original sweep should wake. An
  -- explicit opt-out overrides a previously selected minute.
  update public.reminder_preferences set local_time='09:05' where workspace_id=home;
  delete from mushavo_internal.reminder_deliveries where bill_id=rent;
  perform mushavo_internal.reminder_minute_tick('2026-10-31 09:05 Asia/Kathmandu');
  update public.reminder_preferences set local_time='09:06',enabled=false where workspace_id=home;
  perform mushavo_internal.reminder_minute_tick('2026-10-31 09:06 Asia/Kathmandu');
  assert not exists(select from mushavo_internal.reminder_deliveries where bill_id=rent);
  assert (select count(*)=5 from pg_temp.minute_wakes);
end $$;
rollback;

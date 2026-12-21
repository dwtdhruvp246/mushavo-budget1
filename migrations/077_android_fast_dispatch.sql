begin;

-- The minute job still collects reminders and recovers expired leases.
-- Between those runs, wake the same authenticated worker only for due work.
-- Consent, recipient checks, leases and retry rules stay in the normal sender.
create function mushavo_internal.android_push_fast_tick() returns bigint
language sql volatile security invoker set search_path='' as $$
  select mushavo_internal.android_push_tick(false)
  where exists(select from mushavo_internal.android_push_config where enabled)
    and (
      exists(select from mushavo_internal.android_push_queue
        where state='waiting' and due_at<=now() and expires_at>now() and attempts<5)
      or exists(select from mushavo_internal.android_announcements
        where scheduled_at<=now() and expanded_at is null and cancelled_at is null)
      or (exists(select from mushavo_internal.android_changes)
          and exists(select from mushavo_internal.android_push_devices))
    )
$$;
revoke all on function mushavo_internal.android_push_fast_tick()
  from public,anon,authenticated,service_role;

-- Leave a second on either side of the regular tick to avoid a second wake
-- while its worker starts. No network request is made on an idle fast check.
select cron.schedule('mushavo-android-push-fast','5 seconds',$job$
  select mushavo_internal.android_push_fast_tick()
  where extract(second from now())>=1 and extract(second from now())<59
$job$);
commit;

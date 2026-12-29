begin;

-- Keep the existing five-minute sweep for catch-up, retries, mail from other
-- queues and closure processing. In between, only check bill reminders whose
-- local delivery minute has just arrived, including 23:56 through 23:59.
create function mushavo_internal.reminder_minute_tick(p_at timestamptz default now())
returns void language plpgsql security invoker set search_path='' set timezone='UTC' as $$
begin
  if extract(minute from p_at)::int % 5 = 0 then return; end if;

  with due as materialized (
    select p.id from public.reminder_preferences p
    where p.enabled and date_trunc('minute',p_at at time zone p.timezone)::time=p.local_time
  )
  insert into mushavo_internal.reminder_deliveries(preference,bill_id,nominal,local_day,kind)
    select c.preference,c.bill_id,c.nominal,c.local_day,'due'
    from due cross join lateral mushavo_internal.reminder_candidates(p_at,due.id) c
    on conflict do nothing;
  -- The daily key also protects repeated DST minutes and racing sweeps.
  -- The existing worker rechecks eligibility when it leases the message.
  if found then
    begin
      perform mushavo_internal.dispatch_reminder_worker();
    exception when others then
      -- Preserve the queue entry for the regular retry if the wake fails.
      raise warning 'Bill reminder dispatch deferred (SQLSTATE %)',sqlstate;
    end;
  end if;
end $$;
revoke all on function mushavo_internal.reminder_minute_tick(timestamptz)
  from public,anon,authenticated,service_role;

select cron.schedule('mushavo-bill-reminders-minute','* * * * *',
  'select mushavo_internal.reminder_minute_tick()');
commit;

begin;

-- pg_net starts the HTTP request only after the transaction commits. The worker
-- can then see the delivery and claim it through the existing lease.
create function mushavo_internal.dispatch_reminder_worker() returns void
language plpgsql security invoker set search_path='' as $$
declare endpoint text; token text;
begin
  select decrypted_secret into endpoint from vault.decrypted_secrets where name='mushavo_reminder_endpoint';
  if endpoint is null then return; end if;
  select decrypted_secret into strict token from vault.decrypted_secrets where name='mushavo_reminder_cron_token';
  perform net.http_post(url:=endpoint, headers:=jsonb_build_object('Content-Type','application/json','X-Mushavo-Job',token),
    body:='{}'::jsonb, timeout_milliseconds:=22000);
  update mushavo_internal.reminder_transport set probed_at=now() where singleton;
end $$;

create function mushavo_internal.dispatch_new_verification() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  perform mushavo_internal.dispatch_reminder_worker();
  return null;
exception when others then
  -- Keep the delivery queued for the scheduled retry if the HTTP queue is unavailable.
  raise warning 'Reminder verification dispatch deferred (SQLSTATE %)', sqlstate;
  return null;
end $$;
revoke all on function mushavo_internal.dispatch_reminder_worker(),mushavo_internal.dispatch_new_verification() from public,anon,authenticated;

create trigger dispatch_new_reminder_verification
after insert on mushavo_internal.reminder_deliveries
for each row when (new.kind='verify' and new.state='waiting')
execute function mushavo_internal.dispatch_new_verification();

create or replace function mushavo_internal.reminder_tick() returns void
language plpgsql security definer set search_path='' as $$
begin
  perform mushavo_internal.enqueue_reminders();
  if not exists(select from mushavo_internal.reminder_deliveries where state='waiting' and next_attempt<=now())
    and exists(select from mushavo_internal.reminder_transport where probed_at>now()-interval '6 hours') then return; end if;
  perform mushavo_internal.dispatch_reminder_worker();
end $$;

-- Serve short-lived codes before a backlog of ordinary due reminders.
create or replace function public.claim_bill_reminder(p_token text) returns jsonb language plpgsql security definer set search_path='' as $$
declare d mushavo_internal.reminder_deliveries; p public.reminder_preferences; v mushavo_internal.reminder_verification; addr text; eligible boolean;
begin
 if not exists(select from vault.decrypted_secrets where name='mushavo_reminder_cron_token' and decrypted_secret=p_token)
   then raise insufficient_privilege using message='Scheduler authorization required.'; end if;
 for d in select queued.* from mushavo_internal.reminder_deliveries queued where queued.state='waiting' and queued.next_attempt<=now()
    order by (queued.kind='verify') desc,queued.next_attempt,queued.id
    limit 50 for update skip locked loop
   select * into strict p from public.reminder_preferences where id=d.preference;
   select * into v from mushavo_internal.reminder_verification where preference=p.id;
   select lower(u.email) into addr from auth.users u join public.users cu on cu.user_id=u.id join public.workspaces w on w.id=p.workspace_id
     where u.id=p.recipient and mushavo_internal.workspace_writable(w.id) and (w.owner_id=u.id or (w.kind='Family' and exists(select from public.members m where m.workspace_id=w.id and m.user_id=u.id)));
   if d.kind='verify' then eligible:=v.expires>now() and v.address_hash=sha256(convert_to(addr,'UTF8'))
     and d.code is not null and v.digest=sha256(convert_to(d.code,'UTF8')) and not p.enabled;
   else eligible:=exists(select from mushavo_internal.reminder_candidates(now(),p.id) c where c.bill_id=d.bill_id and c.nominal=d.nominal and c.local_day=d.local_day); end if;
   if addr is null or eligible is not true then update mushavo_internal.reminder_deliveries set state='cancelled',code=null where id=d.id; continue; end if;
   update mushavo_internal.reminder_deliveries set state='sending',leased_at=now(),lease=gen_random_uuid(),attempts=attempts+1 where id=d.id returning * into d;
   return jsonb_build_object('id',d.id,'lease',d.lease,'kind',d.kind,'to',addr,'code',d.code,'workspace',p.workspace_id,'bill',d.bill_id,'nominal',d.nominal,'unsubscribe',v.unsubscribe_key);
 end loop;
 return null;
end $$;

commit;

begin;
create table public.reminder_preferences(
  id uuid primary key default gen_random_uuid(),workspace_id uuid not null references public.workspaces on delete cascade,
  recipient uuid not null references auth.users on delete cascade, enabled boolean not null default false,
  timezone text not null, local_time time not null, verified_at timestamptz, verified_address_hash bytea,
  unique(workspace_id,recipient)
);
create table mushavo_internal.reminder_verification(
  preference uuid primary key references public.reminder_preferences on delete cascade, digest bytea not null, address_hash bytea not null,
  expires timestamptz not null, attempts integer not null default 0,requested_at timestamptz not null default now(),
  unsubscribe_key uuid not null default gen_random_uuid() unique
);
create table mushavo_internal.reminder_deliveries(
  id uuid primary key default gen_random_uuid(),preference uuid not null references public.reminder_preferences on delete cascade,
  bill_id uuid references public.bills on delete cascade, nominal date, local_day date not null, kind text not null,
  state text not null default 'waiting' check(state in('waiting','sending','sent','cancelled','unknown','failed')),
  code text, attempts int not null default 0, next_attempt timestamptz not null default now(), lease uuid, leased_at timestamptz,provider_id text,
  unique(preference,bill_id,nominal,local_day),check((kind='verify' and bill_id is null) or (kind='due' and bill_id is not null and nominal is not null))
);
create index reminder_due_work on mushavo_internal.reminder_deliveries(state,next_attempt);
create index reminder_consumers on public.reminder_preferences(recipient,workspace_id);
alter table public.reminder_preferences enable row level security;
alter table mushavo_internal.reminder_deliveries enable row level security;
alter table mushavo_internal.reminder_verification enable row level security;
revoke all on public.reminder_preferences,mushavo_internal.reminder_deliveries,mushavo_internal.reminder_verification from public,anon,authenticated;
grant select on public.reminder_preferences to authenticated;
create policy my_reminder on public.reminder_preferences for select to authenticated using(recipient=(select auth.uid()) and public.member_role(workspace_id) is not null);

create table mushavo_internal.reminder_transport(singleton boolean primary key default true check(singleton),ready_at timestamptz,probed_at timestamptz);
insert into mushavo_internal.reminder_transport(singleton) values(true);
alter table mushavo_internal.reminder_transport enable row level security;
revoke all on mushavo_internal.reminder_transport from public,anon,authenticated;
create function public.reminder_sender_available() returns boolean language sql stable security definer set search_path='' as $$
 select coalesce((select ready_at>now()-interval '25 hours' from mushavo_internal.reminder_transport where singleton),false)
$$;
create function public.reminder_sender_online() returns void language sql security definer set search_path='' as $$
 update mushavo_internal.reminder_transport set ready_at=now() where singleton
$$;
revoke all on function public.reminder_sender_available(),public.reminder_sender_online() from public,anon,authenticated;
grant execute on function public.reminder_sender_available() to authenticated;
grant execute on function public.reminder_sender_online() to service_role;
create function public.reminder_settings(p_workspace uuid,p_action text,p_zone text,p_time time,p_code text default null) returns text
language plpgsql security definer set search_path='' as $$
declare p public.reminder_preferences; v mushavo_internal.reminder_verification; addr text; hashed bytea; secret text;
begin
  if auth.uid() is null then raise insufficient_privilege; end if;
  if p_action='off' then
    update public.reminder_preferences set enabled=false,verified_at=null,verified_address_hash=null where workspace_id=p_workspace and recipient=auth.uid() returning * into p;
    update mushavo_internal.reminder_deliveries set state='cancelled',code=null where preference=p.id and state='waiting';
    delete from mushavo_internal.reminder_verification where preference=p.id; return 'disabled';
  end if;
  if not exists(select from public.workspaces w where w.id=p_workspace and w.kind in('Personal','Family') and public.member_role(w.id) is not null
    and mushavo_internal.workspace_writable(w.id)) then raise insufficient_privilege using message='An active workspace is required.'; end if;
  select lower(email) into strict addr from auth.users where id=auth.uid(); hashed:=sha256(convert_to(addr,'UTF8'));
  if p_action='request' then
    if not public.reminder_sender_available() then raise exception 'Email delivery is awaiting Zoho sender authorization.'; end if;
    if not exists(select from pg_timezone_names where name=p_zone) or p_time is null then raise exception 'Choose a valid time and time zone.'; end if;
    insert into public.reminder_preferences(workspace_id,recipient,timezone,local_time) values(p_workspace,auth.uid(),p_zone,p_time)
      on conflict(workspace_id,recipient) do update set timezone=excluded.timezone,local_time=excluded.local_time returning * into p;
    if p.enabled and p.verified_address_hash=hashed then return 'enabled'; end if;
    select * into v from mushavo_internal.reminder_verification where preference=p.id;
    if v.requested_at>now()-interval '2 minutes' and v.address_hash=hashed then return 'pending'; end if;
    if (select count(*) from mushavo_internal.reminder_deliveries where preference=p.id and kind='verify' and local_day>=current_date-1)>=6 then raise exception 'Try verification again tomorrow.'; end if;
    secret:=upper(substr(replace(gen_random_uuid()::text,'-',''),1,10));
    insert into mushavo_internal.reminder_verification(preference,digest,address_hash,expires) values(p.id,sha256(convert_to(secret,'UTF8')),hashed,now()+interval '30 minutes')
      on conflict(preference) do update set digest=excluded.digest,address_hash=excluded.address_hash,expires=excluded.expires,attempts=0,requested_at=now();
    update public.reminder_preferences set enabled=false,verified_at=null,verified_address_hash=null where id=p.id;
    update mushavo_internal.reminder_deliveries set state='cancelled',code=null where preference=p.id and kind='verify' and state='waiting';
    insert into mushavo_internal.reminder_deliveries(preference,local_day,kind,code) values(p.id,current_date,'verify',secret);
    return 'pending';
  elsif p_action='confirm' then
    select * into strict p from public.reminder_preferences where workspace_id=p_workspace and recipient=auth.uid() for update;
    select * into v from mushavo_internal.reminder_verification where preference=p.id for update;
    if v.preference is null or v.expires<=now() or v.attempts>=5 or v.address_hash<>hashed then return 'expired'; end if;
    update mushavo_internal.reminder_verification set attempts=attempts+1 where preference=p.id;
    if v.digest is distinct from sha256(convert_to(upper(trim(p_code)),'UTF8')) then return 'incorrect'; end if;
    update public.reminder_preferences set enabled=true,verified_at=now(),verified_address_hash=hashed where id=p.id;
    update mushavo_internal.reminder_verification set expires=now() where preference=p.id; return 'enabled';
  end if;
  raise exception 'Unknown reminder setting.';
end $$;
create function public.unsubscribe_reminder(p_key uuid) returns void language plpgsql security definer set search_path='' as $$
declare target uuid;
begin
  select preference into target from mushavo_internal.reminder_verification where unsubscribe_key=p_key;
  update public.reminder_preferences set enabled=false,verified_at=null,verified_address_hash=null where id=target;
  update mushavo_internal.reminder_deliveries set state='cancelled',code=null where preference=target and state='waiting';
  delete from mushavo_internal.reminder_verification where preference=target;
end $$;
-- Worker authorization uses durable identity and current entitlement because there is no end-user JWT.
create function mushavo_internal.reminder_candidates(p_time timestamptz,p_pref uuid default null)
returns table(preference uuid,bill_id uuid,nominal date,local_day date) language sql stable set search_path='' as $$
 select rp.id,b.id,s.nominal,clock.local_now::date from public.reminder_preferences rp
 join public.workspaces w on w.id=rp.workspace_id join public.users admitted on admitted.user_id=rp.recipient
 join auth.users u on u.id=rp.recipient join public.bills b on b.workspace_id=w.id and not b.paused and not b.purchase
 cross join lateral(select p_time at time zone rp.timezone as local_now) clock
 cross join lateral mushavo_internal.slots(b.id,clock.local_now::date,clock.local_now::date+b.reminder) s
 where rp.enabled and (p_pref is null or rp.id=p_pref) and clock.local_now::time>=rp.local_time and rp.verified_address_hash=sha256(convert_to(lower(u.email),'UTF8'))
 and mushavo_internal.workspace_writable(w.id) and ((w.kind='Personal' and w.owner_id=rp.recipient)
   or (w.kind='Family' and b.responsible=rp.recipient and (w.owner_id=rp.recipient or exists(select from public.members m where m.workspace_id=w.id and m.user_id=rp.recipient))))
 and (w.kind<>'Personal' or (w.plan<>'Free' and w.paid_through>p_time) or not exists(select from mushavo_internal.free_items(w.id) f where f.id=b.id and not f.active))
 and s.amount>coalesce((select sum(p.amount) from public.payments p where p.bill_id=b.id and p.due_date=s.nominal and p.voided_at is null),0)
$$;
create function mushavo_internal.enqueue_reminders() returns void language plpgsql security definer set search_path='' as $$
begin
 insert into mushavo_internal.reminder_deliveries(preference,bill_id,nominal,local_day,kind)
 select c.preference,c.bill_id,c.nominal,c.local_day,'due' from mushavo_internal.reminder_candidates(now()) c on conflict do nothing;
 update mushavo_internal.reminder_deliveries set state='unknown',code=null where state='sending' and leased_at<now()-interval '10 minutes';
 delete from mushavo_internal.reminder_deliveries where local_day<current_date-30;
 delete from public.statement_imports where state='draft' and created_at<now()-interval '7 days';
end $$;

create function public.reminder_job_authorized(p_token text) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select from vault.decrypted_secrets where name='mushavo_reminder_cron_token' and decrypted_secret=p_token)
$$;
revoke all on function public.reminder_job_authorized(text) from public,anon,authenticated;
grant execute on function public.reminder_job_authorized(text) to service_role;
create function public.claim_bill_reminder(p_token text) returns jsonb language plpgsql security definer set search_path='' as $$
declare d mushavo_internal.reminder_deliveries; p public.reminder_preferences; v mushavo_internal.reminder_verification; addr text; eligible boolean;
begin
 if not exists(select from vault.decrypted_secrets where name='mushavo_reminder_cron_token' and decrypted_secret=p_token)
   then raise insufficient_privilege using message='Scheduler authorization required.'; end if;
 for d in select * from mushavo_internal.reminder_deliveries where state='waiting' and next_attempt<=now() order by next_attempt,id
    limit 50 for update skip locked loop
   select * into strict p from public.reminder_preferences where id=d.preference;
   select * into v from mushavo_internal.reminder_verification where preference=p.id;
   select lower(u.email) into addr from auth.users u join public.users cu on cu.user_id=u.id join public.workspaces w on w.id=p.workspace_id
     where u.id=p.recipient and mushavo_internal.workspace_writable(w.id) and (w.owner_id=u.id or (w.kind='Family' and exists(select from public.members m where m.workspace_id=w.id and m.user_id=u.id)));
   if d.kind='verify' then eligible:=v.expires>now() and v.address_hash=sha256(convert_to(addr,'UTF8')) and d.code is not null and not p.enabled;
   else eligible:=exists(select from mushavo_internal.reminder_candidates(now(),p.id) c where c.bill_id=d.bill_id and c.nominal=d.nominal and c.local_day=d.local_day); end if;
   if addr is null or eligible is not true then update mushavo_internal.reminder_deliveries set state='cancelled',code=null where id=d.id; continue; end if;
   update mushavo_internal.reminder_deliveries set state='sending',leased_at=now(),lease=gen_random_uuid(),attempts=attempts+1 where id=d.id returning * into d;
   return jsonb_build_object('id',d.id,'lease',d.lease,'kind',d.kind,'to',addr,'code',d.code,'workspace',p.workspace_id,'bill',d.bill_id,'nominal',d.nominal,'unsubscribe',v.unsubscribe_key);
 end loop;
 return null;
end $$;
create function public.finish_bill_reminder(p_id uuid,p_lease uuid,p_state text,p_provider text) returns void language sql security definer set search_path='' as $$
 update mushavo_internal.reminder_deliveries set state=case when p_state='retry' and attempts<4 then 'waiting' when p_state='retry' then 'failed' else p_state end,
   next_attempt=now()+interval '5 minutes'*attempts,provider_id=left(p_provider,160),code=case when p_state='retry' and attempts<4 then code end,lease=null
   where id=p_id and lease=p_lease and state='sending' and p_state in('sent','retry','unknown','failed')
$$;
revoke all on function public.reminder_settings(uuid,text,text,time,text),public.unsubscribe_reminder(uuid),
 public.claim_bill_reminder(text),public.finish_bill_reminder(uuid,uuid,text,text),
 mushavo_internal.reminder_candidates(timestamptz,uuid),mushavo_internal.enqueue_reminders() from public,anon,authenticated;
grant execute on function public.reminder_settings(uuid,text,text,time,text) to authenticated;
grant execute on function public.unsubscribe_reminder(uuid) to anon,authenticated,service_role;
grant execute on function public.claim_bill_reminder(text),public.finish_bill_reminder(uuid,uuid,text,text) to service_role;

create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;
select vault.create_secret(gen_random_uuid()::text||gen_random_uuid()::text,'mushavo_reminder_cron_token') where not exists(select from vault.secrets where name='mushavo_reminder_cron_token');
create function mushavo_internal.reminder_tick() returns void language plpgsql security definer set search_path='' as $$
declare endpoint text; token text;
begin
 perform mushavo_internal.enqueue_reminders();
 select decrypted_secret into endpoint from vault.decrypted_secrets where name='mushavo_reminder_endpoint';
 if endpoint is null then return; end if;
 if not exists(select from mushavo_internal.reminder_deliveries where state='waiting' and next_attempt<=now()) and exists(
   select from mushavo_internal.reminder_transport where probed_at>now()-interval '6 hours') then return; end if;
 update mushavo_internal.reminder_transport set probed_at=now() where singleton;
 select decrypted_secret into strict token from vault.decrypted_secrets where name='mushavo_reminder_cron_token';
 perform net.http_post(url:=endpoint,headers:=jsonb_build_object('Content-Type','application/json','X-Mushavo-Job',token),body:='{}'::jsonb,timeout_milliseconds:=22000);
end $$;
revoke all on function mushavo_internal.reminder_tick() from public,anon,authenticated;
select cron.schedule('mushavo-bill-reminders','*/5 * * * *','select mushavo_internal.reminder_tick()');
notify pgrst,'reload schema';
commit;

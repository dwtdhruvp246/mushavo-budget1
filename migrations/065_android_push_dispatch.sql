begin;
-- Cron and edge authentication are distinct from session cookies and the email
-- scheduler. A recovery or a fresh database starts without a Firebase key.
select vault.create_secret(replace(gen_random_uuid()::text||gen_random_uuid()::text,'-',''),'android_push_cron')
  where not exists(select from vault.secrets where name='android_push_cron');

create function mushavo_internal.android_push_credentials(p_bearer text) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare svc jsonb;
begin
 if p_bearer is null or length(p_bearer)<>64 or not exists(
   select from vault.decrypted_secrets where name='android_push_cron' and decrypted_secret=p_bearer
 ) then return null; end if;
 select decrypted_secret::jsonb into svc from vault.decrypted_secrets where name='android_push_fcm';
 return coalesce(svc,'{}'::jsonb);
end $$;
create function public.android_push_credentials(p_bearer text) returns jsonb
language sql stable security invoker set search_path=''
return mushavo_internal.android_push_credentials(p_bearer);
revoke all on function public.android_push_credentials(text),mushavo_internal.android_push_credentials(text)
 from public,anon,authenticated,service_role;
grant execute on function public.android_push_credentials(text),mushavo_internal.android_push_credentials(text)
 to service_role;

-- The sender handles one bounded lease per tick. Avoid calls on unused installations.
create function mushavo_internal.android_push_tick(p_validate boolean default false) returns bigint
language plpgsql security definer set search_path='' as $$
declare endpoint text; bearer text;
begin
 if p_validate is null then return null; end if;
 if not p_validate then
   if not exists(select from mushavo_internal.android_push_config where enabled) then return null; end if;
   -- A scheduled announcement with no devices must still complete at its
   -- due time. Never hold it for the next person who installs the app.
   if not exists(select from mushavo_internal.android_push_devices)
      and not exists(select from mushavo_internal.android_announcements
        where expanded_at is null and cancelled_at is null and scheduled_at<=now())
      and not exists(select from mushavo_internal.android_push_queue
        where state in ('waiting','sending')) then return null; end if;
 end if;
 select decrypted_secret into endpoint from vault.decrypted_secrets where name='android_push_endpoint';
 if endpoint is distinct from 'https://bjmtgskdsuvkkseiarrk.supabase.co/functions/v1/android-push'
   or not exists(select from vault.secrets where name='android_push_fcm') then return null; end if;
 select decrypted_secret into strict bearer from vault.decrypted_secrets where name='android_push_cron';
 return net.http_post(url:=endpoint,headers:=jsonb_build_object('Content-Type','application/json','Authorization','Bearer '||bearer),
   body:=case when p_validate then '{"validate_only":true}'::jsonb else '{}'::jsonb end,timeout_milliseconds:=80000);
end $$;
revoke all on function mushavo_internal.android_push_tick(boolean) from public,anon,authenticated,service_role;
select cron.schedule('mushavo-android-push','* * * * *','select mushavo_internal.android_push_tick()');
notify pgrst,'reload schema';
commit;

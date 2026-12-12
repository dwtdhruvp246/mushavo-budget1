\if :source
-- Carry only the preference ID across stacks. A sent due reminder proves this
-- opt-in completed verification and was in active use before the snapshot.
select p.id as preference from public.reminder_preferences p
join auth.users u on u.id=p.recipient
join mushavo_internal.reminder_verification v on v.preference=p.id
where p.enabled and p.verified_at is not null and v.unsubscribe_key is not null
  and p.verified_address_hash=sha256(convert_to(lower(u.email),'UTF8')) and v.address_hash=p.verified_address_hash
  and exists(select from mushavo_internal.reminder_deliveries d where d.preference=p.id and d.kind='due' and d.state='sent')
order by p.verified_at desc, p.id limit 1
\gset
select :'preference'::uuid;
\else
begin;
do $$begin
  if exists(select from vault.secrets where name='mushavo_reminder_endpoint') then
    raise exception 'The reminder recovery check requires an isolated stack without a sender endpoint'; end if;
  if exists(select from mushavo_internal.subscription_mail_config where enabled_at is not null)
     or exists(select from mushavo_internal.subscription_mail) then
    raise exception 'Subscription delivery must start disabled and empty after restore'; end if;
  if exists(select from public.reminder_preferences where enabled or verified_at is not null or verified_address_hash is not null)
     or exists(select from mushavo_internal.reminder_verification)
     or exists(select from mushavo_internal.reminder_deliveries) then
    raise exception 'The restore carried a previous reminder opt-in, challenge or delivery'; end if;
end$$;
select set_config('mushavo_test.preference',id::text,true), set_config('request.jwt.claim.sub',recipient::text,true)
from public.reminder_preferences where id=:'preference'::uuid;
set local role service_role;
select public.reminder_sender_online();
reset role;
set local role authenticated;
do $$
declare p public.reminder_preferences;
begin
  select * into strict p from public.reminder_preferences where id=current_setting('mushavo_test.preference')::uuid;
  if public.reminder_settings(p.workspace_id,'request',p.timezone,p.local_time) is distinct from 'pending' then
    raise exception 'Restored recipient could not request verification using their saved schedule'; end if;
end$$;
reset role;
do $$
declare p public.reminder_preferences; challenge text;
begin
  select * into strict p from public.reminder_preferences where id=current_setting('mushavo_test.preference')::uuid;
  select d.code into strict challenge from mushavo_internal.reminder_verification v
  join mushavo_internal.reminder_deliveries d on d.preference=v.preference
  where v.preference=p.id and v.expires>now() and v.unsubscribe_key is not null
    and d.kind='verify' and d.state='waiting' and d.code ~ '^[0-9]{6}$' and sha256(convert_to(d.code,'UTF8'))=v.digest;
  if p.enabled or exists(select from mushavo_internal.reminder_deliveries where kind='due') then
    raise exception 'Restored reminders started before the fresh opt-in'; end if;
  set local role authenticated;
  if public.reminder_settings(p.workspace_id,'confirm',null,null,challenge) is distinct from 'enabled' then
    raise exception 'The newly issued verification code could not enable the restored preference'; end if;
end$$;
rollback;
\endif

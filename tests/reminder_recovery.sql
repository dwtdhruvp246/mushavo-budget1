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
-- Exercise both sides of the backup boundary. Keep the configured destination
-- and its audit trail, but leave a real, unsent review notification behind.
select set_config('mushavo_test.preference',:'preference',false) as preference
\gset
do $$
declare
  admin_id uuid; buyer uuid; workspace uuid; price uuid; invoice uuid:=gen_random_uuid(); quote jsonb;
begin
  if exists(select from vault.secrets where name='mushavo_reminder_endpoint') then
    raise exception 'The payment recovery fixture requires an isolated stack without a sender endpoint'; end if;
  select s.user_id into strict admin_id from public.staff s join auth.users u on u.id=s.user_id
    where s.role='Super Admin' and u.email_confirmed_at is not null order by s.user_id limit 1;
  select recipient,workspace_id into strict buyer,workspace from public.reminder_preferences
    where id=current_setting('mushavo_test.preference')::uuid;
  select id into strict price from public.prices
    where plan='Personal' and cycle='Monthly' and currency='USD' and active;
  update mushavo_internal.payment_mail_config set enabled_at=now() where singleton;
  set local role authenticated;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',admin_id,'aal','aal2')::text,true);
  -- Same method and revision, different destinations. Neither may overwrite the other.
  perform public.save_payment_method('other','{"instructions":"Fictional Harare desk"}',true,0,'ZW');
  perform public.save_payment_method('other','{"instructions":"Fictional Cape Town desk"}',true,0,'ZA');
  perform set_config('request.jwt.claims',jsonb_build_object('sub',buyer,'aal','aal1')::text,true);
  -- Preserve this request from a third country separately from the payment.
  if public.request_payment_instructions(workspace,price,'renew',1,null,'GB')->'requested'
     is distinct from 'true'::jsonb then raise exception 'Instruction request missing before backup'; end if;
  quote:=public.billing_quote(workspace,price,'renew',1,null,'ZW');
  if quote#>>'{payment_methods,0,details,instructions}' is distinct from 'Fictional Harare desk'
     or quote::text like '%Cape Town%' then raise exception 'Quote mixed payment countries'; end if;
  perform public.billing_submit(invoice,workspace,price,'renew',1,null,quote,'Other',current_date,
    'Recovery review fixture',null,null,'Fictional payer');
  reset role;
  perform mushavo_internal.enqueue_payment_mail();
  -- The recovery fixture includes a verified Finance reviewer. Preserve an
  -- unsent message for the restore test while keeping Super Admin out of mail.
  if not exists(select from mushavo_internal.payment_review_entry e
    join mushavo_internal.payment_mail m using(invoice_id)
    join public.staff s on s.user_id=m.recipient and s.role='Finance'
    where e.invoice_id=invoice and m.kind='review' and m.state='waiting')
    then raise exception 'Missing queued Finance review before backup'; end if;
  if exists(select from mushavo_internal.payment_mail m join public.staff s on s.user_id=m.recipient
    where m.invoice_id=invoice and s.role='Super Admin')
    then raise exception 'Super Admin review queued before backup'; end if;
end$$;
select :'preference'::uuid;
\else
begin;
do $$begin
  if exists(select from vault.secrets where name='mushavo_reminder_endpoint') then
    raise exception 'The reminder recovery check requires an isolated stack without a sender endpoint'; end if;
  if not exists(select from mushavo_internal.subscription_mail_config where singleton and enabled_at is null)
     or exists(select from mushavo_internal.subscription_mail) then
    raise exception 'Subscription delivery must start disabled and empty after restore'; end if;
  if not exists(select from mushavo_internal.payment_mail_config where singleton and enabled_at is null)
     or exists(select from mushavo_internal.payment_mail)
     or exists(select from mushavo_internal.payment_review_entry) then
    raise exception 'Restored payment mail must be disabled without prior messages or review markers'; end if;
  if exists(select from public.reminder_preferences where enabled or verified_at is not null or verified_address_hash is not null)
     or exists(select from mushavo_internal.reminder_verification)
     or exists(select from mushavo_internal.reminder_deliveries) then
    raise exception 'The restore carried a previous reminder opt-in, challenge or delivery'; end if;
  if not exists(select from public.invoices where reference='Recovery review fixture' and status='In review'
     and quote_snapshot->>'payment_country'='ZW' and not (quote_snapshot ? 'payment_methods'))
    then raise exception 'Pending invoice must retain the country and omit destination details'; end if;
  if (select count(*) from mushavo_internal.payment_instruction_requests r
      join public.invoices i on i.user_id=r.owner_id and i.source_workspace_id=r.workspace_id
      where i.reference='Recovery review fixture' and r.country='GB' and r.plan='Personal'
        and r.cycle='Monthly' and r.currency='USD' and r.closed_at is null)<>1 then
    raise exception 'Instruction request must retain the correct owner, workspace, country and plan'; end if;
  perform mushavo_internal.reminder_tick();
  if exists(select from mushavo_internal.payment_mail) or exists(select from mushavo_internal.payment_review_entry)
     or exists(select from mushavo_internal.subscription_mail) then
    raise exception 'The first scheduled tick replayed historical messages'; end if;
end$$;
do $$
declare admin_id uuid; zw jsonb; za jsonb;
begin
  select c.changed_by into strict admin_id from mushavo_internal.payment_method_changes c
    join public.staff s on s.user_id=c.changed_by and s.role='Super Admin'
    where c.key='other' and c.revision=1 and c.enabled and c.country in ('ZW','ZA')
    group by c.changed_by having count(distinct c.country)=2;
  set local role authenticated;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',admin_id,'aal','aal2')::text,true);
  zw:=public.staff_payment_methods('ZW');
  za:=public.staff_payment_methods('ZA');
  if (zw @> '[{"country":"ZW","key":"other","enabled":true,"revision":1,
      "details":{"instructions":"Fictional Harare desk"}}]'::jsonb) is not true
     or (za @> '[{"country":"ZA","key":"other","enabled":true,"revision":1,
      "details":{"instructions":"Fictional Cape Town desk"}}]'::jsonb) is not true
     or zw::text like '%Cape Town%' or za::text like '%Harare%' then
    raise exception 'Restored payment settings crossed country boundaries or lost a revision'; end if;
  reset role;
  perform set_config('request.jwt.claims','{}',true);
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
  begin
    perform public.staff_payment_methods('ZW');
    raise exception 'A customer could read the restored administrator settings';
  exception when insufficient_privilege then null; end;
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

-- Audit 10-24, 48-49, 58-59, 78-89, 96, 106-119. Transactional fixture only.
-- Even the notification wake is stubbed. Never call a sender or real inbox.
begin;
set local timezone='UTC';
set local plpgsql.check_asserts=on;
set constraints all immediate;
create or replace function mushavo_internal.dispatch_reminder_worker() returns void
  language plpgsql security invoker set search_path='' as $$begin return; end$$;

do $$
declare
  boss uuid:=gen_random_uuid(); reviewer uuid:=gen_random_uuid(); member_ uuid:=gen_random_uuid();
  invitee uuid:=gen_random_uuid(); late uuid:=gen_random_uuid(); company uuid:=gen_random_uuid();
  invite1 uuid:=gen_random_uuid(); invite2 uuid:=gen_random_uuid(); req uuid:=gen_random_uuid();
  old_device uuid:=gen_random_uuid(); plan_price uuid:=gen_random_uuid(); invoice uuid:=gen_random_uuid();
  token_ text; zone_ text; msg jsonb; batch jsonb; check_at timestamptz;
begin
  assert not exists(select from unnest(array['anon','authenticated','service_role']) as x(role_name)
    where has_function_privilege(role_name,'mushavo_internal.business_notice_tick()','execute')
      or has_function_privilege(role_name,'mushavo_internal.business_delivery(timestamptz,uuid)','execute')
      or has_function_privilege(role_name,'mushavo_internal.capture_business_invite()','execute')
      or has_function_privilege(role_name,'mushavo_internal.business_mail_payload(mushavo_internal.notice_mail,text)','execute'));
  assert exists(select from cron.job where active and jobname='mushavo-android-push'
    and schedule='* * * * *' and command like '%business_notice_tick()%android_push_tick()%');
  select decrypted_secret into strict token_ from vault.decrypted_secrets where name='mushavo_reminder_cron_token';
  select name into strict zone_ from pg_timezone_names where (now() at time zone name)::time
    between time '11:00' and time '15:00' order by name limit 1;
  insert into auth.users(id,email,created_at,email_confirmed_at,raw_app_meta_data)
    select id,login||'@example.invalid',now()-interval '10 days',case when id<>late then now()-interval '6 days' end,
      '{"provider":"email","providers":["email"]}'::jsonb
    from (values (boss,'n95-owner'),(reviewer,'n95-reviewer'),(member_,'n95-member'),
      (invitee,'n95-invite'),(late,'n95-late')) t(id,login);
  insert into auth.sessions(id,user_id,created_at)
    select gen_random_uuid(),uid,now()-interval '5 days' from unnest(array[boss,reviewer,member_,invitee]) uid;
  insert into mushavo_internal.android_push_devices(device,recipient,token,session_id,version,prefs,created_at)
    select gen_random_uuid(),user_id,'fictional-device-'||id,id,'1.3.20',
      '{"enabled":true,"payments":true,"bills":true,"invitations":true,"subscription":true}',
      now()-interval '4 days' from auth.sessions where user_id in (boss,reviewer,member_,invitee);
  insert into mushavo_internal.android_push_devices(device,recipient,token,session_id,version,prefs)
    select old_device,reviewer,'fictional-old-device-'||id,id,'1.3.19','{"enabled":true,"payments":true}'
      from auth.sessions where user_id=reviewer;
  insert into public.workspaces(id,owner_id,kind,plan,name,paid_through,seats,business_setup_complete,business_preferences)
    values(company,boss,'Business','Business','Private company',now()+interval '1 year',9,true,
      jsonb_build_object('timezone',zone_));
  insert into public.members(workspace_id,user_id,role)
    values(company,reviewer,'Reviewer'),(company,member_,'Member');
  insert into mushavo_internal.business_notice_preferences(workspace_id,recipient,push,email,enabled_from)
    select company,v,true,true,now()-interval '3 days' from unnest(array[boss,reviewer,member_]) v;
  update mushavo_internal.business_notice_install set launched=now()-interval '3 days';
  update mushavo_internal.notice_mail_config set enabled_at=now()-interval '3 days';
  update mushavo_internal.android_push_config set enabled=true;

  perform set_config('request.jwt.claim.sub',boss::text,true);
  insert into public.invites(id,workspace_id,email,role) values
    (invite1,company,'n95-invite@example.invalid','Viewer'),
    (invite2,company,'n95-late@example.invalid','Reviewer');
  assert not exists(select from mushavo_internal.android_change_targets('invite:'||invite1));
  assert (select count(*)=1 from mushavo_internal.notice_mail where kind='business_invite');
  msg:=public.claim_notice_mail(token_);
  assert msg->>'kind'='business_invite' and msg->>'to'='n95-invite@example.invalid' and not (msg?'workspace');
  assert msg::text not like '%Private company%';
  perform public.finish_notice_mail((msg->>'id')::uuid,(msg->>'lease')::uuid,'sent',null);
  update auth.users set email_confirmed_at=now() where id=late;
  assert exists(select from mushavo_internal.notice_mail where source=invite2 and kind='business_invite');
  update public.invites set status='Cancelled' where id=invite2;
  assert public.claim_notice_mail(token_) is null,'Cancelled invitation sent';

  -- One review push, despite two polls and an older installation. The Owner
  -- receives a single escalation after 24 hours. No private text leaves SQL.
  perform set_config('request.jwt.claim.sub',member_::text,true);
  insert into public.requests(id,workspace_id,creator,title,amount,currency,created_at)
    values(req,company,member_,'Private claim',1234.56,'USD',now()-interval '25 hours');
  perform mushavo_internal.business_notice_tick();
  perform mushavo_internal.business_notice_tick();
  assert (select count(*)=1 from mushavo_internal.android_push_queue where route='business_notice'),
    'Review push routing or repeat collection failed';
  assert exists(select from mushavo_internal.android_push_queue
    where recipient=reviewer and route='business_notice' and device<>old_device and kind='payments');
  batch:=public.claim_android_push(20);
  assert jsonb_array_length(batch)=1 and batch->0->>'route'='business_notice'
    and batch->0->>'reference'=company::text and batch->0->>'body'='A Business request needs your review.';
  assert batch::text not like '%Private%' and batch::text not like '%1234.56%';
  msg:=public.claim_notice_mail(token_);
  assert msg->>'kind'='business' and msg->>'to'='n95-owner@example.invalid' and msg->>'event'='review'
    and msg->>'workspace'=company::text and msg::text not like '%Private%' and msg::text not like '%1234.56%';
  perform public.finish_notice_mail((msg->>'id')::uuid,(msg->>'lease')::uuid,'sent',null);
  assert public.claim_notice_mail(token_) is null;
  assert public.claim_android_push(20)='[]'::jsonb;

  -- A withdrawal supersedes both queued channels before the next poll.
  perform public.withdraw_business_request(company,req,'No longer needed');
  req:=gen_random_uuid();
  insert into public.requests(id,workspace_id,creator,title,amount,currency,created_at)
    values(req,company,member_,'Private request',45.67,'USD',now()-interval '25 hours');
  perform mushavo_internal.business_notice_tick();
  assert exists(select from mushavo_internal.notice_mail where recipient=boss and kind='business' and state='waiting');
  assert exists(select from mushavo_internal.android_push_queue where route='business_notice' and state='waiting');
  perform public.withdraw_business_request(company,req,'Withdraw before handoff');
  assert public.claim_notice_mail(token_) is null and public.claim_android_push(20)='[]'::jsonb,
    'Withdrawal left a sendable alert';

  -- Private removal never links back to the company.
  perform set_config('request.jwt.claim.sub',boss::text,true);
  delete from public.members where workspace_id=company and user_id=member_;
  perform mushavo_internal.business_notice_tick();
  msg:=public.claim_notice_mail(token_);
  assert msg->>'event'='removed' and msg->>'to'='n95-member@example.invalid' and not(msg?'workspace');
  batch:=public.claim_android_push(20);
  assert jsonb_array_length(batch)=1 and batch->0->>'route'='business_access' and batch->0->>'reference'='';
  assert batch::text not like '%Private%' and msg::text not like '%Private%';

  -- Near a date boundary, only the company clock controls both channels.
  -- The phone is in California, the Business is in South Africa.
  check_at:=((now() at time zone 'UTC')::date + 1 + time '07:00') at time zone 'UTC';
  update public.workspaces set business_preferences='{"timezone":"Africa/Johannesburg"}',
    paid_through=check_at+interval '2 days 15 hours' where id=company;
  update mushavo_internal.android_push_devices set zone='America/Los_Angeles' where recipient=boss;
  update mushavo_internal.subscription_mail_config set enabled_at=now()-interval '3 days';
  insert into public.prices(id,plan,cycle,currency,amount,included_seats,term_seat_price)
    values(plan_price,'Business','Annual','KWD',12.555,1,5.005);
  insert into public.invoices(id,user_id,price_id,plan,cycle,currency,amount,status,workspace_id,
      source_workspace_id,purchase_type,reference)
    values(invoice,boss,plan_price,'Business','Annual','KWD',5.005,'In review',company,company,'seats','Fixture');
  assert exists(select from mushavo_internal.subscription_candidates(check_at,company)
    where kind='three_days' and zone='Africa/Johannesburg');
  assert exists(select from mushavo_internal.android_scheduled_events(check_at,boss,company::text)
    where route='expiring' and event like '%:3');
  update public.invoices set purchase_type='renew' where id=invoice;
  assert not exists(select from mushavo_internal.subscription_candidates(check_at,company));
  assert not exists(select from mushavo_internal.android_scheduled_events(check_at,boss,company::text));
end$$;
rollback;

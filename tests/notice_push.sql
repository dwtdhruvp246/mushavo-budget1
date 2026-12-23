-- Only for the isolated stack. Roll back everything and never invoke the sender.
begin;
set local timezone='UTC';
set constraints all immediate;

do $$
declare
  owner_id_ uuid:=gen_random_uuid(); guest uuid:=gen_random_uuid(); outsider uuid:=gen_random_uuid();
  agent uuid:=gen_random_uuid(); household uuid:=gen_random_uuid(); company uuid:=gen_random_uuid();
  first_inv uuid:=gen_random_uuid(); next_inv uuid:=gen_random_uuid(); final_inv uuid:=gen_random_uuid();
  company_inv uuid:=gen_random_uuid(); staff_case uuid:=gen_random_uuid(); removed_case uuid:=gen_random_uuid();
  bill uuid:=gen_random_uuid(); second_bill uuid:=gen_random_uuid(); paid_bill uuid:=gen_random_uuid();
  personal uuid; guest_session uuid; owner_phone uuid; guest_phone uuid;
  batch jsonb; notice record; saved_status text; late_key text;
begin
  if has_table_privilege('authenticated','mushavo_internal.ticket_requester','select')
     or has_function_privilege('anon','mushavo_internal.ticket_recipient(uuid)','execute')
     or has_function_privilege('authenticated','mushavo_internal.track_ticket_requester()','execute')
     or has_function_privilege('service_role','mushavo_internal.ticket_recipient(uuid)','execute') then
    raise exception 'Ticket requester tracking exposed'; end if;
  insert into auth.users(id,email,created_at,confirmation_sent_at,email_confirmed_at,raw_app_meta_data)
    select id,login||'@example.invalid',now()-interval '1 day',now()-interval '22 hours',
      now()-interval '21 hours',case when id=agent then '{"staff_only":true}'::jsonb
      else '{"provider":"email","providers":["email"]}'::jsonb end
    from (values (owner_id_,'notice-owner'),(guest,'notice-guest'),(outsider,'notice-other'),(agent,'notice-staff')) a(id,login);
  insert into public.staff(user_id,role) values(agent,'Support');
  insert into auth.sessions(id,user_id,created_at) select gen_random_uuid(),s,now()
    from unnest(array[owner_id_,guest,outsider]) s;
  insert into mushavo_internal.android_push_devices(device,recipient,token,session_id,version,prefs)
    select gen_random_uuid(),s.user_id,'fixture-'||s.id,s.id,'1.3.18',
      '{"enabled":true,"invitations":true,"support":true,"bills":true}'
    from auth.sessions s where s.user_id in (owner_id_,guest,outsider);
  select device,session_id into strict guest_phone,guest_session from mushavo_internal.android_push_devices where recipient=guest;
  select device into strict owner_phone from mushavo_internal.android_push_devices where recipient=owner_id_;
  select id into strict personal from public.workspaces where owner_id=owner_id_ and kind='Personal';
  insert into public.workspaces(id,owner_id,name,kind,plan,currency,seats,term_started_at,paid_through) values
    (household,owner_id_,'Private family','Family','Family','USD',6,now(),now()+interval '1 year'),
    (company,owner_id_,'Private business','Business','Business','USD',4,now(),now()+interval '1 year');
  update mushavo_internal.android_push_config set enabled=true;
  perform set_config('request.jwt.claim.sub',owner_id_::text,true);
  perform public.family_invite(household,first_inv,'notice-guest@example.invalid','Adult');
  perform public.family_invite(household,next_inv,'notice-other@example.invalid','Adult');
  perform mushavo_internal.collect_android_push();
  if exists(select from mushavo_internal.android_push_queue where kind='invitations')
     or exists(select from mushavo_internal.android_change_targets('invite:'||first_inv))
     or mushavo_internal.check_android_event(guest,'invitations','invitation','','invite:'||first_inv,'1.3.18',guest_session)
     then raise exception 'Incoming Family alert still eligible'; end if;

  -- Business invitations now use email by default. An opt-in still uses the
  -- existing private invitation route, including on an older device.
  insert into public.invites(id,workspace_id,email,role) values(company_inv,company,'notice-guest@example.invalid','Member');
  if exists(select from mushavo_internal.android_change_targets('invite:'||company_inv))
    then raise exception 'Unexpected default invitation push'; end if;
  insert into mushavo_internal.business_invitation_settings(recipient,invite_push) values(guest,true);
  if not exists(select from mushavo_internal.android_change_targets('invite:'||company_inv)
    where recipient=guest and route='invitation' and reference='') then raise exception 'Business alert missing'; end if;
  perform set_config('request.jwt.claim.sub',guest::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',guest,'session_id',guest_session,'email','notice-guest@example.invalid')::text,true);
  if not exists(select from jsonb_array_elements(public.family_notifications()) item where item->>'id'=first_inv::text)
    then raise exception 'Family invitation must still reach the bell'; end if;
  perform public.accept_invite(first_inv);
  perform public.accept_invite(first_inv);
  update public.invites set status='Declined' where id=next_inv;
  update public.invites set status='Declined' where id=next_inv;
  perform mushavo_internal.collect_android_push();
  batch:=public.claim_android_push(20);
  if (select count(*) from jsonb_array_elements(batch) x where x->>'kind'='invitations')<>3
    or not exists(select from jsonb_array_elements(batch) x where x->>'device'=guest_phone::text
       and x->>'title'='Workspace invitation' and x->>'reference'='')
    or (select count(*) from jsonb_array_elements(batch) x where x->>'device'=owner_phone::text
        and x->>'reference'=household::text and x->>'route'='invitation'
        and x->>'title' in ('Family invitation declined','Family invitation accepted'))<>2
    or batch::text like '%Private%' or batch::text like '%@example.invalid%' then
      raise exception 'Wrong audience, private data or duplicate invitation push'; end if;
  perform set_config('request.jwt.claim.sub',owner_id_::text,true);
  perform public.family_invite(household,final_inv,'notice-other@example.invalid','Adult');
  update public.invites set status='Cancelled' where id=final_inv;
  if exists(select from mushavo_internal.android_change_targets('decision:'||final_inv||':Cancelled'))
    or public.claim_android_push(10)<>'[]'::jsonb then raise exception 'Cancelled invite notified owner'; end if;

  -- A member filed the ticket. Keep a reply and its subsequent close private
  -- to that requester, including a signup-verified invitation membership.
  perform set_config('request.jwt.claim.sub',guest::text,true);
  insert into public.tickets(id,workspace_id,subject,message) values
    (staff_case,household,'Private subject','Private message'),
    (removed_case,household,'Private subject','Private message');
  if mushavo_internal.ticket_recipient(staff_case) is distinct from guest
    or public.claim_android_push(10)<>'[]'::jsonb then raise exception 'Unexpected ticket creation push'; end if;
  perform set_config('request.jwt.claim.sub',agent::text,true);
  update public.tickets set status='Waiting for customer' where id=staff_case;
  insert into public.ticket_messages(ticket_id,body) values(staff_case,'Private reply');
  batch:=public.claim_android_push(10);
  if jsonb_array_length(batch)<>1 or batch->0->>'device' is distinct from guest_phone::text
    or batch->0->>'title' is distinct from 'Support reply' or batch::text like '%Private%'
    then raise exception 'Ticket reply missing or disclosed'; end if;
  update public.tickets set status='Closed' where id=staff_case;
  insert into public.ticket_messages(ticket_id,body) values(staff_case,'Private final response');
  update public.tickets set status='Closed' where id=staff_case;
  batch:=public.claim_android_push(10);
  if jsonb_array_length(batch)<>1 or batch->0->>'device' is distinct from guest_phone::text
    or batch->0->>'title' is distinct from 'Support ticket closed'
    or batch->0->>'route' is distinct from 'support_reply' or batch::text like '%Private%'
    then raise exception 'Expected one private ticket closure'; end if;
  update public.tickets set status='Open' where id=staff_case;
  if exists(select from mushavo_internal.android_change_targets('closed:'||staff_case||':'||txid_current())) then
    raise exception 'Reopened ticket still eligible for old closure'; end if;

  -- Yesterday only. A partial payment still qualifies and only one alert
  -- may be delivered for multiple outstanding bills in the same workspace.
  perform set_config('request.jwt.claim.sub',owner_id_::text,true);
  insert into public.reminder_preferences(recipient,workspace_id,enabled,timezone,local_time)
    values(owner_id_,personal,true,'UTC','00:00'),(guest,household,true,'UTC','00:00');
  perform public.save_dashboard_schedule(bill,false,personal,'Private bill',100,'USD','Other',null,'Once-off',1,current_date-1,3,'');
  perform public.record_payment(gen_random_uuid(),bill,current_date-1,current_date,20,'Card','Part',null,null);
  perform public.save_dashboard_schedule(second_bill,false,personal,'Private bill two',60,'USD','Other',null,'Once-off',1,current_date-1,3,'');
  perform public.save_dashboard_schedule(paid_bill,false,household,'Private family bill',25,'USD','Other',guest,'Once-off',1,current_date-1,3,'');
  if exists(select from mushavo_internal.android_scheduled_events(now()) where event like 'overdue:%') then
    raise exception 'Historical notifications on rollout'; end if;
  update mushavo_internal.android_push_config set overdue_from=now()-interval '2 days';
  late_key:='overdue:'||personal||':'||current_date;
  if (select count(*) from mushavo_internal.android_scheduled_events(now()) where event like 'overdue:%')<>2
    or not exists(select from mushavo_internal.android_scheduled_events(now()) where event=late_key and recipient=owner_id_)
    or not exists(select from mushavo_internal.android_scheduled_events(now()) where reference=household::text and recipient=guest and event like 'overdue:%')
    or exists(select from mushavo_internal.android_scheduled_events(now()+interval '1 day') where event like 'overdue:%')
    then raise exception 'Overdue grouping, timing or Family assignment failed'; end if;
  update public.workspaces set suspended=true where id=personal;
  if exists(select from mushavo_internal.android_scheduled_events(now()) where event=late_key) then
    raise exception 'Suspended bills still eligible'; end if;
  update public.workspaces set suspended=false where id=personal;
  update public.bills set paused=true where id=second_bill;
  if not exists(select from mushavo_internal.android_scheduled_events(now()) where event=late_key) then
    raise exception 'Partly paid bill skipped'; end if;
  update public.bills set paused=true where id=bill;
  if exists(select from mushavo_internal.android_scheduled_events(now()) where event=late_key) then
    raise exception 'Paused bill still eligible'; end if;
  update public.bills set paused=false where id=bill;
  perform mushavo_internal.collect_android_push();
  perform mushavo_internal.collect_android_push();
  perform public.record_payment(gen_random_uuid(),bill,current_date-1,current_date,80,'Card','Remainder',null,null);
  batch:=public.claim_android_push(10);
  if jsonb_array_length(batch)<>1 or batch->0->>'device' is distinct from guest_phone::text
    or batch->0->>'title' is distinct from 'Overdue bill reminder'
    or batch->0->>'route' is distinct from 'bill_due' or batch->0->>'reference' is distinct from household::text
    or batch::text like '%Private%' then raise exception 'Fully paid bill sent or overdue push invalid'; end if;
  if public.claim_android_push(10)<>'[]'::jsonb then raise exception 'Duplicate overdue reminder'; end if;
  perform set_config('request.jwt.claim.sub',agent::text,true);
  update public.tickets set status='Closed' where id=removed_case;
  perform mushavo_internal.collect_android_push();
  delete from public.members where workspace_id=household and user_id=guest;
  if mushavo_internal.ticket_recipient(removed_case) is not null or public.claim_android_push(10)<>'[]'::jsonb then
    raise exception 'Former member still notified'; end if;
end $$;
rollback;

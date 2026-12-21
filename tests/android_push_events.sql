-- Controls 10–24, 36, 48–49, 58–59, 78–82, 85–89, 96 and 106–119.
-- Isolated, rolled-back fixtures only. Never invoke an external sender.
begin;
set local timezone='UTC';
set constraints all immediate;
do $$
declare
  buyer uuid:=gen_random_uuid(); guest uuid:=gen_random_uuid(); finance uuid:=gen_random_uuid();
  support_user uuid:=gen_random_uuid(); manager uuid:=gen_random_uuid(); personal uuid;
  family uuid:=gen_random_uuid(); invite uuid:=gen_random_uuid(); price uuid:=gen_random_uuid();
  invoice uuid:=gen_random_uuid(); ticket uuid:=gen_random_uuid(); bill uuid:=gen_random_uuid();
  q record; batch jsonb; r text;
begin
  if has_table_privilege('authenticated','mushavo_internal.android_changes','select')
     or has_function_privilege('anon','mushavo_internal.android_change_targets(text,uuid)','execute')
     or has_function_privilege('service_role','mushavo_internal.collect_android_push()','execute') then
    raise exception 'Android change tracking exposed'; end if;
  insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data) values
    (buyer,'push-buyer@example.invalid',now(),'{}'),(guest,'push-guest@example.invalid',now(),'{}'),
    (finance,'push-reviewer@example.invalid',now(),'{"staff_only":true}'),
    (support_user,'push-support@example.invalid',now(),'{"staff_only":true}'),
    (manager,'push-manager@example.invalid',now(),'{"staff_only":true}');
  insert into public.staff(user_id,role) values(finance,'Finance'),(support_user,'Support'),(manager,'Super Admin');
  select id into strict personal from public.workspaces where owner_id=buyer and kind='Personal';
  insert into public.prices(id,plan,cycle,currency,amount) values(price,'Personal','Monthly','USD',10);
  insert into auth.sessions(id,user_id,created_at) select gen_random_uuid(),u,now()
    from unnest(array[buyer,guest,finance,support_user,manager]) as u;
  insert into mushavo_internal.android_push_devices(device,recipient,token,session_id,version,prefs,staff_role,confirmed_mfa)
    select gen_random_uuid(),s.user_id,'fictional-'||s.id,s.id,case when s.user_id=guest then '1.3.10' else '1.3.8' end,
      '{"enabled":true,"bills":true,"payments":true,"subscription":true,"support":true,"invitations":true,"updates":true,"admin":true,"announcements":false}',
      a.role,true from auth.sessions s left join public.staff a on a.user_id=s.user_id
      where s.user_id in (buyer,guest,finance,support_user,manager);
  update mushavo_internal.android_push_config set enabled=true;
  perform mushavo_internal.collect_android_push();
  if exists(select from mushavo_internal.android_push_queue) then raise exception 'Historical push flood'; end if;
  insert into auth.users(id,email,email_confirmed_at,created_at,raw_app_meta_data)
    values(gen_random_uuid(),'push-new@example.invalid',now(),now(),'{}');
  insert into public.invoices(id,user_id,price_id,plan,cycle,currency,amount,status,workspace_id,source_workspace_id,purchase_type,reference)
    values(invoice,buyer,price,'Personal','Monthly','USD',10,'In review',personal,personal,'renew','Private details');
  insert into public.tickets(id,workspace_id,subject,message) values(ticket,personal,'Private subject','Private details');
  insert into public.workspaces(id,owner_id,name,kind,currency,plan,paid_through,seats)
    values(family,buyer,'Private group','Family','USD','Family',current_date+3,5);
  insert into public.invites(id,workspace_id,email,role) values(invite,family,'push-guest@example.invalid','Member');
  insert into public.reminder_preferences(recipient,workspace_id,enabled,timezone,local_time)
    values(buyer,personal,true,'UTC','00:00');
  perform set_config('request.jwt.claim.sub',buyer::text,true);
  perform public.save_dashboard_schedule(bill,false,personal,'Private bill',100,'USD','Other',null,'Monthly',1,current_date+2,3,'');
  perform mushavo_internal.collect_android_push();
  perform mushavo_internal.collect_android_push();
  if exists(select from mushavo_internal.android_changes) then raise exception 'A source failed to expand'; end if;
  if (select count(*) from mushavo_internal.android_push_queue where route='staff_review')<>2
    or exists(select from mushavo_internal.android_push_queue where route='staff_review'
      and (recipient not in (finance,manager) or reference<>invoice::text))
    or (select count(*) from mushavo_internal.android_push_queue where route='staff_ticket')<>2
    or exists(select from mushavo_internal.android_push_queue where route='staff_ticket' and recipient not in (support_user,manager))
    or not exists(select from mushavo_internal.android_push_queue where route='staff_signup' and recipient=manager)
    or not exists(select from mushavo_internal.android_push_queue where route='payment_submitted' and recipient=buyer)
    or not exists(select from mushavo_internal.android_push_queue where route='invitation' and recipient=guest and reference='')
    or (select count(*) from mushavo_internal.android_push_queue where route='bill_due' and recipient=buyer)<>1
    or not exists(select from mushavo_internal.android_push_queue where route='expiring' and recipient=buyer and reference=family::text)
    then raise exception 'Incorrect event recipients or duplicates'; end if;
  for q in select p.*,d.version,d.session_id from mushavo_internal.android_push_queue p
      join mushavo_internal.android_push_devices d using(device) loop
    if not mushavo_internal.check_android_event(q.recipient,q.kind,q.route,q.reference,q.event,q.version,q.session_id)
      then raise exception 'Valid % incorrectly excluded',q.route; end if;
  end loop;
  perform public.record_payment(gen_random_uuid(),bill,current_date+2,current_date,100,'Card','Private details',null,null);
  update public.workspaces set paid_through=now()+interval '60 days' where id=family;
  update public.invites set status='Cancelled' where id=invite;
  update public.invoices set status='Declined',reviewed_at=now() where id=invoice;
  perform set_config('request.jwt.claim.sub',support_user::text,true);
  update public.tickets set status='Waiting for customer' where id=ticket;
  insert into public.ticket_messages(ticket_id,body) values(ticket,'Private staff reply');
  perform mushavo_internal.staff_alert('sales','sample',now(),jsonb_build_object('day',current_date::text));
  perform mushavo_internal.staff_alert('signups','sample',now(),jsonb_build_object('day',current_date::text));
  perform mushavo_internal.staff_alert('payment_mail','sample',now(),jsonb_build_object('day',current_date::text));
  delete from public.staff where user_id=finance;
  insert into mushavo_internal.android_release_history(revision,version,mode,message,url,changed_by)
    values(1,'1.3.9','optional','Private test text','https://mushavobudget.com/downloads/Mushavo-Budget-1.3.9.apk',manager);
  batch:=public.claim_android_push(20);
  if exists(select from mushavo_internal.android_changes) then raise exception 'Sources still pending after lease'; end if;
  if batch::text like '%Private%' or batch::text like '%@example.invalid%' then raise exception 'Private fields escaped'; end if;
  if exists(select from jsonb_array_elements(batch) x where x->>'route' in
     ('staff_review','payment_submitted','invitation','bill_due','expiring','staff_ticket'))
     or exists(select from jsonb_array_elements(batch) x join mushavo_internal.android_push_devices d on d.device=(x->>'device')::uuid
       where d.recipient=finance or (x->>'route'='update' and d.recipient=guest))
    then raise exception 'Stale or ineligible event dispatched'; end if;
  foreach r in array array['staff_digest','staff_mail','staff_config','support_reply','payment_declined'] loop
    if (select count(*) from jsonb_array_elements(batch) x where x->>'route'=r)<>1
       then raise exception 'Expected one % alert',r; end if;
  end loop;
  if (select count(*) from jsonb_array_elements(batch) x where x->>'route'='update')<>3
    then raise exception 'Version comparison or access check incorrect'; end if;
  insert into mushavo_internal.android_release_history(revision,version,mode,message,url,changed_by)
    values(2,'1.3.9','off','','',manager);
  if mushavo_internal.check_android_event(buyer,'updates','update','','release:1','1.3.8',null)
    then raise exception 'Withdrawn update still eligible'; end if;
  if public.claim_android_push(20)<>'[]'::jsonb then raise exception 'Duplicate claim'; end if;
end $$;
rollback;

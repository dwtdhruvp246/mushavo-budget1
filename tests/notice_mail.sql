-- Isolated, fictional transaction only. No HTTP, user-facing mail or live tokens.
begin;
set local timezone='UTC';
set constraints all immediate;
create temp table notice_wakes(id integer);
create or replace function mushavo_internal.dispatch_reminder_worker() returns void
language plpgsql security invoker set search_path='' as $$
begin
  insert into pg_temp.notice_wakes(id) values(1);
end $$;
do $$
begin
  if exists(select from mushavo_internal.notice_mail_config where enabled_at is not null)
     or exists(select from mushavo_internal.notice_mail)
     or exists(select from unnest(array['anon','authenticated','service_role']) as r(role_name)
       where has_table_privilege(role_name,'mushavo_internal.notice_mail','select,insert,update,delete')
         or has_table_privilege(role_name,'mushavo_internal.notice_mail_config','select,insert,update,delete')
         or has_function_privilege(role_name,'mushavo_internal.wake_notice_mail()','execute')
         or has_function_privilege(role_name,'mushavo_internal.capture_notice_mail()','execute')
         or has_function_privilege(role_name,'mushavo_internal.enqueue_notice_mail()','execute')
         or has_function_privilege(role_name,'public.claim_notice_mail(text)','execute')<>(role_name='service_role')
         or has_function_privilege(role_name,'public.finish_notice_mail(uuid,uuid,text,text)','execute')<>(role_name='service_role'))
    then raise exception 'Customer mail enabled or exposed unexpectedly'; end if;
  perform set_config('notice_test.job',(select decrypted_secret from vault.decrypted_secrets
    where name='mushavo_reminder_cron_token'),true);
end $$;
set local role service_role;
do $$begin
  begin
    perform public.claim_notice_mail('wrong');
    raise exception 'Invalid scheduler proof accepted';
  exception when insufficient_privilege then null; end;
  if public.claim_notice_mail(current_setting('notice_test.job')) is not null then raise exception 'Unexpected notice'; end if;
end $$;
reset role;

create function pg_temp.next_mail(expected text,addr text) returns jsonb language plpgsql as $$
declare m jsonb;
begin
  m:=public.claim_notice_mail(current_setting('notice_test.job'));
  if m->>'kind' is distinct from expected or m->>'to' is distinct from addr or
      m->>'id' is null or m->>'lease' is null or m::text like '%Private fixture%' then
    raise exception 'Expected one private % notice, got %',expected,coalesce(m->>'kind','no'); end if;
  return m;
end $$;
create function pg_temp.accept_mail(expected text,addr text) returns void language plpgsql as $$
declare m jsonb:=pg_temp.next_mail(expected,addr);
begin
  perform public.finish_notice_mail((m->>'id')::uuid,(m->>'lease')::uuid,'sent','fixture');
end $$;
create function pg_temp.no_mail(reason text) returns void language plpgsql as $$
declare m jsonb:=public.claim_notice_mail(current_setting('notice_test.job'));
begin
  if m is not null then raise exception 'Unexpected notice % at %',m->>'kind',reason; end if;
end $$;

do $$
declare
  owner_id_ uuid:=gen_random_uuid(); member_id_ uuid:=gen_random_uuid(); agent uuid:=gen_random_uuid();
  early uuid:=gen_random_uuid(); late uuid:=gen_random_uuid(); past uuid:=gen_random_uuid();
  trial uuid:=gen_random_uuid(); second uuid:=gen_random_uuid(); closing uuid:=gen_random_uuid();
  family uuid:=gen_random_uuid(); pending uuid:=gen_random_uuid(); accepted uuid:=gen_random_uuid();
  declined uuid:=gen_random_uuid(); ticket uuid:=gen_random_uuid(); temp_ticket uuid:=gen_random_uuid();
  m jsonb; old_lease uuid; t uuid;
begin
  insert into auth.users(id,email,created_at,email_confirmed_at,raw_app_meta_data) values
    (owner_id_,'owner-notice@example.invalid',now()-interval '2 days',now(),'{}'),
    (member_id_,'member-notice@example.invalid',now()-interval '2 days',now(),'{}'),
    (early,'old-notice@example.invalid',now()-interval '2 days',null,'{}'),
    (past,'past-notice@example.invalid',now()-interval '2 days',now(),'{}'),
    (trial,'trial-notice@example.invalid',now()-interval '2 days',now(),'{}'),
    (second,'another-notice@example.invalid',now()-interval '2 days',now(),'{}'),
    (closing,'delete-notice@example.invalid',now()-interval '2 days',now(),'{}'),
    (agent,'support-notice@example.invalid',now()-interval '2 days',now(),'{"staff_only":true}');
  insert into public.staff(user_id,role) values(agent,'Support');
  if exists(select from mushavo_internal.notice_mail) then raise exception 'Events captured before launch'; end if;
  update mushavo_internal.notice_mail_config set enabled_at=now()-interval '1 minute';
  update auth.users set email_confirmed_at=now() where id=early;
  insert into auth.users(id,email,created_at,raw_app_meta_data,raw_user_meta_data)
    values(late,'welcome-notice@example.invalid',now(),'{}','{"full_name":"Fictional customer"}');
  insert into auth.users(id,email,created_at,email_confirmed_at,raw_app_meta_data)
    values(gen_random_uuid(),'staff-notice@example.invalid',now(),now(),'{"staff_only":true}');
  perform pg_temp.no_mail('old, unconfirmed or staff');
  update auth.users set email_confirmed_at=now() where id=late;
  update auth.users set email_confirmed_at=now() where id=late;
  m:=pg_temp.next_mail('welcome','welcome-notice@example.invalid');
  if m->>'name' is distinct from 'Fictional customer' then raise exception 'Welcome missing name'; end if;
  perform pg_temp.no_mail('repeat confirmation and concurrent claim');
  old_lease:=(m->>'lease')::uuid;
  perform public.finish_notice_mail((m->>'id')::uuid,old_lease,'retry',null);
  perform pg_temp.no_mail('retry backoff');
  update mushavo_internal.notice_mail set next_attempt=now() where id=(m->>'id')::uuid;
  m:=pg_temp.next_mail('welcome','welcome-notice@example.invalid');
  if (m->>'lease')::uuid=old_lease then raise exception 'Did not rotate lease'; end if;
  begin
    perform public.finish_notice_mail((m->>'id')::uuid,old_lease,'sent',null);
    raise exception 'Stale lease accepted';
  exception when raise_exception then
    if sqlerrm<>'Notice lease unavailable' then raise; end if;
  end;
  perform public.finish_notice_mail((m->>'id')::uuid,(m->>'lease')::uuid,'unknown',null);
  insert into auth.users(id,email,created_at,email_confirmed_at,raw_app_meta_data)
    values(gen_random_uuid(),'immediate-notice@example.invalid',now(),now(),'{}');
  perform pg_temp.accept_mail('welcome','immediate-notice@example.invalid');

  insert into public.workspaces(id,owner_id,name,kind,plan,currency,seats,paid_through)
    values(family,owner_id_,'Private fixture','Family','Family','USD',5,now()+interval '1 year');
  perform set_config('request.jwt.claim.sub',owner_id_::text,true);
  perform public.family_invite(family,pending,'member-notice@example.invalid','Adult');
  perform public.family_invite(family,pending,'member-notice@example.invalid','Adult');
  update public.invites set status='Cancelled' where id=pending;
  perform pg_temp.no_mail('cancelled before dispatch');
  perform public.family_invite(family,declined,'member-notice@example.invalid','Adult');
  perform pg_temp.accept_mail('family_invite','member-notice@example.invalid');
  update public.invites set status='Declined' where id=declined;
  perform pg_temp.accept_mail('family_rejected','owner-notice@example.invalid');
  perform public.family_invite(family,accepted,'member-notice@example.invalid','Adult');
  update public.invites set status='Accepted' where id=accepted;
  perform pg_temp.accept_mail('family_accepted','owner-notice@example.invalid');
  perform pg_temp.no_mail('accepted before invitation dispatch');
  insert into public.members(workspace_id,user_id,role,relationship_role) values(family,member_id_,'Member','Adult');

  -- Trial deadlines. Include a paid Personal, a Family member, a Family owner,
  -- a pre-launch expired trial and an in-flight upgrade at dispatch time.
  update public.workspaces set cashbook_trial_ends_at=now()-interval '1 hour' where owner_id=past and kind='Personal';
  update public.workspaces set plan='Personal',paid_through=now()+interval '1 month' where owner_id=early and kind='Personal';
  update public.workspaces set cashbook_trial_ends_at=now()+interval '72 hours'
    where owner_id in (early,owner_id_,member_id_,trial) and kind='Personal';
  if not mushavo_internal.enqueue_notice_mail() then raise exception 'Missing trial warning'; end if;
  perform mushavo_internal.enqueue_notice_mail();
  m:=pg_temp.next_mail('cashbook_ending','trial-notice@example.invalid');
  if (m->>'expires_at')::timestamptz is distinct from now()+interval '72 hours' then raise exception 'Wrong trial deadline'; end if;
  perform public.finish_notice_mail((m->>'id')::uuid,(m->>'lease')::uuid,'sent','fixture');
  perform pg_temp.no_mail('protected trial or duplicate warning');
  update public.workspaces set cashbook_trial_ends_at=now() where owner_id in(trial,second,member_id_) and kind='Personal';
  perform mushavo_internal.enqueue_notice_mail();
  update public.workspaces set plan='Personal',paid_through=now()+interval '1 year' where owner_id=second and kind='Personal';
  perform pg_temp.accept_mail('cashbook_expired','trial-notice@example.invalid');
  perform pg_temp.no_mail('trial upgraded before send');

  perform set_config('request.jwt.claim.sub',member_id_::text,true);
  insert into public.tickets(id,workspace_id,subject,message) values(ticket,family,'Private fixture','Private fixture details');
  perform pg_temp.accept_mail('ticket_submitted','member-notice@example.invalid');
  insert into public.ticket_messages(ticket_id,body) values(ticket,'Private fixture customer reply');
  perform pg_temp.no_mail('self reply');
  perform set_config('request.jwt.claim.sub',agent::text,true);
  insert into public.ticket_messages(ticket_id,body) values(ticket,'Private fixture staff reply');
  perform pg_temp.accept_mail('support_reply','member-notice@example.invalid');
  update public.tickets set status='Closed' where id=ticket;
  insert into public.ticket_messages(ticket_id,body) values(ticket,'Private fixture final reply');
  perform pg_temp.accept_mail('ticket_closed','member-notice@example.invalid');
  perform pg_temp.no_mail('merged ticket close and staff reply');
  perform set_config('request.jwt.claim.sub',member_id_::text,true);
  insert into public.tickets(id,workspace_id,subject,message) values(temp_ticket,family,'Private fixture','Private fixture test');
  delete from public.members where user_id=member_id_ and workspace_id=family;
  perform pg_temp.no_mail('removed member');
  -- The same fixture's trial expired at now() while Family still covered it.
  -- Removal ends that coverage, so the next sweep should send exactly one
  -- expiry notification to the newly ineligible member, not a ticket email.
  perform mushavo_internal.enqueue_notice_mail();
  perform pg_temp.accept_mail('cashbook_expired','member-notice@example.invalid');
  perform mushavo_internal.enqueue_notice_mail();
  perform pg_temp.no_mail('duplicate expiration after membership removal');

  if exists(select from mushavo_internal.notice_mail where kind='deletion_completed') then
    raise exception 'Premature deletion notice'; end if;
  update auth.users set deleted_at=now(),email='deleted@example.invalid' where id=closing;
  m:=pg_temp.next_mail('deletion_completed','delete-notice@example.invalid');
  perform public.finish_notice_mail((m->>'id')::uuid,(m->>'lease')::uuid,'sent','fixture');
  if exists(select from mushavo_internal.notice_mail where deleted_address is not null) then
    raise exception 'Retained email after deletion receipt'; end if;
  -- A real hard deletion only completes after all foreign keys have cleared.
  delete from public.workspaces where owner_id=past;
  delete from auth.users where id=past;
  m:=pg_temp.next_mail('deletion_completed','past-notice@example.invalid');
  update mushavo_internal.notice_mail set leased_at=now()-interval '12 minutes' where kind='deletion_completed' and state='sending';
  perform mushavo_internal.enqueue_notice_mail();
  perform pg_temp.no_mail('uncertain lease or old milestones');
  if exists(select from mushavo_internal.notice_mail where deleted_address is not null) then
    raise exception 'Retained deleted address after lease expiry'; end if;
  if (select count(*) from pg_temp.notice_wakes)<>1 then raise exception 'Worker startup was missing or duplicated'; end if;
end $$;
rollback;

-- Controls 10–24, 48–49, 58–59, 78–89, 96, 106–119.
-- Fictional rollback-only clock, verification values and scheduler wakes.
begin;
set local timezone='UTC';
set local plpgsql.check_asserts=on;
set constraints all immediate;
create or replace function mushavo_internal.dispatch_reminder_worker() returns void
language plpgsql security invoker set search_path='' as $$begin return; end$$;

do $test$
declare
  boss uuid:=gen_random_uuid(); teammate uuid:=gen_random_uuid(); team uuid:=gen_random_uuid();
  req uuid:=gen_random_uuid(); closure_id uuid:=gen_random_uuid(); msg jsonb; token_ text; t timestamptz;
  old_lease uuid; scheduled_at timestamptz:=now()+interval '360 hours';
begin
  assert not exists(select from unnest(array['anon','authenticated','service_role']) as x(role_name)
    where has_function_privilege(role_name,'mushavo_internal.closure_code(uuid,uuid,text)','execute')
      or has_function_privilege(role_name,'mushavo_internal.closure_completion_address(uuid,uuid)','execute')
      or has_function_privilege(role_name,'mushavo_internal.closure_notify(uuid,uuid,text,uuid,timestamptz)','execute')
      or has_function_privilege(role_name,'mushavo_internal.closure_mail_payload(mushavo_internal.notice_mail,text)','execute')
      or has_column_privilege(role_name,'mushavo_internal.notice_mail','closure_code','select,update,insert'));
  select decrypted_secret into strict token_ from vault.decrypted_secrets where name='mushavo_reminder_cron_token';
  insert into auth.users(id,email,created_at,email_confirmed_at,raw_app_meta_data)
    values(boss,'closure-owner@example.invalid',now()-interval '3 days',now()-interval '1 day','{}'),
      (teammate,'closure-member@example.invalid',now()-interval '3 days',now()-interval '1 day','{}');
  insert into public.workspaces(id,owner_id,kind,plan,name,paid_through,seats)
    values(team,boss,'Business','Business','Private team',now()+interval '1 year',5);
  insert into public.members(workspace_id,user_id,role) values(team,teammate,'Member');
  insert into mushavo_internal.closures(id,user_id,kind,workspace_id,status,created_at)
    values(req,boss,'workspace',team,'Pending verification',now());
  update mushavo_internal.notice_mail_config set enabled_at=now()-interval '1 hour';
  perform mushavo_internal.closure_code(req,boss,'00987654');
  msg:=public.claim_notice_mail(token_);
  assert msg->>'event'='verification' and msg->>'action'='workspace' and msg->>'code'='00987654'
    and msg->>'to'='closure-owner@example.invalid' and not msg?'workspace','Wrong verification payload';
  old_lease:=(msg->>'lease')::uuid;
  perform public.finish_notice_mail((msg->>'id')::uuid,old_lease,'retry',null);
  assert public.claim_notice_mail(token_) is null,'No backoff on retry';
  update mushavo_internal.notice_mail set next_attempt=now() where closure_request=req;
  msg:=public.claim_notice_mail(token_);
  assert msg->>'code'='00987654' and old_lease<>(msg->>'lease')::uuid,'Retry did not rotate lease';
  perform public.finish_notice_mail((msg->>'id')::uuid,(msg->>'lease')::uuid,'sent',null);
  assert not exists(select from mushavo_internal.notice_mail where closure_code is not null),'Verification retained after delivery';
  update mushavo_internal.closures set status='Scheduled',due_at=scheduled_at where id=req;
  perform mushavo_internal.closure_notify(req,boss,'scheduled',team,scheduled_at);
  perform mushavo_internal.closure_notify(req,teammate,'scheduled',team,scheduled_at);
  perform mushavo_internal.closure_notify(req,teammate,'scheduled',team,scheduled_at);
  assert (select count(*)=6 from mushavo_internal.notice_mail where closure_request=req and state='waiting');
  assert (select count(*)=2 from mushavo_internal.notice_mail where closure_request=req and closure_event='week'
    and next_attempt=scheduled_at-interval '168 hours' and next_attempt=now()+interval '192 hours');
  assert (select count(*)=2 from mushavo_internal.notice_mail where closure_request=req and closure_event='day'
    and next_attempt=scheduled_at-interval '24 hours' and next_attempt=now()+interval '336 hours');
  for n in 1..2 loop
    msg:=public.claim_notice_mail(token_);
    assert msg->>'event'='scheduled' and msg->>'audience'=case when msg->>'to'='closure-owner@example.invalid'
      then 'owner' else 'member' end and msg::text not like '%Private team%' and (msg->>'expires_at')::timestamptz=scheduled_at;
    perform public.finish_notice_mail((msg->>'id')::uuid,(msg->>'lease')::uuid,'sent',null);
  end loop;
  assert public.claim_notice_mail(token_) is null;
  -- Simulate a removed member and both reminder windows without changing system time.
  delete from public.members where user_id=teammate and workspace_id=team;
  foreach t in array array[now()+interval '167 hours',now()+interval '23 hours'] loop
    update mushavo_internal.closures set due_at=t where id=req;
    update mushavo_internal.notice_mail set closure_due=t, next_attempt=now()
      where closure_request=req and closure_event=case when t>now()+interval '24 hours' then 'week' else 'day' end;
    msg:=public.claim_notice_mail(token_);
    assert msg->>'to'='closure-owner@example.invalid'
      and msg->>'event'=case when t>now()+interval '24 hours' then 'week' else 'day' end;
    perform public.finish_notice_mail((msg->>'id')::uuid,(msg->>'lease')::uuid,'sent',null);
    assert public.claim_notice_mail(token_) is null,'Former member received a reminder';
  end loop;
  update mushavo_internal.closures set status='Cancelled' where id=req;
  perform mushavo_internal.closure_notify(req,boss,'cancelled',team);
  msg:=public.claim_notice_mail(token_);
  assert msg->>'event'='cancelled';
  perform public.finish_notice_mail((msg->>'id')::uuid,(msg->>'lease')::uuid,'sent',null);

  -- A member leaving voluntarily gets only the dedicated email. The
  -- independent Business in-app access notice remains available.
  insert into mushavo_internal.closures(id,user_id,kind,status,workspace_id)
    values(closure_id,teammate,'leave','Completed',team);
  perform mushavo_internal.closure_notify(closure_id,teammate,'left',team);
  msg:=public.claim_notice_mail(token_);
  assert msg->>'event'='left' and msg->>'to'='closure-member@example.invalid';
  assert not exists(select from mushavo_internal.business_notices where recipient=teammate and kind='removed' and mail);
  perform public.finish_notice_mail((msg->>'id')::uuid,(msg->>'lease')::uuid,'sent',null);
  closure_id:=gen_random_uuid();
  insert into mushavo_internal.closures(id,user_id,kind,status,created_at)
    values(closure_id,boss,'account','Pending verification',now());
  perform mushavo_internal.closure_code(closure_id,boss,'10000000');
  update mushavo_internal.notice_mail set deadline=now() where closure_request=closure_id;
  perform mushavo_internal.enqueue_notice_mail();
  assert not exists(select from mushavo_internal.notice_mail where closure_code is not null),'Expired code retained';
  update mushavo_internal.closures set status='Scheduled',due_at=scheduled_at where id=closure_id;
  perform mushavo_internal.closure_notify(closure_id,boss,'scheduled',null,scheduled_at);
  update mushavo_internal.closures set status='Needs confirmation' where id=closure_id;
  perform mushavo_internal.closure_notify(closure_id,boss,'blocked');
  assert not exists(select from mushavo_internal.notice_mail where closure_request=closure_id
    and state='waiting' and closure_event in ('scheduled','week','day')),'Obsolete notice still waiting';
  msg:=public.claim_notice_mail(token_);
  assert msg->>'event'='blocked';
  perform public.finish_notice_mail((msg->>'id')::uuid,(msg->>'lease')::uuid,'sent',null);

  update mushavo_internal.closures set status='Processing',due_at=now() where id=closure_id;
  perform mushavo_internal.closure_completion_address(closure_id,boss);
  assert public.claim_notice_mail(token_) is null,'Receipt sent before account deletion';
  update auth.users set deleted_at=now(),email='deleted-closure@example.invalid' where id=boss;
  assert public.claim_notice_mail(token_) is null,'Receipt sent before completion';
  update mushavo_internal.closures set status='Completed' where id=closure_id;
  perform mushavo_internal.closure_notify(closure_id,boss,'completed');
  perform mushavo_internal.closure_notify(closure_id,boss,'completed');
  msg:=public.claim_notice_mail(token_);
  assert msg->>'kind'='deletion_completed' and msg->>'to'='closure-owner@example.invalid';
  perform public.finish_notice_mail((msg->>'id')::uuid,(msg->>'lease')::uuid,'sent',null);
  assert public.claim_notice_mail(token_) is null,'Duplicate receipt';
  assert not exists(select from mushavo_internal.notice_mail where deleted_address is not null or closure_code is not null);
end $test$;
rollback;

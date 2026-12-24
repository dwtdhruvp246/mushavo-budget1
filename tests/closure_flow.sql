-- Controls 10–24, 29–32, 36, 51, 58–60, 72–76, 94, 98–100, 104, 112–113 and 119.
-- Fictional actors and an inert sender. All changes roll back after the checks.
begin;
set local plpgsql.check_asserts=on;
set local timezone='UTC';
set constraints all immediate;
create or replace function mushavo_internal.dispatch_reminder_worker() returns void
language plpgsql security invoker set search_path='' as $$begin return; end$$;
create function pg_temp.cf(n integer) returns uuid language sql immutable as $$
  select ('98030000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
create function pg_temp.cf_login(n integer,age_seconds integer default 0) returns void
language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub',coalesce(pg_temp.cf(n)::text,''),true);
  perform set_config('request.jwt.claims',case when n is null then '{}' else jsonb_build_object(
    'sub',pg_temp.cf(n),'role','authenticated','aal','aal2','email','closure-flow-'||n||'@example.invalid',
    'session_id',pg_temp.cf(100+n),'amr',jsonb_build_array(jsonb_build_object('method','password',
      'timestamp',floor(extract(epoch from clock_timestamp()))-age_seconds)))::text end,true);
end$$;
create function pg_temp.cf_begin(k text,w uuid default null,recipient uuid default null,offer uuid default null)
returns uuid language plpgsql as $$
declare centre jsonb:=public.closure_centre(); signature_ text; started jsonb;
begin
  if w is null then signature_:=centre#>>'{account,signature}';
  else select v->>'signature' into signature_ from jsonb_array_elements(centre->'workspaces') v where v->>'id'=w::text; end if;
  started:=public.closure_command(k,w,recipient,offer,signature_);
  assert started->>'status'='Pending verification' and not (started ?| array['code','code_hash','mailbox']);
  return (started->>'id')::uuid;
end$$;
create function pg_temp.cf_verify(q uuid,expected text) returns void language plpgsql as $$
declare result jsonb; challenge text;
begin
  select closure_code into strict challenge from mushavo_internal.notice_mail
    where closure_request=q and closure_event='verification' and state='waiting';
  assert challenge ~ '^[0-9]{8}$';
  result:=public.closure_command('confirm',p_id=>q,p_code=>challenge);
  assert result->>'status'=expected,'Unexpected confirmation outcome';
  if expected='Scheduled' then
    assert (select due_at-confirmed_at=interval '360 hours' from mushavo_internal.closures where id=q),
      'The cancellation window must last exactly 15 days for accounts and workspaces';
  elsif expected='Awaiting acceptance' then
    assert (select due_at-confirmed_at=interval '168 hours' from mushavo_internal.closures where id=q),
      'Transfer acceptance must still last seven days';
  end if;
  assert not exists(select from mushavo_internal.notice_mail where closure_request=q and closure_code is not null);
  assert not exists(select from mushavo_internal.closures where id=q and code_hash is not null);
  assert public.closure_command('confirm',p_id=>q,p_code=>challenge)->>'status'=expected;
  assert (select count(*)=1 from mushavo_internal.closure_events where request_id=q and action=expected),
    'Repeated confirmation wrote a duplicate event';
end$$;
create function pg_temp.cf_due(q uuid) returns void language plpgsql as $$
begin
  update mushavo_internal.closures set created_at=created_at-interval '360 hours',
    confirmed_at=confirmed_at-interval '360 hours',due_at=due_at-interval '360 hours'
    where id=q and status='Scheduled';
  assert found and (select due_at=now() from mushavo_internal.closures where id=q);
  -- No cancellation at the exact deadline, even before the first worker run.
  begin
    perform public.closure_command('cancel',p_id=>q);
    assert false,'Cancellation allowed at the deadline';
  exception when raise_exception then
    assert sqlerrm='This request can no longer be cancelled.';
  end;
  perform pg_temp.cf_login(null);
  perform public.closure_work();
end$$;

insert into auth.users(id,email,created_at,email_confirmed_at,raw_app_meta_data)
  select pg_temp.cf(n),'closure-flow-'||n||'@example.invalid',now()-interval '1 year',now()-interval '1 year',
    case when n in (4,5) then '{"staff_only":true}'::jsonb else '{}'::jsonb end
    from generate_series(1,7) n;
insert into auth.sessions(id,user_id,created_at)
  select pg_temp.cf(n+100),pg_temp.cf(n),now() from generate_series(1,7) n;
insert into public.staff(user_id,role) values(pg_temp.cf(4),'Support'),(pg_temp.cf(5),'Finance');
insert into public.workspaces(id,owner_id,kind,plan,name,currency,paid_through,seats,business_setup_complete)
  select pg_temp.cf(n),pg_temp.cf(owner_num),k,k,'Fictional shared '||n,'USD',now()+interval '1 year',5,true
    from (values (10,1,'Family'),(11,1,'Business'),(12,6,'Family')) t(n,owner_num,k);
insert into public.members(workspace_id,user_id,role,relationship_role)
  select pg_temp.cf(w),pg_temp.cf(n),'Member','Adult' from (values(10,2),(11,2),(12,7)) t(w,n);
update mushavo_internal.notice_mail_config set enabled_at=now()-interval '1 hour';

do $checks$
declare
  boss uuid:=pg_temp.cf(1); colleague uuid:=pg_temp.cf(2);
  family_id uuid:=pg_temp.cf(10); company_id uuid:=pg_temp.cf(11); transfer_id uuid:=pg_temp.cf(12);
  legacy_id uuid:=pg_temp.cf(20); home uuid; current_space uuid;
  req uuid; offer uuid; bad text; answer jsonb; old_signature text;
begin
  assert not has_function_privilege('anon','public.closure_centre()','execute');
  assert not has_function_privilege('anon','public.closure_command(text,uuid,uuid,uuid,text,text)','execute');
  assert has_function_privilege('authenticated','public.closure_command(text,uuid,uuid,uuid,text,text)','execute');
  assert not has_function_privilege('authenticated','public.closure_work()','execute');
  assert has_function_privilege('service_role','public.closure_work()','execute');
  assert not has_table_privilege('authenticated','mushavo_internal.closures','select,insert,update,delete');
  assert not has_table_privilege('authenticated','mushavo_internal.closure_events','select,insert,update,delete');
  select id into strict home from public.workspaces where owner_id=boss and kind='Personal';
  perform pg_temp.cf_login(1,360);
  begin perform pg_temp.cf_begin('account'); assert false,'Stale password proof accepted';
  exception when insufficient_privilege then null; end;
  perform pg_temp.cf_login(1);
  begin perform pg_temp.cf_begin('workspace',home); assert false,'Personal workspace deleted independently';
  exception when insufficient_privilege then null; end;
  begin perform public.closure_admin(); assert false,'Customer gained access to administrative requests';
  exception when insufficient_privilege then null; end;
  perform pg_temp.cf_login(5);
  begin perform public.closure_admin(); assert false,'Finance gained access to administrative requests';
  exception when insufficient_privilege then null; end;

  -- Support closing a legacy enquiry can never schedule an account deletion.
  perform pg_temp.cf_login(1);
  perform public.request_account_deletion(legacy_id,public.account_deletion_preview()#>>'{scope,signature}');
  assert jsonb_array_length(public.closure_centre()#>'{account,blockers}')>0;
  perform pg_temp.cf_login(4);
  update public.enquiries set status='Closed' where id=legacy_id;
  assert (select status='Review closed' from mushavo_internal.account_deletion_requests where id=legacy_id);
  perform pg_temp.cf_login(null);
  perform public.closure_work();
  assert not exists(select from mushavo_internal.closures where user_id=boss);
  assert exists(select from public.users where user_id=boss);

  -- Exhaust the code challenge. Never expose the emailed value in a feed.
  perform pg_temp.cf_login(1);
  req:=pg_temp.cf_begin('account');
  select case when closure_code='00000000' then '11111111' else '00000000' end into strict bad
    from mushavo_internal.notice_mail where closure_request=req;
  for attempt in 1..5 loop
    answer:=public.closure_command('confirm',p_id=>req,p_code=>bad);
    assert answer->>'status'=(case when attempt=5 then 'Expired' else 'Invalid code' end);
  end loop;
  assert (select code_hash is null and attempts=5 from mushavo_internal.closures where id=req);
  assert not exists(select from mushavo_internal.notice_mail where closure_request=req and closure_code is not null);

  req:=pg_temp.cf_begin('account');
  perform pg_temp.cf_login(3);
  assert not (public.closure_centre()->'requests' @> jsonb_build_array(jsonb_build_object('id',req)));
  begin perform public.closure_command('confirm',p_id=>req,p_code=>'00000000');assert false;
  exception when insufficient_privilege then null; end;
  begin perform public.closure_command('cancel',p_id=>req);assert false;
  exception when insufficient_privilege then null; end;
  perform pg_temp.cf_login(2);
  begin perform pg_temp.cf_begin('workspace',family_id); assert false,'Member authorised workspace deletion';
  exception when insufficient_privilege then null; end;
  perform pg_temp.cf_login(1);
  perform pg_temp.cf_verify(req,'Scheduled');
  -- Move into the last minute of the 15-day cancellation period.
  update mushavo_internal.closures set created_at=created_at-interval '359 hours 59 minutes',
    confirmed_at=confirmed_at-interval '359 hours 59 minutes',due_at=due_at-interval '359 hours 59 minutes' where id=req;
  assert (select count(*)=1 from mushavo_internal.closure_notices where request_id=req and recipient=colleague and event='scheduled');
  perform pg_temp.cf_login(null);
  perform public.closure_work();
  assert (select status='Scheduled' from mushavo_internal.closures where id=req),'Premature execution';
  perform pg_temp.cf_login(4);
  answer:=public.closure_admin();
  assert answer @> jsonb_build_array(jsonb_build_object('id',req,'status','Scheduled'));
  assert answer::text not like '%Fictional shared%' and answer::text not like '%@example.invalid%'
    and answer::text not like '%code_hash%' and answer::text not like '%mailbox%';
  perform pg_temp.cf_login(1);
  assert public.closure_centre()->'requests' @> jsonb_build_array(jsonb_build_object('id',req,'can_cancel',true));
  assert public.closure_command('cancel',p_id=>req)->>'status'='Cancelled';
  assert not exists(select from mushavo_internal.notice_mail where closure_request=req and closure_event in ('week','day') and state='waiting');
  assert exists(select from mushavo_internal.notice_mail where closure_request=req and closure_event='cancelled' and recipient=colleague);
  begin update mushavo_internal.closure_events set action='Completed' where request_id=req; assert false;
  exception when insufficient_privilege then null; end;

  -- Reject an out-of-date preview and a changed scope after confirmation.
  old_signature:=mushavo_internal.closure_signature(boss,family_id);
  update public.workspaces set name='Fictional shared household' where id=family_id;
  begin
    perform public.closure_command('workspace',p_workspace=>family_id,p_signature=>old_signature);
    assert false,'Stale workspace preview accepted';
  exception when sqlstate 'PT409' then null; end;
  req:=pg_temp.cf_begin('workspace',family_id);
  perform pg_temp.cf_verify(req,'Scheduled');
  update public.workspaces set name='Fictional shared updated' where id=family_id;
  perform pg_temp.cf_due(req);
  assert (select status='Needs confirmation' from mushavo_internal.closures where id=req);
  assert exists(select from public.workspaces where id=family_id and owner_id=boss and not suspended);
  assert exists(select from public.members where workspace_id=family_id and user_id=colleague);
  foreach current_space in array array[family_id,company_id] loop
    perform pg_temp.cf_login(1);
    req:=pg_temp.cf_begin('workspace',current_space);
    perform pg_temp.cf_verify(req,'Scheduled');
    perform pg_temp.cf_due(req);
    assert (select status='Completed' from mushavo_internal.closures where id=req);
    assert exists(select from public.workspaces where id=current_space and owner_id is null and suspended
      and name='Closed workspace' and paid_through is null);
    assert not exists(select from public.members where workspace_id=current_space);
    assert exists(select from mushavo_internal.closure_notices where request_id=req and recipient=colleague and event='completed');
    assert exists(select from public.workspaces where id=home and owner_id=boss and not suspended);
    assert exists(select from auth.users where id=boss and deleted_at is null);
    perform pg_temp.cf_login(2);
    assert public.member_role(current_space) is null;
    assert not (public.closure_centre()->'workspaces' @> jsonb_build_array(jsonb_build_object('id',current_space)));
  end loop;

  -- An ownership offer alone changes nothing. The recipient must verify consent.
  perform pg_temp.cf_login(6);
  offer:=pg_temp.cf_begin('transfer',transfer_id,pg_temp.cf(7));
  perform pg_temp.cf_verify(offer,'Awaiting acceptance');
  assert (select owner_id=pg_temp.cf(6) from public.workspaces where id=transfer_id);
  perform pg_temp.cf_login(7);
  req:=pg_temp.cf_begin('accept',transfer_id,null,offer);
  perform pg_temp.cf_verify(req,'Completed');
  assert (select owner_id=pg_temp.cf(7) from public.workspaces where id=transfer_id);
  assert exists(select from public.members where workspace_id=transfer_id and user_id=pg_temp.cf(6));
  perform pg_temp.cf_login(6);
  req:=pg_temp.cf_begin('leave',transfer_id);
  perform pg_temp.cf_verify(req,'Completed');
  assert public.member_role(transfer_id) is null;
  assert (select owner_id=pg_temp.cf(7) from public.workspaces where id=transfer_id);
  assert exists(select from public.users where user_id=pg_temp.cf(6));

  -- A grant that was started before finalisation must not let a customer
  -- regain access between database clean-up and the Auth API response.
  perform pg_temp.cf_login(null);
  insert into mushavo_internal.closures(user_id,kind,status) values(pg_temp.cf(3),'account','Processing');
  begin
    insert into public.members(workspace_id,user_id,role,relationship_role)
      values(transfer_id,pg_temp.cf(3),'Member','Adult');
    assert false,'Rejoined after processing started';
  exception when insufficient_privilege then null; end;
  begin
    update public.workspaces set owner_id=pg_temp.cf(3) where id=transfer_id;
    assert false,'Acquired ownership after processing started';
  exception when insufficient_privilege then null; end;
end $checks$;

-- One failed customer transaction should not delay every later customer.
create function pg_temp.simulate_closure_fault() returns trigger language plpgsql as $$
begin
  if old.owner_id=pg_temp.cf(1) and new.owner_id is null then raise exception 'Simulated failure'; end if;
  return new;
end$$;
create trigger simulate_closure_fault before update on public.workspaces
  for each row execute function pg_temp.simulate_closure_fault();
do $$
declare first_req uuid; next_req uuid;
begin
  perform pg_temp.cf_login(1);
  first_req:=pg_temp.cf_begin('account');
  perform pg_temp.cf_verify(first_req,'Scheduled');
  perform pg_temp.cf_due(first_req);
  assert exists(select from mushavo_internal.closures where id=first_req and status='Scheduled' and last_try is not null);
  assert exists(select from public.users where user_id=pg_temp.cf(1));
  assert exists(select from public.workspaces where owner_id=pg_temp.cf(1) and not suspended);
  assert not exists(select from mushavo_internal.closure_events where request_id=first_req and action='Processing');
  perform pg_temp.cf_login(6);
  next_req:=pg_temp.cf_begin('account');
  perform pg_temp.cf_verify(next_req,'Scheduled');
  perform pg_temp.cf_due(next_req);
  assert exists(select from mushavo_internal.closures where id=next_req and status='Processing');
  assert exists(select from mushavo_internal.closures where id=first_req and status='Scheduled');
end$$;
rollback;

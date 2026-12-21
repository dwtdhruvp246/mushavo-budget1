-- Access, consent, account changes, release and delivery controls 10–24, 41–49,
-- 58–59, 65–73, 78–82, 85–89, 96, 101–116 and 119. No remote requests.
begin;
set constraints all immediate;
create function pg_temp.pid_for(n int) returns uuid language sql immutable as $$
  select ('63000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
create function pg_temp.claim_for(n int,level_name text default 'aal1') returns void language sql as $$
  select set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.pid_for(n),
    'session_id',pg_temp.pid_for(n+10),'aal',level_name)::text,true)
$$;
create function pg_temp.ensure_push(ok boolean,issue text) returns void language plpgsql as $$
begin if ok is not true then raise exception 'Push check failed — %',issue; end if; end $$;
create function pg_temp.prefs(promo boolean) returns jsonb language sql as $$
  select '{"enabled":true,"bills":true,"payments":true,"subscription":true,"support":true,"invitations":true,"updates":true,"admin":true}'::jsonb
    || jsonb_build_object('announcements',promo)
$$;
create function pg_temp.push_denied() returns void language plpgsql as $$
begin
  begin
    perform public.android_push_centre();
    raise exception 'History disclosed';
  exception when insufficient_privilege then null; end;
  begin
    perform public.post_android_announcement(pg_temp.pid_for(91),'Hello','Message','all',null,null);
    raise exception 'Unauthorised post succeeded';
  exception when insufficient_privilege then null; end;
end $$;
select pg_temp.ensure_push(not exists(select from mushavo_internal.android_push_config where enabled),'sender starts disabled');
insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data)
  select pg_temp.pid_for(n),'android-push-'||n||'@example.invalid',now(),
    case when n>=3 then '{"staff_only":true}'::jsonb else '{}'::jsonb end from generate_series(1,4) n;
insert into auth.sessions(id,user_id,created_at)
  select pg_temp.pid_for(n+10),pg_temp.pid_for(n),now() from generate_series(1,4) n;
insert into public.staff(user_id,role) values(pg_temp.pid_for(3),'Finance'),(pg_temp.pid_for(4),'Super Admin');
insert into auth.mfa_factors(user_id,id,factor_type,status,created_at,updated_at)
  values(pg_temp.pid_for(4),gen_random_uuid(),'totp','verified',now(),now());

do $$
declare client text; tab text;
begin
  foreach client in array array['anon','authenticated','service_role'] loop
    foreach tab in array array['android_push_devices','android_push_queue','android_announcements','android_push_config'] loop
      if has_table_privilege(client,'mushavo_internal.'||tab,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
        then raise exception 'Direct push table grant: %, %',client,tab; end if;
    end loop;
    if has_function_privilege(client,'public.claim_android_push(integer)','execute')<>(client='service_role') or
       has_function_privilege(client,'public.finish_android_push(uuid,uuid,text,integer)','execute')<>(client='service_role') or
       has_function_privilege(client,'public.android_push_device(text,uuid,text,text,jsonb,text)','execute')<>(client='authenticated')
      then raise exception 'Unexpected push routine grant: %',client; end if;
  end loop;
end $$;
set local role anon;
select pg_temp.push_denied();
set local role authenticated;
select pg_temp.claim_for(3);
select pg_temp.push_denied();
select pg_temp.claim_for(4);
select pg_temp.push_denied();
do $$begin
  perform set_config('request.path','/rpc/android_push_centre',true);
  begin
    perform public.check_app_request();
    raise exception 'Staff assurance bypass';
  exception when sqlstate 'PT403' then null; end;
end $$;
select pg_temp.claim_for(4,'aal2');
select public.check_app_request();
select pg_temp.ensure_push(public.android_push_centre()->>'ready'='false','disabled state');
select pg_temp.claim_for(1);
select pg_temp.push_denied();
do $$
declare
  t text:=repeat('a',120);
  v uuid:=pg_temp.pid_for(21);
  m jsonb;
begin
  m:=public.android_push_device('sync',v,t,'1.3.8',null);
  perform pg_temp.ensure_push(m->>'registered'='false' and m#>>'{prefs,announcements}'='false','no implicit enrolment');
  begin
    perform public.android_push_device('save',v,t,'1.3.8',pg_temp.prefs(true)||'{"other":false}');
    raise exception 'Unknown field accepted';
  exception when invalid_parameter_value then null; end;
  m:=public.android_push_device('save',v,t,'1.3.8',pg_temp.prefs(true),'Africa/Harare');
  perform pg_temp.ensure_push(m->>'registered'='true' and m->'prefs'=pg_temp.prefs(true) and not (m ? 'token'),'save and token secrecy');
  perform pg_temp.claim_for(2);
  m:=public.android_push_device('get',v,t,'1.3.8',null);
  perform pg_temp.ensure_push(m->>'registered'='false','cannot read another installation');
  perform public.android_push_device('remove',v,null,null,null);
  begin
    perform public.android_push_device('save',v,repeat('c',120),'1.3.8',pg_temp.prefs(true));
    raise exception 'Stolen installation UUID changed another registration';
  exception when insufficient_privilege then null; end;
  perform public.android_push_device('save',pg_temp.pid_for(22),repeat('b',120),'1.3.8',pg_temp.prefs(false));
end $$;
reset role;
update mushavo_internal.android_push_config set enabled=true;
set local role authenticated;
select pg_temp.claim_for(4,'aal2');
do $$
declare m jsonb;
begin
  perform pg_temp.ensure_push(public.preview_android_announcement('all',null)='{"users":1,"devices":1}'::jsonb,'announcement opt in');
  perform pg_temp.ensure_push(public.preview_android_announcement('Free',null)->>'users'='1','free plan filtering');
  perform pg_temp.ensure_push(public.preview_android_announcement('staff',null)->>'users'='0','staff filtering');
  perform pg_temp.ensure_push(public.preview_android_announcement('individual','ANDROID-PUSH-2@example.invalid')->>'users'='0','unsubscribed individual');
  begin
    perform public.post_android_announcement(pg_temp.pid_for(80),'News',U&'Hidden\202Etext','all',null,null);
    raise exception 'Bidirectional override accepted';
  exception when invalid_parameter_value then null; end;
  m:=public.post_android_announcement(pg_temp.pid_for(81),'New release','A new feature is available.','all',null,now()+interval '1 day');
  perform public.cancel_android_announcement((m->>'id')::uuid);
  perform pg_temp.ensure_push(public.android_push_centre()#>>'{history,0,status}'='cancelled','cancel upcoming announcement');
  perform public.post_android_announcement(pg_temp.pid_for(82),'News','A public message','individual','android-push-1@example.invalid',null);
  perform public.post_android_announcement(pg_temp.pid_for(82),'News','A public message','individual','android-push-1@example.invalid',null);
  begin
    perform public.post_android_announcement(pg_temp.pid_for(82),'Changed','Conflicting retry','all',null,null);
    raise exception 'Conflicting duplicate accepted';
  exception when invalid_parameter_value then null; end;
end $$;
set local role service_role;
do $$
declare batch jsonb; o jsonb;
begin
  batch:=public.claim_android_push(20);
  perform pg_temp.ensure_push(jsonb_array_length(batch)=1 and batch#>>'{0,token}'=repeat('a',120) and
    batch#>>'{0,kind}'='announcements' and batch#>>'{0,body}'='A public message','only the intended device gets the message');
  o:=batch->0;
  perform pg_temp.ensure_push(public.claim_android_push(20)='[]'::jsonb,'no duplicate claim');
  perform pg_temp.ensure_push(not public.finish_android_push((o->>'id')::uuid,gen_random_uuid(),'accepted',0),'stale lease');
  perform pg_temp.ensure_push(public.finish_android_push((o->>'id')::uuid,(o->>'lease')::uuid,'retry',120),'retry saved');
  perform pg_temp.ensure_push(public.claim_android_push(20)='[]'::jsonb,'respect retry delay');
end $$;
reset role;
update mushavo_internal.android_push_queue set due_at=now() where state='waiting';
set local role service_role;
do $$declare o jsonb;begin
  o:=public.claim_android_push(1)->0;
  perform pg_temp.ensure_push(public.finish_android_push((o->>'id')::uuid,(o->>'lease')::uuid,'accepted',0),'acceptance');
end $$;
set local role authenticated;
select pg_temp.claim_for(4,'aal2');
select pg_temp.ensure_push(exists(select from jsonb_array_elements(public.android_push_centre()->'history') e
  where e->>'accepted'='1' and e->>'status'='complete'),'delivery history');
select public.post_android_announcement(pg_temp.pid_for(83),'Update','Message','all',null,null);
select pg_temp.claim_for(1);
select public.android_push_device('save',pg_temp.pid_for(21),repeat('a',120),'1.3.8',pg_temp.prefs(false));
set local role service_role;
select pg_temp.ensure_push(public.claim_android_push(1)='[]'::jsonb,'withdrawn consent');
set local role authenticated;
-- A delayed unregistration response for a previous token must never delete
-- the replacement token on the same installation.
select pg_temp.claim_for(1);
select public.android_push_device('save',pg_temp.pid_for(21),repeat('a',120),'1.3.8',pg_temp.prefs(true));
select pg_temp.claim_for(4,'aal2');
select public.post_android_announcement(pg_temp.pid_for(84),'Update','Rotated registration','all',null,null);
set local role service_role;
select set_config('mushavo_test.lease',(public.claim_android_push(1)->0)::text,true);
set local role authenticated;
select pg_temp.claim_for(1);
select public.android_push_device('sync',pg_temp.pid_for(21),repeat('d',120),'1.3.8',null);
set local role service_role;
do $$declare o jsonb:=current_setting('mushavo_test.lease')::jsonb;begin
  perform pg_temp.ensure_push(public.finish_android_push((o->>'id')::uuid,(o->>'lease')::uuid,'invalid',0),'old token invalidation');
end $$;
set local role authenticated;
select pg_temp.ensure_push(public.android_push_device('get',pg_temp.pid_for(21),null,null,null)->>'registered'='true','rotated token survives');
select pg_temp.claim_for(2);
select public.android_push_device('save',pg_temp.pid_for(23),repeat('d',120),'1.3.8',pg_temp.prefs(false));
select pg_temp.claim_for(1);
select pg_temp.ensure_push(public.android_push_device('get',pg_temp.pid_for(21),null,null,null)->>'registered'='false','token reassignment');
select pg_temp.claim_for(2);
select public.android_push_device('remove',pg_temp.pid_for(23),null,null,null);
reset role;
delete from auth.sessions where id=pg_temp.pid_for(12);
select pg_temp.ensure_push(not exists(select from mushavo_internal.android_push_devices where recipient in (pg_temp.pid_for(1),pg_temp.pid_for(2))),'logout and revoked sessions');
rollback;

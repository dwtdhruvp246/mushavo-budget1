-- Controls 10–24, 29–32, 51, 58–59, 72–76, 79–80, 104, 107–108, 119–121.
-- Disposable customers only. No delivery worker, code request or real email.
begin;
set constraints all immediate;
set local plpgsql.check_asserts=on;
set local timezone='Pacific/Auckland';
create function pg_temp.pid(n int) returns uuid language sql immutable as $$
  select ('11600000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
create function pg_temp.home() returns uuid language sql stable as $$
  select id from public.workspaces where owner_id=auth.uid() and kind='Personal'
$$;
create function pg_temp.check_prompt(space uuid,expected text,visible boolean) returns void language plpgsql as $$
declare result jsonb:=public.reminder_prompt(space);
begin
  assert result->>'status'=expected and (result->>'show')::boolean=visible;
  assert (result->>'server_time')::timestamptz=statement_timestamp();
  assert result-array['show','status','server_time','remind_at']='{}'::jsonb;
  if visible or expected='enabled' then assert result->'remind_at'='null'::jsonb; end if;
end$$;
create function pg_temp.inaccessible(space uuid) returns void language plpgsql as $$
declare later boolean;
begin
  foreach later in array array[false,true] loop
    begin
      perform public.reminder_prompt(space,later);
      raise exception 'Reminder prompt available outside permitted workspace';
    exception when insufficient_privilege then null; end;
  end loop;
end$$;

do $$begin
  assert has_function_privilege('authenticated','public.reminder_prompt(uuid,boolean)','execute');
  assert not has_function_privilege('anon','public.reminder_prompt(uuid,boolean)','execute');
  assert not has_function_privilege('service_role','public.reminder_prompt(uuid,boolean)','execute');
  assert not has_table_privilege('authenticated','mushavo_internal.reminder_prompt_delays','select,insert,update,delete');
  assert not has_table_privilege('anon','mushavo_internal.reminder_prompt_delays','select,insert,update,delete');
end$$;
insert into auth.users(id,email,raw_user_meta_data) values
  (pg_temp.pid(1),'later-one@example.invalid','{"currency":"USD"}'),
  (pg_temp.pid(2),'later-two@example.invalid','{"currency":"USD"}');
insert into public.workspaces(id,owner_id,name,kind,plan,paid_through) values
  (pg_temp.pid(3),pg_temp.pid(2),'Household','Family','Family',now()+interval '1 year'),
  (pg_temp.pid(4),pg_temp.pid(1),'Office','Business','Business',now()+interval '1 year');
insert into public.members(workspace_id,user_id,role) values(pg_temp.pid(3),pg_temp.pid(1),'Viewer');
select set_config('test.other_home',(select id::text from public.workspaces
  where owner_id=pg_temp.pid(2) and kind='Personal'),true);
select set_config('request.jwt.claim.sub',pg_temp.pid(1)::text,true);
update mushavo_internal.reminder_transport set ready_at=null;
set local role authenticated;
select pg_temp.inaccessible(current_setting('test.other_home')::uuid);
select pg_temp.inaccessible(pg_temp.pid(4));
select pg_temp.inaccessible(pg_temp.pid(999));
select pg_temp.check_prompt(pg_temp.home(),'disabled',false);
reset role;
update mushavo_internal.reminder_transport set ready_at=now();
set local role authenticated;
select pg_temp.check_prompt(pg_temp.home(),'disabled',true);
select pg_temp.check_prompt(pg_temp.pid(3),'disabled',true);
reset role;
do $$begin
  assert not exists(select from mushavo_internal.reminder_prompt_delays where recipient=auth.uid());
end$$;

insert into public.staff(user_id,role) values(auth.uid(),'Super Admin');
do $$begin
  perform pg_temp.check_prompt(pg_temp.home(),'disabled',false);
  assert public.reminder_prompt(pg_temp.home(),true)->'remind_at'='null'::jsonb;
end$$;
delete from public.staff where user_id=auth.uid();

-- An explicit delay survives a new request in a different local time zone.
set local role authenticated;
do $$declare result jsonb:=public.reminder_prompt(pg_temp.home(),true);
begin
  assert result->>'show'='false';
  assert (result->>'remind_at')::timestamptz=statement_timestamp()+interval '72 hours';
  perform set_config('test.original_delay',result->>'remind_at',true);
end$$;
set local timezone='America/New_York';
do $$begin
  assert public.reminder_prompt(pg_temp.home(),true)->>'remind_at'=current_setting('test.original_delay');
  assert public.reminder_prompt(pg_temp.home())->>'remind_at'=current_setting('test.original_delay');
end$$;
select pg_temp.check_prompt(pg_temp.home(),'disabled',false);
select pg_temp.check_prompt(pg_temp.pid(3),'disabled',true);
select public.reminder_prompt(pg_temp.pid(3),true);
select set_config('request.jwt.claim.sub',pg_temp.pid(2)::text,true);
select pg_temp.check_prompt(pg_temp.pid(3),'disabled',true);
select set_config('request.jwt.claim.sub',pg_temp.pid(1)::text,true);
reset role;
delete from public.members where workspace_id=pg_temp.pid(3) and user_id=auth.uid();
set local role authenticated;
select pg_temp.inaccessible(pg_temp.pid(3));
reset role;
do $$begin
  assert not exists(select from public.reminder_preferences where recipient=auth.uid());
  assert (select count(*) from mushavo_internal.reminder_prompt_delays where recipient=auth.uid())=2;
end$$;

-- At the deadline, recheck live verification before prompting. A changed
-- preference overrides an unexpired delay and never generates a new one.
insert into public.reminder_preferences(id,workspace_id,recipient,enabled,timezone,local_time,verified_at,verified_address_hash)
  values(pg_temp.pid(5),pg_temp.home(),auth.uid(),true,'Africa/Harare','08:15',now(),
    sha256(convert_to('later-one@example.invalid','UTF8')));
set local role authenticated;
select pg_temp.check_prompt(pg_temp.home(),'enabled',false);
do $$begin assert public.reminder_prompt(pg_temp.home(),true)->'remind_at'='null'::jsonb; end$$;
reset role;
update mushavo_internal.reminder_prompt_delays set remind_at=statement_timestamp() where workspace_id=pg_temp.home();
set local role authenticated;
select pg_temp.check_prompt(pg_temp.home(),'enabled',false);
reset role;
update public.reminder_preferences set enabled=false,verified_at=null,verified_address_hash=null where id=pg_temp.pid(5);
do $$begin
  update mushavo_internal.reminder_prompt_delays set remind_at=statement_timestamp() where workspace_id=pg_temp.home();
  perform pg_temp.check_prompt(pg_temp.home(),'disabled',true);
end$$;
update public.workspaces set suspended=true where id=pg_temp.home();
set local role authenticated;
select pg_temp.check_prompt(pg_temp.home(),'disabled',false);
reset role;
update public.workspaces set suspended=false where id=pg_temp.home();
insert into mushavo_internal.reminder_verification(preference,digest,address_hash,expires)
  values(pg_temp.pid(5),sha256(convert_to('fixture','UTF8')),
         sha256(convert_to('later-one@example.invalid','UTF8')),now()+interval '30 minutes');
update mushavo_internal.reminder_transport set ready_at=null;
set local role authenticated;
select pg_temp.check_prompt(pg_temp.home(),'pending',true);
reset role;
update mushavo_internal.reminder_verification set expires=now() where preference=pg_temp.pid(5);
update mushavo_internal.reminder_transport set ready_at=now();
set local role authenticated;
select pg_temp.check_prompt(pg_temp.home(),'expired',true);
do $$begin
  assert (public.reminder_prompt(pg_temp.home(),true)->>'remind_at')::timestamptz=statement_timestamp()+interval '72 hours';
end$$;
reset role;
do $$begin
  assert not exists(select from mushavo_internal.reminder_deliveries where preference=pg_temp.pid(5));
  assert exists(select from public.reminder_preferences where id=pg_temp.pid(5) and not enabled
    and timezone='Africa/Harare' and local_time='08:15');
  assert exists(select from mushavo_internal.reminder_verification where preference=pg_temp.pid(5)
    and expires=now() and attempts=0);
end$$;
delete from public.users where user_id=pg_temp.pid(1);
do $$begin
  assert not exists(select from mushavo_internal.reminder_prompt_delays where recipient=pg_temp.pid(1));
end$$;
rollback;

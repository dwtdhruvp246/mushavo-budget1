-- Controls 10–24, 41–47, 58–59, 79–80 and 119. Disposable fixtures only.
begin;
set constraints all immediate;
create function pg_temp.android_id(n integer) returns uuid language sql immutable as $$
  select ('56000000-0000-4000-b000-'||lpad(n::text,12,'0'))::uuid
$$;
create function pg_temp.android_actor(n integer, assurance text default 'aal1') returns void language sql as $$
  select set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.android_id(n),'aal',assurance)::text,true)
$$;
insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data)
  select pg_temp.android_id(n),'android-'||n||'@example.invalid',now(),
    case when n<=3 then '{"staff_only":true}'::jsonb else '{}'::jsonb end
  from generate_series(1,5) n;
insert into public.staff(user_id,role) values (pg_temp.android_id(1),'Super Admin'),
  (pg_temp.android_id(2),'Finance'),(pg_temp.android_id(3),'Support'),(pg_temp.android_id(5),'Super Admin');
insert into auth.mfa_factors(user_id,id,factor_type,status,created_at,updated_at)
  select pg_temp.android_id(n),pg_temp.android_id(10+n),'totp','verified',now(),now()
  from (values (1),(5)) actors(n);

do $$
declare client text;
begin
  if exists (select from pg_proc p where p.oid in (
    'public.android_release_notice()'::regprocedure,
    'public.android_release_settings()'::regprocedure,
    'public.save_android_release(integer,text,text,text,text)'::regprocedure
  ) and p.prosecdef) then raise exception 'Public Android RPC bypasses invoker checks'; end if;
  foreach client in array array['anon','authenticated','service_role'] loop
    if has_table_privilege(client,'mushavo_internal.android_release_history','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
      then raise exception '% can access private Android history',client; end if;
    if client<>'authenticated' and (
      has_function_privilege(client,'mushavo_internal.android_release_settings()','EXECUTE') or
      has_function_privilege(client,'mushavo_internal.save_android_release(integer,text,text,text,text)','EXECUTE') or
      has_function_privilege(client,'public.android_release_settings()','EXECUTE') or
      has_function_privilege(client,'public.save_android_release(integer,text,text,text,text)','EXECUTE'))
      then raise exception '% can invoke Android controls',client; end if;
  end loop;
end $$;

create function pg_temp.android_denied() returns void language plpgsql as $$
begin
  begin
    perform public.android_release_settings();
    raise exception 'Unauthorized read of Android settings';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.save_android_release(0,null,'off',null,null);
    raise exception 'Unauthorized change to Android settings';
  exception when insufficient_privilege then null;
  end;
end $$;
set local role anon;
select set_config('request.jwt.claims','{"role":"anon"}',true);
do $$ begin
  if public.android_release_notice() is not null then raise exception 'Published on migration'; end if;
end $$;

set local role authenticated;
select pg_temp.android_actor(2,'aal2');
select pg_temp.android_denied();
select pg_temp.android_actor(3,'aal2');
select pg_temp.android_denied();
select pg_temp.android_actor(4);
select pg_temp.android_denied();

-- Only the effective staff role counts, even on a dual customer/staff account.
do $$
declare actor integer; endpoint text;
begin
  foreach actor in array array[1,5] loop
    perform pg_temp.android_actor(actor);
    perform pg_temp.android_denied();
    foreach endpoint in array array['android_release_settings','save_android_release','staff_ticket_reply','staff_finance_report'] loop
      perform set_config('request.path','/rpc/'||endpoint,true);
      begin
        perform public.check_app_request();
        raise exception 'Unverified staff reached %',endpoint;
      exception when sqlstate 'PT403' then null;
      end;
    end loop;
  end loop;
end $$;

select pg_temp.android_actor(1,'aal2');
do $$
declare
  endpoint text;
  bad record;
  link text := 'https://mushavobudget.com/downloads/Mushavo-Budget-1.2.3.apk';
  base_url text := 'https://mushavobudget.com/downloads/Mushavo-Budget-';
  ver text;
  expected jsonb;
  actual jsonb;
begin
  foreach endpoint in array array['android_release_notice','android_release_settings','save_android_release','staff_ticket_reply','staff_finance_report'] loop
    perform set_config('request.path','/rpc/'||endpoint,true);
    perform public.check_app_request();
  end loop;
  perform set_config('request.path','/workspaces',true);
  begin
    perform public.check_app_request();
    raise exception 'Android controls expanded staff-only access';
  exception when sqlstate 'PT403' then null;
  end;
  perform set_config('request.path','/rpc/save_android_release',true);
  if public.android_release_settings() is distinct from
    '{"revision":0,"version":"","mode":"off","message":"","url":""}'::jsonb
    then raise exception 'Wrong initial Android settings'; end if;

  foreach ver in array array[null,'','1.2','1.2.3.4','1.02.3','1.2.-1','1.2.3+1','1.2.3 ',
                             '1.2.10000','01.2.3','1x2x3','v1.2.3'] loop
    begin
      perform public.save_android_release(0,ver,'optional','Update now',base_url||ver||'.apk');
      raise exception 'Invalid version accepted: %',ver;
    exception when invalid_parameter_value then null;
    end;
  end loop;
  for bad in select * from (values
    (null,'Update now',link),('force','Update now',link),('optional',null,link),('required','',link),
    ('optional',U&'\0009\00a0\200b\feff',link),('required',repeat('🔔',401),link),
    ('optional','Update now',null),('optional','Update now',link||'?redirect=elsewhere'),
    ('required','Update now',link||'#fragment'),('required','Update now',replace(link,'https:','http:')),
    ('optional','Update now',replace(link,'.com/','.com@example.invalid/')),
    ('required','Update now',replace(link,'1.2.3','1.2.4')),
    ('required','Update now','https://github.com/dwtdhruvp246/mushavo-budget1/releases/download/v1.2.4/Mushavo-Budget-1.2.3.apk'),
    ('optional','Update now','https://github.com/other/mushavo-budget1/releases/download/v1.2.3/Mushavo-Budget-1.2.3.apk')
  ) as rejected(mode,message,url) loop
    begin
      perform public.save_android_release(0,'1.2.3',bad.mode,bad.message,bad.url);
      raise exception 'Malformed notice accepted: %',bad;
    exception when invalid_parameter_value then null;
    end;
  end loop;

  expected:=jsonb_build_object('revision',1,'version','1.2.3','mode','optional','message','Update now','url',link);
  actual:=public.save_android_release(0,'1.2.3','optional','Update now',link);
  if actual is distinct from expected or public.android_release_settings() is distinct from expected
    then raise exception 'Incorrect saved Android settings'; end if;
  begin
    perform public.save_android_release(0,null,'off',null,null);
    raise exception 'Stale writer withdrew current notice';
  exception when serialization_failure then null;
  end;
end $$;

set local role anon;
select set_config('request.jwt.claims','{"role":"anon"}',true);
do $$ begin
  if public.android_release_notice() is distinct from
    '{"version":"1.2.3","mode":"optional","message":"Update now","url":"https://mushavobudget.com/downloads/Mushavo-Budget-1.2.3.apk"}'::jsonb
    then raise exception 'Anonymous notice missing or exposes private fields'; end if;
end $$;

set local role authenticated;
select pg_temp.android_actor(1,'aal2');
do $$
declare
  link text := 'https://github.com/dwtdhruvp246/mushavo-budget1/releases/download/v9999.0.1/Mushavo-Budget-9999.0.1.apk';
  expected jsonb := jsonb_build_object('version','9999.0.1','mode','required','message',repeat('🔔',400),'url',link);
  actual jsonb;
begin
  actual:=public.save_android_release(1,'9999.0.1','required',repeat('🔔',400),link);
  if actual is distinct from (expected||'{"revision":2}'::jsonb)
    then raise exception 'Required notice not saved'; end if;
  perform pg_temp.android_actor(4);
  if public.android_release_notice() is distinct from expected then raise exception 'Customer notice incorrect'; end if;
  perform pg_temp.android_actor(1,'aal2');
  -- Both switches apply immediately, even with the same version and URL.
  actual:=public.save_android_release(2,'9999.0.1','optional',repeat('🔔',400),link);
  if actual is distinct from (expected||'{"revision":3,"mode":"optional"}'::jsonb)
    or public.android_release_notice() is distinct from (expected||'{"mode":"optional"}'::jsonb)
    then raise exception 'Reminder switch did not enable'; end if;
  actual:=public.save_android_release(3,'9999.0.1','required',repeat('🔔',400),link);
  if actual is distinct from (expected||'{"revision":4}'::jsonb)
    or public.android_release_notice() is distinct from expected
    then raise exception 'Reminder switch did not disable'; end if;
  actual:=public.save_android_release(4,'invalid','off',null,'invalid');
  if public.android_release_notice() is not null or actual is distinct from (expected||'{"revision":5,"mode":"off"}'::jsonb)
    or public.android_release_settings() is distinct from actual
    then raise exception 'Withdrawal published an old notice or lost the prior settings'; end if;
end $$;

reset role;
delete from public.staff where user_id=pg_temp.android_id(1);
set local role authenticated;
select pg_temp.android_actor(1,'aal2');
select pg_temp.android_denied();
set local role anon;
select set_config('request.jwt.claims','{"role":"anon"}',true);
do $$ begin
  if public.android_release_notice() is not null then raise exception 'Anonymous notice still active'; end if;
end $$;
reset role;
do $$ begin
  if (select count(*) from mushavo_internal.android_release_history)<>6
    or (select array_agg(mode order by revision) from mushavo_internal.android_release_history
        where changed_by=pg_temp.android_id(1)) is distinct from array['optional','required','optional','required','off']
    then raise exception 'Unexpected Android revision history'; end if;
end $$;
rollback;

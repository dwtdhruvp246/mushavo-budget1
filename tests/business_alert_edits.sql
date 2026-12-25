-- Isolated rollback. Controls 10–24, 36, 58–60, 79–80, 83–84, 97, 113 and 119.
begin;
set constraints all immediate;
set local plpgsql.check_asserts=on;
create or replace function mushavo_internal.dispatch_reminder_worker() returns void
language plpgsql security invoker set search_path='' as $$begin return; end$$;
create function pg_temp.ae_id(n integer) returns uuid language sql immutable as $$
  select ('106a0000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
create function pg_temp.ae_login(n integer) returns void language sql as $$
  select set_config('request.jwt.claim.sub',pg_temp.ae_id(n)::text,true)
$$;
create function pg_temp.ae_edit(prior jsonb, edits jsonb) returns jsonb language sql immutable as $$
  select jsonb_build_object('expected',prior,'changes',edits)
$$;
insert into auth.users(id,email)
  select pg_temp.ae_id(n),'alert-edits-'||n||'@example.invalid' from generate_series(1,6) n;
insert into public.workspaces(id,owner_id,kind,name,plan,currency,paid_through,seats,business_setup_complete,suspended)
  select pg_temp.ae_id(n),pg_temp.ae_id(boss),'Business','Studio '||n,'Business','USD',now()+interval '1 year',9,true,n=12
    from (values(10,1),(11,5),(12,1)) x(n,boss);
insert into public.members(workspace_id,user_id,role)
  select pg_temp.ae_id(company),pg_temp.ae_id(n),designation
    from (values(10,2,'Reviewer'),(10,3,'Member'),(10,4,'Viewer'),(11,6,'Reviewer')) x(company,n,designation);
do $$
declare endpoint regprocedure;
begin
  foreach endpoint in array array['public.business_notifications(uuid,text,jsonb)'::regprocedure,
      'mushavo_internal.business_notifications(uuid,text,jsonb,boolean)'::regprocedure] loop
    assert not has_function_privilege('anon',endpoint,'execute');
    assert not has_function_privilege('service_role',endpoint,'execute');
    assert has_function_privilege('authenticated',endpoint,'execute');
    assert (select prosecdef=(pronamespace='mushavo_internal'::regnamespace) from pg_proc where oid=endpoint);
  end loop;
  assert not has_table_privilege('authenticated','mushavo_internal.business_notice_preferences','update');
  assert not has_table_privilege('authenticated','mushavo_internal.business_notice_routing','update');
end$$;

set local role authenticated;
do $$
declare
  w uuid:=pg_temp.ae_id(10);
  first_edit jsonb:=pg_temp.ae_edit('{"mode":"primary","primary":null,"bills":null}','{"mode":"all","primary":null,"bills":null}');
  n integer;
begin
  perform pg_temp.ae_login(1);
  n:=jsonb_array_length(public.business_audit(w));
  assert public.business_notifications(w,null,first_edit)#>>'{preferences,mode}'='all';
  assert public.business_notifications(w,null,first_edit)#>>'{preferences,mode}'='all';
  assert jsonb_array_length(public.business_audit(w))=n+1,'Retry repeated the routing change';
end$$;
reset role;
do $$begin
  assert not exists(select from mushavo_internal.business_notice_preferences where workspace_id=pg_temp.ae_id(10)),
    'Routing created a personal preference row';
  perform pg_temp.ae_login(1);
  begin
    perform mushavo_internal.business_notifications(pg_temp.ae_id(10),null,pg_temp.ae_edit('{"push":false}','{"push":true}'),true);
    assert false,'Mixed count and edit accepted';
  exception when raise_exception then if sqlerrm not like 'Check %' then raise; end if; end;
  perform mushavo_internal.put_business_notice(pg_temp.ae_id(10),pg_temp.ae_id(1),'settings:currency',
    'reporting_currency','Reporting currency changed','Test only',false,'Settings');
end$$;

set local role authenticated;
do $$
declare
  w uuid:=pg_temp.ae_id(10); current_state jsonb; response jsonb; edit jsonb; bad jsonb; n integer;
  automatic jsonb:='{"mode":"primary","primary":null,"bills":null}';
  everyone jsonb:='{"mode":"all","primary":null,"bills":null}';
  assigned jsonb:=jsonb_build_object('mode','primary','primary',pg_temp.ae_id(2),'bills',pg_temp.ae_id(2));
  personal jsonb:='{"push":true,"email":false,"decisions":true,"digest":true}';
  push_on jsonb:=pg_temp.ae_edit('{"push":false}','{"push":true}');
  digest_on jsonb:=pg_temp.ae_edit('{"digest":false}','{"digest":true}');
  decisions_on jsonb:=pg_temp.ae_edit('{"decisions":false}','{"decisions":true}');
begin
  perform pg_temp.ae_login(1);
  -- The routing form was opened before an older device saved personal preferences.
  edit:=pg_temp.ae_edit(everyone,assigned);
  perform public.business_notifications(w,null,personal);
  response:=public.business_notifications(w,null,edit);
  assert response->'preferences'=personal||assigned,'Routing overwrote personal choices';
  assert exists(select from jsonb_array_elements(response->'items') r where r->>'kind'='reporting_currency' and r->>'unread'='true');
  n:=jsonb_array_length(public.business_audit(w));
  -- Separate personal edits from the same initial screen preserve each other.
  perform public.business_notifications(w,null,pg_temp.ae_edit('{"email":false}','{"email":true}'));
  response:=public.business_notifications(w,null,pg_temp.ae_edit('{"push":true}','{"push":false}'));
  current_state:=personal||assigned||'{"email":true,"push":false}'::jsonb;
  assert response->'preferences'=current_state;
  assert jsonb_array_length(public.business_audit(w))=n,'Personal alerts leaked into the company audit';

  -- The bell can submit both forms. Reject the entire save on a stale group.
  begin
    perform public.business_notifications(w,null,pg_temp.ae_edit(everyone||'{"push":false}'::jsonb,automatic||'{"push":true}'::jsonb));
    assert false,'Stale routing accepted';
  exception when sqlstate 'MB409' then null; end;
  begin
    perform public.business_notifications(w,null,pg_temp.ae_edit('{"email":false}','{"email":false}'));
    assert false,'Stale personal value accepted';
  exception when sqlstate 'MB409' then null; end;
  assert public.business_notifications(w)->'preferences'=current_state;
  edit:=pg_temp.ae_edit(assigned||'{"push":false}'::jsonb,automatic||'{"push":true}'::jsonb);
  response:=public.business_notifications(w,null,edit);
  assert response->'preferences'=personal||automatic||'{"email":true}'::jsonb;
  n:=jsonb_array_length(public.business_audit(w));
  assert public.business_notifications(w,null,edit)->'preferences'=response->'preferences';
  assert jsonb_array_length(public.business_audit(w))=n;

  -- Foreign, non-Reviewer and malformed selections cannot re-route delivery.
  foreach n in array array[3,6] loop
    begin
      perform public.business_notifications(w,null,pg_temp.ae_edit(automatic,assigned||jsonb_build_object('bills',pg_temp.ae_id(n))));
      assert false,'Ineligible bill handler accepted';
    exception when raise_exception then if sqlerrm not like 'Choose an active Reviewer%' then raise; end if; end;
  end loop;
  for bad in select value from jsonb_array_elements('[
      {"expected":{},"changes":{}},{"changes":{"push":false}},{"expected":{"push":true}},
      {"expected":{"push":true},"changes":{"push":false},"email":true},
      {"expected":null,"changes":{"push":false}},{"expected":{"push":true},"changes":[]},
      {"expected":{"push":true},"changes":{"email":false}},{"expected":{"push":true,"digest":true},"changes":{"push":false}},
      {"expected":{"user":true},"changes":{"user":false}},{"expected":{"push":true},"changes":{"push":"false"}},
      {"expected":{"push":null},"changes":{"push":false}},{"expected":{"mode":"primary"},"changes":{"mode":"all"}},
      {"expected":{"mode":"primary","primary":null,"bills":null},"changes":{"mode":"other","primary":null,"bills":null}},
      {"expected":{"mode":"primary","primary":false,"bills":null},"changes":{"mode":"all","primary":null,"bills":null}},
      {"expected":{"mode":"primary","primary":null,"bills":null},"changes":{"mode":"all","primary":"x","bills":null}}
    ]'::jsonb) loop
    begin
      perform public.business_notifications(w,null,bad);
      assert false,'Invalid notification edit accepted';
    exception when raise_exception then if sqlerrm not like 'Check %' then raise; end if; end;
  end loop;
  begin
    perform public.business_notifications(w,'all',push_on);
    assert false,'Mixed read and edit accepted';
  exception when raise_exception then if sqlerrm not like 'Check %' then raise; end if; end;
  assert public.business_notifications(w)->'preferences'=response->'preferences';
  assert public.business_notice_count(w)>0;
  for n in 11..12 loop
    begin perform public.business_notifications(pg_temp.ae_id(n),null,push_on); assert false,'Inaccessible company edited';
    exception when insufficient_privilege then null; end;
  end loop;

  for n in 2..4 loop
    perform pg_temp.ae_login(n);
    begin perform public.business_notifications(w,null,pg_temp.ae_edit(automatic,everyone)); assert false,'Non-owner routed';
    exception when insufficient_privilege then null; end;
    response:=public.business_notifications(w,null,push_on);
    assert response->'preferences'='{"push":true,"email":true,"digest":false,"decisions":false}'::jsonb;
    assert response->'reviewers'='[]'::jsonb;
    if n=2 then
      perform public.business_notifications(w,null,digest_on);
    else
      begin perform public.business_notifications(w,null,digest_on); assert false,'Ineligible digest';
      exception when insufficient_privilege then null; end;
    end if;
    if n<>4 then
      perform public.business_notifications(w,null,decisions_on);
    else
      begin perform public.business_notifications(w,null,decisions_on); assert false,'Viewer changed decision emails';
      exception when insufficient_privilege then null; end;
    end if;
  end loop;
end$$;
reset role;
update public.workspaces set paid_through=now()-interval '1 day' where id=pg_temp.ae_id(10);
set local role authenticated;
do $$
declare w uuid:=pg_temp.ae_id(10); response jsonb;
begin
  perform pg_temp.ae_login(1);
  assert public.business_notifications(w,null,pg_temp.ae_edit('{"email":true}','{"email":false}'))#>>'{preferences,email}'='false';
  begin
    perform public.business_notifications(w,null,pg_temp.ae_edit(
      '{"mode":"primary","primary":null,"bills":null}','{"mode":"all","primary":null,"bills":null}'));
    assert false,'Expired owner changed routing';
  exception when insufficient_privilege then null; end;
  for n in 2..3 loop
    perform pg_temp.ae_login(n);
    begin
      perform public.business_notifications(w,null,pg_temp.ae_edit('{"email":true}','{"email":false}'));
      assert false,'Expired non-owner changed hidden preferences';
    exception when insufficient_privilege then null; end;
    response:=public.business_notifications(w,null,pg_temp.ae_edit('{"push":true}','{"push":false}'));
    assert response->'preferences'=jsonb_build_object('push',false,'email',true,'decisions',true,'digest',n=2);
  end loop;
end$$;
rollback;

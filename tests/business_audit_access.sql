-- Disposable company history. Current membership, not historical membership,
-- decides access on every read. No client can supply an event to the journal.
begin;
set local plpgsql.check_asserts=on;
set constraints all immediate;
create function pg_temp.h(n int) returns uuid language sql immutable as $$
  select ('97010000-0000-4000-9000-'||lpad(n::text,12,'0'))::uuid
$$;
create function pg_temp.actor(n int) returns void language sql as $$
  select set_config('request.jwt.claim.sub',pg_temp.h(n)::text,true)
$$;
insert into auth.users(id,email,raw_user_meta_data)
  select pg_temp.h(n),'audit-access-'||n||'@example.invalid',jsonb_build_object('full_name',case when n=2 then 'Reviewer One' else 'User '||n end)
    from generate_series(1,6) n;
insert into public.workspaces(id,owner_id,kind,name,plan,paid_through,currency,seats,business_setup_complete)
  select pg_temp.h(n),pg_temp.h(boss),'Business','Example '||n,'Business',now()+interval '1 year','USD',8,true
  from (values (10,1),(11,5)) w(n,boss);
insert into public.members(workspace_id,user_id,role)
  select pg_temp.h(10),pg_temp.h(n),role from (values (2,'Reviewer'),(3,'Member'),(4,'Member'),(6,'Viewer')) t(n,role);
do $$
declare w uuid:=pg_temp.h(10);
begin
  assert not has_table_privilege('authenticated','mushavo_internal.business_audit_events','select,insert,update,delete,truncate');
  assert not has_table_privilege('service_role','mushavo_internal.business_audit_events','update,delete,truncate');
  assert not has_function_privilege('anon','public.business_audit(uuid,text)','execute');
  assert not has_function_privilege('service_role','public.business_audit(uuid,text)','execute');
  assert not exists(select from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='mushavo_internal' and p.proname like 'audit_%' and has_function_privilege('authenticated',p.oid,'execute'));
  assert (select relrowsecurity from pg_class where oid='mushavo_internal.business_audit_events'::regclass);
  perform pg_temp.actor(1);
  perform mushavo_internal.audit_business(w,'Budgets','Legacy fact','budget/old','Legacy budget',p_legacy=>true,p_key=>'example');
  perform mushavo_internal.audit_business(w,'Budgets','Legacy fact','budget/old','Legacy budget',p_legacy=>true,p_key=>'example');
  assert (select count(*)=1 and bool_and(happened_at is null and actor is null and actor_name is null)
    from mushavo_internal.business_audit_events where workspace_id=w and event_key='example');
  begin
    update mushavo_internal.business_audit_events set actor=pg_temp.h(1) where workspace_id=w;
    assert false,'Changed history';
  exception when insufficient_privilege then null;end;
  begin
    delete from mushavo_internal.business_audit_events where workspace_id=w;
    assert false,'Deleted history';
  exception when insufficient_privilege then null;end;
  begin
    truncate mushavo_internal.business_audit_events;
    assert false,'Truncated history';
  exception when insufficient_privilege then null;end;
end$$;
set local role authenticated;
do $$
declare w uuid:=pg_temp.h(10); a jsonb; bill_id uuid; own_ref text:='request/'||pg_temp.h(23);
begin
  for n in 3..4 loop
    perform pg_temp.actor(n);
    perform public.business_record(w,pg_temp.h(20+n),'Spending request',
      '{"title":"Supplies","amount":"36.01","currency":"USD","date":"2020-02-01"}');
    assert public.business_audit(w)='[]'::jsonb;
    assert public.business_audit(w,'budget/old')='[]'::jsonb;
    assert public.business_audit(w,'settings/'||w)='[]'::jsonb;
  end loop;
  perform pg_temp.actor(2);
  perform public.business_record(w,gen_random_uuid(),'review',
    jsonb_build_object('record',pg_temp.h(23),'decision','Approved'));
  select r.bill_id into strict bill_id from public.requests r where r.id=pg_temp.h(23);
  assert bill_id is not null;
  a:=public.business_audit(w);
  assert not exists(select from jsonb_array_elements(a) evt where evt->>'section' in ('Settings','Team'));
  assert exists(select from jsonb_array_elements(a) evt where evt->>'action'='Approved' and evt->>'actor_name'='Reviewer One');
  assert public.business_audit(pg_temp.h(11))='[]'::jsonb;
  perform pg_temp.actor(3);
  a:=public.business_audit(w,own_ref);
  assert jsonb_array_length(a)>=2;
  assert not exists(select from jsonb_array_elements(a) evt where evt->>'section' not in ('Bills','Requests','Payments','Receipts')
    or evt->'links'<>'[]'::jsonb or evt ? 'actor' or evt ? 'event_key' or evt ? 'workspace_id');
  assert public.business_audit(w,'bill/'||bill_id)=a;
  assert public.business_audit(w,'request/'||pg_temp.h(24))='[]'::jsonb;
  for n in 4..6 loop
    perform pg_temp.actor(n);
    assert public.business_audit(w,'bill/'||bill_id)='[]'::jsonb;
    assert public.business_audit(w,own_ref)='[]'::jsonb;
    assert public.business_audit(w,'request/invalid')='[]'::jsonb;
  end loop;
end$$;
reset role;
do $$
declare w uuid:=pg_temp.h(10); a jsonb;
begin
  update auth.users set raw_user_meta_data='{"full_name":"Later Name"}' where id=pg_temp.h(2);
  update public.members set role='Viewer' where workspace_id=w and user_id=pg_temp.h(3);
  perform pg_temp.actor(3);
  assert public.business_audit(w)='[]'::jsonb;
  assert jsonb_array_length(public.business_audit(w,'request/'||pg_temp.h(23)))>=2;
  delete from public.members where workspace_id=w and user_id=pg_temp.h(2);
  perform pg_temp.actor(2);
  assert public.business_audit(w)='[]'::jsonb and public.business_audit(w,'request/'||pg_temp.h(23))='[]'::jsonb;
  perform pg_temp.actor(1);
  a:=public.business_audit(w);
  assert exists(select from jsonb_array_elements(a) e where e->>'action'='Approved' and e->>'actor_name'='Reviewer One');
  assert exists(select from jsonb_array_elements(a) e where e->>'action'='Role changed');
  update public.workspaces set suspended=true where id=w;
  assert public.business_audit(w)='[]'::jsonb;
end$$;
rollback;

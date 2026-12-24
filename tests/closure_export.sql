-- Fictional accounts only. Permissions, decimal precision, live access revocation
-- and privacy checks for controls 10–24, 31, 36, 51, 58–60, 75, 94 and 119.
begin;
set local plpgsql.check_asserts=on;
set constraints all immediate;
create or replace function mushavo_internal.dispatch_reminder_worker() returns void
language plpgsql security invoker set search_path='' as $$begin return; end$$;
create function pg_temp.ex(n integer) returns uuid language sql immutable as $$
  select ('98020000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
create function pg_temp.ex_login(n integer) returns void language sql as $$
  select set_config('request.jwt.claim.sub',coalesce(pg_temp.ex(n)::text,''),true);
  select set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.ex(n),'session_id',pg_temp.ex(n+100))::text,true)
$$;
insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data)
  select pg_temp.ex(n),'export-'||n||'@example.invalid',now(),
    jsonb_build_object('full_name','Example '||n,'extra','Never include private metadata')
    from generate_series(1,3) n;
insert into auth.sessions(id,user_id,created_at)
  select pg_temp.ex(n+100),pg_temp.ex(n),now() from generate_series(1,3) n;
insert into public.workspaces(id,owner_id,kind,plan,name,currency,paid_through,seats,business_setup_complete)
  select pg_temp.ex(n),pg_temp.ex(1),k,k,'Fictional '||k,'USD',now()+interval '1 year',5,true
    from (values(10,'Family'),(11,'Business')) t(n,k);
insert into public.members(workspace_id,user_id,role)
  values(pg_temp.ex(10),pg_temp.ex(2),'Member'),(pg_temp.ex(11),pg_temp.ex(2),'Member');
do $$
declare home uuid; price uuid;
begin
  assert not has_function_privilege('anon','public.closure_export()','execute');
  assert not has_function_privilege('service_role','public.closure_export()','execute');
  assert has_function_privilege('authenticated','public.closure_export()','execute');
  perform pg_temp.ex_login(1);
  select id into strict home from public.workspaces where owner_id=pg_temp.ex(1) and kind='Personal';
  insert into public.tickets(workspace_id,subject,message) values(home,'My private question','Private support test');
  insert into public.bills(id,workspace_id,name,amount,currency,category,due_date,recurrence,responsible)
    values(pg_temp.ex(15),pg_temp.ex(10),'Family expense',15,'USD','Rent','2020-02-01','Once-off',pg_temp.ex(2)),
      (pg_temp.ex(16),home,'Personal expense',12,'USD','Power','2020-02-01','Once-off',pg_temp.ex(1));
  perform public.record_payment(pg_temp.ex(17),pg_temp.ex(15),'2020-02-01','2020-02-01',15,'Cash','Paid by owner');
  perform public.record_payment(pg_temp.ex(18),pg_temp.ex(16),'2020-02-01','2020-02-01',12,'Cash','My payment');
  insert into public.prices(plan,cycle,currency,amount,active)
    values('Personal','Monthly','USD',8,true) on conflict(plan,cycle,currency) do update set active=true;
  select id into strict price from public.prices where plan='Personal' and cycle='Monthly' and currency='USD';
  insert into public.invoices(user_id,workspace_id,price_id,plan,cycle,currency,amount,status,purchase_type,proof_path)
    values(pg_temp.ex(1),home,price,'Personal','Monthly','USD',8,'In review','renew','private-proof-path');
end$$;
set local role authenticated;
do $$
declare doc jsonb; co uuid:=pg_temp.ex(11);
begin
  perform pg_temp.ex_login(1);
  perform public.business_record(co,pg_temp.ex(19),'Income received',
    '{"title":"Company sale","party":"Demo buyer","date":"2020-03-01","source":"Cash","amount":"46.72","currency":"USD"}');
  perform pg_temp.ex_login(2);
  insert into public.tickets(workspace_id,subject,message) values(co,'Member support','My Business support request');
  perform public.business_record(co,pg_temp.ex(20),'Spending request',
    '{"title":"My request","date":"2020-03-02","amount":"30","currency":"USD"}');
  doc:=public.closure_export();
  assert jsonb_array_length(doc->'workspaces')=3;
  assert doc::text like '%My request%' and doc::text like '%Family expense%' and doc::text like '%My Business support request%';
  assert doc::text not like '%Company sale%' and doc::text not like '%Paid by owner%';
  assert doc::text not like '%Personal expense%' and doc::text not like '%Private support test%';
  assert doc::text not like '%export-1@%' and jsonb_array_length(doc->'billing')=0;
  perform pg_temp.ex_login(1);
  doc:=public.closure_export();
  assert jsonb_array_length(doc->'workspaces')=3;
  assert doc#>>'{account,email}'='export-1@example.invalid';
  assert doc::text like '%My private question%' and doc::text like '%Private support test%';
  assert doc::text like '%My payment%' and doc::text like '%Family expense%';
  assert doc::text like '%Company sale%' and doc::text like '%46.72%' and doc::text like '%My request%';
  assert jsonb_array_length(doc->'billing')=1 and doc#>>'{billing,0,has_attachment}'='true';
  assert doc::text not like '%private-proof-path%' and doc::text not like '%Never include private metadata%';
  assert doc::text not like '%export-2@%' and doc::text not like '%proof_path%' and doc::text not like '%My Business support request%';
  perform pg_temp.ex_login(3);
  doc:=public.closure_export();
  assert jsonb_array_length(doc->'workspaces')=1 and doc::text not like '%Fictional%';
end$$;
reset role;
delete from public.members where workspace_id=pg_temp.ex(10) and user_id=pg_temp.ex(2);
update public.workspaces set suspended=true where id=pg_temp.ex(11);
update auth.users set banned_until=now()+interval '1 hour' where id=pg_temp.ex(3);
set local role authenticated;
do $$
declare doc jsonb;
begin
  perform pg_temp.ex_login(2);
  doc:=public.closure_export();
  assert jsonb_array_length(doc->'workspaces')=1 and doc::text not like '%Fictional%';
  perform pg_temp.ex_login(3);
  begin
    perform public.closure_export();
    assert false,'Banned profile exported data';
  exception when insufficient_privilege then null; end;
  perform pg_temp.ex_login(4);
  begin
    perform public.closure_export();
    assert false,'Unknown profile exported data';
  exception when insufficient_privilege then null; end;
end$$;
rollback;

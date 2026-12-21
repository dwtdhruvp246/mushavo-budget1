-- Controls 10–24, 29–32, 36, 58–60, 79–82, 90–92, 97, 113 and 119.
-- All fixtures roll back. No phone registrations, real mailboxes or network calls.
begin;
set constraints all immediate;
set local plpgsql.check_asserts=on;

create function pg_temp.k(n int) returns uuid language sql immutable as $$
  select ('68000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
create function pg_temp.sign_in(n int,assurance text default 'aal1',sid int default null)
returns void language sql as $$
  select set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.k(n),
    'session_id',pg_temp.k(coalesce(sid,n+10)),'aal',assurance)::text,true)
$$;
create function pg_temp.denied() returns void language plpgsql as $$
begin
  perform public.android_inbox();
  raise exception 'Expected private inbox access to be denied';
exception when insufficient_privilege then null;
end $$;
do $$declare endpoint regprocedure:='public.android_inbox(uuid,integer)'::regprocedure;
begin
  assert not (select prosecdef from pg_proc where oid=endpoint);
  assert not has_function_privilege('anon',endpoint,'execute');
  assert not has_function_privilege('service_role',endpoint,'execute');
  assert has_function_privilege('authenticated',endpoint,'execute');
  assert not has_function_privilege('anon','mushavo_internal.android_inbox(uuid,integer)','execute');
  assert not has_table_privilege('authenticated','mushavo_internal.android_push_queue','select');
  assert not has_table_privilege('authenticated','mushavo_internal.android_announcements','select');
end $$;
insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data)
  select pg_temp.k(n),'inbox-'||n||'@example.invalid',now(),
    case when n in (3,4) then '{"staff_only":true}'::jsonb else '{}'::jsonb end
    from generate_series(1,5) n;
insert into auth.sessions(id,user_id,created_at)
  select pg_temp.k(n+10),pg_temp.k(n),now() from generate_series(1,5) n;
insert into public.staff(user_id,role) values
  (pg_temp.k(3),'Finance'),(pg_temp.k(4),'Super Admin'),(pg_temp.k(5),'Support');
insert into auth.mfa_factors(user_id,id,factor_type,status,created_at,updated_at)
  values(pg_temp.k(5),gen_random_uuid(),'totp','verified',now(),now());
insert into public.workspaces(id,owner_id,name,kind,plan,currency,seats,paid_through,suspended) values
  (pg_temp.k(21),pg_temp.k(1),'Household','Family','Family','USD',5,now()+interval '1 year',false),
  (pg_temp.k(22),pg_temp.k(1),'Company','Business','Business','USD',5,now()+interval '1 year',false),
  (pg_temp.k(23),pg_temp.k(1),'Suspended','Family','Family','USD',5,now()+interval '1 year',true);
insert into public.members(workspace_id,user_id,role) values(pg_temp.k(21),pg_temp.k(2),'Member');
insert into public.prices(id,plan,cycle,currency,amount) values
  (pg_temp.k(31),'Personal','Monthly','USD',10),
  (pg_temp.k(32),'Family','Annual','KWD',20.345),
  (pg_temp.k(33),'Business','Annual','USD',75);
do $$declare
  home uuid:=(select id from public.workspaces where owner_id=pg_temp.k(1) and kind='Personal');
  peer uuid:=(select id from public.workspaces where owner_id=pg_temp.k(2) and kind='Personal');
begin
  insert into public.invoices(id,user_id,price_id,plan,cycle,currency,amount,status,workspace_id,
    source_workspace_id,purchase_type,receipt,review_reason,reviewed_at) values
    (pg_temp.k(41),pg_temp.k(1),pg_temp.k(32),'Family','Annual','KWD',20.345,'Approved',
      pg_temp.k(21),home,'new',pg_temp.k(51),'Private approval note',now()),
    (pg_temp.k(42),pg_temp.k(1),pg_temp.k(31),'Personal','Monthly','USD',10,'Declined',
      home,home,'renew',null,'Please correct the payment reference.',now()),
    (pg_temp.k(43),pg_temp.k(1),pg_temp.k(32),'Family','Annual','KWD',20.345,'In review',
      null,home,'new',null,null,null),
    (pg_temp.k(44),pg_temp.k(1),pg_temp.k(33),'Business','Annual','USD',0,'Approved',
      pg_temp.k(22),pg_temp.k(22),'seats',pg_temp.k(54),null,now()),
    (pg_temp.k(45),pg_temp.k(1),pg_temp.k(31),'Personal','Monthly','USD',10,'Approved',
      home,home,'renew',null,null,now()),
    (pg_temp.k(46),pg_temp.k(1),pg_temp.k(31),'Personal','Monthly','USD',10,'Awaiting payment',
      home,home,'renew',null,null,null),
    (pg_temp.k(47),pg_temp.k(2),pg_temp.k(31),'Personal','Monthly','USD',10,'In review',
      peer,peer,'renew',null,null,null),
    (pg_temp.k(48),pg_temp.k(1),pg_temp.k(31),'Personal','Monthly','USD',10,'Declined',
      peer,home,'renew',null,'Private wrong owner',now()),
    (pg_temp.k(49),pg_temp.k(1),pg_temp.k(32),'Family','Annual','KWD',20.345,'Declined',
      pg_temp.k(23),home,'renew',null,'Private suspended',now());
  update public.invoices set reference='Private customer reference',notes='Private billing notes',
    proof_path='Private path',payer_name='Private payer',method='Cash',payment_date=current_date,
    term_start=now(),term_end=now()+interval '1 year',seats=5 where id=pg_temp.k(41);
end $$;

-- The first tap predates approval. Its original reference names the source
-- workspace but the current purchase result belongs to the new Family plan.
insert into mushavo_internal.android_push_queue(id,device,recipient,kind,route,reference,event,due_at,expires_at,state,completed_at)
  select pg_temp.k(61),gen_random_uuid(),pg_temp.k(1),'payments','payment_submitted',w.id::text,
    'payment:'||pg_temp.k(41)||':In review',now(),now()+interval '1 hour','accepted',now()
  from public.workspaces w where w.owner_id=pg_temp.k(1) and w.kind='Personal';
insert into mushavo_internal.android_announcements(id,author,audience,target,email,title,body,scheduled_at,expanded_at,cancelled_at)
  select pg_temp.k(n),pg_temp.k(4),case n when 100 then 'individual' when 104 then 'staff' else 'all' end,
    case when n=100 then pg_temp.k(1) end,case when n=100 then 'inbox-1@example.invalid' end,
    'News '||n,'Message '||n,
    case n when 105 then now()-interval '91 days' when 102 then now()+interval '1 day' else now() end,
    case when n<>102 then now() end,case when n=103 then now() end from generate_series(100,108) n;
insert into mushavo_internal.android_push_queue(id,device,recipient,kind,route,reference,event,
  announcement,due_at,expires_at,state,completed_at,lease_until)
  select pg_temp.k(n),gen_random_uuid(),pg_temp.k(recipient_no),'announcements','announcement','',
    pg_temp.k(post)::text,pg_temp.k(post),now(),now()+interval '1 hour',outcome,
    case when outcome='accepted' then now() end,case when outcome='sending' then now()+interval '3 minutes' end
    from (values(200,100,1,'accepted'),(201,100,1,'accepted'),(202,102,1,'accepted'),
      (203,103,1,'accepted'),(204,104,3,'accepted'),(205,105,1,'accepted'),(206,106,1,'failed'),
      (207,107,1,'skipped'),(208,108,1,'sending'),(209,104,5,'accepted'),(210,101,2,'accepted')) x(n,post,recipient_no,outcome);

set local role anon;
select pg_temp.denied();
set local role authenticated;
select pg_temp.sign_in(1);
do $$declare result jsonb:=public.android_inbox(); item jsonb;
begin
  assert jsonb_array_length(result->'items')=5 and result->>'has_more'='false';
  assert result::text not like '%Private%' and result::text not like '%@example.invalid%';
  assert result::text not like '%"device"%' and result::text not like '%"token"%';
  item:=public.android_inbox(pg_temp.k(61))#>'{items,0}';
  assert item=public.android_inbox(pg_temp.k(41))#>'{items,0}';
  assert item @> '{"kind":"payments","status":"Approved","route":"payment_approved","plan":"Family",
    "workspace_name":"Household","amount":"20.345","currency":"KWD","method":"Cash","seats":5,"review_reason":null}';
  assert item->>'receipt'=pg_temp.k(51)::text and item->>'workspace_id'=pg_temp.k(21)::text;
  assert item->>'term_end' is not null and item->>'submitted_at' is not null;
  assert public.android_inbox(pg_temp.k(42))#>'{items,0}' @>
    '{"status":"Declined","receipt":null,"review_reason":"Please correct the payment reference."}';
  assert public.android_inbox(pg_temp.k(43))#>>'{items,0,status}'='In review';
  assert public.android_inbox(pg_temp.k(44))#>>'{items,0,receipt}'=pg_temp.k(54)::text;
  assert public.android_inbox(pg_temp.k(44))#>>'{items,0,body}' like '%no-charge%';
  assert public.android_inbox(pg_temp.k(200))#>>'{items,0,body}'='Message 100';
  assert public.android_inbox(pg_temp.k(201))#>>'{items,0,body}'='Message 100';
  assert public.android_inbox(pg_temp.k(208))#>>'{items,0,body}'='Message 108';
  for i in 45..49 loop assert public.android_inbox(pg_temp.k(i))->'items'='[]'::jsonb; end loop;
  for i in 202..207 loop assert public.android_inbox(pg_temp.k(i))->'items'='[]'::jsonb; end loop;
  assert public.android_inbox(pg_temp.k(210))->'items'='[]'::jsonb;
  begin
    perform public.android_inbox(null,-1);
    raise exception 'Negative offset accepted';
  exception when invalid_parameter_value then null; end;
end $$;

select pg_temp.sign_in(2);
do $$begin
  assert jsonb_array_length(public.android_inbox()->'items')=2;
  assert public.android_inbox(pg_temp.k(41))->'items'='[]'::jsonb;
  assert public.android_inbox(pg_temp.k(61))->'items'='[]'::jsonb;
  assert public.android_inbox(pg_temp.k(200))->'items'='[]'::jsonb;
  assert public.android_inbox(pg_temp.k(210))#>>'{items,0,body}'='Message 101';
end $$;
select pg_temp.sign_in(3);
select set_config('request.path','/rpc/android_inbox',true);
select public.check_app_request();
select set_config('request.path','/rpc/android_push_test',true);
select public.check_app_request();
do $$begin
  assert jsonb_array_length(public.android_inbox()->'items')=1;
  assert public.android_inbox()#>>'{items,0,body}'='Message 104';
  assert public.android_inbox(pg_temp.k(41))->'items'='[]'::jsonb;
  assert public.android_inbox(pg_temp.k(61))->'items'='[]'::jsonb;
end $$;
select pg_temp.sign_in(5);
select pg_temp.denied();
do $$declare route text;
begin
  foreach route in array array['/rpc/android_inbox','/rpc/android_push_test'] loop
    perform set_config('request.path',route,true);
    begin
      perform public.check_app_request();
      raise exception 'Unverified dual-role access allowed';
    exception when sqlstate 'PT403' then null; end;
  end loop;
end $$;
select pg_temp.sign_in(5,'aal2');
select public.check_app_request();
do $$begin assert public.android_inbox()#>>'{items,0,body}'='Message 104'; end $$;
reset role;
delete from public.staff where user_id=pg_temp.k(5);
update public.workspaces set suspended=true where id=pg_temp.k(21);
set local role authenticated;
do $$begin assert public.android_inbox()->'items'='[]'::jsonb; end $$;
select pg_temp.sign_in(1);
do $$begin assert public.android_inbox(pg_temp.k(61))->'items'='[]'::jsonb; end $$;
select pg_temp.sign_in(1,'aal1',12);
select pg_temp.denied();
reset role;

-- Repeated timestamps still page each delivery once.
insert into mushavo_internal.android_announcements(id,author,audience,title,body,scheduled_at,expanded_at)
  select pg_temp.k(n),pg_temp.k(4),'all','Test','Page '||n,now(),now() from generate_series(300,320) n;
insert into mushavo_internal.android_push_queue(id,device,recipient,kind,route,reference,event,
  announcement,due_at,expires_at,state,completed_at)
  select pg_temp.k(n+100),gen_random_uuid(),pg_temp.k(2),'announcements','announcement','',
    pg_temp.k(n)::text,pg_temp.k(n),now(),now()+interval '1 day','accepted',now() from generate_series(300,320) n;
set local role authenticated;
select pg_temp.sign_in(2);
do $$declare a jsonb:=public.android_inbox(); b jsonb:=public.android_inbox(null,20);
begin
  assert jsonb_array_length(a->'items')=20 and a->>'has_more'='true';
  assert jsonb_array_length(b->'items')=3 and b->>'has_more'='false';
  assert (select count(distinct x->>'id')=23 from jsonb_array_elements((a->'items')||(b->'items')) x);
end $$;
reset role;
delete from auth.sessions where id=pg_temp.k(12);
set local role authenticated;
select pg_temp.denied();
rollback;

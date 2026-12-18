-- Controls 10–24, 36, 58–59, 79–80 and 119. Disposable test users only.
begin;
set constraints all immediate;
create function pg_temp.search_id(n integer) returns uuid language sql immutable as $$
  select ('54000000-0000-4000-b000-'||lpad(n::text,12,'0'))::uuid
$$;
create function pg_temp.search_actor(n integer, assurance text default 'aal1') returns void language sql as $$
  select set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.search_id(n),'aal',assurance)::text,true)
$$;

-- 55 customers and 54 confirmed mailboxes. A search must find even the last record.
insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
  select pg_temp.search_id(n),'find-'||n||'@example.invalid',case when n<>154 then now() end,
    case when n<100 then '{"staff_only":true}'::jsonb else '{}'::jsonb end,
    jsonb_build_object('full_name','Fixture owner '||n)
  from generate_series(1,154) n where n<=3 or n>=100;
insert into public.staff(user_id,role) values (pg_temp.search_id(1),'Super Admin'),
  (pg_temp.search_id(2),'Finance'),(pg_temp.search_id(3),'Support');
insert into auth.mfa_factors(user_id,id,factor_type,status,created_at,updated_at)
  values(pg_temp.search_id(2),pg_temp.search_id(4),'totp','verified',now(),now());
insert into public.workspaces(id,owner_id,kind,plan,name,currency,seats,paid_through)
  values(pg_temp.search_id(5),pg_temp.search_id(100),'Family','Family','Maple household','USD',3,now()+interval '1 year'),
        (pg_temp.search_id(6),pg_temp.search_id(100),'Business','Business','Maple books','USD',5,now()+interval '1 year');
insert into public.enquiries(id,name,email,country,topic,message,status,created_at)
  select pg_temp.search_id(200+n),'Customer','search@example.invalid','ZA','Directory question '||n,
    case when n=1 then 'Literal 50%_off' else 'Another question' end,
    case when n=55 then 'Closed' else 'New' end,now()
  from generate_series(1,55) n;
insert into public.tickets(id,workspace_id,subject,message,status)
  values(pg_temp.search_id(7),pg_temp.search_id(5),'Maple bill','Payment timing','Waiting for customer'),
        (pg_temp.search_id(8),pg_temp.search_id(5),'Maple balance','Account history','Open');

insert into public.prices(id,plan,cycle,currency,amount,included_seats)
  values(pg_temp.search_id(9),'Family','Monthly','KWD',123.456,3);
insert into public.invoices(id,user_id,price_id,plan,cycle,currency,amount,status,reference,
  workspace_name,payer_name,workspace_id,notes,proof_path,created_at)
  select pg_temp.search_id(300+n),pg_temp.search_id(100),pg_temp.search_id(9),'Family','Monthly','KWD',123.456,
    case when n=55 then 'In review' when n=54 then 'Declined' else 'Approved' end,
    'Paid-'||lpad(n::text,3,'0'),'Maple household','Sample payer',pg_temp.search_id(5),
    'Hidden remark','private/receipt',now()
  from generate_series(1,55) n;
insert into mushavo_internal.payment_instruction_requests(id,owner_id,workspace_id,plan,cycle,currency,country,created_at)
  select pg_temp.search_id(400+n),w.owner_id,w.id,'Family','Annual','USD','ZA',now()
  from generate_series(100,154) n join public.workspaces w on w.owner_id=pg_temp.search_id(n) and w.kind='Personal';
insert into mushavo_internal.payment_instruction_requests(owner_id,workspace_id,plan,cycle,currency,country,closed_at)
  values(pg_temp.search_id(100),pg_temp.search_id(5),'Family','Monthly','USD','ZW',now());

do $$
declare endpoint regprocedure;
begin
  foreach endpoint in array array['public.staff_navigation(text,integer,text,text,text)'::regprocedure,
    'public.staff_directory_navigation(text,integer,text,text,text)'::regprocedure,
    'public.staff_finance_navigation(integer,text,text,text)'::regprocedure] loop
    if has_function_privilege('anon',endpoint,'execute') or not has_function_privilege('authenticated',endpoint,'execute')
      then raise exception 'Incorrect search grant for %',endpoint; end if;
  end loop;
  if (select prosecdef from pg_proc where oid='public.staff_navigation(text,integer,text,text,text)'::regprocedure)
    then raise exception 'Staff navigation must retain caller permissions'; end if;
end $$;

set local role authenticated;
select pg_temp.search_actor(1);
select set_config('request.path','/rpc/staff_navigation',true);
select public.check_app_request();
do $$
declare first_page jsonb; page jsonb; t text; args record;
begin
  foreach t in array array['Workspaces','Users','Finance','Enquiries','Support'] loop
    if public.staff_navigation(t,0) is distinct from public.staff_navigation(t,0,'','','') then
      raise exception 'Empty filters differ from existing navigation on %',t;
    end if;
  end loop;
  page:=public.staff_navigation('Workspaces',0,'  mAPle ','Business','Business');
  if page->>'total' is distinct from '1' or page#>>'{rows,0,workspace}' is distinct from 'Maple books'
    or (page#>'{rows,0}') ?| array['display_name','owner_id','raw_user_meta_data']
    or (public.staff_navigation('Workspaces',0,'Fixture owner 100','Family','Family')->>'total') is distinct from '1'
    or (public.staff_navigation('Workspaces',0,'find-100@','Personal','Free')->>'total') is distinct from '1'
    or (public.staff_navigation('Workspaces',0,pg_temp.search_id(5)::text,'','Business')->>'total') is distinct from '0'
    then raise exception 'Workspace search failed to intersect type, owner and plan'; end if;
  page:=public.staff_navigation('Users',0,'FIND-154','Pending','');
  if page->>'total' is distinct from '1' or page#>>'{rows,0,confirmed}' is distinct from 'false'
    or (page#>'{rows,0}') ?| array['display_name','raw_user_meta_data','created_at']
    or (public.staff_navigation('Users',0,'Fixture owner 154','Pending','')->>'total') is distinct from '1'
    or (public.staff_navigation('Users',0,'find-154','Confirmed','')->>'total') is distinct from '0'
    or (public.staff_navigation('Users',0,pg_temp.search_id(101)::text,'Confirmed','')->>'total') is distinct from '1'
    then raise exception 'Account search or verification filter failed'; end if;
  page:=public.staff_navigation('Users',50,'find-','Confirmed','');
  if page->>'total' is distinct from '54' or page#>>'{rows,0,email}' is distinct from 'find-150@example.invalid'
    or jsonb_array_length(page->'rows')<>4 then raise exception 'Account filter ran after pagination'; end if;
  first_page:=public.staff_navigation('Enquiries',0,'Directory question','New','');
  page:=public.staff_navigation('Enquiries',50,'Directory question','New','');
  if first_page->>'total' is distinct from '54' or jsonb_array_length(first_page->'rows')<>50
    or page->>'total' is distinct from '54' or jsonb_array_length(page->'rows')<>4
    or page#>>'{rows,3,id}' is distinct from pg_temp.search_id(201)::text
    or exists(select from jsonb_array_elements(first_page->'rows') a join jsonb_array_elements(page->'rows') b
      on a.value->>'id'=b.value->>'id')
    then raise exception 'Filtered enquiries are not paged stably after counting all matches'; end if;
  foreach t in array array['%','_','50%_OFF'] loop
    page:=public.staff_navigation('Enquiries',0,t,'New','');
    if page->>'total' is distinct from '1' or page#>>'{rows,0,id}' is distinct from pg_temp.search_id(201)::text
      then raise exception 'Literal search failed for %',t; end if;
  end loop;
  for args in select * from (values ('Users',0,'','Open',''),('Users',0,'','','Family'),('Support',0,null,'',''),
    ('Enquiries',0,repeat('x',161),'',''),('Workspaces',0,'','','Trial'),('Unknown',0,'','',''),
    ('Support',-1,'','',''),('Finance',0,'','Closed',''),('Finance',0,'','','Free')) v(tab,off,q,f,p)
  loop
    begin
      perform public.staff_navigation(args.tab,args.off,args.q,args.f,args.p);
      raise exception 'Invalid search accepted for %',args.tab;
    exception when invalid_parameter_value then null; end;
  end loop;
end $$;

select pg_temp.search_actor(3);
do $$
declare payload jsonb;
begin
  payload:=public.staff_navigation('Support',0,'payment TIMING','Waiting for customer','');
  if payload#>>'{rows,0,id}' is distinct from pg_temp.search_id(7)::text or payload->>'total' is distinct from '1'
    or (public.staff_navigation('Support',0,'Maple','Open','')->>'total') is distinct from '1'
    or (public.staff_navigation('Enquiries',0,'search@example.invalid','Closed','')->>'total') is distinct from '1'
    then raise exception 'Support search failed'; end if;
end $$;

select pg_temp.search_actor(2,'aal2');
do $$
declare page jsonb; t text;
begin
  page:=public.staff_navigation('Finance',0,'paid-001','Approved','Family');
  if page->>'total' is distinct from '1' or page#>>'{rows,0,id}' is distinct from pg_temp.search_id(301)::text
    or page#>'{rows,0,amount}' is distinct from '"123.456"'::jsonb
    or (page#>'{rows,0}') ?| array['proof_path','notes','user_id','reviewed_by','quote_snapshot','review_reason']
    or page->'payment_requests' is distinct from '[]'::jsonb
    then raise exception 'Completed invoice search leaked data or lost a decimal'; end if;
  foreach t in array array['maple household','sample payer','find-100@','paid-055','123.456','kwd',pg_temp.search_id(355)::text] loop
    if (public.staff_navigation('Finance',0,t,'In review','Family')->>'total') is distinct from '1'
      then raise exception 'Invoice field search failed for %',t; end if;
  end loop;
  if (public.staff_navigation('Finance',0,'Hidden remark','','')->>'total') is distinct from '0'
    or (public.staff_navigation('Finance',0,'paid-054','Declined','Family')->>'total') is distinct from '1'
    or (public.staff_navigation('Finance',0,'paid-054','Approved','')->>'total') is distinct from '0'
    or (public.staff_navigation('Finance',0,'paid-','Declined','Business')->>'total') is distinct from '0'
    then raise exception 'Invoice query bypassed status, plan or private field restrictions'; end if;
  page:=public.staff_navigation('Finance',0,'find-153@','','Family');
  if page->>'total' is distinct from '0' or page->>'payment_request_count' is distinct from '1'
    or page#>>'{payment_requests,0,email}' is distinct from 'find-153@example.invalid'
    or ((page#>'{payment_requests,0}')-array['id','email','country','plan','cycle','currency','created_at'])<>'{}'::jsonb
    then raise exception 'Instruction search was unscoped or mixed with invoices'; end if;
  page:=public.staff_navigation('Finance',50,'ZA','Requests','Family');
  if page->>'payment_request_count' is distinct from '54' or jsonb_array_length(page->'payment_requests')<>4
    or page#>>'{payment_requests,0,id}' is distinct from pg_temp.search_id(550)::text
    or page->'rows' is distinct from '[]'::jsonb or page->>'total' is distinct from '0'
    or (public.staff_navigation('Finance',0,'','Requests','')->>'payment_request_count') is distinct from '54'
    then raise exception 'Request-only results lost paging or included closed or unconfirmed requests'; end if;
end $$;

-- An ordinary customer may own the very invoice being searched. MFA and role checks
-- must also apply when calling the Finance endpoint directly.
do $$
declare row_ record; t text; result jsonb;
begin
  for row_ in select * from (values (1,'aal1','Super Admin'),(2,'aal2','Finance'),(3,'aal1','Support'),
    (2,'aal1',null),(100,'aal1',null)) t(n,level_,staff_role)
  loop
    perform pg_temp.search_actor(row_.n,row_.level_);
    foreach t in array array['Workspaces','Users','Enquiries','Support','Finance'] loop
      if row_.staff_role='Super Admin' or row_.staff_role='Finance' and t='Finance'
        or row_.staff_role='Support' and t in ('Enquiries','Support') then continue; end if;
      result:=public.staff_navigation(t,0,'','','');
      if result->'rows' is distinct from '[]'::jsonb or result->>'total' is distinct from '0'
        or result ?| array['payment_requests','payment_request_count'] then raise exception 'Unauthorized % results',t; end if;
    end loop;
    if row_.staff_role='Super Admin' then continue; end if;
    begin
      perform public.staff_directory_navigation('Users',0,'find-','','');
      raise exception 'Non-admin directly searched the customer directory';
    exception when insufficient_privilege then null; end;
    if row_.staff_role='Finance' then continue; end if;
    begin
      perform public.staff_finance_navigation(0,'Paid-','','Family');
      raise exception 'Unverified or unauthorized staff could directly search Finance';
    exception when insufficient_privilege then null; end;
  end loop;
  perform pg_temp.search_actor(2,'aal1');
  begin
    perform public.check_app_request();
    raise exception 'Search route bypassed verification';
  exception when sqlstate 'PT403' then null; end;
end $$;
rollback;

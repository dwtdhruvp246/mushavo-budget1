-- Isolated identities only. No instructions, enquiries or email are sent.
begin;
set constraints all immediate;
do $$
begin
  if has_table_privilege('authenticated','mushavo_internal.payment_instruction_requests','select')
    or has_table_privilege('service_role','mushavo_internal.payment_instruction_requests','insert')
    or has_function_privilege('anon','public.request_payment_instructions(uuid,uuid,text,integer,text,text)','execute')
    or has_function_privilege('anon','public.close_payment_request(uuid)','execute')
    or has_function_privilege('service_role','public.close_payment_request(uuid)','execute')
    then raise exception 'Unexpected instruction request permissions'; end if;
end $$;
create schema instructions_fixture;
grant usage on schema instructions_fixture to authenticated;
create function instructions_fixture.id(n integer) returns uuid language sql immutable as $$
  select ('42000000-0000-4000-a000-'||lpad(n::text,12,'0'))::uuid;
$$;
create function instructions_fixture.actor(n integer, assurance text default 'aal1') returns void language sql as $$
  select set_config('request.jwt.claims',jsonb_build_object('sub',instructions_fixture.id(n),'aal',assurance)::text,true);
$$;
grant execute on function instructions_fixture.id(integer),instructions_fixture.actor(integer,text) to authenticated;
insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data)
  select instructions_fixture.id(n),'account'||n||'@example.invalid',case when n<>6 then now() end,
    case when n in(3,4,5) then '{"staff_only":true}'::jsonb else '{}'::jsonb end
  from generate_series(1,6) n;
insert into public.staff(user_id,role) values (instructions_fixture.id(3),'Finance'),
  (instructions_fixture.id(4),'Super Admin'),(instructions_fixture.id(5),'Support');
insert into auth.mfa_factors(user_id,id,factor_type,status,created_at,updated_at)
  values (instructions_fixture.id(3),gen_random_uuid(),'totp','verified',now(),now());
insert into public.prices(id,plan,cycle,currency,amount,included_seats,monthly_seat_price)
  values(instructions_fixture.id(11),'Personal','Monthly','USD',10,1,null),
        (instructions_fixture.id(12),'Family','Annual','USD',120,2,5);
insert into public.workspaces(id,owner_id,kind,plan,name,billing_currency,billing_cycle,seats,term_started_at,paid_through)
  values(instructions_fixture.id(20),instructions_fixture.id(1),'Family','Family','Private household',
    'USD','Annual',2,now()-interval '1 year'+interval '1 day',now()+interval '1 day');
insert into public.members(workspace_id,user_id,role) values(instructions_fixture.id(20),instructions_fixture.id(2),'Viewer');
set local role authenticated;
select instructions_fixture.actor(4,'aal2');
select public.save_payment_method('cash','{"instructions":"Private counter"}',true,0,'ZW');
do $$
declare
  home uuid; other uuid; fam uuid:=instructions_fixture.id(20);
  single_price uuid:=instructions_fixture.id(11); family_price uuid:=instructions_fixture.id(12);
  country_ text; report jsonb; request_id uuid;
begin
  perform instructions_fixture.actor(1);
  select id into strict home from public.workspaces where owner_id=auth.uid() and kind='Personal';
  foreach country_ in array array[null,'','ZZ','ZW'] loop
    begin
      perform public.request_payment_instructions(home,single_price,'renew',1,null,country_);
      raise exception using errcode='XX000',message='Accepted unselected, invalid or configured destination';
    exception when raise_exception or invalid_parameter_value or sqlstate 'PT400' then null; end;
  end loop;
  begin
    perform public.request_payment_instructions(fam,family_price,'seats',1,null,'ZA');
    raise exception using errcode='XX000',message='Zero charge generated a request';
  exception when raise_exception or sqlstate 'PT400' then null; end;
  perform instructions_fixture.actor(2);
  begin
    perform public.request_payment_instructions(fam,family_price,'renew',2,null,'ZA');
    raise exception 'Shared member requested instructions';
  exception when insufficient_privilege or no_data_found then null; end;
  perform instructions_fixture.actor(6);
  select id into strict other from public.workspaces where owner_id=auth.uid() and kind='Personal';
  begin
    perform public.request_payment_instructions(other,single_price,'renew',1,null,'ZA');
    raise exception 'Unconfirmed address accepted';
  exception when insufficient_privilege then null; end;
  perform instructions_fixture.actor(1);
  foreach country_ in array array['ZA','BW','MW','MZ','ZA'] loop
    if public.request_payment_instructions(home,family_price,'new',2,'Private name',country_)
        is distinct from '{"requested":true}'::jsonb then raise exception 'Wrong customer response'; end if;
  end loop;
  begin
    perform public.request_payment_instructions(home,single_price,'renew',1,null,'NA');
    raise exception 'Request limit bypassed';
  exception when sqlstate 'PT429' then null; end;

  foreach country_ in array array['1','2','5','3'] loop
    perform instructions_fixture.actor(country_::int);
    if public.staff_navigation('Finance',0) ? 'payment_requests' then raise exception 'Staff queue exposed'; end if;
    begin
      perform public.staff_finance_navigation(0);
      raise exception 'Finance RPC allowed access without verified role';
    exception when insufficient_privilege then null; end;
    begin
      perform public.close_payment_request(instructions_fixture.id(50));
      raise exception 'Closure allowed without verified role';
    exception when insufficient_privilege then null; end;
  end loop;
  perform set_config('request.path','/rpc/close_payment_request',true);
  begin
    perform public.check_app_request();
    raise exception 'Missing MFA accepted';
  exception when sqlstate 'PT403' then null; end;
  perform instructions_fixture.actor(3,'aal2');
  perform public.check_app_request();
  report:=public.staff_navigation('Finance',0);
  if (report->>'payment_request_count')::int is distinct from 4
    or jsonb_array_length(report->'payment_requests') is distinct from 4
    or report#>>'{payment_requests,0,email}' is distinct from 'account1@example.invalid'
    or report#>>'{payment_requests,0,country}' is distinct from 'ZA'
    or (report#>'{payment_requests,0}')-array['id','email','country','plan','cycle','currency','created_at']<>'{}'::jsonb
    or report::text like '%Private%' then raise exception 'Inaccurate or overbroad finance queue'; end if;
  request_id:=(report#>>'{payment_requests,0,id}')::uuid;
  perform public.close_payment_request(request_id);
  perform instructions_fixture.actor(4,'aal2');
  perform public.close_payment_request(request_id);
  if (public.staff_navigation('Finance',0)->>'payment_request_count')::int is distinct from 3 then
    raise exception 'Closing one request affected others'; end if;
  perform instructions_fixture.actor(1);
  begin
    perform public.request_payment_instructions(home,family_price,'new',2,'Private name','ZA');
    raise exception 'Closing a request bypassed the customer limit';
  exception when sqlstate 'PT429' then null; end;
end $$;
reset role;
do $$
begin
  if not exists(select from mushavo_internal.payment_instruction_requests where closed_by=instructions_fixture.id(3)
      and country='ZA' and closed_at is not null)
    or exists(select from mushavo_internal.payment_instruction_requests r where to_jsonb(r)::text ~ 'Private|example.invalid')
    or exists(select from public.enquiries where email='account1@example.invalid')
    or exists(select from public.invoices where user_id=instructions_fixture.id(1))
    then raise exception 'Request changed billing or stored unnecessary details'; end if;
end $$;
-- Fill a second owner's backlog independently of the first account's requests.
insert into public.workspaces(id,owner_id,kind,plan,name,paid_through)
  select instructions_fixture.id(n),instructions_fixture.id(2),'Family','Family','Private',now()+interval '1 day'
  from generate_series(101,151) n;
insert into mushavo_internal.payment_instruction_requests(owner_id,workspace_id,plan,cycle,currency,country,created_at)
  select instructions_fixture.id(2),instructions_fixture.id(n),'Family','Annual','USD','ZA',now()-n*interval '1 minute'
  from generate_series(101,151) n;
set local role authenticated;
select instructions_fixture.actor(4,'aal2');
do $$
declare first_page jsonb:=public.staff_navigation('Finance',0); next_page jsonb:=public.staff_navigation('Finance',50);
begin
  if (first_page->>'payment_request_count')::int is distinct from 54
    or jsonb_array_length(first_page->'payment_requests') is distinct from 50
    or (first_page#>>'{payment_requests,0,created_at}')::timestamptz<>now()-interval '151 minutes'
    or next_page->'payment_requests' is distinct from '[]'::jsonb
    or (next_page->>'payment_request_count')::int is distinct from 54
    then raise exception 'Payment request pagination mismatch'; end if;
end $$;
reset role;
delete from public.workspaces where id=instructions_fixture.id(151);
update auth.users set email_confirmed_at=null where id=instructions_fixture.id(2);
do $$
begin
  if (select count(*) from mushavo_internal.payment_instruction_requests)<>54
    or (public.staff_navigation('Finance',0)->>'payment_request_count')::int is distinct from 3
    then raise exception 'A removed workspace or unverified address affected other owners'; end if;
end $$;
rollback;

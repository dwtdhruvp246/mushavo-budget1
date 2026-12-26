-- Fictional account, membership and billing history. No records survive this test.
begin;
set local plpgsql.check_asserts=on;
set constraints all immediate;
create schema staff_detail_fixture;
grant usage on schema staff_detail_fixture to authenticated;
create function staff_detail_fixture.id(n integer) returns uuid language sql immutable as $$
  select ('26000000-0000-4000-a000-' || lpad(n::text,12,'0'))::uuid;
$$;
create function staff_detail_fixture.actor(n integer, assurance text default 'aal1') returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_build_object('sub',staff_detail_fixture.id(n),'aal',assurance)::text,true);
$$;
grant execute on function staff_detail_fixture.id(integer),staff_detail_fixture.actor(integer,text) to authenticated;
insert into auth.users(id,email,raw_user_meta_data,raw_app_meta_data,created_at,email_confirmed_at,last_sign_in_at)
select staff_detail_fixture.id(n), email, jsonb_build_object('full_name',name),
       case when n in (1,2) then '{"staff_only":true}'::jsonb else '{}'::jsonb end,
       '2025-04-03 12:00:00Z',now(),'2025-07-12 15:00:00Z'
from (values (1,'admin@example.invalid','Admin Reviewer'),(2,'finance@example.invalid','Finance Reviewer'),
             (3,'subscriber@example.invalid','Subscriber Account'),(4,'member@example.invalid','Workspace Member'),
             (5,'support@example.invalid','Support Account')) f(n,email,name);
insert into public.staff(user_id,role) values
  (staff_detail_fixture.id(1),'Super Admin'),(staff_detail_fixture.id(2),'Finance'),(staff_detail_fixture.id(5),'Support');
insert into auth.mfa_factors(user_id,id,factor_type,status,created_at,updated_at)
values (staff_detail_fixture.id(2),staff_detail_fixture.id(12),'totp','verified',now(),now());
insert into public.workspaces(id,owner_id,name,kind,plan,currency,seats,paid_through)
values (staff_detail_fixture.id(10),staff_detail_fixture.id(3),'Household','Family','Family','USD',5,now()+interval '1 year');
insert into public.members(workspace_id,user_id,role,joined_at)
values (staff_detail_fixture.id(10),staff_detail_fixture.id(4),'Viewer','2025-05-06 12:00:00Z');
insert into public.prices(id,plan,cycle,currency,amount,included_seats)
values (staff_detail_fixture.id(11),'Family','Monthly','KWD',10.005,5);
-- Legacy rows have no payer declaration. Use equal timestamps to exercise deterministic pagination.
insert into public.invoices(id,user_id,price_id,plan,cycle,currency,amount,status,reference,
                            workspace_id,source_workspace_id,created_at)
select staff_detail_fixture.id(n), staff_detail_fixture.id(3),staff_detail_fixture.id(11),'Family','Monthly','KWD',10.005,
       'Approved','Legacy payment',staff_detail_fixture.id(10),staff_detail_fixture.id(10),'2025-08-10 10:00:00Z'
from generate_series(101,121) n;
-- Provisioned purchases belong to their resulting workspace; a pending new workspace has only its source.
update public.invoices set source_workspace_id=(select id from public.workspaces where kind='Personal' and owner_id=staff_detail_fixture.id(3))
  where id=staff_detail_fixture.id(101);
insert into public.invoices(id,user_id,price_id,plan,cycle,currency,amount,status,source_workspace_id,purchase_type)
select staff_detail_fixture.id(22),owner_id,staff_detail_fixture.id(11),'Family','Monthly','KWD',10.005,'Awaiting payment',id,'new'
from public.workspaces where kind='Personal' and owner_id=staff_detail_fixture.id(3);

do $$
declare endpoint regprocedure;
begin
  foreach endpoint in array array[
    'public.staff_invoice_detail(uuid)'::regprocedure, 'public.staff_directory_detail(text,uuid,integer)'::regprocedure,
    'public.record_workspace_visit(uuid)'::regprocedure
  ] loop
    if has_function_privilege('anon',endpoint,'execute') or not has_function_privilege('authenticated',endpoint,'execute')
      then raise exception 'Unexpected API privilege on %',endpoint; end if;
  end loop;
  if has_table_privilege('authenticated','mushavo_internal.workspace_usage','INSERT') or
     has_table_privilege('authenticated','mushavo_internal.customer_usage','UPDATE') then
    raise exception 'Usage timestamps are directly writeable by customers'; end if;
end $$;
set local role authenticated;
select staff_detail_fixture.actor(3);
do $$
declare request uuid:=staff_detail_fixture.id(20); workspace uuid:=staff_detail_fixture.id(10); price uuid:=staff_detail_fixture.id(11);
        quote jsonb:=public.billing_quote(workspace,price,'renew',5,null); blocked boolean;
begin
  blocked:=false;
  begin
    perform public.billing_submit(request,workspace,price,'renew',5,null,quote,'EFT',current_date,'ABC123',null,null,'   ');
  exception when others then blocked:=true; end;
  if not blocked then raise exception 'New positive payment accepted a blank payer'; end if;
  perform public.billing_submit(request,workspace,price,'renew',5,null,quote,'EFT',current_date,'ABC123',null,null,'Taylor Payer');
  perform public.billing_submit(request,workspace,price,'renew',5,null,quote,'EFT',current_date,'ABC123',null,null,'Taylor Payer');
  blocked:=false;
  begin
    perform public.billing_submit(request,workspace,price,'renew',5,null,quote,'EFT',current_date,'ABC123',null,null,'Different Payer');
  exception when others then blocked:=true; end;
  if not blocked then raise exception 'A retry changed the original payer'; end if;
  -- The reference-only form for an earlier draft also retains the first declared payer.
  perform public.submit_invoice(staff_detail_fixture.id(22),'Older draft proof','Alex Draft Payer');
  perform public.submit_invoice(staff_detail_fixture.id(22),'Older draft proof','Alex Draft Payer');
  blocked:=false;
  begin perform public.submit_invoice(staff_detail_fixture.id(22),'Older draft proof','Different Payer');
  exception when others then blocked:=true; end;
  if not blocked then raise exception 'The earlier draft path replaced an existing payer'; end if;
end $$;
select staff_detail_fixture.actor(1);
select set_config('request.path','/rpc/staff_directory_detail',true);
select public.check_app_request();
do $$
declare data jsonb:=public.staff_directory_detail('user',staff_detail_fixture.id(4));
begin
  if (data#>>'{record,joined_at}')::timestamptz is distinct from '2025-04-03 12:00:00Z'::timestamptz
     or (data#>>'{record,last_sign_in_at}')::timestamptz is distinct from '2025-07-12 15:00:00Z'::timestamptz
     or data#>>'{record,last_used_at}' is not null
     or data->>'invoice_total' is distinct from '0'
     or not exists(select from jsonb_array_elements(data#>'{record,workspaces}') w
        where w->>'id'=staff_detail_fixture.id(10)::text and w->>'role'='Viewer'
          and (w->>'joined_at')::timestamptz='2025-05-06 12:00:00Z') then
    raise exception 'Member profile mixed account dates, activity, or billing with its workspace owner';
  end if;
end $$;
select staff_detail_fixture.actor(4);
select public.record_workspace_visit(staff_detail_fixture.id(10));
select public.record_workspace_visit(staff_detail_fixture.id(10));
do $$ begin
  begin perform public.record_workspace_visit(staff_detail_fixture.id(999)); raise exception 'Unrelated workspace visit accepted';
  exception when insufficient_privilege then null; end;
end $$;
select staff_detail_fixture.actor(1);
do $$
declare w jsonb:=public.staff_directory_detail('workspace',staff_detail_fixture.id(10));
        u jsonb:=public.staff_directory_detail('user',staff_detail_fixture.id(3));
        next_page jsonb:=public.staff_directory_detail('workspace',staff_detail_fixture.id(10),20);
        member jsonb:=public.staff_directory_detail('user',staff_detail_fixture.id(4)); personal uuid; source_history jsonb;
begin
  if w#>>'{record,owner_id}' is distinct from staff_detail_fixture.id(3)::text or w#>>'{record,owner_email}' is distinct from 'subscriber@example.invalid'
     or (w#>>'{record,last_used_at}')::timestamptz is null
     or member#>>'{record,last_used_at}' is distinct from w#>>'{record,last_used_at}'
     or not exists(select from jsonb_array_elements(w#>'{record,members}') m
         where m->>'id'=staff_detail_fixture.id(4)::text and m->>'role'='Viewer')
     or w#>>'{record,member_count}' is distinct from '2' then raise exception 'Workspace details lost owner, membership, or visit'; end if;
  if w->>'invoice_total' is distinct from '22' or u->>'invoice_total' is distinct from '23'
     or jsonb_array_length(w->'invoices') is distinct from 20 or jsonb_array_length(next_page->'invoices') is distinct from 2
     or w#>>'{invoices,0,id}' is distinct from staff_detail_fixture.id(20)::text
     or w#>'{invoices,0,amount}' is distinct from '"10.005"'::jsonb
     or exists(select from jsonb_array_elements(w->'invoices') a join jsonb_array_elements(next_page->'invoices') b
                  on a->>'id'=b->>'id')
     or exists(select from jsonb_array_elements(u->'invoices') a
                  where a ?| array['proof_path','notes','quote_snapshot']) then raise exception 'Billing history scope, precision, pagination, or privacy failed'; end if;
  select (space->>'id')::uuid into strict personal from jsonb_array_elements(u#>'{record,workspaces}') space
    where space->>'kind'='Personal';
  source_history:=public.staff_directory_detail('workspace',personal);
  if source_history->>'invoice_total' is distinct from '1' or source_history#>>'{invoices,0,id}' is distinct from staff_detail_fixture.id(22)::text
     or source_history#>>'{invoices,0,relation}' is distinct from 'Requested from this workspace'
     or w#>>'{invoices,0,relation}' is distinct from 'Billed workspace' then
    raise exception 'A different workspace was shown as billed for another workspace purchase'; end if;
  if public.staff_directory_detail('user',staff_detail_fixture.id(999))->'record' is distinct from 'null'::jsonb then
    raise exception 'Unknown profile returned data'; end if;
end $$;

-- An existing visit must not be converted into an active day before review.
reset role;
do $$ begin
  assert (select active_days='{}' from mushavo_internal.customer_usage where user_id=staff_detail_fixture.id(4));
  assert not has_function_privilege('authenticated','mushavo_internal.usage_since(uuid)','execute');
  assert not has_function_privilege('authenticated','mushavo_internal.prune_usage_days()','execute');
  assert not has_table_privilege('authenticated','mushavo_internal.customer_usage','select');
end $$;
insert into mushavo_internal.policy_acceptances(user_id,terms_version,privacy_version,accepted_at)
  values(staff_detail_fixture.id(4),'2026-12-24.1','2026-12-26.1',statement_timestamp()-interval '40 days');
set local role authenticated;
select staff_detail_fixture.actor(4);
select public.record_workspace_visit(staff_detail_fixture.id(10));
select public.record_workspace_visit(staff_detail_fixture.id(10));
select staff_detail_fixture.actor(1);
do $$
declare profile jsonb:=public.staff_directory_detail('user',staff_detail_fixture.id(4))->'record';
begin
  assert profile#>>'{activity,days_7}'='1' and profile#>>'{activity,days_30}'='1';
  assert not profile ? 'active_days';
  assert profile#>>'{activity,today}'=((statement_timestamp() at time zone 'Africa/Harare')::date)::text;
  assert public.staff_directory_detail('user',staff_detail_fixture.id(3))#>'{record,activity}'='null'::jsonb;
  assert not (public.staff_directory_detail('workspace',staff_detail_fixture.id(10))->'record' ? 'activity');
end $$;
reset role;
do $$
declare today date:=(statement_timestamp() at time zone 'Africa/Harare')::date;
  subject uuid:=staff_detail_fixture.id(4); space uuid:=staff_detail_fixture.id(10);
  stamp timestamptz; history jsonb;
begin
  assert (select active_days=array[today] from mushavo_internal.customer_usage where user_id=subject);
  update mushavo_internal.customer_usage set active_days=array[today-31,today-30,today-29,today-7,today-6,today],
    last_used_at=statement_timestamp()-interval '61 seconds' where user_id=subject;
  update mushavo_internal.workspace_usage set last_used_at=statement_timestamp()-interval '61 seconds' where workspace_id=space;
  history:=public.staff_directory_detail('user',subject)#>'{record,activity}';
  assert history->>'days_7'='2' and history->>'days_30'='4','Boundary or stale day leaked into summaries';
  perform mushavo_internal.prune_usage_days();
  assert (select active_days=array[today-29,today-7,today-6,today] from mushavo_internal.customer_usage where user_id=subject);
  perform staff_detail_fixture.actor(4);
  perform public.record_workspace_visit(space);
  select last_used_at into strict stamp from mushavo_internal.customer_usage where user_id=subject;
  assert stamp=statement_timestamp() and (select last_used_at=stamp from mushavo_internal.workspace_usage where workspace_id=space);
  update mushavo_internal.customer_usage set last_used_at=stamp-interval '1 millisecond' where user_id=subject;
  perform public.record_workspace_visit(space);
  assert (select last_used_at=stamp-interval '1 millisecond' from mushavo_internal.customer_usage where user_id=subject);
  update mushavo_internal.customer_usage set last_used_at=stamp-interval '1 day',
    active_days=array(select today-n from generate_series(30,1,-1) n) where user_id=subject;
  perform public.record_workspace_visit(space);
  assert (select cardinality(active_days)=30 and active_days[1]=today-29 and active_days[30]=today
    from mushavo_internal.customer_usage where user_id=subject);
end $$;
set local role authenticated;

select staff_detail_fixture.actor(2,'aal2');
select set_config('request.path','/rpc/staff_invoice_detail',true);
select public.check_app_request();
select public.billing_review(staff_detail_fixture.id(20),true,null);
do $$
declare i jsonb:=public.staff_invoice_detail(staff_detail_fixture.id(20)); legacy jsonb:=public.staff_invoice_detail(staff_detail_fixture.id(101)); summary jsonb;
begin
  select value into strict summary from jsonb_array_elements(public.staff_navigation('Finance')->'rows') s(value)
    where value->>'id'=staff_detail_fixture.id(20)::text;
  if summary->>'payer_name' is distinct from 'Taylor Payer' or summary->>'account_email' is distinct from 'subscriber@example.invalid'
     or summary ?| array['user_id','proof_path','notes','quote_snapshot'] then raise exception 'Finance list has incorrect payer data or unnecessary private fields'; end if;
  if (public.staff_invoice_detail(staff_detail_fixture.id(22))->>'payer_name') is distinct from 'Alex Draft Payer' then
    raise exception 'Legacy draft submitted through the updated form lost its payer'; end if;
  if i->>'payer_name' is distinct from 'Taylor Payer' or i#>>'{account,email}' is distinct from 'subscriber@example.invalid'
     or i#>>'{reviewer,email}' is distinct from 'finance@example.invalid' or i->>'status' is distinct from 'Approved'
     or i->>'reference' is distinct from 'ABC123' or i->>'method' is distinct from 'EFT'
     or (i->>'payment_date')::date is distinct from current_date or i->'amount' is distinct from '"10.005"'::jsonb then
    raise exception 'Invoice detail misrepresented payer, submitter, review or money'; end if;
  if legacy->>'payer_name' is not null or legacy->'reviewer' is distinct from 'null'::jsonb then
    raise exception 'Historical invoice invented a payer or reviewer'; end if;
  begin perform public.staff_invoice_detail(staff_detail_fixture.id(999)); raise exception 'Unknown invoice returned data';
  exception when sqlstate 'PT404' then null; end;
end $$;
-- A live Finance assignment permits invoice detail only; Support and customers have neither directory nor invoice access.
do $$
declare actor int; kind text; data jsonb;
begin
  foreach actor in array array[2,3,5] loop
    perform staff_detail_fixture.actor(actor,case when actor=2 then 'aal2' else 'aal1' end);
    foreach kind in array array['workspace','user'] loop
      data:=public.staff_directory_detail(kind,case when kind='user' then staff_detail_fixture.id(3) else staff_detail_fixture.id(10) end);
      if data->'record' is distinct from 'null'::jsonb or data->'invoices' is distinct from '[]'::jsonb
        then raise exception 'Actor % saw a restricted % directory',actor,kind; end if;
    end loop;
    if actor<>2 then
      begin perform public.staff_invoice_detail(staff_detail_fixture.id(20)); raise exception 'Unauthorised invoice access';
      exception when insufficient_privilege then null; end;
    end if;
  end loop;
  perform staff_detail_fixture.actor(2,'aal1');
  begin perform public.staff_invoice_detail(staff_detail_fixture.id(20)); raise exception 'Finance detail bypassed MFA';
  exception when insufficient_privilege then null; end;
end $$;
-- Revoked customers keep their historical invoice and workspace identity, but no longer have a directory profile.
reset role;
delete from public.users where user_id=staff_detail_fixture.id(3);
set local role authenticated;
select staff_detail_fixture.actor(1);
do $$
declare buyer jsonb:=public.staff_invoice_detail(staff_detail_fixture.id(20))->'account';
        workspace jsonb:=public.staff_directory_detail('workspace',staff_detail_fixture.id(10))->'record';
begin
  if buyer->>'email' is distinct from 'subscriber@example.invalid' or buyer->'profile_available' is distinct from 'false'::jsonb
    or workspace->'owner_profile_available' is distinct from 'false'::jsonb
    or not exists (select from jsonb_array_elements(workspace->'members') m
      where m->>'id'=staff_detail_fixture.id(3)::text and m->'profile_available'='false'::jsonb)
    or not exists (select from jsonb_array_elements(workspace->'members') m
      where m->>'id'=staff_detail_fixture.id(4)::text and m->'profile_available'='true'::jsonb)
    or public.staff_directory_detail('user',staff_detail_fixture.id(3))->'record' is distinct from 'null'::jsonb then
    raise exception 'Historical participant profile links differ from the customer directory';
  end if;
end $$;
rollback;

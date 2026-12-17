-- Controls 10–24, 51–52, 58–59, 72–76 and 79–80. Isolated fictional staff and customers only.
begin;
set constraints all immediate;
create function pg_temp.bell_id(n int) returns uuid language sql immutable as $$
  select ('52000000-0000-4000-a000-'||lpad(n::text,12,'0'))::uuid
$$;
create function pg_temp.bell_actor(n int, assurance text default 'aal2') returns void language sql as $$
  select set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.bell_id(n),'aal',assurance,
    'session_id',pg_temp.bell_id(99),'amr',jsonb_build_array(jsonb_build_object('method','password',
    'timestamp',floor(extract(epoch from clock_timestamp())))))::text,true)
$$;
create function pg_temp.check_bell(ok boolean, issue text) returns void language plpgsql as $$
begin
  if ok is not true then raise exception 'Staff notifications: %',issue; end if;
end $$;

-- The users have independent Personal workspaces. No staff actor needs customer access.
insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data)
  select pg_temp.bell_id(n),'bell'||n||'@example.invalid',now(),
    case when n>=3 then '{"staff_only":true}'::jsonb else '{}'::jsonb end from generate_series(1,6) n;
insert into auth.sessions(id,user_id,created_at) values(pg_temp.bell_id(99),pg_temp.bell_id(1),now());
insert into public.staff(user_id,role) values (pg_temp.bell_id(3),'Finance'),(pg_temp.bell_id(4),'Support'),
  (pg_temp.bell_id(5),'Super Admin'),(pg_temp.bell_id(6),'Support');
insert into auth.mfa_factors(user_id,id,factor_type,status,created_at,updated_at)
  values(pg_temp.bell_id(3),gen_random_uuid(),'totp','verified',now(),now());

insert into public.prices(id,plan,cycle,currency,amount) values(pg_temp.bell_id(10),'Personal','Monthly','USD',10);
insert into public.invoices(id,user_id,price_id,plan,cycle,currency,amount,status,reference,proof_path,notes,payer_name)
  select pg_temp.bell_id(n),pg_temp.bell_id(1),pg_temp.bell_id(10),'Personal','Monthly','USD',10,
    'Awaiting payment','Hidden reference','Hidden/path.pdf','Hidden notes','Hidden payer' from generate_series(11,12) n;
update public.invoices set status='In review' where id=pg_temp.bell_id(11);
insert into mushavo_internal.payment_instruction_requests(id,owner_id,workspace_id,plan,cycle,currency,country)
  select pg_temp.bell_id(13),owner_id,id,'Personal','Monthly','USD','ZA' from public.workspaces
    where owner_id=pg_temp.bell_id(2) and kind='Personal';
insert into public.enquiries(id,email,name,topic,message)
  values(pg_temp.bell_id(14),'bell1@example.invalid','Hidden name','Hidden topic','Hidden contact text');
insert into public.tickets(id,workspace_id,subject,message)
  select pg_temp.bell_id(15),id,'Hidden subject','Hidden body' from public.workspaces
    where owner_id=pg_temp.bell_id(2) and kind='Personal';
set local role authenticated;
select pg_temp.bell_actor(1);
select public.request_account_deletion(pg_temp.bell_id(16),public.account_deletion_preview()#>>'{scope,signature}');
select public.request_account_deletion(pg_temp.bell_id(16),public.account_deletion_preview()#>>'{scope,signature}');

-- Verify the HTTP gateway separately from direct function grants and checks.
reset role;
do $$
declare endpoint text;
begin
  foreach endpoint in array array['public.staff_notifications(text,integer)','public.read_staff_notifications(text,boolean)',
    'public.save_staff_notification_preferences(boolean,boolean,boolean)','public.staff_alert_detail(text,uuid)'] loop
    perform pg_temp.check_bell(has_function_privilege('authenticated',endpoint,'execute')
      and not has_function_privilege('anon',endpoint,'execute')
      and not has_function_privilege('service_role',endpoint,'execute'),'RPC permissions for '||endpoint);
  end loop;
  perform pg_temp.check_bell(not exists (
    select from pg_class c where c.relnamespace='mushavo_internal'::regnamespace
      and c.relkind='r' and c.relname ~ '(notification|staff_alert)'
      and (not c.relrowsecurity or has_table_privilege('authenticated',c.oid,'SELECT,INSERT,UPDATE,DELETE')
        or has_table_privilege('anon',c.oid,'SELECT,INSERT,UPDATE,DELETE'))
  ),'unprotected internal storage');
  perform pg_temp.check_bell(not has_sequence_privilege('authenticated','mushavo_internal.staff_alert_revision','USAGE,UPDATE,SELECT')
    and not has_table_privilege('authenticated','mushavo_internal.visible_instruction_requests','SELECT'),
    'direct access to sequence or customer contact data');
  perform pg_temp.check_bell(not has_function_privilege('authenticated',
    'mushavo_internal.staff_alert(text,text,timestamp with time zone,jsonb,text)','execute'),'direct event creation allowed');
end $$;

set local role authenticated;
do $$
declare endpoint text;
begin
  perform pg_temp.bell_actor(5);
  foreach endpoint in array array['staff_notifications','read_staff_notifications','staff_alert_detail',
    'save_staff_notification_preferences'] loop
    perform set_config('request.path','/rpc/'||endpoint,true);
    perform public.check_app_request();
  end loop;
  perform pg_temp.bell_actor(3,'aal1');
  begin perform public.check_app_request(); raise exception 'Missing staff MFA accepted';
    exception when sqlstate 'PT403' then null; end;
end $$;

reset role;
create function pg_temp.no_bell() returns void language plpgsql as $$
begin
  begin perform public.staff_notifications('Count'); raise exception 'Unauthorised count';
    exception when insufficient_privilege or sqlstate 'PT403' then null; end;
  begin perform public.staff_notifications(); raise exception 'Unauthorised list';
    exception when insufficient_privilege or sqlstate 'PT403' then null; end;
  begin perform public.read_staff_notifications('1',true); raise exception 'Unauthorised read marker';
    exception when insufficient_privilege or sqlstate 'PT403' then null; end;
  begin perform public.staff_alert_detail('instructions',pg_temp.bell_id(13)); raise exception 'Unauthorised detail';
    exception when insufficient_privilege or sqlstate 'PT403' then null; end;
  begin perform public.save_staff_notification_preferences(false,false,false); raise exception 'Unauthorised preferences';
    exception when insufficient_privilege or sqlstate 'PT403' then null; end;
end $$;
set local role authenticated;
select pg_temp.no_bell();
select pg_temp.bell_actor(1);
select pg_temp.no_bell();

-- A draft invoice is invisible. All previews must omit the original body, receipt and address.
do $$
declare feed jsonb; invoice jsonb; ticket jsonb; seen text;
begin
  perform pg_temp.bell_actor(3);
  begin perform public.staff_notifications('Unsupported filter'); raise exception 'Unsupported query accepted';
    exception when invalid_parameter_value then null; end;
  begin perform public.staff_notifications('All',-1); raise exception 'Negative page accepted';
    exception when invalid_parameter_value then null; end;
  feed:=public.staff_notifications('Count');
  perform pg_temp.check_bell(feed->>'unread'='2' and feed->'items'='[]'::jsonb and feed->'preferences'='{}'::jsonb,
    'badge check returned records or preferences');
  feed:=public.staff_notifications();
  perform pg_temp.check_bell(feed->>'role'='Finance' and feed->>'unread'='2' and feed->>'total'='2'
    and jsonb_array_length(feed->'items')=2 and feed::text !~ 'Hidden|@example.invalid'
    and feed->'items' @> jsonb_build_array(
      jsonb_build_object('source',pg_temp.bell_id(11),'kind','invoice','state','action','read',false),
      jsonb_build_object('source',pg_temp.bell_id(13),'kind','instructions','state','action','read',false)),
    'Finance alert scope or redaction');
  perform pg_temp.check_bell(public.staff_alert_detail('instructions',pg_temp.bell_id(13))::text
    like '%bell2@example.invalid%','wrong instructions destination');
  begin perform public.staff_alert_detail('ticket',pg_temp.bell_id(15)); raise exception 'Finance opened a ticket';
    exception when insufficient_privilege or sqlstate 'PT403' then null; end;
  begin perform public.save_staff_notification_preferences(true,true,true); raise exception 'Finance changed admin settings';
    exception when insufficient_privilege or sqlstate 'PT403' then null; end;
  select value into strict invoice from jsonb_array_elements(feed->'items') where value->>'kind'='invoice';
  perform pg_temp.check_bell(jsonb_typeof(feed->'watermark')='string'
    and jsonb_typeof(invoice->'version')='string' and (invoice->>'at')::timestamptz is not null
    and jsonb_typeof(invoice->'meta')='object','alert fields were missing or used unsafe numeric IDs');
  perform public.read_staff_notifications(invoice->>'version');
  perform public.read_staff_notifications(invoice->>'version');
  feed:=public.staff_notifications('Unread');
  perform pg_temp.check_bell(feed->>'unread'='1' and feed#>>'{items,0,kind}'='instructions'
    and public.staff_notifications('Needs action')->>'total'='2'
    and (select status from public.invoices where id=pg_temp.bell_id(11))='In review','reading reviewed an invoice');

  perform pg_temp.bell_actor(5);
  perform public.save_staff_notification_preferences(false,false,false);
  feed:=public.staff_notifications('Needs action');
  perform pg_temp.check_bell(feed->>'total'='5' and feed->>'unread'='5'
    and (feed->'preferences') @> '{"changes":false,"daily":false,"delivery":false}'
    and feed::text !~ 'Hidden|@example.invalid'
    and feed#>>'{items,0,kind}'='deletion','Super Admin missing mandatory work or deletion priority');
  perform public.read_staff_notifications(feed->>'watermark',true);
  perform pg_temp.check_bell(public.staff_notifications('Count')->>'unread'='0'
    and public.staff_notifications('Needs action')->>'total'='5','mark all changed outstanding work');

  perform pg_temp.bell_actor(4);
  feed:=public.staff_notifications('All');
  perform pg_temp.check_bell(feed->>'role'='Support' and feed->>'unread'='3' and feed->>'total'='3'
    and jsonb_array_length(feed->'items')=3 and feed::text !~ 'Hidden|@example.invalid'
    and feed->'items' @> jsonb_build_array(
      jsonb_build_object('source',pg_temp.bell_id(14),'kind','enquiry'),
      jsonb_build_object('source',pg_temp.bell_id(15),'kind','ticket'),
      jsonb_build_object('source',pg_temp.bell_id(16),'kind','deletion')),'Support scope or duplicate deletion review');
  perform pg_temp.check_bell(public.staff_alert_detail('ticket',pg_temp.bell_id(15))::text like '%Hidden subject%'
    and public.staff_alert_detail('enquiry',pg_temp.bell_id(14))::text like '%Hidden topic%'
    and public.staff_alert_detail('deletion',pg_temp.bell_id(16))::text like '%Account deletion request%',
    'wrong support destinations');
  begin perform public.staff_alert_detail('enquiry',pg_temp.bell_id(16)); raise exception 'Deletion mistaken for enquiry';
    exception when sqlstate 'PT404' then null; end;
  begin perform public.staff_alert_detail('instructions',pg_temp.bell_id(13)); raise exception 'Support saw payment contact';
    exception when insufficient_privilege or sqlstate 'PT403' then null; end;
  select value into strict ticket from jsonb_array_elements(feed->'items') where value->>'kind'='ticket';
  seen:=feed->>'watermark';
  perform public.read_staff_notifications(seen,true);
  perform pg_temp.bell_actor(6);
  perform pg_temp.check_bell(public.staff_notifications('Count')->>'unread'='3','read state crossed staff accounts');
  perform pg_temp.bell_actor(4);
  insert into public.ticket_messages(ticket_id,body) values(pg_temp.bell_id(15),'Hidden staff note');
  perform pg_temp.check_bell(public.staff_notifications('Count')->>'unread'='0','staff reply caused a customer alert');
  update public.tickets set status='Waiting for customer' where id=pg_temp.bell_id(15);
  perform pg_temp.check_bell(public.staff_notifications('Needs action')->>'total'='2','ticket still waiting on staff');

  -- A reply after the panel opened must survive a late mark-all and an older row click.
  perform pg_temp.bell_actor(2);
  insert into public.ticket_messages(ticket_id,body) values(pg_temp.bell_id(15),'Hidden customer reply');
  insert into public.ticket_messages(ticket_id,body) values(pg_temp.bell_id(15),'Hidden extra information');
  perform pg_temp.bell_actor(4);
  perform public.read_staff_notifications(seen,true);
  perform public.read_staff_notifications(ticket->>'version');
  feed:=public.staff_notifications('Unread');
  perform pg_temp.check_bell(feed->>'total'='1' and feed->>'unread'='1' and feed#>>'{items,0,kind}'='ticket'
    and feed#>>'{items,0,source}'=pg_temp.bell_id(15)::text and feed#>>'{items,0,meta,reply}'='true'
    and feed#>>'{items,0,version}'<>ticket->>'version' and feed::text !~ 'Hidden|@example.invalid'
    and public.staff_notifications('Needs action')->>'total'='3','missed, duplicate or prematurely read customer reply');
  update public.tickets set status='Closed' where id=pg_temp.bell_id(15);
  update public.enquiries set status='Closed' where id=pg_temp.bell_id(14);
  perform pg_temp.bell_actor(1);
  perform public.cancel_account_deletion_request(pg_temp.bell_id(16));
  perform pg_temp.bell_actor(6);
  perform pg_temp.check_bell(public.staff_notifications('Needs action')->>'total'='0'
    and public.staff_notifications('Resolved')->>'total'='3'
    and public.staff_notifications('Count')->>'unread'='0','resolved tasks stayed in the shared queue');
  update public.tickets set status='Open' where id=pg_temp.bell_id(15);
  feed:=public.staff_notifications('Unread');
  perform pg_temp.check_bell(feed->>'total'='1' and feed#>>'{items,0,kind}'='ticket'
    and feed#>>'{items,0,meta,reply}'='false' and public.staff_notifications('Resolved')->>'total'='2',
    'reopened ticket did not return to the queue or looks like a new reply');
  update public.tickets set status='Closed' where id=pg_temp.bell_id(15);
end $$;

-- Recheck current eligibility for the linked instruction request, including cached URLs.
reset role;
update public.workspaces set suspended=true where owner_id=pg_temp.bell_id(2);
set local role authenticated;
select pg_temp.bell_actor(3);
do $$ begin
  perform pg_temp.check_bell(public.staff_notifications('Needs action')->>'total'='1','suspended payment request visible');
  begin
    if public.staff_alert_detail('instructions',pg_temp.bell_id(13))::text like '%bell2@example.invalid%' then
      raise exception 'Suspended workspace exposed an email';
    end if;
  exception when insufficient_privilege or sqlstate 'PT404' or no_data_found then null; end;
end $$;
reset role;
update public.workspaces set suspended=false where owner_id=pg_temp.bell_id(2);
update public.invoices set status='Declined',reviewed_at=now() where id=pg_temp.bell_id(11);
set local role authenticated;
select public.close_payment_request(pg_temp.bell_id(13));
select pg_temp.check_bell(public.staff_notifications('Needs action')->>'total'='0'
  and public.staff_notifications('Resolved')->>'total'='2','Finance decisions did not resolve work');

-- More than one page with the same time. Resolve and read independent of pagination.
reset role;
insert into public.enquiries(id,email,topic,message,created_at)
  select pg_temp.bell_id(n),'more@example.invalid','Hidden topic','Hidden enquiry details',now()
  from generate_series(101,128) n;
-- Force a tie even when insert triggers stamp each event separately.
update mushavo_internal.staff_alerts set occurred=now() where kind='enquiry' and state='action';
set local role authenticated;
select pg_temp.bell_actor(4);
do $$
declare first_page jsonb:=public.staff_notifications('Unread'); second_page jsonb:=public.staff_notifications('Unread',25);
begin
  perform pg_temp.check_bell(first_page->>'total'='28' and jsonb_array_length(first_page->'items')=25
    and jsonb_array_length(second_page->'items')=3
    and (select count(distinct value->>'source') from jsonb_array_elements((first_page->'items')||(second_page->'items')))=28,
    'pagination lost or repeated a record at a tied timestamp');
  perform pg_temp.check_bell(public.staff_alert_detail('enquiry',(second_page#>>'{items,0,source}')::uuid)
    #>>'{item,id}'=second_page#>>'{items,0,source}','detail link to an off-page record failed');
  perform public.read_staff_notifications(first_page->>'watermark',true);
  perform pg_temp.check_bell(public.staff_notifications('Unread')->>'unread'='0'
    and public.staff_notifications('Needs action')->>'total'='28','mark all skipped an off-page record');
end $$;
reset role;
delete from public.enquiries where id=pg_temp.bell_id(101);
select pg_temp.check_bell(not exists(select from mushavo_internal.staff_alerts where source=pg_temp.bell_id(101)::text)
  and not exists(select from mushavo_internal.staff_alert_reads where source=pg_temp.bell_id(101)::text),
  'removed source left notification history');
update public.staff set role='Finance' where user_id=pg_temp.bell_id(4);
set local role authenticated;
select pg_temp.check_bell(public.staff_notifications()->>'role'='Finance'
  and public.staff_notifications('Needs action')->>'total'='0','old role survived reassignment');
reset role;
delete from public.staff where user_id=pg_temp.bell_id(4);
set local role authenticated;
select pg_temp.no_bell();
rollback;

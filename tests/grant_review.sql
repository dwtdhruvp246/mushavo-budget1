-- Controls 10–24, 36, 58–60, 79–80, 90–92, 97, 113. Fictional accounts only.
begin;
set local timezone='UTC';
set constraints all immediate;
insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data) values
 ('71000000-0000-4000-a000-000000000001','review-owner@example.invalid',now(),'{}'),
 ('71000000-0000-4000-a000-000000000002','review-other@example.invalid',now(),'{}'),
 ('71000000-0000-4000-a000-000000000003','review-admin@example.invalid',now(),'{"staff_only":true}'),
 ('71000000-0000-4000-a000-000000000004','review-second@example.invalid',now(),'{"staff_only":true}'),
 ('71000000-0000-4000-a000-000000000005','review-finance@example.invalid',now(),'{"staff_only":true}'),
 ('71000000-0000-4000-a000-000000000006','review-pending@example.invalid',null,'{}');
insert into public.staff(user_id,role) values
 ('71000000-0000-4000-a000-000000000003','Super Admin'),
 ('71000000-0000-4000-a000-000000000004','Super Admin'),
 ('71000000-0000-4000-a000-000000000005','Finance');
insert into auth.mfa_factors(user_id,id,factor_type,status,created_at,updated_at) values
 ('71000000-0000-4000-a000-000000000003',gen_random_uuid(),'totp','verified',now(),now());
insert into public.workspaces(id,owner_id,kind,name,plan,seats,paid_through,suspended)
select ('71000000-0000-4000-a000-00000000001'||n)::uuid,
  case when n=3 then '71000000-0000-4000-a000-000000000002'::uuid else '71000000-0000-4000-a000-000000000001'::uuid end,
  'Family',case when n<4 then 'Home' else 'Blocked '||n end,'Family',5,current_date+5,n=4
from generate_series(1,6) n;
update public.workspaces set next_seats_at=now()+interval '1 day',next_seats=7
  where id='71000000-0000-4000-a000-000000000015';
with price as (
  insert into public.prices(plan,cycle,currency,amount) values ('Family','Monthly','USD',10) returning id
)
insert into public.invoices(user_id,workspace_id,price_id,plan,cycle,currency,amount,status)
select '71000000-0000-4000-a000-000000000001','71000000-0000-4000-a000-000000000016',
  id,'Family','Monthly','USD',10,'In review' from price;

do $$ begin
  if has_table_privilege('authenticated','mushavo_internal.staff_grant_reviews','select,insert,update,delete')
    or has_table_privilege('anon','mushavo_internal.staff_grant_reviews','select')
    or has_function_privilege('anon','public.staff_grant_options(text)','execute')
    or has_function_privilege('anon','public.staff_grant_apply(uuid)','execute')
    or has_function_privilege('authenticated','mushavo_internal.grant_owner(text)','execute')
    or has_function_privilege('authenticated','mushavo_internal.grant_proposal(text,uuid,uuid,boolean,text,text,date,integer)','execute')
    then raise exception 'Private grant operations exposed'; end if;
end $$;

set local role authenticated;
do $$
declare
  buyer uuid:='71000000-0000-4000-a000-000000000001';
  address text:='review-owner@example.invalid';
  space uuid:='71000000-0000-4000-a000-000000000012';
  admin text:='{"sub":"71000000-0000-4000-a000-000000000003","aal":"aal2"}';
  actor text; item record; opts jsonb; preview jsonb; stale jsonb; receipt jsonb; token uuid;
begin
  -- Customer, Finance, and Super Admin awaiting their second factor.
  foreach actor in array array[
    '{"sub":"71000000-0000-4000-a000-000000000001","aal":"aal2"}',
    '{"sub":"71000000-0000-4000-a000-000000000005","aal":"aal2"}',
    '{"sub":"71000000-0000-4000-a000-000000000003","aal":"aal1"}'
  ] loop
    perform set_config('request.jwt.claims',actor,true);
    begin perform public.staff_grant_options(address);
      raise exception 'Unauthorised lookup'; exception when insufficient_privilege then null; end;
    begin perform public.staff_grant_preview(address,buyer,space,false,'Family','Home',current_date+30,5,'Check user');
      raise exception 'Unauthorised preview'; exception when insufficient_privilege then null; end;
    begin perform public.staff_grant_apply(gen_random_uuid());
      raise exception 'Unauthorised write'; exception when insufficient_privilege then null; end;
  end loop;
  perform set_config('request.jwt.claims',admin,true);
  foreach actor in array array['staff_grant_options','staff_grant_preview','staff_grant_apply'] loop
    perform set_config('request.path','/rpc/'||actor,true);
    perform public.check_app_request();
  end loop;
  foreach actor in array array['review-pending@example.invalid','review-finance@example.invalid'] loop
    begin perform public.staff_grant_options(actor);
      raise exception using errcode='XX000',message='Unconfirmed or staff-only customer accepted';
    exception when raise_exception then null; end;
  end loop;
  opts:=public.staff_grant_options(' REVIEW-OWNER@example.invalid ');
  if (opts->>'owner')::uuid is distinct from buyer or jsonb_array_length(opts->'workspaces')<>6
    or (select count(*) from jsonb_array_elements(opts->'workspaces') x where x->>'eligible'='false' and x->>'blocked_reason' is not null)<>3
    or opts::text like '%71000000-0000-4000-a000-000000000013%' then
    raise exception 'Owner lookup crossed customer or eligibility boundaries'; end if;
  begin perform public.staff_grant(address,'Family','Typo',current_date+30,5);
    raise exception 'Old client silently created a workspace';
  exception when raise_exception then
    if sqlerrm not like 'Update the app%' then raise; end if;
  end;
  for item in select * from (values
    (space,false,'Family','Home',5,E'   \t\n   '),
    (space,false,'Family','Home',5,repeat('x',501)),
    (space,false,'Family','Home',101,'Seat limit'),
    (space,false,'Family','Typo',5,'Wrong name'),
    (space,false,'Business','Home',5,'Wrong kind'),
    (space,true,'Family','Home',5,'Unexpected create'),
    (null::uuid,false,'Family','Typo',5,'Missing selection'),
    (null::uuid,true,'Family',' home ',5,'Duplicate name'),
    (null::uuid,true,'Personal','New',1,'Extra personal'),
    ('71000000-0000-4000-a000-000000000013'::uuid,false,'Family','Home',5,'Wrong owner'),
    ('71000000-0000-4000-a000-000000000014'::uuid,false,'Family','Blocked 4',5,'Suspended'),
    ('71000000-0000-4000-a000-000000000015'::uuid,false,'Family','Blocked 5',5,'Scheduled renewal'),
    ('71000000-0000-4000-a000-000000000016'::uuid,false,'Family','Blocked 6',5,'Pending payment')
  ) as cases(id,make,kind,name,seats,reason) loop
    begin
      perform public.staff_grant_preview(address,buyer,item.id,item.make,item.kind,item.name,current_date+30,item.seats,item.reason);
      raise exception using errcode='XX000',message='Invalid preview accepted';
    exception when raise_exception then null; end;
  end loop;
  preview:=public.staff_grant_preview(address,buyer,space,false,'Family','Home',current_date+30,3,'  Private staff note  ');
  stale:=public.staff_grant_preview(address,buyer,space,false,'Family','Home',current_date+45,8,'Other extension');
  token:=(preview->>'request')::uuid;
  if token is null or preview->>'reason'<>'Private staff note'
     or (preview#>>'{before,paid_through}')::timestamptz is distinct from (current_date+5)::timestamptz
     or (preview#>>'{after,paid_through}')::timestamptz is distinct from (current_date+31)::timestamptz
     or preview#>>'{after,seats}' is distinct from '5' then raise exception 'Incorrect preview'; end if;
  perform set_config('request.jwt.claims','{"sub":"71000000-0000-4000-a000-000000000004","aal":"aal2"}',true);
  begin perform public.staff_grant_apply(token);
    raise exception using errcode='XX000',message='Another operator used the review';
  exception when raise_exception then null; end;
  perform set_config('request.jwt.claims',admin,true);
  receipt:=public.staff_grant_apply(token);
  if receipt is distinct from public.staff_grant_apply(token) or receipt->>'applied_at' is null or (receipt->>'workspace')::uuid<>space then
    raise exception 'Confirmation did not return one durable receipt'; end if;
  begin perform public.staff_grant_apply((stale->>'request')::uuid);
    raise exception 'Overlapping extension applied';
  exception when raise_exception then
    if sqlerrm not like 'The subscription changed%' then raise; end if;
  end;
  preview:=public.staff_grant_preview(address,buyer,null,true,'Business','New team',current_date+35,4,'Approved setup');
  stale:=public.staff_grant_preview(address,buyer,null,true,'Business','New team',current_date+40,4,'Second setup');
  if preview->'before' is distinct from 'null'::jsonb or preview->>'workspace' is not null
    or jsonb_array_length(public.staff_grant_options(address)->'workspaces')<>6 then
    raise exception 'Preview changed workspace access'; end if;
  receipt:=public.staff_grant_apply((preview->>'request')::uuid);
  if receipt->>'workspace' is null or receipt is distinct from public.staff_grant_apply((preview->>'request')::uuid) then
    raise exception 'Duplicate creation retry'; end if;
  begin perform public.staff_grant_apply((stale->>'request')::uuid);
    raise exception 'Overlapping duplicate was created';
  exception when raise_exception then
    if sqlerrm not like 'That workspace already exists%' then raise; end if;
  end;
  preview:=public.staff_grant_preview(address,buyer,space,false,'Family','Home',current_date+50,8,'Expire this preview');
  perform set_config('test.expired_grant',preview->>'request',true);
end $$;
reset role;
update mushavo_internal.staff_grant_reviews set expires_at=now()-interval '1 second'
  where request=current_setting('test.expired_grant')::uuid;
set local role authenticated;
do $$
declare summary jsonb;
begin
  begin perform public.staff_grant_apply(current_setting('test.expired_grant')::uuid);
    raise exception 'Expired decision accepted';
  exception when raise_exception then
    if sqlerrm not like 'This review expired%' then raise; end if;
  end;
  perform set_config('request.jwt.claims','{"sub":"71000000-0000-4000-a000-000000000001","aal":"aal1"}',true);
  summary:=public.billing_summary('71000000-0000-4000-a000-000000000012');
  if summary::text not like '%Staff grant%' or summary::text like '%Private staff note%'
     or summary::text like '%71000000-0000-4000-a000-000000000003%' then raise exception 'Customer history leaked audit data'; end if;
end $$;
reset role;
do $$ begin
  if (select count(*) from mushavo_internal.staff_grant_reviews where applied_at is not null)<>2
     or (select count(*) from mushavo_internal.billing_history where purchase_type='Staff grant')<>2
     or not exists(select from mushavo_internal.staff_grant_reviews r join mushavo_internal.billing_history h on h.id=r.billing_history_id
       where r.operator_id='71000000-0000-4000-a000-000000000003' and r.reason='Private staff note'
         and h.workspace_id='71000000-0000-4000-a000-000000000012' and h.paid_through=(current_date+31)::timestamptz
         and h.invoice_id is null and h.amount is null)
     or not exists(select from public.workspaces where id='71000000-0000-4000-a000-000000000011' and paid_through=(current_date+5)::timestamptz)
     or (select count(*) from public.workspaces where name='New team')<>1
     or (select count(*) from public.invoices where user_id='71000000-0000-4000-a000-000000000001')<>1 then
    raise exception 'Audit, duplicate-name targeting or independent payment history failed';
  end if;
end $$;
rollback;

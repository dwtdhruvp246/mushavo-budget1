-- Controls 10–24, 36, 38–40, 51–52, 58–60, 79–80, 83–84, 90–92, 97, 113, 119.
-- Fictional operators, owners and receipts on the isolated backend only.
begin;
set local timezone='UTC';
set constraints all immediate;
create function pg_temp.activity_id(n integer) returns uuid language sql immutable as $$
  select ('74000000-0000-4000-a000-'||lpad(n::text,12,'0'))::uuid
$$;
create function pg_temp.activity_as(n integer, assurance text default 'aal2') returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.activity_id(n),'aal',assurance)::text,true);
end $$;

insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data)
select pg_temp.activity_id(n),'audit-'||n||'@example.invalid',now(),
  case when n in (2,3,4) then '{"staff_only":true}'::jsonb else '{}'::jsonb end
from generate_series(1,6) n;
insert into public.staff(user_id,role) values
  (pg_temp.activity_id(2),'Finance'),(pg_temp.activity_id(3),'Super Admin'),
  (pg_temp.activity_id(4),'Support'),(pg_temp.activity_id(5),'Super Admin');
insert into auth.mfa_factors(user_id,id,factor_type,status,created_at,updated_at)
select pg_temp.activity_id(n),gen_random_uuid(),'totp','verified',now(),now() from generate_series(3,5,2) n;
insert into public.prices(id,plan,cycle,currency,amount,included_seats,monthly_seat_price) values
  (pg_temp.activity_id(10),'Personal','Monthly','USD',12.50,null,null),
  (pg_temp.activity_id(11),'Family','Annual','USD',120,2,5);

-- A pre-015 approval with no reliable original action, operator or term.
insert into public.invoices(user_id,price_id,plan,cycle,currency,amount,status,purchase_type,receipt)
values (pg_temp.activity_id(6),pg_temp.activity_id(10),'Personal','Monthly','USD',10,'Approved','renew',pg_temp.activity_id(20)),
       (pg_temp.activity_id(6),pg_temp.activity_id(10),'Personal','Monthly','USD',10,'Declined',null,null);
insert into mushavo_internal.billing_history(workspace_id,plan,seats,started_at,paid_through,purchase_type)
select w.id,'Personal',1,now()-interval '1 year',current_date+n,
  case when n=0 then 'Existing term' else 'Staff grant' end
from public.workspaces w cross join generate_series(0,21) n
where w.owner_id=pg_temp.activity_id(6) and w.kind='Personal';

do $$ begin
  if has_table_privilege('authenticated','mushavo_internal.staff_grant_reviews','SELECT')
    or has_table_privilege('authenticated','mushavo_internal.billing_history','SELECT')
    or has_schema_privilege('authenticated','mushavo_internal','USAGE')
    or has_function_privilege('anon','public.staff_subscription_activity(text,integer)','execute')
    or has_function_privilege('service_role','public.staff_subscription_activity(text,integer)','execute')
    or has_function_privilege('anon','mushavo_internal.staff_subscription_activity(text,integer)','execute')
    then raise exception 'Private subscription data exposed'; end if;
end $$;

set local role authenticated;
do $$
declare
  who integer; home uuid; family uuid; target uuid; price uuid; request_id uuid;
  op text; title text; places int; q jsonb; r jsonb; other jsonb; a jsonb; b jsonb;
begin
  perform set_config('request.path','/rpc/staff_subscription_activity',true);
  foreach who in array array[1,2,3,4,5] loop
    perform pg_temp.activity_as(who,case when who in (3,5) then 'aal1' else 'aal2' end);
    begin perform public.staff_subscription_activity('',0);
      raise exception 'Unauthorised caller % read private activity',who;
    exception when insufficient_privilege then null; end;
    if who in (3,5) then
      begin perform public.check_app_request(); raise exception 'Staff MFA bypass';
      exception when sqlstate 'PT403' then null; end;
    end if;
  end loop;
  perform pg_temp.activity_as(3);
  perform public.check_app_request();
  begin perform public.staff_subscription_activity('',1); raise exception 'Bad page accepted';
  exception when invalid_parameter_value then null; end;
  begin perform public.staff_subscription_activity(repeat('x',161),0); raise exception 'Oversized search accepted';
  exception when invalid_parameter_value then null; end;

  -- Two pages of tied timestamps must have distinct stable identifiers.
  a:=public.staff_subscription_activity('audit-6@',0);
  b:=public.staff_subscription_activity('audit-6@',20);
  if a->>'total' is distinct from '22' or jsonb_array_length(a->'rows')<>20
    or jsonb_array_length(b->'rows')<>2 or b->>'offset' is distinct from '20'
    or (select count(distinct x->>'id') from jsonb_array_elements((a->'rows')||(b->'rows')) x)<>22
    or (a#>'{rows,0}' @> '{"kind":"grant","operator_id":null,"reason":null,"after":{"started_at":null}}') is not true
    or (b#>'{rows,1}' @> '{"kind":"approval","operator_id":null,"occurred_at":null,"before":null}') is not true
    or public.staff_subscription_activity('audit-6@',40)->'rows' is distinct from '[]'::jsonb
    then raise exception 'Pagination or unknown legacy fields incorrect'; end if;

  -- Actual approvals, including a Free upgrade, scheduled renewal and extra seat.
  perform pg_temp.activity_as(1);
  select id into strict home from public.workspaces where owner_id=auth.uid() and kind='Personal';
  for n in 1..4 loop
    perform pg_temp.activity_as(1);
    if n=4 then
      select id into strict family from public.workspaces where owner_id=auth.uid() and kind='Family';
    end if;
    target:=case when n=4 then family else home end;
    request_id:=pg_temp.activity_id(30+n);
    price:=pg_temp.activity_id(case when n<=2 then 10 else 11 end);
    op:=case when n<=2 then 'renew' when n=3 then 'new' else 'seats' end;
    title:=case when n=3 then 'Activity home' end;
    places:=case when n=3 then 4 else 1 end;
    q:=public.billing_quote(target,price,op,places,title,'ZA');
    perform public.billing_submit(request_id,target,price,op,places,title,q,'Other',current_date,
      'Fixture '||n,'Payment note secret',null,'Fictional payer');
    perform pg_temp.activity_as(2);
    perform public.billing_review(request_id,true,null);
  end loop;

  perform pg_temp.activity_as(3);
  r:=public.staff_subscription_activity(' AUDIT-2@ ',0);
  if r->>'total' is distinct from '4' or r->>'role' is distinct from 'Super Admin'
    or r::text like '%Payment note secret%' or r::text like '%Fictional payer%'
    or r::text like '%quote_snapshot%' or r::text like '%proof_path%'
    or (r->'rows' @> '[
      {"kind":"new","before":{"plan":"Free"},"after":{"plan":"Personal","seats":1}},
      {"kind":"renew","before":{"plan":"Personal","seats":1},"after":{"plan":"Personal"}},
      {"kind":"new","before":null,"after":{"plan":"Family","seats":4}},
      {"kind":"seats","before":{"seats":4},"after":{"seats":5}}
    ]') is not true then raise exception 'Approval activity mismatch or exposed payment details'; end if;
  select x into strict a from jsonb_array_elements(r->'rows') x where x->>'kind'='seats';
  select x into strict b from jsonb_array_elements(r->'rows') x where x->>'kind'='renew';
  if a#>>'{before,started_at}' is null or a#>>'{before,started_at}' is distinct from a#>>'{after,started_at}'
    or a#>>'{before,paid_through}' is distinct from a#>>'{after,paid_through}'
    or b#>>'{before,paid_through}' is null or b#>>'{before,paid_through}' is distinct from b#>>'{after,started_at}'
    or public.staff_subscription_activity(a->>'receipt',0)#>'{rows,0}' is distinct from a
    or public.staff_subscription_activity(b->>'invoice_id',0)#>'{rows,0}' is distinct from b
    then raise exception 'Receipt, scheduled renewal or seat term incorrect'; end if;

  -- An applied review, a retry, and a pending preview are one visible action.
  q:=public.staff_grant_preview('audit-1@example.invalid',pg_temp.activity_id(1),family,false,
    'Family','Activity home',current_date+450,7,'Private decision reason');
  other:=public.staff_grant_apply((q->>'request')::uuid);
  perform public.staff_grant_apply((q->>'request')::uuid);
  perform public.staff_grant_preview('audit-1@example.invalid',pg_temp.activity_id(1),family,false,
    'Family','Activity home',current_date+480,7,'Unconfirmed preview');
  r:=public.staff_subscription_activity(family::text,0);
  a:=r#>'{rows,0}';
  if r->>'total' is distinct from '3' or r::text like '%Unconfirmed preview%'
    or (a @> '{"kind":"grant","workspace_name":"Activity home","operator_email":"audit-3@example.invalid",
      "owner_email":"audit-1@example.invalid","reason":"Private decision reason","invoice_id":null,"receipt":null,
      "before":{"plan":"Family","seats":5},"after":{"plan":"Family","seats":7}}') is not true
    or a->>'operator_id' is distinct from pg_temp.activity_id(3)::text
    or a->>'occurred_at' is distinct from other->>'applied_at'
    or a#>>'{before,started_at}' is distinct from a#>>'{after,started_at}'
    or (a#>>'{after,paid_through}')::timestamptz is distinct from (current_date+451)::timestamptz
    or public.staff_subscription_activity('Activity home',0) is distinct from r
    or public.staff_subscription_activity('Private decision reason',0)->>'total'<>'0'
    or public.staff_subscription_activity('Payment note secret',0)->>'total'<>'0'
    or public.staff_subscription_activity('%',0)->>'total'<>'0'
    then raise exception 'Grant identity, snapshots, retry or private search boundary failed'; end if;
end $$;
reset role;

delete from public.staff where user_id=pg_temp.activity_id(3);
set local role authenticated;
do $$ begin
  perform pg_temp.activity_as(3);
  begin perform public.staff_subscription_activity('',0); raise exception 'Revoked operator retained access';
  exception when insufficient_privilege then null; end;
  perform pg_temp.activity_as(5);
  if public.staff_subscription_activity('audit-3@',0)->>'total' is distinct from '1' then
    raise exception 'Removing a staff role erased previous attribution'; end if;
end $$;
rollback;

-- Controls 10–24, 36, 38–40, 51–52, 58–60, 79–80, 83–84, 90–92, 97, 113 and 119.
-- Use the isolated test database only. No mail or customer data.
begin;
set constraints all immediate;
set local timezone='Pacific/Auckland';

create function pg_temp.finance_id(n integer) returns uuid language sql immutable as $$
  select ('56000000-0000-4000-a000-'||lpad(n::text,12,'0'))::uuid
$$;
create function pg_temp.finance_actor(n integer, assurance text default 'aal1') returns void language sql as $$
  select set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.finance_id(n),'aal',assurance)::text,true)
$$;

do $$
declare endpoint regprocedure;
begin
  foreach endpoint in array array['public.staff_navigation(text,integer,boolean)'::regprocedure,
    'public.staff_finance_report(date,date,text,text,integer,boolean)'::regprocedure] loop
    if has_function_privilege('anon',endpoint,'execute') or has_function_privilege('service_role',endpoint,'execute')
      or not has_function_privilege('authenticated',endpoint,'execute')
      or (select prosecdef from pg_proc where oid=endpoint) then
      raise exception 'Unexpected Finance reporting grants or definer rights on %',endpoint;
    end if;
  end loop;
end $$;

insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data)
  select pg_temp.finance_id(n),'finance-report-'||n||'@example.invalid',now(),
    case when n in (1,3,6) then '{"staff_only":true}'::jsonb else '{}'::jsonb end
  from generate_series(1,6) n;
insert into public.staff(user_id,role) values (pg_temp.finance_id(1),'Super Admin'),
  (pg_temp.finance_id(2),'Finance'),(pg_temp.finance_id(3),'Support'),(pg_temp.finance_id(6),'Finance');
insert into auth.mfa_factors(user_id,id,factor_type,status,created_at,updated_at)
  values(pg_temp.finance_id(2),pg_temp.finance_id(7),'totp','verified',now(),now());
insert into public.prices(id,plan,cycle,currency,amount) values
  (pg_temp.finance_id(10),'Personal','Monthly','KWD',0.001),
  (pg_temp.finance_id(11),'Family','Monthly','KWD',1.234),
  (pg_temp.finance_id(12),'Family','Annual','USD',12.34);

-- Ties cross the page boundary. Both reported payment day and creation day precede approval.
insert into public.invoices(id,user_id,price_id,plan,cycle,currency,amount,status,reviewed_at,reviewed_by,
                            reference,receipt,purchase_type,payment_date,method,proof_path,notes,created_at)
  select pg_temp.finance_id(100+n),pg_temp.finance_id(4),pg_temp.finance_id(10),'Personal','Monthly','KWD',
    0.001,'Approved','2024-02-28 00:00Z',pg_temp.finance_id(1),'Paid-'||n,pg_temp.finance_id(200+n),
    'renew','2024-02-27','Cash','private/proof','private/note','2024-02-26 04:00Z'
  from generate_series(1,51) n;
insert into public.invoices(id,user_id,price_id,plan,cycle,currency,amount,status,reviewed_at,purchase_type,created_at)
  select pg_temp.finance_id(v.n),pg_temp.finance_id(5),p.id,p.plan,p.cycle,p.currency,v.amount,
    v.status,v.reviewed_at::timestamptz,v.kind,'2024-01-01 00:00Z'
  from (values
    (20,10,90071992547409.991,'Approved','2024-02-29 23:59:59.999999Z','renew'),
    (21,11,1.234,'Approved','2024-02-29 01:00Z','seats'),
    (22,12,12.34,'Approved','2024-02-28 22:00Z','new'),
    (23,12,0,'Approved','2024-02-28 13:00Z','seats'),
    (24,12,45.67,'Declined','2024-02-28 03:00Z','renew'),
    (25,11,10.001,'In review',null,'renew'),
    (26,10,11.002,'Awaiting payment',null,'renew'),
    (27,10,888,'Approved','2024-02-27 23:59:59.999999Z','renew'),
    (28,10,999,'Approved','2024-03-01 00:00Z','renew')
  ) v(n,price,amount,status,reviewed_at,kind)
  join public.prices p on p.id=pg_temp.finance_id(v.price);
-- One decision in the current month makes the initial Analytics page
-- distinguishable from the compact Finance summary.
insert into public.invoices(user_id,price_id,plan,cycle,currency,amount,status,reviewed_at,purchase_type)
  values(pg_temp.finance_id(5),pg_temp.finance_id(12),'Family','Annual','USD',12.34,'Approved',now(),'renew');

set local role authenticated;
select pg_temp.finance_actor(1);
select set_config('request.path','/rpc/staff_finance_report',true);
select public.check_app_request();

do $$
declare
  d1 date:='2024-02-28'; d2 date:='2024-02-29'; today_ date:=(statement_timestamp() at time zone 'UTC')::date;
  report jsonb; page jsonb; combined jsonb; filtered jsonb; arg record; tab text;
begin
  report:=public.staff_finance_report(d1,d2,'','',0,true);
  if report->>'role' is distinct from 'Super Admin'
    or (report->'totals' @> '[
      {"currency":"KWD","income":"90071992547411.276","sales":53,"in_review":1,"in_review_amount":"10.001",
       "awaiting":1,"awaiting_amount":"11.002","declined":0,"free":0},
      {"currency":"USD","income":"12.34","sales":1,"declined":1,"free":1}
    ]') is not true or jsonb_array_length(report->'totals')<>2
    then raise exception 'Wrong UTC sales, open queues, currency or decimal precision'; end if;
  if jsonb_array_length(report->'trend') is distinct from 3 or (report->'trend' @> '[
      {"currency":"KWD","day":"2024-02-28","income":"0.051","sales":51},
      {"currency":"KWD","day":"2024-02-29","income":"90071992547411.225","sales":2},
      {"currency":"USD","day":"2024-02-28","income":"12.34","sales":1}
    ]') is not true or jsonb_array_length(report->'breakdown') is distinct from 3
    or (report->'breakdown' @> '[
      {"currency":"KWD","plan":"Personal","purchase_type":"renew","income":"90071992547410.042","sales":52},
      {"currency":"KWD","plan":"Family","purchase_type":"seats","income":"1.234","sales":1},
      {"currency":"USD","plan":"Family","purchase_type":"new","income":"12.34","sales":1}
    ]') is not true then raise exception 'Daily or plan breakdown failed to reconcile'; end if;

  page:=public.staff_finance_report(d1,d2,'','',50,true);
  combined:=(report->'audit')||(page->'audit');
  if report->>'audit_total' is distinct from '56' or page->>'audit_total' is distinct from '56'
    or page->'totals' is distinct from report->'totals' or jsonb_array_length(report->'audit') is distinct from 50
    or jsonb_array_length(combined) is distinct from 56
    or combined->0->>'id' is distinct from pg_temp.finance_id(20)::text
    or combined->55->>'id' is distinct from pg_temp.finance_id(101)::text
    or (select count(distinct item->>'id') from jsonb_array_elements(combined) item)<>56
    or (combined @> jsonb_build_array(jsonb_build_object('reference','Paid-1','receipt',pg_temp.finance_id(201),
      'reviewed_by',pg_temp.finance_id(1),'payment_date','2024-02-27','method','Cash','amount','0.001'),
      jsonb_build_object('id',pg_temp.finance_id(24),'status','Declined'),
      jsonb_build_object('id',pg_temp.finance_id(23),'status','Approved'))) is not true
    or exists(select from jsonb_array_elements(combined) item
      where item ?| array['proof_path','notes','user_id','payer_name','account_email','quote_snapshot','review_reason'])
    then raise exception 'Audit pages lost a decision, changed totals or disclosed sensitive fields'; end if;

  filtered:=public.staff_finance_report(d1,d2,'Family','KWD',0,true);
  if (filtered @> '{"currencies":["KWD","USD"],"currency":"KWD","plan":"Family","audit_total":1,
      "totals":[{"income":"1.234","sales":1,"in_review":1,"awaiting":0}]}') is not true
    or jsonb_array_length(filtered->'totals')<>1 or jsonb_array_length(filtered->'trend') is distinct from 1
    or jsonb_array_length(filtered->'breakdown') is distinct from 1
    or filtered#>>'{audit,0,id}' is distinct from pg_temp.finance_id(21)::text
    then raise exception 'Currency and plan filters did not apply to all sections'; end if;

  filtered:=public.staff_finance_report('2024-01-01','2024-12-31','Family','JPY',0,true);
  if filtered->'totals' is distinct from '[]'::jsonb or filtered->'trend' is distinct from '[]'::jsonb
    or filtered->'breakdown' is distinct from '[]'::jsonb or filtered->'audit' is distinct from '[]'::jsonb
    or filtered->>'audit_total' is distinct from '0'
    then raise exception 'Empty 366-day report included unrelated activity'; end if;

  foreach tab in array array['Finance','Analytics'] loop
    page:=public.staff_navigation(tab,0,true);
    if (page-'finance') is distinct from public.staff_navigation(tab,0)
      or public.staff_navigation(tab,0,false) is distinct from public.staff_navigation(tab,0)
      or page#>>'{finance,start}' is distinct from date_trunc('month',today_::timestamp)::date::text
      or page#>>'{finance,end}' is distinct from today_::text
      or (page#>'{finance,totals}' @> '[{"currency":"USD","income":"12.34","sales":1}]') is not true
      or jsonb_array_length(page#>'{finance,audit}') is distinct from (case when tab='Analytics' then 1 else 0 end)
      or page->'finance' is distinct from public.staff_finance_report(null,null,'','',0,tab='Analytics')
      then raise exception 'First page, UTC defaults or compatibility failed for %',tab; end if;
  end loop;
  if public.staff_navigation('Dashboard',0,true) ? 'finance' or public.staff_navigation('Finance',50,true) ? 'finance'
    then raise exception 'Finance data returned on an unrelated section or subsequent invoice page'; end if;

  for arg in select * from (values
    (d2,d1,'','',0,true),(null,d1,'','',0,true),(d1,null,'','',0,true),(d1,d1+366,'','',0,true),
    (d1,d2,'Trial','',0,true),(d1,d2,'','XYZ',0,true),(d1,d2,'','',1,true),(d1,d2,'','',-50,true),
    (d1,d2,'','',50,false),(d1,d2,'','',0,null),(d1,d2,'','',null,true)
  ) t(a,b,p,c,n,detail) loop
    begin
      perform public.staff_finance_report(arg.a,arg.b,arg.p,arg.c,arg.n,arg.detail);
      raise exception 'Invalid report filter accepted: %',arg;
    exception when invalid_parameter_value then null; end;
  end loop;
end $$;

-- A dual customer with a verified Finance role gets totals only. MFA still
-- applies to the reporting endpoint before ordinary customer admission.
select pg_temp.finance_actor(2,'aal2');
select public.check_app_request();
do $$
declare summary jsonb;
begin
  summary:=public.staff_finance_report('2024-02-28','2024-02-29','','',0,false);
  if (summary @> '{"role":"Finance","totals":[{"currency":"KWD","sales":53}],"audit_total":0}') is not true
    or summary->'audit' is distinct from '[]'::jsonb or summary->'trend' is distinct from '[]'::jsonb
    or summary->'breakdown' is distinct from '[]'::jsonb
    or public.staff_navigation('Finance',0,true)#>>'{finance,role}' is distinct from 'Finance'
    or public.staff_navigation('Analytics',0,true) ? 'finance'
    then raise exception 'Unexpected Finance staff access'; end if;
  begin
    perform public.staff_finance_report(null,null,'','',0,true);
    raise exception 'Finance staff could request Super Admin analytics';
  exception when insufficient_privilege then null; end;

  perform pg_temp.finance_actor(2);
  begin
    perform public.check_app_request();
    raise exception 'MFA gate skipped for dual customer';
  exception when sqlstate 'PT403' then null; end;
end $$;

select pg_temp.finance_actor(6);
select public.check_app_request();
select public.staff_finance_report(null,null,'','',0,false);
reset role;
delete from public.staff where user_id=pg_temp.finance_id(6);
set local role authenticated;
do $$
declare actor integer; detail boolean;
begin
  -- Revoked Finance, staff awaiting MFA, Support and the invoice owner.
  foreach actor in array array[6,2,3,4] loop
    perform pg_temp.finance_actor(actor);
    if public.staff_navigation('Finance',0,true) ? 'finance' or public.staff_navigation('Analytics',0,true) ? 'finance'
      then raise exception 'Unauthorized reporting through navigation for %',actor; end if;
    foreach detail in array array[false,true] loop
      begin
        perform public.staff_finance_report(null,null,'','',0,detail);
        raise exception 'Unauthorized direct report for %',actor;
      exception when insufficient_privilege then null; end;
    end loop;
  end loop;
end $$;
rollback;

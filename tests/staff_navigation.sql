-- Synthetic identities and fixtures in an isolated database. Roll back all writes.
begin;
-- Run the deferred signup trigger before these fixtures use the customer accounts and Personal workspaces.
set constraints all immediate;
set local timezone to 'Pacific/Auckland';
do $$
declare controls regprocedure := 'public.staff_navigation(text,integer,text)'::regprocedure;
begin
  if has_function_privilege('anon','public.staff_navigation(text,integer)','execute')
     or not has_function_privilege('authenticated','public.staff_navigation(text,integer)','execute')
     or (select prosecdef from pg_proc where oid='public.staff_navigation(text,integer)'::regprocedure) then
    raise exception 'Navigation must run with the authenticated caller privileges';
  end if;
  if has_function_privilege('anon',controls,'execute')
     or has_function_privilege('service_role',controls,'execute')
     or not has_function_privilege('authenticated',controls,'execute')
     or not exists(select from pg_proc where oid=controls and not prosecdef and provolatile='s'
       and pronargdefaults=0 and proargnames=array['p_tab','p_offset','p_country']) then
    raise exception 'Invalid staff controls signature, execution privileges or volatility';
  end if;
end $$;

create function pg_temp.check_hidden_controls(expected jsonb) returns void language plpgsql as $$
begin
  if public.staff_navigation('Plans',0,p_country=>null) is distinct from expected or
     public.staff_navigation('Payment Methods',0,p_country=>'ZW') is distinct from expected then
    raise exception 'Restricted staff controls returned more than the current role and customer flag';
  end if;
end $$;

insert into auth.users(id,email,raw_app_meta_data) values
  ('18000000-0000-4000-a000-000000000001','navigation-admin@example.invalid','{"staff_only":true}'),
  ('18000000-0000-4000-a000-000000000002','navigation-support@example.invalid','{}'),
  ('18000000-0000-4000-a000-000000000003','navigation-customer@example.invalid','{}');
insert into public.staff(user_id,role) values
  ('18000000-0000-4000-a000-000000000001','Super Admin'),
  ('18000000-0000-4000-a000-000000000002','Support');

-- Include ties across page boundaries and out-of-window rows that remain in queue totals.
insert into public.enquiries(name,email,country,topic,message,created_at)
select 'Navigation fixture','sender@example.invalid','NZ','Question '||n,'Synthetic test message',
       case n when 56 then now()-interval '40 days' when 57 then now()+interval '2 days'
              else (date_trunc('day',now() at time zone 'UTC') - interval '1 day') at time zone 'UTC' end
from generate_series(1,57) n;
insert into public.tickets(workspace_id,subject,message)
values ((select id from public.workspaces where owner_id='18000000-0000-4000-a000-000000000003' and kind='Personal'),
        'Navigation subject','Synthetic ticket message');
insert into public.prices(plan,cycle,currency,amount,active)
values ('Personal','Monthly','KWD',123.456,true),('Business','Annual','KWD',100,false)
on conflict(plan,cycle,currency) do update set amount=excluded.amount,active=excluded.active;
insert into public.invoices(id,user_id,price_id,plan,cycle,currency,amount,status,reference,proof_path,notes)
select '18000000-0000-4000-a000-000000000010','18000000-0000-4000-a000-000000000003',id,
       plan,cycle,currency,amount,'In review','Navigation reference','private/proof','Private invoice notes'
from public.prices where (plan,cycle,currency)=('Personal','Monthly','KWD');

set local role authenticated;
select set_config('request.jwt.claim.sub','18000000-0000-4000-a000-000000000001',true);
select set_config('request.path','/rpc/staff_navigation',true);
select public.check_app_request();
do $$
declare data jsonb; expected jsonb; page_offset integer; market text;
begin
  select jsonb_agg(to_jsonb(s) order by array_position(array['Free','Personal','Family','Business'],s.plan))
    into expected from (
      select c.plan,c.available,coalesce(bool_or(p.active),false) as priced
      from public.billing_catalog c left join public.prices p using(plan) group by c.plan,c.available
    ) s;
  foreach page_offset in array array[0,2147483647] loop
    data := public.staff_navigation(p_tab=>'Plans',p_offset=>page_offset,p_country=>null);
    if data-'plans' is distinct from public.staff_navigation('Plans',page_offset)
       or data->'plans' is distinct from expected or jsonb_array_length(data->'plans')<>4 then
      raise exception 'Plans controls changed the price page or missed catalogue-wide settings';
    end if;
  end loop;
  foreach market in array array['ZW','ZA'] loop
    data := public.staff_navigation('Payment Methods',0,p_country=>market);
    select jsonb_agg(item-'details'-'revision' order by ord) into expected
      from jsonb_array_elements(public.staff_payment_methods(market)) with ordinality m(item,ord);
    if data is distinct from jsonb_build_object('role','Super Admin','customer',false,
        'country',market,'methods',expected)
       or exists(select from jsonb_array_elements(data->'methods') m(item)
         where item-array['key','label','enabled','country']<>'{}'::jsonb
            or not item ?& array['key','label','enabled','country']) then
      raise exception 'Incorrect or overbroad payment controls for %',market;
    end if;
  end loop;
  begin perform public.staff_navigation('Payment Methods',0,p_country=>'XX');
    raise exception 'Unsupported payment country accepted';
  exception when invalid_parameter_value then null; end;
  begin perform public.staff_navigation('Payment Methods',50,p_country=>'ZW');
    raise exception 'Payment methods accepted a page offset';
  exception when invalid_parameter_value then null; end;
  begin perform public.staff_navigation('Plans',0,p_country=>'ZW');
    raise exception 'Plans accepted a payment country';
  exception when invalid_parameter_value then null; end;
  begin perform public.staff_navigation('Plans',-1,p_country=>null);
    raise exception 'Plans accepted a negative offset';
  exception when invalid_parameter_value then null; end;
  begin perform public.staff_navigation('Users',0,p_country=>null);
    raise exception 'Control endpoint accepted an unrelated tab';
  exception when invalid_parameter_value then null; end;
end $$;

-- Share one statement timestamp between fixture setup and the authenticated
-- read. Exercise UTC calendar boundaries in a non-UTC session, both endpoints
-- of the rolling window and each transition between four-hour slots.
reset role;
do $$
declare
  cutoff timestamptz := statement_timestamp();
  today_utc date := (cutoff at time zone 'UTC')::date;
  year_utc timestamp := date_trunc('year',cutoff at time zone 'UTC');
  overview jsonb; actual jsonb; days jsonb; months jsonb; hours jsonb;
begin
  insert into public.enquiries(name,email,country,topic,message,created_at)
  select 'Navigation boundaries','boundaries@example.invalid','NZ','Time window','Synthetic test message',ts
  from (
    select cutoff - n*interval '4 hours' as ts from generate_series(0,6) n
    union all select cutoff - interval '24 hours 1 microsecond'
    union all select cutoff + interval '1 microsecond'
    union all select (today_utc - 89)::timestamp at time zone 'UTC'
    union all select ((today_utc - 89)::timestamp - interval '1 microsecond') at time zone 'UTC'
    union all select year_utc at time zone 'UTC'
    union all select (year_utc - interval '1 microsecond') at time zone 'UTC'
  ) fixtures;

  set local role authenticated;
  overview := public.staff_navigation('Dashboard')->'overview';
  select value->'extended' into strict actual from jsonb_array_elements(overview->'services')
    where value->>'key'='enquiries';
  select jsonb_agg(to_jsonb(d) order by d.day) into days
    from (select (created_at at time zone 'UTC')::date as day,count(*) as count
          from public.enquiries where (created_at at time zone 'UTC')::date >= today_utc - 89
            and created_at <= cutoff group by 1) d;
  select jsonb_agg(to_jsonb(m) order by m.month) into months
    from (select date_trunc('month',created_at at time zone 'UTC')::date as month,count(*) as count
          from public.enquiries where (created_at at time zone 'UTC') >= year_utc
            and created_at <= cutoff group by 1) m;
  select jsonb_agg(to_jsonb(h) order by h.slot) into hours
    from (select slot,count(*) as count from generate_series(0,5) slot
          join public.enquiries on created_at >= cutoff - (6-slot)*interval '4 hours'
            and (created_at < cutoff - (5-slot)*interval '4 hours' or (slot=5 and created_at=cutoff))
          group by slot) h;
  if (overview->>'now')::timestamptz is distinct from cutoff or jsonb_array_length(hours) is distinct from 6
     or actual is distinct from jsonb_build_object('days',days,'months',months,'hours',hours) then
    raise exception 'Incorrect service period totals, boundaries or extra private fields';
  end if;
  if not exists(select from jsonb_array_elements(public.staff_navigation('Analytics')#>'{overview,services}')
      where value->>'key'='enquiries' and value->'extended'=actual) then
    raise exception 'Dashboard and Analytics disagree on activity';
  end if;
end $$;

do $$
declare first_page jsonb := public.staff_navigation('Enquiries'); next_page jsonb;
  data jsonb; service jsonb; overview jsonb; expected jsonb; total bigint;
  summary_time timestamptz; first_day timestamptz; tab text;
begin
  select count(*) into total from public.enquiries;
  if first_page->>'role' is distinct from 'Super Admin' or first_page->'customer' is distinct from 'false'::jsonb
     or (first_page->>'total')::bigint is distinct from total or jsonb_array_length(first_page->'rows')<>50 then
    raise exception 'Incorrect live assignment, exact count or page size';
  end if;
  if public.staff_navigation('Enquiries',-20) is distinct from first_page then raise exception 'Invalid offset handling'; end if;
  next_page := public.staff_navigation('Enquiries',50);
  select coalesce(jsonb_agg(x.id order by x.created_at desc,x.id desc),'[]') into expected
    from (select id,created_at from public.enquiries order by created_at desc,id desc offset 50 limit 50) x;
  if (select jsonb_agg(value->'id' order by ord) from jsonb_array_elements(next_page->'rows') with ordinality a(value,ord))
     is distinct from expected then raise exception 'Inconsistent pagination with tied timestamps'; end if;
  data := public.staff_navigation('Enquiries',2147483647);
  if data->'rows' is distinct from '[]'::jsonb or (data->>'total')::bigint is distinct from total then
    raise exception 'Out-of-range pagination lost the total';
  end if;

  foreach tab in array array['Workspaces','Users','Plans','Finance','Support'] loop
    data := public.staff_navigation(tab);
    if (data->>'total')::bigint < 1 or jsonb_array_length(data->'rows') < 1 then
      raise exception 'Missing Super Admin list for %',tab;
    end if;
  end loop;
  if (public.staff_navigation('Settings')->>'total')::bigint is distinct from (select count(*) from public.prices where active)
    then raise exception 'Published price count mismatch'; end if;

  overview := public.staff_navigation('Dashboard')->'overview';
  if jsonb_array_length(overview->'services') is distinct from 3 or overview->'workspaces' is distinct from 'null'::jsonb then
    raise exception 'Incorrect Super Admin dashboard scope';
  end if;
  summary_time := (overview->>'now')::timestamptz;
  first_day := (date_trunc('day',summary_time at time zone 'UTC')-interval '29 days') at time zone 'UTC';
  select value into strict service from jsonb_array_elements(overview->'services') where value->>'key'='enquiries';
  select jsonb_agg(to_jsonb(b) order by b.day) into expected
    from (select (created_at at time zone 'UTC')::date as day,count(*) as count from public.enquiries
          where created_at between first_day and summary_time group by 1) b;
  if service->'buckets' is distinct from expected or (service->>'count')::bigint is distinct from
    (select count(*) from public.enquiries where status='New') then raise exception 'Incorrect UTC activity or queue totals'; end if;
  select jsonb_agg(to_jsonb(r) order by r.created_at desc,r.id desc) into expected
    from (select id,created_at,topic as title from public.enquiries where created_at between first_day and summary_time
          order by created_at desc,id desc limit 5) r;
  if service->'recent' is distinct from expected then raise exception 'Incorrect recent activity or extra private fields'; end if;

  overview := public.staff_navigation('Analytics')->'overview';
  data := overview->'workspaces';
  if (data->>'total')::bigint is distinct from (select count(*) from public.platform_directory())
     or (data->>'customers')::bigint is distinct from (select count(*) from public.customer_access_directory())
     or (data->>'prices')::bigint is distinct from (select count(*) from public.prices where active)
     or jsonb_array_length(data->'mix') is distinct from 3
     or jsonb_array_length(data->'directory') is distinct from least(4,(data->>'total')::integer)
     or exists(select from jsonb_array_elements(data->'directory') where value ? 'email')
     or exists(select from jsonb_array_elements(overview->'services') where value->'recent'<>'[]'::jsonb) then
    raise exception 'Incorrect or overbroad analytics summary';
  end if;
  perform set_config('request.path','/workspaces',true);
  begin
    perform public.check_app_request();
    raise exception 'Staff-only account gained customer endpoint access';
  exception when sqlstate 'PT403' then null; end;
end $$;

-- This actor also has customer access. Its customer grants must never expand the staff section list.
select set_config('request.jwt.claim.sub','18000000-0000-4000-a000-000000000002',true);
select pg_temp.check_hidden_controls('{"role":"Support","customer":true}');
do $$
declare data jsonb; tab text;
begin
  data := public.staff_navigation('Dashboard');
  if data->>'role' is distinct from 'Support' or data->'customer' is distinct from 'true'::jsonb
     or (select array_agg(value->>'key' order by value->>'key') from jsonb_array_elements(data#>'{overview,services}'))
        is distinct from array['enquiries','tickets']
     or exists(select from jsonb_array_elements(data#>'{overview,services}')
       where (value->'extended' ?& array['hours','days','months']) is not true)
     then raise exception 'Incorrect Support dashboard'; end if;
  foreach tab in array array['Finance','Plans','Users','Workspaces','Settings','Analytics','invalid',null] loop
    if public.staff_navigation(tab) is distinct from '{"role":"Support","customer":true,"rows":[],"total":0}'::jsonb then
      raise exception 'Support saw restricted tab %',tab;
    end if;
  end loop;
  if (public.staff_navigation('Support')->>'total')::integer<1
     or (public.staff_navigation('Enquiries')->>'total')::integer<57 then raise exception 'Support missing its queues'; end if;
end $$;

-- Change the assignment on an existing session, then remove it without changing the JWT subject.
reset role;
update public.staff set role='Finance' where user_id='18000000-0000-4000-a000-000000000002';
set local role authenticated;
select pg_temp.check_hidden_controls('{"role":"Finance","customer":true}');
do $$
declare data jsonb; inv jsonb;
begin
  if public.staff_navigation('Support') is distinct from '{"role":"Finance","customer":true,"rows":[],"total":0}'::jsonb then
    raise exception 'Previous Support access survived role change'; end if;
  data := public.staff_navigation('Dashboard');
  if jsonb_array_length(data#>'{overview,services}') is distinct from 1
     or data#>>'{overview,services,0,key}' is distinct from 'invoices'
     or (data#>'{overview,services,0,extended}' ?& array['hours','days','months']) is not true
     then raise exception 'Incorrect Finance dashboard'; end if;
  select value into strict inv from jsonb_array_elements(public.staff_navigation('Finance')->'rows')
  where value->>'id'='18000000-0000-4000-a000-000000000010';
  if inv->'amount' is distinct from '"123.456"'::jsonb or inv->>'reference' is distinct from 'Navigation reference'
     or inv ?| array['proof_path','notes','user_id','reviewed_by','quote_snapshot']
     then raise exception 'Invoice summary lost decimal precision or returned private fields'; end if;
  if public.staff_navigation('Analytics') ? 'overview' then raise exception 'Finance read analytics'; end if;
end $$;

reset role;
delete from public.staff where user_id='18000000-0000-4000-a000-000000000002';
set local role authenticated;
select pg_temp.check_hidden_controls('{"role":null,"customer":true}');
do $$
declare tab text;
begin
  foreach tab in array array['Dashboard','Finance','Users','Enquiries','Plans','Support'] loop
    if public.staff_navigation(tab) is distinct from '{"role":null,"customer":true,"rows":[],"total":0}'::jsonb then
      raise exception 'Former staff account retained data on %',tab;
    end if;
  end loop;
end $$;
select set_config('request.jwt.claim.sub','18000000-0000-4000-a000-000000000003',true);
do $$
begin
  if not exists(select from public.invoices where id='18000000-0000-4000-a000-000000000010') then
    raise exception 'Missing customer-owned invoice fixture'; end if;
  if public.staff_navigation('Finance') is distinct from '{"role":null,"customer":true,"rows":[],"total":0}'::jsonb then
    raise exception 'Customer invoice access expanded into staff finance access'; end if;
end $$;

-- A verified factor must block even a previously permitted staff session.
reset role;
insert into auth.mfa_factors(user_id,id,factor_type,status,created_at,updated_at)
  values('18000000-0000-4000-a000-000000000001',gen_random_uuid(),'totp','verified',now(),now());
set local role authenticated;
select set_config('request.path','/rpc/staff_navigation',true);
select set_config('request.jwt.claim.sub','18000000-0000-4000-a000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"18000000-0000-4000-a000-000000000001","aal":"aal1"}',true);
select pg_temp.check_hidden_controls('{"role":null,"customer":false}');
do $$ begin
  if public.staff_navigation('Dashboard') ? 'overview' then raise exception 'Activity bypassed MFA'; end if;
  begin perform public.check_app_request(); raise exception 'Staff controls bypassed MFA';
  exception when sqlstate 'PT403' then null; end;
end $$;
select set_config('request.jwt.claims','{"sub":"18000000-0000-4000-a000-000000000001","aal":"aal2"}',true);
select public.check_app_request();
do $$ begin
  if (public.staff_navigation('Payment Methods',0,p_country=>'ZW') ? 'methods') is not true then
    raise exception 'Verified Super Admin lost payment access';
  end if;
end $$;
rollback;

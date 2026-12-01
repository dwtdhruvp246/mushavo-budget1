begin;
set constraints all immediate;
insert into auth.users(id,email,raw_app_meta_data,email_confirmed_at) values
  ('28000000-0000-4000-a000-000000000001','price-admin@example.invalid','{"staff_only":true}',now()),
  ('28000000-0000-4000-a000-000000000002','price-customer@example.invalid','{}',now());
insert into public.staff(user_id,role) values ('28000000-0000-4000-a000-000000000001','Super Admin');
insert into auth.mfa_factors(id,user_id,factor_type,status,created_at,updated_at) values
  ('28000000-0000-4000-a000-000000000010','28000000-0000-4000-a000-000000000001','totp','verified',now(),now());
insert into public.prices(id,plan,cycle,currency,amount,included_seats,monthly_seat_price,term_seat_price,payment_instructions,active) values
  ('28000000-0000-4000-a000-000000000011','Business','Annual','KWD',123.456,8,3.125,31.007,'Synthetic annual instructions',true),
  ('28000000-0000-4000-a000-000000000012','Business','Monthly','KWD',12.345,null,null,null,'Withdrawn',false);
update public.billing_catalog set title='Fixture business',features=array['Finance analytics','Fixture feature'],available=false
where plan='Business';

do $$ begin
  if has_function_privilege('anon','public.staff_price_detail(uuid)','EXECUTE') or
     not has_function_privilege('authenticated','public.staff_price_detail(uuid)','EXECUTE')
     then raise exception 'Unexpected price detail API privileges'; end if;
end $$;

set local role authenticated;
select set_config('request.path','/rpc/staff_price_detail',true);
select set_config('request.jwt.claims','{"sub":"28000000-0000-4000-a000-000000000001","aal":"aal1"}',true);
do $$ begin
  begin
    perform public.check_app_request();
    raise exception 'Verified staff session expected';
  exception when sqlstate 'PT403' then null;
  end;
  if public.staff_price_detail('28000000-0000-4000-a000-000000000011')->'record' is distinct from 'null'::jsonb
    then raise exception 'Unverified price detail returned data'; end if;
end $$;

select set_config('request.jwt.claims','{"sub":"28000000-0000-4000-a000-000000000001","aal":"aal2"}',true);
select public.check_app_request();
do $$
declare
  price_id constant uuid := '28000000-0000-4000-a000-000000000011';
  detail jsonb := public.staff_price_detail(price_id);
  hidden jsonb := public.staff_price_detail('28000000-0000-4000-a000-000000000012');
  missing jsonb := public.staff_price_detail('28000000-0000-4000-a000-000000000013');
begin
  if detail->>'role' is distinct from 'Super Admin' or detail->'customer' is distinct from 'false'::jsonb
    or detail#>'{record,amount}' is distinct from '"123.456"'::jsonb
    or detail#>'{record,monthly_seat_price}' is distinct from '"3.125"'::jsonb
    or detail#>'{record,term_seat_price}' is distinct from '"31.007"'::jsonb
    or detail#>>'{record,id}' is distinct from price_id::text
    or detail#>>'{record,currency}' is distinct from 'KWD' or detail#>>'{record,cycle}' is distinct from 'Annual'
    or detail#>>'{record,included_seats}' is distinct from '8'
    or detail#>>'{record,payment_instructions}' is distinct from 'Synthetic annual instructions'
    then raise exception 'Price detail did not preserve the published offer'; end if;
  if detail#>>'{catalog,title}' is distinct from 'Fixture business'
    or detail#>'{catalog,features}' is distinct from '["Finance analytics","Fixture feature"]'::jsonb
    or detail#>'{catalog,available}' is distinct from 'false'::jsonb
    or detail#>'{catalog,item_limit}' is distinct from 'null'::jsonb
    or detail#>>'{catalog,included_seats}' is distinct from '5' then raise exception 'Detail lost live plan terms'; end if;
  if hidden is distinct from missing or hidden->'record' is distinct from 'null'::jsonb
    or hidden->'catalog' is distinct from 'null'::jsonb then raise exception 'Unpublished price was disclosed'; end if;
end $$;

reset role;
update public.staff set role='Finance' where user_id='28000000-0000-4000-a000-000000000001';
set local role authenticated;
do $$
declare detail jsonb := public.staff_price_detail('28000000-0000-4000-a000-000000000011');
begin
  if detail->>'role' is distinct from 'Finance' or detail->'record' is distinct from 'null'::jsonb
    or detail->'catalog' is distinct from 'null'::jsonb then raise exception 'Previous role retained price detail'; end if;
end $$;
select set_config('request.jwt.claims','{"sub":"28000000-0000-4000-a000-000000000002","aal":"aal1"}',true);
do $$
declare detail jsonb := public.staff_price_detail('28000000-0000-4000-a000-000000000011');
begin
  if detail->'customer' is distinct from 'true'::jsonb or detail->'record' is distinct from 'null'::jsonb
    or detail->'catalog' is distinct from 'null'::jsonb then raise exception 'Customer obtained staff price detail'; end if;
end $$;
rollback;

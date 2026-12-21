-- Isolated fixtures only. Cover local midnight without changing the system clock.
begin;
set local timezone='UTC';
set local plpgsql.check_asserts=on;
set constraints all immediate;

do $$
declare
  fixture timestamptz := '2026-12-20 22:30:00+00';
  bad text;
begin
  assert not has_function_privilege('anon','mushavo_internal.payment_day(timestamptz)','execute');
  assert not has_function_privilege('authenticated','mushavo_internal.payment_day(timestamptz)','execute');
  assert not has_any_column_privilege('authenticated','public.payments','INSERT,UPDATE');
  perform set_config('request.headers','{}',true);
  assert mushavo_internal.payment_day(fixture)=date '2026-12-20';
  foreach bad in array array['unknown','mushavo-budget/1 tz=Africa/Nowhere','mushavo-budget/1 tz=UTC-13',
    'mushavo-budget/1 tz=+14:00','mushavo-budget/1 tz=Africa/Johannesburg extra'] loop
    perform set_config('request.headers',jsonb_build_object('x-client-info',bad)::text,true);
    assert mushavo_internal.payment_day(fixture)=date '2026-12-20';
  end loop;
  perform set_config('request.headers','{"x-client-info":"mushavo-budget/1 tz=Africa/Johannesburg"}',true);
  assert mushavo_internal.payment_day('2026-12-20 21:59:59+00')=date '2026-12-20';
  assert mushavo_internal.payment_day('2026-12-20 22:00:00+00')=date '2026-12-21';
  assert mushavo_internal.payment_day(fixture)=date '2026-12-21';
  assert mushavo_internal.payment_day('2026-12-21 00:00:00+00')=date '2026-12-21';
  assert mushavo_internal.payment_day('2026-12-31 22:00:00+00')=date '2027-01-01';
  perform set_config('request.headers','{"x-client-info":"mushavo-budget/1 tz=America/Los_Angeles"}',true);
  assert mushavo_internal.payment_day('2024-03-01 06:00:00+00')=date '2024-02-29';
  assert mushavo_internal.payment_day('2026-07-01 07:00:00+00')=date '2026-07-01';
  assert current_setting('TimeZone')='UTC';
end $$;

insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data) values
  ('66000000-0000-4000-8000-000000000001','payment-day@example.invalid',now(),'{"currency":"USD"}');
insert into public.prices(id,plan,cycle,currency,amount) values
  ('66000000-0000-4000-8000-000000000002','Personal','Monthly','USD',9.50);

-- These two zones are 25 hours apart. The valid payment day will always be
-- later than the session date, regardless of what hour the test runs.
set local timezone='Pacific/Pago_Pago';
set local role authenticated;
select set_config('request.jwt.claim.sub','66000000-0000-4000-8000-000000000001',true);
select set_config('request.headers','{"x-client-info":"mushavo-budget/1 tz=Pacific/Kiritimati"}',true);
do $$
declare
  local_day date := (statement_timestamp() at time zone 'Pacific/Kiritimati')::date;
  home uuid; bill uuid:=gen_random_uuid(); first_paid uuid:=gen_random_uuid(); purchase uuid:=gen_random_uuid();
  wallet uuid:=gen_random_uuid(); cash_out uuid:=gen_random_uuid();
begin
  assert local_day>current_date;
  select id into strict home from public.workspaces where kind='Personal' and owner_id=auth.uid();
  perform public.save_dashboard_schedule(bill,false,home,'Water',20,'USD','Utilities',null,'Once-off',1,local_day,1,'');
  begin
    perform public.record_payment(first_paid,bill,local_day,local_day+1,4,'Cash','Future');
    raise exception using errcode='XX000',message='Accepted a future payment';
  exception when raise_exception then if sqlerrm not like '%paid date%' then raise; end if; end;
  perform public.record_payment(first_paid,bill,local_day,local_day,4,'Cash','Original');
  perform public.edit_personal_payment(first_paid,0,gen_random_uuid(),5,local_day,'Cash','Corrected',null,null,null);
  perform public.record_purchase(purchase,home,'Snacks',3,'USD','Other',local_day,'Cash','Test',null,null);
  perform public.create_cashbook_account(wallet,home,'Wallet','Cash','USD',100,local_day-3);
  for i in 1..2 loop
    perform public.post_cashbook_payment(cash_out,wallet,home,bill,local_day,0,null,15,local_day,
      'Cash',null,null,null,null,15);
  end loop;
  assert (select count(*)=2 and sum(amount)=20 from public.payments where bill_id=bill and paid_date=local_day);
  assert (select paid_date=local_day and amount=3 from public.payments where id=purchase);
  assert (select count(*)=1 and sum(amount)=-15 from public.movements where payment_id=cash_out and value_date=local_day);
  assert current_setting('TimeZone')='Pacific/Pago_Pago';
end $$;

set local timezone='UTC';
do $$
declare
  home uuid; invoice uuid:=gen_random_uuid(); price uuid:='66000000-0000-4000-8000-000000000002';
  quote_value jsonb;
  east_day date:=(statement_timestamp() at time zone 'Pacific/Kiritimati')::date;
  west_day date:=(statement_timestamp() at time zone 'Pacific/Pago_Pago')::date;
begin
  select id into strict home from public.workspaces where kind='Personal' and owner_id=auth.uid();
  quote_value:=public.billing_quote(home,price,'renew',1,null,'ZA');
  perform set_config('request.headers','{"x-client-info":"mushavo-budget/1 tz=Pacific/Pago_Pago"}',true);
  begin
    perform public.billing_submit(invoice,home,price,'renew',1,null,quote_value,'Other',west_day+1,'Fixture',null,null,'Test payer');
    raise exception using errcode='XX000',message='Accepted a future subscription payment';
  exception when raise_exception then if sqlerrm not like '%valid date%' then raise; end if; end;
  perform set_config('request.headers','{"x-client-info":"mushavo-budget/1 tz=Pacific/Kiritimati"}',true);
  for i in 1..2 loop
    perform public.billing_submit(invoice,home,price,'renew',1,null,quote_value,'Other',east_day,'Fixture',null,null,'Test payer');
  end loop;
  assert (select payment_date=east_day and status='In review' from public.invoices where id=invoice);
  assert current_setting('TimeZone')='UTC';
end $$;
rollback;

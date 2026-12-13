-- Isolate published and unpublished offers without affecting another suite.
begin;
set constraints all immediate;
update public.prices set active=false;
insert into public.prices(plan,cycle,currency,amount,included_seats,payment_instructions,active)
values ('Family','Annual','KWD',98765432101234.567,7,'',true)
on conflict(plan,cycle,currency) do update set amount=excluded.amount,included_seats=excluded.included_seats,
  payment_instructions=excluded.payment_instructions,active=true;
insert into public.prices(plan,cycle,currency,amount,active)
values ('Personal','Monthly','KWD',9.999,false)
on conflict(plan,cycle,currency) do update set active=false;
update public.billing_catalog set features=array['Member invitations'],included_seats=3 where plan='Family';
insert into auth.users(id,email) values ('19000000-0000-4000-8000-000000000001','plan-customer@example.invalid');

set local role anon;
do $$
declare snapshot jsonb:=public.public_plan_comparison(); family jsonb; price jsonb;
begin
  if has_table_privilege('anon','public.billing_catalog','select')
     or has_any_column_privilege('anon','public.billing_catalog','update') then
    raise exception 'Public comparison expanded direct catalogue privileges';
  end if;
  if snapshot - 'plans' - 'prices' <> '{}'::jsonb or
     (select array_agg(p->>'plan' order by n) from jsonb_array_elements(snapshot->'plans') with ordinality el(p,n))
      is distinct from array['Free','Personal','Family','Business'] then
    raise exception 'Public comparison is missing plan tiers or contains extra top-level data';
  end if;
  if exists (select from jsonb_array_elements(snapshot->'plans') t(p)
       where (select array_agg(key order by key) from jsonb_object_keys(p) keys(key))
           is distinct from array['available','features','included_seats','item_limit','plan']) then
    raise exception 'Unexpected public plan fields';
  end if;
  family:=snapshot#>'{plans,2}';
  if family <> '{"plan":"Family","available":true,"features":["Member invitations"],"item_limit":null,"included_seats":3}'::jsonb then
    raise exception 'Public plan comparison did not reflect the current subscription catalogue';
  end if;
  if jsonb_array_length(snapshot->'prices') is distinct from 1 then raise exception 'Expected only the published offer'; end if;
  price:=snapshot#>'{prices,0}';
  if jsonb_typeof(price->'id') is distinct from 'string' or price - 'id' is distinct from
     '{"plan":"Family","cycle":"Annual","currency":"KWD","amount":"98765432101234.567","decimal_value":"98765432101234.567","included_seats":7}'::jsonb then
    raise exception 'Public offer lost precision, seats or returned internal fields';
  end if;
end $$;

reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub','19000000-0000-4000-8000-000000000001',true);
select set_config('request.path','/rpc/public_plan_comparison',true);
select public.check_app_request();
do $$
declare snapshot jsonb:=public.public_plan_comparison();
begin
  if snapshot#>'{plans,2,features}' is distinct from
     (select to_jsonb(features) from public.billing_catalog where plan='Family') or
     snapshot#>>'{prices,0,id}' is distinct from
     (select id::text from public.prices where active and (plan,cycle,currency)=('Family','Annual','KWD')) then
    raise exception 'Customer cannot see the same catalogue features and published offer ID';
  end if;
end $$;
rollback;

-- Controls 10–24, 36, 38–40, 51–52, 58–60, 79–80, 83–84, 90–92, 97, 113 and 119.
-- Two actual invoices in the isolated database. Never use real payments.
begin;
set constraints all immediate;
set local timezone='UTC';
insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data) values
  ('67000000-0000-4000-a000-000000000001','upgrade@example.invalid',now(),'{}'),
  ('67000000-0000-4000-a000-000000000002','reviewer@example.invalid',now(),'{"staff_only":true}'),
  ('67000000-0000-4000-a000-000000000003','reporter@example.invalid',now(),'{"staff_only":true}');
insert into public.staff(user_id,role) values
  ('67000000-0000-4000-a000-000000000002','Finance'),
  ('67000000-0000-4000-a000-000000000003','Super Admin');
insert into public.prices(id,plan,cycle,currency,amount)
  values('67000000-0000-4000-a000-000000000010','Personal','Monthly','USD',12.50);

do $$
begin
  if has_table_privilege('authenticated','mushavo_internal.billing_history','SELECT')
    or has_schema_privilege('authenticated','mushavo_internal','USAGE')
    or has_function_privilege('anon','mushavo_internal.first_personal_sale(uuid)','execute') then
    raise exception 'Sale classification opened private history access';
  end if;
end $$;

set local role authenticated;
do $$
declare
  buyer uuid:='67000000-0000-4000-a000-000000000001';
  reviewer uuid:='67000000-0000-4000-a000-000000000002';
  admin_id uuid:='67000000-0000-4000-a000-000000000003';
  price uuid:='67000000-0000-4000-a000-000000000010';
  first_id uuid:=gen_random_uuid(); next_id uuid:=gen_random_uuid();
  home uuid; invoice_id uuid; q jsonb; report jsonb; summary jsonb;
begin
  perform set_config('request.jwt.claim.sub',buyer::text,true);
  select id into strict home from public.workspaces where owner_id=buyer and kind='Personal' and plan='Free';
  foreach invoice_id in array array[first_id,next_id] loop
    perform set_config('request.jwt.claim.sub',buyer::text,true);
    q:=public.billing_quote(home,price,'renew',1,null,'ZA');
    perform public.billing_submit(invoice_id,home,price,'renew',1,null,q,'Other',current_date,
      'Fixture '||invoice_id::text,null,null,'Fictional payer');
    perform set_config('request.jwt.claim.sub',reviewer::text,true);
    perform public.billing_review(invoice_id,true,null);
  end loop;
  if public.staff_invoice_detail(first_id)->>'purchase_type' is distinct from 'new'
    or public.staff_invoice_detail(next_id)->>'purchase_type' is distinct from 'renew' then
    raise exception 'Invoice details confused a Personal upgrade with a subsequent renewal';
  end if;
  summary:=public.staff_finance_report(current_date,current_date,'Personal','USD',0,false);
  if (summary @> '{"totals":[{"currency":"USD","sales":2}],"audit":[],"breakdown":[]}') is not true
    or (summary#>>'{totals,0,income}')::numeric is distinct from 25 then
    raise exception 'Unexpected Finance dashboard amount or detail access';
  end if;
  perform set_config('request.jwt.claim.sub',admin_id::text,true);
  report:=public.staff_finance_report(current_date,current_date,'Personal','USD',0,true);
  if report->'totals' is distinct from summary->'totals'
    or report->>'audit_total' is distinct from '2'
    or jsonb_array_length(report->'breakdown') is distinct from 2
    or (report->'breakdown' @> '[{"purchase_type":"new","sales":1},{"purchase_type":"renew","sales":1}]') is not true
    or exists(select from jsonb_array_elements(report->'breakdown') b where (b->>'income')::numeric is distinct from 12.50)
    or (report->'audit' @> jsonb_build_array(
      jsonb_build_object('id',first_id,'purchase_type','new'),
      jsonb_build_object('id',next_id,'purchase_type','renew'))) is not true then
    raise exception 'Personal sale breakdown and invoice audit must reconcile to Finance';
  end if;
  if (select count(*) from public.invoices where workspace_id=home and purchase_type='renew'
      and status='Approved' and amount=12.50 and receipt is not null)<>2 then
    raise exception 'Reporting must preserve the original invoice actions, receipts and amounts';
  end if;
end $$;
rollback;

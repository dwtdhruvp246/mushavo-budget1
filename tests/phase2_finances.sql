-- Controls 10–24, 36, 38–40, 51–52, 58–60, 79–80, 83–84, 90–92, 97, 113, 119.
-- Disposable backend only. Existing companies, fictional annual prices, no gateway.
-- Refuse a mail-enabled target. Nothing in this test invokes a delivery worker.
begin;
set local timezone = 'UTC';
set local plpgsql.check_asserts = on;
set constraints all immediate;
do $$
begin
  if exists (select from mushavo_internal.notice_mail_config where enabled_at is not null)
     or exists (select from mushavo_internal.payment_mail_config where enabled_at is not null)
     or exists (select from mushavo_internal.subscription_mail_config where enabled_at is not null)
  then raise exception 'Run this fixture on the isolated backend with mail off.'; end if;
end $$;

create function pg_temp.p2_id(n int) returns uuid language sql immutable as $$
  select ('120f0000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
create function pg_temp.p2_actor(n int, assurance text default 'aal1') returns void language sql as $$
  select set_config('request.jwt.claim.sub',pg_temp.p2_id(n)::text,true);
  select set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.p2_id(n),
    'email','p2-finance-'||n||'@example.invalid','role','authenticated','aal',assurance)::text,true)
$$;

-- One Business owner, one employee, one Personal customer, two staff-only identities.
update public.billing_catalog set available=true where plan='Business' and not available;
insert into public.prices(id,plan,cycle,currency,amount,included_seats,term_seat_price)
  values(pg_temp.p2_id(10),'Business','Annual','USD',120,3,24);
insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data)
  select pg_temp.p2_id(n),'p2-finance-'||n||'@example.invalid',now(),
    case when n in (1,2) then '{"account_type":"business"}'::jsonb
         when n in (4,5) then '{"staff_only":true}'::jsonb else '{}'::jsonb end
  from generate_series(1,5) n;
insert into public.staff(user_id,role) values(pg_temp.p2_id(4),'Finance'),(pg_temp.p2_id(5),'Support');
insert into auth.mfa_factors(user_id,id,factor_type,status,created_at,updated_at)
  values(pg_temp.p2_id(4),pg_temp.p2_id(6),'totp','verified',now(),now());
insert into public.workspaces(id,owner_id,kind,plan,name,currency,billing_currency,billing_cycle,
    seats,term_started_at,paid_through,business_setup_complete)
  values(pg_temp.p2_id(20),pg_temp.p2_id(1),'Business','Business','North','USD','USD','Annual',
           3,now()-interval '335 days',now()+interval '30 days',true),
        (pg_temp.p2_id(21),pg_temp.p2_id(1),'Business','Business','South','USD','USD','Annual',
           5,now()-interval '182 days',now()+interval '182 days',true);
insert into public.members(workspace_id,user_id,role) values(pg_temp.p2_id(20),pg_temp.p2_id(2),'Member');
do $$
begin
  assert not exists (select from public.users where user_id in (pg_temp.p2_id(4),pg_temp.p2_id(5)));
  assert not exists (select from public.workspaces where kind='Personal'
    and owner_id in (pg_temp.p2_id(1),pg_temp.p2_id(2),pg_temp.p2_id(4),pg_temp.p2_id(5))),
    'Business or staff-only signup provisioned a Personal workspace';
end $$;

set local role authenticated;
do $$
declare
  north uuid:=pg_temp.p2_id(20); south uuid:=pg_temp.p2_id(21); price uuid:=pg_temp.p2_id(10);
  sale_n uuid:=pg_temp.p2_id(30); sale_s uuid:=pg_temp.p2_id(31);
  receipt jsonb:='{"title":"Fictional sale","amount":"47.25","currency":"USD","date":"2020-02-01",
                  "party":"Fixture customer","source":"Cash","category":"Sales"}';
  renewal uuid; extras uuid; r_id uuid; s_id uuid; r_quote jsonb; s_quote jsonb;
  summary jsonb; book jsonb;
begin
  perform pg_temp.p2_actor(1);
  assert public.member_role(north)='Owner' and public.member_role(south)='Owner';
  -- Identical sales in two companies are legitimate. A retry in one must be idempotent.
  perform public.business_record(north,sale_n,'Income received',receipt);
  perform public.business_record(north,sale_n,'Income received',receipt);
  perform public.business_record(south,sale_s,'Income received',receipt);
  book:=public.business_book(north);
  assert jsonb_array_length(book->'income')=1 and book#>>'{income,0,id}'=sale_n::text
    and (book#>>'{income,0,amount}')::numeric=47.25;
  book:=public.business_book(south);
  assert jsonb_array_length(book->'income')=1 and book#>>'{income,0,id}'=sale_s::text;
  assert jsonb_array_length(public.business_audit(north,'income/'||sale_n))=1;
  assert public.business_audit(south,'income/'||sale_n)='[]'::jsonb;

  -- Existing company checkout must work without a Personal workspace.
  renewal:=public.start_browser_checkout(north,price,'renew',4,null,'ZW');
  assert public.start_browser_checkout(north,price,'renew',4,null,'ZW')=renewal;
  r_id:=(public.read_browser_checkout(renewal)->>'request_id')::uuid;
  r_quote:=public.billing_quote(north,price,'renew',4,null,'ZW');
  assert (r_quote->>'amount')::numeric=144 and r_quote->>'workspace_id'=north::text;
  assert not exists(select from public.invoices where workspace_id in (north,south));

  -- A valid North quote cannot be applied to South even by their common owner.
  begin
    perform public.billing_submit(r_id,south,price,'renew',4,null,r_quote,'Other',current_date,
      'North reference',null,null,'North');
    raise exception using errcode='XX000',message='Wrong company accepted a renewal quote';
  exception when raise_exception then
    if sqlerrm<>'Refresh the changed quote' then raise; end if;
  end;
  for i in 1..2 loop
    perform public.billing_submit(r_id,north,price,'renew',4,null,r_quote,'Other',current_date,
      'North reference',null,null,'North');
  end loop;
  assert public.billing_summary(north) @> '{"has_pending":true,"seats":3}';
  assert public.billing_summary(south) @> '{"has_pending":false,"seats":5}';

  -- South may still buy two seats halfway through its own term while North awaits review.
  extras:=public.start_browser_checkout(south,price,'seats',2,null,'ZW');
  s_id:=(public.read_browser_checkout(extras)->>'request_id')::uuid;
  s_quote:=public.billing_quote(south,price,'seats',2,null,'ZW');
  assert s_id<>r_id and (s_quote->>'amount')::numeric=24 and s_quote->>'workspace_id'=south::text;
  perform public.billing_submit(s_id,south,price,'seats',2,null,s_quote,'Other',current_date,
    'South reference',null,null,'South');
  assert (select count(*)=2 from public.invoices where workspace_id in (north,south) and status='In review');
  assert public.billing_summary(south) @> '{"has_pending":true,"seats":5}';
  begin
    perform public.billing_review(r_id,true,null);
    raise exception using errcode='XX000',message='Customer approved a subscription';
  exception when insufficient_privilege then null; end;

  perform pg_temp.p2_actor(2);
  assert public.member_role(north)='Member' and public.member_role(south) is null;
  assert public.business_book(north)->'income'='[]'::jsonb and public.business_book(south) is null;
  assert public.business_audit(north)='[]'::jsonb and public.business_audit(south)='[]'::jsonb;
  assert not exists(select from public.business_income where workspace_id in (north,south));
  assert not exists(select from public.invoices where id in (r_id,s_id));
  begin
    perform public.business_record(north,pg_temp.p2_id(32),'Income received',receipt);
    raise exception using errcode='XX000',message='Member posted private income';
  exception when raise_exception then
    if sqlerrm<>'Company finance access is required.' then raise; end if;
  end;
  begin
    perform public.billing_summary(south);
    raise exception using errcode='XX000',message='North employee saw South billing';
  exception when no_data_found or insufficient_privilege then null; end;
  begin
    perform public.start_browser_checkout(north,price,'renew',4,null,'ZW');
    raise exception using errcode='XX000',message='Employee opened owner checkout';
  exception when insufficient_privilege then null; end;
  begin
    perform public.read_browser_checkout(renewal);
    raise exception using errcode='XX000',message='Employee read owner checkout';
  exception when insufficient_privilege then null; end;
  begin
    perform public.billing_submit(r_id,north,price,'renew',4,null,r_quote,'Other',current_date,
      'North reference',null,null,'North');
    raise exception using errcode='XX000',message='Employee replayed owner payment';
  exception when insufficient_privilege then null; end;

  perform pg_temp.p2_actor(3);
  assert exists(select from public.workspaces where owner_id=auth.uid() and kind='Personal' and plan='Free');
  assert not exists(select from public.workspaces where id in (north,south));
  assert public.business_book(north) is null and public.business_book(south) is null;
  assert not exists(select from public.invoices where id in (r_id,s_id));
  begin
    perform public.read_browser_checkout(extras);
    raise exception using errcode='XX000',message='Personal login read Business checkout';
  exception when insufficient_privilege then null; end;

  -- Staff review is a platform privilege. It grants neither a customer login nor a company seat.
  perform pg_temp.p2_actor(5);
  assert public.app_access() @> '{"staff_role":"Support","customer":false}';
  assert not exists(select from public.invoices where id in (r_id,s_id));
  begin
    perform public.billing_review(s_id,true,null);
    raise exception using errcode='XX000',message='Support approved a subscription';
  exception when insufficient_privilege then null; end;
  perform pg_temp.p2_actor(4);
  assert public.app_access() @> '{"staff_mfa_required":true,"customer":false}';
  assert not exists(select from public.invoices where id in (r_id,s_id));
  begin
    perform public.billing_review(s_id,true,null);
    raise exception using errcode='XX000',message='Finance approved before MFA';
  exception when insufficient_privilege then null; end;
  perform pg_temp.p2_actor(4,'aal2');
  assert public.app_access() @> '{"staff_role":"Finance","customer":false}';
  assert (select count(*)=2 from public.invoices where id in (r_id,s_id) and status='In review');
  assert public.business_book(north) is null and public.business_book(south) is null;
  assert not exists(select from public.business_income where workspace_id in (north,south));
  begin
    perform set_config('request.path','/rpc/business_book',true);
    perform public.check_app_request();
    raise exception using errcode='XX000',message='Staff-only account admitted to customer RPC';
  exception when sqlstate 'PT403' then null; end;
  begin
    perform public.read_browser_checkout(extras);
    raise exception using errcode='XX000',message='Finance read a customer checkout';
  exception when insufficient_privilege then null; end;
  perform set_config('request.path','/rpc/billing_review',true);
  perform public.check_app_request();
  perform public.billing_review(s_id,true,null);
  perform public.billing_review(s_id,true,null);

  perform pg_temp.p2_actor(1);
  assert public.read_browser_checkout(extras)->>'status'='Approved';
  assert public.read_browser_checkout(renewal)->>'status'='In review';
  summary:=public.billing_summary(south);
  assert summary @> '{"seats":7,"has_pending":false}' and (summary->>'paid_through')::timestamptz=now()+interval '182 days';
  assert jsonb_array_length(summary->'history')=1 and summary#>>'{history,0,invoice_id}'=s_id::text;
  assert public.billing_summary(north) @> '{"seats":3,"has_pending":true,"history":[]}';
  assert jsonb_array_length(public.billing_summary(north)->'history')=0;
  perform pg_temp.p2_actor(4,'aal2');
  perform public.billing_review(r_id,true,null);
  perform pg_temp.p2_actor(1);
  summary:=public.billing_summary(north);
  assert summary @> '{"seats":3,"next_seats":4,"has_pending":false}';
  assert (summary->>'next_seats_at')::timestamptz=now()+interval '30 days';
  assert (summary->>'paid_through')::timestamptz=now()+interval '30 days'+interval '1 year';
  assert jsonb_array_length(summary->'history')=1 and summary#>>'{history,0,invoice_id}'=r_id::text;
  assert public.read_browser_checkout(renewal)->>'status'='Approved';
  assert (select count(distinct i.receipt)=2 from public.invoices i
    where id in (r_id,s_id) and status='Approved' and reviewed_by=pg_temp.p2_id(4)
      and user_id=auth.uid() and source_workspace_id=workspace_id and currency='USD'
      and ((workspace_id=north and id=r_id and amount=144) or (workspace_id=south and id=s_id and amount=24)));
  perform pg_temp.p2_actor(2);
  assert public.billing_summary(north)->'history'='[]'::jsonb;
  assert not exists(select from public.invoices where id in (r_id,s_id));
end $$;
reset role;
rollback;

-- Controls 10–24, 36, 38–40, 51–52, 58–60, 83–84, 90–92, 97, 113 and 119.
-- All identities, orders and transfers in this test are fictional.
begin;
set constraints all immediate;
do $$
declare f regprocedure;
begin
  foreach f in array array[
    'public.start_browser_checkout(uuid,uuid,text,int,text,text,uuid)'::regprocedure,
    'public.read_browser_checkout(uuid)'::regprocedure,
    'mushavo_internal.start_browser_checkout(uuid,uuid,text,int,text,text,uuid)'::regprocedure,
    'mushavo_internal.read_browser_checkout(uuid)'::regprocedure
  ] loop
    assert has_function_privilege('authenticated',f,'execute');
    assert not has_function_privilege('anon',f,'execute');
    assert not has_function_privilege('service_role',f,'execute');
    assert (select prosecdef=(pronamespace='mushavo_internal'::regnamespace) from pg_proc where oid=f);
  end loop;
  assert (select relrowsecurity from pg_class where oid='mushavo_internal.browser_checkouts'::regclass);
  assert not has_table_privilege('authenticated','mushavo_internal.browser_checkouts','select,insert,update,delete');
  assert not has_table_privilege('anon','mushavo_internal.browser_checkouts','select,insert,update,delete');
  assert exists(select from cron.job where jobname='mushavo-checkout-cleanup' and active);
end $$;
create schema checkout_fixture;
grant usage on schema checkout_fixture to authenticated;
create function checkout_fixture.id(n int) returns uuid language sql immutable as $$
  select ('11900000-0000-4000-a000-'||lpad(n::text,12,'0'))::uuid;
$$;
create function checkout_fixture.actor(n int) returns void language sql as $$
  select set_config('request.jwt.claim.sub',checkout_fixture.id(n)::text,true);
$$;
create function checkout_fixture.deny_read(link uuid) returns void language plpgsql as $$
begin
  perform public.read_browser_checkout(link);
  raise exception using errcode='XX000',message='Checkout was exposed through a stale or unauthorised link';
exception when insufficient_privilege then null;
end $$;
grant execute on all functions in schema checkout_fixture to authenticated;
insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data)
  select checkout_fixture.id(n),'checkout-'||n||'@example.invalid',now(),
    case when n=3 then '{"staff_only":true}'::jsonb else '{}'::jsonb end
  from generate_series(1,3) n;
insert into public.staff(user_id,role) values(checkout_fixture.id(3),'Finance');
insert into public.prices(id,plan,cycle,currency,amount,included_seats,monthly_seat_price,term_seat_price) values
  (checkout_fixture.id(11),'Personal','Monthly','USD',12.50,1,null,null),
  (checkout_fixture.id(12),'Family','Annual','USD',120,2,5,null),
  (checkout_fixture.id(13),'Business','Monthly','KWD',10.005,1,null,20.005);
update public.billing_catalog set available=true where plan='Business';
insert into public.workspaces(id,owner_id,kind,plan,name,billing_currency,billing_cycle,seats,term_started_at,paid_through)
  values(checkout_fixture.id(20),checkout_fixture.id(1),'Family','Family','Sample household',
    'USD','Annual',3,now()-interval '1 year'+interval '1 day',now()+interval '1 day'),
    (checkout_fixture.id(21),checkout_fixture.id(1),'Business','Business','Sample shop',
    'KWD','Monthly',3,now()-interval '10 days',now()+interval '10 days');
insert into public.members(workspace_id,user_id,role) values(checkout_fixture.id(20),checkout_fixture.id(2),'Viewer');

set local role authenticated;
select checkout_fixture.actor(1);
do $$
declare
  home uuid; family uuid:=checkout_fixture.id(20); shop uuid:=checkout_fixture.id(21);
  personal_price uuid:=checkout_fixture.id(11); family_price uuid:=checkout_fixture.id(12);
  company_price uuid:=checkout_fixture.id(13); link uuid; another uuid; req uuid;
  v jsonb; q jsonb;
begin
  select id into strict home from public.workspaces where owner_id=auth.uid() and kind='Personal';
  link:=public.start_browser_checkout(home,family_price,'new',4,'  New family  ','ZW');
  v:=public.read_browser_checkout(link);
  assert v->>'workspace_id'=home::text and v->>'name'='New family' and v->>'plan'='Family'
    and v->>'requested_seats'='4' and v->>'purchase_type'='new' and v->>'payment_country'='ZW';
  assert v->>'invoice_id' is null and v->>'status' is null and v->>'amount' is null;
  assert not (v ?| array['payment_methods','instructions','proof_path','reference','user_id']);
  assert (v->>'expires_at')::timestamptz=statement_timestamp()+interval '30 minutes';
  assert public.start_browser_checkout(home,family_price,'new',4,'New family','ZW')=link;
  assert public.start_browser_checkout(home,family_price,'new',3,'New family','ZW')<>link;
  begin
    perform public.start_browser_checkout(home,company_price,'new',2,'   ');
    raise exception using errcode='XX000',message='Missing workspace name accepted';
  exception when raise_exception then null; end;
  -- These are distinct HTTP requests. The stable read must see the
  -- completed write, not the previously captured statement snapshot.
  another:=public.start_browser_checkout(home,company_price,'new',2,'Sample business');
  v:=public.read_browser_checkout(another);
  assert v->>'name'='Sample business' and v->>'currency'='KWD' and v->>'cycle'='Monthly';
  another:=public.start_browser_checkout(shop,company_price,'seats',2,null);
  v:=public.read_browser_checkout(another);
  assert v->>'requested_seats'='2' and v->>'purchase_type'='seats';
  link:=public.start_browser_checkout(family,family_price,'seats',1,null);
  v:=public.read_browser_checkout(link);
  assert v->>'requested_seats'='1' and v->>'cycle'='Annual';
  another:=public.start_browser_checkout(family,family_price,'renew',4,null);
  assert public.read_browser_checkout(another)->>'requested_seats'='4';
  another:=public.start_browser_checkout(shop,company_price,'renew',3,null);
  assert public.read_browser_checkout(another)->>'plan'='Business';
  assert not exists(select from public.invoices),'Opening a checkout created a financial record';

  perform checkout_fixture.actor(2);
  perform checkout_fixture.deny_read(link);
  perform checkout_fixture.deny_read(gen_random_uuid());
  begin
    perform public.start_browser_checkout(family,family_price,'renew',4,null);
    raise exception using errcode='XX000',message='Family member purchased for the owner';
  exception when insufficient_privilege then null; end;
  perform checkout_fixture.actor(3);
  perform checkout_fixture.deny_read(link);
  perform checkout_fixture.actor(1);
  begin
    perform public.start_browser_checkout(home,personal_price,'renew',1,null,'ZZ');
    raise exception using errcode='XX000',message='Invalid payment country accepted';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.start_browser_checkout(shop,company_price,'seats',100,null);
    raise exception using errcode='XX000',message='Excess seats accepted';
  exception when raise_exception then null; end;

  -- Same-order retries, a second browser tab with a separate selection and
  -- the unchanged, staff-reviewed payment path.
  link:=public.start_browser_checkout(home,personal_price,'renew',1,null,'ZW');
  another:=public.start_browser_checkout(home,personal_price,'renew',1,null,'GB');
  assert link<>another;
  req:=(public.read_browser_checkout(link)->>'request_id')::uuid;
  assert req<>link;
  q:=public.billing_quote(home,personal_price,'renew',1,null,'ZW');
  for n in 1..2 loop
    perform public.billing_submit(req,home,personal_price,'renew',1,null,q,'Other',current_date,
      'Browser receipt',null,null,'Test payer');
  end loop;
  v:=public.read_browser_checkout(link);
  assert v->>'status'='In review' and v->>'invoice_id'=req::text and (v->>'amount')::numeric=12.50;
  assert (select count(*) from public.invoices)=1 and (select plan from public.workspaces where id=home)='Free';
  begin
    perform public.read_browser_checkout(another);
    raise exception using errcode='XX000',message='A second order could pay during manual review';
  exception when raise_exception then null; end;
  perform checkout_fixture.actor(3);
  perform public.billing_review(req,true,null);
  perform checkout_fixture.actor(1);
  assert public.read_browser_checkout(link)->>'status'='Approved';
  assert (select plan from public.workspaces where id=home)='Personal';
end $$;
reset role;

-- Use a pre-existing non-USD invoice. The link must reuse rather than
-- duplicate the legacy draft, even if opened on more than one device.
insert into public.invoices(id,user_id,price_id,plan,cycle,currency,amount,workspace_id,source_workspace_id,purchase_type,seats)
  values(checkout_fixture.id(31),checkout_fixture.id(1),checkout_fixture.id(13),'Business','Monthly',
    'KWD',10.005,checkout_fixture.id(21),checkout_fixture.id(21),'renew',3);
set local role authenticated;
select checkout_fixture.actor(1);
do $$
declare shop uuid:=checkout_fixture.id(21); draft uuid:=checkout_fixture.id(31); link uuid; v jsonb;
begin
  begin
    perform public.start_browser_checkout(checkout_fixture.id(20),p_invoice=>draft);
    raise exception using errcode='XX000',message='Draft opened in a different workspace';
  exception when insufficient_privilege then null; end;
  link:=public.start_browser_checkout(shop,p_invoice=>draft);
  assert link=public.start_browser_checkout(shop,p_invoice=>draft);
  v:=public.read_browser_checkout(link);
  assert v->>'status'='Awaiting payment' and v->>'invoice_id'=draft::text and (v->>'amount')::numeric=10.005;
  perform public.submit_invoice(draft,'Draft reference','Sample payer');
  assert public.read_browser_checkout(link)->>'status'='In review';
  assert (select count(*) from public.invoices where workspace_id=shop)=1;
end $$;
reset role;

do $$
declare link uuid; replacement uuid;
begin
  select id into strict link from mushavo_internal.browser_checkouts where workspace_id=checkout_fixture.id(20) and purchase_type='seats';
  update public.workspaces set suspended=true where id=checkout_fixture.id(20);
  perform checkout_fixture.deny_read(link);
  update public.workspaces set suspended=false where id=checkout_fixture.id(20);
  assert public.read_browser_checkout(link)->>'plan'='Family';
  update mushavo_internal.browser_checkouts set expires_at=statement_timestamp()+interval '2 minutes' where id=link;
  replacement:=public.start_browser_checkout(checkout_fixture.id(20),checkout_fixture.id(12),'seats',1,null);
  assert replacement<>link;
  assert public.read_browser_checkout(replacement)->>'request_id'=public.read_browser_checkout(link)->>'request_id';
  update mushavo_internal.browser_checkouts set expires_at=statement_timestamp() where id=link;
  perform checkout_fixture.deny_read(link);
  assert public.read_browser_checkout(replacement)->>'plan'='Family';
end $$;
rollback;

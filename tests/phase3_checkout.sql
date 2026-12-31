-- Controls 10–24, 36, 38–40, 51–52, 60, 79–80, 83–84, 90–92, 97, 113, 119.
-- Disposable PostgreSQL only. No real names, charges, proofs or deliveries.
begin;
set local timezone='UTC';
set local plpgsql.check_asserts=on;
set constraints all immediate;
do $$begin
  assert mushavo_internal.separated();
  assert not exists(select from mushavo_internal.payment_mail_config where enabled_at is not null);
  assert not exists(select from mushavo_internal.notice_mail_config where enabled_at is not null);
  assert not exists(select from mushavo_internal.subscription_mail_config where enabled_at is not null);
  assert not has_function_privilege('anon','public.business_orders()','execute');
  assert not has_function_privilege('anon','public.start_company_checkout(uuid,integer,text,text)','execute');
  assert not has_function_privilege('authenticated','mushavo_internal.company_buyer(uuid)','execute');
  assert not has_function_privilege('authenticated','mushavo_internal.billing_submit(uuid,uuid,uuid,text,integer,text,jsonb,text,date,text,text,text)','execute');
end $$;
create function pg_temp.co(n int) returns uuid language sql immutable as $$
  select ('122f0000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
create function pg_temp.signin(n int, assurance text default 'aal1') returns void language sql as $$
  select set_config('request.jwt.claim.sub',pg_temp.co(n)::text,true);
  select set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.co(n),'email','order-'||n||'@example.invalid',
    'role','authenticated','aal',assurance,'session_id',pg_temp.co(100+n))::text,true)
$$;
create function pg_temp.reject_order() returns void language plpgsql as $$
begin
  perform public.start_company_checkout(pg_temp.co(10),4,'Fictional company','ZW');
  raise exception using errcode='XX000',message='Ineligible customer opened checkout';
exception when insufficient_privilege then null;
end $$;
create function pg_temp.submit(ticket uuid, quote jsonb, payer text default 'Sample payer') returns uuid language sql as $$
  select public.billing_submit(ticket,null,(quote->>'price_id')::uuid,'new',(quote->>'seats')::int,
    quote->>'name',quote,'Other',current_date,'Example reference',null,null,payer)
$$;
update public.billing_catalog set available=true where plan='Business';
insert into public.prices(id,plan,cycle,currency,amount,included_seats,term_seat_price) values
  (pg_temp.co(10),'Business','Annual','USD',120,3,24),
  (pg_temp.co(11),'Business','Monthly','USD',20,3,4),
  (pg_temp.co(12),'Family','Annual','USD',55,3,null),
  (pg_temp.co(13),'Business','Annual','ZAR',1800,3,360);
insert into auth.users(id,email,email_confirmed_at,confirmation_sent_at,raw_app_meta_data,raw_user_meta_data)
  select pg_temp.co(n),'order-'||n||'@example.invalid',case when n<>6 then now() end,now()-interval '1 minute',
    case when n=4 then '{"staff_only":true}'::jsonb else '{"provider":"email"}'::jsonb end,
    case when n in (1,2,6) then '{"business_signup":"create"}'::jsonb when n=5 then '{"business_signup":"join"}'::jsonb else '{}'::jsonb end
    from generate_series(1,6)n;
insert into auth.sessions(id,user_id,created_at) select pg_temp.co(n+100),pg_temp.co(n),now() from generate_series(1,6)n;
insert into public.staff(user_id,role) values(pg_temp.co(4),'Finance');
insert into auth.mfa_factors(user_id,id,factor_type,status,created_at,updated_at)
  values(pg_temp.co(4),pg_temp.co(7),'totp','verified',now(),now());
insert into public.workspaces(id,owner_id,name,kind,plan,seats,paid_through,business_setup_complete)
  values(pg_temp.co(20),pg_temp.co(2),'Sample employer','Business','Business',6,now()+interval '1 year',true);
insert into public.members(workspace_id,user_id,role) values(pg_temp.co(20),pg_temp.co(5),'Member');
set local role authenticated;
select pg_temp.signin(2);
insert into public.invites(workspace_id,email,role) values(pg_temp.co(20),'order-1@example.invalid','Member');

-- Losing the session, letting the handoff expire, or suspending the buyer
-- must stop a new write. Discard test-only clock and account changes.
select pg_temp.signin(1);
select set_config('test.ticket',public.start_company_checkout(pg_temp.co(10),4,'Temporary','ZW')::text,true);
select set_config('test.request',public.read_browser_checkout(current_setting('test.ticket')::uuid)->>'request_id',true);
select set_config('test.quote',public.billing_quote(null,pg_temp.co(10),'new',4,'Temporary','ZW')::text,true);
reset role;
savepoint timeout_case;
update mushavo_internal.browser_checkouts set expires_at=now()-interval '1 minute' where id=current_setting('test.ticket')::uuid;
set local role authenticated;
do $$begin
  begin
    perform public.read_browser_checkout(current_setting('test.ticket')::uuid);
    raise exception using errcode='XX000',message='Expired handoff was readable';
  exception when insufficient_privilege then null; end;
  begin
    perform pg_temp.submit(current_setting('test.request')::uuid,current_setting('test.quote')::jsonb);
    raise exception using errcode='XX000',message='Expired handoff accepted a payment';
  exception when insufficient_privilege then null; end;
end $$;
rollback to savepoint timeout_case;
savepoint revoked_case;
delete from auth.sessions where id=pg_temp.co(101);
set local role authenticated;
do $$begin
  perform pg_temp.reject_order();
  begin
    perform public.business_orders();
    raise exception using errcode='XX000',message='Revoked buyer saw orders';
  exception when insufficient_privilege then null; end;
end $$;
rollback to savepoint revoked_case;
savepoint suspended_case;
set local role authenticated;
select pg_temp.submit(current_setting('test.request')::uuid,current_setting('test.quote')::jsonb);
reset role;
update auth.users set banned_until=now()+interval '1 day' where id=pg_temp.co(1);
set local role authenticated;
select pg_temp.signin(4,'aal2');
do $$begin
  begin
    perform public.billing_review(current_setting('test.request')::uuid,true,null);
    raise exception using errcode='XX000',message='Finance approved a banned buyer';
  exception when raise_exception then assert sqlerrm like 'Check the purchasing Business account%'; end;
end $$;
rollback to savepoint suspended_case;
set local role authenticated;
do $$
declare
  offer uuid:=pg_temp.co(10); handoff uuid; request uuid; q jsonb; h jsonb; f jsonb;
begin
  for n in 3..6 loop
    perform pg_temp.signin(n);
    perform pg_temp.reject_order();
  end loop;
  perform pg_temp.signin(1);
  assert public.business_orders()='[]'::jsonb;
  assert public.business_onboarding()#>>'{invitations,0,can_accept}'='true';
  for n in 11..12 loop
    begin
      perform public.start_company_checkout(pg_temp.co(n),4,'Unusable offer','ZW');
      raise exception using errcode='XX000',message='Wrong plan or cycle allowed';
    exception when invalid_parameter_value then null; end;
  end loop;
  begin
    perform public.start_company_checkout(offer,4,E'Bad\nName','ZW');
    raise exception using errcode='XX000',message='Control character accepted';
  exception when invalid_parameter_value then null; end;
  handoff:=public.start_company_checkout(offer,4,'  Fictional company  ',null);
  assert handoff=public.start_company_checkout(offer,4,'Fictional company',null);
  h:=public.read_browser_checkout(handoff);
  assert h @> '{"business_order":true,"workspace_id":null,"purchase_type":"new","name":"Fictional company","status":null}';
  assert h->>'buyer_id'=auth.uid()::text and (h#>>'{prices,0,amount}')::numeric=120;
  request:=(h->>'request_id')::uuid;
  q:=public.billing_quote(null,offer,'new',4,'Fictional company','ZW');
  assert q->>'buyer_id'=auth.uid()::text and (q->>'amount')::numeric=144;
  perform pg_temp.signin(2);
  begin
    perform public.read_browser_checkout(handoff);
    raise exception using errcode='XX000',message='A different buyer read the company handoff';
  exception when insufficient_privilege then null; end;
  begin
    perform pg_temp.submit(request,q);
    raise exception using errcode='XX000',message='A different buyer submitted payment';
  exception when insufficient_privilege then null; end;
  perform pg_temp.signin(1);
  for n in 1..2 loop
    assert public.request_payment_instructions(null,offer,'new',4,'Fictional company','ZW') @> '{"requested":true}';
  end loop;
  perform pg_temp.signin(4,'aal2');
  f:=public.staff_finance_navigation(0,'order-1@example.invalid','Requests','Business');
  assert f->>'payment_request_count'='1' and f#>>'{payment_requests,0,country}'='ZW';
  perform public.close_payment_request((f#>>'{payment_requests,0,id}')::uuid);
  perform pg_temp.signin(1);
  begin
    perform pg_temp.submit(pg_temp.co(90),q);
    raise exception using errcode='XX000',message='Missing handoff accepted';
  exception when insufficient_privilege then null; end;
  begin
    perform public.billing_submit(request,null,offer,'new',4,'Fictional company',q,'Other',current_date,'No payer',null,null);
    raise exception using errcode='XX000',message='Legacy writer accepted a detached order';
  exception when insufficient_privilege then null; end;
  begin
    perform pg_temp.submit(request,q||'{"amount":"1"}'::jsonb);
    raise exception using errcode='XX000',message='Modified amount accepted';
  exception when raise_exception then assert sqlerrm='Refresh the changed quote'; end;
  begin
    perform pg_temp.submit(request,q,' ');
    raise exception using errcode='XX000',message='Missing payer accepted';
  exception when raise_exception then assert sqlerrm like 'Enter the name%'; end;
  assert public.business_orders()='[]'::jsonb;
  for n in 1..2 loop assert pg_temp.submit(request,q)=request; end loop;
  assert public.read_browser_checkout(handoff)->>'status'='In review';
  assert jsonb_array_length(public.business_orders())=1;
  assert not (public.business_orders()->0 ?| array['proof_path','reference','payer_name','quote_snapshot']);
  assert not exists(select from public.workspaces where owner_id=auth.uid());
  assert public.business_onboarding()->>'can_create'='false';
  assert public.business_onboarding()#>>'{invitations,0,can_accept}'='false';
  begin
    perform public.accept_invite((public.business_onboarding()#>>'{invitations,0,id}')::uuid);
    raise exception using errcode='XX000',message='Employee joined during payment review';
  exception when insufficient_privilege then null; end;
  begin
    perform public.start_company_checkout(offer,5,'Next company','ZW');
    raise exception using errcode='XX000',message='Two simultaneous new orders';
  exception when raise_exception then assert sqlerrm='A new workspace payment awaits review'; end;
  perform pg_temp.signin(2);
  assert public.business_orders()='[]'::jsonb;
  perform pg_temp.signin(4);
  begin
    perform public.billing_review(request,true,null);
    raise exception using errcode='XX000',message='Finance bypassed MFA';
  exception when insufficient_privilege then null; end;
  perform pg_temp.signin(4,'aal2');
  perform public.billing_review(request,false,'Check the reference');
  perform pg_temp.signin(1);
  assert public.business_orders()#>>'{0,review_reason}'='Check the reference';
  assert public.read_browser_checkout(handoff)->>'status'='Declined';
  assert public.business_onboarding()#>>'{invitations,0,can_accept}'='true';
  assert not exists(select from public.workspaces where owner_id=auth.uid());
  for n in 1..2 loop
    if n=2 then offer:=pg_temp.co(13); end if;
    handoff:=public.start_company_checkout(offer,4,'Company '||n,'ZW');
    request:=(public.read_browser_checkout(handoff)->>'request_id')::uuid;
    q:=public.billing_quote(null,offer,'new',4,'Company '||n,'ZW');
    assert pg_temp.submit(request,q)=request;
    perform pg_temp.signin(4,'aal2');
    perform public.billing_review(request,true,null);
    perform public.billing_review(request,true,null);
    perform pg_temp.signin(1);
    assert pg_temp.submit(request,q)=request;
    assert public.read_browser_checkout(handoff)->>'status'='Approved';
    assert (select count(*)=n from public.workspaces where owner_id=auth.uid() and kind='Business' and seats=4);
    assert exists(select from public.workspaces where owner_id=auth.uid() and name='Company '||n
      and currency=q->>'currency' and billing_currency=currency and billing_cycle='Annual');
    assert not exists(select from public.workspaces where owner_id=auth.uid() and kind='Personal');
  end loop;
  assert jsonb_array_length(public.business_orders())=3;
end $$;
reset role;
do $$begin
  assert (select count(distinct receipt)=2 and sum(amount) filter(where currency='USD')=144
    and sum(amount) filter(where currency='ZAR')=2160 from public.invoices where user_id=pg_temp.co(1) and status='Approved');
  assert (select count(*)=2 from mushavo_internal.billing_history b join public.workspaces w on w.id=b.workspace_id
    where w.owner_id=pg_temp.co(1));
  assert not exists(select from public.members where user_id=pg_temp.co(1));
end $$;
rollback;

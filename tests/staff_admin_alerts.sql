-- Disposable PostgreSQL fixtures only. No network or mail provider.
begin;
set constraints all immediate;
set local timezone='Pacific/Auckland';
do $$
declare
  admin uuid := gen_random_uuid(); finance uuid := gen_random_uuid(); support uuid := gen_random_uuid();
  buyer uuid := gen_random_uuid(); other uuid := gen_random_uuid(); buyer_workspace uuid;
  price_id1 uuid := gen_random_uuid(); price_id2 uuid := gen_random_uuid(); inv uuid := gen_random_uuid();
  pref uuid := gen_random_uuid();
  midnight timestamptz := date_trunc('day',now() at time zone 'UTC') at time zone 'UTC';
  sample_day timestamptz := midnight - interval '96 hours';
  sample_label text := to_char(sample_day at time zone 'UTC','YYYY-MM-DD');
  alerts jsonb; mail_version text; user_id1 uuid; r text; was_available boolean;
begin
  foreach r in array array['anon','authenticated','service_role'] loop
    if has_function_privilege(r,'mushavo_internal.staff_config_changed()','execute')
       or has_function_privilege(r,'mushavo_internal.staff_delivery_problem()','execute')
       or has_function_privilege(r,'mushavo_internal.publish_staff_digest()','execute')
       or has_table_privilege(r,'mushavo_internal.staff_delivery_totals','select,insert,update,delete')
       or has_table_privilege(r,'mushavo_internal.staff_digest_cursor','select,insert,update,delete')
       then raise exception 'Staff digest privileges are too broad for %',r; end if;
  end loop;
  insert into auth.users(id,email,created_at,raw_app_meta_data) values
    (admin,'admin-alerts@example.invalid',sample_day+interval '16 hours','{"staff_only":true}'),
    (finance,'finance-alerts@example.invalid',sample_day+interval '19 hours','{"staff_only":true}'),
    (support,'support-alerts@example.invalid',sample_day+interval '21 hours','{"staff_only":true}'),
    (buyer,'buyer-alerts@example.invalid',sample_day+interval '23 hours','{}'),
    (other,'other-alerts@example.invalid',sample_day+interval '2 hours','{}');
  select id into strict buyer_workspace from public.workspaces where owner_id=buyer and kind='Personal';
  insert into public.staff(user_id,role) values(admin,'Super Admin'),(finance,'Finance'),(support,'Finance');
  perform set_config('request.jwt.claim.sub',admin::text,true);
  update public.staff set role='Support' where user_id=support;
  insert into public.prices(plan,cycle,currency,amount) values('Business','Annual','KWD',20);
  delete from public.prices where (plan,cycle,currency)=('Business','Annual','KWD');
  insert into public.prices(id,plan,cycle,currency,amount)
    values(price_id1,'Personal','Monthly','KWD',1.111),(price_id2,'Family','Annual','ZAR',100.70);
  update public.prices set amount=2.222 where id=price_id1;
  update public.billing_catalog set available=not available where plan='Business';
  perform public.save_payment_method('cash','{"instructions":"Private test detail"}',true,0,'ZA');
  alerts:=public.staff_notifications('All',0)->'items';
  if (alerts @> '[{"kind":"role","meta":{"change":"changed","previous":"Finance","role":"Support"}},
                      {"kind":"method","meta":{"country":"ZA","method":"cash","enabled":true}},
                      {"kind":"price","meta":{"change":"changed","currency":"KWD"}},
                      {"kind":"price","meta":{"change":"removed","plan":"Business"}},
                      {"kind":"plan","meta":{"plan":"Business"}}]') is not true
     then raise exception 'Missing Super Admin configuration history'; end if;
  -- A repeated save, an identical price and a plan no-op produce no events.
  perform public.save_payment_method('cash','{"instructions":"Private test detail"}',true,0,'ZA');
  update public.staff set role=role where user_id=finance;
  update public.prices set amount=amount where id=price_id1;
  update public.billing_catalog set available=available where plan='Business';
  if alerts is distinct from public.staff_notifications('All',0)->'items' then
    raise exception 'No-op replayed an alert'; end if;

  insert into public.invoices(id,user_id,price_id,plan,cycle,currency,amount,status,reviewed_at,reference,purchase_type)
    values(inv,buyer,price_id1,'Personal','Monthly','KWD',1.111,'Approved',sample_day+interval '23 hours','Private reference','renew'),
      (gen_random_uuid(),buyer,price_id1,'Personal','Monthly','KWD',2.222,'Approved',sample_day+interval '10 hours',null,'renew'),
      (gen_random_uuid(),other,price_id2,'Family','Annual','ZAR',100.70,'Approved',sample_day+interval '20 hours',null,'new'),
      (gen_random_uuid(),other,price_id2,'Family','Annual','ZAR',0,'Approved',sample_day+interval '18 hours',null,'seats'),
      (gen_random_uuid(),other,price_id2,'Family','Annual','ZAR',50,'Declined',sample_day+interval '20 hours',null,'new'),
      (gen_random_uuid(),other,price_id2,'Family','Annual','ZAR',1.00,'Approved',midnight-interval '1 second',null,'renew'),
      (gen_random_uuid(),other,price_id2,'Family','Annual','ZAR',3.50,'Approved',midnight,null,'renew');
  insert into mushavo_internal.payment_mail(invoice_id,recipient,kind,state,provider_id)
    values(inv,admin,'review','failed','Private provider data'),(inv,finance,'review','sending',null);
  select a->>'version' into strict mail_version from jsonb_array_elements(public.staff_notifications('Unread',0)->'items') a
    where a->>'kind'='payment_mail';
  perform public.read_staff_notifications(mail_version);
  update mushavo_internal.payment_mail set state='unknown' where invoice_id=inv and recipient=finance;
  update mushavo_internal.payment_mail set state=state where invoice_id=inv;
  insert into mushavo_internal.subscription_mail(workspace_id,owner_id,kind,term_end,state)
    values(buyer_workspace,buyer,'one_day',now(),'failed');
  insert into public.reminder_preferences(id,workspace_id,recipient,timezone,local_time)
    values(pref,buyer_workspace,buyer,'UTC','08:00');
  insert into mushavo_internal.reminder_deliveries(preference,local_day,kind,state,code)
    values(pref,current_date,'verify','unknown','Private verification');
  alerts:=public.staff_notifications('All',0)->'items';
  if (alerts @> '[{"kind":"payment_mail","read":false,"meta":{"failed":1,"unknown":1}},
                      {"kind":"subscription_mail","meta":{"failed":1,"unknown":0}},
                      {"kind":"reminder_mail","meta":{"failed":0,"unknown":1}}]') is not true
    or (select count(*) from jsonb_array_elements(alerts) a where a->>'kind'='payment_mail')<>1
    or exists(select from mushavo_internal.payment_mail where invoice_id=inv and state not in ('failed','unknown'))
    then raise exception 'Expected grouped delivery incidents without resending'; end if;
  -- Catch up across multiple UTC days. Ignore the earlier customer, staff-only
  -- identities, the current day and no-charge/declined approvals.
  update mushavo_internal.staff_digest_cursor set since=sample_day+interval '6 hours';
  perform mushavo_internal.publish_staff_digest();
  alerts:=public.staff_notifications('All',0)->'items';
  if (alerts @> jsonb_build_array(jsonb_build_object('kind','signups','meta',
      jsonb_build_object('day',sample_label,'count',1)))) is not true
    or not exists(select from jsonb_array_elements(alerts) a where a->>'kind'='sales'
        and a#>>'{meta,day}'=to_char((midnight-interval '1 second') at time zone 'UTC','YYYY-MM-DD')
        and a#>>'{meta,currency}'='ZAR' and (a#>>'{meta,amount}')::numeric=1)
    or (select count(*) from jsonb_array_elements(alerts) a
        where a->>'kind'='sales' and a#>>'{meta,day}'=sample_label and
        jsonb_typeof(a#>'{meta,amount}')='string' and
        (a#>>'{meta,currency}',(a#>>'{meta,count}')::int,(a#>>'{meta,amount}')::numeric)
          in (('KWD',2,3.333),('ZAR',1,100.70)))<>2
    or exists(select from jsonb_array_elements(alerts) a where a->>'kind'='sales'
        and a#>>'{meta,day}'=to_char(midnight at time zone 'UTC','YYYY-MM-DD'))
    then raise exception 'Wrong UTC digest, precision, currency or count'; end if;
  if alerts::text ilike '%Private%' or alerts::text like '%@example.invalid%'
     or alerts::text like '%'||buyer::text||'%' or alerts::text like '%'||support::text||'%'
    then raise exception 'Staff preview contains private information'; end if;
  perform mushavo_internal.publish_staff_digest();
  if alerts is distinct from public.staff_notifications('All',0)->'items' then
    raise exception 'Repeated digest changed alerts'; end if;
  foreach user_id1 in array array[finance,support] loop
    perform set_config('request.jwt.claim.sub',user_id1::text,true);
    if exists(select from jsonb_array_elements(public.staff_notifications('All',0)->'items') a where
        a->>'kind' in ('role','price','plan','method','payment_mail','subscription_mail','reminder_mail','signups','sales'))
      then raise exception 'Super Admin event exposed to limited role'; end if;
  end loop;
  perform set_config('request.jwt.claim.sub',admin::text,true);
  delete from public.staff where user_id=support;
  if (public.staff_notifications('All',0)->'items' @> '[{"kind":"role","meta":{"change":"removed","role":"Support"}}]') is not true
    then raise exception 'Removed role omitted from change history'; end if;
  -- A failed alert write must not roll back a plan switch or an acknowledgement.
  select available into strict was_available from public.billing_catalog where plan='Business';
  alter table mushavo_internal.staff_alerts add constraint fixture_failure check(kind<>'plan') not valid;
  update public.billing_catalog set available=not available where plan='Business';
  if exists(select from public.billing_catalog where plan='Business' and available=was_available)
    then raise exception 'Plan switch was lost'; end if;
  alter table mushavo_internal.staff_delivery_totals add constraint fixture_failure check(false) not valid;
  insert into mushavo_internal.payment_mail(invoice_id,recipient,kind,state) values(inv,buyer,'purchase','failed');
  if not exists(select from mushavo_internal.payment_mail where invoice_id=inv and recipient=buyer and state='failed')
    then raise exception 'Delivery state was lost'; end if;
end $$;
rollback;

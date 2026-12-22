-- Disposable database only. Exercise the activation boundary, delivery leases
-- and access changes that can occur between submission and a dispatch tick.
begin;
set constraints all immediate;
set local timezone='UTC';
do $$
declare
  buyer uuid:=gen_random_uuid(); reviewer uuid:=gen_random_uuid(); other uuid:=gen_random_uuid();
  personal uuid; family uuid; price uuid:=gen_random_uuid(); family_price uuid:=gen_random_uuid();
  old_id uuid:=gen_random_uuid(); draft uuid:=gen_random_uuid(); inv uuid; token text;
  msg jsonb; orig jsonb; q jsonb; event text; deadline timestamptz;
begin
  if exists(select from mushavo_internal.payment_mail_config where enabled_at is not null)
    or has_table_privilege('authenticated','mushavo_internal.payment_mail','select')
    or has_table_privilege('service_role','mushavo_internal.payment_mail_config','update')
    or has_table_privilege('anon','mushavo_internal.payment_review_entry','select')
    or has_function_privilege('service_role','mushavo_internal.claim_subscription_mail(text)','execute')
    or has_function_privilege('authenticated','mushavo_internal.payment_mail_candidates(timestamptz)','execute')
    or has_function_privilege('anon','public.claim_subscription_mail(text)','execute')
    or has_function_privilege('authenticated','public.finish_subscription_mail(uuid,uuid,text,text)','execute')
    or not has_function_privilege('service_role','public.claim_subscription_mail(text)','execute')
    then raise exception 'Mail enabled or incorrectly exposed'; end if;
  select decrypted_secret into strict token from vault.decrypted_secrets where name='mushavo_reminder_cron_token';
  insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data) values
    (buyer,'buyer@example.invalid',now(),'{}'),
    (reviewer,'finance@example.invalid',now(),'{"staff_only":true}'),
    (other,'other@example.invalid',now(),'{"staff_only":true}');
  insert into public.staff(user_id,role) values(reviewer,'Finance'),(other,'Super Admin');
  select id into strict personal from public.workspaces where owner_id=buyer and kind='Personal';
  insert into public.prices(id,plan,cycle,currency,amount,included_seats,monthly_seat_price)
    values(price,'Personal','Monthly','USD',10.50,1,null),(family_price,'Family','Monthly','USD',24,2,3.50);
  insert into public.invoices(id,user_id,price_id,plan,cycle,currency,amount,status,created_at,workspace_id,source_workspace_id,purchase_type)
    values(old_id,buyer,price,'Personal','Monthly','USD',10.50,'In review',now()-interval '20 days',personal,personal,'renew'),
          (draft,buyer,family_price,'Family','Monthly','USD',24,'Awaiting payment',now()-interval '20 days',null,personal,'new');
  update public.invoices set status='Declined',reviewed_at=now()-interval '1 day' where id=old_id;
  update mushavo_internal.payment_mail_config set enabled_at=now() where singleton;
  update mushavo_internal.subscription_mail_config set enabled_at=now() where singleton;
  if mushavo_internal.enqueue_payment_mail() or exists(select from mushavo_internal.payment_review_entry)
    then raise exception 'Backfilled an earlier decision or sent on a draft'; end if;
  -- Regardless of the draft creation date, only submitting it triggers alerts.
  perform set_config('request.jwt.claim.sub',buyer::text,true);
  perform public.submit_invoice(draft,'Private reference','Private payer');
  perform public.submit_invoice(draft,'Private reference','Private payer');
  insert into public.staff(user_id,role) values(buyer,'Finance');
  perform mushavo_internal.enqueue_payment_mail();
  perform mushavo_internal.enqueue_payment_mail();
  if (select count(*) from mushavo_internal.payment_mail)<>1
     or not exists(select from mushavo_internal.payment_mail
       where recipient=reviewer and invoice_id=draft and kind='review' and state='waiting')
    then raise exception 'Expected one Finance email and none for the buyer or Super Admin'; end if;
  delete from public.staff where user_id=buyer;

  -- Promote a queued Finance reviewer before the worker claims the message.
  -- This also reproduces a waiting Super Admin email left by the old policy.
  update public.staff set role='Finance' where user_id=other;
  perform mushavo_internal.enqueue_payment_mail();
  if not exists(select from mushavo_internal.payment_mail
    where recipient=other and invoice_id=draft and kind='review' and state='waiting')
    then raise exception 'Missing Finance alert before role change'; end if;
  update public.staff set role='Super Admin' where user_id=other;
  update auth.users set banned_until=now()+interval '1 day' where id=reviewer;
  if public.claim_subscription_mail(token) is not null then raise exception 'Super Admin or banned reviewer notified'; end if;
  update auth.users set banned_until=null where id=reviewer;
  update public.staff set role='Support' where user_id=reviewer;
  if public.claim_subscription_mail(token) is not null then raise exception 'Revoked staff still notified'; end if;
  update public.staff set role='Finance' where user_id=reviewer;
  perform mushavo_internal.enqueue_payment_mail();
  if not exists(select from mushavo_internal.payment_mail where recipient=other and invoice_id=draft
     and kind='review' and state='cancelled' and attempts=0 and lease is null)
    then raise exception 'Old Super Admin review was leased or left waiting'; end if;
  if not exists(select from mushavo_internal.staff_alerts where kind='invoice' and source=draft::text and state='action')
    then raise exception 'Email suppression hid the in-app payment alert'; end if;
  begin
    perform public.claim_subscription_mail('bad-token');
    raise exception 'Claimed payment mail without scheduler permission';
  exception when insufficient_privilege then null; end;
  msg:=public.claim_subscription_mail(token);
  if msg->>'kind' is distinct from 'review' or msg->>'to' is distinct from 'finance@example.invalid'
    or msg->>'invoice' is distinct from draft::text or msg ?| array['name','reference','workspace','amount','proof','review_reason']
    then raise exception 'Unsafe Finance payload'; end if;
  orig:=msg;
  perform public.finish_subscription_mail((msg->>'id')::uuid,gen_random_uuid(),'sent',null);
  if not exists(select from mushavo_internal.payment_mail where state='sending') then raise exception 'Stale lease accepted'; end if;
  perform public.finish_subscription_mail((msg->>'id')::uuid,(msg->>'lease')::uuid,'retry',null);
  if public.claim_subscription_mail(token) is not null then raise exception 'Retry ignored the queue delay'; end if;
  update mushavo_internal.payment_mail set next_attempt=now();
  msg:=public.claim_subscription_mail(token);
  if msg->>'id' is distinct from orig->>'id' or msg->>'lease'=orig->>'lease' then raise exception 'Wrong retry lease'; end if;
  update mushavo_internal.payment_mail set leased_at=now()-interval '11 minutes';
  perform mushavo_internal.enqueue_payment_mail();
  if public.claim_subscription_mail(token) is not null or not exists(select from mushavo_internal.payment_mail where state='unknown')
    then raise exception 'Uncertain alert retried'; end if;
  perform set_config('request.jwt.claim.sub',reviewer::text,true);
  perform public.billing_review(draft,false,'Private decision');
  perform mushavo_internal.enqueue_payment_mail();
  update auth.users set email_confirmed_at=null where id=buyer;
  if public.claim_subscription_mail(token) is not null then raise exception 'Unconfirmed owner notified'; end if;
  update auth.users set email_confirmed_at=now() where id=buyer;
  msg:=public.claim_subscription_mail(token);
  if msg->>'kind' is distinct from 'declined' or msg->>'invoice' is distinct from draft::text
    or msg->>'workspace' is distinct from personal::text or msg->>'to' is distinct from 'buyer@example.invalid'
    or msg::text like '%Private%' then raise exception 'Decline leaked details or linked wrong workspace'; end if;
  perform public.finish_subscription_mail((msg->>'id')::uuid,(msg->>'lease')::uuid,'sent',null);

  -- Review before delivery must invalidate queued staff alerts. Each approved
  -- receipt goes to exactly one queue, even when the first upgrade uses renew.
  foreach event in array array['purchase','approved','new','places','free'] loop
    inv:=gen_random_uuid();
    perform set_config('request.jwt.claim.sub',buyer::text,true);
    if event in ('purchase','approved') then
      q:=public.billing_quote(personal,price,'renew',1,null);
      perform public.billing_submit(inv,personal,price,'renew',1,null,q,'Cash',current_date,'Reference',null,null,'Payer');
    elsif event='new' then
      q:=public.billing_quote(personal,family_price,'new',2,'Household');
      perform public.billing_submit(inv,personal,family_price,'new',2,'Household',q,'Cash',current_date,'Reference',null,null,'Payer');
    else
      if event='free' then
        update public.workspaces set term_started_at=now()-interval '24 days',paid_through=now()+interval '2 days' where id=family;
      end if;
      select paid_through into deadline from public.workspaces where id=family;
      q:=public.billing_quote(family,family_price,'seats',1,null);
      if event='free' then
        perform public.billing_submit(inv,family,family_price,'seats',1,null,q,null,null,null,null,null,null);
      else
        perform public.billing_submit(inv,family,family_price,'seats',1,null,q,'Cash',current_date,'Reference',null,null,'Payer');
      end if;
    end if;
    perform mushavo_internal.enqueue_payment_mail();
    if exists(select from mushavo_internal.payment_mail where invoice_id=inv and recipient=other)
      then raise exception 'Super Admin received a review email for %',event; end if;
    perform set_config('request.jwt.claim.sub',reviewer::text,true);
    perform public.billing_review(inv,true,null);
    perform public.billing_review(inv,true,null);
    if public.claim_subscription_mail(token) is not null then raise exception 'Stale review alert'; end if;
    perform mushavo_internal.enqueue_subscription_mail();
    perform mushavo_internal.enqueue_payment_mail();
    if event='new' then select workspace_id into family from public.invoices where id=inv; end if;
    msg:=public.claim_subscription_mail(token);
    if event='free' then
      if msg is not null then raise exception 'Unpaid seat change produced a payment receipt'; end if;
    else
      if msg->>'kind' is distinct from (case when event='new' then 'purchase' else event end)
        or msg->>'receipt' is distinct from (select receipt::text from public.invoices where id=inv)
        or msg->>'to' is distinct from 'buyer@example.invalid'
        or (event='places' and ((msg->>'amount')::numeric<>1.75 or (msg->>'paid_through')::timestamptz<>deadline))
        then raise exception 'Incorrect % receipt',event; end if;
      perform public.finish_subscription_mail((msg->>'id')::uuid,(msg->>'lease')::uuid,'sent','fixture');
    end if;
    perform mushavo_internal.enqueue_subscription_mail();
    perform mushavo_internal.enqueue_payment_mail();
    if public.claim_subscription_mail(token) is not null then raise exception 'Duplicated customer notification'; end if;
  end loop;

  -- A failure in the private stamp must never roll back an invoice.
  alter table mushavo_internal.payment_review_entry add constraint fixture_failure check(false) not valid;
  inv:=gen_random_uuid();
  insert into public.invoices(id,user_id,price_id,plan,cycle,currency,amount,status,workspace_id,source_workspace_id,purchase_type)
    values(inv,buyer,price,'Personal','Monthly','USD',10.50,'In review',personal,personal,'renew');
  if not exists(select from public.invoices where id=inv and status='In review')
     or exists(select from mushavo_internal.payment_review_entry where invoice_id=inv)
     then raise exception 'Unexpected outcome while stamp unavailable'; end if;
end $$;
rollback;

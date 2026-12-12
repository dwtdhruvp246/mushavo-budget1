begin;
set constraints all immediate;
set local timezone='UTC';
do $$
declare
  owner_id_ uuid:=gen_random_uuid(); finance uuid:=gen_random_uuid();
  wid uuid:=gen_random_uuid(); personal uuid; price uuid:=gen_random_uuid();
  end_at timestamptz:='2032-03-30 15:30:00+00'; token text; msg jsonb; orig jsonb; actual jsonb;
  personal_price uuid:=gen_random_uuid(); inv uuid; q jsonb;
begin
  if has_function_privilege('anon','public.claim_subscription_mail(text)','execute')
    or has_function_privilege('authenticated','public.finish_subscription_mail(uuid,uuid,text,text)','execute')
    or has_function_privilege('authenticated','public.claim_subscription_mail(text)','execute')
    or has_table_privilege('service_role','mushavo_internal.subscription_mail','select')
    or has_table_privilege('authenticated','mushavo_internal.subscription_mail_config','update')
    then raise exception 'Unexpected delivery access'; end if;
  begin
    perform public.claim_subscription_mail('invalid');
    raise exception 'Missing scheduler authentication';
  exception when insufficient_privilege then null; end;
  select decrypted_secret into strict token from vault.decrypted_secrets where name='mushavo_reminder_cron_token';
  insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data) values
    (owner_id_,'renewals@example.invalid',now(),'{}'),(finance,'reviewer@example.invalid',now(),'{"staff_only":true}');
  insert into public.staff(user_id,role) values(finance,'Finance');
  select id into strict personal from public.workspaces where owner_id=owner_id_ and kind='Personal';
  insert into public.workspaces(id,owner_id,kind,plan,name,paid_through,seats,billing_cycle,billing_currency)
    values(wid,owner_id_,'Business','Business','Fixture',end_at,3,'Annual','KWD');
  insert into public.prices(id,plan,cycle,currency,amount,included_seats,term_seat_price)
    values(price,'Business','Annual','KWD',12.555,1,5.005),(personal_price,'Personal','Monthly','USD',10,1,null);
  insert into public.reminder_preferences(workspace_id,recipient,timezone,local_time)
    values(personal,owner_id_,'Europe/London','08:00');
  -- This term straddles a DST change. Opt-in status for ordinary bills is independent.
  if exists(select from mushavo_internal.subscription_candidates('2032-03-27 10:00+00')) then raise exception 'Mail enabled on install'; end if;
  update mushavo_internal.subscription_mail_config set enabled_at='2032-01-01';
  if exists(select from mushavo_internal.subscription_candidates('2032-03-27 08:59+00'))
    or not exists(select from mushavo_internal.subscription_candidates('2032-03-27 09:00+00') where kind='three_days')
    or exists(select from mushavo_internal.subscription_candidates('2032-03-28 12:00+00'))
    or not exists(select from mushavo_internal.subscription_candidates('2032-03-29 08:00+00') where kind='one_day')
    or exists(select from mushavo_internal.subscription_candidates(end_at-interval '1 second'))
    or not exists(select from mushavo_internal.subscription_candidates(end_at) where kind='expired')
    or exists(select from mushavo_internal.subscription_candidates(end_at+interval '24 hours'))
    then raise exception 'Unexpected reminder day, clock, or expiry boundary'; end if;

  update public.workspaces set paid_through=now()-interval '1 minute' where id=wid;
  update mushavo_internal.subscription_mail_config set enabled_at=now();
  if mushavo_internal.enqueue_subscription_mail() then raise exception 'Backfilled expiry before activation'; end if;
  update mushavo_internal.subscription_mail_config set enabled_at=now()-interval '2 minutes';
  perform mushavo_internal.enqueue_subscription_mail();
  update auth.users set email_confirmed_at=null where id=owner_id_;
  if public.claim_subscription_mail(token) is not null then raise exception 'Unconfirmed account'; end if;
  update auth.users set email_confirmed_at=now() where id=owner_id_;
  update public.workspaces set suspended=true where id=wid;
  if public.claim_subscription_mail(token) is not null then raise exception 'Suspended workspace'; end if;
  update public.workspaces set suspended=false where id=wid;
  perform set_config('request.jwt.claim.sub',owner_id_::text,true);
  actual:=public.billing_quote(wid,price,'renew',3,null);
  msg:=public.claim_subscription_mail(token);
  if msg->>'amount' is distinct from actual->>'amount' or msg->>'amount' is distinct from '22.565'
     or msg->>'kind' is distinct from 'expired' or msg->>'timezone' is distinct from 'Europe/London'
     or msg->>'to' is distinct from 'renewals@example.invalid' then raise exception 'Business quote mismatch'; end if;
  orig:=msg;
  perform public.finish_subscription_mail((msg->>'id')::uuid,gen_random_uuid(),'sent',null);
  if not exists(select from mushavo_internal.subscription_mail where state='sending') then raise exception 'Stale lease allowed'; end if;
  perform public.finish_subscription_mail((msg->>'id')::uuid,(msg->>'lease')::uuid,'retry',null);
  if public.claim_subscription_mail(token) is not null then raise exception 'Ignored retry delay'; end if;
  update mushavo_internal.subscription_mail set next_attempt=now();
  update public.prices set active=false where id=price;
  msg:=public.claim_subscription_mail(token);
  if msg->>'id' is distinct from orig->>'id' or msg->>'lease'=orig->>'lease' or msg->>'amount' is not null
     then raise exception 'Retry retained an obsolete price or lease'; end if;
  update mushavo_internal.subscription_mail set leased_at=now()-interval '11 minutes';
  perform mushavo_internal.enqueue_subscription_mail();
  if public.claim_subscription_mail(token) is not null or not exists(select from mushavo_internal.subscription_mail where state='unknown')
    then raise exception 'Ambiguous handoff must not be resent'; end if;
  -- First Personal upgrade and its first genuine renewal share the same RPC action.
  for n in 1..2 loop
    perform set_config('request.jwt.claim.sub',owner_id_::text,true);
    inv:=gen_random_uuid();
    q:=public.billing_quote(personal,personal_price,'renew',1,null);
    perform public.billing_submit(inv,personal,personal_price,'renew',1,null,q,'EFT',current_date,'Reference',null,null,'Fixture');
    perform set_config('request.jwt.claim.sub',finance::text,true);
    perform public.billing_review(inv,true,null);
    perform mushavo_internal.enqueue_subscription_mail();
    msg:=public.claim_subscription_mail(token);
    if n=1 and msg is not null then raise exception 'First upgrade triggered renewal'; end if;
    if n=2 and (msg->>'kind' is distinct from 'approved' or msg->>'receipt' is distinct from
          (select receipt::text from public.invoices where id=inv)) then raise exception 'Missing renewal receipt'; end if;
  end loop;
end $$;
rollback;

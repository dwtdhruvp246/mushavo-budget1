-- Same price, same method name, different destinations. No geolocation or
-- implicit country can choose a receiving account for the customer.
begin;
set constraints all immediate;
do $$
declare
  owner_id uuid:=gen_random_uuid(); admin uuid:=gen_random_uuid(); staff_id uuid:=gen_random_uuid();
  price uuid:=gen_random_uuid(); personal uuid; invoice uuid:=gen_random_uuid();
  zw jsonb; za jsonb; other jsonb; empty_quote jsonb; bad jsonb; bad_code text;
begin
  insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data) values
    (owner_id,'owner-country@example.invalid',now(),'{}'),
    (admin,'admin-country@example.invalid',now(),'{"staff_only":true}'),
    (staff_id,'reviewer-country@example.invalid',now(),'{"staff_only":true}');
  insert into public.staff(user_id,role) values(admin,'Super Admin'),(staff_id,'Finance');
  insert into public.prices(id,plan,cycle,currency,amount) values(price,'Personal','Monthly','USD',9.50);
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  select id into strict personal from public.workspaces where public.workspaces.owner_id=auth.uid() and kind='Personal';
  empty_quote:=public.billing_quote(personal,price,'renew',1,null);
  if empty_quote->'payment_country' is distinct from 'null'::jsonb or empty_quote->'payment_methods' is distinct from '[]'::jsonb then
    raise exception 'The quote must start without an assumed payment country'; end if;
  if to_regprocedure('public.staff_payment_methods()') is not null or to_regprocedure('public.save_payment_method(text,jsonb,boolean,integer)') is not null
    or to_regprocedure('public.billing_quote(uuid,uuid,text,int,text)') is not null then raise exception 'Old global RPC remains'; end if;
  perform set_config('request.jwt.claim.sub',admin::text,true);
  if jsonb_array_length(public.staff_payment_methods('ZW'))<>5 or jsonb_array_length(public.staff_payment_methods('ZA'))<>3 then
    raise exception 'Incorrect wallet availability'; end if;
  foreach bad_code in array array['ZZ','Z','zw','ZW ','USD','US,ZW',null] loop
    begin
      perform public.staff_payment_methods(bad_code);
      raise exception using errcode='XX000',message='Invalid country accepted';
    exception when invalid_parameter_value then null; end;
  end loop;
  begin
    perform public.save_payment_method('ecocash','{"name":"Example","number":"0000"}',true,0,'ZA');
    raise exception using errcode='XX000',message='Zimbabwe wallet available abroad';
  exception when invalid_parameter_value then null; end;
  perform public.save_payment_method('cash','{"instructions":"Harare test desk"}',true,0,'ZW');
  perform public.save_payment_method('cash','{"instructions":"Cape Town test desk"}',true,0,'ZA');
  perform public.save_payment_method('other','{"instructions":"Hidden draft"}',false,0,'ZA');
  if (select count(*) from mushavo_internal.payment_method_changes where key='cash' and revision=1 and changed_by=admin)<>2
    or public.staff_payment_methods('ZW')::text like '%Cape Town%' or public.staff_payment_methods('ZA')::text like '%Harare%'
    then raise exception 'Staff settings or revisions crossed borders'; end if;
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  zw:=public.billing_quote(personal,price,'renew',1,null,'ZW');
  za:=public.billing_quote(personal,price,'renew',1,null,'ZA');
  other:=public.billing_quote(personal,price,'renew',1,null,'GB');
  if za#>>'{payment_methods,0,details,instructions}' is distinct from 'Cape Town test desk' or za::text like '%Harare%'
     or za::text like '%Hidden draft%' or zw#>>'{payment_methods,0,details,instructions}' is distinct from 'Harare test desk'
     or zw::text like '%Cape Town%' or za->>'payment_country' is distinct from 'ZA' or zw#>>'{payment_methods,0,country}' is distinct from 'ZW'
     or other->'payment_methods' is distinct from '[]'::jsonb or other->>'payment_country' is distinct from 'GB'
     or (zw->>'amount')::numeric<>9.50 or za->>'amount'<>other->>'amount' then raise exception 'Wrong quote scoping or amount'; end if;
  if public.billing_quote(personal,price,'renew',1,null)->'payment_methods' is distinct from '[]'::jsonb
    or public.billing_summary(personal)->'payment_methods' is distinct from '[]'::jsonb then raise exception 'No-country lookup leaked methods'; end if;
  begin
    perform public.billing_quote(personal,price,'renew',1,null,'ZZ');
    raise exception using errcode='XX000',message='Unknown country accepted on quote';
  exception when invalid_parameter_value then null; end;
  foreach bad in array array[empty_quote,za-'payment_country',za||'{"payment_country":"ZW"}',other,zw||jsonb_build_object('payment_methods',za->'payment_methods')] loop
    begin
      perform public.billing_submit(invoice,personal,price,'renew',1,null,bad,'Cash',current_date,'Test reference',null,null,'Test payer');
      raise exception using errcode='XX000',message='Unselected, swapped or unoffered method accepted';
    exception when raise_exception or invalid_parameter_value then null; end;
  end loop;
  perform set_config('request.jwt.claim.sub',admin::text,true);
  perform public.save_payment_method('cash','{"instructions":"Harare test desk"}',false,1,'ZW');
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  begin
    perform public.billing_submit(invoice,personal,price,'renew',1,null,zw,'Cash',current_date,'Test reference',null,null,'Test payer');
    raise exception using errcode='XX000',message='Disabled local method accepted';
  exception when raise_exception then if sqlerrm not like 'Payment instructions changed%' then raise; end if; end;
  for i in 1..2 loop
    perform public.billing_submit(invoice,personal,price,'renew',1,null,za,'Cash',current_date,'Test reference',null,null,'Test payer');
  end loop;
  if not exists(select from public.invoices where id=invoice and quote_snapshot->>'payment_country'='ZA'
    and not (quote_snapshot ? 'payment_methods') and quote_snapshot::text not like '%desk%') then raise exception 'Invoice snapshot incorrect'; end if;
  perform set_config('request.jwt.claim.sub',staff_id::text,true);
  if public.staff_invoice_detail(invoice)->>'payment_country' is distinct from 'ZA' then raise exception 'Finance cannot see payment country'; end if;
  perform public.billing_review(invoice,false,'Test only');
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  perform public.billing_submit(gen_random_uuid(),personal,price,'renew',1,null,other,'Other',current_date,'Arranged earlier',null,null,'Test payer');
end $$;
rollback;

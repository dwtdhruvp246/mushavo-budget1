-- Fictional data only. Check both the direct RPC permissions and what the owner sees.
begin;
set constraints all immediate;
do $$
begin
  if has_table_privilege('authenticated','mushavo_internal.payment_methods','select')
     or has_table_privilege('service_role','mushavo_internal.payment_methods','update')
     or has_table_privilege('authenticated','mushavo_internal.payment_method_changes','select')
     or has_column_privilege('anon','public.prices','payment_instructions','select')
     or not has_column_privilege('anon','public.prices','amount','select')
     or has_function_privilege('anon','public.staff_payment_methods(text)','execute')
     or has_function_privilege('anon','public.save_payment_method(text,jsonb,boolean,integer,text)','execute')
     or has_function_privilege('anon','public.billing_quote(uuid,uuid,text,int,text,text)','execute')
     or has_function_privilege('authenticated','mushavo_internal.enabled_payment_methods(text,text)','execute')
    then raise exception 'Payment permissions differ from expected grants'; end if;
end $$;
insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data) values
  ('39000000-0000-4000-a000-000000000001','owner39@example.invalid',now(),'{}'),
  ('39000000-0000-4000-a000-000000000002','member39@example.invalid',now(),'{}'),
  ('39000000-0000-4000-a000-000000000003','finance39@example.invalid',now(),'{"staff_only":true}'),
  ('39000000-0000-4000-a000-000000000004','support39@example.invalid',now(),'{"staff_only":true}'),
  ('39000000-0000-4000-a000-000000000005','admin39@example.invalid',now(),'{"staff_only":true}');
insert into public.staff(user_id,role) values
  ('39000000-0000-4000-a000-000000000003','Finance'),
  ('39000000-0000-4000-a000-000000000004','Support'),
  ('39000000-0000-4000-a000-000000000005','Super Admin');
insert into auth.mfa_factors(user_id,id,factor_type,status,created_at,updated_at) values
  ('39000000-0000-4000-a000-000000000005',gen_random_uuid(),'totp','verified',now(),now());
insert into public.prices(id,plan,cycle,currency,amount,included_seats,monthly_seat_price) values
  ('39000000-0000-4000-a000-000000000011','Personal','Monthly','USD',10,1,null),
  ('39000000-0000-4000-a000-000000000012','Personal','Monthly','ZAR',125,1,null),
  ('39000000-0000-4000-a000-000000000013','Family','Annual','USD',120,2,5);
insert into public.workspaces(id,owner_id,kind,plan,name,billing_currency,billing_cycle,seats,term_started_at,paid_through)
  values('39000000-0000-4000-a000-000000000020','39000000-0000-4000-a000-000000000001',
    'Family','Family','Fixture','USD','Annual',2,now()-interval '1 year'+interval '1 day',now()+interval '1 day');
insert into public.members(workspace_id,user_id,role)
  values('39000000-0000-4000-a000-000000000020','39000000-0000-4000-a000-000000000002','Viewer');
do $$
begin
  begin
    update public.prices set payment_instructions='Do not expose this text';
    raise exception 'Legacy price instructions writable';
  exception when check_violation then null; end;
end $$;
set local role authenticated;
do $$
declare
  buyer uuid:='39000000-0000-4000-a000-000000000001';
  family uuid:='39000000-0000-4000-a000-000000000020';
  plan_id uuid:='39000000-0000-4000-a000-000000000011';
  family_price uuid:='39000000-0000-4000-a000-000000000013';
  admin jsonb:='{"sub":"39000000-0000-4000-a000-000000000005","aal":"aal2"}';
  eco jsonb:='{"name":"Fixture","number":"00000001"}';
  personal uuid; request_id uuid:=gen_random_uuid(); q jsonb; summary jsonb; method jsonb;
begin
  for i in 1..5 loop
    perform set_config('request.jwt.claims',jsonb_build_object('sub','39000000-0000-4000-a000-00000000000'||i,'aal','aal1')::text,true);
    begin
      perform public.staff_payment_methods('ZW');
      raise exception 'Unauthorised payment settings read for fixture %',i;
    exception when insufficient_privilege then null; end;
    begin
      perform public.save_payment_method('ecocash',eco,true,0,'ZW');
      raise exception 'Unauthorised payment settings write for fixture %',i;
    exception when insufficient_privilege then null; end;
  end loop;
  perform set_config('request.path','/rpc/save_payment_method',true);
  begin
    perform public.check_app_request();
    raise exception 'Unverified administrator passed the API gate';
  exception when sqlstate 'PT403' then null; end;
  perform set_config('request.jwt.claims',admin::text,true);
  perform public.check_app_request();
  summary:=public.staff_payment_methods('ZW');
  if jsonb_array_length(summary) is distinct from 5 or exists(select from jsonb_array_elements(summary) m
    where m->>'country' is distinct from 'ZW' or m->'details'<>'{}' or (m->>'revision')::int<>0 or (m->>'enabled')::boolean)
    then raise exception 'Unexpected initial setup'; end if;
  method:=public.save_payment_method('bank_transfer','{"bank":"Draft"}',false,0,'ZW');
  if method->>'country' is distinct from 'ZW' then raise exception 'Saved method missing country'; end if;
  foreach method in array array['{"bank":"Only one field"}','{"pin":"Fixture"}','{"account_name":42}',
    '{"bank":"Two\nlines","account_name":"Fixture","account_number":"001","branch":"Main"}']::jsonb[] loop
    begin
      perform public.save_payment_method('bank_transfer',method,true,1,'ZW');
      raise exception using errcode='XX000',message='Invalid details accepted';
    exception when raise_exception then null; end;
  end loop;
  perform public.save_payment_method('bank_transfer','{"bank":"Test Bank","account_name":"Fixture","account_number":"001234","branch":"Main"}',true,1,'ZW');
  perform public.save_payment_method('ecocash',eco,true,0,'ZW');
  perform public.save_payment_method('ecocash',eco,true,0,'ZW');
  begin
    perform public.save_payment_method('ecocash','{}',false,0,'ZW');
    raise exception 'Stale update replaced a newer destination';
  exception when serialization_failure then null; end;
  perform public.save_payment_method('innbucks','{"name":"Fixture","number":"00000002"}',true,0,'ZW');
  perform public.save_payment_method('cash','{"instructions":"  Test office  "}',true,0,'ZW');
  perform public.save_payment_method('other','{"instructions":"Fixture arrangements"}',true,0,'ZW');
  perform set_config('request.jwt.claims','{"sub":"39000000-0000-4000-a000-000000000002"}',true);
  if public.billing_summary(family) ?| array['payment_methods','payment_country_required'] then
    raise exception 'Methods exposed to member'; end if;
  begin
    perform public.billing_quote(family,family_price,'renew',2,null,'ZW');
    raise exception 'Member accessed owner quote';
  exception when no_data_found or insufficient_privilege then null; end;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',buyer)::text,true);
  select id into strict personal from public.workspaces where owner_id=buyer and kind='Personal';
  q:=public.billing_quote(personal,plan_id,'renew',1,null);
  if q->'payment_country' is distinct from 'null'::jsonb or q->'payment_methods' is distinct from '[]'::jsonb then
    raise exception 'A quote must withhold destinations until a payment country is selected'; end if;
  summary:=public.billing_summary(personal);
  if summary->'payment_methods' is distinct from '[]'::jsonb
    or summary->'payment_country_required' is distinct from 'true'::jsonb
    or summary::text like '%001234%' or summary::text like '%EcoCash%'
    then raise exception 'Owner summary must request a country without disclosing destinations'; end if;
  q:=public.billing_quote(family,family_price,'seats',1,null,'ZW');
  if (q->>'amount')::numeric<>0 or q->>'payment_country' is distinct from 'ZW' or q->'payment_methods' is distinct from '[]'::jsonb
    then raise exception 'No-charge seats must retain the country without destinations'; end if;
  q:=public.billing_quote(personal,'39000000-0000-4000-a000-000000000012','renew',1,null,'ZW');
  if q->>'payment_country' is distinct from 'ZW' or q->'payment_methods' is distinct from '[]'::jsonb
    then raise exception 'ZAR quote must retain the country without USD destinations'; end if;
  q:=public.billing_quote(personal,plan_id,'renew',1,null,'ZW');
  if q->>'payment_country' is distinct from 'ZW' or jsonb_array_length(q->'payment_methods') is distinct from 5
    or q#>>'{payment_methods,0,details,account_number}' is distinct from '001234'
    or q#>>'{payment_methods,3,details,instructions}' is distinct from 'Test office' then raise exception 'Owner quote missing details'; end if;
  perform set_config('request.jwt.claims',admin::text,true);
  perform public.save_payment_method('cash','{"instructions":"Test office"}',false,1,'ZW');
  perform set_config('request.jwt.claims',jsonb_build_object('sub',buyer)::text,true);
  begin
    perform public.billing_submit(request_id,personal,plan_id,'renew',1,null,q,'Cash',current_date,'Reference',null,null,'Fixture payer');
    raise exception using errcode='XX000',message='Stale quote accepted';
  exception when raise_exception then if sqlerrm not like 'Payment instructions changed%' then raise; end if; end;
  q:=public.billing_quote(personal,plan_id,'renew',1,null,'ZW');
  if jsonb_array_length(q->'payment_methods')<>4 or q::text like '%Test office%' then raise exception 'Disabled details leaked'; end if;
  begin
    perform public.billing_submit(request_id,personal,plan_id,'renew',1,null,q,'Cash',current_date,'Reference',null,null,'Fixture payer');
    raise exception using errcode='XX000',message='Disabled method accepted';
  exception when raise_exception then if sqlerrm not like 'Choose a currently available%' then raise; end if; end;
  begin
    perform public.billing_submit(request_id,personal,plan_id,'renew',1,null,q-'payment_methods','EcoCash',current_date,'Reference',null,null,'Fixture payer');
    raise exception using errcode='XX000',message='Removed methods accepted';
  exception when raise_exception then if sqlerrm not like 'Payment instructions changed%' then raise; end if; end;
  for i in 1..2 loop
    perform public.billing_submit(request_id,personal,plan_id,'renew',1,null,q,'EcoCash',current_date,'Reference',null,null,'Fixture payer');
  end loop;
  if not exists(select from public.invoices i where i.id=request_id and i.method='EcoCash' and status='In review'
    and quote_snapshot->>'payment_country'='ZW' and not (quote_snapshot ? 'payment_methods') and quote_snapshot::text not like '%001234%')
    then raise exception 'Incorrect invoice or destination stored in history'; end if;
end $$;
reset role;
do $$
begin
  if (select count(*) from mushavo_internal.payment_method_changes)<>7
     or exists(select from mushavo_internal.payment_method_changes
       where country is distinct from 'ZW' or changed_by is distinct from '39000000-0000-4000-a000-000000000005'::uuid)
    then raise exception 'Payment change history incomplete or duplicated'; end if;
end $$;
rollback;

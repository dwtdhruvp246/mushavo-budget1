begin;
-- Exercise signup and workspace access in the same rollback-only test transaction.
set constraints all immediate;
insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data,raw_app_meta_data) values
 ('51000000-0000-4000-a000-000000000001','world-owner@example.invalid',now(),'{"currency":"KWD"}','{}'),
 ('51000000-0000-4000-a000-000000000002','world-other@example.invalid',now(),'{"currency":"JPY"}','{}'),
 ('51000000-0000-4000-a000-000000000003','world-admin@example.invalid',now(),'{}','{"staff_only":true}'),
 ('51000000-0000-4000-a000-000000000004','world-no-personal@example.invalid',now(),'{}','{}');
-- Preserve the legacy no-Personal-workspace case for an admitted customer.
delete from public.workspaces where owner_id='51000000-0000-4000-a000-000000000004' and kind='Personal';
insert into public.staff(user_id,role) values ('51000000-0000-4000-a000-000000000003','Super Admin');
with price as (
  insert into public.prices(plan,cycle,currency,amount) values ('Business','Annual','ZAR',1200) returning *
)
insert into public.invoices(id,user_id,price_id,plan,cycle,currency,amount,status)
  select '51000000-0000-4000-a000-000000000089','51000000-0000-4000-a000-000000000004',
    id,plan,cycle,currency,amount,'In review' from price;

set local role authenticated;
select set_config('request.jwt.claim.sub','51000000-0000-4000-a000-000000000001',true);
do $$
declare
  w uuid; bill uuid; src uuid; dst uuid; purchase uuid:=gen_random_uuid(); key uuid:=gen_random_uuid();
  attempted boolean; cur text; total numeric;
begin
  select id into strict w from public.workspaces where kind='Personal' and currency='KWD';
  if public.valid_currency_amount('JPY',0.1) or public.valid_currency_amount('KWD',1.0001) or
     public.valid_currency_amount('USD','NaN') or public.valid_currency_amount('EUR','Infinity') or
     public.valid_currency_amount('USD',100000000000000) or public.valid_currency_amount('XXX',1) then
    raise exception 'Invalid amount accepted';
  end if;
  if not public.valid_currency_amount('KWD',99999999999999.999) or not public.valid_currency_amount('JPY',100) then
    raise exception 'Valid currency amount rejected';
  end if;
  insert into public.bills(workspace_id,name,amount,currency,category,due_date,recurrence)
    values(w,'Three-decimal bill',10.005,'KWD','Other',current_date,'Once-off') returning id into bill;
  perform public.record_payment(gen_random_uuid(),bill,current_date,current_date,3.002,'Cash','first');
  perform public.record_payment(gen_random_uuid(),bill,current_date,current_date,7.003,'Cash','last');
  select sum(amount) into total from public.payments where bill_id=bill;
  if total<>10.005 then raise exception 'Partial payments did not settle the bill exactly'; end if;
  attempted:=false;
  begin
    insert into public.bills(workspace_id,name,amount,currency,category,due_date,recurrence)
      values(w,'Invalid yen',1.01,'JPY','Other',current_date,'Once-off');
    attempted:=true;
  exception when check_violation then null; end;
  if attempted then raise exception 'Fractional yen was silently rounded'; end if;
  perform public.record_purchase(purchase,w,'Snack',1.234,'KWD','Food',current_date,'Card','','',null);
  perform public.record_purchase(purchase,w,'Snack',1.234,'KWD','Food',current_date,'Card','','',null);
  attempted:=false;
  begin
    perform public.record_purchase(purchase,w,'Snack',1.234,'BHD','Food',current_date,'Card','','',null);
    attempted:=true;
  exception when raise_exception then null; end;
  if attempted then raise exception 'Purchase retry accepted a different currency'; end if;

  insert into public.accounts(workspace_id,name,kind,currency,opening,balance_date)
    values(w,'Dinar wallet','Bank','KWD',12.345,current_date) returning id into src;
  insert into public.accounts(workspace_id,name,kind,currency,opening,balance_date)
    values(w,'Yen wallet','Cash','JPY',0,current_date) returning id into dst;
  attempted:=false;
  begin
    perform public.cash_entry_once(key,src,'Transfer',1.015,current_date,'International transfer',null,dst,511.1);
    attempted:=true;
  exception when check_violation then null; end;
  if attempted or exists(select 1 from public.movements where account_id in(src,dst)) then
    raise exception 'Invalid deposit left a transfer leg'; end if;
  perform public.cash_entry_once(key,src,'Transfer',1.015,current_date,'International transfer',null,dst,511);
  perform public.cash_entry_once(key,src,'Transfer',1.015,current_date,'International transfer',null,dst,511);
  if (select sum(amount) from public.movements where account_id=src)<>-1.015 or
     (select sum(amount) from public.movements where account_id=dst)<>511 then raise exception 'Transfer mismatch'; end if;
  perform public.reverse_cash((select id from public.movements where account_id=dst),'Fixture reversal');
  if exists(select 1 from public.movements where account_id in(src,dst) and reversal is null) then raise exception 'Transfer reversal mismatch'; end if;

  update public.workspaces set currency='KES' where id=w;
  select currency into cur from public.bills where id=bill;
  if cur<>'KWD' or (select currency from public.workspaces where id=w)<>'KES' then raise exception 'Default change rewrote history'; end if;
  update public.workspaces set currency='EUR' where owner_id='51000000-0000-4000-a000-000000000002';
  if found then raise exception 'Another customer changed a workspace default'; end if;
end; $$;

select set_config('request.jwt.claim.sub','51000000-0000-4000-a000-000000000003',true);
select public.staff_grant_apply((public.staff_grant_preview('world-owner@example.invalid',
  '51000000-0000-4000-a000-000000000001',null,true,'Business','Finance team',current_date+30,5,
  'Test preferred workspace currency')->>'request')::uuid);
insert into public.prices(plan,cycle,currency,amount) values('Family','Monthly','USD',12.50);
select set_config('request.jwt.claim.sub','51000000-0000-4000-a000-000000000001',true);
select public.quote((select id from public.prices where plan='Family' and cycle='Monthly' and currency='USD'),'51000000-0000-4000-a000-000000000088');
select public.submit_invoice('51000000-0000-4000-a000-000000000088','Fixture payment');
select set_config('request.jwt.claim.sub','51000000-0000-4000-a000-000000000003',true);
select public.review_invoice('51000000-0000-4000-a000-000000000088',true);
select set_config('request.jwt.claim.sub','51000000-0000-4000-a000-000000000001',true);
do $$begin
  if (select count(*) from public.workspaces where currency='KES')<>3
     or (select currency from public.invoices where id='51000000-0000-4000-a000-000000000088')<>'USD' then
    raise exception 'Billing and budgeting currencies became coupled';
  end if;
end;$$;
select set_config('request.jwt.claim.sub','51000000-0000-4000-a000-000000000003',true);
select public.staff_grant_apply((public.staff_grant_preview('world-no-personal@example.invalid',
  '51000000-0000-4000-a000-000000000004',null,true,'Family','Family workspace',current_date+30,3,
  'Test fallback workspace currency')->>'request')::uuid);
select public.review_invoice('51000000-0000-4000-a000-000000000089',true);
reset role;
do $$begin
  if (select count(*) from public.workspaces where owner_id='51000000-0000-4000-a000-000000000004' and currency='USD')<>2
    or not exists (select from public.invoices where id='51000000-0000-4000-a000-000000000089'
      and status='Approved' and currency='ZAR') then
    raise exception 'Staff grants and approved plans without a personal workspace must default to USD';
  end if;
end;$$;
rollback;

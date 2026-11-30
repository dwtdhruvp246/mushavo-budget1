begin;
-- Exercise signup and workspace access in the same rollback-only test transaction.
set constraints all immediate;
insert into auth.users(id,email,raw_user_meta_data) values
 ('66000000-0000-4000-a000-000000000001','currencies-owner@example.invalid','{"currency":"JPY","currencies":["USD","KWD","JPY","USD","bad",null]}'),
 ('66000000-0000-4000-a000-000000000002','currencies-second@example.invalid','{"currency":"EUR","currencies":"legacy"}'),
 ('66000000-0000-4000-a000-000000000003','currencies-unset@example.invalid','{}'),
 ('66000000-0000-4000-a000-000000000004','currencies-invalid@example.invalid','{"currency":"INVALID","currencies":["USD","ZAR"]}'),
 ('66000000-0000-4000-a000-000000000005','currencies-existing@example.invalid','{}');
update public.workspaces set name='Existing personal workspace',currency='ZAR',additional_currencies=array['JPY']
  where owner_id='66000000-0000-4000-a000-000000000005' and kind='Personal';
delete from public.users where user_id='66000000-0000-4000-a000-000000000005';
insert into public.users(user_id) values ('66000000-0000-4000-a000-000000000005');
insert into public.workspaces(owner_id,name,kind)
  values('66000000-0000-4000-a000-000000000003','New family workspace','Family');
do $$
begin
  if not exists(select 1 from public.workspaces where owner_id='66000000-0000-4000-a000-000000000001'
    and currency='JPY' and additional_currencies=array['KWD','USD']) then
    raise exception 'Signup currency choices were lost during signup';
  end if;
  if not exists(select 1 from public.workspaces where owner_id='66000000-0000-4000-a000-000000000002'
    and currency='EUR' and additional_currencies='{}') then raise exception 'Legacy signup default changed'; end if;
  if (select count(*) from public.workspaces where owner_id='66000000-0000-4000-a000-000000000003'
    and currency='USD' and additional_currencies='{}') <> 2 then raise exception 'Missing preference did not default to USD'; end if;
  if not exists(select from public.workspaces where owner_id='66000000-0000-4000-a000-000000000004'
    and currency='USD' and additional_currencies=array['ZAR']) then raise exception 'Invalid preference did not fall back to USD'; end if;
  if not exists(select from public.workspaces where owner_id='66000000-0000-4000-a000-000000000005'
    and currency='ZAR' and additional_currencies=array['JPY']) then raise exception 'Restoring customer access overwrote an existing preference'; end if;
end;
$$;
set local role authenticated;
select set_config('request.jwt.claim.sub','66000000-0000-4000-a000-000000000001',true);
do $$
declare personal uuid;
begin
  select id into strict personal from public.workspaces where kind='Personal';
  insert into public.bills(workspace_id,name,currency,amount,category,due_date,recurrence)
    values(personal,'Original dinar bill','KWD',1.005,'Other',current_date,'Once-off');
  update public.workspaces set currency='EUR',additional_currencies=array['USD','JPY'] where id=personal;
  if not found or not exists (select from public.workspaces where id=personal and currency='EUR'
    and additional_currencies=array['USD','JPY']) then raise exception 'Settings did not persist'; end if;
  if not exists (select from public.bills where workspace_id=personal and currency='KWD' and amount=1.005) then
    raise exception 'Removing a selected currency changed an existing bill'; end if;
  begin
    update public.workspaces set additional_currencies=array['GBP','INVALID'] where id=personal;
    raise exception 'Unknown currency was saved';
  exception when check_violation then null; end;
  begin
    update public.workspaces set additional_currencies=array['USD','USD'] where id=personal;
    raise exception 'Duplicate currencies were saved';
  exception when check_violation then null; end;
  update public.workspaces set currency='CHF',additional_currencies='{}'
    where owner_id='66000000-0000-4000-a000-000000000002';
  if found then raise exception 'Settings changed another user'; end if;
end;
$$;
rollback;

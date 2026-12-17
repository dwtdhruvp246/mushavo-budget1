-- Controls 10–24, 58–59, 79–80, 119. Only use fictional accounts on an isolated backend.
begin;
set constraints all immediate;
create function pg_temp.switch_id(n integer) returns uuid language sql immutable as $$
  select ('54000000-0000-4000-a000-'||lpad(n::text,12,'0'))::uuid
$$;

-- Customer signup has already provisioned one Personal workspace for each account.
insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data)
  select pg_temp.switch_id(n),'switch-'||n||'@example.invalid',now(),'{}'
  from generate_series(1,2) n;
insert into public.staff(user_id,role) values(pg_temp.switch_id(1),'Super Admin');
insert into auth.mfa_factors(user_id,id,factor_type,status,created_at,updated_at)
  values(pg_temp.switch_id(1),pg_temp.switch_id(3),'totp','verified',now(),now());
update public.workspaces set name='Existing budget',plan='Personal',paid_through=now()+interval '21 days'
  where owner_id=pg_temp.switch_id(1) and kind='Personal';
select set_config('fixture.home_id',id::text,true) from public.workspaces
  where owner_id=pg_temp.switch_id(1) and kind='Personal';
insert into public.bills(workspace_id,name,amount,currency,category,due_date,recurrence)
  select id,'Private bill',case when owner_id=pg_temp.switch_id(1) then 25 else 97 end,
    currency,'Other',current_date,'Once-off'
  from public.workspaces where owner_id in (pg_temp.switch_id(1),pg_temp.switch_id(2)) and kind='Personal';
insert into public.workspaces(id,owner_id,name,kind,plan,currency,seats,paid_through)
  values(pg_temp.switch_id(4),pg_temp.switch_id(2),'Shared household','Family','Family','USD',5,now()+interval '1 year');
insert into public.members(workspace_id,user_id,role) values(pg_temp.switch_id(4),pg_temp.switch_id(1),'Viewer');

-- Removing customer access retains staff access and the underlying financial history.
create function pg_temp.check_staff_only() returns void language plpgsql security invoker as $$
begin
  if public.app_access() is distinct from '{"customer":false,"staff_role":"Super Admin"}'::jsonb
    or (public.staff_navigation('Dashboard') @> '{"customer":false,"role":"Super Admin"}') is not true
    or exists(select from public.workspaces) or exists(select from public.bills) then
    raise exception 'Staff access must be independent of customer membership';
  end if;
  begin
    perform public.check_app_request();
    raise exception 'Staff-only login reached the workspace endpoint';
  exception when sqlstate 'PT403' then null;
  end;
end $$;
delete from public.users where user_id=pg_temp.switch_id(1);
set local role authenticated;
select set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.switch_id(1),'aal','aal2')::text,true);
select set_config('request.path','/workspaces',true);
select pg_temp.check_staff_only();
reset role;

-- Restore only the existing customer's grant. A retry must leave the same terms and records.
insert into public.users(user_id) values(pg_temp.switch_id(1)) on conflict(user_id) do nothing;
insert into public.users(user_id) values(pg_temp.switch_id(1)) on conflict(user_id) do nothing;
set local role authenticated;
select public.check_app_request();
do $$
declare home uuid:=current_setting('fixture.home_id')::uuid;
begin
  if public.app_access() is distinct from '{"customer":true,"staff_role":"Super Admin"}'::jsonb
    or (public.staff_navigation('Dashboard') @> '{"customer":true,"role":"Super Admin"}') is not true then
    raise exception 'A dual account must retain both destinations';
  end if;
  if (select count(*) from public.workspaces)<>2 or not exists(
    select from public.workspaces where id=home and owner_id=auth.uid() and kind='Personal'
      and name='Existing budget' and plan='Personal' and paid_through=now()+interval '21 days')
    or not exists(select from public.workspaces where id=pg_temp.switch_id(4) and kind='Family')
    or public.member_role(pg_temp.switch_id(4)) is distinct from 'Viewer' then
    raise exception 'Workspace membership, identity or paid term changed during restoration';
  end if;
  if (select count(*) from public.bills)<>1 or not exists(
    select from public.bills where workspace_id=home and amount=25) then
    raise exception 'Restored account lost its bill or gained an unrelated private bill';
  end if;
end $$;

-- An unverified staff session can use its customer grant but cannot open Admin.
select set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.switch_id(1),'aal','aal1')::text,true);
select public.check_app_request();
select set_config('request.path','/rpc/staff_navigation',true);
do $$begin
  if public.app_access() is distinct from '{"customer":true,"staff_role":null,"staff_mfa_required":true}'::jsonb then
    raise exception 'Dual account bypassed staff verification';
  end if;
  begin
    perform public.check_app_request();
    raise exception 'Unverified staff session reached Admin';
  exception when sqlstate 'PT403' then null;
  end;
end $$;

-- Revoke the customer grant again and recheck the same verified identity.
reset role;
delete from public.users where user_id=pg_temp.switch_id(1);
set local role authenticated;
select set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.switch_id(1),'aal','aal2')::text,true);
select set_config('request.path','/workspaces',true);
select pg_temp.check_staff_only();
rollback;

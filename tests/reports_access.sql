-- Controls 10–24, 36, 51–52, 58–59, 83–84, 107–108 and 119.
-- Disposable customers only. These assertions do not send notifications.
begin;
set constraints all immediate;
set local plpgsql.check_asserts=on;
set local timezone='Pacific/Auckland';
-- Earlier migrations created the original wallet and other Free accounts.
-- Verify their launch window before creating any new signup fixtures.
do $$begin
  assert exists(select from public.workspaces where kind='Personal' and plan='Free'
    and reports_trial_ends_at between statement_timestamp()+interval '719 hours'
                                and statement_timestamp()+interval '720 hours');
  assert not exists(select from public.workspaces w where reports_trial_ends_at is not null
    and (kind<>'Personal' or plan<>'Free' or paid_through is not null or term_started_at is not null
         or exists(select from mushavo_internal.billing_history h where h.workspace_id=w.id and h.plan='Personal')));
end$$;
create function pg_temp.rpt(n int) returns uuid language sql immutable as $$
  select ('11500000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
create function pg_temp.home() returns uuid language sql stable as $$
  select id from public.workspaces where owner_id=auth.uid() and kind='Personal'
$$;
create function pg_temp.report_state(expected text, expected_days int) returns void language plpgsql as $$
declare state jsonb:=public.reports_access(pg_temp.home());
begin
  assert state->>'reason'=expected;
  assert (state->>'allowed')::boolean=(expected in ('trial','personal'));
  assert (state->>'server_time')::timestamptz=statement_timestamp();
  assert (state->>'days_left')::integer=expected_days;
  if expected in ('trial','personal') then
    assert (state->>'expires_at')::timestamptz=(select case when expected='personal'
      then paid_through else reports_trial_ends_at end from public.workspaces where id=pg_temp.home());
  end if;
end $$;

do $$ begin
  assert has_function_privilege('authenticated','public.reports_access(uuid)','execute');
  assert not has_function_privilege('anon','public.reports_access(uuid)','execute');
  assert not has_function_privilege('service_role','public.reports_access(uuid)','execute');
  assert not has_function_privilege('authenticated','mushavo_internal.reports_trial_lifecycle()','execute');
  assert not has_column_privilege('authenticated','public.workspaces','reports_trial_ends_at','INSERT,UPDATE');
end $$;

insert into auth.users(id,email,raw_user_meta_data) values
  (pg_temp.rpt(1),'reports-trial-one@example.invalid','{"currency":"USD","reports_trial_ends_at":"2099-01-01"}'),
  (pg_temp.rpt(2),'reports-trial-two@example.invalid','{"currency":"USD"}');
insert into public.workspaces(id,owner_id,name,kind,plan,paid_through) values
  (pg_temp.rpt(3),pg_temp.rpt(2),'Household','Family','Family',now()+interval '1 year'),
  (pg_temp.rpt(4),pg_temp.rpt(1),'Office','Business','Business',now()+interval '1 year');
select set_config('test.other_home',(select id::text from public.workspaces
  where owner_id=pg_temp.rpt(2) and kind='Personal'),true);
select set_config('request.jwt.claim.sub',pg_temp.rpt(1)::text,true);
set local role authenticated;
select pg_temp.report_state('trial',30);
do $$
declare state jsonb:=public.reports_access(pg_temp.home()); other uuid;
begin
  assert (state->>'expires_at')::timestamptz between now()+interval '720 hours' and statement_timestamp()+interval '720 hours';
  foreach other in array array[current_setting('test.other_home')::uuid,pg_temp.rpt(3),pg_temp.rpt(4),pg_temp.rpt(999)] loop
    begin
      perform public.reports_access(other);
      raise exception 'Access outside the private workspace';
    exception when insufficient_privilege then null; end;
  end loop;
  begin
    update public.workspaces set reports_trial_ends_at=now()+interval '1 year' where id=pg_temp.home();
    raise exception 'Customer could extend the deadline';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

-- Start the final-week warning at 168 hours and use exact elapsed time
-- rather than local calendar dates or rounded days for authorization.
update public.workspaces set cashbook_trial_ends_at=statement_timestamp()-interval '1 day',
  reports_trial_ends_at=statement_timestamp()+interval '169 hours' where id=pg_temp.home();
set local role authenticated;
select pg_temp.report_state('trial',8);
do $$begin assert public.cashbook_access(pg_temp.home())->>'reason'='expired'; end$$;
reset role;
update public.workspaces set reports_trial_ends_at=statement_timestamp()+interval '168 hours' where id=pg_temp.home();
set local role authenticated;
select pg_temp.report_state('trial',7);
reset role;
update public.workspaces set reports_trial_ends_at=statement_timestamp()+interval '1 hour' where id=pg_temp.home();
set local role authenticated;
select pg_temp.report_state('trial',1);
reset role;
update public.workspaces set suspended=true where id=pg_temp.home();
set local role authenticated;
select pg_temp.report_state('suspended',0);
reset role;
update public.workspaces set suspended=false,reports_trial_ends_at=statement_timestamp() where id=pg_temp.home();
set local role authenticated;
select pg_temp.report_state('expired',0);
-- A locked Reports page leaves everyday recording and original history intact.
select public.save_dashboard_schedule(pg_temp.rpt(5),false,pg_temp.home(),'Trial record',12,'USD','Other',
  null,'Once-off',1,current_date-1,0,'');
select public.record_payment(pg_temp.rpt(6),pg_temp.rpt(5),current_date-1,current_date-1,12,'Cash','Test payment');
do $$begin
  assert exists(select from public.payments where id=pg_temp.rpt(6) and amount=12 and voided_at is null);
end$$;
reset role;

-- A Family membership qualifies for Cashbook only in the private workspace.
insert into public.members(workspace_id,user_id,role) values(pg_temp.rpt(3),pg_temp.rpt(1),'Viewer');
set local role authenticated;
select pg_temp.report_state('expired',0);
do $$begin
  assert public.member_role(pg_temp.rpt(3))='Viewer';
  assert public.cashbook_access(pg_temp.home())->>'reason'='family';
end$$;
reset role;
do $$begin
  assert not exists(select from public.workspaces where id in (pg_temp.rpt(3),pg_temp.rpt(4))
    and reports_trial_ends_at is not null);
end$$;

-- Paying before the old trial ends consumes it. Renewal does not issue
-- another trial, nor does an expiry or a later transition back to Free.
select set_config('request.jwt.claim.sub',pg_temp.rpt(2)::text,true);
update public.workspaces set plan='Personal',paid_through=statement_timestamp()+interval '48 hours' where id=pg_temp.home();
set local role authenticated;
select pg_temp.report_state('personal',2);
reset role;
update public.workspaces set paid_through=statement_timestamp()+interval '72 hours' where id=pg_temp.home();
set local role authenticated;
select pg_temp.report_state('personal',3);
reset role;
update public.workspaces set paid_through=statement_timestamp() where id=pg_temp.home();
set local role authenticated;
select pg_temp.report_state('expired',0);
reset role;
update public.workspaces set plan='Free',paid_through=null where id=pg_temp.home();
set local role authenticated;
select pg_temp.report_state('expired',0);
do $$begin assert (select reports_trial_ends_at is null from public.workspaces where id=pg_temp.home()); end$$;
rollback;

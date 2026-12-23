begin;
set constraints all immediate;
set local plpgsql.check_asserts=on;
insert into auth.users(id,email) values
 ('dc190000-0000-4000-8000-000000000001','period-owner@example.invalid'),
 ('dc190000-0000-4000-8000-000000000002','period-member@example.invalid');
insert into public.workspaces(id,owner_id,kind,name,plan,paid_through,currency,seats,business_setup_complete,business_preferences)
values ('dc190000-0000-4000-8000-000000000003','dc190000-0000-4000-8000-000000000001','Business','Period company','Business',now()+interval '1 year','USD',10,true,'{"period_start":1}');
set local role authenticated;
select set_config('request.jwt.claim.sub','dc190000-0000-4000-8000-000000000001',true);
do $$
declare w uuid:='dc190000-0000-4000-8000-000000000003';
begin
  insert into public.budgets(workspace_id,month,currency,amount) values(w,'2026-11-01','USD',100);
  perform public.save_business_setup(w,4,'{"period_start":"25","timezone":"Africa/Harare","enabled":"ZAR"}',true);
  insert into public.budgets(workspace_id,month,currency,amount) values
    (w,'2026-11-01','ZAR',800),(w,'2026-12-01','USD',150),(w,'2026-10-01','USD',100),(w,'2027-01-01','USD',50);
  assert (select count(*)=2 from public.budgets where workspace_id=w and month='2026-11-01'
    and business_period_start='2026-11-01' and business_period_end='2026-11-30');
  assert exists(select from public.budgets where workspace_id=w and month='2026-12-01'
    and business_period_start='2026-12-01' and business_period_end='2027-01-24');
  assert exists(select from public.budgets where workspace_id=w and month='2026-10-01'
    and business_period_start='2026-10-25' and business_period_end='2026-10-31');
  assert exists(select from public.budgets where workspace_id=w and month='2027-01-01'
    and business_period_start='2027-01-25' and business_period_end='2027-02-24');
  assert jsonb_array_length(public.business_book(w)->'budgets')=5;
  begin
    insert into public.budgets(workspace_id,month,currency,amount,business_period_start) values(w,'2027-03-01','USD',50,'2020-01-01');
    assert false,'Caller supplied a calendar boundary';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claim.sub','dc190000-0000-4000-8000-000000000002',true);
  begin
    insert into public.budgets(workspace_id,month,currency,amount) values(w,'2027-03-01','USD',50);
    assert false,'Unrelated customer set a budget';
  exception when insufficient_privilege then null; end;
end$$;
rollback;

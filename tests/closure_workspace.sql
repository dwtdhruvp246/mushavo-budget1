-- Rollback-only fictional households and companies. Controls 10–24, 36, 38–40,
-- 51–52, 58–60, 79–80, 83–84, 90–92, 97, 113, 119.
begin;
set local plpgsql.check_asserts=on;
set constraints all immediate;
create or replace function mushavo_internal.dispatch_reminder_worker() returns void
language plpgsql security invoker set search_path='' as $$begin return; end$$;
create function pg_temp.wo(n integer) returns uuid language sql immutable as $$
  select ('98010000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
create function pg_temp.wo_login(n integer) returns void language sql as $$
  select set_config('request.jwt.claim.sub',coalesce(pg_temp.wo(n)::text,''),true)
$$;
insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data)
  select pg_temp.wo(n),'transfer-'||n||'@example.invalid',case when n<>5 then now() end,jsonb_build_object('full_name','Team member '||n)
    from generate_series(1,5) n;
insert into public.workspaces(id,owner_id,kind,plan,name,currency,paid_through,seats,business_setup_complete)
  select pg_temp.wo(n),pg_temp.wo(1),k,k,'Test '||n,'USD',now()+interval '1 year',5,true
    from (values (10,'Family'),(11,'Business'),(12,'Family')) v(n,k);
insert into public.members(workspace_id,user_id,role,relationship_role)
  select pg_temp.wo(w),pg_temp.wo(n),access_level,relation from (values
    (10,2,'Member','Adult'),(10,3,'Viewer','Teen'),(11,2,'Reviewer','Adult'),
    (11,3,'Member','Adult'),(12,4,'Member','Adult'),(12,5,'Member','Adult')) t(w,n,access_level,relation);
do $$
declare
  fam uuid:=pg_temp.wo(10); co uuid:=pg_temp.wo(11); expired uuid:=pg_temp.wo(12);
  boss uuid:=pg_temp.wo(1); candidate uuid:=pg_temp.wo(2); minor_id uuid:=pg_temp.wo(3);
  home uuid; payee uuid; bill uuid:=pg_temp.wo(15); req uuid:=pg_temp.wo(16);
  till uuid:=pg_temp.wo(17); due date:=current_date-3; price uuid;
begin
  assert not has_function_privilege('authenticated','mushavo_internal.perform_leave(uuid,uuid)','execute');
  assert not has_function_privilege('service_role','mushavo_internal.perform_transfer(uuid,uuid,uuid)','execute');
  assert not has_function_privilege('anon','mushavo_internal.transfer_candidates(uuid)','execute');
  assert not has_function_privilege('authenticated','mushavo_internal.closure_blockers(uuid)','execute');
  assert not has_function_privilege('authenticated','mushavo_internal.leave_blockers(uuid,uuid)','execute');
  select id into strict home from public.workspaces where owner_id=boss and kind='Personal';
  perform pg_temp.wo_login(1);
  assert mushavo_internal.transfer_candidates(home)='[]'::jsonb;
  assert cardinality(mushavo_internal.leave_blockers(fam,boss))>0;
  assert jsonb_array_length(mushavo_internal.transfer_candidates(fam))=1;
  assert mushavo_internal.transfer_candidates(fam) @> jsonb_build_array(jsonb_build_object('id',candidate));
  begin
    perform mushavo_internal.perform_transfer(fam,boss,candidate);
    assert false,'The owner cannot accept an offer for someone else';
  exception when insufficient_privilege then null; end;
  perform pg_temp.wo_login(3);
  begin
    perform mushavo_internal.perform_transfer(fam,boss,minor_id);
    assert false,'An ineligible Family member accepted';
  exception when insufficient_privilege then null; end;
  perform pg_temp.wo_login(1);
  insert into public.bills(id,workspace_id,name,amount,currency,category,due_date,recurrence,responsible)
    values(bill,fam,'Utility',12,'USD','Home',due,'Once-off',minor_id),
          (pg_temp.wo(19),fam,'Future example',8,'USD','Home',current_date+90,'Monthly',minor_id);
  assert cardinality(mushavo_internal.closure_blockers(fam))>0;
  perform public.record_payment(gen_random_uuid(),bill,due,due,5,'Cash','PART-1');
  assert cardinality(mushavo_internal.closure_blockers(fam))>0;
  perform public.record_payment(gen_random_uuid(),bill,due,due,7,'Cash','PART-2');
  assert cardinality(mushavo_internal.closure_blockers(fam))=0,'Future Family plans are not arrears';
  perform pg_temp.wo_login(2);
  perform mushavo_internal.perform_transfer(fam,boss,candidate);
  assert public.member_role(fam)='Owner';
  assert not exists(select from public.members where workspace_id=fam and user_id=candidate);
  assert exists(select from public.members where workspace_id=fam and user_id=boss and role='Member');
  assert mushavo_internal.used_workspace_seats(fam)=3;
  begin
    perform mushavo_internal.perform_transfer(fam,boss,candidate);
    assert false,'Stale transfer replay accepted';
  exception when insufficient_privilege then null; end;
  perform pg_temp.wo_login(3);
  perform mushavo_internal.perform_leave(fam,minor_id);
  assert public.member_role(fam) is null;
  assert exists(select from public.bills where id=pg_temp.wo(19) and responsible=candidate);
  assert (select sum(amount)=12 and bool_and(recorder=boss) from public.payments where bill_id=bill);
  assert exists(select from mushavo_internal.removed_family_members where workspace_id=fam and user_id=minor_id
    and email is null and phone is null);
  perform pg_temp.wo_login(1);
  assert jsonb_array_length(mushavo_internal.transfer_candidates(expired))=1,'Unverified account offered ownership';
  update public.workspaces set paid_through=now()-interval '1 day' where id=expired;
  assert mushavo_internal.transfer_candidates(expired)='[]'::jsonb;
  assert cardinality(mushavo_internal.closure_blockers(expired))=0;
  perform pg_temp.wo_login(null);
  perform mushavo_internal.perform_leave(expired,pg_temp.wo(4));
  assert not exists(select from public.members where workspace_id=expired and user_id=pg_temp.wo(4));
  assert exists(select from public.members where workspace_id=expired and user_id=pg_temp.wo(5));
  -- A Reviewer cannot walk away if this would strand the Owner's approval.
  perform pg_temp.wo_login(1);
  perform public.business_record(co,req,'Employee claim',
    '{"title":"Fuel","amount":"12","currency":"USD","date":"2019-12-20","source":"Cash"}');
  assert cardinality(mushavo_internal.leave_blockers(co,candidate))>0;
  assert cardinality(mushavo_internal.closure_blockers(co))>0;
  perform pg_temp.wo_login(2);
  perform public.business_record(co,gen_random_uuid(),'review',jsonb_build_object('record',req,'decision','Approved'));
  select bill_id into strict payee from public.requests where id=req;
  assert cardinality(mushavo_internal.closure_blockers(co))>0;
  assert cardinality(mushavo_internal.leave_blockers(co,candidate))>0;
  perform public.record_payment(gen_random_uuid(),payee,'2019-12-20','2019-12-21',12,'Cash','Claim settlement');
  assert cardinality(mushavo_internal.leave_blockers(co,candidate))=0;
  assert cardinality(mushavo_internal.closure_blockers(co))=0;
  insert into mushavo_internal.business_accounts(id,workspace_id,name,kind,currency,opening,opening_date,created_by)
    values(till,co,'Test till','Cash','USD',100,'2020-01-01',boss);
  assert cardinality(mushavo_internal.closure_blockers(co))>0;
  insert into mushavo_internal.business_checks(id,account_id,as_of,expected,actual,status,actor,items)
    values(gen_random_uuid(),till,'2020-01-01',100,100,'closed',boss,'[]');
  assert cardinality(mushavo_internal.closure_blockers(co))=0;
  perform mushavo_internal.perform_transfer(co,boss,candidate);
  assert exists(select from mushavo_internal.business_audit_events where workspace_id=co and action='Ownership transferred');
  assert not exists(select from mushavo_internal.business_notices where workspace_id=co and recipient=candidate and kind='removed');
  perform pg_temp.wo_login(1);
  assert public.member_role(co)='Member';
  perform mushavo_internal.perform_leave(co,boss);
  assert public.member_role(co) is null;
  assert exists(select from public.requests where id=req and creator=boss and status='Approved');
  insert into public.prices(plan,cycle,currency,amount,active)
    values('Personal','Monthly','USD',7,true) on conflict(plan,cycle,currency) do update set active=true;
  select id into strict price from public.prices where plan='Personal' and cycle='Monthly' and currency='USD';
  insert into public.invoices(user_id,workspace_id,price_id,plan,cycle,currency,amount,status,purchase_type)
    values(boss,home,price,'Personal','Monthly','USD',7,'In review','renew');
  assert cardinality(mushavo_internal.closure_blockers(home))>0;
end$$;
rollback;

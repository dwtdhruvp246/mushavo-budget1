-- Isolated companies, no live accounts, no delivery. Every assertion rolls back.
begin;
set constraints all immediate;
set local plpgsql.check_asserts=on;

create function pg_temp.ap(n integer) returns uuid language sql immutable as $$
  select ('87000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
create function pg_temp.as_person(n integer) returns void language sql as $$
  select set_config('request.jwt.claim.sub',pg_temp.ap(n)::text,true)
$$;
create function pg_temp.no_withdraw(w uuid,request_id uuid) returns void language plpgsql as $$
begin
  perform public.withdraw_business_request(w,request_id,'No longer needed');
  assert false, 'An unauthorized withdrawal succeeded';
exception when insufficient_privilege then null;
end$$;

insert into auth.users(id,email,raw_user_meta_data)
  select pg_temp.ap(n),'approval-'||n||'@example.invalid','{"full_name":"Alex Test"}'::jsonb
  from generate_series(1,6) n;
insert into public.workspaces(id,owner_id,kind,name,plan,paid_through,currency,seats,business_setup_complete)
  select pg_temp.ap(n),pg_temp.ap(boss),'Business','Approval company '||n,'Business',now()+interval '1 year','USD',7,true
  from (values(10,1),(11,5)) t(n,boss);
insert into public.members(workspace_id,user_id,role)
  select pg_temp.ap(w),pg_temp.ap(n),role from (values
    (10,2,'Member'),(10,3,'Viewer'),(11,4,'Reviewer')
  ) t(w,n,role);
do $$begin
  assert not has_function_privilege('anon','public.withdraw_business_request(uuid,uuid,text)','execute');
  assert not has_function_privilege('anon','public.business_can_submit_for_review(uuid)','execute');
  assert not has_function_privilege('authenticated','mushavo_internal.has_company_reviewer(uuid,uuid,uuid)','execute');
  assert not has_column_privilege('authenticated','public.requests','withdrawn_at','INSERT,UPDATE');
  assert not has_column_privilege('authenticated','public.requests','withdrawal_reason','INSERT,UPDATE');
end$$;

set local role authenticated;
do $$
declare
  w uuid:=pg_temp.ap(10); other uuid:=pg_temp.ap(11);
  item jsonb:='{"title":"Courier","amount":"12.50","currency":"USD","date":"2020-02-01","source":"Cash"}';
  action text; request_id uuid:=pg_temp.ap(30); prior jsonb; payment jsonb;
begin
  perform pg_temp.as_person(1);
  assert not public.business_can_submit_for_review(w);
  assert not public.business_can_submit_for_review(other);
  assert public.business_book(other) is null;
  insert into public.invites(workspace_id,email,role) values(w,'approval-6@example.invalid','Reviewer');
  assert public.business_book(w)->>'can_submit_for_review'='false','Pending invitation counted as a reviewer';
  foreach action in array array['Employee claim','Company expense','Spending request'] loop
    begin
      perform public.business_record(w,request_id,action,item);
      assert false, 'Sole owner submitted a request with no independent reviewer';
    exception when raise_exception then
      if sqlerrm not like 'An independent reviewer is needed%' then raise; end if;
    end;
  end loop;
  begin
    insert into public.requests(workspace_id,title,amount,currency) values(w,'Old request form',25,'USD');
    assert false, 'Old request form bypassed the reviewer check';
  exception when raise_exception then
    if sqlerrm not like 'An independent reviewer is needed%' then raise; end if;
  end;
  assert not exists(select from public.requests where workspace_id=w);
  perform public.business_record(w,pg_temp.ap(20),'Company expense',item||'{"owner_entry":"ready"}'::jsonb);
  assert exists(select from public.requests where id=pg_temp.ap(20) and status='Approved' and bill_id is not null);
  perform public.company_member_role(w,pg_temp.ap(2),'Reviewer');
  assert public.business_book(w)->>'can_submit_for_review'='true';
  -- Use the same request key after the rejected submission, then retry once.
  perform public.business_record(w,request_id,'Spending request',item);
  perform public.business_record(w,request_id,'Spending request',item);
  assert (select count(*)=1 from public.requests where workspace_id=w and status='Pending');
  begin
    perform public.business_record(w,gen_random_uuid(),'review',jsonb_build_object('record',request_id,'decision','Approved'));
    assert false, 'Owner reviewed their pending submission';
  exception when no_data_found then null; end;
  begin
    perform public.review_request(request_id,true);
    assert false, 'Owner reviewed their pending submission using the legacy action';
  exception when no_data_found then null; end;
  begin
    perform public.company_member_role(w,pg_temp.ap(2),'Member');
    assert false, 'Demotion left a pending request stranded';
  exception when raise_exception then
    if sqlerrm not like 'This change would leave pending submissions%' then raise; end if;
  end;
  begin
    perform public.remove_member(w,pg_temp.ap(2));
    assert false, 'Removal left a pending request stranded';
  exception when raise_exception then
    if sqlerrm not like 'This change would leave pending submissions%' then raise; end if;
  end;
  perform pg_temp.as_person(2);
  perform pg_temp.no_withdraw(w,request_id);
  perform pg_temp.as_person(3);
  assert not public.business_can_submit_for_review(w);
  perform pg_temp.no_withdraw(w,request_id);
  perform pg_temp.as_person(5);
  perform pg_temp.no_withdraw(other,request_id);
  perform pg_temp.no_withdraw(w,request_id);
  perform pg_temp.as_person(1);
  begin
    perform public.withdraw_business_request(w,request_id,'  ');
    assert false, 'Blank withdrawal reason';
  exception when raise_exception then
    if sqlerrm not like 'Enter a reason%' then raise; end if;
  end;
  perform public.withdraw_business_request(w,request_id,'  Duplicate order  ');
  select to_jsonb(r) into strict prior from public.requests r where id=request_id;
  assert prior->>'status'='Withdrawn' and prior->>'withdrawal_reason'='Duplicate order'
    and prior->>'withdrawn_at' is not null and prior->>'reviewed_by' is null
    and prior->>'reviewed_at' is null and prior->>'bill_id' is null;
  perform public.withdraw_business_request(w,request_id,'Duplicate order');
  begin
    perform public.withdraw_business_request(w,request_id,'Changed history');
    assert false, 'Changed withdrawal reason';
  exception when raise_exception then
    if sqlerrm not like 'This submission is no longer pending%' then raise; end if;
  end;
  perform pg_temp.as_person(2);
  begin
    perform public.business_record(w,gen_random_uuid(),'review',jsonb_build_object('record',request_id,'decision','Approved'));
    assert false, 'A withdrawn request was approved';
  exception when no_data_found then null; end;
  begin
    perform public.review_request(request_id,false);
    assert false, 'A withdrawn request was declined';
  exception when no_data_found then null; end;
  assert prior=(select to_jsonb(r) from public.requests r where id=request_id);
  assert (select count(*)=1 from public.bills where workspace_id=w),'Withdrawal added a bill';
  perform pg_temp.as_person(1);
  perform public.business_record(w,pg_temp.ap(31),'Employee claim',item);
  perform public.company_member_role(w,pg_temp.ap(3),'Reviewer');
  perform public.remove_member(w,pg_temp.ap(2));
  perform pg_temp.as_person(2);
  assert public.business_book(w) is null;
  perform pg_temp.as_person(3);
  perform public.business_record(w,gen_random_uuid(),'review',jsonb_build_object('record',pg_temp.ap(31),'decision','Approved'));
  perform pg_temp.as_person(1);
  begin
    perform public.withdraw_business_request(w,pg_temp.ap(31),'Too late');
    assert false, 'Withdrew a reviewed claim';
  exception when raise_exception then
    if sqlerrm not like 'This submission is no longer pending%' then raise; end if;
  end;
  assert (select count(*)=2 from public.bills where workspace_id=w);
  assert exists(select from public.requests where id=pg_temp.ap(31) and status='Approved' and reviewed_by=pg_temp.ap(3));
  -- The Owner is the claimant. Their last independent Reviewer is still
  -- needed until all reimbursements, net of any reversals, cover the claim.
  select jsonb_build_object('bill',bill_id,'due','2020-02-01','date','2020-02-02',
    'source','Cash','amount','5.00','reference','Fare A') into strict payment
    from public.requests where id=pg_temp.ap(31);
  begin
    perform public.company_member_role(w,pg_temp.ap(3),'Member');
    assert false, 'Demoted the only reviewer before reimbursement';
  exception when raise_exception then
    if sqlerrm not like 'Your approved claim still has a balance%' then raise; end if;
  end;
  begin
    perform public.business_record(w,pg_temp.ap(40),'settle',payment);
    assert false, 'Claimant recorded their own reimbursement';
  exception when raise_exception then
    if sqlerrm<>'Another Owner or Reviewer must record or reverse your reimbursement.' then raise; end if;
  end;
  perform pg_temp.as_person(3);
  perform public.business_record(w,pg_temp.ap(40),'settle',payment);
  perform pg_temp.as_person(1);
  begin
    perform public.remove_member(w,pg_temp.ap(3));
    assert false, 'Removed the only reviewer after partial reimbursement';
  exception when raise_exception then
    if sqlerrm not like 'Your approved claim still has a balance%' then raise; end if;
  end;
  perform pg_temp.as_person(3);
  perform public.business_record(w,pg_temp.ap(41),'settle',payment||'{"amount":"7.50","reference":"Fare B"}'::jsonb);
  perform public.business_record(w,pg_temp.ap(42),'reverse_settlement',
    jsonb_build_object('record',pg_temp.ap(40),'reason','Correct reference'));
  perform pg_temp.as_person(1);
  begin
    perform public.company_member_role(w,pg_temp.ap(3),'Viewer');
    assert false, 'A reversed reimbursement counted towards the claim';
  exception when raise_exception then
    if sqlerrm not like 'Your approved claim still has a balance%' then raise; end if;
  end;
  perform pg_temp.as_person(3);
  perform public.business_record(w,pg_temp.ap(43),'settle',payment||'{"reference":"Fare C"}'::jsonb);
  perform pg_temp.as_person(1);
  -- A Member can submit to the Owner, and withdraw their own claim.
  perform public.company_member_role(w,pg_temp.ap(3),'Member');
  perform pg_temp.as_person(3);
  assert public.business_can_submit_for_review(w);
  perform public.business_record(w,pg_temp.ap(32),'Employee claim',item);
  perform public.withdraw_business_request(w,pg_temp.ap(32),'Duplicate fare');
  assert (public.business_book(w)->'requests') @> '[{"status":"Withdrawn","withdrawal_reason":"Duplicate fare"}]';
  -- Withdrawn submissions cannot receive a new attachment.
  begin
    insert into storage.objects(bucket_id,name,owner_id,metadata)
      values('payment-proofs','business/request/'||pg_temp.ap(32)||'/'||pg_temp.ap(99)||'.pdf',auth.uid()::text,
        '{"mimetype":"application/pdf","size":799}'::jsonb);
    assert false, 'Added a receipt after withdrawal';
  exception when insufficient_privilege then null; end;
  perform public.business_record(w,pg_temp.ap(33),'Company expense',item);
end$$;
reset role;
update public.workspaces set paid_through=now() where id=pg_temp.ap(10);
set local role authenticated;
select pg_temp.as_person(3);
select pg_temp.no_withdraw(pg_temp.ap(10),pg_temp.ap(33));
reset role;
update public.workspaces set paid_through=now()+interval '1 year',suspended=true where id=pg_temp.ap(10);
set local role authenticated;
select pg_temp.no_withdraw(pg_temp.ap(10),pg_temp.ap(33));
reset role;
update public.workspaces set suspended=false where id=pg_temp.ap(10);
set local role authenticated;
-- An open form cannot survive a change to Viewer or removal.
select pg_temp.as_person(1);
select public.company_member_role(pg_temp.ap(10),pg_temp.ap(3),'Viewer');
select pg_temp.as_person(3);
select pg_temp.no_withdraw(pg_temp.ap(10),pg_temp.ap(33));
select pg_temp.as_person(1);
select public.remove_member(pg_temp.ap(10),pg_temp.ap(3));
select pg_temp.as_person(3);
select pg_temp.no_withdraw(pg_temp.ap(10),pg_temp.ap(33));
select pg_temp.as_person(1);
select public.review_request(pg_temp.ap(33),false);
do $$begin
  assert exists(select from public.requests where id=pg_temp.ap(33)
    and status='Declined' and reviewed_by=pg_temp.ap(1) and withdrawn_at is null);
end$$;
reset role;
rollback;

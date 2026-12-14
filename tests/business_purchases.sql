-- One approved request should remain one payable after the supplier invoice arrives.
begin;
set constraints all immediate;
insert into auth.users(id,email) values
  ('aa010000-0000-4000-8000-000000000001','invoice-owner@example.invalid'),
  ('aa010000-0000-4000-8000-000000000002','invoice-member@example.invalid');
insert into public.workspaces(id,owner_id,kind,name,plan,paid_through,currency,seats,business_setup_complete,additional_currencies)
  select id,'aa010000-0000-4000-8000-000000000001','Business','Company','Business',now()+interval '1 year','USD',4,true,array['ZAR']
  from unnest(array['aa020000-0000-4000-8000-000000000001','aa020000-0000-4000-8000-000000000002']::uuid[]) id;
insert into public.members(workspace_id,user_id,role) values
  ('aa020000-0000-4000-8000-000000000001','aa010000-0000-4000-8000-000000000002','Member');
set local role authenticated;
do $$
declare
  w uuid:='aa020000-0000-4000-8000-000000000001'; other uuid:='aa020000-0000-4000-8000-000000000002';
  member_id uuid:='aa010000-0000-4000-8000-000000000002'; owner_id uuid:='aa010000-0000-4000-8000-000000000001';
  req uuid:=gen_random_uuid(); claim uuid:=gen_random_uuid(); req2 uuid:=gen_random_uuid(); command uuid:=gen_random_uuid();
  bill uuid; invoice jsonb; args jsonb; bad jsonb;
begin
  perform set_config('request.jwt.claim.sub',member_id::text,true);
  perform public.business_record(w,req,'Spending request','{"title":"Paper","date":"2020-01-01","currency":"USD","amount":"100","reference":"PO-123","tag":"Office"}');
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  perform public.business_record(w,gen_random_uuid(),'review',jsonb_build_object('record',req,'decision','Approved'));
  select bill_id into strict bill from public.requests where id=req;
  invoice:='{"title":"Paper invoice","date":"2020-01-02","currency":"USD","amount":"100.00","party":"Stationery","reference":" po-123 "}';
  begin
    perform public.business_record(w,gen_random_uuid(),'Supplier bill',invoice);
    raise exception 'Unmatched supplier bill duplicated an approved purchase';
  exception when others then if sqlerrm not like 'Select the approved spending request%' then raise; end if; end;
  begin
    perform public.business_record(w,gen_random_uuid(),'Supplier bill',invoice||'{"title":" PAPER  ","reference":"INV-90"}');
    raise exception 'No warning when purchase reference differs from invoice number';
  exception when others then if sqlerrm not like 'An approved request has the same title%' then raise; end if; end;
  args:=invoice||jsonb_build_object('approved_request',req);
  foreach bad in array array['{"amount":"120"}'::jsonb,'{"currency":"ZAR","reporting_amount":"100"}','{"recurrence":"Monthly"}'] loop
    begin
      perform public.business_record(w,gen_random_uuid(),'Supplier bill',args||bad);
      raise exception 'Purchase mismatch accepted';
    exception when others then if sqlerrm not like 'Match the approved amount%' then raise; end if; end;
  end loop;
  begin
    perform public.business_record(other,gen_random_uuid(),'Supplier bill',args);
    raise exception 'Cross-company matching accepted';
  exception when others then if sqlerrm not like 'Select an unmatched%' then raise; end if; end;
  perform set_config('request.jwt.claim.sub',member_id::text,true);
  begin
    perform public.business_record(w,gen_random_uuid(),'Supplier bill',args);
    raise exception 'Member matched a supplier';
  exception when others then if sqlerrm not like 'Choose a supplier%' then raise; end if; end;
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  perform public.business_record(w,command,'Supplier bill',args);
  perform public.business_record(w,command,'Supplier bill',args);
  assert (select count(*)=1 and sum(amount)=100 from public.bills where workspace_id=w);
  assert exists(select from public.bills where id=bill and business_tag='Office' and supplier='Stationery'
    and supplier_matched_by=owner_id and supplier_matched_at is not null and due_date='2020-01-02');
  assert exists(select from public.requests where id=req and title='Paper' and reference='PO-123' and bill_id=bill and status='Approved');
  perform public.business_record(w,gen_random_uuid(),'settle',jsonb_build_object('bill',bill,'amount','30','due','2020-01-02','date','2020-01-02','source','Bank transfer'));
  assert (select b.amount-sum(p.amount) from public.bills b join public.payments p on b.id=p.bill_id where b.id=bill group by b.id)=70;
  begin
    perform public.business_record(w,gen_random_uuid(),'Supplier bill',args||'{"reference":"INV-200"}');
    raise exception 'Reused linked payable';
  exception when others then if sqlerrm not like 'Select an unmatched%' then raise; end if; end;
  perform public.business_record(w,gen_random_uuid(),'Supplier bill',invoice||'{"reference":"INV-90"}');
  begin
    perform public.business_record(w,gen_random_uuid(),'Supplier bill',invoice||'{"reference":"INV-90   ","party":" sTaTIONery "}');
    raise exception 'Reference with spaces duplicated';
  exception when others then if sqlerrm not like 'Possible duplicate supplier reference%' then raise; end if; end;
  perform set_config('request.jwt.claim.sub',member_id::text,true);
  perform public.business_record(w,claim,'Employee claim','{"title":"Travel","date":"2020-01-01","currency":"USD","amount":"100","source":"Cash"}');
  perform public.business_record(w,req2,'Spending request','{"title":"Pens","date":"2020-01-01","currency":"USD","amount":"100","reference":"PO-2"}');
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  perform public.business_record(w,gen_random_uuid(),'review',jsonb_build_object('record',claim,'decision','Approved'));
  perform public.business_record(w,gen_random_uuid(),'review',jsonb_build_object('record',req2,'decision','Approved'));
  begin
    perform public.business_record(w,gen_random_uuid(),'Supplier bill',invoice||jsonb_build_object('approved_request',claim,'reference','INV-92'));
    raise exception 'Reimbursement treated as supplier invoice';
  exception when others then if sqlerrm not like 'Select an unmatched%' then raise; end if; end;
  select bill_id into strict bill from public.requests where id=req2;
  perform public.business_record(w,gen_random_uuid(),'settle',jsonb_build_object('bill',bill,'amount','30','due','2020-01-01','date','2020-01-02','source','Bank transfer'));
  args:=invoice||jsonb_build_object('approved_request',req2,'reference','INV-93');
  begin
    perform public.business_record(w,gen_random_uuid(),'Supplier bill',args);
    raise exception 'Changed due date under recorded payment';
  exception when others then if sqlerrm not like 'Keep the existing due date%' then raise; end if; end;
  perform public.business_record(w,gen_random_uuid(),'Supplier bill',args||'{"date":"2020-01-01"}');
  assert (select b.amount-sum(p.amount) from public.bills b join public.payments p on b.id=p.bill_id where b.id=bill group by b.id)=70;
  perform public.business_record(w,gen_random_uuid(),'Company expense','{"title":"Fuel","date":"2020-01-01","currency":"USD","amount":"40","reference":"T100","tag":"Field","owner_entry":"ready"}');
  assert exists(select from public.bills where workspace_id=w and business_tag='Field' and business_reference='T100');
end$$;
rollback;

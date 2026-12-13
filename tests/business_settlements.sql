-- One supplier obligation, two independent finance users and an unrelated company.
begin;
set constraints all immediate;
insert into auth.users(id,email) values
  ('fc010000-0000-4000-8000-000000000001','finance-owner@example.invalid'),
  ('fc010000-0000-4000-8000-000000000002','finance-reviewer@example.invalid'),
  ('fc010000-0000-4000-8000-000000000003','finance-member@example.invalid');
insert into public.workspaces(id,owner_id,kind,name,plan,paid_through,currency,seats,business_setup_complete)
  select id,'fc010000-0000-4000-8000-000000000001','Business','Demo','Business',now()+interval '1 year','USD',4,true
  from (values ('fc020000-0000-4000-8000-000000000001'::uuid),('fc020000-0000-4000-8000-000000000002')) t(id);
insert into public.members(workspace_id,user_id,role) values
  ('fc020000-0000-4000-8000-000000000001','fc010000-0000-4000-8000-000000000002','Reviewer'),
  ('fc020000-0000-4000-8000-000000000001','fc010000-0000-4000-8000-000000000003','Member');
set local role authenticated;
do $$
declare
  w uuid:='fc020000-0000-4000-8000-000000000001'; other uuid:='fc020000-0000-4000-8000-000000000002';
  boss uuid:='fc010000-0000-4000-8000-000000000001'; reviewer uuid:='fc010000-0000-4000-8000-000000000002';
  member uuid:='fc010000-0000-4000-8000-000000000003';
  bill uuid:=gen_random_uuid(); first_id uuid:=gen_random_uuid(); command_id uuid:=gen_random_uuid();
  args jsonb; correction jsonb; other_bill uuid:=gen_random_uuid();
begin
  perform set_config('request.jwt.claim.sub',boss::text,true);
  perform public.business_record(w,bill,'Supplier bill','{"title":"Office supplies","party":"Fixture","date":"2020-02-01","currency":"USD","amount":"100.00","recurrence":"Monthly"}');
  args:=jsonb_build_object('bill',bill,'amount','30.00','due','2020-02-01','date','2020-02-02','source','Bank transfer','reference','TX-333');
  perform public.business_record(w,first_id,'settle',args);
  perform public.business_record(w,first_id,'settle',args);
  perform set_config('request.jwt.claim.sub',reviewer::text,true);
  begin
    perform public.business_record(w,gen_random_uuid(),'settle',args);
    raise exception 'Fresh command repeated the payment';
  exception when others then if sqlerrm not like 'Payment already recorded%' then raise; end if; end;
  begin
    perform public.record_payment(gen_random_uuid(),bill,'2020-02-01','2020-02-02',30,'Bank transfer',E' \ttx-333 ');
    raise exception 'Legacy payment repeated a normalized reference';
  exception when others then if sqlerrm not like 'Payment already recorded%' then raise; end if; end;
  assert (select sum(amount) from public.payments where bill_id=bill)=30;
  -- A genuine instalment with its own reference, another monthly occurrence, and a separate company still work.
  perform public.business_record(w,gen_random_uuid(),'settle',args||'{"reference":"TX-334"}');
  perform public.business_record(w,gen_random_uuid(),'settle',args||'{"due":"2020-03-01"}');
  assert (select sum(amount) from public.payments where bill_id=bill and due_date='2020-02-01')=60;
  perform set_config('request.jwt.claim.sub',boss::text,true);
  perform public.business_record(other,other_bill,'Supplier bill','{"title":"Other supplier","party":"Fixture","date":"2020-02-01","currency":"USD","amount":"100.00"}');
  perform public.business_record(other,gen_random_uuid(),'settle',args||jsonb_build_object('bill',other_bill));
  correction:=jsonb_build_object('record',first_id,'reason','Entered against the wrong invoice');
  begin
    perform public.business_record(other,gen_random_uuid(),'reverse_settlement',correction);
    raise exception 'Reversal crossed companies';
  exception when others then if sqlerrm not like 'This payment is unavailable%' then raise; end if; end;
  begin
    perform public.business_record(w,gen_random_uuid(),'reverse_settlement',correction||'{"reason":"  "}');
    raise exception 'Missing reversal reason accepted';
  exception when others then if sqlerrm not like 'Finance access and a reason%' then raise; end if; end;
  perform set_config('request.jwt.claim.sub',member::text,true);
  begin
    perform public.business_record(w,gen_random_uuid(),'reverse_settlement',correction);
    raise exception 'Member reversed a payment';
  exception when others then if sqlerrm not like 'Finance access and a reason%' then raise; end if; end;
  perform set_config('request.jwt.claim.sub',reviewer::text,true);
  perform public.business_record(w,command_id,'reverse_settlement',correction);
  perform public.business_record(w,command_id,'reverse_settlement',correction);
  assert exists(select from public.payments where id=first_id and amount=30 and recorder=boss and reference='TX-333'
    and voided_at is not null and voided_by=reviewer and void_reason=correction->>'reason' and voided_by_name is not null);
  assert not exists(select from jsonb_array_elements(public.business_book(w)->'payments') p where p->>'id'=first_id::text);
  assert exists(select from jsonb_array_elements(public.business_book(w)->'reversed_payments') p
    where p->>'id'=first_id::text and p->>'void_reason'=correction->>'reason');
  begin
    perform public.business_record(w,gen_random_uuid(),'reverse_settlement',correction);
    raise exception 'Repeated reversal accepted';
  exception when others then if sqlerrm not like 'This payment is unavailable%' then raise; end if; end;
  -- Replaying the first command cannot undo a correction. A fresh correction can reuse its reference.
  perform set_config('request.jwt.claim.sub',boss::text,true);
  perform public.business_record(w,first_id,'settle',args);
  assert (select sum(amount) from public.payments where bill_id=bill and due_date='2020-02-01' and voided_at is null)=30;
  perform public.business_record(w,gen_random_uuid(),'settle',args);
  perform public.business_record(w,gen_random_uuid(),'settle',args||'{"amount":"40","reference":""}');
  assert (select sum(amount) from public.payments where bill_id=bill and due_date='2020-02-01' and voided_at is null)=100;
  begin
    perform public.business_record(w,gen_random_uuid(),'settle',args||'{"amount":"1","reference":"TX-335"}');
    raise exception 'Exceeded outstanding balance';
  exception when others then if sqlerrm not like 'Check the paid date%' then raise; end if; end;
  perform public.business_record(w,gen_random_uuid(),'settle',args||'{"due":"2020-03-01","reference":null}');
  begin
    perform public.business_record(w,gen_random_uuid(),'settle',args||'{"due":"2020-03-01","reference":"  "}');
    raise exception 'Repeated payment without reference was accepted';
  exception when others then if sqlerrm not like 'Payment already recorded%' then raise; end if; end;
end$$;
reset role;
-- Exercise a company-local date on the other side of midnight from the database.
update public.workspaces set business_preferences=jsonb_build_object('timezone',
  case when (now() at time zone 'Pacific/Kiritimati')::date<>current_date then 'Pacific/Kiritimati' else 'Etc/GMT+12' end)
  where id='fc020000-0000-4000-8000-000000000001';
set local role authenticated;
do $$declare w uuid:='fc020000-0000-4000-8000-000000000001'; b uuid:=gen_random_uuid(); d date;
begin
  select (now() at time zone (business_preferences->>'timezone'))::date into strict d from public.workspaces where id=w;
  perform public.business_record(w,b,'Supplier bill',jsonb_build_object('title','Local purchase','party','Fixture','amount','10','currency','USD','date',d));
  perform public.record_payment(gen_random_uuid(),b,d,d,5,'Card','Fixture');
  begin
    perform public.record_payment(gen_random_uuid(),b,d,d+1,5,'Card','Future');
    raise exception 'Future local date accepted';
  exception when others then if sqlerrm not like 'Check the paid date%' then raise; end if; end;
end$$;
rollback;

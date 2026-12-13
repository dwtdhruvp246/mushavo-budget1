-- A reimbursement belongs to the claimant. Review and payment entry are separate actions.
begin;
set constraints all immediate;
insert into auth.users(id,email,raw_user_meta_data) values
  ('cd010000-0000-4000-8000-000000000001','cashier@example.invalid','{"full_name":"Company Cashier"}'),
  ('cd010000-0000-4000-8000-000000000002','claimant@example.invalid','{"full_name":"Fictional Employee"}'),
  ('cd010000-0000-4000-8000-000000000003','manager@example.invalid','{"full_name":"Company Manager"}'),
  ('cd010000-0000-4000-8000-000000000004','colleague@example.invalid','{}');
insert into public.workspaces(id,owner_id,kind,name,plan,paid_through,currency,seats,business_setup_complete) values
  ('cd020000-0000-4000-8000-000000000001','cd010000-0000-4000-8000-000000000001','Business','First company','Business',now()+interval '1 year','USD',4,true),
  ('cd020000-0000-4000-8000-000000000002','cd010000-0000-4000-8000-000000000004','Business','Second company','Business',now()+interval '1 year','USD',4,true);
insert into public.members(workspace_id,user_id,role) values
  ('cd020000-0000-4000-8000-000000000001','cd010000-0000-4000-8000-000000000002','Member'),
  ('cd020000-0000-4000-8000-000000000001','cd010000-0000-4000-8000-000000000003','Reviewer'),
  ('cd020000-0000-4000-8000-000000000001','cd010000-0000-4000-8000-000000000004','Member');

set local role authenticated;
do $$
declare
  w uuid:='cd020000-0000-4000-8000-000000000001';
  other_company uuid:='cd020000-0000-4000-8000-000000000002';
  claim uuid:=gen_random_uuid(); details jsonb; entry jsonb; book jsonb;
begin
  perform set_config('request.jwt.claim.sub','cd010000-0000-4000-8000-000000000002',true);
  perform public.business_record(w,claim,'Employee claim',
    '{"title":"Travel","amount":"17.50","currency":"USD","date":"2020-02-01","source":"Cash","claimant_name":"Do not trust"}');
  assert public.business_book(other_company) is null;
  perform set_config('request.jwt.claim.sub','cd010000-0000-4000-8000-000000000003',true);
  details:=public.business_book(w)->'requests'->0;
  assert details->>'claimant_name'='Fictional Employee', 'Employee identity missing at approval';
  assert details->>'reviewer_name' is null;
  perform public.business_record(w,gen_random_uuid(),'review',jsonb_build_object('record',claim,'decision','Approved'));
  perform set_config('request.jwt.claim.sub','cd010000-0000-4000-8000-000000000001',true);
  details:=public.business_book(w)->'requests'->0;
  assert details->>'reviewer_name'='Company Manager' and details->>'reviewed_at' is not null;
  entry:=jsonb_build_object('bill',details->>'bill_id','due','2020-02-01','date','2020-02-02','source','Card','amount','8.50');
  perform public.business_record(w,gen_random_uuid(),'settle',entry);
  perform public.business_record(w,gen_random_uuid(),'settle',entry||'{"amount":"9.00"}'::jsonb);
  perform set_config('request.jwt.claim.sub','cd010000-0000-4000-8000-000000000002',true);
  book:=public.business_book(w);
  assert jsonb_array_length(book->'payments')=2 and book->'payments'->0->>'recorder_name'='Company Cashier';
  assert book->'requests'->0->>'claimant_name'='Fictional Employee' and book->'requests'->0->>'reviewer_name'='Company Manager';
  perform set_config('request.jwt.claim.sub','cd010000-0000-4000-8000-000000000004',true);
  book:=public.business_book(w);
  assert book->'requests'='[]' and book->'payments'='[]' and book->'bills'='[]', 'Other employee saw the claim';
  assert public.business_book(other_company)->'requests'='[]';
end $$;

-- Historical records must still identify the payee after their departure.
reset role;
update auth.users set raw_user_meta_data='{"full_name":"Changed name"}' where id='cd010000-0000-4000-8000-000000000002';
delete from public.members where workspace_id='cd020000-0000-4000-8000-000000000001';
set local role authenticated;
do $$
declare w uuid:='cd020000-0000-4000-8000-000000000001'; details jsonb;
begin
  perform set_config('request.jwt.claim.sub','cd010000-0000-4000-8000-000000000001',true);
  details:=public.business_book(w)->'requests'->0;
  assert details->>'claimant_name'='Fictional Employee' and details->>'reviewer_name'='Company Manager';
  perform set_config('request.jwt.claim.sub','cd010000-0000-4000-8000-000000000002',true);
  assert public.business_book(w) is null;
end $$;
rollback;

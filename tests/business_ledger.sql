begin;
set constraints all immediate;
insert into auth.users(id,email) values
  ('ed010000-0000-4000-8000-000000000001','ledger-owner@example.invalid'),
  ('ed010000-0000-4000-8000-000000000002','ledger-employee@example.invalid'),
  ('ed010000-0000-4000-8000-000000000003','ledger-other@example.invalid');
insert into public.workspaces(id,owner_id,kind,name,plan,paid_through,currency,seats)
  values('ed020000-0000-4000-8000-000000000001','ed010000-0000-4000-8000-000000000001','Business','Company','Business',now()+interval '1 year','USD',4);
insert into public.members(workspace_id,user_id,role) values
  ('ed020000-0000-4000-8000-000000000001','ed010000-0000-4000-8000-000000000002','Member');
set local role authenticated;
select set_config('request.jwt.claim.sub','ed010000-0000-4000-8000-000000000001',true);
select public.save_business_setup('ed020000-0000-4000-8000-000000000001',2,'{"name":"Warehouse","currency":"USD","enabled":"ZAR","timezone":"UTC"}');
select public.save_business_setup('ed020000-0000-4000-8000-000000000001',3,'{"categories":"Travel,Sales"}');
select public.save_business_setup('ed020000-0000-4000-8000-000000000001',4,'{"tags":"Field"}');
select public.save_business_setup('ed020000-0000-4000-8000-000000000001',4,'{"draft_title":"Draft order"}',true);
select public.business_record('ed020000-0000-4000-8000-000000000001','ed030000-0000-4000-8000-000000000001','Income received',
 '{"title":"Customer settlement","amount":"80.20","currency":"USD","date":"2020-02-01","source":"Bank transfer","party":"Customer","category":"Sales"}');
select public.business_record('ed020000-0000-4000-8000-000000000001','ed030000-0000-4000-8000-000000000001','Income received',
 '{"title":"Customer settlement","amount":"80.20","currency":"USD","date":"2020-02-01","source":"Bank transfer","party":"Customer","category":"Sales"}');
select public.business_record('ed020000-0000-4000-8000-000000000001','ed030000-0000-4000-8000-000000000002','Supplier bill',
 '{"title":"Private order","party":"Supplier","amount":"18","currency":"ZAR","reporting_amount":"1","date":"2020-02-01"}');
select set_config('request.jwt.claim.sub','ed010000-0000-4000-8000-000000000002',true);
do $$declare w uuid:='ed020000-0000-4000-8000-000000000001'; b jsonb;
begin
  b:=public.business_book(w);
  if b is null or b->'income'<>'[]'::jsonb or b->'bills'<>'[]'::jsonb or b->'setup'<>'null'::jsonb then
    raise exception 'Member can see another person’s company finances or setup';end if;
  begin
    perform public.business_record(w,gen_random_uuid(),'Income received','{"title":"Private","currency":"USD","amount":"10","party":"A","source":"Card","date":"2020-02-01"}');
    raise exception 'Unexpected member income creation';exception when others then
    if sqlerrm <> 'Company finance access is required.' then raise;end if;
  end;
end$$;
select public.business_record('ed020000-0000-4000-8000-000000000001','ed030000-0000-4000-8000-000000000003','Employee claim',
 '{"title":"Train ticket","amount":"17.50","currency":"USD","date":"2020-02-01","source":"Cash","category":"Travel"}');
select set_config('request.jwt.claim.sub','ed010000-0000-4000-8000-000000000001',true);
select public.business_record('ed020000-0000-4000-8000-000000000001','ed030000-0000-4000-8000-000000000004','review',
 '{"record":"ed030000-0000-4000-8000-000000000003","decision":"Approved"}');
do $$declare w uuid:='ed020000-0000-4000-8000-000000000001'; b uuid; args jsonb;
begin
  select bill_id into strict b from public.requests where id='ed030000-0000-4000-8000-000000000003' and status='Approved';
  args:=jsonb_build_object('bill',b,'amount','8.50','due','2020-02-01','date','2020-02-02','source','Card');
  perform public.business_record(w,'ed030000-0000-4000-8000-000000000005','settle',args);
  perform public.business_record(w,'ed030000-0000-4000-8000-000000000005','settle',args);
  perform public.business_record(w,gen_random_uuid(),'settle',args||'{"amount":"9.00"}'::jsonb);
  if (select count(*) from public.payments where bill_id=b)<>2 or (select sum(amount) from public.payments where bill_id=b)<>17.50 then
    raise exception 'Duplicate or incorrect settlement';end if;
  if jsonb_array_length(public.business_book(w)->'income')<>1 then raise exception 'Income retry duplicated';end if;
end$$;
select public.business_record('ed020000-0000-4000-8000-000000000001','ed030000-0000-4000-8000-000000000006','void',
 '{"record":"ed030000-0000-4000-8000-000000000001","reason":"Duplicate customer remittance"}');
select set_config('request.jwt.claim.sub','ed010000-0000-4000-8000-000000000003',true);
do $$begin
  if public.business_book('ed020000-0000-4000-8000-000000000001') is not null then raise exception 'Unrelated user has company access';end if;
end$$;
select set_config('request.jwt.claim.sub','ed010000-0000-4000-8000-000000000001',true);
insert into public.invites(workspace_id,email,role) values('ed020000-0000-4000-8000-000000000001','new-company-member@example.invalid','Member');
reset role;
insert into auth.users(id,email) values('ed010000-0000-4000-8000-000000000004','new-company-member@example.invalid');
insert into auth.sessions(id,user_id,created_at,updated_at) values(
  'ed040000-0000-4000-8000-000000000001','ed010000-0000-4000-8000-000000000004',now(),now());
set local role authenticated;
select set_config('request.jwt.claim.sub','ed010000-0000-4000-8000-000000000004',true);
do $$begin
  assert public.family_notifications()='[]'::jsonb;
  assert not exists(select from public.invites where workspace_id='ed020000-0000-4000-8000-000000000001');
end$$;
select set_config('request.jwt.claims',jsonb_build_object('session_id','ed040000-0000-4000-8000-000000000001','email','new-company-member@example.invalid',
  'amr',jsonb_build_array(jsonb_build_object('method','magiclink','timestamp',floor(extract(epoch from now())))))::text,true);
select public.verify_invitation_mailbox();
do $$declare invite jsonb; w uuid:='ed020000-0000-4000-8000-000000000001';
begin
  invite:=public.family_notifications()->0;
  if invite->>'kind' is distinct from 'Business' or invite->>'workspace_name' is distinct from 'Warehouse' then raise exception 'Missing company invitation';end if;
  if public.business_book(w) is not null then raise exception 'Invitation exposed financial activity before acceptance';end if;
  perform public.accept_invite((invite->>'id')::uuid);
  perform public.accept_invite((invite->>'id')::uuid);
  if public.member_role(w) is distinct from 'Member' or jsonb_array_length(public.family_notifications())<>0 then raise exception 'Invitation acceptance failed';end if;
end$$;
select set_config('request.jwt.claims','{}',true);
do $$begin
  assert public.member_role('ed020000-0000-4000-8000-000000000001') is null;
  assert public.business_book('ed020000-0000-4000-8000-000000000001') is null;
  assert not exists(select from public.members where workspace_id='ed020000-0000-4000-8000-000000000001');
  begin perform public.billing_summary('ed020000-0000-4000-8000-000000000001'); raise exception 'Unverified session retained billing access'; exception when no_data_found then null; end;
end$$;
select set_config('request.jwt.claim.sub','ed010000-0000-4000-8000-000000000001',true);
select public.company_member_role('ed020000-0000-4000-8000-000000000001','ed010000-0000-4000-8000-000000000004','Viewer');
select public.remove_member('ed020000-0000-4000-8000-000000000001','ed010000-0000-4000-8000-000000000004');
select set_config('request.jwt.claim.sub','ed010000-0000-4000-8000-000000000004',true);
do $$begin
  if public.business_book('ed020000-0000-4000-8000-000000000001') is not null then raise exception 'Removed member retained company access';end if;
end$$;
rollback;

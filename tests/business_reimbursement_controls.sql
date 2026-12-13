-- A finance user can claim expenses, but a colleague must handle the payout.
-- Test an older company and one tracking balances, with the same display name
-- for the two finance users to ensure the rule depends on identity.
begin;
set constraints all immediate;
do $$begin
  assert not has_function_privilege('authenticated','mushavo_internal.check_reimbursement_actor()','execute');
  assert not has_function_privilege('anon','mushavo_internal.check_reimbursement_actor()','execute');
end$$;
insert into auth.users(id,email,raw_user_meta_data) values
  ('cf010000-0000-4000-8000-000000000001','owner@example.invalid','{"full_name":"Alex"}'),
  ('cf010000-0000-4000-8000-000000000002','reviewer@example.invalid','{"full_name":"Alex"}');
insert into public.workspaces(id,owner_id,kind,name,plan,paid_through,currency,seats,business_setup_complete)
  select ('cf020000-0000-4000-8000-00000000000'||n)::uuid,'cf010000-0000-4000-8000-000000000001',
    'Business','Claims '||n,'Business',now()+interval '1 year','USD',2,true
  from generate_series(1,2) n;
insert into public.members(workspace_id,user_id,role) values
  ('cf020000-0000-4000-8000-000000000001','cf010000-0000-4000-8000-000000000002','Reviewer'),
  ('cf020000-0000-4000-8000-000000000002','cf010000-0000-4000-8000-000000000002','Reviewer');

-- One reimbursement already exists before the second company's opening.
set local role authenticated;
do $$
declare w uuid:='cf020000-0000-4000-8000-000000000002'; claim uuid:=gen_random_uuid(); bill uuid;
begin
  perform set_config('request.jwt.claim.sub','cf010000-0000-4000-8000-000000000002',true);
  perform public.business_record(w,claim,'Employee claim',
    '{"title":"Fuel","amount":"12","currency":"USD","date":"2019-12-20","source":"Cash"}');
  perform set_config('request.jwt.claim.sub','cf010000-0000-4000-8000-000000000001',true);
  perform public.business_record(w,gen_random_uuid(),'review',jsonb_build_object('record',claim,'decision','Approved'));
  select bill_id into strict bill from public.requests where id=claim;
  perform public.record_payment('cf040000-0000-4000-8000-000000000001',bill,'2019-12-20','2019-12-21',12,'Cash','Earlier');
end$$;
reset role;
insert into mushavo_internal.business_accounts(id,workspace_id,name,kind,currency,opening,opening_date,created_by)
  values('cf030000-0000-4000-8000-000000000001','cf020000-0000-4000-8000-000000000002','Till','Cash','USD',100,
    '2020-01-01','cf010000-0000-4000-8000-000000000001');

set local role authenticated;
do $$
declare
  boss uuid:='cf010000-0000-4000-8000-000000000001';
  reviewer uuid:='cf010000-0000-4000-8000-000000000002';
  till uuid:='cf030000-0000-4000-8000-000000000001';
  w uuid; claimant uuid; colleague uuid; claim uuid; bill uuid; payment uuid; correction uuid;
  entry jsonb; reversal jsonb; snapshot jsonb;
  denial constant text:='Another Owner or Reviewer must record or reverse your reimbursement.';
begin
  for n in 1..2 loop
    w:=('cf020000-0000-4000-8000-00000000000'||n)::uuid;
    foreach claimant in array array[boss,reviewer] loop
      colleague:=case when claimant=boss then reviewer else boss end;
      claim:=gen_random_uuid(); payment:=gen_random_uuid(); correction:=gen_random_uuid();
      perform set_config('request.jwt.claim.sub',claimant::text,true);
      perform public.business_record(w,claim,'Employee claim',
        '{"title":"Travel","amount":"17.50","currency":"USD","date":"2020-02-01","source":"Cash"}');
      perform set_config('request.jwt.claim.sub',colleague::text,true);
      perform public.business_record(w,gen_random_uuid(),'review',jsonb_build_object('record',claim,'decision','Approved'));
      select bill_id into strict bill from public.requests where id=claim;
      entry:=jsonb_build_object('bill',bill,'due','2020-02-01','date','2020-02-02','source','Cash','amount','8.50');
      if n=2 then entry:=entry||jsonb_build_object('account',till); end if;
      perform set_config('request.jwt.claim.sub',claimant::text,true);
      snapshot:=public.business_book(w);
      begin
        perform public.business_record(w,payment,'settle',entry||jsonb_build_object('creator',colleague));
        assert false, 'Claimant recorded their own reimbursement';
      exception when raise_exception then if sqlerrm<>denial then raise; end if; end;
      if n=1 then
        begin
          perform public.record_payment(payment,bill,'2020-02-01','2020-02-02',8.50,'Cash','Legacy',colleague);
          assert false, 'Legacy form accepted a claimant as recorder with a different payer';
        exception when raise_exception then if sqlerrm<>denial then raise; end if; end;
      end if;
      assert public.business_book(w)=snapshot, 'Rejected payment left a change in the ledger';

      -- A two-person company can use the approver to record and reverse the payment.
      perform set_config('request.jwt.claim.sub',colleague::text,true);
      perform public.business_record(w,payment,'settle',entry);
      perform public.business_record(w,payment,'settle',entry);
      assert exists(select from public.payments where id=payment and recorder=colleague and voided_at is null);
      perform set_config('request.jwt.claim.sub',claimant::text,true);
      snapshot:=public.business_book(w);
      if n=2 then assert (snapshot#>>'{cashbook,accounts,0,balance}')::numeric=91.50; end if;
      reversal:=jsonb_build_object('record',payment,'reason','Correct amount');
      begin
        perform public.business_record(w,correction,'reverse_settlement',reversal);
        assert false, 'Claimant reversed their own reimbursement';
      exception when raise_exception then if sqlerrm<>denial then raise; end if; end;
      assert public.business_book(w)=snapshot, 'Rejected reversal changed the ledger';
      perform set_config('request.jwt.claim.sub',colleague::text,true);
      perform public.business_record(w,correction,'reverse_settlement',reversal);
      assert exists(select from public.payments where id=payment and voided_by=colleague and voided_at is not null);
      if n=2 then assert (public.business_book(w)#>>'{cashbook,accounts,0,balance}')::numeric=100; end if;
    end loop;
  end loop;

  -- An earlier payment has no linked cash entry, but the same claimant rule applies.
  w:='cf020000-0000-4000-8000-000000000002';
  reversal:='{"record":"cf040000-0000-4000-8000-000000000001","reason":"Historical correction"}';
  perform set_config('request.jwt.claim.sub',reviewer::text,true);
  begin
    perform public.business_record(w,gen_random_uuid(),'reverse_settlement',reversal);
    assert false, 'Claimant reversed a payment from before tracking';
  exception when raise_exception then if sqlerrm<>denial then raise; end if; end;
  perform set_config('request.jwt.claim.sub',boss::text,true);
  perform public.business_record(w,gen_random_uuid(),'reverse_settlement',reversal);
  assert (public.business_book(w)#>>'{cashbook,accounts,0,balance}')::numeric=100;

  -- A genuine company-paid expense does not reimburse the submitting owner.
  bill:=gen_random_uuid();
  perform public.business_record(w,bill,'Company expense',
    '{"title":"Company supplies","amount":"8.50","currency":"USD","date":"2020-02-01","owner_entry":"ready"}');
  payment:=gen_random_uuid();
  perform public.business_record(w,payment,'settle',entry||jsonb_build_object('bill',bill));
  assert (public.business_book(w)#>>'{cashbook,accounts,0,balance}')::numeric=91.50;
  perform public.business_record(w,gen_random_uuid(),'reverse_settlement',jsonb_build_object('record',payment,'reason','Correction'));
  assert (public.business_book(w)#>>'{cashbook,accounts,0,balance}')::numeric=100;
end$$;
rollback;

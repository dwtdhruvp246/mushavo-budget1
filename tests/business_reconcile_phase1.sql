-- Isolated fixtures only. Use the authenticated public commands in both companies.
begin;
set constraints all immediate;
insert into auth.users(id,email)
  select ('bb880000-0000-4000-8000-00000000000'||n)::uuid,'business-restore-'||n||'@example.invalid'
  from generate_series(1,4) n;
insert into public.workspaces(id,owner_id,kind,name,plan,paid_through,currency,seats,business_setup_complete)
  select ('bb880001-0000-4000-8000-00000000000'||n)::uuid,'bb880000-0000-4000-8000-000000000001',
    'Business','Reconciliation '||n,'Business',now()+interval '1 year','USD',5,true
  from generate_series(1,2) n;
insert into public.members(workspace_id,user_id,role)
  select 'bb880001-0000-4000-8000-000000000001'::uuid,('bb880000-0000-4000-8000-00000000000'||n)::uuid,role
  from (values(2,'Reviewer'),(3,'Member'),(4,'Viewer')) t(n,role);

create function pg_temp.reject_correction(w uuid,op text,vals jsonb,scenario text,cmd uuid default gen_random_uuid())
returns void language plpgsql as $$
begin
  begin
    perform public.business_account_action(w,cmd,op,vals);
  exception when raise_exception or insufficient_privilege or no_data_found then return;
  end;
  raise exception 'Unexpected success for %',scenario;
end$$;
create function pg_temp.read_account(w uuid,acct uuid) returns jsonb language sql as $$
  select a from jsonb_array_elements(public.business_account_book(w)->'accounts') a where a->>'id'=acct::text
$$;

set local role authenticated;
do $$
declare
  w uuid:='bb880001-0000-4000-8000-000000000001'; other uuid:='bb880001-0000-4000-8000-000000000002';
  boss uuid:='bb880000-0000-4000-8000-000000000001';
  acct uuid:=gen_random_uuid(); till uuid:=gen_random_uuid(); spare uuid:=gen_random_uuid();
  draft uuid:=gen_random_uuid(); debit uuid:=gen_random_uuid(); credit uuid:=gen_random_uuid();
  first_check uuid:=gen_random_uuid(); last_check uuid:=gen_random_uuid(); archive_cmd uuid:=gen_random_uuid();
  restore_cmd uuid:=gen_random_uuid(); xfer uuid:=gen_random_uuid(); fee_id uuid; fee_cmd uuid:=gen_random_uuid();
  vals jsonb; base jsonb; archived jsonb; restored jsonb; checked jsonb; n int;
begin
  perform set_config('request.jwt.claim.sub',boss::text,true);
  perform public.business_opening_action(w,draft,'save',jsonb_build_object(
    'date','2020-03-01','version',null,'accounts',jsonb_build_array(jsonb_build_object(
      'id',acct,'name','Main','kind','Bank','opening','0','currency','USD',
      'reference','Opening statement','verified',true)),'assignments','[]'::jsonb));
  perform public.business_opening_action(w,gen_random_uuid(),'activate',jsonb_build_object('version',draft,'confirmed',true));
  perform public.business_account_action(w,till,'create',
    '{"name":"Till","kind":"Cash","currency":"USD","opening":"100","opening_date":"2020-03-01"}');
  base:=jsonb_build_object('account',acct);
  perform public.business_account_action(w,credit,'funds',base||
    '{"date":"2020-03-01","amount":"100","kind":"contribution","reference":"INITIAL","notes":"Owner investment"}');
  perform public.business_account_action(w,debit,'funds',base||
    '{"date":"2020-03-02","amount":"100","kind":"drawing","reference":"D1","notes":"Owner withdrawal"}');
  assert (pg_temp.read_account(w,acct)->>'balance')::numeric=0;
  perform pg_temp.reject_correction(w,'archive',base,'zero balance with no sign-off');
  checked:=base||jsonb_build_object('date','2020-03-01','version',null,'prior',null,'basis','100','actual','100',
    'items',jsonb_build_array(jsonb_build_object('entry',credit,'cleared',true)),'notes','First count','close','yes');
  perform public.business_account_action(w,first_check,'check',checked);
  perform pg_temp.reject_correction(w,'archive',base,'entry after latest sign-off');
  checked:=checked||jsonb_build_object('date','2020-03-02','version',first_check,'prior',first_check,
    'basis','0','actual','0','items',jsonb_build_array(jsonb_build_object('entry',debit,'cleared',true)));
  perform public.business_account_action(w,last_check,'check',checked);
  perform public.business_account_action(w,archive_cmd,'archive',base);
  archived:=pg_temp.read_account(w,acct);
  assert (archived->>'archived')::boolean and archived->>'archived_at' is not null;

  vals:=base||jsonb_build_object('name','Main','reason','Resume this account','archived_at',archived->>'archived_at');
  perform pg_temp.reject_correction(other,'restore',vals,'different company');
  perform pg_temp.reject_correction(w,'restore',vals||'{"reason":" "}','missing reason');
  perform pg_temp.reject_correction(w,'restore',vals||'{"archived_at":"2020-05-10T00:00:00Z"}','stale archive');
  for n in 2..4 loop
    perform set_config('request.jwt.claim.sub','bb880000-0000-4000-8000-00000000000'||n,true);
    perform pg_temp.reject_correction(w,'restore',vals,'non-owner restore');
  end loop;
  perform set_config('request.jwt.claim.sub',boss::text,true);
  perform public.business_account_action(w,spare,'create',
    '{"name":"Main","kind":"Bank","currency":"USD","opening":"0","opening_date":"2020-03-01"}');
  perform pg_temp.reject_correction(w,'restore',vals,'reused account name');
  vals:=vals||'{"name":"Main restored"}';
  perform public.business_account_action(w,restore_cmd,'restore',vals);
  perform public.business_account_action(w,restore_cmd,'restore',vals);
  perform public.business_account_action(w,archive_cmd,'archive',base);
  perform pg_temp.reject_correction(w,'restore',vals||'{"reason":"Changed retry"}','changed restore',restore_cmd);
  restored:=pg_temp.read_account(w,acct);
  assert not (restored->>'archived')::boolean and (restored->>'balance')::numeric=0;
  assert restored->>'name'='Main restored' and jsonb_array_length(restored->'restore_history')=1;
  assert restored#>>'{restore_history,0,previous_name}'='Main' and restored#>>'{restore_history,0,actor}'=boss::text;
  assert restored#>>'{restore_history,0,reason}'='Resume this account';
  perform pg_temp.reject_correction(w,'reverse_funds',jsonb_build_object('entry',debit,'reason','Period locked'),'sign-off survived restore');

  -- A fee may remain on a cancelled transfer. The original company and its owner
  -- must still be checked, and only the fee must change on reversal.
  perform public.business_account_action(w,xfer,'transfer',jsonb_build_object(
    'account',till,'to',acct,'amount','20','date','2020-03-03','reference','MOV-1','fee','2'));
  select (e->>'id')::uuid into strict fee_id from jsonb_array_elements(public.business_account_book(w)->'entries') e
    where e->>'kind'='fee' and e->>'transfer_id'=xfer::text;
  vals:=jsonb_build_object('entry',fee_id,'reason','Fee entered in error');
  perform pg_temp.reject_correction(w,'reverse_fee',vals,'active transfer');
  perform public.business_account_action(w,gen_random_uuid(),'reverse',jsonb_build_object('transfer',xfer,'reason','Transfer cancelled'));
  assert (pg_temp.read_account(w,till)->>'balance')::numeric=98;
  assert (pg_temp.read_account(w,acct)->>'balance')::numeric=0;
  perform pg_temp.reject_correction(other,'reverse_fee',vals,'another company fee');
  perform pg_temp.reject_correction(w,'reverse_fee',vals||'{"reason":" "}','fee reason');
  perform pg_temp.reject_correction(w,'reverse_fee',vals||jsonb_build_object('entry',debit),'non-fee entry');
  for n in 2..4 loop
    perform set_config('request.jwt.claim.sub','bb880000-0000-4000-8000-00000000000'||n,true);
    perform pg_temp.reject_correction(w,'reverse_fee',vals,'non-owner correction');
    if n>2 then assert public.business_account_book(w) is null; end if;
  end loop;
  perform set_config('request.jwt.claim.sub',boss::text,true);
  perform public.business_account_action(w,gen_random_uuid(),'check',jsonb_build_object(
    'account',till,'date','2020-03-03','version',null,'prior',null,'basis','98','actual','98','notes','Till evidence',
    'close','yes','items',jsonb_build_array(jsonb_build_object('entry',fee_id,'cleared',true))));
  perform pg_temp.reject_correction(w,'reverse_fee',vals,'signed-off fee');
  perform public.business_account_action(w,gen_random_uuid(),'reopen',jsonb_build_object(
    'account',till,'date','2020-03-03','reason','Review incorrect transfer fee'));
  perform public.business_account_action(w,fee_cmd,'reverse_fee',vals);
  perform public.business_account_action(w,fee_cmd,'reverse_fee',vals);
  perform pg_temp.reject_correction(w,'reverse_fee',vals,'duplicate fee reversal');
  assert (pg_temp.read_account(w,till)->>'balance')::numeric=100;
  assert (pg_temp.read_account(w,acct)->>'balance')::numeric=0;
  assert (select count(*)=3 from jsonb_array_elements(public.business_account_book(w)->'entries') e
    where e->>'transfer_id'=xfer::text and e->>'reversed_at' is not null);
  assert exists(select from jsonb_array_elements(public.business_account_book(w)->'entries') e
    where e->>'id'=fee_id::text and e->>'reversed_by'=boss::text and e->>'reason'='Fee entered in error');
end$$;
rollback;

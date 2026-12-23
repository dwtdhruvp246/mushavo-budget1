-- Duplicate confirmation must be transactional across company receipts,
-- their account postings and the command ID. Only fictional records are used.
begin;
set constraints all immediate;
insert into auth.users(id,email)
  select ('bb910000-0000-4000-8000-00000000000'||n)::uuid,'business-income-'||n||'@example.invalid'
  from generate_series(1,4) n;
insert into public.workspaces(id,owner_id,kind,name,plan,paid_through,currency,additional_currencies,seats,business_setup_complete)
  select ('bb910001-0000-4000-8000-00000000000'||n)::uuid,'bb910000-0000-4000-8000-000000000001',
    'Business','Income '||n,'Business',now()+interval '1 year','USD',array['ZAR'],5,true
  from generate_series(1,2) n;
insert into public.members(workspace_id,user_id,role)
  select 'bb910001-0000-4000-8000-000000000001'::uuid,('bb910000-0000-4000-8000-00000000000'||n)::uuid,role
  from (values(2,'Reviewer'),(3,'Member'),(4,'Viewer')) t(n,role);
create function pg_temp.income_warning(w uuid,cmd uuid,vals jsonb)
returns void language plpgsql as $$
begin
  begin
    perform public.business_record(w,cmd,'Income received',vals);
  exception when sqlstate 'MB412' then return;
  end;
  raise exception 'Matching receipt was saved without confirmation';
end$$;

set local role authenticated;
do $$
declare
  w uuid:='bb910001-0000-4000-8000-000000000001'; other uuid:='bb910001-0000-4000-8000-000000000002';
  boss uuid:='bb910000-0000-4000-8000-000000000001'; reviewer uuid:='bb910000-0000-4000-8000-000000000002';
  first_id uuid:=gen_random_uuid(); original uuid:=gen_random_uuid(); second_id uuid:=gen_random_uuid();
  bank uuid:=gen_random_uuid(); till uuid:=gen_random_uuid(); draft uuid:=gen_random_uuid();
  sale jsonb:='{"title":"Sale","party":"Client One","currency":"USD","amount":"75.00","date":"2020-01-01","source":"Bank transfer"}';
  vals jsonb; another jsonb; bk jsonb; n int;
begin
  perform set_config('request.jwt.claim.sub',boss::text,true);
  -- Two null accounts can match. Different companies and currencies cannot.
  perform public.business_record(w,first_id,'Income received',sale);
  perform public.business_record(w,first_id,'Income received',sale);
  perform pg_temp.income_warning(w,gen_random_uuid(),sale||'{"reference":"  "}');
  perform public.business_record(other,gen_random_uuid(),'Income received',sale);
  perform public.business_record(w,gen_random_uuid(),'Income received',sale||'{"currency":"ZAR","reporting_amount":"4.50"}');
  perform public.business_record(w,gen_random_uuid(),'void',jsonb_build_object('record',first_id,'reason','Incorrect first value'));
  perform public.business_record(w,gen_random_uuid(),'Income received',sale);
  assert jsonb_array_length(public.business_book(w)->'income')=3;

  perform public.business_opening_action(w,draft,'save',jsonb_build_object(
    'date','2020-01-02','version',null,'accounts',jsonb_build_array(jsonb_build_object(
      'id',bank,'name','Main','kind','Bank','opening','0','currency','USD',
      'reference','Opening statement','verified',true)),'assignments','[]'::jsonb));
  perform public.business_opening_action(w,gen_random_uuid(),'activate',jsonb_build_object('version',draft,'confirmed',true));
  perform public.business_account_action(w,till,'create',
    '{"name":"Till","kind":"Cash","currency":"USD","opening":"0","opening_date":"2020-01-02"}');

  vals:=sale||jsonb_build_object('account',bank,'date','2020-01-02','reference','REF-1');
  perform public.business_record(w,original,'Income received',vals);
  another:=vals||'{"party":"  CLIENT   one ","reference":" ref -1 ","title":"Second deposit","source":"Cash","amount":"75"}';
  perform set_config('request.jwt.claim.sub',reviewer::text,true);
  perform pg_temp.income_warning(w,second_id,another);
  perform pg_temp.income_warning(w,second_id,another||'{"separate_income":"no"}');
  bk:=public.business_book(w);
  assert jsonb_array_length(bk->'income')=4 and jsonb_array_length(bk#>'{cashbook,entries}')=1;
  assert (bk#>>'{cashbook,accounts,0,balance}')::numeric=75;
  another:=another||'{"separate_income":"yes"}';
  perform public.business_record(w,second_id,'Income received',another);
  perform public.business_record(w,second_id,'Income received',another);
  begin
    perform public.business_record(w,second_id,'Income received',another||'{"amount":"77"}');
    assert false,'Changed retry was accepted';
  exception when raise_exception then assert sqlerrm like 'This action identifier was already used%'; end;
  perform set_config('request.jwt.claim.sub',boss::text,true);
  perform public.business_record(w,original,'Income received',vals);
  bk:=public.business_book(w);
  assert jsonb_array_length(bk->'income')=5 and jsonb_array_length(bk#>'{cashbook,entries}')=2;
  assert (bk#>>'{cashbook,accounts,0,balance}')::numeric=150;
  perform public.business_record(w,gen_random_uuid(),'Income received',vals||jsonb_build_object('account',till));
  perform public.business_record(w,gen_random_uuid(),'Income received',vals||'{"amount":"75.01"}');
  perform public.business_record(w,gen_random_uuid(),'Income received',vals||'{"party":"Client Two"}');
  perform public.business_record(w,gen_random_uuid(),'Income received',vals||'{"date":"2020-01-03"}');
  perform public.business_record(w,gen_random_uuid(),'Income received',vals||'{"reference":"REF-2"}');
  for n in 3..4 loop
    perform set_config('request.jwt.claim.sub','bb910000-0000-4000-8000-00000000000'||n,true);
    begin
      perform public.business_record(w,gen_random_uuid(),'Income received',another);
      assert false,'Confirmation cannot grant finance access';
    exception when raise_exception or no_data_found or insufficient_privilege then null; end;
  end loop;
  perform set_config('request.jwt.claim.sub',boss::text,true);
  assert jsonb_array_length(public.business_book(w)#>'{cashbook,entries}')=7;
end$$;
rollback;

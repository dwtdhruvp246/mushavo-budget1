-- Two fictional companies exercise the same authenticated actions as the ledger.
begin;
set constraints all immediate;
insert into auth.users(id,email)
  select ('dc010000-0000-4000-8000-00000000000'||n)::uuid,'daily-'||n||'@example.invalid'
  from generate_series(1,5) n;
insert into public.workspaces(id,owner_id,kind,name,plan,paid_through,currency,seats,business_setup_complete)
  select ('dc020000-0000-4000-8000-00000000000'||n)::uuid,'dc010000-0000-4000-8000-000000000001',
    'Business','Daily check '||n,'Business',now()+interval '1 year','USD',5,true
  from generate_series(1,2) n;
insert into public.members(workspace_id,user_id,role)
  select 'dc020000-0000-4000-8000-000000000001'::uuid,('dc010000-0000-4000-8000-00000000000'||n)::uuid,role
  from (values(2,'Reviewer'),(3,'Member'),(4,'Viewer')) t(n,role);

create function pg_temp.day_reject(w uuid,vals jsonb,scenario text,op text default 'check',cmd uuid default gen_random_uuid())
returns void language plpgsql as $$
begin
  begin
    perform public.business_account_action(w,cmd,op,vals);
  exception when raise_exception or insufficient_privilege or no_data_found then return;
  end;
  raise exception 'Unexpected success for %',scenario;
end$$;

create function pg_temp.day_account(w uuid,acct uuid,amt text) returns void language plpgsql as $$
declare draft uuid:=gen_random_uuid();
begin
  perform public.business_opening_action(w,draft,'save',jsonb_build_object(
    'date','2020-03-01','version',null,'accounts',jsonb_build_array(jsonb_build_object(
      'id',acct,'name','Settlement','kind','Trading account','opening',amt,'currency','USD',
      'reference','Opening statement','verified',true)),'assignments','[]'::jsonb));
  perform public.business_opening_action(w,gen_random_uuid(),'activate',jsonb_build_object('version',draft,'confirmed',true));
end$$;

create function pg_temp.day_funds(w uuid,acct uuid,dt text,amt numeric,ref text) returns uuid language plpgsql as $$
declare id uuid:=gen_random_uuid();
begin
  perform public.business_account_action(w,id,'funds',jsonb_build_object('account',acct,'date',dt,'amount',abs(amt)::text,
    'kind',case when amt>0 then 'contribution' else 'drawing' end,'reference',ref,'notes','Test owner funds'));
  return id;
end$$;

create function pg_temp.day_result(w uuid,cmd uuid) returns jsonb language sql as $$
  select c from jsonb_array_elements(public.business_book(w)#>'{cashbook,checks}') c where c->>'id'=cmd::text
$$;

set local role authenticated;
do $$
declare
  w uuid:='dc020000-0000-4000-8000-000000000001'; other uuid:='dc020000-0000-4000-8000-000000000002';
  boss uuid:='dc010000-0000-4000-8000-000000000001'; reviewer uuid:='dc010000-0000-4000-8000-000000000002';
  bank uuid:=gen_random_uuid(); outside uuid:=gen_random_uuid(); spare uuid:=gen_random_uuid();
  receipt uuid; payment uuid; foreign_entry uuid; future_entry uuid; cancelled uuid; other_entry uuid;
  draft uuid:=gen_random_uuid(); first_close uuid:=gen_random_uuid(); next_close uuid:=gen_random_uuid();
  final_close uuid:=gen_random_uuid(); carry_close uuid:=gen_random_uuid();
  vals jsonb; items jsonb; clear_all jsonb; result jsonb; bk jsonb; n int;
begin
  perform set_config('request.jwt.claim.sub',boss::text,true);
  perform pg_temp.day_account(w,bank,'100');
  perform pg_temp.day_account(other,outside,'0');
  perform public.business_account_action(w,spare,'create',
    '{"name":"Float","kind":"Cash","currency":"USD","opening":"0","opening_date":"2020-03-01"}');
  payment:=pg_temp.day_funds(w,bank,'2020-03-01',-30,'OUT');
  receipt:=pg_temp.day_funds(w,bank,'2020-03-02',12.50,'IN');
  cancelled:=pg_temp.day_funds(w,bank,'2020-03-02',12.50,'WRONG');
  perform public.business_account_action(w,gen_random_uuid(),'reverse_funds',
    jsonb_build_object('entry',cancelled,'reason','Entered twice'));
  future_entry:=pg_temp.day_funds(w,bank,'2020-03-03',10,'NEXT');
  foreign_entry:=pg_temp.day_funds(other,outside,'2020-03-02',12.50,'OTHER');
  other_entry:=pg_temp.day_funds(w,spare,'2020-03-02',12.50,'SPARE');

  -- The old single-balance form cannot silently clear a period.
  vals:=jsonb_build_object('account',bank,'date','2020-03-02','actual','82.50','notes','Bank statement','close','yes');
  perform pg_temp.day_reject(w,vals,'legacy balance-only sign-off');
  clear_all:=jsonb_build_array(jsonb_build_object('entry',payment,'cleared',true),jsonb_build_object('entry',receipt,'cleared',true));
  vals:=vals||jsonb_build_object('basis','82.50','version',null,'prior',null,'items',clear_all);
  perform pg_temp.day_reject(w,vals-'items','missing item review');
  perform pg_temp.day_reject(w,vals-'basis','missing balance basis');
  perform pg_temp.day_reject(w,vals-'prior','missing previous close');
  perform pg_temp.day_reject(w,vals-'version','missing review version');
  perform pg_temp.day_reject(w,vals||'{"basis":"92.50"}','incorrect end-of-day balance');
  perform pg_temp.day_reject(w,vals||'{"date":"2999-03-02"}','future date');
  perform pg_temp.day_reject(w,vals||'{"actual":"82.501"}','invalid currency precision');
  perform pg_temp.day_reject(w,vals||'{"notes":"  "}','missing sign-off evidence');
  perform pg_temp.day_reject(w,vals||'{"actual":"80"}','shortfall at sign-off');
  perform pg_temp.day_reject(w,vals||'{"actual":"85"}','surplus at sign-off');
  perform pg_temp.day_reject(w,vals#-'{items,0}','omitted debit');
  perform pg_temp.day_reject(w,vals#-'{items,1,cleared}','missing decision');
  perform pg_temp.day_reject(w,jsonb_set(vals,'{items,1,entry}',to_jsonb(payment)),'duplicate item');
  perform pg_temp.day_reject(w,jsonb_set(vals,'{items,1,entry}',to_jsonb(foreign_entry)),'another company');
  perform pg_temp.day_reject(w,jsonb_set(vals,'{items,1,entry}',to_jsonb(other_entry)),'another account');
  perform pg_temp.day_reject(w,jsonb_set(vals,'{items,1,entry}',to_jsonb(cancelled)),'reversed item');
  perform pg_temp.day_reject(w,jsonb_set(vals,'{items,1,entry}',to_jsonb(future_entry)),'later item');
  perform pg_temp.day_reject(w,jsonb_set(vals,'{items,1,entry}',to_jsonb(gen_random_uuid())),'unknown item');

  -- A reviewer can explain a USD 2.50 shortfall but cannot close it or change cash.
  perform set_config('request.jwt.claim.sub',reviewer::text,true);
  perform pg_temp.day_reject(w,vals,'reviewer closing');
  perform pg_temp.day_reject(w,(vals-'close'-'notes')||'{"actual":"80"}','unexplained draft');
  vals:=(vals-'close')||'{"actual":"80","notes":"Investigating the shortfall"}';
  perform public.business_account_action(w,draft,'check',vals);
  perform public.business_account_action(w,draft,'check',vals);
  result:=pg_temp.day_result(w,draft);
  assert result->>'status'='draft' and result->>'actor'=reviewer::text;
  assert (result->>'expected')::numeric-(result->>'actual')::numeric=2.50 and (result->>'carried')::numeric=0;
  assert jsonb_array_length(public.business_account_book(w)->'checks')=1;
  perform pg_temp.day_reject(w,vals||'{"actual":"82.50"}','changed retry','check',draft);
  perform set_config('request.jwt.claim.sub',boss::text,true);
  perform pg_temp.day_reject(w,vals||'{"actual":"82.50","close":"yes"}','concurrent review changed');
  vals:=vals||jsonb_build_object('version',draft,'notes','Statement 1','close','yes','actual','112.50');
  -- A debit of 30 has been paid but has not cleared the bank. Statement = 82.50 - (-30).
  items:=jsonb_set(clear_all,'{0,cleared}','false');
  perform pg_temp.day_reject(w,jsonb_set(vals,'{items}',items),'missing timing reference');
  perform pg_temp.day_reject(w,jsonb_set(vals,'{items}',jsonb_set(items,'{0,reference}','"  "')),'blank timing reference');
  items:=jsonb_set(items,'{0,reference}','"Bank processing OUT"');
  vals:=jsonb_set(vals,'{items}',items);
  perform pg_temp.day_reject(w,vals||'{"actual":"82.50"}','carried item ignored');
  perform public.business_account_action(w,first_close,'check',vals);
  perform public.business_account_action(w,first_close,'check',vals);
  result:=pg_temp.day_result(w,first_close);
  assert result->>'status'='closed' and result->>'actor'=boss::text;
  assert (result->>'expected')::numeric=112.50 and (result->>'carried')::numeric=-30;
  assert result->'items' @> items;
  assert jsonb_array_length(public.business_account_book(w)->'checks')=2;
  perform pg_temp.day_reject(w,jsonb_build_object('entry',payment,'reason','Reversing pending debit'),'locked pending debit','reverse_funds');

  -- A previously cleared receipt cannot clear twice. The debit must be carried or cleared.
  items:=jsonb_build_array(clear_all->0,jsonb_build_object('entry',future_entry,'cleared',false,'reference','Awaiting deposit'));
  vals:=jsonb_build_object('account',bank,'date','2020-03-03','basis','92.50','version',first_close,'prior',first_close,
    'items',items,'actual','82.50','close','yes','notes','Statement 2');
  perform pg_temp.day_reject(w,vals||'{"prior":null}','stale prior close');
  perform pg_temp.day_reject(w,vals#-'{items,0}','missing carried transaction');
  perform pg_temp.day_reject(w,jsonb_set(vals,'{items,0,entry}',to_jsonb(receipt)),'reusing a cleared item');
  perform public.business_account_action(w,next_close,'check',vals);
  result:=pg_temp.day_result(w,next_close);
  assert result->>'prior'=first_close::text and (result->>'expected')::numeric=82.50 and (result->>'carried')::numeric=10;
  assert result->'items' @> items;
  -- Clearing last period's pending credit must not alter the ledger.
  vals:=jsonb_build_object('account',bank,'date','2020-03-04','basis','92.50','version',next_close,'prior',next_close,
    'items',jsonb_build_array(jsonb_build_object('entry',future_entry,'cleared',true)),
    'actual','92.50','close','yes','notes','Statement 3');
  perform public.business_account_action(w,final_close,'check',vals);
  assert (pg_temp.day_result(w,final_close)->>'carried')::numeric=0;
  bk:=public.business_account_book(w);
  assert (select (a->>'balance')::numeric=92.50 from jsonb_array_elements(bk->'accounts') a where a->>'id'=bank::text);
  assert (select count(*)=4 from jsonb_array_elements(bk->'entries') e where e->>'account_id'=bank::text);

  for n in 3..5 loop
    perform set_config('request.jwt.claim.sub','dc010000-0000-4000-8000-00000000000'||n,true);
    assert public.business_account_book(w) is null;
    assert coalesce(public.business_book(w)::text,'') not like '%Bank processing OUT%';
    perform pg_temp.day_reject(w,jsonb_build_object('account',bank,'date','2020-03-05','actual','92.50',
      'basis','92.50','items','[]'::jsonb,'version',final_close,'prior',final_close),'non-finance draft');
  end loop;
  perform set_config('request.jwt.claim.sub',reviewer::text,true);
  vals:=jsonb_build_object('account',bank,'date','2020-03-02','reason','Recheck original bank statement');
  perform pg_temp.day_reject(w,vals,'reviewer reopening','reopen');
  perform set_config('request.jwt.claim.sub',boss::text,true);
  perform public.business_account_action(w,gen_random_uuid(),'reopen',vals);
  assert (select count(*)=3 from jsonb_array_elements(public.business_account_book(w)->'checks') c where c->>'status'='reopened');
  assert pg_temp.day_result(w,first_close)->'items' @> '[{"reference":"Bank processing OUT"}]';
  perform pg_temp.day_reject(w,jsonb_build_object('account',bank,'date','2020-03-05','actual','92.50',
    'basis','92.50','items','[]'::jsonb,'version',final_close,'prior',final_close,'notes','Outdated','close','yes'),'superseded prior period');

  -- Offsetting uncleared items block archive even when the balance and net carry are both zero.
  payment:=pg_temp.day_funds(w,spare,'2020-03-03',-12.50,'SPARE-OUT');
  items:=jsonb_build_array(jsonb_build_object('entry',other_entry,'cleared',false,'reference','Incoming pending'),
    jsonb_build_object('entry',payment,'cleared',false,'reference','Outgoing pending'));
  vals:=jsonb_build_object('account',spare,'date','2020-03-03','version',null,'prior',null,
    'items',items,'basis','0','actual','0','notes','Float reconciliation','close','yes');
  perform public.business_account_action(w,carry_close,'check',vals);
  perform pg_temp.day_reject(w,jsonb_build_object('account',spare),'unresolved items with net zero','archive');
  items:=jsonb_build_array(jsonb_build_object('entry',other_entry,'cleared',true),jsonb_build_object('entry',payment,'cleared',true));
  vals:=vals||jsonb_build_object('date','2020-03-04','items',items,'version',carry_close,'prior',carry_close);
  perform public.business_account_action(w,gen_random_uuid(),'check',vals);
  perform public.business_account_action(w,gen_random_uuid(),'archive',jsonb_build_object('account',spare));
  assert exists(select from jsonb_array_elements(public.business_account_book(w)->'accounts') a
    where a->>'id'=spare::text and (a->>'archived')::boolean);
end$$;
rollback;

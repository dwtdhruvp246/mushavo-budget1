-- Isolated database only. Audit 10–24, 36, 38–40, 51–52, 58–60,
-- 79–80, 83–89, 90–92, 97, 113 and 119. No delivery service is invoked.
begin;
set local plpgsql.check_asserts=on;
set constraints all immediate;
create function pg_temp.br(n integer) returns uuid language sql immutable as $$
  select ('96000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
create function pg_temp.as_user(n integer) returns void language sql as $$
  select set_config('request.jwt.claim.sub',pg_temp.br(n)::text,true)
$$;
create function pg_temp.target_info(w uuid,entry uuid) returns jsonb language sql as $$
  select value from jsonb_array_elements(public.business_book(w)->'budgets') where value->>'id'=entry::text
$$;
insert into auth.users(id,email,raw_user_meta_data)
  select pg_temp.br(n),'revision-'||n||'@example.invalid','{"full_name":"Example Owner"}'::jsonb
  from generate_series(1,5) n;
insert into public.workspaces(id,owner_id,kind,plan,name,currency,additional_currencies,seats,
  business_setup_complete,paid_through,business_preferences)
  select pg_temp.br(w),pg_temp.br(boss),'Business','Business','Revision company '||w,'USD',
    array['KWD','JPY'],8,true,now()+interval '1 year','{"timezone":"Africa/Harare","period_start":1}'::jsonb
  from (values(10,1),(11,5)) a(w,boss);
insert into public.members(workspace_id,user_id,role) select pg_temp.br(10),pg_temp.br(n),role
  from (values(2,'Reviewer'),(3,'Member'),(4,'Viewer')) a(n,role);

do $$
declare w uuid:=pg_temp.br(10); today date:=(now() at time zone 'Africa/Harare')::date;
  mo date:=date_trunc('month',today)::date;
begin
  assert not has_function_privilege('anon','public.revise_business_budget(uuid,uuid,uuid,integer,text,text)','execute');
  assert not has_function_privilege('service_role','public.revise_business_budget(uuid,uuid,uuid,integer,text,text)','execute');
  assert not has_function_privilege('anon','mushavo_internal.business_budget_details(uuid,uuid)','execute');
  assert not has_function_privilege('anon','public.business_budget_details(uuid,uuid)','execute');
  assert not has_schema_privilege('authenticated','mushavo_internal','usage');
  assert not has_table_privilege('authenticated','mushavo_internal.business_budget_revisions','select,insert,update,delete');
  assert not has_column_privilege('authenticated','public.budgets','amount','update');
  assert not has_column_privilege('authenticated','public.budgets','revision','insert,update');
  insert into public.budgets(id,workspace_id,month,currency,amount) values
    (pg_temp.br(20),w,mo,'USD',100),(pg_temp.br(21),w,mo,'KWD',2.500),
    (pg_temp.br(22),w,mo,'JPY',1000),(pg_temp.br(23),w,(mo-interval '1 month')::date,'USD',80),
    (pg_temp.br(24),w,(mo+interval '1 month')::date,'USD',150),
    (pg_temp.br(25),pg_temp.br(11),mo,'USD',200);
  perform pg_temp.as_user(1);
  perform public.business_record(w,pg_temp.br(30),'Supplier bill',
    jsonb_build_object('title','Materials','amount','90','currency','USD','party','Example Supplies',
      'recurrence','Once-off','date',today,'reminder',0));
  perform public.business_record(w,pg_temp.br(31),'settle',
    jsonb_build_object('bill',pg_temp.br(30),'date',today,'due',today,'amount','60','source','Cash'));
  -- Simulate commitments already outside the two-day delivery window.
  update public.bills set created_at=now()-interval '5 days' where id=pg_temp.br(30);
  update public.payments set created_at=now()-interval '5 days' where id=pg_temp.br(31);
  perform mushavo_internal.sync_business_finance(w,now());
  assert (select count(*)=2 and bool_and(version='80' and not push and not mail)
      from mushavo_internal.business_notices where workspace_id=w and active and kind='budget_warning');
end$$;

set local role authenticated;
do $$
declare
  w uuid:=pg_temp.br(10); b uuid:=pg_temp.br(20); sample jsonb; first_state jsonb;
  invalid text; who integer;
begin
  perform pg_temp.as_user(1);
  first_state:=pg_temp.target_info(w,b);
  assert first_state->>'revision'='0' and first_state->>'original_amount'='100'
    and first_state->'revisions'='[]'::jsonb and first_state->>'revision_locked'='false';
  assert pg_temp.target_info(w,pg_temp.br(23))->>'revision_locked'='true';
  begin
    update public.budgets set amount=900 where id=b;
    assert false,'Changed a target outside the revision command';
  exception when insufficient_privilege then null; end;
  begin
    perform public.revise_business_budget(w,pg_temp.br(23),gen_random_uuid(),0,'125','Past period');
    assert false,'Revised an elapsed budget';
  exception when raise_exception then if sqlerrm not like 'A past or signed-off%' then raise; end if; end;
  begin
    perform public.revise_business_budget(w,pg_temp.br(25),gen_random_uuid(),0,'125','Wrong budget');
    assert false,'Cross-company budget id accepted';
  exception when insufficient_privilege then null; end;
  foreach invalid in array array['0','-1','NaN','1e3','30.125','100000000000000','100',null] loop
    begin
      perform public.revise_business_budget(w,b,gen_random_uuid(),0,invalid,'Check amount');
      assert false,'Invalid or unchanged target accepted';
    exception when raise_exception then
      if sqlerrm not like 'Enter %' and sqlerrm not like 'Check the amount%' then raise; end if;
    end;
  end loop;
  foreach invalid in array array[' ',E'  x\t',repeat('x',501),null] loop
    begin
      perform public.revise_business_budget(w,b,gen_random_uuid(),0,'125',invalid);
      assert false,'Invalid reason accepted';
    exception when raise_exception then if sqlerrm not like 'Enter a reason%' then raise; end if; end;
  end loop;
  assert public.revise_business_budget(w,b,pg_temp.br(40),0,'120.00','  Extra order  ')=1;
  assert public.revise_business_budget(w,b,pg_temp.br(40),0,'120','Extra order')=1;
  sample:=pg_temp.target_info(w,b);
  assert jsonb_array_length(sample->'revisions')=1 and sample->>'revision'='1'
    and sample#>>'{revisions,0,actor_name}'='Example Owner' and sample#>>'{revisions,0,actor}'=pg_temp.br(1)::text
    and sample#>>'{revisions,0,reason}'='Extra order' and sample#>>'{revisions,0,changed_at}' is not null
    and (sample#>>'{revisions,0,used_amount}')::numeric=90 and (sample->>'amount')::numeric=120
    and sample->>'original_amount'='100' and not ((sample#>'{revisions,0}')?'request_id');
  assert sample->>'business_period_start'=first_state->>'business_period_start'
    and sample->>'business_period_end'=first_state->>'business_period_end';
  begin
    perform public.revise_business_budget(w,b,pg_temp.br(40),0,'130','Extra order');
    assert false,'Reused a request id with a different amount';
  exception when raise_exception then if sqlerrm not like 'This action identifier%' then raise; end if; end;
  begin
    perform public.revise_business_budget(w,b,pg_temp.br(41),0,'130','Other tab');
    assert false,'Stale tab overwrote a newer revision';
  exception when raise_exception then if sqlerrm not like 'The budget changed%' then raise; end if; end;
  assert public.revise_business_budget(w,pg_temp.br(21),gen_random_uuid(),0,'2.501','Revised quote')=1;
  assert public.revise_business_budget(w,pg_temp.br(24),gen_random_uuid(),0,'153.20','Future quote')=1;
  begin
    perform public.revise_business_budget(w,pg_temp.br(22),gen_random_uuid(),0,'900.2','JPY precision');
    assert false,'Accepted fractional JPY';
  exception when raise_exception then if sqlerrm not like 'Check the amount%' then raise; end if; end;
  for who in 2..5 loop
    perform pg_temp.as_user(who);
    sample:=pg_temp.target_info(w,b);
    if who=2 then assert sample#>>'{revisions,0,reason}'='Extra order';
    else
      assert sample is null,'Private budget disclosed';
      assert public.business_budget_details(w,b) is null,'Private history disclosed';
    end if;
    begin
      perform public.revise_business_budget(w,b,gen_random_uuid(),1,'115','Wrong role');
      assert false,'Non-owner revised a target';
    exception when insufficient_privilege then null; end;
  end loop;
end$$;
reset role;

do $$
declare
  w uuid:=pg_temp.br(10); b uuid:=pg_temp.br(20); n_id uuid; snapshot jsonb;
  mo date:=date_trunc('month',now() at time zone 'Africa/Harare')::date;
begin
  perform pg_temp.as_user(3);
  assert mushavo_internal.business_budget_details(w,b) is null;
  perform pg_temp.as_user(5);
  assert mushavo_internal.business_budget_details(w,b) is null;
  perform pg_temp.as_user(1);
  assert (select count(*)=2 and bool_and(kind='budget_recovered' and not push and not mail)
    from mushavo_internal.business_notices where workspace_id=w and ref='budget/'||b and active);
  assert public.revise_business_budget(w,b,pg_temp.br(42),1,'80','Lower expected sales')=2;
  assert (select count(*)=2 and bool_and(version='100' and send_after=now() and push and mail=(recipient=pg_temp.br(1)))
    from mushavo_internal.business_notices where workspace_id=w and ref='budget/'||b and active);
  select id into strict n_id from mushavo_internal.business_notices where recipient=pg_temp.br(1) and ref='budget/'||b;
  perform mushavo_internal.sync_business_finance(w,now());
  assert exists(select from mushavo_internal.business_notices where id=n_id and active and push and mail);
  assert public.revise_business_budget(w,b,pg_temp.br(40),0,'120','Extra order')=1;
  snapshot:=pg_temp.target_info(w,b);
  assert snapshot->>'revision'='2' and (snapshot->>'amount')::numeric=80 and (snapshot->>'original_amount')::numeric=100
    and (snapshot#>>'{revisions,0,old_amount}')::numeric=120 and snapshot#>>'{revisions,1,reason}'='Extra order';
  assert public.revise_business_budget(w,b,pg_temp.br(43),2,'130','Restore contingency')=3;
  assert not exists(select from mushavo_internal.business_outbox(now(),n_id) where push or mail);
  assert (select used=90 from mushavo_internal.business_budget_used(w,'USD',mo,(mo+interval '1 month')::date-1));
  assert (select count(*)=1 and sum(amount)=60 from public.payments where bill_id=pg_temp.br(30));
  begin
    update mushavo_internal.business_budget_revisions set reason='Changed' where budget_id=b;
    assert false,'Edited history';
  exception when insufficient_privilege then null; end;
  begin
    update public.budgets set currency='ZAR' where id=b;
    assert false,'Changed the budget currency';
  exception when insufficient_privilege then null; end;
  insert into mushavo_internal.business_accounts(id,workspace_id,name,kind,currency,opening,opening_date,created_by)
    values(pg_temp.br(60),w,'Example till','Cash','USD',0,mo,pg_temp.br(1));
  insert into mushavo_internal.business_checks(id,account_id,as_of,expected,actual,status,actor)
    values(pg_temp.br(61),pg_temp.br(60),(mo+interval '1 month')::date-1,0,0,'closed',pg_temp.br(1));
  assert pg_temp.target_info(w,b)->>'revision_locked'='true';
  assert pg_temp.target_info(w,pg_temp.br(21))->>'revision_locked'='false';
  begin
    perform public.revise_business_budget(w,b,gen_random_uuid(),3,'175','After sign-off');
    assert false,'Changed a signed-off target';
  exception when raise_exception then if sqlerrm not like 'A past or signed-off%' then raise; end if; end;
  update public.workspaces set paid_through=now()-interval '1 day' where id=w;
  assert public.business_book(w)->>'read_only'='true' and pg_temp.target_info(w,b)->>'revision'='3';
  begin
    perform public.revise_business_budget(w,pg_temp.br(24),gen_random_uuid(),1,'181','Expired owner');
    assert false,'Expired company could revise';
  exception when insufficient_privilege then null; end;
  delete from public.members where workspace_id=w and user_id=pg_temp.br(2);
  perform pg_temp.as_user(2);
  assert public.business_book(w) is null and mushavo_internal.business_budget_details(w,b) is null;
end$$;
rollback;

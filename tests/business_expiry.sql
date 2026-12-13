-- Expiry preserves read scope, never write permissions or old membership.
begin;
set constraints all immediate;
insert into auth.users(id,email)
  select ('bb010000-0000-4000-8000-00000000000'||n)::uuid,'expiry-'||n||'@example.invalid'
  from generate_series(1,6) n;
insert into public.workspaces(id,owner_id,kind,name,plan,paid_through,currency,seats,business_setup_complete)
  select ('bb020000-0000-4000-8000-00000000000'||n)::uuid,('bb010000-0000-4000-8000-00000000000'||n)::uuid,
    'Business','Expiry company '||n,'Business',now()+interval '1 year','USD',6,true
  from generate_series(1,2) n;
insert into public.members(workspace_id,user_id,role,invitation_membership)
  select 'bb020000-0000-4000-8000-000000000001'::uuid,('bb010000-0000-4000-8000-00000000000'||n)::uuid,role,mailbox
  from (values(2,'Reviewer',false),(3,'Member',false),(4,'Viewer',false),(5,'Reviewer',true)) t(n,role,mailbox);
set local role authenticated;
do $$
declare w uuid:='bb020000-0000-4000-8000-000000000001'; r uuid:=gen_random_uuid(); b uuid;
begin
  perform set_config('request.jwt.claim.sub','bb010000-0000-4000-8000-000000000003',true);
  perform public.business_record(w,r,'Employee claim','{"title":"Fare","currency":"USD","amount":"10","source":"Cash","date":"2020-01-01"}');
  perform set_config('request.jwt.claim.sub','bb010000-0000-4000-8000-000000000001',true);
  perform public.business_record(w,gen_random_uuid(),'review',jsonb_build_object('record',r,'decision','Approved'));
  select bill_id into strict b from public.requests where id=r;
  perform public.business_record(w,gen_random_uuid(),'settle',jsonb_build_object('bill',b,'date','2020-01-01','due','2020-01-01','amount',2,'source','Cash'));
  perform public.business_record(w,gen_random_uuid(),'Supplier bill','{"title":"Paper","party":"Office","currency":"USD","amount":"20","date":"2020-01-01"}');
  perform public.business_record(w,gen_random_uuid(),'Income received','{"title":"Cash sales","party":"Client","currency":"USD","amount":"80","date":"2020-01-01","source":"Cash"}');
  perform public.business_record(w,gen_random_uuid(),'Spending request','{"title":"Other","currency":"USD","amount":"30","date":"2020-01-01"}');
  insert into public.budgets(workspace_id,month,currency,amount) values(w,'2020-01-01','USD',100);
  assert jsonb_array_length(public.business_book(w)->'bills')=2;
end$$;
reset role;
update public.workspaces set paid_through=now() where kind='Business' and id in
 ('bb020000-0000-4000-8000-000000000001','bb020000-0000-4000-8000-000000000002');
set local role authenticated;
do $$
declare w uuid:='bb020000-0000-4000-8000-000000000001'; bk jsonb; n int;
begin
  for n in 1..6 loop
    perform set_config('request.jwt.claim.sub','bb010000-0000-4000-8000-00000000000'||n,true);
    bk:=public.business_book(w);
    assert not public.workspace_writable(w);
    if n<=4 then
      assert bk is not null, 'Expired members lost read access';
      assert bk->>'read_only'='true' and public.member_role(w)='Viewer';
      assert bk->>'read_role'=(array['Owner','Reviewer','Member','Viewer'])[n];
      assert jsonb_array_length(bk->'bills')=case when n<=2 then 2 when n=3 then 1 else 0 end;
      assert jsonb_array_length(bk->'requests')=case when n<=2 then 2 when n=3 then 1 else 0 end;
      assert jsonb_array_length(bk->'payments')=case when n<=3 then 1 else 0 end;
      assert jsonb_array_length(bk->'income')=case when n<=2 then 1 else 0 end;
      assert jsonb_array_length(bk->'budgets')=case when n<=2 then 1 else 0 end;
      begin
        perform public.business_record(w,gen_random_uuid(),'Spending request','{"title":"Forbidden","currency":"USD","amount":"25","date":"2020-01-01"}');
        raise exception 'Expired subscription allowed an operational write';
      exception when no_data_found then null; end;
    else
      assert bk is null, 'Unverified invitation or outsider read expired records';
      assert not exists(select from public.bills where workspace_id=w);
      assert not exists(select from public.requests where workspace_id=w);
    end if;
    if n<>2 then assert public.business_book('bb020000-0000-4000-8000-000000000002') is null; end if;
  end loop;
  perform set_config('request.jwt.claim.sub','bb010000-0000-4000-8000-000000000001',true);
  assert public.billing_summary(w)->>'status'='Expired' and public.billing_summary(w)->>'role'='Owner';
  begin
    insert into public.budgets(workspace_id,month,currency,amount) values(w,'2020-02-01','USD',120);
    raise exception 'Expired company accepted a direct budget write';
  exception when insufficient_privilege then null;
    when raise_exception then if sqlerrm<>'Workspace is read-only' then raise; end if;
  end;
end$$;
reset role;
update public.workspaces set suspended=true where id='bb020000-0000-4000-8000-000000000001';
set local role authenticated;
do $$declare w uuid:='bb020000-0000-4000-8000-000000000001';
begin
  assert public.business_book(w) is null;
  assert not exists(select from public.bills where workspace_id=w);
  assert not exists(select from public.business_income where workspace_id=w);
  assert not exists(select from public.budgets where workspace_id=w);
  assert not exists(select from public.requests where workspace_id=w);
end$$;
reset role;
update public.workspaces set suspended=false where id='bb020000-0000-4000-8000-000000000001';
delete from public.members where workspace_id='bb020000-0000-4000-8000-000000000001' and user_id='bb010000-0000-4000-8000-000000000003';
set local role authenticated;
select set_config('request.jwt.claim.sub','bb010000-0000-4000-8000-000000000003',true);
do $$begin
  assert public.business_book('bb020000-0000-4000-8000-000000000001') is null;
  assert not exists(select from public.requests where workspace_id='bb020000-0000-4000-8000-000000000001');
end$$;
reset role;
update public.workspaces set paid_through=now()+interval '1 year' where id='bb020000-0000-4000-8000-000000000001';
set local role authenticated;
do $$declare w uuid:='bb020000-0000-4000-8000-000000000001';
begin
  assert public.business_book(w) is null;
  perform set_config('request.jwt.claim.sub','bb010000-0000-4000-8000-000000000001',true);
  assert public.workspace_writable(w) and public.business_book(w)->>'read_only'='false';
  assert jsonb_array_length(public.business_book(w)->'bills')=2;
  insert into public.budgets(workspace_id,month,currency,amount) values(w,'2020-02-01','USD',120);
end$$;
rollback;

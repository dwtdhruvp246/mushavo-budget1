-- Identical titles and totals must remain attributable after an approval or a departure.
begin;
set constraints all immediate;
create function pg_temp.review_id(n int) returns uuid language sql immutable as $$
  select ('50000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
insert into auth.users(id,email,raw_user_meta_data)
  select pg_temp.review_id(n),'history-'||n||'@example.invalid',jsonb_build_object('full_name',person)
  from (values (1,'Company owner'),(2,'Reviewer One'),(3,'Staff A'),(4,'Staff B'),(5,'Other owner')) t(n,person);
insert into public.workspaces(id,owner_id,kind,name,plan,paid_through,currency,seats,business_setup_complete)
  select pg_temp.review_id(n),pg_temp.review_id(boss),'Business','Review history '||n,'Business',
    now()+interval '1 year','USD',5,true from (values (10,1),(11,5)) t(n,boss);
insert into public.members(workspace_id,user_id,role)
  select pg_temp.review_id(10),pg_temp.review_id(n),role from (values (2,'Reviewer'),(3,'Member'),(4,'Member')) t(n,role);
set local role authenticated;
do $$
declare
  w uuid:=pg_temp.review_id(10); rows jsonb; legacy uuid;
  item jsonb:='{"title":"Team materials","amount":"22","currency":"USD","date":"2020-02-01",
    "submitter_name":"Invented submitter","reviewer_name":"Invented reviewer"}';
begin
  for n in 3..4 loop
    perform set_config('request.jwt.claim.sub',pg_temp.review_id(n)::text,true);
    perform public.business_record(w,pg_temp.review_id(20+n),'Spending request',item);
    perform public.business_record(w,pg_temp.review_id(30+n),'Company expense',item);
    rows:=public.business_book(w)->'requests';
    assert jsonb_array_length(rows)=2;
    assert rows->0->>'submitter_name' is not distinct from case n when 3 then 'Staff A' else 'Staff B' end;
    assert rows->0->>'reviewer_name' is null;
    assert public.business_book(pg_temp.review_id(11)) is null;
  end loop;
  insert into public.requests(workspace_id,title,amount,currency) values(w,'Earlier form',10,'USD') returning id into legacy;
  perform set_config('request.jwt.claim.sub',pg_temp.review_id(2)::text,true);
  rows:=public.business_book(w)->'requests';
  assert (select count(distinct e->>'submitter_name')=2 from jsonb_array_elements(rows) e where e->>'title'='Team materials');
  perform public.business_record(w,gen_random_uuid(),'review',
    jsonb_build_object('record',pg_temp.review_id(23),'decision','Approved','reviewer_name','Invented reviewer'));
  perform public.business_record(w,gen_random_uuid(),'review',
    jsonb_build_object('record',pg_temp.review_id(34),'decision','Declined','reason','Check stock'));
  perform public.review_request(legacy,false);
  assert (select submitter_name='Staff B' and reviewer_name='Reviewer One'
    and reviewed_by=auth.uid() and reviewed_at is not null from public.requests where id=legacy);
  perform set_config('request.jwt.claim.sub',pg_temp.review_id(1)::text,true);
  perform public.business_record(w,pg_temp.review_id(40),'Company expense',item||'{"owner_entry":"ready"}'::jsonb);
  assert (select submitter_name='Company owner' and reviewer_name='Company owner'
    and reviewed_by=auth.uid() and reviewed_at is not null from public.requests where id=pg_temp.review_id(40));
  assert (select count(*) from public.bills where workspace_id=w)=2;
  perform set_config('request.jwt.claim.sub',pg_temp.review_id(4)::text,true);
  rows:=public.business_book(w)->'requests';
  assert jsonb_array_length(rows)=3 and rows::text not like '%Staff A%';
  perform set_config('request.jwt.claim.sub',pg_temp.review_id(5)::text,true);
  assert public.business_book(w) is null and not exists(select from public.requests where workspace_id=w);
end$$;
reset role;
update auth.users set raw_user_meta_data='{"full_name":"New display name"}'
  where id in (pg_temp.review_id(2),pg_temp.review_id(3),pg_temp.review_id(4));
delete from public.members where workspace_id=pg_temp.review_id(10);
set local role authenticated;
do $$
declare w uuid:=pg_temp.review_id(10); rows jsonb;
begin
  perform set_config('request.jwt.claim.sub',pg_temp.review_id(1)::text,true);
  rows:=public.business_book(w)->'requests';
  assert rows @> '[{"record_type":"Spending request","status":"Approved","submitter_name":"Staff A","reviewer_name":"Reviewer One"},
    {"record_type":"Company expense","status":"Declined","submitter_name":"Staff B","reviewer_name":"Reviewer One"}]';
  assert rows::text not like '%New display name%' and rows::text not like '%Invented%';
  assert (select count(*)=4 from jsonb_array_elements(rows) e where e->>'reviewed_at' is not null);
  perform set_config('request.jwt.claim.sub',pg_temp.review_id(2)::text,true);
  assert public.business_book(w) is null;
  assert not has_column_privilege('authenticated','public.requests','submitter_name','INSERT,UPDATE');
  assert not has_column_privilege('authenticated','public.requests','reviewer_name','INSERT,UPDATE');
end$$;
rollback;

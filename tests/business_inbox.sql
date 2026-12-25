-- Audit 10–24, 36, 48–52, 58–60, 78–89, 96–100, 106–119.
-- Disposable company books. No workers, external addresses or secrets.
begin;
set local plpgsql.check_asserts=on;
set constraints all immediate;
create function pg_temp.person(n int) returns uuid language sql immutable as $$
  select ('94000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
create function pg_temp.login(n int) returns void language sql as $$
  select set_config('request.jwt.claim.sub',pg_temp.person(n)::text,true)
$$;
insert into auth.users(id,email,raw_user_meta_data)
  select pg_temp.person(n),'inbox-'||n||'@example.invalid','{"full_name":"Same Name"}'::jsonb
    from generate_series(1,7) n;
insert into public.workspaces(id,owner_id,kind,plan,name,paid_through,seats,business_setup_complete,currency,business_preferences)
  select pg_temp.person(n),pg_temp.person(boss),'Business','Business','Office '||n,now()+interval '1 year',9,true,
    'USD','{"timezone":"UTC"}'::jsonb from (values(10,1),(11,6)) f(n,boss);
insert into public.members(workspace_id,user_id,role) select pg_temp.person(company),pg_temp.person(n),role
  from (values(10,2,'Reviewer'),(10,3,'Reviewer'),(10,4,'Member'),(10,5,'Viewer'),(11,7,'Reviewer'),(11,4,'Viewer')) m(company,n,role);
do $$begin
  assert not has_function_privilege('anon','public.business_notifications(uuid,text,jsonb)','execute');
  assert not has_function_privilege('authenticated','mushavo_internal.refresh_business_outbox(timestamptz)','execute');
  assert not has_table_privilege('authenticated','mushavo_internal.business_notices','select');
  assert not has_table_privilege('authenticated','mushavo_internal.business_notice_routing','update');
end$$;
set local role authenticated;
do $$
declare
  w uuid:=pg_temp.person(10); other uuid:=pg_temp.person(11);
  q uuid:=pg_temp.person(20); v jsonb; before_id text; who int;
  base jsonb:='{"push":true,"email":true,"decisions":false,"digest":false}';
  route jsonb:=base||jsonb_build_object('mode','primary','primary',pg_temp.person(3),'bills',pg_temp.person(2));
  entry jsonb:='{"title":"Taxi","amount":"100","date":"2020-02-01","source":"Cash","currency":"USD"}';
begin
  perform pg_temp.login(1);
  v:=public.business_notifications(w);
  assert v#>>'{preferences,mode}'='primary' and v#>>'{preferences,push}'='false' and jsonb_array_length(v->'reviewers')=2;
  begin
    perform public.business_notifications(w,null,route||jsonb_build_object('primary',pg_temp.person(7)));
    assert false,'Reviewer from a different company selected';
  exception when raise_exception then if sqlerrm not like 'Choose an active Reviewer%' then raise; end if; end;
  v:=public.business_notifications(w,null,route);
  assert v#>>'{preferences,primary}'=pg_temp.person(3)::text;
  for who in 2..5 loop
    perform pg_temp.login(who);
    v:=public.business_notifications(w,null,base);
    assert jsonb_array_length(v->'reviewers')=0 and not ((v->'preferences')?'mode');
    begin perform public.business_notifications(w,null,route); assert false,'A non-owner changed routing';
    exception when insufficient_privilege then null; end;
  end loop;
  perform pg_temp.login(7);
  begin perform public.business_notifications(w,'all'); assert false,'Other company visible';
  exception when insufficient_privilege then null; end;
  perform pg_temp.login(4);
  perform public.business_record(w,q,'Employee claim',entry);
  perform public.business_record(w,q,'Employee claim',entry);
  assert (public.business_notifications(w)->>'actions')::int=0;
  assert public.business_notice_count(other)=0;
  perform pg_temp.login(5);
  assert jsonb_array_length(public.business_notifications(w)->'items')=0;
  perform pg_temp.login(2);
  v:=public.business_notifications(w);
  assert (v->>'unread')::int=1 and v#>>'{items,0,kind}'='review';
  before_id:=v#>>'{items,0,id}';
  v:=public.business_notifications(w,before_id);
  assert v->>'unread'='0' and v->>'actions'='1' and v#>>'{items,0,id}'=before_id;
  perform pg_temp.login(3);
  assert public.business_notice_count(w)=1,'Reading another account cleared my badge';
  assert public.business_notifications(w,'all')->>'actions'='1';
end$$;
reset role;
do $$
declare
  w uuid:=pg_temp.person(10); q uuid:=pg_temp.person(20); when_next timestamptz;
  daylight timestamptz:=((now() at time zone 'UTC')::date+1+time '10:00') at time zone 'UTC';
  night timestamptz:=((now() at time zone 'UTC')::date+1+time '01:00') at time zone 'UTC';
  prefs jsonb:='{"email":true,"push":true,"decisions":false,"digest":true,"mode":"all","primary":null,"bills":null}';
  item jsonb; response jsonb; entry jsonb:='{"title":"Taxi","amount":"100","date":"2020-02-01","source":"Cash","currency":"USD"}';
begin
  assert (select count(*)=1 and bool_and(recipient=pg_temp.person(3)) from mushavo_internal.business_outbox(daylight)
    where workspace_id=w and kind='review' and push),'Primary selection failed';
  assert not exists(select from mushavo_internal.business_outbox(night) where push);
  perform pg_temp.login(1);
  perform public.business_notifications(w,null,prefs);
  assert (select count(*)=3 from mushavo_internal.business_outbox(daylight) where kind='review' and push);
  when_next:=daylight-interval '2 hours';
  perform mushavo_internal.refresh_business_inbox(w,when_next);
  assert (select count(*)=1 from mushavo_internal.business_outbox(when_next) where kind='business_digest' and mail and total=1);
  perform mushavo_internal.refresh_business_inbox(w,now()+interval '25 hours');
  assert (select count(*)=1 and bool_and(recipient=pg_temp.person(1)) from mushavo_internal.business_outbox(now()+interval '25 hours')
    where kind='review' and mail);
  perform pg_temp.login(3);
  perform public.business_record(w,gen_random_uuid(),'review',jsonb_build_object('record',q,'decision','Approved'));
  assert not exists(select from mushavo_internal.business_outbox(daylight) where kind='review');
  perform pg_temp.login(4);
  response:=public.business_notifications(w);
  assert response#>>'{items,0,kind}'='decision' and response->>'actions'='0';
  assert not exists(select from mushavo_internal.business_outbox(daylight) where kind='decision' and mail);
  perform pg_temp.login(2);
  assert public.business_notifications(w)->>'actions'='1';
  select jsonb_build_object('bill',bill_id,'date','2020-02-02','due','2020-02-01',
    'source','Cash','amount','40','reference','Expense A') into strict item from public.requests where id=q;
  perform public.business_record(w,pg_temp.person(30),'settle',item);
  perform public.business_record(w,pg_temp.person(30),'settle',item);
  assert (select count(*)=1 and bool_and(body like '%USD 60 remaining%' and not mail) from mushavo_internal.business_notices
    where kind='reimbursed' and recipient=pg_temp.person(4) and active);
  perform public.business_record(w,pg_temp.person(31),'settle',item||'{"amount":"60","reference":"Expense B"}'::jsonb);
  assert public.business_notifications(w)->>'actions'='0';
  assert (select count(*)=1 from mushavo_internal.business_outbox(daylight) where kind='reimbursed' and mail);
  perform public.business_record(w,gen_random_uuid(),'reverse_settlement',jsonb_build_object('record',pg_temp.person(31),'reason','Wrong entry'));
  assert public.business_notifications(w)->>'actions'='1';
  assert (select count(*)=2 from mushavo_internal.business_outbox(daylight) where kind='reversal' and mail);
  assert not exists(select from mushavo_internal.business_outbox(daylight) where kind='reimbursed' and mail);
  perform public.business_record(w,pg_temp.person(21),'Spending request',entry);
  perform mushavo_internal.refresh_business_inbox(w,now());
  assert (select count(*)=2 and bool_and(recipient<>pg_temp.person(2)) from mushavo_internal.business_outbox(daylight) where kind='review' and push);
  perform public.withdraw_business_request(w,pg_temp.person(21),'Duplicate request');
  assert not exists(select from mushavo_internal.business_outbox(daylight) where kind='review');
  perform pg_temp.login(1);
  perform public.company_member_role(w,pg_temp.person(2),'Viewer');
  perform pg_temp.login(2);
  assert not exists(select from mushavo_internal.business_outbox(daylight) where recipient=pg_temp.person(2) and kind<>'access');
  assert public.business_notice_count(w)=0 and public.business_notice_count(null)=1;
  assert public.business_access_notices('all',true)->>'unread'='0';
  assert mushavo_internal.business_invite_push(pg_temp.person(2));
  perform pg_temp.login(1);
  perform public.remove_member(w,pg_temp.person(2));
  perform pg_temp.login(2);
  begin perform public.business_notifications(w); assert false,'Removed user retained a company inbox';
  exception when insufficient_privilege then null; end;
  response:=public.business_access_notices();
  assert response#>>'{items,0,kind}'='removed' and response#>>'{items,0,ref}'='';
  perform pg_temp.login(1);
  -- Reviewer and Member choose email preferences before expiry.
  perform pg_temp.login(3);
  perform public.business_notifications(w,null,'{"push":false,"email":true,"decisions":true,"digest":true}');
  perform pg_temp.login(4);
  perform public.business_notifications(w,null,'{"push":false,"email":false,"decisions":true,"digest":false}');
  perform pg_temp.login(1);
  update public.workspaces set paid_through=now()-interval '1 hour' where id=w;
  perform pg_temp.login(3);
  assert public.business_notifications(w)#>>'{items,0,kind}'='plan_readonly';
  assert not exists(select from mushavo_internal.business_outbox(daylight) where kind not in ('removed','access'));
  -- Emulate older clients sending false for fields removed from the form.
  response:=public.business_notifications(w,null,'{"push":true,"email":false,"decisions":false,"digest":false}');
  assert (response->'preferences') @> '{"push":true,"email":true,"decisions":true,"digest":true}'::jsonb;
  perform pg_temp.login(4);
  response:=public.business_notifications(w,null,'{"push":true,"email":true,"decisions":false,"digest":false}');
  assert (response->'preferences') @> '{"push":true,"email":false,"decisions":true,"digest":false}'::jsonb;
  perform pg_temp.login(1);
  update public.workspaces set paid_through=now()+interval '1 month' where id=w;
  perform pg_temp.login(3);
  assert public.business_notifications(w)#>>'{preferences,digest}'='true';
  response:=public.business_notifications(w,null,'{"push":true,"email":true,"decisions":false,"digest":false}');
  assert response#>>'{preferences,digest}'='false' and response#>>'{preferences,decisions}'='false';
end$$;
rollback;

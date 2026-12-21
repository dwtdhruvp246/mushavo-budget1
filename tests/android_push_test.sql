-- No remote sends. Exercise only fictional bindings, queue states and receipts.
begin;
set constraints all immediate;
create function pg_temp.n(n int) returns uuid language sql immutable as $$
 select ('69000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
create function pg_temp.as_phone(n int,sid int) returns void language sql as $$
 select set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.n(n),'session_id',pg_temp.n(sid),'aal','aal1')::text,true)
$$;
create function pg_temp.check_phone(ok boolean,msg text) returns void language plpgsql as $$
begin if ok is not true then raise exception 'Private alert test failed at %',msg; end if; end $$;
select pg_temp.check_phone(not has_function_privilege('anon','public.android_push_test(uuid,boolean)','execute')
 and not has_function_privilege('service_role','public.android_push_test(uuid,boolean)','execute')
 and has_function_privilege('authenticated','public.android_push_test(uuid,boolean)','execute'),'function access');
insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data)
 select pg_temp.n(i),'phone'||i||'@example.invalid',now(),case when i=3 then '{"staff_only":true}'::jsonb else '{}'::jsonb end
 from generate_series(1,3) i;
insert into auth.sessions(id,user_id,created_at)
 select pg_temp.n(i+10),pg_temp.n(i),now() from generate_series(1,3) i;
insert into auth.sessions(id,user_id,created_at) values(pg_temp.n(14),pg_temp.n(1),now());
insert into public.staff(user_id,role) values(pg_temp.n(3),'Finance');
create function pg_temp.phone_prefs() returns jsonb language sql as $$
 select '{"enabled":true,"bills":false,"payments":false,"subscription":false,"support":false,"invitations":false,"updates":false,"admin":false,"announcements":false}'::jsonb
$$;
set local role authenticated;
select pg_temp.as_phone(1,11);
select public.android_push_device('save',pg_temp.n(21),repeat('z',100),'1.3.10',pg_temp.phone_prefs());
select pg_temp.check_phone(public.android_push_test(pg_temp.n(21),true)->>'state'='unavailable','service off');
reset role;
update mushavo_internal.android_push_config set enabled=true;
set local role authenticated;
select pg_temp.as_phone(2,12);
select pg_temp.check_phone(public.android_push_test(pg_temp.n(21),true)->>'state'='unavailable','wrong owner');
select pg_temp.as_phone(1,14);
select pg_temp.check_phone(public.android_push_test(pg_temp.n(21),true)->>'state'='unavailable','other session');
select pg_temp.as_phone(1,11);
do $$
declare result jsonb;
begin
 perform pg_temp.check_phone(public.android_push_test(pg_temp.n(21),false)->>'state'='none','read without sending');
 result:=public.android_push_test(pg_temp.n(21),true);
 perform pg_temp.check_phone(result->>'state'='waiting' and result->>'id' is not null
   and result=public.android_push_test(pg_temp.n(21),true)
   and result=public.android_push_test(pg_temp.n(21),false)
   and (result-array['state','id'])='{}'::jsonb,'duplicate and response');
end $$;
select public.android_push_device('save',pg_temp.n(21),repeat('z',100),'1.3.10',pg_temp.phone_prefs());
set local role service_role;
do $$
declare batch jsonb:=public.claim_android_push(10); item jsonb:=batch->0;
begin
 perform pg_temp.check_phone(jsonb_array_length(batch)=1 and item->>'device'=pg_temp.n(21)::text
   and item->>'route'='test' and item->>'kind'='updates' and item->>'reference'=''
   and item->>'title'='Mushavo Budget test','private dispatch with updates off');
 perform public.finish_android_push((item->>'id')::uuid,(item->>'lease')::uuid,'accepted',0);
end $$;
set local role authenticated;
select pg_temp.check_phone(public.android_push_test(pg_temp.n(21),false)->>'state'='accepted','provider state');
reset role;
insert into mushavo_internal.android_push_queue(device,recipient,kind,route,reference,event,due_at,expires_at,state,completed_at)
 select pg_temp.n(21),pg_temp.n(1),'updates','test','','test:fixture:'||i,now()-interval '2 minutes',now(),'accepted',now()
 from generate_series(1,4) i;
update mushavo_internal.android_push_queue set due_at=now()-interval '2 minutes' where recipient=pg_temp.n(1);
set local role authenticated;
select pg_temp.check_phone(public.android_push_test(pg_temp.n(21),true)->>'state'='limited','account limit');
select pg_temp.as_phone(3,13);
select set_config('request.path','/rpc/android_push_test',true);
select public.check_app_request();
select public.android_push_device('save',pg_temp.n(23),repeat('v',100),'1.3.10',pg_temp.phone_prefs());
select pg_temp.check_phone(public.android_push_test(pg_temp.n(23),true)->>'state'='waiting','staff test');
select public.android_push_device('remove',pg_temp.n(23),null,null,null);
set local role service_role;
select pg_temp.check_phone(public.claim_android_push(10)='[]'::jsonb,'removal before dispatch');
rollback;

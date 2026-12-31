-- Controls 10-24, 58-59, 79-80 and 119. Fictional fixtures, rollback only.
begin;
set local plpgsql.check_asserts=on;
set constraints all immediate;
do $$begin
 assert mushavo_internal.separated();
 assert not has_function_privilege('anon','public.account_context()','EXECUTE');
 assert has_function_privilege('authenticated','public.account_context()','EXECUTE');
 assert not has_table_privilege('authenticated','mushavo_internal.identity_scope','SELECT,UPDATE,DELETE,INSERT');
 assert not has_table_privilege('authenticated','mushavo_internal.account_policy','SELECT,UPDATE,DELETE,INSERT');
 assert not has_function_privilege('authenticated','mushavo_internal.activate_account_separation()','EXECUTE');
 assert not has_function_privilege('service_role','mushavo_internal.activate_account_separation()','EXECUTE');
 assert not exists(select from mushavo_internal.notice_mail_config where enabled_at is not null);
end$$;
create function pg_temp.a(n int) returns uuid language sql immutable as $$
 select ('120a0000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
create function pg_temp.actor(n int) returns void language sql as $$
 select set_config('request.jwt.claim.sub',pg_temp.a(n)::text,true);
 select set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.a(n),'role','authenticated',
 'email','p2-'||n||'@example.invalid','session_id',pg_temp.a(n+100),'aal','aal1')::text,true)
$$;
-- 1 private, 2 business owner, 3 staff member, 4 admin, 5 household member,
-- 6 outside company owner, 7 later joiner, 8 an independent reviewer.
insert into auth.users(id,email,email_confirmed_at,confirmation_sent_at,raw_app_meta_data,raw_user_meta_data)
 select pg_temp.a(n),'p2-'||n||'@example.invalid',now(),now()-interval '1 minute',
 case when n in(1,5) then '{"provider":"email"}'::jsonb
 when n=4 then '{"provider":"email","staff_only":true}'::jsonb
 else '{"provider":"email","account_type":"business"}'::jsonb end,
 '{"account_type":"business","staff_only":true,"role":"Super Admin","currency":"USD","currencies":["ZAR"]}'::jsonb
 from generate_series(1,8) n;
insert into auth.sessions(id,user_id,created_at) select pg_temp.a(n+100),pg_temp.a(n),now() from generate_series(1,8) n;
insert into public.staff(user_id,role) values(pg_temp.a(4),'Super Admin');
insert into public.workspaces(id,kind,name,owner_id,plan,paid_through,business_setup_complete,seats)
 select pg_temp.a(n),k,'Test '||n,pg_temp.a(o),k,now()+interval '1 year',true,8 from
 (values(11,'Family',1),(12,'Business',2),(13,'Business',2),(14,'Business',6)) t(n,k,o);
insert into public.members(workspace_id,user_id,role) values
 (pg_temp.a(11),pg_temp.a(5),'Member'),(pg_temp.a(12),pg_temp.a(8),'Reviewer');
do $$begin
 assert (select count(*) from public.workspaces where owner_id=pg_temp.a(1) and kind='Personal' and currency='USD' and additional_currencies=array['ZAR'])=1;
 assert not exists(select from public.workspaces where owner_id in(pg_temp.a(2),pg_temp.a(3),pg_temp.a(4)) and kind='Personal');
 assert not exists(select from public.users where user_id=pg_temp.a(4));
 assert mushavo_internal.transfer_candidates(pg_temp.a(12))='[]'::jsonb;
 begin insert into public.staff(user_id,role) values(pg_temp.a(2),'Super Admin');
   raise exception 'Customer became staff';exception when insufficient_privilege then null;end;
 begin insert into public.users values(pg_temp.a(4));
   raise exception 'Staff became a customer';exception when insufficient_privilege then null;end;
 begin insert into public.workspaces(owner_id,kind,name) values(pg_temp.a(1),'Business','No');
   raise exception 'Private owner got company';exception when insufficient_privilege then null;end;
 begin insert into public.workspaces(owner_id,kind,name) values(pg_temp.a(2),'Family','No');
   raise exception 'Company owner got Family';exception when insufficient_privilege then null;end;
 begin insert into public.members(workspace_id,user_id,role) values(pg_temp.a(11),pg_temp.a(3),'Member');
   raise exception 'Employee joined Family';exception when insufficient_privilege then null;end;
 begin insert into public.members(workspace_id,user_id,role) values(pg_temp.a(12),pg_temp.a(1),'Reviewer');
   raise exception 'Personal joined company';exception when insufficient_privilege then null;end;
 begin insert into public.members(workspace_id,user_id,role) values(pg_temp.a(14),pg_temp.a(2),'Member');
   raise exception 'Owner also became employee';exception when insufficient_privilege then null;end;
 begin update public.workspaces set owner_id=pg_temp.a(8) where id=pg_temp.a(14);
   raise exception 'Reviewer retained while taking another company';exception when insufficient_privilege then null;end;
end$$;
-- New owner account and legacy clients must be unable to start a Business order
-- against a Personal budget after activation. Test actual authenticated RPCs.
update public.billing_catalog set available=true where plan='Business';
insert into public.prices(id,plan,cycle,currency,amount,included_seats,term_seat_price)
 values(pg_temp.a(50),'Business','Annual','USD',120,3,24);
set local role authenticated;
select pg_temp.actor(1);
do $$begin
 assert (public.account_context()=jsonb_build_object('user_id',auth.uid(),'account_type','personal'));
 assert public.app_access()='{"staff_role":null,"customer":true}'::jsonb;
 assert (select count(*) from public.workspaces)=2;
 assert public.member_role(pg_temp.a(12)) is null;
 begin
   perform public.start_browser_checkout((select id from public.workspaces where kind='Personal'),pg_temp.a(50),'new',4,'No','ZW');
   raise exception 'Opened company checkout from Personal';exception when insufficient_privilege then null;end;
 begin insert into public.invites(workspace_id,email,role) values(pg_temp.a(11),'p2-2@example.invalid','Member');
   raise exception 'Family invited business identity';exception when insufficient_privilege then null;end;
end$$;
select pg_temp.actor(2);
do $$begin
 assert public.account_context()->>'account_type'='business';
 assert (select count(*) from public.workspaces)=2;
 assert not exists(select from public.workspaces where kind<>'Business');
 assert public.member_role(pg_temp.a(12))='Owner' and public.member_role(pg_temp.a(13))='Owner';
 assert public.member_role(pg_temp.a(11)) is null and public.member_role(pg_temp.a(14)) is null;
 begin insert into public.invites(workspace_id,email,role) values(pg_temp.a(12),'p2-1@example.invalid','Member');
   raise exception 'Business invited Personal';exception when insufficient_privilege then null;end;
end$$;
insert into public.invites(workspace_id,email,role) values(pg_temp.a(12),'p2-3@example.invalid','Member'),
 (pg_temp.a(13),'p2-3@example.invalid','Reviewer'),(pg_temp.a(12),'p2-9@example.invalid','Viewer'),
 (pg_temp.a(12),'p2-10@example.invalid','Member');
reset role;
insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data) values
 (pg_temp.a(9),'p2-9@example.invalid',now(),'{"provider":"email"}'),
 (pg_temp.a(10),'p2-10@example.invalid',now(),'{"provider":"email","account_type":"business"}');
do $$begin
 assert exists(select from public.invites where email='p2-9@example.invalid' and status='Pending' and recipient_id is null);
 assert exists(select from public.invites where email='p2-10@example.invalid' and status='Pending' and recipient_id=pg_temp.a(10));
end$$;
-- With mailbox proof, an unrelated pre-signup Business offer still cannot
-- appear in a Personal inbox, bind to that user, or confer membership.
insert into auth.sessions(id,user_id,created_at) values(pg_temp.a(109),pg_temp.a(9),now());
insert into mushavo_internal.invitation_mailboxes(session_id,user_id,email)
 values(pg_temp.a(109),pg_temp.a(9),'p2-9@example.invalid');
select set_config('test.unbound',(select id::text from public.invites where email='p2-9@example.invalid'),true);
set local role authenticated;
select pg_temp.actor(9);
do $$begin
 assert public.invitation_mailbox_verified();
 assert public.family_notifications()='[]'::jsonb;
 assert not exists(select from public.invites where workspace_id=pg_temp.a(12));
 begin perform public.accept_invite(current_setting('test.unbound')::uuid);
   raise exception 'Unbound offer accepted with a private login';exception when insufficient_privilege or no_data_found then null;end;
 assert public.member_role(pg_temp.a(12)) is null;
end$$;
reset role;
select set_config('test.i',(select id::text from public.invites where recipient_id=pg_temp.a(3) and workspace_id=pg_temp.a(12)),true);
select set_config('test.j',(select id::text from public.invites where recipient_id=pg_temp.a(3) and workspace_id=pg_temp.a(13)),true);
set local role authenticated;
select pg_temp.actor(3);
do $$begin
 assert not exists(select from public.workspaces);
 perform public.accept_invite(current_setting('test.i')::uuid);
 perform public.accept_invite(current_setting('test.i')::uuid);
 assert public.member_role(pg_temp.a(12))='Member';
 begin perform public.accept_invite(current_setting('test.j')::uuid);
   raise exception 'Second company joined';exception when insufficient_privilege then null;end;
 assert public.member_role(pg_temp.a(13)) is null;
 assert (select count(*) from public.workspaces)=1;
end$$;
reset role;
do $$begin
 assert exists(select from public.invites where id=current_setting('test.j')::uuid and status='Pending');
 assert not exists(select from mushavo_internal.browser_checkouts where buyer=pg_temp.a(1));
end$$;
-- Removal applies immediately even with the old authenticated session.
delete from public.members where user_id=pg_temp.a(3);
set local role authenticated;
do $$begin
 assert public.member_role(pg_temp.a(12)) is null and public.business_book(pg_temp.a(12)) is null;
 assert not exists(select from public.workspaces);
 perform public.accept_invite(current_setting('test.j')::uuid);
 assert public.member_role(pg_temp.a(13))='Reviewer' and public.member_role(pg_temp.a(12)) is null;
end$$;
select pg_temp.actor(4);
select set_config('request.path','/rpc/account_context',true);
select public.check_app_request();
do $$begin
 assert public.account_context()->>'account_type'='staff';
 assert public.app_access()='{"staff_role":"Super Admin","customer":false}'::jsonb;
 assert public.member_role(pg_temp.a(12)) is null;
end$$;
reset role;
-- Profile restoration must not reset the binding or create a private workspace.
delete from public.users where user_id=pg_temp.a(2);
set local role authenticated;
select pg_temp.actor(2);
do $$begin
 assert public.member_role(pg_temp.a(12)) is null;
 begin perform public.account_context();raise exception 'Revoked context';exception when insufficient_privilege then null;end;
end$$;
reset role;
update auth.users set raw_app_meta_data='{}' where id=pg_temp.a(2);
insert into public.users(user_id) values(pg_temp.a(2));
do $$begin
 assert (select account_type from mushavo_internal.identity_scope where user_id=pg_temp.a(2))='business';
 assert (select count(*) from public.workspaces where owner_id=pg_temp.a(2))=2;
 assert public.member_role(pg_temp.a(12))='Owner';
end$$;
rollback;

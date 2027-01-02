-- Controls 10–24, 36, 38–40, 51, 58–59, 79–80, 83–84, 119.
-- Disposable DB only. No real addresses. Transactional wakes never commit.
begin;
set local plpgsql.check_asserts=on;
set constraints all immediate;
do $$begin
  assert not exists(select from mushavo_internal.notice_mail_config where enabled_at is not null);
  assert not has_function_privilege('anon','public.create_company_invitation(uuid,text,text)','execute');
  assert not has_function_privilege('anon','public.answer_company_invitation(text,boolean,boolean)','execute');
  assert not has_function_privilege('authenticated','public.claim_company_invitation_mail()','execute');
  assert not has_function_privilege('authenticated','public.finish_company_invitation_mail(uuid,integer,boolean)','execute');
  assert not has_table_privilege('authenticated','mushavo_internal.company_invitation_mail','select,insert,update,delete');
  assert not has_table_privilege('service_role','mushavo_internal.company_invitation_mail','select,insert,update,delete');
  assert not has_column_privilege('authenticated','public.invites','company_link','insert');
  assert not has_column_privilege('authenticated','public.invites','expires_at','insert');
end $$;
select mushavo_internal.activate_account_separation();
create function pg_temp.cid(n integer) returns uuid language sql immutable as $$
  select ('125e0000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
create function pg_temp.login(n integer,method text default 'password') returns void language sql as $$
  select set_config('request.jwt.claim.sub',pg_temp.cid(n)::text,true);
  select set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.cid(n),'role','authenticated',
    'email','co-'||n||'@example.invalid','session_id',pg_temp.cid(n+100),'aal','aal1',
    'amr',jsonb_build_array(jsonb_build_object('method',method,'timestamp',floor(extract(epoch from now())))))::text,true)
$$;
create function pg_temp.claim(test_key text) returns void language plpgsql as $$
declare mail jsonb;
begin
  mail:=public.claim_company_invitation_mail();
  assert mail is not null and (mail->>'token')~'^[0-9a-f]{64}$';
  assert public.finish_company_invitation_mail((mail->>'id')::uuid,(mail->>'revision')::integer,true);
  assert not public.finish_company_invitation_mail((mail->>'id')::uuid,(mail->>'revision')::integer,true);
  perform set_config('test.'||test_key,mail->>'token',true);
end $$;
create function pg_temp.blocked(token text,code text,consent boolean default true) returns void language plpgsql as $$
begin
  perform public.answer_company_invitation(token,true,consent);
  raise exception using errcode='XX000',message='Unexpected invitation acceptance';
exception when others then
  if sqlstate<>code then raise; end if;
end $$;
insert into auth.users(id,email,encrypted_password,raw_app_meta_data,raw_user_meta_data,email_confirmed_at,confirmation_sent_at)
  select pg_temp.cid(n),'co-'||n||'@example.invalid','fixture','{"provider":"email"}'::jsonb,
    case when n in (1,4) then '{"business_signup":"join"}'::jsonb else '{}'::jsonb end,
    now()-interval '2 minutes',now()-interval '3 minutes' from unnest(array[1,2,4,5]) n;
insert into auth.sessions(id,user_id,created_at)
  select pg_temp.cid(n+100),pg_temp.cid(n),now() from unnest(array[1,2,4,5]) n;
insert into public.workspaces(id,owner_id,name,kind,plan,seats,paid_through,business_setup_complete)
  select pg_temp.cid(n),pg_temp.cid(1),'Company '||n,'Business','Business',
    case when n=21 then 2 else 5 end,now()+interval '1 year',true from generate_series(21,22) n;

-- The disabled mail gate cannot capture first contact for later replay.
set local role authenticated;
select pg_temp.login(1);
do $$begin
  begin
    perform public.create_company_invitation(pg_temp.cid(21),'co-2@example.invalid','Reviewer');
    raise exception using errcode='XX000',message='Delivery disabled but an invitation was issued';
  exception when sqlstate 'MB503' then null; end;
end $$;
reset role;
update mushavo_internal.notice_mail_config set enabled_at=now()-interval '1 day';
update mushavo_internal.business_notice_install set launched=now()-interval '1 day';

set local role authenticated;
select pg_temp.login(5);
do $$begin
  begin
    perform public.create_company_invitation(pg_temp.cid(21),'co-2@example.invalid','Member');
    raise exception using errcode='XX000',message='Non-owner sent invitation';
  exception when insufficient_privilege then null; end;
end $$;
select pg_temp.login(1);
do $$declare offer jsonb;
begin
  offer:=public.create_company_invitation(pg_temp.cid(21),' Co-2@example.invalid ','Reviewer');
  assert offer->>'status'='Pending' and not (offer?'token');
  assert (offer->>'expires_at')::timestamptz between now()+interval '6 days' and now()+interval '8 days';
  perform set_config('test.original',offer->>'id',true);
  begin
    perform public.create_company_invitation(pg_temp.cid(21),'co-2@example.invalid','Member');
    raise exception using errcode='XX000',message='Duplicate seat';
  exception when sqlstate 'MB409' then null; end;
  begin
    perform public.create_company_invitation(pg_temp.cid(21),'co-5@example.invalid','Member');
    raise exception using errcode='XX000',message='Overbooked seats';
  exception when raise_exception then assert sqlerrm='All workspace places are taken'; end;
  begin
    perform public.resend_company_invitation((offer->>'id')::uuid);
    raise exception using errcode='XX000',message='Resent too early';
  exception when sqlstate 'MB429' then null; end;
end $$;
reset role;
do $$begin
  assert mushavo_internal.used_workspace_seats(pg_temp.cid(21))=2;
  assert not exists(select from mushavo_internal.notice_mail where kind='business_invite');
  assert (select recipient_id is null from public.invites where id=current_setting('test.original')::uuid);
  begin
    insert into public.members(workspace_id,user_id,role,invitation_membership)
      values(pg_temp.cid(21),pg_temp.cid(2),'Reviewer',true);
    raise exception using errcode='XX000',message='Unapproved mixed profile';
  exception when insufficient_privilege then null; end;
end $$;
set local role service_role;
select pg_temp.claim('old_link');
do $$begin assert public.claim_company_invitation_mail() is null; end $$;
set local role anon;
do $$declare v jsonb;
begin
  v:=public.company_invitation_preview(current_setting('test.old_link'));
  assert v @> '{"email":"co-2@example.invalid","role":"Reviewer","workspace_name":"Company 21"}';
  assert not v ?| array['recipient_id','user_id','account_type','workspace_profiles'];
  assert public.company_invitation_preview('not-a-token') is null;
end $$;
reset role;
update mushavo_internal.company_invitation_mail set requested_at=now()-interval '2 minutes'
  where invitation=current_setting('test.original')::uuid;
set local role authenticated;
select pg_temp.login(1);
do $$begin
  perform public.resend_company_invitation(current_setting('test.original')::uuid);
  assert public.company_invitation_preview(current_setting('test.old_link')) is null;
end $$;
set local role service_role;
select pg_temp.claim('current_link');
set local role authenticated;
select pg_temp.login(5);
select pg_temp.blocked(current_setting('test.current_link'),'MB403');
select pg_temp.login(2,'recovery');
select pg_temp.blocked(current_setting('test.current_link'),'MB403');
select pg_temp.login(2);
select pg_temp.blocked(current_setting('test.old_link'),'MB410');
select pg_temp.blocked(current_setting('test.current_link'),'MB422',false);
do $$begin
  assert public.account_context()->>'account_type'='personal';
  assert public.answer_company_invitation(current_setting('test.current_link'),true,true)->>'status'='Accepted';
  assert public.member_role(pg_temp.cid(21))='Reviewer';
  assert public.account_context() @> '{"account_type":"legacy","workspace_profiles":["personal","business"]}';
  assert public.company_invitation_preview(current_setting('test.current_link')) is null;
end $$;
select pg_temp.blocked(current_setting('test.current_link'),'MB410');
reset role;
do $$begin
  assert (select account_type='personal' from mushavo_internal.identity_scope where user_id=pg_temp.cid(2));
  assert (select count(*)=1 from public.workspaces where owner_id=pg_temp.cid(2) and kind='Personal');
  assert (select count(*)=1 from mushavo_internal.business_notices where recipient=pg_temp.cid(1)
    and event_key='invite:'||current_setting('test.original') and kind='invitation_result');
  assert not exists(select from mushavo_internal.company_invitation_mail where accepting is not null or token_digest is not null);
end $$;

-- A second pending offer cannot override a membership. Decline consumes
-- only that specific offer. The owner can send a new one after a decline.
set local role authenticated;
select pg_temp.login(1);
do $$begin perform public.create_company_invitation(pg_temp.cid(22),'co-2@example.invalid','Viewer'); end $$;
set local role service_role;
select pg_temp.claim('second_link');
set local role authenticated;
select pg_temp.login(2);
select pg_temp.blocked(current_setting('test.second_link'),'MB409');
do $$begin
  assert public.answer_company_invitation(current_setting('test.second_link'),false,false)->>'status'='Declined';
  assert public.member_role(pg_temp.cid(22)) is null;
  assert public.member_role(pg_temp.cid(21))='Reviewer';
end $$;
reset role;
delete from public.members where user_id=pg_temp.cid(2) and workspace_id=pg_temp.cid(21);
set local role authenticated;
select pg_temp.login(2);
do $$begin
  assert public.account_context()->>'account_type'='personal';
  assert public.member_role(pg_temp.cid(21)) is null;
end $$;

-- An unregistered recipient receives an email before any Auth row exists.
select pg_temp.login(1);
do $$begin perform public.create_company_invitation(pg_temp.cid(21),'co-3@example.invalid','Member'); end $$;
set local role service_role;
select pg_temp.claim('signup_link');
reset role;
insert into auth.users(id,email,encrypted_password,raw_app_meta_data,raw_user_meta_data,email_confirmed_at,confirmation_sent_at)
  values(pg_temp.cid(3),'co-3@example.invalid','fixture','{"provider":"email"}',
    '{"business_signup":"join","role":"Owner"}',null,now()-interval '3 minutes');
insert into auth.sessions(id,user_id,created_at) values(pg_temp.cid(103),pg_temp.cid(3),now());
set local role authenticated;
select pg_temp.login(3);
select pg_temp.blocked(current_setting('test.signup_link'),'MB403');
reset role;
update auth.users set email_confirmed_at=now()-interval '1 minute' where id=pg_temp.cid(3);
do $$begin
  assert not exists(select from public.workspaces where owner_id=pg_temp.cid(3));
  assert not exists(select from mushavo_internal.notice_mail where kind='business_invite');
end $$;
set local role authenticated;
select pg_temp.login(3);
do $$begin
  assert public.business_onboarding()->'invitations'='[]'::jsonb;
  assert public.answer_company_invitation(current_setting('test.signup_link'),true,true)->>'status'='Accepted';
  assert public.member_role(pg_temp.cid(21))='Member';
  assert public.account_context()->>'account_type'='business';
end $$;

-- Owner cancellation invalidates an in-flight mail job. Expiry releases a
-- seat before any worker sweep and allows the same address to be reinvited.
select pg_temp.login(1);
do $$declare v jsonb;
begin
  v:=public.create_company_invitation(pg_temp.cid(22),'co-2@example.invalid','Member');
  perform set_config('test.cancel',(v->>'id'),true);
end $$;
set local role service_role;
do $$declare v jsonb:=public.claim_company_invitation_mail();
begin
  assert v->>'id'=current_setting('test.cancel');
  perform set_config('test.cancel_link',v->>'token',true);
end $$;
set local role authenticated;
select pg_temp.login(1);
select public.manage_invite(current_setting('test.cancel')::uuid,'Cancelled');
set local role service_role;
do $$begin assert not public.finish_company_invitation_mail(current_setting('test.cancel')::uuid,1,true); end $$;
set local role authenticated;
select pg_temp.login(1);
do $$declare v jsonb;
begin
  assert public.company_invitation_preview(current_setting('test.cancel_link')) is null;
  v:=public.create_company_invitation(pg_temp.cid(22),'co-4@example.invalid','Viewer');
  perform set_config('test.expire',v->>'id',true);
end $$;
set local role service_role;
select pg_temp.claim('expired_link');
reset role;
update public.invites set expires_at=now()-interval '1 second' where id=current_setting('test.expire')::uuid;
do $$begin assert mushavo_internal.used_workspace_seats(pg_temp.cid(22))=1; end $$;
set local role authenticated;
select pg_temp.login(4);
select pg_temp.blocked(current_setting('test.expired_link'),'MB410');
select pg_temp.login(1);
do $$begin
  perform public.create_company_invitation(pg_temp.cid(22),'co-4@example.invalid','Viewer');
  assert (select status='Expired' from public.invites where id=current_setting('test.expire')::uuid);
end $$;
set local role service_role;
select pg_temp.claim('reinvite');
set local role authenticated;
select pg_temp.login(4);
do $$begin
  assert public.answer_company_invitation(current_setting('test.reinvite'),true,true)->>'status'='Accepted';
  assert public.member_role(pg_temp.cid(22))='Viewer';
end $$;

-- Older auto-confirmed and changed mailboxes require an independent challenge.
reset role;
do $$begin
  assert not has_function_privilege('anon','public.request_company_mailbox_code(text)','execute');
  assert not has_function_privilege('anon','public.verify_company_mailbox_code(text,text)','execute');
  assert not has_function_privilege('authenticated','mushavo_internal.claim_company_code()','execute');
  assert not has_function_privilege('authenticated','mushavo_internal.company_code_mac(uuid,text)','execute');
  assert not has_table_privilege('authenticated','mushavo_internal.company_membership_proof','select,insert,update,delete');
  assert not has_table_privilege('service_role','mushavo_internal.company_mailbox_challenge','select,insert,update,delete');
end $$;
create function pg_temp.second_session(n integer) returns void language plpgsql as $$
begin
  perform pg_temp.login(n);
  perform set_config('request.jwt.claims',
    jsonb_set(auth.jwt(),'{session_id}',to_jsonb(pg_temp.cid(n+200)::text))::text,true);
end $$;
create function pg_temp.verification() returns void language plpgsql as $$
declare mail jsonb:=public.claim_company_invitation_mail();
begin
  assert mail->>'type'='verify' and mail->>'code'~'^[0-9]{6}$' and not mail?'token';
  assert public.finish_company_invitation_mail((mail->>'id')::uuid,(mail->>'revision')::integer,true);
  perform set_config('test.otp',mail->>'code',true);
end $$;
insert into auth.users(id,email,encrypted_password,raw_app_meta_data,raw_user_meta_data,email_confirmed_at,confirmation_sent_at)
  values(pg_temp.cid(6),'co-6@example.invalid','fixture','{"provider":"email"}','{}',now(),null),
    (pg_temp.cid(7),'old-7@example.invalid','fixture','{"provider":"email"}','{"business_signup":"join"}',
      now(),now()-interval '1 minute');
update auth.users set email='co-7@example.invalid' where id=pg_temp.cid(7);
insert into auth.sessions(id,user_id,created_at)
  select pg_temp.cid(n+delta),pg_temp.cid(n),clock_timestamp() from unnest(array[6,7]) n
    cross join unnest(array[100,200]) delta;
set local role authenticated;
select pg_temp.login(1);
do $$begin perform public.create_company_invitation(pg_temp.cid(22),'co-6@example.invalid','Member'); end $$;
set local role service_role;
select pg_temp.claim('legacy');
set local role authenticated;
select pg_temp.login(6);
select pg_temp.blocked(current_setting('test.legacy'),'MB428');
do $$begin
  assert public.request_company_mailbox_code(current_setting('test.legacy'))='{"requested":true}'::jsonb;
  begin
    perform public.request_company_mailbox_code(current_setting('test.legacy'));
    raise exception using errcode='XX000',message='Mailbox resend was not throttled';
  exception when sqlstate 'MB429' then null; end;
end $$;
set local role service_role;
select pg_temp.verification();
set local role authenticated;
select pg_temp.login(6);
do $$declare wrong text:=lpad(((current_setting('test.otp')::int+1)%1000000)::text,6,'0');
begin
  for n in 1..5 loop
    assert public.verify_company_mailbox_code(current_setting('test.legacy'),wrong)='{"verified":false}'::jsonb;
  end loop;
  assert public.verify_company_mailbox_code(current_setting('test.legacy'),current_setting('test.otp'))='{"verified":false}'::jsonb;
end $$;
reset role;
update mushavo_internal.company_mailbox_limits set requested_at=now()-interval '2 minutes' where user_id=pg_temp.cid(6);
set local role authenticated;
select pg_temp.login(6);
select public.request_company_mailbox_code(current_setting('test.legacy'));
set local role service_role;
select pg_temp.verification();
set local role authenticated;
select pg_temp.second_session(6);
do $$begin
  assert public.verify_company_mailbox_code(current_setting('test.legacy'),current_setting('test.otp'))='{"verified":false}'::jsonb;
end $$;
select pg_temp.login(6);
do $$begin
  assert public.verify_company_mailbox_code(current_setting('test.legacy'),current_setting('test.otp'))='{"verified":true}'::jsonb;
  assert public.verify_company_mailbox_code(current_setting('test.legacy'),current_setting('test.otp'))='{"verified":false}'::jsonb;
  assert not public.invitation_mailbox_verified();
  assert public.member_role(pg_temp.cid(22)) is null;
end $$;
select pg_temp.second_session(6);
select pg_temp.blocked(current_setting('test.legacy'),'MB428');
select pg_temp.login(6);
do $$begin
  assert public.answer_company_invitation(current_setting('test.legacy'),true,true)->>'status'='Accepted';
  assert public.member_role(pg_temp.cid(22))='Member';
end $$;
select pg_temp.second_session(6);
do $$begin
  assert public.member_role(pg_temp.cid(22))='Member';
  assert public.member_role(pg_temp.cid(21)) is null;
  assert public.account_context() @> '{"account_type":"legacy","workspace_profiles":["personal","business"]}';
  assert not public.invitation_mailbox_verified();
  assert exists(select from public.members where workspace_id=pg_temp.cid(22) and user_id=pg_temp.cid(6));
end $$;
reset role;
do $$begin
  assert exists(select from mushavo_internal.company_membership_proof where user_id=pg_temp.cid(6));
  assert not exists(select from mushavo_internal.company_mailbox_challenge where user_id=pg_temp.cid(6));
end $$;
delete from public.members where workspace_id=pg_temp.cid(22) and user_id=pg_temp.cid(6);
do $$begin assert not exists(select from mushavo_internal.company_membership_proof where user_id=pg_temp.cid(6)); end $$;
set local role authenticated;
select pg_temp.login(1);
do $$declare offer jsonb;
begin
  offer:=public.create_company_invitation(pg_temp.cid(22),'co-6@example.invalid','Viewer');
  perform set_config('test.new_offer',offer->>'id',true);
end $$;
set local role service_role;
select pg_temp.claim('next_offer');
set local role authenticated;
select pg_temp.login(6);
select pg_temp.blocked(current_setting('test.next_offer'),'MB428');
do $$begin assert public.member_role(pg_temp.cid(22)) is null; end $$;
select pg_temp.login(1);
select public.manage_invite(current_setting('test.new_offer')::uuid,'Cancelled');

-- Changing a confirmed address cannot reuse signup proof. Resend and change
-- of address invalidate both pending and established mailbox evidence.
do $$declare offer jsonb;
begin
  offer:=public.create_company_invitation(pg_temp.cid(22),'co-7@example.invalid','Reviewer');
  perform set_config('test.changed_offer',offer->>'id',true);
end $$;
set local role service_role;
select pg_temp.claim('changed');
set local role authenticated;
select pg_temp.login(7);
select pg_temp.blocked(current_setting('test.changed'),'MB428');
select public.request_company_mailbox_code(current_setting('test.changed'));
set local role service_role;
select pg_temp.verification();
set local role authenticated;
select pg_temp.login(7);
do $$begin
  assert public.verify_company_mailbox_code(current_setting('test.changed'),current_setting('test.otp'))='{"verified":true}'::jsonb;
end $$;
reset role;
update mushavo_internal.company_invitation_mail set requested_at=now()-interval '2 minutes'
 where invitation=current_setting('test.changed_offer')::uuid;
update mushavo_internal.company_mailbox_limits set requested_at=now()-interval '2 minutes' where user_id=pg_temp.cid(7);
set local role authenticated;
select pg_temp.login(1);
do $$begin perform public.resend_company_invitation(current_setting('test.changed_offer')::uuid); end $$;
set local role service_role;
select pg_temp.claim('changed_new');
set local role authenticated;
select pg_temp.login(7);
select pg_temp.blocked(current_setting('test.changed'),'MB410');
select pg_temp.blocked(current_setting('test.changed_new'),'MB428');
select public.request_company_mailbox_code(current_setting('test.changed_new'));
set local role service_role;
select pg_temp.verification();
set local role authenticated;
select pg_temp.login(7);
do $$begin
  assert public.verify_company_mailbox_code(current_setting('test.changed_new'),current_setting('test.otp'))='{"verified":true}'::jsonb;
  assert public.answer_company_invitation(current_setting('test.changed_new'),true,true)->>'status'='Accepted';
end $$;
select pg_temp.second_session(7);
do $$begin
  assert public.member_role(pg_temp.cid(22))='Reviewer';
  assert not public.invitation_mailbox_verified();
end $$;
reset role;
update auth.users set email='other-7@example.invalid' where id=pg_temp.cid(7);
update auth.users set email='co-7@example.invalid' where id=pg_temp.cid(7);
do $$begin assert not exists(select from mushavo_internal.company_membership_proof where user_id=pg_temp.cid(7)); end $$;
set local role authenticated;
select pg_temp.login(7);
do $$begin assert public.member_role(pg_temp.cid(22)) is null; end $$;
rollback;

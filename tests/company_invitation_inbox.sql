-- Controls 10–24, 36, 38–40, 51, 58–59, 79–80, 83–84, 119.
-- Reproduce an invited employee confirming their signup and using normal
-- Business sign-in in a different tab, without the original email fragment.
begin;
set local plpgsql.check_asserts=on;
set constraints all immediate;
do $$declare
  answer text:='public.answer_company_inbox(uuid,integer,uuid,text,text,boolean,boolean)';
  core text:='mushavo_internal.decide_company_invitation(text,boolean,boolean,uuid,integer,uuid,text,text)';
begin
  assert not exists(select from mushavo_internal.notice_mail_config where enabled_at is not null);
  assert has_function_privilege('authenticated',answer,'execute');
  assert not has_function_privilege('anon',answer,'execute');
  assert not has_function_privilege('service_role',answer,'execute');
  assert not has_function_privilege('anon',core,'execute');
  assert not has_function_privilege('authenticated',core,'execute');
  assert not has_function_privilege('service_role',core,'execute');
end $$;
select mushavo_internal.activate_account_separation();
create function pg_temp.cid(n integer) returns uuid language sql immutable as $$
  select ('129e0000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
create function pg_temp.login(n integer,age_minutes integer default 0) returns void language sql as $$
  select set_config('request.jwt.claim.sub',pg_temp.cid(n)::text,true);
  select set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.cid(n),'role','authenticated',
    'email','inbox-'||n||'@example.invalid','session_id',pg_temp.cid(n+100),'aal','aal1',
    'amr',jsonb_build_array(jsonb_build_object('method','password',
      'timestamp',floor(extract(epoch from now()))-60*age_minutes)))::text,true)
$$;
create function pg_temp.deliver(test_key text) returns void language plpgsql as $$
declare m jsonb;
begin
  m:=public.claim_company_invitation_mail();
  assert m->>'token' is not null;
  assert public.finish_company_invitation_mail((m->>'id')::uuid,(m->>'revision')::integer,true);
  perform set_config('test.'||test_key,m->>'token',true);
end $$;
create function pg_temp.respond(item jsonb,accept_offer boolean default true,consent boolean default true)
returns jsonb language sql as $$
  select public.answer_company_inbox((item->>'id')::uuid,(item->>'revision')::integer,(item->>'workspace_id')::uuid,
    item->>'role',item->>'workspace_name',accept_offer,consent)
$$;
create function pg_temp.deny(item jsonb,expected text,consent boolean default true)
returns void language plpgsql as $$
begin
  perform pg_temp.respond(item,true,consent);
  raise exception using errcode='XX000',message='Unexpected inbox acceptance';
exception when others then
  if sqlstate<>expected then raise; end if;
end $$;

insert into auth.users(id,email,encrypted_password,raw_app_meta_data,raw_user_meta_data,email_confirmed_at,confirmation_sent_at)
  select pg_temp.cid(n),'inbox-'||n||'@example.invalid','fixture','{"provider":"email"}'::jsonb,
    case when n=4 then '{}'::jsonb else '{"business_signup":"join"}'::jsonb end,
    now()-interval '2 minutes',case when n<>5 then now()-interval '3 minutes' end from unnest(array[1,3,4,5]) n;
insert into auth.sessions(id,user_id,created_at)
  select pg_temp.cid(n+100),pg_temp.cid(n),now() from unnest(array[1,3,4,5]) n;
insert into public.workspaces(id,owner_id,name,kind,plan,seats,paid_through,business_setup_complete)
  select pg_temp.cid(n),pg_temp.cid(1),'Inbox '||n,'Business','Business',6,now()+interval '1 year',true
    from generate_series(21,22) n;
update mushavo_internal.notice_mail_config set enabled_at=now()-interval '1 day';
update mushavo_internal.business_notice_install set launched=now()-interval '1 day';

set local role authenticated;
select pg_temp.login(1);
do $$declare offer jsonb;
begin
  offer:=public.create_company_invitation(pg_temp.cid(21),'inbox-2@example.invalid','Member');
  perform set_config('test.id',offer->>'id',true);
end $$;
set local role service_role;
select pg_temp.deliver('initial_link');
reset role;
insert into auth.users(id,email,encrypted_password,raw_app_meta_data,raw_user_meta_data,email_confirmed_at,confirmation_sent_at)
  values(pg_temp.cid(2),'inbox-2@example.invalid','fixture','{"provider":"email"}',
    '{"business_signup":"join"}',null,now()-interval '3 minutes');
insert into auth.sessions(id,user_id,created_at) values(pg_temp.cid(102),pg_temp.cid(2),now());
set local role authenticated;
select pg_temp.login(2);
do $$begin assert not(public.business_onboarding() ? 'link_invitations'); end $$;
reset role;
update auth.users set email_confirmed_at=now()-interval '1 minute' where id=pg_temp.cid(2);
set local role authenticated;
select pg_temp.login(2);
do $$declare ctx jsonb:=public.business_onboarding(); item jsonb:=ctx#>'{link_invitations,0}';
begin
  assert ctx @> '{"mailbox_verified":true,"email_confirmed":true,"mode":"join"}';
  assert ctx->'invitations'='[]'::jsonb;
  assert jsonb_array_length(ctx->'link_invitations')=1;
  assert item->>'id'=current_setting('test.id') and (item->>'workspace_id')::uuid=pg_temp.cid(21);
  assert item @> '{"workspace_name":"Inbox 21","revision":1,"role":"Member","can_accept":true}';
  assert (item->>'expires_at')::timestamptz>now();
  assert item-array['id','workspace_id','workspace_name','role','revision','can_accept','expires_at']='{}'::jsonb;
  assert public.member_role(pg_temp.cid(21)) is null;
  perform set_config('test.offer',item::text,true);
  perform pg_temp.deny(item,'MB422',false);
  perform pg_temp.deny(item||'{"role":"Reviewer"}'::jsonb,'MB410');
  perform pg_temp.deny(item||'{"workspace_name":"A different company"}'::jsonb,'MB410');
  perform pg_temp.deny(item||jsonb_build_object('workspace_id',pg_temp.cid(22)),'MB410');
end $$;
select pg_temp.login(3);
do $$begin
  assert not(public.business_onboarding() ? 'link_invitations');
  perform pg_temp.deny(current_setting('test.offer')::jsonb,'MB410');
end $$;
select pg_temp.login(4);
select pg_temp.deny(current_setting('test.offer')::jsonb,'MB403');
select pg_temp.login(2,6);
select pg_temp.deny(current_setting('test.offer')::jsonb,'MB401');
reset role;
do $$begin
  assert exists(select from public.invites where id=current_setting('test.id')::uuid and status='Pending' and recipient_id is null);
  assert not exists(select from public.members where user_id=pg_temp.cid(2));
end $$;
update mushavo_internal.company_invitation_mail set requested_at=now()-interval '2 minutes'
  where invitation=current_setting('test.id')::uuid;
set local role authenticated;
select pg_temp.login(1);
do $$begin perform public.resend_company_invitation(current_setting('test.id')::uuid); end $$;
select pg_temp.login(2);
do $$begin assert not(public.business_onboarding() ? 'link_invitations'); end $$;
set local role service_role;
select pg_temp.deliver('replacement_link');
set local role authenticated;
select pg_temp.login(2);
do $$declare item jsonb:=public.business_onboarding()#>'{link_invitations,0}';
begin
  perform pg_temp.deny(current_setting('test.offer')::jsonb,'MB410');
  assert public.company_invitation_preview(current_setting('test.initial_link')) is null;
  assert item->>'revision'='2';
  assert pg_temp.respond(item)=jsonb_build_object('status','Accepted','workspace_id',pg_temp.cid(21));
  assert public.member_role(pg_temp.cid(21))='Member';
  assert not(public.business_onboarding() ? 'link_invitations');
  assert public.company_invitation_preview(current_setting('test.replacement_link')) is null;
  perform pg_temp.deny(item,'MB410');
end $$;
select pg_temp.login(1);
do $$begin perform public.create_company_invitation(pg_temp.cid(22),'inbox-2@example.invalid','Viewer'); end $$;
set local role service_role;
select pg_temp.deliver('second_link');
set local role authenticated;
select pg_temp.login(2);
do $$declare item jsonb:=public.business_onboarding()#>'{link_invitations,0}';
begin
  assert item->>'can_accept'='false';
  perform pg_temp.deny(item,'MB409');
  assert pg_temp.respond(item,false,false)->>'status'='Declined';
  assert public.company_invitation_preview(current_setting('test.second_link')) is null;
  assert public.member_role(pg_temp.cid(22)) is null and public.member_role(pg_temp.cid(21))='Member';
end $$;
-- A confirmed timestamp without independent mailbox verification is not enough.
select pg_temp.login(1);
do $$begin perform public.create_company_invitation(pg_temp.cid(22),'inbox-5@example.invalid','Member'); end $$;
set local role service_role;
select pg_temp.deliver('automatic_link');
set local role authenticated;
select pg_temp.login(5);
do $$begin
  assert not(public.business_onboarding() ? 'link_invitations');
  perform pg_temp.deny(current_setting('test.offer')::jsonb,'MB403');
end $$;
select pg_temp.login(1);
do $$begin perform public.create_company_invitation(pg_temp.cid(22),'inbox-3@example.invalid','Member'); end $$;
set local role service_role;
select pg_temp.deliver('expiring_link');
set local role authenticated;
select pg_temp.login(3);
do $$declare item jsonb:=public.business_onboarding()#>'{link_invitations,0}';
begin
  assert item->>'role'='Member';
  perform set_config('test.expiring',item::text,true);
end $$;
reset role;
update public.invites set expires_at=now()-interval '1 second'
  where id=(current_setting('test.expiring')::jsonb->>'id')::uuid;
set local role authenticated;
select pg_temp.login(3);
do $$begin
  assert not(public.business_onboarding() ? 'link_invitations');
  perform pg_temp.deny(current_setting('test.expiring')::jsonb,'MB410');
end $$;
reset role;
rollback;

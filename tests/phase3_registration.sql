-- Controls 10–24, 31, 51, 58–59, 72–76, 79–80, 94, 98–100, 119.
-- Fictional addresses and local Auth sessions. No delivery or payment workers.
begin;
set local plpgsql.check_asserts=on;
set constraints all immediate;
do $$
begin
  assert mushavo_internal.separated(), 'Use an isolated backend after simulated cutover';
  assert not exists(select from mushavo_internal.notice_mail_config where enabled_at is not null);
  assert has_function_privilege('authenticated','public.business_onboarding()','execute');
  assert not has_function_privilege('anon','public.business_onboarding()','execute');
  assert not has_function_privilege('service_role','public.business_onboarding()','execute');
  assert not has_function_privilege('authenticated','mushavo_internal.business_signup_session()','execute');
  assert not has_function_privilege('authenticated','mushavo_internal.business_confirmation()','execute');
  assert not has_table_privilege('authenticated','mushavo_internal.business_registration','select,insert,update,delete');
  assert not has_table_privilege('supabase_auth_admin','mushavo_internal.business_registration','select,insert,update,delete');
end $$;
create function pg_temp.reg(n integer) returns uuid language sql immutable as $$
  select ('121e0000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
create function pg_temp.login(n integer, method text default 'password') returns void language sql as $$
  select set_config('request.jwt.claim.sub',pg_temp.reg(n)::text,true);
  select set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.reg(n),'role','authenticated',
    'email','p3-reg-'||n||'@example.invalid','session_id',pg_temp.reg(100+n),'aal','aal1',
    'amr',jsonb_build_array(jsonb_build_object('method',method,'timestamp',floor(extract(epoch from now())))))::text,true)
$$;
create function pg_temp.no_onboarding() returns void language plpgsql as $$
begin
  perform public.business_onboarding();
  raise exception using errcode='XX000',message='Business onboarding was exposed to the wrong login';
exception when insufficient_privilege then null;
end $$;
create function pg_temp.no_decision(offer uuid) returns void language plpgsql as $$
begin
  begin
    perform public.accept_invite(offer);
    raise exception using errcode='XX000',message='Wrong login accepted an invitation';
  exception when no_data_found or insufficient_privilege then null; end;
  begin
    perform public.manage_invite(offer,'Declined');
    raise exception using errcode='XX000',message='Wrong login declined an invitation';
  exception when no_data_found or insufficient_privilege then null; end;
end $$;

insert into public.prices(id,plan,cycle,currency,amount,included_seats,term_seat_price) values
  (pg_temp.reg(50),'Business','Annual','USD',120,3,24),
  (pg_temp.reg(51),'Business','Monthly','USD',15,3,3),
  (pg_temp.reg(52),'Family','Annual','USD',40,3,null),
  (pg_temp.reg(53),'Business','Annual','ZAR',1800,3,360);
update public.billing_catalog set available=true where plan='Business';
-- Staged 1.3.40 signups continue to provision their legacy workspace.
savepoint staged;
update mushavo_internal.account_policy set separated=false;
insert into auth.users(id,email,raw_app_meta_data,raw_user_meta_data)
  values(pg_temp.reg(90),'old-client@example.invalid','{"provider":"email"}',
    jsonb_build_object('signup_price',pg_temp.reg(50),'currency','ZAR'));
do $$begin
  assert exists(select from mushavo_internal.identity_scope where user_id=pg_temp.reg(90) and account_type='legacy');
  assert exists(select from public.workspaces where owner_id=pg_temp.reg(90) and kind='Personal' and currency='ZAR');
end $$;
do $$begin
  begin
    insert into auth.users(id,email,raw_app_meta_data,raw_user_meta_data)
      values(pg_temp.reg(91),'early-client@example.invalid','{"provider":"email"}','{"business_signup":"join"}');
    raise exception using errcode='XX000',message='Early Business signup fell back to a Personal workspace';
  exception when invalid_parameter_value then null; end;
  assert not exists(select from auth.users where id=pg_temp.reg(91));
end $$;
rollback to savepoint staged;

-- Register through the actual deferred trigger. Later metadata edits, even
-- in the same transaction, cannot select a different mode or grant a role.
set constraints all deferred;
set local role supabase_auth_admin;
insert into auth.users(id,email,encrypted_password,raw_app_meta_data,raw_user_meta_data,email_confirmed_at,confirmation_sent_at)
  values(pg_temp.reg(1),'p3-reg-1@example.invalid','fixture','{"provider":"email"}',
      '{"business_signup":"create","role":"Super Admin","account_type":"personal","workspace_id":"forged",
       "signup_agreement":{"action":"create_account","terms":"2026-12-24.1","privacy":"2026-12-26.1"}}',
      now(),now()-interval '2 minutes'),
    (pg_temp.reg(4),'p3-reg-4@example.invalid','fixture','{"provider":"email"}',
      '{"account_type":"business","staff_only":true}',now(),now()-interval '1 minute'),
    (pg_temp.reg(5),'p3-reg-5@example.invalid','fixture','{"provider":"email"}',
      '{"business_signup":"create"}',now(),now()-interval '1 minute'),
    (pg_temp.reg(8),'p3-reg-8@example.invalid','fixture','{"provider":"email"}','{}',now(),null);
update auth.users set raw_user_meta_data='{"business_signup":"join","role":"Owner"}'
  where id in (pg_temp.reg(1),pg_temp.reg(4));
update auth.users set raw_app_meta_data=raw_app_meta_data||'{"staff_only":true}' where id=pg_temp.reg(5);
update auth.users set raw_app_meta_data=raw_app_meta_data||'{"account_type":"business"}' where id=pg_temp.reg(8);
set constraints all immediate;
reset role;
insert into public.staff(user_id,role) values(pg_temp.reg(5),'Support');
do $$begin
  assert (select account_type='business' from mushavo_internal.identity_scope where user_id=pg_temp.reg(1));
  assert (select account_type='personal' from mushavo_internal.identity_scope where user_id=pg_temp.reg(4));
  assert (select account_type='business' from mushavo_internal.identity_scope where user_id=pg_temp.reg(8));
  assert exists(select from mushavo_internal.policy_acceptances where user_id=pg_temp.reg(1) and signup_confirmed_at is not null);
  assert not exists(select from public.users where user_id=pg_temp.reg(5));
  assert not exists(select from public.workspaces where owner_id in (pg_temp.reg(1),pg_temp.reg(5),pg_temp.reg(8)));
  assert not exists(select from public.members where user_id=pg_temp.reg(1));
  assert not exists(select from public.staff where user_id=pg_temp.reg(1));
  assert not exists(select from public.invoices where user_id=pg_temp.reg(1));
end $$;
-- Reusing an existing customer address cannot convert the original profile.
insert into auth.users(id,email,raw_app_meta_data,raw_user_meta_data)
  values(pg_temp.reg(99),'p3-reg-4@example.invalid','{"provider":"email"}','{"business_signup":"join"}')
  on conflict do nothing;
do $$begin
  assert not exists(select from public.users where user_id=pg_temp.reg(99));
  assert exists(select from public.workspaces where owner_id=pg_temp.reg(4) and kind='Personal');
end $$;

-- Explicit price must be a live annual Business offer. A preference never
-- creates an invoice, seat or workspace. Recheck eligibility on every read.
insert into auth.users(id,email,raw_app_meta_data,raw_user_meta_data,email_confirmed_at,confirmation_sent_at)
  values(pg_temp.reg(7),'p3-reg-7@example.invalid','{"provider":"email"}',
      jsonb_build_object('business_signup','create','signup_price',pg_temp.reg(53)),now(),now()-interval '1 minute');
do $$
begin
  assert (select price_id=pg_temp.reg(53) from mushavo_internal.business_registration where user_id=pg_temp.reg(7));
  for n in 51..52 loop
    begin
      insert into auth.users(id,email,raw_app_meta_data,raw_user_meta_data)
        values(pg_temp.reg(95),'wrong-plan@example.invalid','{"provider":"email"}',
          jsonb_build_object('business_signup','create','signup_price',pg_temp.reg(n)));
      raise exception using errcode='XX000',message='Wrong plan became a Business offer';
    exception when raise_exception then if sqlerrm<>'Select an available annual Business plan.' then raise; end if; end;
  end loop;
  begin
    insert into auth.users(id,email,raw_app_meta_data,raw_user_meta_data)
      values(pg_temp.reg(96),'unknown-mode@example.invalid','{"provider":"email"}','{"business_signup":"Owner"}');
    raise exception using errcode='XX000',message='Unknown Business registration path accepted';
  exception when invalid_parameter_value then null; end;
end $$;
insert into auth.sessions(id,user_id,created_at)
  select pg_temp.reg(100+n),pg_temp.reg(n),now() from unnest(array[1,4,5,7,8]) n;
set local role authenticated;
select pg_temp.login(1);
do $$declare result jsonb:=public.business_onboarding();
begin
  assert result @> '{"mode":"create","email_confirmed":true,"mailbox_verified":true,"can_create":true}';
  assert result->>'price_id'=pg_temp.reg(50)::text and result->'invitations'='[]'::jsonb;
  assert not exists(select from public.workspaces);
end $$;
select pg_temp.login(4);
select pg_temp.no_onboarding();
select pg_temp.login(5);
select pg_temp.no_onboarding();
reset role;

-- An active monthly offer cannot replace a withdrawn annual one.
update public.prices set active=false where plan='Business' and cycle='Annual';
do $$begin
  begin
    insert into auth.users(id,email,raw_app_meta_data,raw_user_meta_data)
      values(pg_temp.reg(98),'withdrawn-price@example.invalid','{"provider":"email"}','{"business_signup":"create"}');
    raise exception using errcode='XX000',message='Inactive annual offer accepted';
  exception when raise_exception then if sqlerrm<>'Select an available annual Business plan.' then raise; end if; end;
end $$;
set local role authenticated;
select pg_temp.login(7);
do $$begin
  assert public.business_onboarding()->>'can_create'='false';
  assert not (public.business_onboarding() ? 'price_id');
end $$;
reset role;
update public.prices set active=true where id in (pg_temp.reg(50),pg_temp.reg(53));

-- Existing companies are seeded separately from the registration under test.
insert into public.workspaces(id,owner_id,name,kind,plan,seats,paid_through,business_setup_complete)
  select pg_temp.reg(n),pg_temp.reg(1),'Company '||n,'Business','Business',10,now()+interval '1 year',true
    from generate_series(20,21) n;
set local role authenticated;
select pg_temp.login(1);
insert into public.invites(workspace_id,email,role) values
  (pg_temp.reg(20),'p3-reg-2@example.invalid','Reviewer'),
  (pg_temp.reg(21),'p3-reg-2@example.invalid','Viewer'),
  (pg_temp.reg(20),'p3-reg-6@example.invalid','Member'),
  (pg_temp.reg(20),'p3-reg-9@example.invalid','Member');
select set_config('test.offer',(select id::text from public.invites
  where email='p3-reg-2@example.invalid' and workspace_id=pg_temp.reg(20)),true);
select set_config('test.other',(select id::text from public.invites
  where email='p3-reg-2@example.invalid' and workspace_id=pg_temp.reg(21)),true);
select set_config('test.auto',(select id::text from public.invites where email='p3-reg-6@example.invalid'),true);
select set_config('test.private',(select id::text from public.invites where email='p3-reg-9@example.invalid'),true);
reset role;

-- Personal signup after an unbound offer cannot see or decline that offer,
-- even when it has independently verified its mailbox in the current session.
insert into auth.users(id,email,raw_app_meta_data,email_confirmed_at)
  values(pg_temp.reg(9),'p3-reg-9@example.invalid','{"provider":"email"}',now());
insert into auth.sessions(id,user_id,created_at) values(pg_temp.reg(109),pg_temp.reg(9),now());
set local role authenticated;
select pg_temp.login(9,'magiclink');
select public.verify_invitation_mailbox();
select pg_temp.no_decision(current_setting('test.private')::uuid);
reset role;

-- Sales switches cannot reveal whether an address has a pending invitation.
update public.billing_catalog set available=false where plan in ('Free','Business');
do $$begin
  begin
    insert into auth.users(id,email,raw_app_meta_data,raw_user_meta_data)
      values(pg_temp.reg(97),'closed-plan@example.invalid','{"provider":"email"}','{"business_signup":"create"}');
    raise exception using errcode='XX000',message='Closed Business plan accepted a new purchase signup';
  exception when raise_exception then if sqlerrm<>'Select an available annual Business plan.' then raise; end if; end;
end $$;
insert into auth.users(id,email,encrypted_password,raw_app_meta_data,raw_user_meta_data,email_confirmed_at,confirmation_sent_at)
  values(pg_temp.reg(2),'p3-reg-2@example.invalid','fixture','{"provider":"email"}',
    '{"business_signup":"join","role":"Owner","account_type":"personal",
      "signup_agreement":{"action":"create_account","terms":"2026-12-24.1","privacy":"2026-12-26.1"}}',
    null,now()-interval '1 minute'),
    (pg_temp.reg(3),'p3-reg-3@example.invalid','fixture','{"provider":"email"}',
     '{"business_signup":"join","staff_only":true}',now(),now()-interval '1 minute'),
    (pg_temp.reg(6),'p3-reg-6@example.invalid','fixture','{"provider":"email"}','{"business_signup":"join"}',now(),null);
insert into auth.sessions(id,user_id,created_at) select pg_temp.reg(100+n),pg_temp.reg(n),now() from unnest(array[2,3,6]) n;
do $$begin
  assert exists(select from mushavo_internal.pending_signup_agreements where user_id=pg_temp.reg(2));
  assert not exists(select from public.members where user_id in (pg_temp.reg(2),pg_temp.reg(3),pg_temp.reg(6)));
  assert not exists(select from public.workspaces where owner_id in (pg_temp.reg(2),pg_temp.reg(3),pg_temp.reg(6)));
  assert (select count(*)=2 from public.invites where recipient_id=pg_temp.reg(2) and status='Pending');
end $$;
set local role authenticated;
select pg_temp.login(2);
do $$begin
  assert public.business_onboarding()='{"mode":"join","email_confirmed":false,"mailbox_verified":false,"can_create":false,"invitations":[]}'::jsonb;
  perform pg_temp.no_decision(current_setting('test.offer')::uuid);
end $$;
select pg_temp.login(3);
do $$begin
  assert public.business_onboarding()='{"mode":"join","email_confirmed":true,"mailbox_verified":true,"can_create":false,"invitations":[]}'::jsonb;
  perform pg_temp.no_decision(current_setting('test.offer')::uuid);
end $$;
select pg_temp.login(6);
do $$begin
  assert public.business_onboarding()->'invitations'='[]'::jsonb;
  perform pg_temp.no_decision(current_setting('test.auto')::uuid);
  perform pg_temp.login(6,'magiclink');
  perform public.verify_invitation_mailbox();
  assert jsonb_array_length(public.business_onboarding()->'invitations')=1;
end $$;
reset role;
update auth.sessions set not_after=now()-interval '1 minute' where id=pg_temp.reg(106);
set local role authenticated;
select pg_temp.no_onboarding();
select pg_temp.no_decision(current_setting('test.auto')::uuid);
reset role;

update auth.users set email_confirmed_at=now(),raw_user_meta_data='{"business_signup":"create","role":"Owner"}'
  where id=pg_temp.reg(2);
do $$begin
  assert exists(select from mushavo_internal.policy_acceptances where user_id=pg_temp.reg(2) and signup_confirmed_at is not null);
  assert not exists(select from mushavo_internal.pending_signup_agreements where user_id=pg_temp.reg(2));
end $$;
set local role authenticated;
select pg_temp.login(2);
do $$declare result jsonb:=public.business_onboarding();
begin
  assert result @> '{"mode":"join","email_confirmed":true,"mailbox_verified":true,"can_create":false}';
  assert jsonb_array_length(result->'invitations')=2;
  assert result->'invitations' @> jsonb_build_array(jsonb_build_object(
    'id',current_setting('test.offer'),'workspace_id',pg_temp.reg(20),'workspace_name','Company 20',
    'role','Reviewer','can_accept',true));
  assert result::text not like '%@%' and not exists(select from public.workspaces);
  perform public.accept_invite(current_setting('test.offer')::uuid);
  perform public.accept_invite(current_setting('test.offer')::uuid);
  assert public.member_role(pg_temp.reg(20))='Reviewer' and public.member_role(pg_temp.reg(21)) is null;
  assert public.business_onboarding()#>>'{invitations,0,can_accept}'='false';
  begin
    perform public.accept_invite(current_setting('test.other')::uuid);
    raise exception using errcode='XX000',message='Employee joined a second company';
  exception when insufficient_privilege then null; end;
  perform public.manage_invite(current_setting('test.other')::uuid,'Declined');
  perform public.manage_invite(current_setting('test.other')::uuid,'Declined');
  assert public.business_onboarding()->'invitations'='[]'::jsonb;
end $$;
reset role;

-- Reopening annual sales makes creation available to an unattached joiner,
-- never to an employee. A removed employee cannot replay an accepted offer.
update public.billing_catalog set available=true where plan in ('Business','Free');
set local role authenticated;
select pg_temp.login(3);
do $$begin assert public.business_onboarding() @> '{"mode":"join","can_create":true}'; end $$;
select pg_temp.login(2);
do $$begin assert public.business_onboarding() @> '{"mode":"join","can_create":false}'; end $$;
select pg_temp.login(1);
select public.remove_member(pg_temp.reg(20),pg_temp.reg(2));
select public.manage_invite(current_setting('test.private')::uuid,'Cancelled');
select pg_temp.login(2);
select public.accept_invite(current_setting('test.offer')::uuid);
do $$begin
  assert public.member_role(pg_temp.reg(20)) is null;
  assert not exists(select from public.workspaces);
  assert public.business_onboarding()->>'can_create'='true';
end $$;
reset role;
delete from public.users where user_id=pg_temp.reg(2);
set local role authenticated;
select pg_temp.no_onboarding();
reset role;
rollback;

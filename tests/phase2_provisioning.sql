-- Controls 10-24, 58-59, 79-80, 119. No worker calls or delivery configuration.
begin;
set local plpgsql.check_asserts=on;
do $$begin
 assert mushavo_internal.separated();
 assert not exists(select from mushavo_internal.notice_mail_config where enabled_at is not null);
end$$;
-- The admin metadata arrives in the same transaction after the initial insert.
set local role supabase_auth_admin;
insert into auth.users(id,email,encrypted_password,raw_app_meta_data,raw_user_meta_data,created_at,email_confirmed_at)
 values('120e0000-0000-4000-8000-000000000001','new-owner@example.invalid','fixture','{"provider":"email"}',
 '{"signup_agreement":{"action":"create_account","terms":"2026-12-24.1","privacy":"2026-12-26.1"}}',now(),now()),
 ('120e0000-0000-4000-8000-000000000002','new-admin@example.invalid','fixture','{"provider":"email"}','{}',now(),now());
update auth.users set raw_app_meta_data=raw_app_meta_data||'{"account_type":"business"}'
 where id='120e0000-0000-4000-8000-000000000001';
update auth.users set raw_app_meta_data=raw_app_meta_data||'{"staff_only":true}'
 where id='120e0000-0000-4000-8000-000000000002';
set constraints all immediate;
reset role;
do $$begin
 assert (select account_type from mushavo_internal.identity_scope where user_id='120e0000-0000-4000-8000-000000000001')='business';
 assert exists(select from mushavo_internal.policy_acceptances where user_id='120e0000-0000-4000-8000-000000000001' and signup_confirmed_at is not null);
 assert not exists(select from public.users where user_id='120e0000-0000-4000-8000-000000000002');
 assert not exists(select from public.workspaces where owner_id in ('120e0000-0000-4000-8000-000000000001','120e0000-0000-4000-8000-000000000002'));
end$$;
insert into public.staff(user_id,role) values('120e0000-0000-4000-8000-000000000002','Super Admin');
insert into auth.mfa_factors(user_id,id,factor_type,status,created_at,updated_at)
 values('120e0000-0000-4000-8000-000000000002',gen_random_uuid(),'totp','verified',now(),now());
set local role supabase_auth_admin;
do $$begin
 assert public.mushavo_access_token_hook('{"user_id":"120e0000-0000-4000-8000-000000000001","claims":{"role":"authenticated"}}') @> '{"claims":{"role":"authenticated"}}';
end$$;
set local role authenticated;
select set_config('request.jwt.claim.sub','120e0000-0000-4000-8000-000000000002',true);
select set_config('request.path','/rpc/account_context',true);
select public.check_app_request();
do $$begin
 assert public.account_context()='{"user_id":"120e0000-0000-4000-8000-000000000002","account_type":"staff"}'::jsonb;
 assert public.app_access() @> '{"staff_mfa_required":true,"customer":false}';
 perform set_config('request.path','/rpc/staff_navigation',true);
 begin perform public.check_app_request();raise exception 'Skipped second factor';exception when sqlstate 'PT403' then null;end;
end$$;
reset role;
-- A one-company owner can still transfer their company without losing a paid seat.
insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data)
 values('120e0000-0000-4000-8000-000000000003','new-reviewer@example.invalid',now(),'{"account_type":"business"}');
insert into public.workspaces(id,owner_id,name,kind,plan,paid_through,seats,business_setup_complete)
 values('120e0000-0000-4000-8000-000000000010','120e0000-0000-4000-8000-000000000001','Transfer','Business','Business',now()+interval '1 year',4,true);
insert into public.members(workspace_id,user_id,role) values
 ('120e0000-0000-4000-8000-000000000010','120e0000-0000-4000-8000-000000000003','Reviewer');
select set_config('request.jwt.claim.sub','120e0000-0000-4000-8000-000000000003',true);
select mushavo_internal.perform_transfer('120e0000-0000-4000-8000-000000000010','120e0000-0000-4000-8000-000000000001','120e0000-0000-4000-8000-000000000003');
do $$begin
 assert public.member_role('120e0000-0000-4000-8000-000000000010')='Owner';
 assert exists(select from public.workspaces where id='120e0000-0000-4000-8000-000000000010' and paid_through=now()+interval '1 year' and seats=4);
 assert exists(select from public.members where workspace_id='120e0000-0000-4000-8000-000000000010' and user_id='120e0000-0000-4000-8000-000000000001' and role='Member');
end$$;
rollback;

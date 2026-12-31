-- Fictional upgrade fixture in tests/phase2-local. Access and grants must stay unchanged.
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','120c0000-0000-4000-8000-000000000001',true);
do $$begin
 assert public.account_context()->>'account_type'='staff';
 assert public.account_context()->'workspace_profiles'='["personal","business"]'::jsonb;
end$$;
select set_config('request.jwt.claim.sub','120c0000-0000-4000-8000-000000000002',true);
do $$begin
 assert public.account_context()->>'account_type'='personal';
 assert not public.account_context()?'workspace_profiles';
end$$;
select set_config('request.jwt.claim.sub','120c0000-0000-4000-8000-000000000003',true);
do $$begin
 assert public.account_context()->>'account_type'='legacy';
 assert public.account_context()->'workspace_profiles'='["personal","business"]'::jsonb;
 assert public.member_role('120c0000-0000-4000-8000-000000000010')='Reviewer';
end$$;
reset role;
delete from public.members where user_id='120c0000-0000-4000-8000-000000000003';
insert into auth.mfa_factors(user_id,id,factor_type,status,created_at,updated_at)
 values ('120c0000-0000-4000-8000-000000000001',gen_random_uuid(),'totp','verified',now(),now());
set local role authenticated;
do $$begin
 assert public.account_context()->'workspace_profiles'='["personal"]'::jsonb;
end$$;
select set_config('request.jwt.claim.sub','120c0000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"aal":"aal1"}',true);
do $$begin
 assert (public.app_access()->>'staff_mfa_required')::boolean;
 assert not public.account_context()?'workspace_profiles';
end$$;
select set_config('request.jwt.claims','{"aal":"aal2"}',true);
do $$begin
 assert public.account_context()->'workspace_profiles'='["personal","business"]'::jsonb;
 assert not has_function_privilege('anon','public.account_context()','execute');
end$$;
rollback;

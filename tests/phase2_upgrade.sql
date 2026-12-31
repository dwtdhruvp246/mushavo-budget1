-- Run after 120 on the database seeded with phase2-local/legacy.sql.
begin;
set local plpgsql.check_asserts=on;
set constraints all immediate;
do $$begin
 assert not mushavo_internal.separated();
 perform set_config('request.jwt.claim.sub','120c0000-0000-4000-8000-000000000001',true);
 insert into public.invites(workspace_id,email,role)
 values('120c0000-0000-4000-8000-000000000010','p2-old-private@example.invalid','Member');
 begin
   perform mushavo_internal.activate_account_separation();
   raise exception 'Enabled with unresolved invitation';
 exception when sqlstate 'PT409' then null;end;
 assert not mushavo_internal.separated();
 update public.invites set status='Cancelled' where email='p2-old-private@example.invalid';
 -- The old model can have an employee linked to two companies. Never select one silently.
 insert into public.workspaces(id,owner_id,kind,plan,name,paid_through,seats)
 values('120c0000-0000-4000-8000-000000000012','120c0000-0000-4000-8000-000000000001','Business','Business','Extra fixture',now()+interval '1 year',5);
 insert into public.members(workspace_id,user_id,role) values
 ('120c0000-0000-4000-8000-000000000012','120c0000-0000-4000-8000-000000000003','Viewer');
 begin
   perform mushavo_internal.activate_account_separation();
   raise exception 'Enabled with overlapping employment';
 exception when sqlstate 'PT409' then null;end;
 assert not mushavo_internal.separated();
 assert (select count(*) from public.members where user_id='120c0000-0000-4000-8000-000000000003')=2;
 delete from public.members where workspace_id='120c0000-0000-4000-8000-000000000012';
 perform mushavo_internal.activate_account_separation();
 perform mushavo_internal.activate_account_separation();
 assert mushavo_internal.separated();
 assert (select count(*) from mushavo_internal.identity_scope where account_type='legacy'
         and user_id in ('120c0000-0000-4000-8000-000000000001','120c0000-0000-4000-8000-000000000003'))=2;
 assert (select account_type from mushavo_internal.identity_scope where user_id='120c0000-0000-4000-8000-000000000002')='personal';
end$$;
set local role authenticated;
select set_config('request.jwt.claim.sub','120c0000-0000-4000-8000-000000000001',true);
do $$begin
 assert public.app_access()='{"staff_role":"Super Admin","customer":true}'::jsonb;
 assert public.account_context()->>'account_type'='staff';
 assert public.member_role('120c0000-0000-4000-8000-000000000010')='Owner';
 assert public.member_role('120c0000-0000-4000-8000-000000000011')='Owner';
 assert exists(select from public.payments where id='120c0000-0000-4000-8000-000000000020' and amount=20);
 assert public.business_book('120c0000-0000-4000-8000-000000000010') is not null;
end$$;
select set_config('request.jwt.claim.sub','120c0000-0000-4000-8000-000000000003',true);
do $$begin
 assert public.account_context()->>'account_type'='legacy';
 assert public.member_role('120c0000-0000-4000-8000-000000000010')='Reviewer';
 assert public.member_role('120c0000-0000-4000-8000-000000000011') is null;
end$$;
reset role;
rollback;

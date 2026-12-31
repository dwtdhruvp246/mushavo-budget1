-- Upgrade fixture, run on disposable migration 119. No production data.
begin;
set constraints all immediate;
insert into auth.users(id,email,email_confirmed_at) values
 ('120c0000-0000-4000-8000-000000000001','p2-old-mixed@example.invalid',now()),
 ('120c0000-0000-4000-8000-000000000002','p2-old-private@example.invalid',now()),
 ('120c0000-0000-4000-8000-000000000003','p2-old-team@example.invalid',now());
insert into public.staff(user_id,role) values('120c0000-0000-4000-8000-000000000001','Super Admin');
insert into public.workspaces(id,owner_id,kind,name,plan,currency,paid_through,seats,business_setup_complete)
 values('120c0000-0000-4000-8000-000000000010','120c0000-0000-4000-8000-000000000001','Business','Fixture old','Business','USD',now()+interval '1 year',5,true),
 ('120c0000-0000-4000-8000-000000000011','120c0000-0000-4000-8000-000000000001','Family','Fixture family','Family','USD',now()+interval '2 years',4,true);
insert into public.members(workspace_id,user_id,role) values
 ('120c0000-0000-4000-8000-000000000010','120c0000-0000-4000-8000-000000000003','Reviewer');
set local role authenticated;
select set_config('request.jwt.claim.sub','120c0000-0000-4000-8000-000000000001',true);
select public.record_purchase('120c0000-0000-4000-8000-000000000020',id,'Test purchase',20,'USD','Groceries',current_date,'Cash','','',null)
 from public.workspaces where owner_id=auth.uid() and kind='Personal';
select public.business_record('120c0000-0000-4000-8000-000000000010','120c0000-0000-4000-8000-000000000021','Income received',
 '{"title":"Test income","amount":"47.25","currency":"USD","date":"2020-02-01","source":"Cash","party":"Fixture customer","category":"Sales"}');
commit;

-- Only for the disposable migration test. The owner is the existing cash
-- upgrade fixture. No account or financial data is changed here.
begin;
set local plpgsql.check_asserts=on;
\if :before_upgrade
insert into public.workspaces(id,owner_id,name,kind,plan,currency,seats,term_started_at,paid_through)
values('fa990000-0000-4000-a000-000000000001','10000000-0000-4000-a000-000000000099',
  'Former roster fixture','Family','Family','USD',4,now(),now()+interval '1 year');
insert into mushavo_internal.removed_family_members
  (workspace_id,user_id,display_name,email,phone,colour,relationship_role,joined_at,removed_at)
select 'fa990000-0000-4000-a000-000000000001',uid::uuid,display_label,email,phone,'#006644','Adult',
       '2026-01-01 00:00:00+00','2026-02-01 00:00:00+00'
from (values
 ('fa990000-0000-4000-a000-000000000002','Family Member','name@example.invalid','+263 77 000 0002'),
 ('fa990000-0000-4000-a000-000000000003','fallback@example.invalid','fallback@example.invalid',null),
 ('fa990000-0000-4000-a000-000000000004','+263 77 000 0004',null,'+263 77 000 0004')
) fixture(uid,display_label,email,phone);
\else
do $$declare fam uuid:='fa990000-0000-4000-a000-000000000001'; begin
  assert (select count(*)=3 and bool_and(email is null and phone is null and colour is null
    and relationship_role='Adult' and joined_at='2026-01-01 00:00:00+00' and removed_at='2026-02-01 00:00:00+00'
    and display_name=case when user_id='fa990000-0000-4000-a000-000000000002' then 'Family Member' else 'Former member' end)
    from mushavo_internal.removed_family_members where workspace_id=fam), 'Old contact data or altered membership history';
end$$;
delete from public.workspaces where id='fa990000-0000-4000-a000-000000000001' and name='Former roster fixture';
\endif
commit;

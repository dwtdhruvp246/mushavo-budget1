-- Keep the support-form audience notices in step with the policies on all three records.
begin;
set constraints all immediate;
insert into auth.users(id,email)
select ('fa720000-0000-4000-a000-' || lpad(n::text,12,'0'))::uuid,
       'ticket-fixture-' || n || '@example.invalid'
from generate_series(1,7) as actors(n);
insert into public.staff(user_id,role) values
  ('fa720000-0000-4000-a000-000000000004','Support'),
  ('fa720000-0000-4000-a000-000000000005','Super Admin'),
  ('fa720000-0000-4000-a000-000000000006','Finance');
insert into public.workspaces(id,owner_id,name,kind,plan,currency,seats,term_started_at,paid_through)
values ('fa730000-0000-4000-a000-000000000001','fa720000-0000-4000-a000-000000000001',
        'Support fixture household','Family','Family','ZAR',4,now(),now()+interval '1 year');
insert into public.members(workspace_id,user_id,role) values
  ('fa730000-0000-4000-a000-000000000001','fa720000-0000-4000-a000-000000000002','Viewer'),
  ('fa730000-0000-4000-a000-000000000001','fa720000-0000-4000-a000-000000000007','Member');

set local role authenticated;
select set_config('request.jwt.claim.sub','fa720000-0000-4000-a000-000000000001',true);
insert into public.tickets(workspace_id,subject,message)
select id,kind || ' support fixture','A question for this workspace.'
from public.workspaces where owner_id=auth.uid() and kind in ('Family','Personal');
insert into public.ticket_messages(ticket_id,body)
select id,subject || ' reply' from public.tickets where subject in ('Family support fixture','Personal support fixture');

-- The contact page always uses the public intake, including for a signed-in visitor.
set local role anon;
select set_config('request.headers','{"x-forwarded-for":"192.0.2.28"}',true);
select public.submit_contact('fa740000-0000-4000-a000-000000000001',
  'ticket-fixture-1@example.invalid','A private support fixture.','Support');

set local role authenticated;
do $$
declare actor record;
begin
  for actor in select * from (values
    (1,'Owner',true,true,false),
    (2,'Viewer',true,false,false),
    (3,'Outside customer',false,false,false),
    (4,'Support',true,true,true),
    (5,'Super Admin',true,true,true),
    (6,'Finance',false,false,false),
    (7,'Member',true,false,false)
  ) as roles(n,label,see_family,see_personal,see_enquiry)
  loop
    perform set_config('request.jwt.claim.sub','fa720000-0000-4000-a000-' || lpad(actor.n::text,12,'0'),true);
    if (exists(select from public.tickets where subject='Family support fixture')) <> actor.see_family
      or (exists(select from public.ticket_messages where body='Family support fixture reply')) <> actor.see_family then
      raise exception 'Unexpected Family ticket or reply visibility for %',actor.label;
    end if;
    if (exists(select from public.tickets where subject='Personal support fixture')) <> actor.see_personal
      or (exists(select from public.ticket_messages where body='Personal support fixture reply')) <> actor.see_personal then
      raise exception 'Unexpected Personal ticket or reply visibility for %',actor.label;
    end if;
    if (exists(select from public.enquiries where id='fa740000-0000-4000-a000-000000000001')) <> actor.see_enquiry then
      raise exception 'Unexpected private enquiry visibility for %',actor.label;
    end if;
  end loop;
end $$;

reset role;
delete from public.members where workspace_id='fa730000-0000-4000-a000-000000000001'
  and user_id='fa720000-0000-4000-a000-000000000002';
set local role authenticated;
select set_config('request.jwt.claim.sub','fa720000-0000-4000-a000-000000000002',true);
do $$
begin
  if exists(select from public.tickets where subject='Family support fixture') or
     exists(select from public.ticket_messages where body='Family support fixture reply') then
    raise exception 'A removed viewer retained access to the Family support thread';
  end if;
end $$;
rollback;

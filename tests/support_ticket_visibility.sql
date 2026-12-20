-- Keep the support-form audience notices in step with the policies on all three records.
begin;
set constraints all immediate;
insert into auth.users(id,email,raw_app_meta_data)
select ('fa720000-0000-4000-a000-' || lpad(n::text,12,'0'))::uuid,
       'ticket-fixture-' || n || '@example.invalid',
       case when n=4 then '{"staff_only":true}'::jsonb else '{}'::jsonb end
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

-- Close through the staff action and the previous client's direct status update.
do $$
declare family_id uuid; personal_id uuid; actor record; target record;
begin
  perform set_config('request.jwt.claim.sub','fa720000-0000-4000-a000-000000000004',true);
  select id into strict family_id from public.tickets where subject='Family support fixture';
  perform set_config('request.path','/rpc/staff_ticket_reply',true);
  perform public.check_app_request();
  begin
    perform public.staff_ticket_reply(family_id,'   ','Closed','Open');
    raise exception 'An empty staff message was accepted';
  exception when check_violation then null;
  end;
  -- A rejected message must have left the previous status intact.
  perform public.staff_ticket_reply(family_id,'Reminder fixed.','Closed','Open');
  begin
    perform public.staff_ticket_reply(family_id,'Stale response','Waiting for customer','Open');
    raise exception 'A stale staff form changed a closed ticket';
  exception when sqlstate 'MB409' then null;
  end;
  if not exists(select from public.tickets where id=family_id and status='Closed')
    or (select count(*) from public.ticket_messages where ticket_id=family_id and author=auth.uid()
        and body='Reminder fixed.') <> 1
    or exists(select from public.ticket_messages where ticket_id=family_id and body='Stale response') then
    raise exception 'Staff closure did not save exactly the accepted response and status';
  end if;
  update public.tickets set status='Closed' where subject='Personal support fixture' returning id into strict personal_id;

  for actor in select * from (values
    (1,'Owner',true,true), (2,'Viewer',true,false), (7,'Member',true,false),
    (3,'Outside customer',false,false), (6,'Finance',false,false)
  ) as roles(n,label,see_family,see_personal)
  loop
    perform set_config('request.jwt.claim.sub','fa720000-0000-4000-a000-' || lpad(actor.n::text,12,'0'),true);
    begin
      perform public.staff_ticket_reply(family_id,'Unauthorised reply','Open','Closed');
      raise exception '% used the staff reply action',actor.label;
    exception when insufficient_privilege then null;
    end;
    update public.tickets set status='Open' where id in (family_id,personal_id);
    if found then raise exception '% reopened a closed ticket',actor.label; end if;

    for target in select * from (values (family_id,actor.see_family),(personal_id,actor.see_personal))
      as threads(id,can_read)
    loop
      if (exists(select from public.tickets t join public.ticket_messages m on m.ticket_id=t.id
                 where t.id=target.id and t.status='Closed' and m.body=t.subject || ' reply')) <> target.can_read then
        raise exception 'Unexpected closed history for %',actor.label;
      end if;
      begin
        insert into public.ticket_messages(ticket_id,body) values(target.id,'Late reply');
        raise exception '% replied to a closed ticket',actor.label;
      exception when sqlstate 'MB410' or insufficient_privilege then
        -- A caller outside the workspace must not learn a hidden ticket's status.
        if (sqlstate='MB410') <> target.can_read then raise; end if;
      end;
    end loop;
  end loop;

  perform set_config('request.jwt.claim.sub','fa720000-0000-4000-a000-000000000005',true);
  insert into public.ticket_messages(ticket_id,body) values(family_id,'Please confirm the reminder time.');
  update public.tickets set status='Waiting for customer' where id=family_id and status='Closed';
  if not found then raise exception 'Super Admin could not reopen the ticket'; end if;
  perform set_config('request.jwt.claim.sub','fa720000-0000-4000-a000-000000000007',true);
  insert into public.ticket_messages(ticket_id,body) values(family_id,'Please use 9am.');
  if not exists(select from public.tickets where id=family_id and status='Open') then
    raise exception 'A reply to a waiting ticket did not return it to Open';
  end if;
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

-- A Family can assign, pay for and record an installment through three people.
begin;
set constraints all immediate;
create schema payment_history_fixture;
grant usage on schema payment_history_fixture to authenticated;
create function payment_history_fixture.id(n int) returns uuid language sql immutable as $$
  select ('29000000-0000-4000-a000-' || lpad(n::text,12,'0'))::uuid;
$$;

insert into auth.users(id,email,raw_user_meta_data)
select payment_history_fixture.id(n),'history-'||n||'@example.invalid',jsonb_build_object('full_name',name)
from (values(1,'Alex Recorder'),(2,'Dani Assigned'),(3,'Sam Payer'),(4,'Other household')) a(n,name);
insert into public.workspaces(id,owner_id,name,kind,plan,currency,seats,paid_through)
values (payment_history_fixture.id(10),payment_history_fixture.id(1),'Home','Family','Family','KWD',5,now()+interval '1 year');
insert into public.members(workspace_id,user_id,role)
values (payment_history_fixture.id(10),payment_history_fixture.id(2),'Member'),
       (payment_history_fixture.id(10),payment_history_fixture.id(3),'Member');

set local role authenticated;
select set_config('request.jwt.claim.sub',payment_history_fixture.id(1)::text,true);
select public.save_dashboard_schedule(payment_history_fixture.id(20),false,payment_history_fixture.id(10),'School fees',20.345,'KWD',
  'Education',payment_history_fixture.id(2),'Monthly',1,'2024-01-01',2,'');
reset role;
-- An earlier installment has payer and recorder information but no historical assignee.
insert into public.payments(id,bill_id,due_date,paid_date,amount,method,recorder,payer_name,recorder_name)
values (payment_history_fixture.id(30),payment_history_fixture.id(20),'2024-01-01','2024-01-05',2.100,'Cash',
  payment_history_fixture.id(1),'Earlier name','Alex Recorder');

set local role authenticated;
do $$
declare
  wid uuid:=payment_history_fixture.id(10); bill_id uuid:=payment_history_fixture.id(20);
  owner_id uuid:=payment_history_fixture.id(1); assignee_id uuid:=payment_history_fixture.id(2);
  payer_id uuid:=payment_history_fixture.id(3); first_id uuid:=payment_history_fixture.id(31);
  saved public.payments; schedule public.bills;
begin
  perform public.record_payment(first_id,bill_id,'2024-02-01','2024-02-06',1.234,'Card','Installment 1',payer_id,'Part payment');
  select * into strict saved from public.payments where id=first_id;
  if (saved.responsible_name,saved.payer_name,saved.recorder_name,saved.amount,saved.reference,saved.notes) is distinct from
     ('Dani Assigned'::text,'Sam Payer'::text,'Alex Recorder'::text,1.234::numeric,'Installment 1'::text,'Part payment'::text)
     then raise exception 'First installment lost its financial or attribution details'; end if;

  -- Membership removal retains the assignment, but access to reading its Family ends.
  perform public.remove_member(wid,assignee_id);
  select b.* into strict schedule from public.bills b where b.id=bill_id;
  if public.responsible_name(schedule) is distinct from 'Dani Assigned' then raise exception 'Removed assignee label lost'; end if;
  -- Only the persisted bill id is authoritative for workspace and person.
  schedule.responsible:=payer_id;
  if public.responsible_name(schedule) is distinct from 'Dani Assigned' then raise exception 'Supplied assignee was trusted'; end if;
  foreach assignee_id in array array[payment_history_fixture.id(2),payment_history_fixture.id(4)] loop
    perform set_config('request.jwt.claim.sub',assignee_id::text,true);
    select w.id into strict schedule.workspace_id from public.workspaces w where w.owner_id=assignee_id and w.kind='Personal';
    if public.responsible_name(schedule) is not null or exists(select from public.payments p where p.bill_id=schedule.id)
      then raise exception 'Unauthorised household history exposed'; end if;
  end loop;

  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  perform public.save_dashboard_schedule(bill_id,true,wid,'School fees',20.345,'KWD','Education',payer_id,'Monthly',1,'2024-01-01',2,'');
  perform public.record_payment(first_id,bill_id,'2024-02-01','2024-02-06',1.234,'Card','Installment 1',payer_id,'Part payment');
  perform public.record_payment(payment_history_fixture.id(32),bill_id,'2024-02-01','2024-02-09',19.111,'Cash','Installment 2',owner_id,null);
  if (select public.responsible_name(b) from public.bills b where b.id=schedule.id) is distinct from 'Sam Payer'
    or (select p.responsible_name from public.payments p where p.id=first_id) is distinct from 'Dani Assigned'
    or (select p.responsible_name from public.payments p where p.id=payment_history_fixture.id(32)) is distinct from 'Sam Payer'
    or (select p.responsible_name from public.payments p where p.id=payment_history_fixture.id(30)) is not null
    or (select sum(p.amount) from public.payments p where p.bill_id=schedule.id and p.due_date='2024-02-01') <> 20.345
    then raise exception 'Assignment changes or retries corrupted installment history'; end if;
end $$;
rollback;

-- The customer and staff review a fictional request in one rollback-only transaction.
begin;
set constraints all immediate;

insert into auth.users(id,email,raw_app_meta_data) values
 ('24000000-0000-4000-a000-000000000001','deletion-owner@example.invalid','{}'),
 ('24000000-0000-4000-a000-000000000002','deletion-household@example.invalid','{}'),
 ('24000000-0000-4000-a000-000000000003','deletion-outsider@example.invalid','{}'),
 ('24000000-0000-4000-a000-000000000004','deletion-support@example.invalid','{"staff_only":true}'),
 ('24000000-0000-4000-a000-000000000005','invited-deletion@example.invalid','{}'),
 ('24000000-0000-4000-a000-000000000006','new-invitee@example.invalid','{}');
insert into auth.sessions(id,user_id,created_at) values
 ('24100000-0000-4000-a000-000000000001','24000000-0000-4000-a000-000000000001',now()),
 ('24100000-0000-4000-a000-000000000002','24000000-0000-4000-a000-000000000002',now()),
 ('24100000-0000-4000-a000-000000000003','24000000-0000-4000-a000-000000000001',now());
insert into public.staff(user_id,role) values ('24000000-0000-4000-a000-000000000004','Support');
insert into public.workspaces(id,owner_id,kind,name,plan,currency,seats,term_started_at,paid_through) values
 ('24200000-0000-4000-a000-000000000001','24000000-0000-4000-a000-000000000001','Family','Owned family','Family','USD',5,now(),now()+interval '1 year'),
 ('24200000-0000-4000-a000-000000000002','24000000-0000-4000-a000-000000000002','Family','Joined family','Family','USD',5,now(),now()+interval '1 year');
insert into public.members(workspace_id,user_id,role) values
 ('24200000-0000-4000-a000-000000000001','24000000-0000-4000-a000-000000000002','Member'),
 ('24200000-0000-4000-a000-000000000002','24000000-0000-4000-a000-000000000001','Member');

-- Prepare the same subject/session and authentication-method claims supplied by Auth.
create function pg_temp.deletion_identity(n integer, sid integer default null, method text default 'password', age_seconds integer default 0)
returns void language plpgsql as $$
declare subject text:='24000000-0000-4000-a000-'||lpad(n::text,12,'0');
begin
  perform set_config('request.jwt.claim.sub',subject,true);
  perform set_config('request.jwt.claims',jsonb_build_object(
    'sub',subject,'role','authenticated','aal','aal1',
    'email',case n when 1 then 'deletion-owner@example.invalid' when 2 then 'deletion-household@example.invalid'
      when 3 then 'deletion-outsider@example.invalid' when 4 then 'deletion-support@example.invalid' end,
    'session_id','24100000-0000-4000-a000-'||lpad(sid::text,12,'0'),
    'amr',jsonb_build_array(jsonb_build_object('method',method,
      'timestamp',floor(extract(epoch from clock_timestamp()))-age_seconds)))::text,true);
end $$;
do $$
begin
  if has_function_privilege('anon','public.account_deletion_preview()','execute')
    or has_function_privilege('anon','public.request_account_deletion(uuid,text,uuid)','execute')
    or has_function_privilege('anon','public.cancel_account_deletion_request(uuid)','execute')
    or has_table_privilege('authenticated','mushavo_internal.account_deletion_requests','SELECT,INSERT,UPDATE,DELETE') then
    raise exception 'Deletion requests must be account scoped through the signed-in operations';
  end if;
end $$;

set local role authenticated;
select pg_temp.deletion_identity(1,1);
select public.family_invite('24200000-0000-4000-a000-000000000001','24500000-0000-4000-a000-000000000001',
  'invited-deletion@example.invalid','Adult');
insert into public.bills(workspace_id,name,amount,currency,category,due_date,recurrence)
 select id,'Deletion fixture bill',120,'USD','Utilities','2026-06-12','Once-off'
 from public.workspaces where owner_id=auth.uid() and kind='Personal';
select public.record_payment('24300000-0000-4000-a000-000000000001',
 (select id from public.bills where name='Deletion fixture bill'),'2026-06-12','2026-06-12',50,'Cash','Deletion fixture');
do $$
declare
  result jsonb:=public.account_deletion_preview();
  scope jsonb:=result->'scope';
  request_id uuid:='24400000-0000-4000-a000-000000000001';
begin
  if result->'request' is distinct from 'null'::jsonb or jsonb_array_length(scope->'owned')<>2
    or not (scope->'owned' @> '[{"id":"24200000-0000-4000-a000-000000000001","members":1,"invitations":1}]')
    or scope->'joined' is distinct from '[{"id":"24200000-0000-4000-a000-000000000002","name":"Joined family","kind":"Family"}]'::jsonb
    or scope::text like '%deletion-household@example.invalid%' or scope::text like '%24000000-0000-4000-a000-000000000002%' then
    raise exception 'Owned/joined workspace preview or exposure is incorrect';
  end if;
  perform pg_temp.deletion_identity(1,1,'password',601);
  begin perform public.request_account_deletion(request_id,scope->>'signature');
    raise exception 'Old password claim accepted'; exception when insufficient_privilege then null; end;
  perform pg_temp.deletion_identity(1,1,'otp');
  begin perform public.request_account_deletion(request_id,scope->>'signature');
    raise exception 'Email-only claim accepted'; exception when insufficient_privilege then null; end;
  perform pg_temp.deletion_identity(1,2);
  begin perform public.request_account_deletion(request_id,scope->>'signature');
    raise exception 'Session from another identity accepted'; exception when insufficient_privilege then null; end;
  perform pg_temp.deletion_identity(1,1);
  begin perform public.request_account_deletion(request_id,'old-impact');
    raise exception 'Stale impact was accepted'; exception when sqlstate 'PT409' then null; end;
  perform public.request_account_deletion(request_id,scope->>'signature');
  perform public.request_account_deletion(request_id,scope->>'signature');
  perform public.request_account_deletion(gen_random_uuid(),scope->>'signature');
  if (public.account_deletion_preview()#>>'{request,id}') is distinct from request_id::text then
    raise exception 'Retried submission did not preserve the single review';
  end if;
  if exists(select from public.enquiries where id=request_id) then raise exception 'Customer can read staff queue'; end if;
  perform pg_temp.deletion_identity(3);
  if public.account_deletion_preview()->'request' is distinct from 'null'::jsonb then
    raise exception 'Another customer saw the request';
  end if;
  begin perform public.cancel_account_deletion_request(request_id);
    raise exception 'Other customer cancelled this request'; exception when insufficient_privilege then null; end;
  perform pg_temp.deletion_identity(1,1);
  perform public.cancel_account_deletion_request(request_id);
  perform public.cancel_account_deletion_request(request_id);
  perform public.request_account_deletion(request_id,scope->>'signature');
  if public.account_deletion_preview()#>>'{request,status}' is distinct from 'Cancelled' then
    raise exception 'Replay reopened a cancelled request';
  end if;
  perform public.request_account_deletion('24400000-0000-4000-a000-000000000002',scope->>'signature');
end $$;
-- Replace one invitation with another. Equal counts do not prove the scope is unchanged.
select pg_temp.deletion_identity(1,1);
select public.manage_invite('24500000-0000-4000-a000-000000000001','Cancelled');
select public.family_invite('24200000-0000-4000-a000-000000000001','24500000-0000-4000-a000-000000000002',
  'new-invitee@example.invalid','Adult');
do $$ begin
  if public.account_deletion_preview()#>>'{request,stale}' is distinct from 'true' then
    raise exception 'A change in affected people requires reconfirmation';
  end if;
end $$;
select pg_temp.deletion_identity(4);
update public.enquiries set status='Closed' where id='24400000-0000-4000-a000-000000000002';
select pg_temp.deletion_identity(1,1);
do $$ begin
  if public.account_deletion_preview()#>>'{request,status}' is distinct from 'Needs confirmation' then
    raise exception 'Review closure approved stale workspace impact';
  end if;
end $$;
select public.request_account_deletion('24400000-0000-4000-a000-000000000003',public.account_deletion_preview()#>>'{scope,signature}');
select pg_temp.deletion_identity(4);
update public.enquiries set status='Closed' where id='24400000-0000-4000-a000-000000000003';
select pg_temp.deletion_identity(1,1);
do $$ begin
  if public.account_deletion_preview()#>>'{request,status}' is distinct from 'Review closed' then
    raise exception 'Closing the support review did not update customer-facing status';
  end if;
end $$;
reset role;
do $$ begin
  if not exists(select from auth.users where id='24000000-0000-4000-a000-000000000001') or
     not exists(select from public.members where user_id='24000000-0000-4000-a000-000000000001'
        and workspace_id='24200000-0000-4000-a000-000000000002') or
     not exists(select from public.payments where id='24300000-0000-4000-a000-000000000001' and amount=50) or
     (select count(*) from mushavo_internal.account_deletion_requests where user_id='24000000-0000-4000-a000-000000000001')<>3 or
     (select count(*) from public.enquiries where topic='Account deletion request' and email='deletion-owner@example.invalid')<>3 then
    raise exception 'The review changed live records or produced duplicate enquiries';
  end if;
end $$;

-- An invitation-derived membership can exist even though this particular session has
-- not verified the mailbox. The impact must track it without revealing the shared space.
insert into public.workspaces(id,owner_id,kind,name,plan,currency,paid_through) values
 ('24200000-0000-4000-a000-000000000003','24000000-0000-4000-a000-000000000003','Family','Invitation-only family','Family','USD',now()+interval '1 year');
insert into public.members(workspace_id,user_id,role,invitation_membership) values
 ('24200000-0000-4000-a000-000000000003','24000000-0000-4000-a000-000000000001','Member',true);
set local role authenticated;
select pg_temp.deletion_identity(1,1);
do $$
declare unverified jsonb:=public.account_deletion_preview()->'scope'; verified jsonb;
begin
  if (unverified->>'restricted') is distinct from 'true' or unverified->>'signature' is not null
     or unverified->>'review_session' is not null
     or unverified::text like '%Invitation-only family%' or unverified::text like '%24200000-0000-4000-a000-000000000003%'
     or not (unverified->'joined' @> '[{"id":"24200000-0000-4000-a000-000000000002"}]') then
    raise exception 'Password-only preview exposed an invitation-derived workspace or lost a direct membership';
  end if;
  begin
    perform public.request_account_deletion('24400000-0000-4000-a000-000000000004',unverified->>'signature');
    raise exception 'Unreviewed membership impact was accepted';
  exception when insufficient_privilege or sqlstate 'PT403' or sqlstate 'PT409' then null; end;
  perform pg_temp.deletion_identity(1,3,'magiclink');
  perform public.verify_invitation_mailbox();
  verified:=public.account_deletion_preview()->'scope';
  if not (verified->'joined' @> '[{"id":"24200000-0000-4000-a000-000000000003","name":"Invitation-only family"}]')
     or (verified->>'restricted') is distinct from 'false' or nullif(verified->>'signature','') is null
     or verified->>'review_session' is distinct from '24100000-0000-4000-a000-000000000003' then
    raise exception 'Verified mailbox must reveal its workspace and authorise review of the full impact';
  end if;
  perform pg_temp.deletion_identity(1,1);
  begin
    perform public.request_account_deletion('24400000-0000-4000-a000-000000000004',verified->>'signature','24100000-0000-4000-a000-000000000002');
    raise exception 'Another person’s session was accepted as a workplace review';
  exception when insufficient_privilege then null; end;
  perform public.request_account_deletion('24400000-0000-4000-a000-000000000004',verified->>'signature',(verified->>'review_session')::uuid);
  if public.account_deletion_preview()#>>'{request,status}' is distinct from 'Pending review' then
    raise exception 'Password confirmation did not accept an authorized mailbox review for this customer';
  end if;
end $$;
rollback;

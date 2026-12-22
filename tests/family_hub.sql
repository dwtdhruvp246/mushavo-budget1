-- Isolated Family lifecycle, access checks, retained assignments and multi-Family ownership.
begin;
set constraints all immediate;
insert into auth.users(id,email) values
 ('fa100000-0000-4000-a000-000000000001','family-owner@example.invalid'),
 ('fa100000-0000-4000-a000-000000000002','family-member@example.invalid'),
 ('fa100000-0000-4000-a000-000000000003','family-other@example.invalid'),
 ('fa100000-0000-4000-a000-000000000004','family-admin@example.invalid'),
 ('fa100000-0000-4000-a000-000000000005','family-finance@example.invalid');
insert into public.staff(user_id,role) values
 ('fa100000-0000-4000-a000-000000000004','Super Admin'),('fa100000-0000-4000-a000-000000000005','Finance');
insert into public.workspaces(id,owner_id,name,kind,plan,currency,seats,term_started_at,paid_through)
  values('fa200000-0000-4000-a000-000000000001','fa100000-0000-4000-a000-000000000001','Green family','Family','Family','USD',2,now(),now()+interval '1 year'),
        ('fa200000-0000-4000-a000-000000000002','fa100000-0000-4000-a000-000000000003','Blue family','Family','Family','USD',5,now(),now()+interval '1 year');
insert into auth.sessions(id,user_id,created_at,updated_at) values('fa400000-0000-4000-a000-000000000001','fa100000-0000-4000-a000-000000000002',now(),now());
insert into auth.sessions(id,user_id,created_at,updated_at,not_after) values
 ('fa400000-0000-4000-a000-000000000002','fa100000-0000-4000-a000-000000000002',now(),now(),null),
 ('fa400000-0000-4000-a000-000000000003','fa100000-0000-4000-a000-000000000002',now()-interval '2 hours',now()-interval '2 hours',now()-interval '1 hour'),
 ('fa400000-0000-4000-a000-000000000004','fa100000-0000-4000-a000-000000000003',now(),now(),null);
set local role authenticated;
select set_config('request.jwt.claim.sub','fa100000-0000-4000-a000-000000000005',true);
do $$begin
  begin perform public.staff_family_allowance('fa100000-0000-4000-a000-000000000001',99);raise exception 'Finance changed a family allowance'; exception when insufficient_privilege then null;end;
end$$;
select set_config('request.jwt.claim.sub','fa100000-0000-4000-a000-000000000004',true);
do $$declare result jsonb; begin
  result:=public.staff_family_allowance('fa100000-0000-4000-a000-000000000001',null);
  assert result->>'owned'='1' and result->>'allowance'='0';
  result:=public.staff_family_allowance('fa100000-0000-4000-a000-000000000001',2);
  assert result->>'limit'='2' and result->>'allowance'='2';
end$$;
select set_config('request.jwt.claim.sub','fa100000-0000-4000-a000-000000000001',true);
select public.family_invite('fa200000-0000-4000-a000-000000000001','fa300000-0000-4000-a000-000000000001','Family-Member@example.invalid','Teen');
select public.family_invite('fa200000-0000-4000-a000-000000000001','fa300000-0000-4000-a000-000000000001','Family-Member@example.invalid','Teen');
do $$declare h jsonb:=public.family_hub('fa200000-0000-4000-a000-000000000001');begin
  assert h->>'pending'='1' and h->>'active'='1' and h->>'available'='0' and h->>'can_create'='true';
  begin
    perform public.family_invite('fa200000-0000-4000-a000-000000000001','fa300000-0000-4000-a000-000000000099','family-other@example.invalid','Adult');
    raise exception 'Excess reservation accepted';
  exception when raise_exception then if sqlerrm='Excess reservation accepted' then raise; end if; end;
end$$;
select set_config('request.jwt.claim.sub','fa100000-0000-4000-a000-000000000003',true);
do $$begin
  assert public.family_notifications()='[]'::jsonb;
  assert not exists(select 1 from public.command_roster('fa200000-0000-4000-a000-000000000001'));
  begin perform public.staff_family_allowance('fa100000-0000-4000-a000-000000000001',2);raise exception 'Customer changed an allowance'; exception when insufficient_privilege then null;end;
  begin perform public.family_hub('fa200000-0000-4000-a000-000000000001'); raise exception 'Outsider saw Family'; exception when no_data_found then null; end;
  begin perform public.accept_invite('fa300000-0000-4000-a000-000000000001'); raise exception 'Outsider accepted'; exception when no_data_found then null; end;
  begin perform public.family_delete('fa200000-0000-4000-a000-000000000001','Green family'); raise exception 'Outsider deleted'; exception when no_data_found then null; end;
end$$;
select set_config('request.jwt.claim.sub','fa100000-0000-4000-a000-000000000002',true);
do $$begin
  assert not public.invitation_mailbox_verified();
  assert public.family_notifications()='[]'::jsonb;
end$$;

-- A confirmed customer signed in with a password can see one prompt, never
-- invitation details. A stale token or somebody else's session gets nothing.
select set_config('request.jwt.claims',jsonb_build_object('session_id','fa400000-0000-4000-a000-000000000002',
  'email','family-member@example.invalid','amr',jsonb_build_array(jsonb_build_object('method','password','timestamp',floor(extract(epoch from now())))))::text,true);
do $$begin assert public.family_notifications()='[]'::jsonb, 'Unconfirmed account received a prompt'; end$$;
reset role;
update auth.users set email_confirmed_at=now() where id='fa100000-0000-4000-a000-000000000002';
set local role authenticated;
do $$declare claims jsonb:=auth.jwt(); invalid_claims jsonb;
begin
  for invalid_claims in select * from (values
    (claims || '{"email":"family-other@example.invalid"}'::jsonb),
    (claims || '{"session_id":"fa400000-0000-4000-a000-000000000003"}'::jsonb),
    (claims || '{"session_id":"fa400000-0000-4000-a000-000000000004"}'::jsonb),
    (claims - 'session_id')
  ) cases(payload) loop
    perform set_config('request.jwt.claims',invalid_claims::text,true);
    assert public.family_notifications()='[]'::jsonb, 'Prompt leaked across addresses or sessions';
  end loop;
  perform set_config('request.jwt.claims',claims::text,true);
  assert not public.invitation_mailbox_verified();
  assert public.family_notifications()='[{"verification_required":true}]'::jsonb;
  assert public.family_hub((select id from public.workspaces where kind='Personal' and owner_id=auth.uid()))->'invitations'='[]'::jsonb;
  assert not exists(select from public.invites where id='fa300000-0000-4000-a000-000000000001');
  begin perform public.accept_invite('fa300000-0000-4000-a000-000000000001'); raise exception 'Unverified invitation accepted'; exception when no_data_found then null; end;
  begin perform public.manage_invite('fa300000-0000-4000-a000-000000000001','Declined'); raise exception 'Unverified invitation declined'; exception when no_data_found then null; end;
end$$;

-- Exercise withdrawal, duplicate pending invitations, and a change of email
-- without changing the original invitation used by the acceptance tests.
savepoint pending_invites;
select set_config('request.jwt.claim.sub','fa100000-0000-4000-a000-000000000003',true);
select public.family_invite('fa200000-0000-4000-a000-000000000002','fa300000-0000-4000-a000-000000000004','family-member@example.invalid','Adult');
select set_config('request.jwt.claim.sub','fa100000-0000-4000-a000-000000000002',true);
do $$begin assert public.family_notifications()='[{"verification_required":true}]'::jsonb; end$$;
select set_config('request.jwt.claim.sub','fa100000-0000-4000-a000-000000000003',true);
select public.manage_invite('fa300000-0000-4000-a000-000000000004','Cancelled');
select set_config('request.jwt.claim.sub','fa100000-0000-4000-a000-000000000001',true);
select public.manage_invite('fa300000-0000-4000-a000-000000000001','Cancelled');
select set_config('request.jwt.claim.sub','fa100000-0000-4000-a000-000000000002',true);
do $$begin assert public.family_notifications()='[]'::jsonb, 'Cancelled invitation still visible'; end$$;
rollback to pending_invites;
reset role;
update public.workspaces set suspended=true where id='fa200000-0000-4000-a000-000000000001';
set local role authenticated;
do $$begin assert public.family_notifications()='[]'::jsonb, 'Suspended workspace sent a prompt'; end$$;
rollback to pending_invites;
reset role;
update auth.users set banned_until=now()+interval '1 hour' where id='fa100000-0000-4000-a000-000000000002';
set local role authenticated;
do $$begin assert public.family_notifications()='[]'::jsonb, 'Blocked customer received a prompt'; end$$;
rollback to pending_invites;
reset role;
update auth.users set email='replaced@example.invalid' where id='fa100000-0000-4000-a000-000000000002';
set local role authenticated;
do $$begin
  assert public.family_notifications()='[]'::jsonb, 'Stale address still saw an invitation';
  perform set_config('request.jwt.claims',(auth.jwt() || '{"email":"replaced@example.invalid"}'::jsonb)::text,true);
  assert public.family_notifications()='[]'::jsonb, 'New address inherited a pending invitation';
end$$;
rollback to pending_invites;
release savepoint pending_invites;
do $$begin assert public.family_notifications()='[{"verification_required":true}]'::jsonb; end$$;
do $$declare example record;
begin
  for example in select * from (values ('password',now()),('otp',now()),('oauth',now()),('magiclink',now()-interval '11 minutes')) cases(method,at_time)
  loop
    perform set_config('request.jwt.claims',jsonb_build_object('session_id','fa400000-0000-4000-a000-000000000001','email','family-member@example.invalid',
      'amr',jsonb_build_array(jsonb_build_object('method',example.method,'timestamp',floor(extract(epoch from example.at_time)))))::text,true);
    begin
      perform public.verify_invitation_mailbox();
      raise exception 'Unverified or stale method trusted';
    exception when insufficient_privilege then null; end;
  end loop;
end$$;
select set_config('request.jwt.claims',jsonb_build_object('session_id','fa400000-0000-4000-a000-000000000001','email','family-member@example.invalid',
  'amr',jsonb_build_array(jsonb_build_object('method','magiclink','timestamp',floor(extract(epoch from now())))))::text,true);
select public.verify_invitation_mailbox();

do $$declare h jsonb;begin
  h:=public.family_hub((select id from public.workspaces where kind='Personal' and owner_id=auth.uid()));
  assert h->'people'='[]'::jsonb and (h->'invitations'->0->>'incoming')='true';
  assert public.family_notifications()->0->>'role'='Teen';
end$$;
select public.accept_invite('fa300000-0000-4000-a000-000000000001');
select public.accept_invite('fa300000-0000-4000-a000-000000000001');
do $$declare h jsonb:=public.family_hub('fa200000-0000-4000-a000-000000000001');begin
  assert h->>'active'='2' and h->>'pending'='0' and h->>'editable'='false';
  assert h->'people'->1->>'role'='Teen';
  assert exists(select 1 from public.command_roster('fa200000-0000-4000-a000-000000000001') where id=auth.uid() and relationship='Teen' and role='Member');
  assert public.family_notifications()='[]'::jsonb;
end$$;
savepoint other_session;
select set_config('request.jwt.claims','{"email":"family-member@example.invalid","session_id":"fa400000-0000-4000-a000-000000000002"}',true);
do $$begin
  assert not public.invitation_mailbox_verified();
  assert public.family_notifications()='[]'::jsonb, 'Accepted invitation still prompted a second session';
  assert public.member_role('fa200000-0000-4000-a000-000000000001') is null;
end$$;
rollback to other_session;
release savepoint other_session;
select set_config('request.jwt.claim.sub','fa100000-0000-4000-a000-000000000001',true);
insert into public.bills(workspace_id,name,amount,currency,category,due_date,recurrence,responsible)
  values('fa200000-0000-4000-a000-000000000001','Household fixture',10,'USD','Other',current_date,'Once-off','fa100000-0000-4000-a000-000000000002');
select public.remove_member('fa200000-0000-4000-a000-000000000001','fa100000-0000-4000-a000-000000000002');
do $$declare h jsonb:=public.family_hub('fa200000-0000-4000-a000-000000000001');begin
  assert h->'people'->1->>'status'='Removed' and h->'people'->1->>'assigned'='1';
  assert h->>'available'='1' and h->>'payments'='1';
  assert not exists(select from public.roster('fa200000-0000-4000-a000-000000000001') where id='fa100000-0000-4000-a000-000000000002');
end$$;
select public.family_invite('fa200000-0000-4000-a000-000000000001','fa300000-0000-4000-a000-000000000002','family-member@example.invalid','Adult');
select public.manage_invite('fa300000-0000-4000-a000-000000000002','Cancelled');
select public.family_invite('fa200000-0000-4000-a000-000000000001','fa300000-0000-4000-a000-000000000003','family-member@example.invalid','Child');
select set_config('request.jwt.claim.sub','fa100000-0000-4000-a000-000000000002',true);
do $$begin assert public.member_role('fa200000-0000-4000-a000-000000000001') is null; end$$;
select public.manage_invite('fa300000-0000-4000-a000-000000000003','Declined');
select set_config('request.jwt.claim.sub','fa100000-0000-4000-a000-000000000001',true);
select public.family_create('fa200000-0000-4000-a000-000000000003','New family',1200.25,'EUR');
select public.family_create('fa200000-0000-4000-a000-000000000003','New family',1200.25,'EUR');
select public.family_rename('fa200000-0000-4000-a000-000000000003','Second family');
do $$declare h jsonb:=public.family_hub('fa200000-0000-4000-a000-000000000001');begin
  assert h->>'owned'='2' and h->>'can_create'='false' and h->>'available'='1';
  assert jsonb_array_length(h->'invitations')=3;
end$$;
reset role;
update public.workspaces set suspended=true where id='fa200000-0000-4000-a000-000000000001';
set local role authenticated;
do $$declare h jsonb:=public.family_hub('fa200000-0000-4000-a000-000000000001');begin
  assert h->>'owner'='true' and h->>'editable'='false' and jsonb_array_length(h->'people')=2;
  begin perform public.family_rename('fa200000-0000-4000-a000-000000000001','Invalid rename');
    raise exception 'Suspended Family accepted edit';
  exception when raise_exception then if sqlerrm='Suspended Family accepted edit' then raise; end if; end;
end$$;
reset role;
update public.workspaces set suspended=false where id='fa200000-0000-4000-a000-000000000001';
set local role authenticated;
select public.family_delete('fa200000-0000-4000-a000-000000000001','Green family');
do $$begin
  assert not exists(select from public.workspaces where id='fa200000-0000-4000-a000-000000000001');
  assert exists(select from public.workspaces where id='fa200000-0000-4000-a000-000000000003' and name='Second family');
  assert exists(select from public.workspaces where kind='Personal' and owner_id=auth.uid());
end$$;
reset role;
insert into auth.flow_state(id,user_id,provider_type,authentication_method,auth_code,code_challenge,code_challenge_method,created_at,updated_at) values
 ('fa500000-0000-4000-a000-000000000001','fa100000-0000-4000-a000-000000000002','magiclink','magiclink','fixture-old-mail','fixture-challenge','s256',now(),now()),
 ('fa500000-0000-4000-a000-000000000002','fa100000-0000-4000-a000-000000000002','recovery','recovery','fixture-recovery','fixture-challenge','s256',now(),now()),
 ('fa500000-0000-4000-a000-000000000003','fa100000-0000-4000-a000-000000000003','magiclink','magiclink','fixture-other-mail','fixture-challenge','s256',now(),now());
update auth.users set email='changed-family-member@example.invalid' where id='fa100000-0000-4000-a000-000000000002';
do $$begin
  assert not exists(select from auth.flow_state where id='fa500000-0000-4000-a000-000000000001');
  assert (select count(*) from auth.flow_state where id in ('fa500000-0000-4000-a000-000000000002','fa500000-0000-4000-a000-000000000003'))=2;
end$$;
set local role authenticated;
select set_config('request.jwt.claim.sub','fa100000-0000-4000-a000-000000000002',true);
do $$begin
  assert not public.invitation_mailbox_verified();
  assert public.family_notifications()='[]'::jsonb;
  begin perform public.verify_invitation_mailbox(); raise exception 'An earlier mailbox session survived an address change'; exception when insufficient_privilege then null; end;
end$$;
rollback;

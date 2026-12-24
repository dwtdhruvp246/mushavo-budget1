-- Isolated Family lifecycle, access checks, retained assignments and multi-Family ownership.
begin;
set local plpgsql.check_asserts=on;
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

-- An auto-confirmed customer has no evidence of a signup email. A password
-- session gets one prompt, while a stale or unrelated session gets nothing.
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

-- The same customer after a confirmed email signup. Keep both the password
-- session and the original invitation, then restore the auto-confirm fixture.
savepoint confirmed_signup;
reset role;
update auth.users set created_at=now()-interval '1 day',
  confirmation_sent_at=now()-interval '23 hours',email_confirmed_at=now()-interval '22 hours',
  confirmation_token='',raw_app_meta_data='{"provider":"email","providers":["email"]}'::jsonb,
  is_anonymous=false,is_sso_user=false
  where id='fa100000-0000-4000-a000-000000000002';
insert into auth.sessions(id,user_id,created_at,updated_at) values
  ('fa400000-0000-4000-a000-000000000005','fa100000-0000-4000-a000-000000000002',now()-interval '23 hours',now());
-- The same customer can now review both kinds of invitation. Keep the
-- Family hub separate and require both the assigned account and the email.
select set_config('request.jwt.claim.sub','fa100000-0000-4000-a000-000000000001',true);
insert into public.workspaces(id,owner_id,kind,name,plan,paid_through,currency,seats) values
  ('fa200000-0000-4000-a000-000000000010',auth.uid(),'Business','Private company','Business',now()+interval '1 year','USD',4);
insert into public.invites(id,workspace_id,email,role) values
  ('fa300000-0000-4000-a000-000000000010','fa200000-0000-4000-a000-000000000010','family-member@example.invalid','Member');
select set_config('request.jwt.claim.sub','fa100000-0000-4000-a000-000000000002',true);
set local role authenticated;
do $$declare
  claims jsonb:=auth.jwt(); invalid_claims jsonb; notices jsonb; hub jsonb;
  family_inv uuid:='fa300000-0000-4000-a000-000000000001';
  company_inv uuid:='fa300000-0000-4000-a000-000000000010';
begin
  for invalid_claims in select * from (values
    (claims || '{"email":"family-other@example.invalid"}'::jsonb),
    (claims || '{"session_id":"fa400000-0000-4000-a000-000000000003"}'::jsonb),
    (claims || '{"session_id":"fa400000-0000-4000-a000-000000000004"}'::jsonb),
    (claims - 'session_id')
  ) cases(payload) loop
    perform set_config('request.jwt.claims',invalid_claims::text,true);
    assert not public.invitation_mailbox_verified();
    assert public.family_notifications()='[]'::jsonb;
    begin perform public.accept_invite(company_inv); raise exception 'Invalid session joined Business'; exception when no_data_found then null; end;
    begin perform public.manage_invite(company_inv,'Declined'); raise exception 'Invalid session declined Business'; exception when no_data_found then null; end;
    begin perform public.accept_invite(family_inv); raise exception 'Invalid session joined Family'; exception when no_data_found then null; end;
  end loop;
  perform set_config('request.jwt.claims',claims::text,true);
  assert public.invitation_mailbox_verified(), 'Installed app cannot display a confirmed Family invitation';
  notices:=public.family_notifications();
  assert jsonb_array_length(notices)=2 and notices @> jsonb_build_array(
    jsonb_build_object('id',family_inv,'workspace_name','Green family','role','Teen','can_accept',true),
    jsonb_build_object('id',company_inv,'workspace_name','Private company','kind','Business','can_accept',true)
  ), 'Missing mixed Family and Business invitations';
  hub:=public.family_hub((select id from public.workspaces where kind='Personal' and owner_id=auth.uid()));
  assert hub->>'mailbox_verified'='true' and jsonb_array_length(hub->'invitations')=1
    and hub#>>'{invitations,0,id}'=family_inv::text;
  assert public.member_role('fa200000-0000-4000-a000-000000000001') is null;
  assert public.member_role('fa200000-0000-4000-a000-000000000010') is null;
  assert not exists(select from public.invites where id in (family_inv,company_inv)), 'Raw invitation rows became readable';
  perform public.accept_invite(family_inv);
  perform public.accept_invite(family_inv);
  notices:=public.family_notifications();
  assert public.invitation_mailbox_verified() and jsonb_array_length(notices)=1 and notices->0->>'id'=company_inv::text,
    'A Business-only inbox prompted for a second email link';
  assert public.member_role('fa200000-0000-4000-a000-000000000001')='Member';
  assert public.member_role('fa200000-0000-4000-a000-000000000010') is null;
end$$;

savepoint business_recipient;
reset role;
do $$declare other uuid;
begin
  foreach other in array array['fa100000-0000-4000-a000-000000000003'::uuid,null::uuid] loop
    update public.invites set recipient_id=other where id='fa300000-0000-4000-a000-000000000010';
    assert public.family_notifications()='[]'::jsonb, 'Unassigned or mismatched invitation exposed';
    begin perform public.accept_invite('fa300000-0000-4000-a000-000000000010'); raise exception 'Recipient mismatch accepted'; exception when no_data_found then null; end;
    begin perform public.manage_invite('fa300000-0000-4000-a000-000000000010','Declined'); raise exception 'Recipient mismatch declined'; exception when no_data_found then null; end;
  end loop;
end$$;
rollback to business_recipient;
select public.manage_invite('fa300000-0000-4000-a000-000000000010','Declined');
do $$begin
  assert public.family_notifications()='[]'::jsonb and public.invitation_mailbox_verified();
  assert public.member_role('fa200000-0000-4000-a000-000000000010') is null;
end$$;
rollback to business_recipient;
release savepoint business_recipient;
select public.accept_invite('fa300000-0000-4000-a000-000000000010');
select public.accept_invite('fa300000-0000-4000-a000-000000000010');
do $$begin
  assert public.family_notifications()='[]'::jsonb and public.invitation_mailbox_verified(),
    'An empty bell prompted for verification after the last invitation';
  assert public.member_role('fa200000-0000-4000-a000-000000000010')='Member';
  assert not exists(select from public.invites where id='fa300000-0000-4000-a000-000000000010');
end$$;

-- Sign back in with another live password session. A retry consumed one
-- Family seat, and the role, workspace list, hub and membership agree.
select set_config('request.jwt.claims',(auth.jwt() || '{"session_id":"fa400000-0000-4000-a000-000000000001"}'::jsonb)::text,true);
do $$declare w uuid:='fa200000-0000-4000-a000-000000000001'; hub jsonb; claims jsonb:=auth.jwt(); invalid_claims jsonb;
begin
  assert public.member_role(w)='Member';
  assert public.member_role('fa200000-0000-4000-a000-000000000010')='Member';
  assert exists(select from public.workspaces where id='fa200000-0000-4000-a000-000000000010');
  assert (select count(*) from public.members where workspace_id='fa200000-0000-4000-a000-000000000010'
    and user_id=auth.uid() and invitation_membership)=1;
  assert exists(select from public.workspaces where id=w);
  assert (select count(*) from public.members where workspace_id=w and user_id=auth.uid() and invitation_membership)=1;
  hub:=public.family_hub(w);
  assert hub->>'mailbox_verified'='true' and hub->>'active'='2' and hub->>'pending'='0';
  assert public.family_notifications()='[]'::jsonb and public.invitation_mailbox_verified();
  for invalid_claims in select * from (values
    (claims || '{"email":"family-other@example.invalid"}'::jsonb),
    (claims || '{"session_id":"fa400000-0000-4000-a000-000000000003"}'::jsonb),
    (claims || '{"session_id":"fa400000-0000-4000-a000-000000000004"}'::jsonb),
    (claims || '{"session_id":"fa400000-0000-4000-a000-000000000005"}'::jsonb)
  ) cases(payload) loop
    perform set_config('request.jwt.claims',invalid_claims::text,true);
    assert not public.invitation_mailbox_verified();
    assert public.member_role('fa200000-0000-4000-a000-000000000010') is null;
    assert public.member_role(w) is null;
    assert not exists(select from public.workspaces where id=w);
    assert not exists(select from public.members where workspace_id=w);
  end loop;
  perform set_config('request.jwt.claims',claims::text,true);
end$$;
select set_config('request.jwt.claim.sub','fa100000-0000-4000-a000-000000000003',true);
select public.family_invite('fa200000-0000-4000-a000-000000000002','fa300000-0000-4000-a000-000000000011','family-member@example.invalid','Adult');
select set_config('request.jwt.claim.sub','fa100000-0000-4000-a000-000000000002',true);
do $$declare scope jsonb:=public.account_deletion_preview()->'scope';
begin
  assert public.invitation_mailbox_verified() and jsonb_array_length(public.family_notifications())=1;
  assert scope->>'restricted'='true' and scope->>'signature' is null and scope->>'review_session' is null,
    'A pending Family invitation authorized a deletion preview';
  perform public.manage_invite('fa300000-0000-4000-a000-000000000011','Declined');
  assert public.family_notifications()='[]'::jsonb and public.invitation_mailbox_verified();
  assert public.member_role('fa200000-0000-4000-a000-000000000002') is null;
end$$;
select set_config('request.jwt.claim.sub','fa100000-0000-4000-a000-000000000003',true);
select public.family_invite('fa200000-0000-4000-a000-000000000002','fa300000-0000-4000-a000-000000000012','family-member@example.invalid','Adult');
select public.manage_invite('fa300000-0000-4000-a000-000000000012','Cancelled');
select set_config('request.jwt.claim.sub','fa100000-0000-4000-a000-000000000002',true);
do $$begin
  assert public.family_notifications()='[]'::jsonb and public.invitation_mailbox_verified();
  begin
    perform public.accept_invite('fa300000-0000-4000-a000-000000000012');
    assert false, 'Cancelled invitation was accepted';
  exception when no_data_found or raise_exception then null; end;
  assert public.member_role('fa200000-0000-4000-a000-000000000002') is null;
end$$;
reset role;
do $$begin
  assert not exists(select from mushavo_internal.invitation_mailboxes where user_id=auth.uid());
  assert (select status from public.invites where id='fa300000-0000-4000-a000-000000000010')='Accepted';
  assert (select status from public.invites where id='fa300000-0000-4000-a000-000000000011')='Declined';
end$$;
update auth.users set email='replacement@example.invalid' where id='fa100000-0000-4000-a000-000000000002';
set local role authenticated;
do $$begin
  assert not public.invitation_mailbox_verified();
  assert public.member_role('fa200000-0000-4000-a000-000000000010') is null;
  assert public.member_role('fa200000-0000-4000-a000-000000000001') is null;
  perform set_config('request.jwt.claims',(auth.jwt() || '{"email":"replacement@example.invalid"}'::jsonb)::text,true);
  assert not public.invitation_mailbox_verified();
  assert public.member_role('fa200000-0000-4000-a000-000000000010') is null;
  assert public.member_role('fa200000-0000-4000-a000-000000000001') is null;
end$$;
rollback to confirmed_signup;
release savepoint confirmed_signup;
do $$begin assert public.family_notifications()='[{"verification_required":true}]'::jsonb; end$$;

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
-- Both an owner and a Viewer can see the current Family roster. Neither may
-- receive a former member's contacts, including an email used as a label.
-- The owner's invitation history is a separate, private record.
savepoint roster_privacy;
reset role;
update auth.users set raw_user_meta_data='{"phone":"+263 77 000 0002","colour":"#125544"}'
  where id='fa100000-0000-4000-a000-000000000002';
insert into auth.users(id,email,raw_user_meta_data) values
  ('fa100000-0000-4000-a000-000000000006','leaving@example.invalid',
   '{"full_name":"leaving@example.invalid","phone":"+263 77 000 0006"}');
update public.workspaces set seats=4 where id='fa200000-0000-4000-a000-000000000001';
insert into public.members(workspace_id,user_id,role) values
 ('fa200000-0000-4000-a000-000000000001','fa100000-0000-4000-a000-000000000003','Viewer'),
 ('fa200000-0000-4000-a000-000000000001','fa100000-0000-4000-a000-000000000006','Member');
do $$begin
  assert not has_table_privilege('authenticated','mushavo_internal.removed_family_members','select');
  assert not has_function_privilege('anon','public.family_hub(uuid)','execute');
  assert not has_function_privilege('authenticated','mushavo_internal.former_family_name(text)','execute');
end$$;
set local role authenticated;
select set_config('request.jwt.claim.sub','fa100000-0000-4000-a000-000000000003',true);
do $$declare fam uuid:='fa200000-0000-4000-a000-000000000001'; h jsonb:=public.family_hub(fam); begin
  assert public.member_role(fam)='Viewer' and h->>'editable'='false';
  assert h->'people' @> '[{"status":"Active","email":"family-member@example.invalid","phone":"+263 77 000 0002"}]'::jsonb;
  begin
    perform public.remove_member(fam,'fa100000-0000-4000-a000-000000000002');
    assert false,'Viewer removed a member';
  exception when no_data_found or insufficient_privilege then null; end;
end$$;
select set_config('request.jwt.claim.sub','fa100000-0000-4000-a000-000000000001',true);
do $$begin
  assert public.family_hub('fa200000-0000-4000-a000-000000000001')->'people'
    @> '[{"status":"Active","email":"family-member@example.invalid","phone":"+263 77 000 0002"}]'::jsonb;
end$$;
select public.remove_member('fa200000-0000-4000-a000-000000000001','fa100000-0000-4000-a000-000000000002');
reset role;
select set_config('request.jwt.claim.sub','fa100000-0000-4000-a000-000000000006',true);
select mushavo_internal.perform_leave('fa200000-0000-4000-a000-000000000001',auth.uid());
do $$begin
  assert (select count(*)=2 and bool_and(email is null and phone is null and colour is null and display_name='Former member')
    from mushavo_internal.removed_family_members where workspace_id='fa200000-0000-4000-a000-000000000001'),
    'Contact details survived removal or voluntary departure';
end$$;
set local role authenticated;
do $$declare fam uuid:='fa200000-0000-4000-a000-000000000001'; who text; h jsonb; begin
  foreach who in array array['fa100000-0000-4000-a000-000000000002','fa100000-0000-4000-a000-000000000006'] loop
    perform set_config('request.jwt.claim.sub',who,true);
    begin perform public.family_hub(fam); assert false,'Former member retained roster access';
    exception when no_data_found then null; end;
  end loop;
  foreach who in array array['fa100000-0000-4000-a000-000000000001','fa100000-0000-4000-a000-000000000003'] loop
    perform set_config('request.jwt.claim.sub',who,true);
    h:=public.family_hub(fam);
    assert h->>'active'='2' and h->>'available'='2';
    assert (select count(*)=2 and bool_and(person->>'name'='Former member' and person->>'email' is null
      and person->>'phone' is null and person->>'colour' is null)
      from jsonb_array_elements(h->'people') person where person->>'status'='Removed');
    if public.member_role(fam)='Viewer' then
      assert h->'invitations'='[]'::jsonb;
      assert h::text not like '%family-member@example.invalid%' and h::text not like '%leaving@example.invalid%';
    end if;
  end loop;
end$$;
rollback to roster_privacy;
release savepoint roster_privacy;
select set_config('request.jwt.claim.sub','fa100000-0000-4000-a000-000000000001',true);
insert into public.bills(workspace_id,name,amount,currency,category,due_date,recurrence,responsible)
  values('fa200000-0000-4000-a000-000000000001','Household fixture',10,'USD','Other',current_date,'Once-off','fa100000-0000-4000-a000-000000000002');
select public.remove_member('fa200000-0000-4000-a000-000000000001','fa100000-0000-4000-a000-000000000002');
do $$declare h jsonb:=public.family_hub('fa200000-0000-4000-a000-000000000001');begin
  assert h->'people'->1->>'status'='Removed' and h->'people'->1->>'assigned'='1';
  assert h#>>'{people,1,name}'='Former member' and h#>>'{people,1,email}' is null and h#>>'{people,1,phone}' is null;
  assert (select public.responsible_name(b) from public.bills b where b.workspace_id='fa200000-0000-4000-a000-000000000001')='Former member';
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
do $$begin
  begin
    perform public.family_delete('fa200000-0000-4000-a000-000000000001','Green family');
    raise exception 'A legacy delete bypassed mandatory verification';
  exception when sqlstate 'PT409' then null; end;
  assert exists(select from public.workspaces where id='fa200000-0000-4000-a000-000000000001');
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

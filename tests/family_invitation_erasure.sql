-- The operator owns this private test. Run against an isolated migrated project.
-- The native HTTP fixture separately covers actual PKCE, acceptance and receipts.
begin;
set constraints all immediate;

do $$
declare
  caller text;
  operation regprocedure;
begin
  foreach caller in array array['anon','authenticated','service_role'] loop
    foreach operation in array array[
      'mushavo_internal.family_invitation_erasure_plan(uuid)'::regprocedure,
      'mushavo_internal.detach_accepted_family_invitations(uuid,jsonb)'::regprocedure,
      'mushavo_internal.check_detached_family_invitations(uuid,jsonb,boolean)'::regprocedure
    ] loop
      assert not has_function_privilege(caller,operation,'EXECUTE'), 'Private operation executable by an API role';
    end loop;
  end loop;
end $$;

insert into auth.users(id,email) values
  ('45000000-0000-4000-a000-000000000001','family45-owner@example.invalid'),
  ('45000000-0000-4000-a000-000000000002','family45-member@example.invalid'),
  ('45000000-0000-4000-a000-000000000003','family45-peer@example.invalid'),
  ('45000000-0000-4000-a000-000000000004','family45-other-owner@example.invalid');

insert into public.workspaces(id,owner_id,kind,name,plan,currency,seats,term_started_at,paid_through) values
  ('45100000-0000-4000-a000-000000000001','45000000-0000-4000-a000-000000000001','Family','First Family','Family','USD',6,now(),now()+interval '1 year'),
  ('45100000-0000-4000-a000-000000000002','45000000-0000-4000-a000-000000000004','Family','Second Family','Family','USD',6,now(),now()+interval '1 year');
select set_config('request.jwt.claim.sub','45000000-0000-4000-a000-000000000001',true);
insert into public.invites(id,workspace_id,email,role,status,relationship_role) values
  ('45200000-0000-4000-a000-000000000001','45100000-0000-4000-a000-000000000001','family45-member@example.invalid','Member','Accepted','Adult'),
  ('45200000-0000-4000-a000-000000000002','45100000-0000-4000-a000-000000000001','family45-peer@example.invalid','Member','Pending','Other');
select set_config('request.jwt.claim.sub','45000000-0000-4000-a000-000000000004',true);
insert into public.invites(id,workspace_id,email,role,status,relationship_role) values
  ('45200000-0000-4000-a000-000000000003','45100000-0000-4000-a000-000000000002','family45-member@example.invalid','Member','Accepted','Teen');

do $$
declare
  subject constant uuid:='45000000-0000-4000-a000-000000000002';
  peer constant uuid:='45000000-0000-4000-a000-000000000003';
  first_id constant uuid:='45200000-0000-4000-a000-000000000001';
  peer_id constant uuid:='45200000-0000-4000-a000-000000000002';
  second_id constant uuid:='45200000-0000-4000-a000-000000000003';
  owner_space constant uuid:='45100000-0000-4000-a000-000000000001';
  other_space constant uuid:='45100000-0000-4000-a000-000000000002';
  initial jsonb;
  unrelated jsonb;
  expected jsonb;
  candidate jsonb;
  changed text;
begin
  select to_jsonb(i) into strict initial from public.invites i where id=first_id;
  select to_jsonb(i) into strict unrelated from public.invites i where id=peer_id;
  candidate:=mushavo_internal.family_invitation_erasure_plan(subject);
  expected:=candidate->'accepted';
  assert not (candidate->>'requires_review')::boolean and jsonb_array_length(expected)=2;
  assert expected->0->>'id'=first_id::text and expected->1->>'id'=second_id::text;
  assert not (expected->0 ?| array['email','recipient_id']), 'The retained scope must omit contact fields';

  -- A stale decision or a partially matching list can never redact one half.
  begin
    perform mushavo_internal.detach_accepted_family_invitations(subject,expected-1);
    raise exception 'A partial approval was accepted';
  exception when sqlstate 'PT409' then null;
  end;
  assert (select to_jsonb(i)=initial from public.invites i where id=first_id);
  begin
    update public.workspaces set owner_id=peer where id=owner_space;
    perform mushavo_internal.detach_accepted_family_invitations(subject,expected);
    raise exception 'Changed owner did not stop detachment';
  exception when sqlstate 'PT409' then null;
  end;
  begin
    update public.invites set relationship_role='Other' where id=second_id;
    perform mushavo_internal.detach_accepted_family_invitations(subject,expected);
    raise exception 'Changed role did not stop detachment';
  exception when sqlstate 'PT409' then null;
  end;

  foreach changed in array array['Pending','Declined','Cancelled'] loop
    begin
      update public.invites set status=changed where id=second_id;
      candidate:=mushavo_internal.family_invitation_erasure_plan(subject);
      assert (candidate->>'requires_review')::boolean and jsonb_array_length(candidate->'accepted')=1;
      perform mushavo_internal.detach_accepted_family_invitations(subject,candidate->'accepted');
      raise exception 'An unresolved invitation allowed partial processing';
    exception when sqlstate 'PT409' then null;
    end;
  end loop;
  begin
    update public.invites set email=null,recipient_id=null where id=peer_id;
    raise exception 'A pending invitation was allowed to lose its address';
  exception when check_violation then null;
  end;
  -- Older migration 016 inferred recipients from mailbox ownership, without dates.
  begin
    update public.invites set created_at=null where id=second_id;
    candidate:=mushavo_internal.family_invitation_erasure_plan(subject);
    assert (candidate->>'requires_review')::boolean;
    perform mushavo_internal.detach_accepted_family_invitations(subject,candidate->'accepted');
    raise exception 'Undated history was treated as directly bound';
  exception when sqlstate 'PT409' then null;
  end;
  begin
    update public.invites set recipient_id=null where id=second_id;
    candidate:=mushavo_internal.family_invitation_erasure_plan(subject);
    assert (candidate->>'requires_review')::boolean;
    perform mushavo_internal.detach_accepted_family_invitations(subject,candidate->'accepted');
    raise exception 'Email alone authorized removal';
  exception when sqlstate 'PT409' then null;
  end;

  -- The user changed email and a new customer now holds their former address.
  update auth.users set email='family45-moved@example.invalid' where id=subject;
  insert into auth.users(id,email) values('45000000-0000-4000-a000-000000000005','family45-member@example.invalid');
  candidate:=mushavo_internal.family_invitation_erasure_plan('45000000-0000-4000-a000-000000000005');
  assert candidate->'accepted'='[]'::jsonb, 'A recycled address claimed another account’s history';
  assert mushavo_internal.family_invitation_erasure_plan(subject)->'accepted'=expected;

  -- Simulate a downstream failure after detachment and confirm transaction rollback.
  begin
    perform mushavo_internal.detach_accepted_family_invitations(subject,expected);
    raise sqlstate 'P4501' using message='Disposable downstream rollback';
  exception when sqlstate 'P4501' then null;
  end;
  assert (select to_jsonb(i)=initial from public.invites i where id=first_id);
  perform mushavo_internal.detach_accepted_family_invitations(subject,expected);
  perform mushavo_internal.check_detached_family_invitations(subject,expected);
  perform mushavo_internal.check_detached_family_invitations(subject,expected);
  assert (select to_jsonb(i)=initial||'{"email":null,"recipient_id":null}'::jsonb from public.invites i where id=first_id);
  assert (select to_jsonb(i)=unrelated from public.invites i where id=peer_id);
  assert (select email is null and recipient_id is null and status='Accepted' from public.invites where id=second_id);
  begin
    update public.invites set email='family45-member@example.invalid' where id=first_id;
    perform mushavo_internal.check_detached_family_invitations(subject,expected,true);
    raise exception 'An old restored invitation email escaped reconciliation';
  exception when sqlstate 'PT409' then null;
  end;
  begin
    delete from public.invites where id=second_id;
    perform mushavo_internal.check_detached_family_invitations(subject,expected,true);
    raise exception 'A missing invitation in an existing Family escaped reconciliation';
  exception when sqlstate 'PT409' then null;
  end;
  delete from public.invites where id=second_id;
  delete from public.workspaces where id=other_space;
  begin
    perform mushavo_internal.check_detached_family_invitations(subject,expected);
    raise exception 'Initial completion accepted a missing workspace';
  exception when sqlstate 'PT409' then null;
  end;
  perform mushavo_internal.check_detached_family_invitations(subject,expected,true);
end $$;
rollback;

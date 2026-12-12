-- Private implementations remain inaccessible to API roles. The HTTP fixture
-- additionally checks PostgREST status, body and committed invitation state.
begin;
set constraints all immediate;

do $$
declare
  caller text;
  operation regprocedure;
begin
  foreach operation in array array[
    'mushavo_internal.accept_visible_invitation(uuid)'::regprocedure,
    'mushavo_internal.manage_visible_invitation(uuid,text)'::regprocedure,
    'mushavo_internal.read_visible_family_hub(uuid)'::regprocedure
  ] loop
    foreach caller in array array['anon','authenticated','service_role'] loop
      assert not has_function_privilege(caller,operation,'EXECUTE'), 'Unprotected implementation';
    end loop;
  end loop;
  foreach operation in array array[
    'public.accept_invite(uuid)'::regprocedure,
    'public.manage_invite(uuid,text)'::regprocedure,
    'public.family_hub(uuid)'::regprocedure
  ] loop
    assert not has_function_privilege('anon',operation,'EXECUTE'), 'Anonymous access to protected RPC';
    assert has_function_privilege('authenticated',operation,'EXECUTE'), 'Missing customer RPC permission';
  end loop;
end $$;

insert into auth.users(id,email) values
  ('46000000-0000-4000-a000-000000000001','family46-owner@example.invalid'),
  ('46000000-0000-4000-a000-000000000002','family46-recipient@example.invalid'),
  ('46000000-0000-4000-a000-000000000003','family46-outsider@example.invalid');
insert into public.workspaces(id,owner_id,kind,name,plan,currency,seats,term_started_at,paid_through)
values ('46100000-0000-4000-a000-000000000001','46000000-0000-4000-a000-000000000001',
  'Family','Private Family','Family','USD',3,now(),now()+interval '1 year');

set local role authenticated;
select set_config('request.jwt.claim.sub','46000000-0000-4000-a000-000000000001',true);
select public.family_invite('46100000-0000-4000-a000-000000000001','46200000-0000-4000-a000-000000000001',
  'family46-recipient@example.invalid','Adult');
select set_config('request.jwt.claim.sub','46000000-0000-4000-a000-000000000003',true);
do $$
declare
  existing constant uuid:='46200000-0000-4000-a000-000000000001';
  hidden constant uuid:='46100000-0000-4000-a000-000000000001';
  resource uuid;
  previous text;
begin
  foreach resource in array array[existing,gen_random_uuid()] loop
    begin
      perform public.manage_invite(resource,'Cancelled');
      raise exception 'An outsider could cancel an invitation';
    exception when sqlstate 'PT404' then
      assert previous is null or previous=sqlerrm, 'Response exposed invitation existence';
      previous:=sqlerrm;
    end;
  end loop;
  previous:=null;
  foreach resource in array array[hidden,gen_random_uuid()] loop
    begin
      perform public.family_hub(resource);
      raise exception 'An outsider could see a Family';
    exception when sqlstate 'PT404' then
      assert previous is null or previous=sqlerrm, 'Response exposed workspace existence';
      previous:=sqlerrm;
    end;
  end loop;
end $$;

select set_config('request.jwt.claim.sub','46000000-0000-4000-a000-000000000001',true);
do $$ begin
  assert (select status='Pending' from public.invites where id='46200000-0000-4000-a000-000000000001');
  perform public.manage_invite('46200000-0000-4000-a000-000000000001','Cancelled');
  perform public.manage_invite('46200000-0000-4000-a000-000000000001','Cancelled');
  assert (select status='Cancelled' from public.invites where id='46200000-0000-4000-a000-000000000001');
end $$;
rollback;

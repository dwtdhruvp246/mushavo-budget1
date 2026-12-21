-- Savings controls 10–24, 36, 38–40, 51–52, 58–60, 83–84, 90–92, 97 and 113.
begin;
set constraints all immediate;
insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data) values
  ('73000000-0000-4000-a000-000000000001','goal-owner@example.invalid',now(),'{"currency":"JPY","currencies":["KWD"]}'),
  ('73000000-0000-4000-a000-000000000002','goal-member@example.invalid',now(),'{}'),
  ('73000000-0000-4000-a000-000000000003','goal-reviewer@example.invalid',now(),'{}'),
  ('73000000-0000-4000-a000-000000000004','goal-viewer@example.invalid',now(),'{}'),
  ('73000000-0000-4000-a000-000000000005','goal-other@example.invalid',now(),'{}');
insert into public.workspaces(id,owner_id,kind,name,plan,currency,paid_through) values
  ('73000000-0000-4000-a000-000000000010','73000000-0000-4000-a000-000000000001','Family','Shared','Family','USD',now()+interval '1 month'),
  ('73000000-0000-4000-a000-000000000011','73000000-0000-4000-a000-000000000001','Business','Company','Business','USD',now()+interval '1 month');
insert into public.members(workspace_id,user_id,role) values
  ('73000000-0000-4000-a000-000000000010','73000000-0000-4000-a000-000000000002','Member'),
  ('73000000-0000-4000-a000-000000000010','73000000-0000-4000-a000-000000000003','Reviewer'),
  ('73000000-0000-4000-a000-000000000010','73000000-0000-4000-a000-000000000004','Viewer');
do $$ begin
  if has_table_privilege('authenticated','mushavo_internal.savings_goals','select,insert,update,delete')
    or has_table_privilege('authenticated','mushavo_internal.savings_goal_actions','select,insert,update,delete')
    or has_function_privilege('anon','public.savings_goals(uuid)','execute')
    or has_function_privilege('anon','public.save_savings_goal(uuid,uuid,uuid,integer,text,jsonb)','execute')
    then raise exception 'Private savings records exposed'; end if;
end $$;

set local role authenticated;
select set_config('request.jwt.claim.sub','73000000-0000-4000-a000-000000000001',true);
do $$
declare
  personal uuid; family uuid:='73000000-0000-4000-a000-000000000010';
  company uuid:='73000000-0000-4000-a000-000000000011';
  owner_id0 uuid:=auth.uid(); first_id uuid:=gen_random_uuid(); shared_id uuid:=gen_random_uuid();
  key0 uuid:=gen_random_uuid(); response jsonb; values0 jsonb; invalid jsonb;
begin
  select id into strict personal from public.workspaces where kind='Personal' and owner_id=owner_id0;
  assert public.savings_goals(personal)->'goals'='[]'::jsonb;
  begin perform public.savings_goals(company); raise exception 'Business goals visible';
    exception when insufficient_privilege then null; end;
  begin perform public.save_savings_goal(company,first_id,first_id,0,'create','{}'); raise exception 'Business allowed';
    exception when insufficient_privilege then null; end;
  foreach invalid in array array[
    '{"name":"Test","target":"1.1","currency":"JPY"}'::jsonb,
    '{"name":"Test","target":"1.0001","currency":"KWD"}',
    '{"name":"Test","target":"NaN","currency":"KWD"}',
    '{"name":"Test","target":"100000000000000","currency":"KWD"}',
    '{"name":"Test","target":"0","currency":"JPY"}',
    '{"name":"Test","target":"1","currency":"XXX"}',
    '{"name":"Test","target":"1","currency":"USD"}',
    '{"name":"Test","target":"1","currency":"JPY","due_on":"infinity"}',
    '{"name":"    ","target":"5","currency":"JPY"}'
  ] loop
    begin perform public.save_savings_goal(personal,first_id,first_id,0,'create',invalid);
      raise exception using errcode='XX000',message='Invalid goal accepted';
    exception when raise_exception then null; end;
  end loop;
  values0:='{"name":"Emergency fund","target":"99999999999999.999","currency":"KWD","due_on":"2030-08-22"}';
  response:=public.save_savings_goal(personal,first_id,first_id,0,'create',values0);
  assert response=public.save_savings_goal(personal,first_id,first_id,0,'create',values0);
  assert response#>>'{goals,0,target}'='99999999999999.999';
  response:=public.save_savings_goal(personal,key0,first_id,1,'add','{"currency":"KWD","amount":"0.001"}');
  assert response=public.save_savings_goal(personal,key0,first_id,1,'add','{"currency":"KWD","amount":"0.001"}');
  assert response#>>'{goals,0,saved}'='0.001';
  begin perform public.save_savings_goal(personal,key0,first_id,2,'add','{"currency":"KWD","amount":"5"}');
    raise exception using errcode='XX000',message='Conflicting request ID accepted';
  exception when raise_exception then null; end;
  begin perform public.save_savings_goal(personal,gen_random_uuid(),first_id,1,'add','{"currency":"KWD","amount":"2"}');
    raise exception using errcode='XX000',message='Stale revision accepted';
  exception when raise_exception then null; end;
  begin perform public.save_savings_goal(personal,gen_random_uuid(),first_id,2,'add','{"currency":"JPY","amount":"1"}');
    raise exception using errcode='XX000',message='Contribution mixed currencies';
  exception when raise_exception then null; end;
  begin perform public.save_savings_goal(family,gen_random_uuid(),first_id,2,'archive','{}');
    raise exception using errcode='XX000',message='Goal crossed workspace boundary';
  exception when raise_exception then null; end;

  perform set_config('request.jwt.claim.sub','73000000-0000-4000-a000-000000000003',true);
  values0:='{"name":"Holiday","target":"8.25","currency":"USD"}';
  response:=public.save_savings_goal(family,shared_id,shared_id,0,'create',values0);
  assert response->>'role'='Reviewer';
  perform public.save_savings_goal(family,gen_random_uuid(),shared_id,1,'add','{"currency":"USD","amount":"3.25"}');
  perform set_config('request.jwt.claim.sub','73000000-0000-4000-a000-000000000002',true);
  begin perform public.savings_goals(personal); raise exception 'Leaked personal savings';
    exception when insufficient_privilege then null; end;
  begin perform public.save_savings_goal(family,gen_random_uuid(),shared_id,2,'edit',values0); raise exception 'Member managed a goal';
    exception when insufficient_privilege then null; end;
  response:=public.save_savings_goal(family,gen_random_uuid(),shared_id,2,'add','{"currency":"USD","amount":"5"}');
  assert (response#>>'{goals,0,saved}')::numeric=8.25 and (response#>>'{goals,0,mine}')::numeric=5;
  assert response#>>'{goals,0,recent,0,by_me}'='true' and response#>>'{goals,0,recent,1,by_me}'='false';
  assert response::text not like '%73000000-0000-4000-a000-000000000003%';
  begin perform public.save_savings_goal(family,gen_random_uuid(),shared_id,3,'add','{"currency":"USD","amount":"0.01"}');
    raise exception using errcode='XX000',message='Goal overfilled';
  exception when raise_exception then null; end;
  begin perform public.save_savings_goal(family,gen_random_uuid(),shared_id,3,'reduce','{"currency":"USD","amount":"5.01"}');
    raise exception using errcode='XX000',message='Another member’s progress was reduced';
  exception when raise_exception then null; end;
  response:=public.save_savings_goal(family,gen_random_uuid(),shared_id,3,'reduce','{"currency":"USD","amount":"1.12"}');
  assert (response#>>'{goals,0,saved}')::numeric=7.13 and (response#>>'{goals,0,mine}')::numeric=3.88;
  perform set_config('request.jwt.claim.sub','73000000-0000-4000-a000-000000000004',true);
  assert public.savings_goals(family)->>'role'='Viewer';
  begin perform public.save_savings_goal(family,gen_random_uuid(),shared_id,4,'add','{"currency":"USD","amount":"1"}');
    raise exception 'Viewer changed progress'; exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claim.sub','73000000-0000-4000-a000-000000000005',true);
  begin perform public.savings_goals(family); raise exception 'Outsider saw family savings';
    exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claim.sub',owner_id0::text,true);
  begin perform public.save_savings_goal(family,gen_random_uuid(),shared_id,4,'edit',values0||'{"target":"7"}');
    raise exception using errcode='XX000',message='Target below recorded savings';
  exception when raise_exception then null; end;
  response:=public.save_savings_goal(family,gen_random_uuid(),shared_id,4,'edit',values0||'{"target":"10","name":"Travel"}');
  assert response#>>'{goals,0,name}'='Travel';
  response:=public.save_savings_goal(family,gen_random_uuid(),shared_id,5,'archive','{}');
  assert response#>>'{goals,0,archived}'='true';
  begin perform public.save_savings_goal(family,gen_random_uuid(),shared_id,6,'add','{"currency":"USD","amount":"1"}');
    raise exception using errcode='XX000',message='Archived goal accepted progress';
  exception when raise_exception then null; end;
  response:=public.save_savings_goal(family,gen_random_uuid(),shared_id,6,'reopen','{}');
  assert response#>>'{goals,0,archived}'='false' and (response#>>'{goals,0,saved}')::numeric=7.13;
  perform set_config('test.shared_goal',shared_id::text,true);
end $$;
reset role;
delete from public.members where workspace_id='73000000-0000-4000-a000-000000000010' and user_id='73000000-0000-4000-a000-000000000002';
update public.workspaces set paid_through=now()-interval '1 day' where id='73000000-0000-4000-a000-000000000010';
set local role authenticated;
do $$
declare family uuid:='73000000-0000-4000-a000-000000000010';
begin
  assert public.savings_goals(family)->>'role'='Viewer';
  begin perform public.save_savings_goal(family,gen_random_uuid(),current_setting('test.shared_goal')::uuid,7,'archive','{}');
    raise exception 'Expired plan changed goals'; exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claim.sub','73000000-0000-4000-a000-000000000002',true);
  begin perform public.savings_goals(family); raise exception 'Revoked member retained access';
    exception when insufficient_privilege then null; end;
end $$;
reset role;
do $$ begin
  assert not exists(select from public.movements m join public.workspaces w on m.workspace_id=w.id
                    where w.owner_id='73000000-0000-4000-a000-000000000001');
  assert not exists(select from public.invoices where user_id='73000000-0000-4000-a000-000000000001');
  assert exists(select from public.workspaces where owner_id='73000000-0000-4000-a000-000000000001'
                and kind='Personal' and plan='Free' and paid_through is null);
  assert (select count(*) from mushavo_internal.savings_goal_actions where goal_id=current_setting('test.shared_goal')::uuid)=7;
end $$;
rollback;

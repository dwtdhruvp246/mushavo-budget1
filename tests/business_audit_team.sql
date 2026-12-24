-- Isolated rollback. Access and attribution checks 10–24, 58–60, 79–80,
-- 83–84, 90–92, 119. Stub the wake function, never send to real recipients.
begin;
set constraints all immediate;
set local plpgsql.check_asserts=on;
create or replace function mushavo_internal.dispatch_reminder_worker() returns void
language plpgsql security invoker set search_path='' as $$begin return; end$$;
create function pg_temp.at_id(n integer) returns uuid language sql immutable as $$
  select ('97aa0000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
create function pg_temp.at_login(n integer) returns void language sql as $$
  select set_config('request.jwt.claim.sub',pg_temp.at_id(n)::text,true)
$$;
insert into auth.users(id,email,raw_user_meta_data)
  select pg_temp.at_id(n),'audit-team-'||n||'@example.invalid','{"full_name":"Same name"}'::jsonb
  from generate_series(1,6) n;
insert into auth.sessions(id,user_id,created_at,updated_at) values(pg_temp.at_id(90),pg_temp.at_id(5),now(),now());
insert into public.workspaces(id,owner_id,kind,name,plan,currency,paid_through,seats,business_setup_complete)
  select pg_temp.at_id(id),pg_temp.at_id(boss),'Business','Studio '||id,'Business','USD',now()+interval '1 year',9,true
    from (values (10,1),(11,6)) w(id,boss);
insert into public.members(workspace_id,user_id,role)
  select pg_temp.at_id(10),pg_temp.at_id(id),designation from (values(2,'Reviewer'),(3,'Reviewer'),(4,'Viewer')) m(id,designation);
do $$begin
  assert not has_function_privilege('authenticated','mushavo_internal.audit_member_label(uuid)','execute');
  assert not has_function_privilege('anon','mushavo_internal.audit_team_change()','execute');
  assert not has_function_privilege('service_role','mushavo_internal.audit_settings_change()','execute');
  assert not exists(select from mushavo_internal.business_audit_events a join public.workspaces w on w.id=a.workspace_id
    where w.owner_id=pg_temp.at_id(1) and w.kind='Personal');
end$$;

set local role authenticated;
do $$
declare
  w uuid:=pg_temp.at_id(10); v jsonb; n int; inv uuid; settings jsonb;
  prefs jsonb:='{"email":true,"push":false,"decisions":false,"digest":false}'::jsonb;
  route jsonb:=prefs||jsonb_build_object('mode','all','primary',pg_temp.at_id(2),'bills',pg_temp.at_id(2));
begin
  perform pg_temp.at_login(1);
  n:=jsonb_array_length(public.business_audit(w));
  perform public.save_business_setup(w,2,'{"draft_title":"Unposted secret","draft_amount":"931.36"}',false);
  perform public.business_notifications(w,null,prefs);
  assert jsonb_array_length(public.business_audit(w))=n,'Draft or private preference exposure';

  settings:='{"timezone":"Africa/Harare","year_start":7,"period_start":25,"categories":"Sale, Supplies",
    "name":"Studio Central","tags":"Factory","currency":"ZAR","enabled":"USD","internal_note":"No history of drafts"}';
  perform public.save_business_setup(w,4,settings,true);
  v:=public.business_audit(w);
  assert v::text not like '%Unposted secret%' and v::text not like '%931.36%' and v::text not like '%No history of drafts%';
  assert exists(select from jsonb_array_elements(v) e where e->>'section'='Settings' and e->>'title'='Reporting currency'
    and e->>'before_value'='USD' and e->>'after_value'='ZAR');
  assert exists(select from jsonb_array_elements(v) e where e->>'title'='Categories' and e->>'after_value'='Sale, Supplies');
  assert exists(select from jsonb_array_elements(v) e where e->>'title'='Reporting period start day'
    and e->>'before_value'='1' and e->>'after_value'='25');
  assert exists(select from jsonb_array_elements(public.business_notifications(w)->'items') e
    where e->>'kind'='reporting_currency' and e->>'tab'='Settings');
  perform public.save_business_setup(w,4,settings,true);
  assert jsonb_array_length(public.business_audit(w))=jsonb_array_length(v),'Unchanged settings created extra events';
  perform public.business_notifications(w,null,route);
  n:=jsonb_array_length(public.business_audit(w));
  perform public.business_notifications(w,null,route||'{"push":true}'::jsonb);
  assert jsonb_array_length(public.business_audit(w))=n,'Private alert change created company history';

  perform public.company_member_role(w,pg_temp.at_id(2),'Member');
  perform public.company_member_role(w,pg_temp.at_id(2),'Member');
  perform public.remove_member(w,pg_temp.at_id(2));
  perform public.remove_member(w,pg_temp.at_id(2));
  insert into public.invites(workspace_id,email,role) values(w,'audit-team-5@example.invalid','Member')
    returning id into inv;
  insert into public.invites(workspace_id,email,role) values(w,'cancelled@example.invalid','Reviewer');
  perform public.manage_invite((select id from public.invites where workspace_id=w and email='cancelled@example.invalid'),'Cancelled');

  perform pg_temp.at_login(5);
  perform set_config('request.jwt.claims',jsonb_build_object('session_id',pg_temp.at_id(90),
    'email','audit-team-5@example.invalid','amr',jsonb_build_array(jsonb_build_object(
      'method','magiclink','timestamp',floor(extract(epoch from now())))))::text,true);
  perform public.verify_invitation_mailbox();
  perform public.accept_invite(inv);
  perform public.accept_invite(inv);
  assert public.member_role(w)='Member';
  perform set_config('request.jwt.claims','{}',true);

  perform pg_temp.at_login(3);
  assert not exists(select from jsonb_array_elements(public.business_audit(w)) e
    where e->>'section' in ('Team','Settings')),'Reviewer saw private administration history';
  assert not exists(select from jsonb_array_elements(public.business_notifications(w)->'items') e
    where e->>'kind'='reporting_currency');
  perform pg_temp.at_login(1);
  v:=public.business_audit(w);
  assert v::text not like '%@example.invalid%' and v::text not like '%Studio 11%';
  assert exists(select from jsonb_array_elements(v) e where e->>'action'='Member removed'
    and e->>'title' like '%Same name%000000000002');
end$$;
reset role;

do $$
declare w uuid:=pg_temp.at_id(10);
begin
  assert (select count(*)=1 and bool_and(before_value='Reviewer' and after_value='Member' and actor=pg_temp.at_id(1))
    from mushavo_internal.business_audit_events where workspace_id=w and action='Role changed');
  assert (select count(*)=1 and bool_and(before_value='Member' and after_value is null)
    from mushavo_internal.business_audit_events where workspace_id=w and action='Member removed');
  assert (select count(*)=2 and bool_and(before_value like '%000000000002' and after_value in ('Automatic','Owner'))
    from mushavo_internal.business_audit_events where workspace_id=w and action='Notification routing changed'
    and reason like '%automatically%');
  assert (select count(*)=1 and bool_and(actor=pg_temp.at_id(5) and ('member/'||pg_temp.at_id(5))=any(links))
    from mushavo_internal.business_audit_events where workspace_id=w and action='Invitation accepted');
  assert (select count(*)=1 from mushavo_internal.business_audit_events where workspace_id=w and action='Invitation cancelled');
  assert (select count(*)=1 from mushavo_internal.business_audit_events where workspace_id=w
    and action='Member joined' and ref='member/'||pg_temp.at_id(5));
  assert (select count(*)=1 and bool_and(not push and not mail and recipient=pg_temp.at_id(1))
    from mushavo_internal.business_notices where workspace_id=w and kind='reporting_currency');
  assert exists(select from mushavo_internal.business_notices where workspace_id=w and recipient=pg_temp.at_id(2)
    and kind='removed' and active),'Existing private removal notice lost';
  assert not exists(select from mushavo_internal.business_audit_events where workspace_id=pg_temp.at_id(11)
    and section='Team');
end$$;
rollback;

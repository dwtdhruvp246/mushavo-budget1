-- Controls 10–24, 36, 51–52, 58–60, 79–80, 83–84, 97, 113 and 119.
-- Disposable database after activation, before the concurrent fixtures.
-- A selection is a client preference. The server still derives the company,
-- its name and the current role from the signed-in user's own permitted rows.
begin;
set local plpgsql.check_asserts=on;
set constraints all immediate;
do $$begin
  assert mushavo_internal.separated();
  assert not exists(select from mushavo_internal.notice_mail_config where enabled_at is not null);
  assert not has_column_privilege('authenticated','public.workspaces','owner_id','update');
  assert not has_column_privilege('authenticated','public.workspaces','name','update');
  assert not has_column_privilege('authenticated','public.workspaces','business_preferences','update');
  assert not has_column_privilege('authenticated','public.members','role','update');
  assert not has_table_privilege('authenticated','public.members','insert,delete');
  assert not (select prosecdef from pg_proc where oid='public.save_company_brand(uuid,jsonb,jsonb)'::regprocedure);
  assert (select prosecdef from pg_proc where oid='mushavo_internal.save_company_brand(uuid,jsonb,jsonb)'::regprocedure);
  assert not exists(select from unnest(array['anon','service_role','supabase_auth_admin']) as r(name)
    where has_function_privilege(name,'public.save_company_brand(uuid,jsonb,jsonb)','execute')
       or has_function_privilege(name,'mushavo_internal.save_company_brand(uuid,jsonb,jsonb)','execute'));
end $$;
create function pg_temp.p4(n int) returns uuid language sql immutable as $$
  select ('124a0000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
create function pg_temp.p4_sign_in(n int) returns void language sql as $$
  select set_config('request.jwt.claim.sub',pg_temp.p4(n)::text,true);
  select set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.p4(n),
    'role','authenticated','email','p4-user-'||n||'@example.invalid',
    'session_id',pg_temp.p4(100+n),'aal','aal1')::text,true)
$$;
create function pg_temp.p4_settings(company uuid) returns jsonb language sql stable security invoker as $$
  select jsonb_build_object('name',w.name,'currency',w.currency,'additional_currencies',w.additional_currencies,
    'business_preferences',w.business_preferences,'draft',coalesce(s.draft,'{}'::jsonb),'draft_version',s.draft_version)
  from public.workspaces w left join public.business_setup s on s.workspace_id=w.id where w.id=company
$$;
create function pg_temp.p4_list() returns jsonb language sql stable security invoker as $$
  select coalesce(jsonb_agg(jsonb_build_array(w.name,public.member_role(w.id)) order by w.id),'[]'::jsonb)
  from public.workspaces w where w.kind='Business'
$$;
create function pg_temp.p4_no_brand(company uuid,expected jsonb default null) returns void language plpgsql as $$
begin
  perform public.save_company_brand(company,expected,'{"accent":"slate","initials":"X"}');
  assert false,'Unexpected company branding access';
exception when insufficient_privilege then null;
end $$;

-- Simulate a pre-cutover mixed customer in this transaction only. Take a
-- snapshot before the actual operator gate, without rewriting its scope.
update mushavo_internal.account_policy set separated=false;
insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data)
  values(pg_temp.p4(5),'p4-user-5@example.invalid',now(),'{"provider":"email"}');
insert into public.workspaces(id,owner_id,name,kind,plan,seats,paid_through,business_setup_complete)
  select pg_temp.p4(n),pg_temp.p4(5),label,kind,kind,4,now()+interval '1 year',true
    from (values (31,'Existing family','Family'),(32,'Existing company','Business')) t(n,label,kind);
create temporary table p4_existing on commit drop as
  select id,to_jsonb(w) as original from public.workspaces w where owner_id=pg_temp.p4(5);
select mushavo_internal.activate_account_separation();

-- 1 owns two companies. 2 joins one as an employee. 3 is Personal and
-- 4 owns a third, unrelated company. No user metadata controls these roles.
insert into auth.users(id,email,email_confirmed_at,confirmation_sent_at,raw_app_meta_data,raw_user_meta_data)
  select pg_temp.p4(n),'p4-user-'||n||'@example.invalid',now(),now()-interval '1 minute',
    case when n=3 then '{"provider":"email"}'::jsonb else '{"provider":"email","account_type":"business"}'::jsonb end,
    '{"owner_id":"untrusted","role":"Owner","company":"Untrusted company"}'::jsonb
  from generate_series(1,4) n;
insert into auth.sessions(id,user_id,created_at)
  select pg_temp.p4(100+n),pg_temp.p4(n),now() from generate_series(1,5) n;
insert into public.workspaces(id,owner_id,name,kind,plan,seats,paid_through,business_setup_complete,currency)
  select pg_temp.p4(n),pg_temp.p4(owner_no),label,'Business','Business',4,now()+interval '1 year',true,'USD'
  from (values (20,1,'Harare Books'),(21,1,'Gweru & Co'),(22,4,'Other Company')) t(n,owner_no,label);

set local role authenticated;
select pg_temp.p4_sign_in(1);
do $$begin
  assert public.account_context()=jsonb_build_object('user_id',auth.uid(),'account_type','business');
  assert pg_temp.p4_list()='[["Harare Books","Owner"],["Gweru & Co","Owner"]]'::jsonb;
  assert not exists(select from public.workspaces where kind<>'Business');
  assert public.member_role(pg_temp.p4(22)) is null;
end $$;
insert into public.invites(workspace_id,email,role) values
  (pg_temp.p4(20),'p4-user-2@example.invalid','Member'),
  (pg_temp.p4(21),'p4-user-2@example.invalid','Reviewer');
select set_config('p4.first_offer',(select id::text from public.invites where workspace_id=pg_temp.p4(20)),true);
select set_config('p4.next_offer',(select id::text from public.invites where workspace_id=pg_temp.p4(21)),true);
select pg_temp.p4_sign_in(2);
select public.accept_invite(current_setting('p4.first_offer')::uuid);
do $$begin
  assert pg_temp.p4_list()='[["Harare Books","Member"]]'::jsonb;
  perform pg_temp.p4_no_brand(pg_temp.p4(20));
  begin
    perform public.accept_invite(current_setting('p4.next_offer')::uuid);
    assert false,'An employee acquired a second company';
  exception when insufficient_privilege then null; end;
  assert public.member_role(pg_temp.p4(21)) is null and public.business_book(pg_temp.p4(21)) is null;
end $$;

-- Changing the selected company neither changes its owner nor authorises
-- the employee login to reuse an owner's edit from another account.
do $$declare
  first_id uuid:=pg_temp.p4(20);
  second_id uuid:=pg_temp.p4(21);
  reviewed jsonb;
  untouched jsonb;
begin
  perform pg_temp.p4_sign_in(1);
  reviewed:=pg_temp.p4_settings(first_id);
  untouched:=pg_temp.p4_settings(second_id);
  perform pg_temp.p4_sign_in(2);
  begin
    perform public.save_company_settings(first_id,reviewed,'{"name":"Unauthorised"}');
    assert false,'An employee reused the owner settings snapshot';
  exception when insufficient_privilege then null; end;
  begin
    perform public.save_company_settings(second_id,untouched,'{"name":"Wrong company"}');
    assert false,'An employee changed another company';
  exception when insufficient_privilege then null; end;
  begin
    update public.workspaces set name='Direct rename' where id=first_id;
    assert false,'Direct company name update succeeded';
  exception when insufficient_privilege then null; end;
  begin
    update public.members set role='Reviewer' where workspace_id=first_id and user_id=auth.uid();
    assert false,'Employee granted self a different role';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.members(workspace_id,user_id,role) values(second_id,auth.uid(),'Reviewer');
    assert false,'Employee self-enrolled via direct insert';
  exception when insufficient_privilege then null; end;
  update public.workspaces set currency='ZAR' where id in (first_id,second_id);
  assert not found,'A currency write escaped its owner policy';
  perform pg_temp.p4_sign_in(1);
  assert pg_temp.p4_settings(first_id)=reviewed and pg_temp.p4_settings(second_id)=untouched;
  perform public.save_company_settings(first_id,reviewed,'{"name":"Harare Paper & Books"}');
  perform public.company_member_role(first_id,pg_temp.p4(2),'Reviewer');
  assert pg_temp.p4_list()='[["Harare Paper & Books","Owner"],["Gweru & Co","Owner"]]'::jsonb;
  assert pg_temp.p4_settings(second_id)=untouched;
  perform pg_temp.p4_sign_in(2);
  assert pg_temp.p4_list()='[["Harare Paper & Books","Reviewer"]]'::jsonb;
  begin
    perform public.save_company_settings(first_id,pg_temp.p4_settings(first_id),'{"name":"Reviewer override"}');
    assert false,'A reviewer edited company settings';
  exception when insufficient_privilege then null; end;
end $$;

-- Separate owner-supplied branding from setup drafts and unrelated settings.
-- The authenticated caller may only update an active company they still own.
do $$declare
  first_id uuid:=pg_temp.p4(20);
  second_id uuid:=pg_temp.p4(21);
  first_brand jsonb:='{"accent":"plum","initials":"HP3"}';
  second_brand jsonb:='{"accent":"amber","initials":""}';
  snapshot jsonb; candidate jsonb; prior jsonb; settings jsonb;
begin
  perform pg_temp.p4_sign_in(1);
  snapshot:=pg_temp.p4_settings(first_id);
  for candidate in select value from jsonb_array_elements('[
    false,0,"teal",[],{},{"accent":"ocean"},{"initials":"HP"},{"accent":"purple","initials":"X"},
    {"accent":false,"initials":"HP"},{"accent":"teal","initials":null},{"accent":"plum","initials":3},
    {"accent":"ocean","initials":"abc"},{"accent":"teal","initials":"ABCD"},{"accent":"teal","initials":"Ä"},
    {"accent":"slate","initials":"Z\n"},{"accent":"teal","initials":"<X>"},
    {"accent":"ocean","initials":"X","logo":"https://example.invalid/mark"}
  ]'::jsonb) loop
    begin
      perform public.save_company_brand(first_id,null,candidate);
      assert false,'Invalid brand accepted';
    exception when invalid_parameter_value then null; end;
  end loop;
  assert pg_temp.p4_settings(first_id)=snapshot;
  begin
    update public.workspaces set business_preferences=first_brand where id=first_id;
    assert false,'Owner wrote the preferences directly';
  exception when insufficient_privilege then null; end;
  assert public.save_company_brand(first_id,null,first_brand)=first_brand;
  assert public.save_company_brand(first_id,first_brand,first_brand)=first_brand;
  assert pg_temp.p4_settings(first_id)=jsonb_set(snapshot,'{business_preferences,brand}',first_brand);
  assert not (pg_temp.p4_settings(second_id)->'business_preferences' ? 'brand');
  begin
    perform public.save_company_brand(first_id,null,second_brand);
    assert false,'Stale branding edit accepted';
  exception when sqlstate 'MB409' then null; end;
  begin
    perform public.save_company_settings(first_id,snapshot,'{"name":"Stale name"}');
    assert false,'Earlier settings snapshot retained write access';
  exception when sqlstate 'MB409' then null; end;
  assert public.save_company_brand(second_id,'null',second_brand)=second_brand;
  assert (select count(*)=1 and bool_and(e->>'before_value'='Default' and e->>'after_value'='plum / HP3'
     and e->>'actor_code'=right(auth.uid()::text,12)) from jsonb_array_elements(public.business_audit(first_id)) e
     where e->>'section'='Settings' and e->>'title'='Company appearance');
  perform pg_temp.p4_no_brand(pg_temp.p4(22));
  perform pg_temp.p4_sign_in(2);
  assert (select business_preferences->'brand'=first_brand from public.workspaces where id=first_id);
  assert not exists(select from jsonb_array_elements(public.business_audit(first_id)) e where e->>'section'='Settings');
  perform pg_temp.p4_no_brand(first_id,first_brand);
  perform pg_temp.p4_no_brand(second_id,second_brand);
  perform pg_temp.p4_sign_in(3);
  perform pg_temp.p4_no_brand((select id from public.workspaces where kind='Personal'));
  perform pg_temp.p4_sign_in(5);
  perform pg_temp.p4_no_brand(pg_temp.p4(32));
  perform pg_temp.p4_sign_in(1);
  perform public.save_company_settings(first_id,pg_temp.p4_settings(first_id),'{"timezone":"Africa/Harare","tags":"Books,Print"}');
  assert pg_temp.p4_settings(first_id)#>'{business_preferences,brand}'=first_brand;
  perform public.save_business_setup(first_id,4,'{"brand":{"initials":"bad"}}',true);
  settings:=pg_temp.p4_settings(first_id);
  assert settings#>'{business_preferences,brand}'=first_brand;
  assert settings#>>'{business_preferences,tags}'='Books,Print';
  prior:=first_brand;
  for candidate in select value from jsonb_array_elements('[
     {"accent":"teal","initials":"Z"},{"accent":"slate","initials":"42"},{"accent":"ocean","initials":""}
  ]'::jsonb) loop
    assert public.save_company_brand(first_id,prior,candidate)=candidate;
    prior:=candidate;
  end loop;
  assert public.save_company_brand(first_id,prior,null) is null;
  assert pg_temp.p4_settings(first_id)=settings#-'{business_preferences,brand}';
  assert pg_temp.p4_settings(second_id)#>'{business_preferences,brand}'=second_brand;
  assert (select count(*)=5 and bool_or(e->>'before_value'='ocean / Automatic' and e->>'after_value'='Default')
     from jsonb_array_elements(public.business_audit(first_id)) e where e->>'title'='Company appearance');
end $$;

reset role;
savepoint inactive;
update public.workspaces set suspended=true where id=pg_temp.p4(20);
update public.workspaces set business_setup_complete=false where id=pg_temp.p4(21);
update public.workspaces set paid_through=now()-interval '1 day' where id=pg_temp.p4(22);
set local role authenticated;
select pg_temp.p4_no_brand(pg_temp.p4(20)),pg_temp.p4_no_brand(pg_temp.p4(21));
select pg_temp.p4_sign_in(4);
select pg_temp.p4_no_brand(pg_temp.p4(22));
rollback to inactive;
update auth.sessions set not_after=now()-interval '1 second' where id=pg_temp.p4(101);
set local role authenticated;
select pg_temp.p4_no_brand(pg_temp.p4(20));
rollback to inactive;
update mushavo_internal.account_policy set separated=false;
set local role authenticated;
select pg_temp.p4_no_brand(pg_temp.p4(20));
rollback to inactive;

-- Direct database guards still apply if a trusted process attempts an
-- incompatible ownership assignment, even with the selector hidden.
reset role;
do $$begin
  begin
    update public.workspaces set owner_id=pg_temp.p4(2) where id=pg_temp.p4(22);
    assert false,'Employee simultaneously became an owner';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.members(workspace_id,user_id,role) values(pg_temp.p4(22),pg_temp.p4(1),'Member');
    assert false,'Owner simultaneously became an employee';
  exception when insufficient_privilege then null; end;
end $$;
set local role authenticated;
select pg_temp.p4_sign_in(1);
select public.remove_member(pg_temp.p4(20),pg_temp.p4(2));
select pg_temp.p4_sign_in(2);
do $$begin
  assert pg_temp.p4_list()='[]'::jsonb and not exists(select from public.workspaces);
  assert public.member_role(pg_temp.p4(20)) is null and public.business_book(pg_temp.p4(20)) is null;
  assert public.business_audit(pg_temp.p4(20))='[]'::jsonb;
  perform public.accept_invite(current_setting('p4.first_offer')::uuid);
  assert public.member_role(pg_temp.p4(20)) is null,'An old invitation restored a removed seat';
  perform pg_temp.p4_sign_in(3);
  assert public.account_context()->>'account_type'='personal';
  assert (select count(*)=1 and bool_and(kind='Personal' and owner_id=auth.uid()) from public.workspaces);
  assert pg_temp.p4_list()='[]'::jsonb;
  perform pg_temp.p4_sign_in(5);
  assert public.account_context()->>'account_type'='legacy';
  assert (select array_agg(kind order by kind)=array['Business','Family','Personal'] from public.workspaces);
  assert pg_temp.p4_list()='[["Existing company","Owner"]]'::jsonb;
  assert public.member_role(pg_temp.p4(31))='Owner';
end $$;
reset role;
do $$begin
  assert (select count(*)=3 from p4_existing);
  assert not exists(select from p4_existing t left join public.workspaces w on w.id=t.id
    where t.original is distinct from to_jsonb(w)),'Existing customer records changed';
end $$;
rollback;

-- Run around migration 100 on the disposable source stack only. Use genuine
-- signup triggers, and leave an outstanding old signup in the restore fixture.
begin;
set local plpgsql.check_asserts=on;
create function pg_temp.policy_id(n integer) returns uuid language sql immutable as $$
  select ('ab250000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
\if :before_upgrade
insert into auth.users(id,email,encrypted_password,raw_app_meta_data,raw_user_meta_data,
                       created_at,email_confirmed_at)
  select pg_temp.policy_id(n),'policy-upgrade-'||n||'@example.invalid','fixture',
    '{"provider":"email","providers":["email"]}'::jsonb,
    '{"signup_agreement":{"action":"create_account","terms":"2026-12-21.2","privacy":"2026-12-21.3"}}'::jsonb,
    now(),case when n=1 then now() end from generate_series(1,3) n;
set constraints all immediate;
\endif

-- Validate the same account IDs, consent times and document versions on both
-- sides of the migration, including accounts still waiting for confirmation.
do $$begin
  assert exists(select from mushavo_internal.policy_acceptances a join auth.users u on u.id=a.user_id
    where u.id=pg_temp.policy_id(1) and a.terms_version='2026-12-21.2' and a.privacy_version='2026-12-21.3'
      and a.accepted_at=u.created_at and a.signup_confirmed_at=u.email_confirmed_at);
  assert (select count(*)=2 from mushavo_internal.pending_signup_agreements p join auth.users u on u.id=p.user_id
    where u.id in (pg_temp.policy_id(2),pg_temp.policy_id(3)) and p.terms_version='2026-12-21.2'
      and p.privacy_version='2026-12-21.3' and p.submitted_at=u.created_at);
  assert (select count(*)=1 from mushavo_internal.policy_acceptances
    where user_id between pg_temp.policy_id(1) and pg_temp.policy_id(3));
end $$;
\if :before_upgrade
\else
-- The signup confirmed after deployment must still receive only its old
-- receipt. Even a later edit to the signup metadata cannot opt it in.
update auth.users set email_confirmed_at=clock_timestamp(),
  raw_user_meta_data='{"signup_agreement":{"action":"create_account","terms":"2026-12-24.1","privacy":"2026-12-24.1"}}'
  where id=pg_temp.policy_id(2);
insert into auth.sessions(id,user_id,created_at)
  select pg_temp.policy_id(n+10),pg_temp.policy_id(n),now() from generate_series(1,2) n;
set local role authenticated;
do $$declare n int; state jsonb;
begin
  foreach n in array array[1,2] loop
    perform set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.policy_id(n),
      'session_id',pg_temp.policy_id(n+10),'aal','aal1')::text,true);
    state:=public.policy_acceptance_status();
    assert state=jsonb_build_object('user_id',pg_temp.policy_id(n),'terms_version','2026-12-24.1',
      'privacy_version','2026-12-24.1','accepted_at',null);
    begin
      perform public.accept_policies('2026-12-21.2','2026-12-21.3');
      raise exception 'A stale browser re-confirmed an obsolete policy pair';
    exception when invalid_parameter_value then null;
    end;
    assert public.policy_acceptance_status()=state;
    state:=public.accept_policies('2026-12-24.1','2026-12-24.1');
    assert state->>'accepted_at' is not null;
    assert public.accept_policies('2026-12-24.1','2026-12-24.1')=state;
  end loop;
end $$;
reset role;
do $$begin
  assert (select count(*)=2 from mushavo_internal.policy_acceptances a join auth.users u on u.id=a.user_id
    where u.id in (pg_temp.policy_id(1),pg_temp.policy_id(2)) and a.terms_version='2026-12-21.2'
      and a.privacy_version='2026-12-21.3' and a.accepted_at=u.created_at and a.signup_confirmed_at=u.email_confirmed_at);
  assert (select count(*)=2 from mushavo_internal.policy_acceptances
    where user_id in (pg_temp.policy_id(1),pg_temp.policy_id(2)) and terms_version='2026-12-24.1'
      and privacy_version='2026-12-24.1' and accepted_at>=now() and signup_confirmed_at is null);
  assert not exists(select from mushavo_internal.pending_signup_agreements where user_id=pg_temp.policy_id(2));
  assert exists(select from mushavo_internal.pending_signup_agreements where user_id=pg_temp.policy_id(3));
end $$;
delete from auth.sessions where id in (pg_temp.policy_id(11),pg_temp.policy_id(12));
\endif
commit;

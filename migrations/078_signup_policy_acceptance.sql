begin;

-- The Create account button presents both linked documents. Keep its time
-- separate from email confirmation. Existing manual receipts stay unchanged.
alter table mushavo_internal.policy_acceptances
  add column signup_confirmed_at timestamptz;

-- Stage only the original pair and timestamp. Keep unverified requests out
-- of policy_acceptances. Never store another copy of the email or password.
create table mushavo_internal.pending_signup_agreements (
  user_id uuid primary key references auth.users(id) on delete cascade,
  terms_version text not null,
  privacy_version text not null,
  submitted_at timestamptz not null
);
alter table mushavo_internal.pending_signup_agreements enable row level security;
revoke all on mushavo_internal.pending_signup_agreements
  from public,anon,authenticated,service_role,supabase_auth_admin;

-- Auth has no direct rights to the private tables. This trigger alone writes
-- from the inserted identity and the registration completed by migration 048.
create function mushavo_internal.record_signup_agreement()
returns trigger language plpgsql security definer set search_path='' as $$
declare
  -- Advance with the disclosure and the pair in policy_acceptance_status().
  terms constant text:='2026-12-21.2';
  privacy constant text:='2026-12-21.3';
  agreement mushavo_internal.pending_signup_agreements%rowtype;
  verified_at timestamptz;
begin
  if tg_op='INSERT' then
    -- Only the original disclosure signal is input. A later metadata edit
    -- cannot create an agreement, grant access or select a user or date.
    if new.raw_user_meta_data->'signup_agreement' is distinct from
        jsonb_build_object('action','create_account','terms',terms,'privacy',privacy)
       or new.invited_at is not null or new.is_anonymous or new.is_sso_user
       or new.is_super_admin is true or nullif(new.encrypted_password,'') is null
       or new.raw_app_meta_data->>'provider' is distinct from 'email' then
      return null;
    end if;
    agreement.user_id:=new.id;
    agreement.terms_version:=terms;
    agreement.privacy_version:=privacy;
    agreement.submitted_at:=transaction_timestamp();
  else
    -- A confirmation or change of mailbox consumes at most one prior request.
    -- The UPDATE path never reads a signup marker, even after a policy change.
    delete from mushavo_internal.pending_signup_agreements
      where user_id=new.id returning * into agreement;
    if not found or lower(old.email) is distinct from lower(new.email)
       or new.email_confirmed_at is null then return null; end if;
  end if;

  -- Auth can finish setting trusted staff flags or auto-confirm in the same
  -- transaction. Recheck the final account and the Personal workspace.
  select u.email_confirmed_at into verified_at
    from auth.users u join public.users c on c.user_id=u.id
    where u.id=new.id and lower(u.email)=lower(new.email)
      and u.invited_at is null and not u.is_sso_user and u.is_super_admin is not true
      and u.raw_app_meta_data->>'provider'='email'
      and mushavo_internal.is_customer_signup(u)
      and not exists(select from public.staff s where s.user_id=u.id)
      and exists(select from public.workspaces w where w.owner_id=u.id and w.kind='Personal');
  if not found then return null; end if;

  if verified_at is null then
    insert into mushavo_internal.pending_signup_agreements
      (user_id,terms_version,privacy_version,submitted_at)
      values(agreement.user_id,agreement.terms_version,agreement.privacy_version,agreement.submitted_at)
      on conflict (user_id) do nothing;
  else
    insert into mushavo_internal.policy_acceptances
      (user_id,terms_version,privacy_version,accepted_at,signup_confirmed_at)
      values(agreement.user_id,agreement.terms_version,agreement.privacy_version,
        agreement.submitted_at,verified_at)
      on conflict (user_id,terms_version,privacy_version) do nothing;
  end if;
  return null;
end $$;
revoke all on function mushavo_internal.record_signup_agreement()
  from public,anon,authenticated,service_role,supabase_auth_admin;

-- Both INSERT triggers are deferred. This name sorts after register_new_customer.
create constraint trigger signup_policy_capture after insert on auth.users
  deferrable initially deferred for each row
  when (new.raw_user_meta_data->'signup_agreement' is not null)
  execute function mushavo_internal.record_signup_agreement();
create trigger signup_policy_confirmation
  after update of email_confirmed_at,email,invited_at,deleted_at on auth.users
  for each row when (old.email_confirmed_at is null and
    (new.email_confirmed_at is not null or lower(new.email) is distinct from lower(old.email)
     or new.invited_at is not null or new.deleted_at is not null))
  execute function mushavo_internal.record_signup_agreement();

commit;

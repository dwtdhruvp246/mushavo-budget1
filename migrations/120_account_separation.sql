-- Phase 2, based on 1.3.40 / 119. Apply in isolation. Staged by default so
-- existing clients can still register until the separate entry paths are ready.
begin;
create table mushavo_internal.identity_scope (
  user_id uuid primary key references auth.users(id) on delete cascade,
  account_type text not null check(account_type in ('legacy','personal','business')),
  revision bigint not null default 0
);
create table mushavo_internal.account_policy (
  singleton boolean primary key default true check(singleton),
  separated boolean not null default false
);
alter table mushavo_internal.identity_scope enable row level security;
alter table mushavo_internal.account_policy enable row level security;
revoke all on mushavo_internal.identity_scope,mushavo_internal.account_policy
  from public,anon,authenticated,service_role,supabase_auth_admin;
insert into mushavo_internal.account_policy default values;

-- Durable binding survives temporary removal of the public.users access grant.
-- Include previously revoked customers, never recreate grants here.
lock table public.users,public.workspaces,public.members in share row exclusive mode;
insert into mushavo_internal.identity_scope(user_id,account_type)
 select id,'legacy' from (
   select user_id id from public.users union select owner_id from public.workspaces where owner_id is not null
   union select user_id from public.members
 ) identities;
create index if not exists account_member_by_user on public.members(user_id,workspace_id);

create function mushavo_internal.separated() returns boolean
language sql stable security invoker set search_path='' as $$
 select coalesce((select separated from mushavo_internal.account_policy where singleton),true)
$$;
revoke all on function mushavo_internal.separated() from public,anon,authenticated,service_role;

-- Only trusted Auth app metadata can request an explicit type. User metadata,
-- signup price, email domain and JWT claims never confer a workspace or role.
create function mushavo_internal.bind_account() returns trigger
language plpgsql security definer set search_path='' as $$
declare requested text; actual text; strict_mode boolean; only_staff boolean;
begin
  select separated into strict strict_mode from mushavo_internal.account_policy where singleton for share;
  perform from auth.users where id=new.user_id for no key update;
  select a.raw_app_meta_data->>'account_type',coalesce(a.raw_app_meta_data->'staff_only'='true'::jsonb,false)
    into strict requested,only_staff from auth.users a where id=new.user_id;
  select account_type into actual from mushavo_internal.identity_scope where user_id=new.user_id;
  if actual is null then
    if requested is not null and requested not in ('personal','business') then
      raise invalid_parameter_value using message='Invalid account type.';
    end if;
    actual:=coalesce(requested,case when strict_mode then 'personal' else 'legacy' end);
    insert into mushavo_internal.identity_scope(user_id,account_type) values(new.user_id,actual);
  end if;
  if (strict_mode or actual<>'legacy') and (only_staff or exists(
      select from public.staff where user_id=new.user_id)) then
    raise insufficient_privilege using message='Use a separate customer sign-in.';
  end if;
  return new;
end $$;
revoke all on function mushavo_internal.bind_account() from public,anon,authenticated,service_role;
create trigger bind_account before insert on public.users
 for each row execute function mushavo_internal.bind_account();

-- New staff paths stay separate. Existing combined staff retain their explicit
-- assignment until reviewed. No staff privilege is inferred from a company role.
create function mushavo_internal.staff_boundary() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if tg_op='UPDATE' and new.user_id=old.user_id then return new; end if;
  perform from auth.users where id=new.user_id for no key update;
  if exists(select from mushavo_internal.identity_scope
     where user_id=new.user_id and (account_type<>'legacy' or mushavo_internal.separated())) then
    raise insufficient_privilege using message='Use a separate staff sign-in.';
  end if;
  return new;
end $$;
revoke all on function mushavo_internal.staff_boundary() from public,anon,authenticated,service_role;
create trigger staff_boundary before insert or update of user_id on public.staff
 for each row execute function mushavo_internal.staff_boundary();

-- Preserve currency handling in the existing customer workspace trigger.
create or replace function mushavo_internal.provision_customer_workspace()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  metadata jsonb;
  home_currency text;
begin
  -- Read the binding in the trigger body. An AFTER trigger WHEN expression
  -- can still see the snapshot preceding the BEFORE trigger's binding.
  if (select account_type from mushavo_internal.identity_scope where user_id=new.user_id)='business' then
    return new;
  end if;
  select raw_user_meta_data into strict metadata from auth.users where id = new.user_id;
  home_currency := metadata->>'currency';
  if public.currency_scale(home_currency) is null then home_currency := 'USD'; end if;
  insert into public.workspaces(owner_id,name,currency,additional_currencies)
    select new.user_id, 'Personal workspace', home_currency, array(
      select distinct code
        from jsonb_array_elements_text(case when jsonb_typeof(metadata->'currencies') = 'array'
          then metadata->'currencies' else '[]'::jsonb end) as chosen(code)
        where code <> home_currency and public.currency_scale(code) is not null order by code
    )
    on conflict (owner_id,kind) where kind='Personal' do nothing;
  return new;
end;
$$;

-- Do not require a private budget as evidence of Business signup. Preserve
-- original policy versions, confirmation and provider checks from 078/100/109.
do $patch$
declare src text:=pg_get_functiondef('mushavo_internal.record_signup_agreement()'::regprocedure);
 marker text:='and exists(select from public.workspaces w where w.owner_id=u.id and w.kind=''Personal'');';
begin
 if array_length(string_to_array(src,marker),1)<>2 then raise exception 'Review signup agreement function'; end if;
 execute replace(src,marker,$replace$and (exists(select from public.workspaces w where w.owner_id=u.id and w.kind='Personal')
   or exists(select from mushavo_internal.identity_scope a where a.user_id=u.id and a.account_type='business'));$replace$);
end $patch$;

-- Live permissions, self only. Staff including a second-factor challenge cannot
-- be paired with a saved customer identity. No profile or session tokens here.
create function mushavo_internal.account_context() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare subject uuid:=auth.uid(); access jsonb:=public.app_access(); scope text;
begin
  if subject is null then raise insufficient_privilege using message='Sign in again.'; end if;
  if access->>'staff_role' is not null or (access->>'staff_mfa_required')::boolean is true then
    scope:='staff';
  elsif (access->>'customer')::boolean then
    select account_type into scope from mushavo_internal.identity_scope where user_id=subject;
  end if;
  if scope is null then raise insufficient_privilege using message='Account access unavailable.'; end if;
  return jsonb_build_object('user_id',subject,'account_type',scope);
end $$;
create function public.account_context() returns jsonb language sql stable security invoker
 set search_path='' return mushavo_internal.account_context();
revoke all on function mushavo_internal.account_context(), public.account_context() from public,anon,service_role;
grant execute on function mushavo_internal.account_context(), public.account_context() to authenticated;
do $patch$
declare src text:=pg_get_functiondef('public.check_app_request()'::regprocedure);
 marker text:='if endpoint not in(''rpc/app_access'',';
begin
 if array_length(string_to_array(src,marker),1)<>2 then raise exception 'Review request allowlist'; end if;
 src:=replace(src,marker,marker||'''rpc/account_context'',');
 marker:='if endpoint=''rpc/app_access'' then return;';
 if array_length(string_to_array(src,marker),1)<>2 then raise exception 'Review MFA allowlist'; end if;
 execute replace(src,marker,'if endpoint in (''rpc/app_access'',''rpc/account_context'') then return;');
end $patch$;

-- This trigger is the common boundary for invitation acceptance, grants, direct
-- provisioning, account restoration and transfers. The revision write serializes
-- claims even across distinct workspaces and forces a retry on stale snapshots.
create function mushavo_internal.guard_affiliation() returns trigger
language plpgsql security definer set search_path='' as $$
declare subject uuid; space uuid; domain text; scope text; is_owner boolean:=tg_table_name='workspaces';
begin
  if is_owner then
    if tg_op='UPDATE' and old.kind<>new.kind then
      raise insufficient_privilege using message='Workspace type cannot change.';
    end if;
    if new.owner_id is null or (tg_op='UPDATE' and new.owner_id=old.owner_id) then return null; end if;
    subject:=new.owner_id; space:=new.id; domain:=new.kind;
  else
    if tg_op='UPDATE' and (new.workspace_id,new.user_id)=(old.workspace_id,old.user_id) then return null; end if;
    subject:=new.user_id; space:=new.workspace_id;
    select kind into strict domain from public.workspaces where id=space;
  end if;
  update mushavo_internal.identity_scope set revision=revision+1 where user_id=subject returning account_type into scope;
  if (scope is null or scope='legacy') and not mushavo_internal.separated() then return null; end if;
  if scope is null or not exists(select from public.users where user_id=subject) or
    (domain='Personal' and not is_owner) or (domain='Business' and scope<>'business') or
    (domain<>'Business' and scope='business') then
    raise insufficient_privilege using message='Use the appropriate sign-in for this workspace.';
  end if;
  if domain='Business' and (
    exists(select from public.members m join public.workspaces w on w.id=m.workspace_id
       where m.user_id=subject and w.kind='Business' and (is_owner or m.workspace_id<>space))
    or (not is_owner and exists(select from public.workspaces w where w.owner_id=subject and w.kind='Business'))
  ) then
    raise insufficient_privilege using message='This sign-in cannot take another company role.';
  end if;
  return null;
end $$;
revoke all on function mushavo_internal.guard_affiliation() from public,anon,authenticated,service_role;
create trigger account_owner after insert or update of owner_id,kind on public.workspaces
 for each row execute function mushavo_internal.guard_affiliation();
create trigger account_member after insert or update of workspace_id,user_id on public.members
 for each row execute function mushavo_internal.guard_affiliation();

-- Prevent a transfer that would leave the outgoing owner employed by a second
-- company. perform_transfer rechecks the candidates on acceptance.
do $patch$
declare src text:=pg_get_functiondef('mushavo_internal.transfer_candidates(uuid)'::regprocedure);
 marker text:='and mushavo_internal.notice_customer(u.id)';
begin
 if array_length(string_to_array(src,marker),1)<>2 then raise exception 'Review ownership transfer'; end if;
 execute replace(src,marker,marker||$replace$
    and (x.kind<>'Business' or
       (not mushavo_internal.separated() and not exists(select from mushavo_internal.identity_scope
         where user_id in (x.owner_id,u.id) and account_type<>'legacy'))
       or (exists(select from mushavo_internal.identity_scope where user_id=u.id and account_type='business')
          and exists(select from mushavo_internal.identity_scope where user_id=x.owner_id and account_type='business')
          and not exists(select from public.workspaces z where z.kind='Business' and z.owner_id=x.owner_id and z.id<>x.id)))$replace$);
end $patch$;

-- Check intended recipients after both existing recipient-binding triggers.
-- Pending offers reserve places, but only one can become a membership.
create function mushavo_internal.guard_invitation_scope() returns trigger
language plpgsql security definer set search_path='' as $$
declare scope text; domain text;
begin
 if new.recipient_id is null or new.status not in ('Pending','Accepted') then return new; end if;
 select account_type into scope from mushavo_internal.identity_scope where user_id=new.recipient_id;
 if (scope is null or scope='legacy') and not mushavo_internal.separated() then return new; end if;
 select kind into strict domain from public.workspaces where id=new.workspace_id;
 if scope is null or (domain='Business' and (scope<>'business' or
    (new.status='Pending' and (exists(select from public.workspaces where kind='Business' and owner_id=new.recipient_id)
       or exists(select from public.members m join public.workspaces w on w.id=m.workspace_id
              where w.kind='Business' and m.user_id=new.recipient_id and w.id<>new.workspace_id)))))
    or (domain<>'Business' and scope='business') then
    raise insufficient_privilege using message='Invitation unavailable for this sign-in.';
 end if;
 return new;
end $$;
revoke all on function mushavo_internal.guard_invitation_scope() from public,anon,authenticated,service_role;
create trigger z_account_invitation before insert or update of recipient_id,workspace_id,status on public.invites
 for each row execute function mushavo_internal.guard_invitation_scope();

-- A pending invitation may precede a verified signup. Resolve it only after
-- trusted account binding. A Personal signup must not block or join a company.
create function mushavo_internal.bind_pending_company(subject uuid, address text) returns void
language plpgsql security invoker set search_path='' as $$
declare scope text;
begin
 select account_type into scope from mushavo_internal.identity_scope where user_id=subject;
 if scope is null then return; end if;
 if scope='personal' or (scope='legacy' and mushavo_internal.separated()) or
     (scope='business' and (exists(select from public.workspaces where owner_id=subject and kind='Business')
       or exists(select from public.members m join public.workspaces w on w.id=m.workspace_id where m.user_id=subject and w.kind='Business'))) then
   -- In particular, an unconfirmed sign-up cannot cancel someone else's
   -- outstanding invitation. The owner can cancel or replace the offer.
   return;
 else
   update public.invites set recipient_id=subject where recipient_id is null and status='Pending'
     and not family_invitation and lower(email)=lower(address);
 end if;
end $$;
revoke all on function mushavo_internal.bind_pending_company(uuid,text) from public,anon,authenticated,service_role;
create or replace function mushavo_internal.bind_company_invites() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if tg_table_name='users' and tg_table_schema='auth' then
   perform mushavo_internal.bind_pending_company(new.id,new.email);
 else
   perform mushavo_internal.bind_pending_company(new.user_id,(select email from auth.users where id=new.user_id));
 end if;
 return new;
end $$;
create trigger bound_profile_invites after insert on public.users for each row
 execute function mushavo_internal.bind_company_invites();

-- Reject cross-domain commercial writes before opening an order. The existing
-- owner, currency, term, seat and duplicate checks still run. Preserve receipts.
create function mushavo_internal.guard_order_scope() returns trigger
language plpgsql security definer set search_path='' as $$
declare subject uuid; source_id uuid; scope text;
begin
 if tg_table_name='browser_checkouts' then subject:=new.buyer; source_id:=new.workspace_id;
 elsif tg_table_name='payment_instruction_requests' then subject:=new.owner_id;source_id:=new.workspace_id;
 else subject:=new.user_id; source_id:=coalesce(new.source_workspace_id,new.workspace_id);
 end if;
 select account_type into scope from mushavo_internal.identity_scope where user_id=subject;
 if (scope is null or scope='legacy') and not mushavo_internal.separated() then return new; end if;
 if scope is null or ((scope='business')<>(new.plan='Business') and scope<>'legacy')
    or (scope='legacy' and new.plan='Business' and not exists(
       select from public.workspaces w where w.id=source_id and w.owner_id=subject and w.kind='Business'))
    or (source_id is not null and not exists(select from public.workspaces w where w.id=source_id
       and w.owner_id=subject and (w.kind='Business')=(new.plan='Business'))) then
    raise insufficient_privilege using message='Choose the correct account for this subscription.';
 end if;
 return new;
end $$;
revoke all on function mushavo_internal.guard_order_scope() from public,anon,authenticated,service_role;
create trigger account_checkout before insert on mushavo_internal.browser_checkouts
 for each row execute function mushavo_internal.guard_order_scope();
create trigger account_invoice before insert on public.invoices
 for each row execute function mushavo_internal.guard_order_scope();
create trigger account_instructions before insert on mushavo_internal.payment_instruction_requests
 for each row execute function mushavo_internal.guard_order_scope();

-- Unbound fallback must never disclose invitations to an incompatible account.
-- Only clear other unbound pending mail on verified account deletion.
do $patch$
declare src text; marker text;
begin
 src:=pg_get_functiondef('public.family_notifications()'::regprocedure);
 marker:='where w.kind=''Business'' and i.status=''Pending''';
 if array_length(string_to_array(src,marker),1)<>2 then raise exception 'Review inbox'; end if;
 execute replace(src,marker,marker||$replace$ and exists(select from mushavo_internal.identity_scope a
   where a.user_id=auth.uid() and (a.account_type='business' or
     (a.account_type='legacy' and not mushavo_internal.separated())))$replace$);
 src:=pg_get_functiondef('public.closure_work()'::regprocedure);
 marker:='delete from public.invites where recipient_id=subject or lower(email)=address;';
 if array_length(string_to_array(src,marker),1)<>2 then raise exception 'Review closure invite cleanup'; end if;
 execute replace(src,marker,$replace$delete from public.invites where recipient_id=subject or
 (recipient_id is null and status='Pending' and lower(email)=address);$replace$);
end $patch$;

-- Operator-only cutover. Not invoked by migration. Keep mixed sign-ins and all
-- existing history intact. Never guess ownership or discard pending work.
create function mushavo_internal.activate_account_separation() returns void
language plpgsql security invoker set search_path='' as $$
begin
 lock table public.users,public.workspaces,public.members,public.staff,public.invites,public.invoices,
   mushavo_internal.browser_checkouts,mushavo_internal.payment_instruction_requests,
   mushavo_internal.closures,mushavo_internal.identity_scope in share row exclusive mode;
 if mushavo_internal.separated() then return; end if;
 if exists(select from public.invites where status='Pending' and not family_invitation)
   or exists(select from public.invoices where plan='Business' and status in ('Awaiting payment','In review'))
   or exists(select from mushavo_internal.browser_checkouts where plan='Business' and expires_at>now())
   or exists(select from mushavo_internal.payment_instruction_requests where plan='Business' and closed_at is null)
   or exists(select from mushavo_internal.account_deletion_requests where status='Pending review')
   or exists(select from mushavo_internal.staff_grant_reviews where applied_at is null and expires_at>now())
   or exists(select from mushavo_internal.closures where status in
     ('Pending verification','Awaiting acceptance','Scheduled','Processing','Needs confirmation')) then
   raise sqlstate 'PT409' using message='Review outstanding invitations, payments or account changes first.';
 end if;
 if exists(select from public.members m join public.workspaces w on w.id=m.workspace_id
       where w.kind='Business' group by m.user_id having count(*)>1 or
       exists(select from public.workspaces b where b.kind='Business' and b.owner_id=m.user_id)) then
   raise sqlstate 'PT409' using message='Review overlapping company memberships first.';
 end if;
 update mushavo_internal.identity_scope a set account_type='personal' where account_type='legacy'
   and not exists(select from public.workspaces w where w.kind='Business' and w.owner_id=a.user_id)
   and not exists(select from public.members m join public.workspaces w on w.id=m.workspace_id
                    where m.user_id=a.user_id and w.kind='Business')
   and not exists(select from public.invoices i where i.user_id=a.user_id and i.plan='Business')
   and not exists(select from public.staff where user_id=a.user_id);
 update mushavo_internal.account_policy set separated=true where singleton;
end $$;
revoke all on function mushavo_internal.activate_account_separation()
 from public,anon,authenticated,service_role,supabase_auth_admin;
notify pgrst,'reload schema';
commit;

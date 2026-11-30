-- Family relationships are display roles. The existing members table remains the access list.
alter table public.members
  add column joined_at timestamptz,
  add column relationship_role text not null default 'Adult'
    check (relationship_role in ('Adult','Child','Teen','Other'));
alter table public.invites
  add column created_at timestamptz,
  add column relationship_role text not null default 'Adult'
    check (relationship_role in ('Adult','Child','Teen','Other')),
  add column family_invitation boolean not null default false,
  add column recipient_id uuid references auth.users(id) on delete set null;
-- Earlier releases did not record when invitations or memberships were created.
alter table public.members alter column joined_at set default now();
alter table public.invites alter column created_at set default now();
update public.invites i set family_invitation=true from public.workspaces w where w.id=i.workspace_id and w.kind='Family';
update public.invites i set recipient_id=u.id from auth.users u, public.workspaces w
  where w.id=i.workspace_id and w.kind='Family' and lower(i.email)=lower(u.email);
create index family_received_invites on public.invites(recipient_id,created_at desc) where recipient_id is not null;
create index family_sent_invites on public.invites(workspace_id,created_at desc);
create index family_assignments on public.bills(workspace_id,responsible) where not paused;
alter table public.users add column family_workspace_allowance integer not null default 0 check(family_workspace_allowance>=0);
grant update(family_workspace_allowance) on public.users to service_role;
alter table public.workspaces add column monthly_expected_payments numeric not null default 0
  check(monthly_expected_payments between 0 and 99999999999999.99 and monthly_expected_payments=trunc(monthly_expected_payments,2));
create table mushavo_internal.removed_family_members(
  workspace_id uuid not null references public.workspaces on delete cascade,
  user_id uuid not null,
  display_name text not null, email text, phone text, colour text,
  relationship_role text not null, joined_at timestamptz, removed_at timestamptz not null default now(),
  primary key(workspace_id,user_id)
);
create table mushavo_internal.family_receipt_cleanup(
  owner_id uuid not null references auth.users on delete cascade,
  path text primary key
);
create index family_cleanup_owner on mushavo_internal.family_receipt_cleanup(owner_id);
alter table mushavo_internal.family_receipt_cleanup enable row level security;
alter table mushavo_internal.removed_family_members enable row level security;
revoke all on mushavo_internal.family_receipt_cleanup,mushavo_internal.removed_family_members from public,anon,authenticated;

create function mushavo_internal.family_writable(p_workspace uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select exists(select 1 from public.workspaces where id=p_workspace and kind='Family' and not suspended and paid_through>now());
$$;
revoke all on function mushavo_internal.family_writable(uuid) from public,anon,authenticated;

create function mushavo_internal.family_recipient() returns trigger language plpgsql security definer set search_path='' as $$
begin
  if exists(select 1 from public.workspaces where id=new.workspace_id and kind='Family') then
    new.family_invitation:=true;
    if not mushavo_internal.family_writable(new.workspace_id) then raise exception 'Member management is locked'; end if;
    select u.id into new.recipient_id from auth.users u join public.users c on c.user_id=u.id where lower(u.email)=lower(trim(new.email));
    if new.recipient_id is null then raise exception 'Family invitations require a registered email'; end if;
    new.email:=lower(trim(new.email));
  end if;
  return new;
end$$;
revoke all on function mushavo_internal.family_recipient() from public,anon,authenticated;
create trigger family_recipient before insert on public.invites for each row execute function mushavo_internal.family_recipient();
drop policy invited on public.invites;
create policy invited on public.invites for select to authenticated using (
  public.member_role(workspace_id)='Owner' or recipient_id=(select auth.uid())
  or (not family_invitation and lower(email)=lower(auth.jwt()->>'email'))
);
create function public.family_invite(p_workspace uuid,p_id uuid,p_email text,p_role text) returns void
language plpgsql security definer set search_path='' as $$
declare w public.workspaces;
begin
  select * into strict w from public.workspaces where id=p_workspace and owner_id=auth.uid() and kind='Family' and exists(select 1 from public.users where user_id=auth.uid()) for update;
  if not mushavo_internal.family_writable(w.id) then raise exception 'Member management is locked'; end if;
  if p_role is null or p_role not in ('Adult','Child','Teen','Other') then raise exception 'Choose a relationship role'; end if;
  if exists(select 1 from public.invites where id=p_id and workspace_id=w.id and email=lower(trim(p_email)) and relationship_role=p_role) then return; end if;
  insert into public.invites(id,workspace_id,email,role,relationship_role) values(p_id,w.id,lower(trim(p_email)),'Member',p_role);
end$$;

create or replace function public.accept_invite(p_id uuid) returns void language plpgsql security definer set search_path='' as $$
declare i public.invites; w public.workspaces;
begin
  if not exists(select 1 from public.users where user_id=auth.uid()) then raise exception 'Customer access required'; end if;
  select w0.* into strict w from public.invites i0 join public.workspaces w0 on w0.id=i0.workspace_id where i0.id=p_id and
    (i0.recipient_id=auth.uid() or (w0.kind='Business' and i0.recipient_id is null and
      lower(i0.email)=(select lower(u.email) from auth.users u where u.id=auth.uid()))) for update of w0;
  select * into strict i from public.invites where id=p_id for update;
  if i.status='Accepted' then return; end if;
  if i.status<>'Pending' then raise exception 'Invitation unavailable'; end if;
  if not mushavo_internal.workspace_writable(w.id) then raise exception 'This workspace is unavailable'; end if;
  if mushavo_internal.used_workspace_seats(w.id)>least(mushavo_internal.effective_workspace_seats(w.id),coalesce(w.next_seats,100)) then
    raise exception 'This workspace has reached its reserved place limit';
  end if;
  insert into public.members(workspace_id,user_id,role,relationship_role) values(w.id,auth.uid(),i.role,i.relationship_role) on conflict do nothing;
  delete from mushavo_internal.removed_family_members where workspace_id=w.id and user_id=auth.uid();
  update public.invites set status='Accepted',recipient_id=auth.uid() where id=p_id;
end$$;

create or replace function public.manage_invite(p_id uuid,p_status text) returns void language plpgsql security definer set search_path='' as $$
declare i public.invites;
begin
  if not exists(select 1 from public.users where user_id=auth.uid()) then raise exception 'Customer access required'; end if;
  select i0.* into strict i from public.invites i0 join public.workspaces w on w.id=i0.workspace_id where i0.id=p_id and
    ((p_status='Cancelled' and public.member_role(w.id)='Owner' and (w.kind<>'Family' or mushavo_internal.family_writable(w.id)))
      or (p_status='Declined' and (i0.recipient_id=auth.uid() or (w.kind='Business' and i0.recipient_id is null and
        lower(i0.email)=(select lower(u.email) from auth.users u where u.id=auth.uid())))))
    for update of i0;
  if i.status=p_status then return; end if;
  if i.status<>'Pending' then raise exception 'Invitation unavailable'; end if;
  update public.invites set status=p_status where id=p_id;
end$$;

create or replace function public.remove_member(p_workspace uuid,p_member uuid) returns void language plpgsql security definer set search_path='' as $$
declare w public.workspaces; m public.members;
begin
  select * into strict w from public.workspaces where id=p_workspace and owner_id=auth.uid() for update;
  if public.member_role(w.id) is distinct from 'Owner' or p_member=w.owner_id then raise exception 'Owner access required'; end if;
  if w.kind='Family' then
    if not mushavo_internal.family_writable(w.id) then raise exception 'Member management is locked'; end if;
    delete from public.members where workspace_id=w.id and user_id=p_member returning * into m;
    if found then
      insert into mushavo_internal.removed_family_members(workspace_id,user_id,relationship_role,joined_at,display_name,email,phone,colour)
      select w.id,m.user_id,m.relationship_role,m.joined_at,
        coalesce(nullif(trim(u.raw_user_meta_data->>'full_name'),''),nullif(trim(u.raw_user_meta_data->>'name'),''),u.email,'Family member'),
        u.email,coalesce(nullif(u.phone,''),u.raw_user_meta_data->>'phone'),coalesce(u.raw_user_meta_data->>'colour',u.raw_user_meta_data->>'color')
      from auth.users u where u.id=m.user_id
      on conflict(workspace_id,user_id) do update set relationship_role=excluded.relationship_role,joined_at=excluded.joined_at,
        removed_at=now(),display_name=excluded.display_name,email=excluded.email,phone=excluded.phone,colour=excluded.colour;
    end if;
  else
    delete from public.members where workspace_id=w.id and user_id=p_member;
  end if;
end$$;

-- Stable identities keep recipients' old invitations private when an email address changes hands.
create function mushavo_internal.family_invitations(p_owner_workspace uuid,p_pending_only boolean) returns jsonb
language sql stable security definer set search_path='' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id',i.id,'workspace_id',w.id,'workspace_name',w.name,'email',i.email,
    'role',i.relationship_role,'incoming',i.recipient_id=auth.uid(),'status',i.status,'created_at',i.created_at,
    'can_cancel',w.owner_id=auth.uid() and w.id=p_owner_workspace and mushavo_internal.family_writable(w.id),
    'can_accept',mushavo_internal.family_writable(w.id)
  ) order by i.created_at desc nulls last,i.id desc),'[]'::jsonb)
  from public.invites i join public.workspaces w on w.id=i.workspace_id
  where exists(select 1 from public.users where user_id=auth.uid()) and w.kind='Family' and ((i.recipient_id=auth.uid()) or (w.id=p_owner_workspace and w.owner_id=auth.uid()))
    and (not p_pending_only or i.status='Pending');
$$;
revoke all on function mushavo_internal.family_invitations(uuid,boolean) from public,anon,authenticated;

create function public.family_notifications() returns jsonb
language sql stable security definer set search_path='' as $$
  select mushavo_internal.family_invitations(null,true);
$$;

create function public.family_hub(p_workspace uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  w public.workspaces; owns boolean; editable boolean; active_count int:=0; pending_count int:=0;
  place_count int:=0; owned int; allowance int; subscribed boolean; total int:=0; people jsonb:='[]'::jsonb;
begin
  select * into strict w from public.workspaces x where x.id=p_workspace and exists(select 1 from public.users where user_id=auth.uid()) and x.kind in ('Family','Personal')
    and (x.owner_id=auth.uid() or (x.kind='Family' and exists(select 1 from public.members m where m.workspace_id=x.id and m.user_id=auth.uid())));
  owns:=w.kind='Family' and w.owner_id=auth.uid();
  editable:=owns and mushavo_internal.family_writable(w.id);
  select count(*),coalesce(bool_or(not suspended and paid_through>now()),false) into owned,subscribed
    from public.workspaces where owner_id=auth.uid() and kind='Family';
  select greatest(owned,coalesce((select family_workspace_allowance from public.users where user_id=auth.uid()),0)) into allowance;
  if w.kind='Family' then
    select 1+count(*) into active_count from public.members where workspace_id=w.id;
    select count(*) into pending_count from public.invites where workspace_id=w.id and status='Pending';
    place_count:=mushavo_internal.effective_workspace_seats(w.id);
    select count(*) into total from public.bills where workspace_id=w.id and not paused;
    with active_rows as (
      select w.owner_id id,'Owner'::text role,'-infinity'::timestamptz joined_at
      union all select user_id,relationship_role,joined_at from public.members where workspace_id=w.id
    ), roster_rows as (
      select r.id,r.role,r.joined_at,'Active'::text status,
        coalesce(nullif(trim(u.raw_user_meta_data->>'full_name'),''),nullif(trim(u.raw_user_meta_data->>'name'),''),u.email,'Family member') display_name,
        u.email,coalesce(nullif(u.phone,''),u.raw_user_meta_data->>'phone') phone,coalesce(u.raw_user_meta_data->>'colour',u.raw_user_meta_data->>'color') colour
      from active_rows r join auth.users u on u.id=r.id
      union all select user_id,relationship_role,joined_at,'Removed',display_name,email,phone,colour
        from mushavo_internal.removed_family_members where workspace_id=w.id
    ), workload as (
      select responsible,count(*) assigned from public.bills where workspace_id=w.id and not paused group by responsible
    )
    select coalesce(jsonb_agg(jsonb_build_object('id',r.id,'role',r.role,'status',r.status,'name',r.display_name,
        'email',r.email,'phone',r.phone,'colour',r.colour,'assigned',coalesce(a.assigned,0)
      ) order by (r.role='Owner') desc,r.joined_at nulls first,r.id),'[]'::jsonb) into people
    from roster_rows r left join workload a on a.responsible=r.id;
  end if;
  return jsonb_build_object('owner',owns,'editable',editable,'owned',owned,'limit',allowance,'subscribed',subscribed,
    'can_create',subscribed and owned<allowance,'paid',place_count,'active',active_count,'pending',pending_count,
    'available',greatest(0,place_count-active_count-pending_count),'payments',total,
    'started',case when w.next_seats_at<=now() then w.next_seats_at else w.term_started_at end,'paid_through',w.paid_through,
    'pending_seats',owns and exists(select 1 from public.invoices where workspace_id=w.id and purchase_type in('seats','renew') and status='In review'),
    'pending_new',exists(select 1 from public.invoices where user_id=auth.uid() and plan='Family' and purchase_type='new' and status='In review'),
    'people',people,'invitations',mushavo_internal.family_invitations(case when owns then w.id end,false),
    'pending_cleanup',exists(select 1 from mushavo_internal.family_receipt_cleanup where owner_id=auth.uid()));
end$$;

create function public.family_create(p_id uuid,p_name text,p_expected numeric,p_currency text) returns uuid
language plpgsql security definer set search_path='' as $$
declare allowance int; source public.workspaces; places int; existing public.workspaces;
begin
  select family_workspace_allowance into strict allowance from public.users where user_id=auth.uid() for update;
  select * into existing from public.workspaces where id=p_id and owner_id=auth.uid() and kind='Family';
  if found and existing.name=trim(p_name) and existing.monthly_expected_payments=p_expected and existing.currency=p_currency then return existing.id; end if;
  if p_name is null or length(trim(p_name)) not between 1 and 100 then raise exception 'Enter a family name of 1 to 100 characters'; end if;
  if p_expected is null or p_expected not between 0 and 99999999999999.99 or trunc(p_expected,2)<>p_expected then raise exception 'Enter a nonnegative amount with up to two decimal places'; end if;
  if public.currency_scale(p_currency) is null then raise exception 'Choose a supported currency'; end if;
  if (select count(*) from public.workspaces where owner_id=auth.uid() and kind='Family')>=allowance then raise exception 'Family limit reached'; end if;
  select * into source from public.workspaces where owner_id=auth.uid() and kind='Family' and not suspended and paid_through>now()
    order by paid_through desc,id limit 1 for share;
  if not found then raise exception 'Active subscription required'; end if;
  select coalesce((select included_seats from public.prices where plan='Family' and cycle=source.billing_cycle and currency=source.billing_currency and active),
    (select included_seats from public.billing_catalog where plan='Family'),5) into places;
  insert into public.workspaces(id,owner_id,name,kind,currency,plan,seats,term_started_at,paid_through,billing_cycle,billing_currency,monthly_expected_payments)
    values(p_id,auth.uid(),trim(p_name),'Family',p_currency,'Family',coalesce(places,5),now(),source.paid_through,source.billing_cycle,source.billing_currency,p_expected);
  return p_id;
end$$;

create function public.family_rename(p_workspace uuid,p_name text) returns void language plpgsql security definer set search_path='' as $$
begin
  if p_name is null or length(trim(p_name)) not between 1 and 100 then raise exception 'Enter a family name of 1 to 100 characters'; end if;
  update public.workspaces set name=trim(p_name) where id=p_workspace and owner_id=auth.uid() and kind='Family' and not suspended and paid_through>now() and exists(select 1 from public.users where user_id=auth.uid());
  if not found then raise exception 'Member management is locked'; end if;
end$$;

-- Private receipts are removed via the Storage service after the relational transaction commits.
-- The queue includes uploaded but not yet attached files. A failed Storage request can be retried.
create function public.family_cleanup_permitted(p_path text) returns boolean language sql stable security definer set search_path='' as $$
  select exists(select 1 from mushavo_internal.family_receipt_cleanup where owner_id=auth.uid() and path=p_path);
$$;
create policy family_cleanup_read on storage.objects for select to authenticated using (
  bucket_id='payment-proofs' and public.family_cleanup_permitted(name)
);
create policy family_cleanup_delete on storage.objects for delete to authenticated using (
  bucket_id='payment-proofs' and public.family_cleanup_permitted(name)
);
create function public.family_cleanup_paths() returns jsonb language plpgsql security definer set search_path='' as $$
begin
  delete from mushavo_internal.family_receipt_cleanup c where c.owner_id=auth.uid()
    and not exists(select 1 from storage.objects o where o.bucket_id='payment-proofs' and o.name=c.path);
  return (select coalesce(jsonb_agg(chunk.path),'[]'::jsonb) from
    (select path from mushavo_internal.family_receipt_cleanup where owner_id=auth.uid() order by path limit 100) chunk);
end$$;

create function public.family_delete(p_workspace uuid,p_name text) returns void language plpgsql security definer set search_path='' as $$
declare w public.workspaces;
begin
  select * into strict w from public.workspaces where id=p_workspace and kind='Family' and owner_id=auth.uid() and exists(select 1 from public.users where user_id=auth.uid()) for update;
  if not mushavo_internal.family_writable(w.id) then raise exception 'Member management is locked'; end if;
  if p_name is distinct from w.name then raise exception 'The family name changed. Review the family and confirm again'; end if;
  insert into mushavo_internal.family_receipt_cleanup(owner_id,path)
    select auth.uid(),o.name from public.bills b join public.payments p on p.bill_id=b.id
    join storage.objects o on o.bucket_id='payment-proofs' and split_part(o.name,'/',1)=p.id::text
    where b.workspace_id=w.id on conflict(path) do nothing;
  delete from public.ticket_messages where ticket_id in(select id from public.tickets where workspace_id=w.id);
  delete from public.tickets where workspace_id=w.id;
  delete from public.movements where workspace_id=w.id;
  delete from public.accounts where workspace_id=w.id;
  delete from public.requests where workspace_id=w.id;
  delete from public.budgets where workspace_id=w.id;
  delete from public.payments where bill_id in(select id from public.bills where workspace_id=w.id);
  delete from public.bills where workspace_id=w.id;
  delete from public.invites where workspace_id=w.id;
  delete from public.members where workspace_id=w.id;
  delete from public.workspaces where id=w.id;
end$$;

revoke all on function public.family_hub(uuid),public.family_notifications(),public.family_invite(uuid,uuid,text,text),
  public.family_create(uuid,text,numeric,text),public.family_rename(uuid,text),public.family_delete(uuid,text),
  public.family_cleanup_permitted(text),public.family_cleanup_paths() from public,anon,authenticated;
grant execute on function public.family_hub(uuid),public.family_notifications(),public.family_invite(uuid,uuid,text,text),
  public.family_create(uuid,text,numeric,text),public.family_rename(uuid,text),public.family_delete(uuid,text),
  public.family_cleanup_permitted(text),public.family_cleanup_paths() to authenticated;


-- Staff can inspect the current allowance before granting or reducing future creation capacity.
-- The account lock is also taken during creation, so a simultaneous grant change takes effect atomically.
create function public.staff_family_allowance(p_user_id uuid,p_limit integer default null) returns jsonb
language plpgsql security definer set search_path='' as $$
declare allowed integer; owned integer; address text;
begin
  if not exists(select 1 from public.staff where user_id=auth.uid() and role='Super Admin') then
    raise insufficient_privilege using message='Super Admin access required.';
  end if;
  select c.family_workspace_allowance,u.email into strict allowed,address
    from public.users c join auth.users u on u.id=c.user_id where c.user_id=p_user_id for update of c;
  if p_limit is not null then
    if p_limit<0 then raise exception 'Enter a nonnegative family ownership allowance'; end if;
    update public.users set family_workspace_allowance=p_limit where user_id=p_user_id;
    allowed:=p_limit;
  end if;
  select count(*) into owned from public.workspaces where owner_id=p_user_id and kind='Family';
  return jsonb_build_object('user_id',p_user_id,'email',address,'allowance',allowed,'owned',owned,'limit',greatest(allowed,owned));
end$$;
revoke all on function public.staff_family_allowance(uuid,integer) from public,anon,authenticated;
grant execute on function public.staff_family_allowance(uuid,integer) to authenticated;


-- Display-only relationship and avatar fields for active Personal/Family dashboard records.
create function public.command_roster(p_workspace uuid) returns table(id uuid,name text,role text,relationship text,colour text)
language sql stable security definer set search_path='' as $$
  with permitted as (
    select w.* from public.workspaces w where w.id=p_workspace and w.kind in ('Personal','Family') and public.member_role(w.id) is not null
  ), people as (
    select w.owner_id uid,'Owner'::text access_role,'Owner'::text family_role from permitted w
    union all select m.user_id,m.role,m.relationship_role from permitted w join public.members m on m.workspace_id=w.id
  )
  select u.id,coalesce(nullif(trim(u.raw_user_meta_data->>'full_name'),''),nullif(trim(u.raw_user_meta_data->>'name'),''),u.email,'Member'),
    p.access_role,p.family_role,coalesce(u.raw_user_meta_data->>'colour',u.raw_user_meta_data->>'color')
    from people p join auth.users u on u.id=p.uid order by (p.access_role='Owner') desc,u.id;
$$;
revoke all on function public.command_roster(uuid) from public,anon,authenticated;
grant execute on function public.command_roster(uuid) to authenticated;

-- Invitation recipients prove control of their own mailbox for this Auth session.
create table mushavo_internal.invitation_mailboxes (
  session_id uuid primary key references auth.sessions(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  email text not null
);
create index invitation_mailboxes_user on mushavo_internal.invitation_mailboxes(user_id);
create table mushavo_internal.mailbox_changes (
  user_id uuid primary key references auth.users(id) on delete cascade,
  changed_at timestamptz not null
);
revoke all on mushavo_internal.invitation_mailboxes,mushavo_internal.mailbox_changes from public,anon,authenticated;
alter table mushavo_internal.invitation_mailboxes enable row level security;
alter table mushavo_internal.mailbox_changes enable row level security;

create function mushavo_internal.invalidate_invitation_mailbox() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  delete from mushavo_internal.invitation_mailboxes where user_id=new.id;
  -- Links issued to the former address must not create proof for its replacement.
  delete from auth.flow_state where user_id=new.id and authentication_method='magiclink' and provider_type='magiclink';
  insert into mushavo_internal.mailbox_changes(user_id,changed_at) values(new.id,clock_timestamp())
    on conflict(user_id) do update set changed_at=excluded.changed_at;
  return new;
end$$;
revoke all on function mushavo_internal.invalidate_invitation_mailbox() from public,anon,authenticated;
create trigger reset_invitation_mailbox after update of email on auth.users
for each row when (lower(old.email) is distinct from lower(new.email))
execute function mushavo_internal.invalidate_invitation_mailbox();

create function public.invitation_mailbox_verified() returns boolean
language sql stable security definer set search_path='' as $$
  select exists(select from mushavo_internal.invitation_mailboxes v
    join auth.users u on u.id=v.user_id and lower(u.email)=v.email
    where v.user_id=auth.uid() and v.session_id=(auth.jwt()->>'session_id')::uuid
      and v.email=lower(auth.jwt()->>'email'))
$$;

-- PKCE exchange for an email magic link has its own AMR. Generic 'otp' also
-- covers phone sign-in. Autoconfirm, password and user-editable metadata prove no mailbox.
create function public.verify_invitation_mailbox() returns boolean
language plpgsql security definer set search_path='' as $$
declare claims jsonb:=auth.jwt(); sid uuid:=(claims->>'session_id')::uuid; address text;
begin
  select lower(u.email) into address from auth.users u
    join auth.sessions s on s.user_id=u.id and s.id=sid
    left join mushavo_internal.mailbox_changes c on c.user_id=u.id
    where u.id=auth.uid() and exists(select from public.users where user_id=u.id)
      and lower(u.email)=lower(claims->>'email') and nullif(u.email,'') is not null
      and s.created_at>coalesce(c.changed_at,'-infinity'::timestamptz)
      and exists(select from jsonb_array_elements(claims->'amr') method
        where method->>'method'='magiclink' and (method->>'timestamp')::bigint between
          extract(epoch from now()-interval '10 minutes') and extract(epoch from now()+interval '30 seconds'))
    for share of u;
  if address is null then raise insufficient_privilege using message='Open a new verification link sent to your email.'; end if;
  insert into mushavo_internal.invitation_mailboxes(session_id,user_id,email) values(sid,auth.uid(),address)
    on conflict(session_id) do nothing;
  return true;
end$$;
revoke all on function public.invitation_mailbox_verified(),public.verify_invitation_mailbox() from public,anon;
grant execute on function public.invitation_mailbox_verified(),public.verify_invitation_mailbox() to authenticated;

-- A separate password session must not inherit a shared membership when the mailbox holder joins.
-- Directly provisioned memberships keep their existing access. No membership is removed.
alter table public.members add column invitation_membership boolean not null default false;
update public.members m set invitation_membership=true where exists(select from public.invites i
  where i.workspace_id=m.workspace_id and i.status='Accepted' and (i.recipient_id=m.user_id or
    (i.recipient_id is null and lower(i.email)=(select lower(u.email) from auth.users u where u.id=m.user_id))));
alter policy own on public.members using(user_id=auth.uid() and
  (not invitation_membership or (select public.invitation_mailbox_verified())));
alter policy invited on public.invites using(exists(select from public.users where user_id=auth.uid()) and
  (public.member_role(workspace_id)='Owner' or (recipient_id=auth.uid() and
    lower(email)=lower(auth.jwt()->>'email') and (select public.invitation_mailbox_verified()))));

create or replace function public.member_role(w uuid)
returns text language sql stable security definer set search_path='' as $$
  select case when r.role is null then null when x.suspended or (x.kind<>'Personal' and (x.paid_through is null or x.paid_through<=now())) then 'Viewer' else r.role end
  from public.workspaces x cross join lateral (select case when x.owner_id=auth.uid() then 'Owner'
    else (select m.role from public.members m where m.workspace_id=w and m.user_id=auth.uid() and (not m.invitation_membership or (select public.invitation_mailbox_verified()))) end as role) r
  where x.id=w and exists(select from public.users where user_id=auth.uid())
$$;

create or replace function public.accept_invite(p_id uuid) returns void language plpgsql security definer set search_path='' as $$
declare i public.invites; w public.workspaces;
begin
  if not exists(select 1 from public.users where user_id=auth.uid()) then raise exception 'Customer access required'; end if;
  select w0.* into strict w from public.invites i0 join public.workspaces w0 on w0.id=i0.workspace_id where i0.id=p_id and
    ((i0.recipient_id=auth.uid() or (w0.kind='Business' and i0.recipient_id is null)) and
      lower(i0.email)=lower(auth.jwt()->>'email') and (select public.invitation_mailbox_verified())) for update of w0;
  select * into strict i from public.invites where id=p_id for update;
  if i.status='Accepted' then return; end if;
  if i.status<>'Pending' then raise exception 'Invitation unavailable'; end if;
  if not mushavo_internal.workspace_writable(w.id) then raise exception 'This workspace is unavailable'; end if;
  if mushavo_internal.used_workspace_seats(w.id)>least(mushavo_internal.effective_workspace_seats(w.id),coalesce(w.next_seats,100)) then
    raise exception 'This workspace has reached its reserved place limit';
  end if;
  insert into public.members(workspace_id,user_id,role,relationship_role,invitation_membership) values(w.id,auth.uid(),i.role,i.relationship_role,true) on conflict do nothing;
  delete from mushavo_internal.removed_family_members where workspace_id=w.id and user_id=auth.uid();
  update public.invites set status='Accepted',recipient_id=auth.uid() where id=p_id;
end$$;

create or replace function public.manage_invite(p_id uuid,p_status text) returns void language plpgsql security definer set search_path='' as $$
declare i public.invites;
begin
  if not exists(select 1 from public.users where user_id=auth.uid()) then raise exception 'Customer access required'; end if;
  select i0.* into strict i from public.invites i0 join public.workspaces w on w.id=i0.workspace_id where i0.id=p_id and
    ((p_status='Cancelled' and public.member_role(w.id)='Owner' and (w.kind<>'Family' or mushavo_internal.family_writable(w.id)))
      or (p_status='Declined' and ((i0.recipient_id=auth.uid() or (w.kind='Business' and i0.recipient_id is null)) and
      lower(i0.email)=lower(auth.jwt()->>'email') and (select public.invitation_mailbox_verified()))))
    for update of i0;
  if i.status=p_status then return; end if;
  if i.status<>'Pending' then raise exception 'Invitation unavailable'; end if;
  update public.invites set status=p_status where id=p_id;
end$$;

create or replace function mushavo_internal.family_invitations(p_owner_workspace uuid,p_pending_only boolean) returns jsonb
language sql stable security definer set search_path='' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id',i.id,'workspace_id',w.id,'workspace_name',w.name,'email',i.email,
    'role',i.relationship_role,'incoming',i.recipient_id=auth.uid(),'status',i.status,'created_at',i.created_at,
    'can_cancel',w.owner_id=auth.uid() and w.id=p_owner_workspace and mushavo_internal.family_writable(w.id),
    'can_accept',mushavo_internal.family_writable(w.id)
  ) order by i.created_at desc nulls last,i.id desc),'[]'::jsonb)
  from public.invites i join public.workspaces w on w.id=i.workspace_id
  where exists(select 1 from public.users where user_id=auth.uid()) and w.kind='Family' and ((i.recipient_id=auth.uid() and lower(i.email)=lower(auth.jwt()->>'email') and (select public.invitation_mailbox_verified())) or (w.id=p_owner_workspace and w.owner_id=auth.uid()))
    and (not p_pending_only or i.status='Pending');
$$;

create or replace function public.family_notifications() returns jsonb language sql stable security definer set search_path='' as $$
  with notices as (
    select value as notice from jsonb_array_elements(mushavo_internal.family_invitations(null,true))
    union all
    select jsonb_build_object('id',i.id,'workspace_id',w.id,'workspace_name',w.name,'kind','Business','email',i.email,'role',i.role,
      'incoming',true,'status',i.status,'created_at',i.created_at,'can_cancel',false,
      'can_accept',mushavo_internal.workspace_writable(w.id) and mushavo_internal.used_workspace_seats(w.id)<=
        least(mushavo_internal.effective_workspace_seats(w.id),coalesce(w.next_seats,100)))
    from public.invites i join public.workspaces w on w.id=i.workspace_id
    where w.kind='Business' and i.status='Pending' and (i.recipient_id=auth.uid() or i.recipient_id is null) and lower(i.email)=lower(auth.jwt()->>'email')
      and (select public.invitation_mailbox_verified()) and exists(select from public.users where user_id=auth.uid())
  ) select coalesce(jsonb_agg(notice order by notice->>'created_at' desc nulls last,notice->>'id' desc),'[]'::jsonb) from notices;
$$;

create or replace function public.family_hub(p_workspace uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  w public.workspaces; owns boolean; editable boolean; active_count int:=0; pending_count int:=0;
  place_count int:=0; owned int; allowance int; subscribed boolean; total int:=0; people jsonb:='[]'::jsonb;
begin
  select * into strict w from public.workspaces x where x.id=p_workspace and exists(select 1 from public.users where user_id=auth.uid()) and x.kind in ('Family','Personal')
    and (x.owner_id=auth.uid() or (x.kind='Family' and public.member_role(x.id) is not null));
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
    'mailbox_verified',public.invitation_mailbox_verified(),'people',people,'invitations',mushavo_internal.family_invitations(case when owns then w.id end,false),
    'pending_cleanup',exists(select 1 from mushavo_internal.family_receipt_cleanup where owner_id=auth.uid()));
end$$;

create or replace function public.billing_summary(p_workspace uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  w public.workspaces; profile_role text; used int; pending int; choices jsonb:='[]'; active_items int:=0;
  history_rows jsonb:='[]'; pending_plans jsonb:='[]'; catalog_rows jsonb; current_cycle text; cur text; started timestamptz;
  instructions text; pending_new_family boolean:=false;
begin
  if not exists(select from public.users where user_id=auth.uid()) then raise insufficient_privilege; end if;
  select * into strict w from public.workspaces where id=p_workspace and
    public.member_role(p_workspace) is not null;
  profile_role:=case when w.owner_id=auth.uid() then 'Owner' else (select role from public.members where workspace_id=w.id and user_id=auth.uid()) end;
  select count(*) into pending from public.invites where workspace_id=w.id and status='Pending';
  used:=1+pending+(select count(*) from public.members where workspace_id=w.id);
  current_cycle:=case when w.next_seats_at<=now() then w.next_cycle else w.billing_cycle end;
  cur:=case when w.next_seats_at<=now() then w.next_currency else w.billing_currency end;
  started:=case when w.next_seats_at<=now() then w.next_seats_at else w.term_started_at end;
  if profile_role='Owner' then
    if w.kind='Personal' then
      if w.plan='Free' or w.paid_through<=now() then
        select coalesce(jsonb_agg(to_jsonb(f)),'[]'),count(*) filter(where active)
          into choices,active_items from mushavo_internal.free_items(w.id) f;
      else
        select count(*) into active_items from mushavo_internal.free_items(w.id);
      end if;
    end if;
    select coalesce(jsonb_agg(to_jsonb(h)-'workspace_id'-'id' order by h.id desc),'[]') into history_rows
      from mushavo_internal.billing_history h where h.workspace_id=w.id;
    select coalesce(jsonb_agg(distinct plan),'[]') into pending_plans from public.invoices i
      where i.user_id=auth.uid() and i.status='In review' and (i.workspace_id=w.id or (i.workspace_id is null and i.source_workspace_id=w.id));
    select p.payment_instructions into instructions from public.prices p where p.plan=w.kind and p.active
      and p.cycle=coalesce(current_cycle,'Monthly') and p.currency=coalesce(cur,w.currency)
      order by id limit 1;
  end if;
  select exists(select from public.invoices where user_id=auth.uid() and plan='Family' and purchase_type='new' and status='In review') into pending_new_family;
  select jsonb_agg(to_jsonb(c) order by array_position(array['Free','Personal','Family','Business'],c.plan))
    into catalog_rows from public.billing_catalog c;
  return jsonb_build_object('status',case when w.suspended then 'Suspended' when w.paid_through<=now() or (w.kind<>'Personal' and w.paid_through is null) then 'Expired' else 'Active' end,
    'role',profile_role,'plan',w.plan,'cycle',current_cycle,'currency',coalesce(cur,w.currency),'seats',case when w.kind='Personal' then 1 else mushavo_internal.effective_workspace_seats(w.id) end,
    'started_at',started,'paid_through',w.paid_through,'used',used,'active',used-pending,'pending',pending,
    'next_seats',case when w.next_seats_at>now() then w.next_seats end,'next_seats_at',case when w.next_seats_at>now() then w.next_seats_at end,
    'has_pending',profile_role='Owner' and exists(select from public.invoices where workspace_id=w.id and status='In review'),
    'pending_new_family',pending_new_family,'pending_plans',pending_plans,'instructions',instructions,
    'active_items',active_items,'free_items',choices,'catalog',catalog_rows,'history',history_rows);
end $$;

notify pgrst,'reload schema';

begin;

-- Controls 10–24, 58–59, 72–76, 79–80, 94 and 119. Preserve assignment
-- history and genuine names. Never use a contact address as a former label.
-- A name supplied by the user can itself contain an address or phone number.
create function mushavo_internal.former_family_name(label text) returns text
language sql immutable security invoker set search_path='' as $$
  select case when nullif(btrim(label),'') is null or strpos(label,'@')>0
    or length(regexp_replace(label,'[^0-9]','','g'))>=7 or label ~ '^[0-9[:space:]+().-]+$'
    then 'Former member' else btrim(label) end
$$;
revoke all on function mushavo_internal.former_family_name(text) from public,anon,authenticated,service_role;

-- Cover both public.remove_member and the verified voluntary leave flow.
-- Apply the same rule to conflicting old rows during re-entry or transfer.
create function mushavo_internal.clean_former_family_member() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  new.display_name:=mushavo_internal.former_family_name(new.display_name);
  new.email:=null;
  new.phone:=null;
  new.colour:=null;
  return new;
end$$;
revoke all on function mushavo_internal.clean_former_family_member() from public,anon,authenticated,service_role;
create trigger clean_former_family_member before insert or update on mushavo_internal.removed_family_members
  for each row execute function mushavo_internal.clean_former_family_member();

-- Only the former roster is changed. No edits to active profiles, invitations,
-- saved payment snapshots, receipts, audit events or assignment IDs.
update mushavo_internal.removed_family_members
  set email=null,phone=null,colour=null,display_name=mushavo_internal.former_family_name(display_name)
  where email is not null or phone is not null or colour is not null
    or display_name is distinct from mushavo_internal.former_family_name(display_name);
alter table mushavo_internal.removed_family_members add constraint former_roster_no_contacts
  check(email is null and phone is null and colour is null and display_name=mushavo_internal.former_family_name(display_name));

-- Keep the original workspace lock, owner and subscription checks from 016.
create or replace function public.remove_member(p_workspace uuid,p_member uuid) returns void language plpgsql security definer set search_path='' as $$
declare w public.workspaces; m public.members;
begin
  select * into strict w from public.workspaces where id=p_workspace and owner_id=auth.uid() for update;
  if public.member_role(w.id) is distinct from 'Owner' or p_member=w.owner_id then raise exception 'Owner access required'; end if;
  if w.kind='Family' then
    if not mushavo_internal.family_writable(w.id) then raise exception 'Member management is locked'; end if;
    delete from public.members where workspace_id=w.id and user_id=p_member returning * into m;
    if found then
      insert into mushavo_internal.removed_family_members(workspace_id,user_id,relationship_role,joined_at,display_name)
      select w.id,m.user_id,m.relationship_role,m.joined_at,
        coalesce(nullif(btrim(u.raw_user_meta_data->>'full_name'),''),nullif(btrim(u.raw_user_meta_data->>'name'),''),'Former member')
      from auth.users u where u.id=m.user_id
      on conflict(workspace_id,user_id) do update set relationship_role=excluded.relationship_role,joined_at=excluded.joined_at,
        removed_at=now(),display_name=excluded.display_name;
    end if;
  else
    delete from public.members where workspace_id=w.id and user_id=p_member;
  end if;
end$$;

-- Keep the active roster and invitations as in 081. The removed branch
-- projects no contact data, including for Android clients on earlier versions.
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
      union all select user_id,relationship_role,joined_at,'Removed',
        mushavo_internal.former_family_name(display_name),null::text,null::text,null::text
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
    'family_offer',case
      when not exists(select from public.prices where plan='Family' and active) then 'coming_soon'
      when exists(select from public.billing_catalog where plan='Family' and available) then 'available'
      else 'unavailable' end,
    'can_create',subscribed and owned<allowance,'paid',place_count,'active',active_count,'pending',pending_count,
    'available',greatest(0,place_count-active_count-pending_count),'payments',total,
    'started',case when w.next_seats_at<=now() then w.next_seats_at else w.term_started_at end,'paid_through',w.paid_through,
    'pending_seats',owns and exists(select 1 from public.invoices where workspace_id=w.id and purchase_type in('seats','renew') and status='In review'),
    'pending_new',exists(select 1 from public.invoices where user_id=auth.uid() and plan='Family' and purchase_type='new' and status='In review'),
    'mailbox_verified',mushavo_internal.invitation_access(true),'people',people,'invitations',mushavo_internal.family_invitations(case when owns then w.id end,false),
    'pending_cleanup',exists(select 1 from mushavo_internal.family_receipt_cleanup where owner_id=auth.uid()));
end$$;

notify pgrst,'reload schema';
commit;

begin;

-- Keep the owner's original invitation and its history after the accepting
-- account is closed. The old transport address and live Auth link go together.
alter table public.invites alter column email drop not null;
alter table public.invites add constraint accepted_family_invitation_history
  check (email is not null or
    (family_invitation and status='Accepted' and created_at is not null and recipient_id is null));

-- Migration 016 deliberately left pre-existing invitations undated and
-- backfilled their recipients by email. Only a dated, accepted Family row
-- with a direct account binding is eligible, even after a mailbox change.
-- An address match on an unbound row can require review but cannot grant
-- authority to clear it. An address now used by another account is not proof.
create function mushavo_internal.family_invitation_erasure_plan(p_subject uuid)
returns jsonb language sql stable security invoker set search_path='' set timezone='UTC' as $$
  with affected as (
    select i.id,i.workspace_id,w.owner_id,i.created_at,i.role,i.relationship_role,
      (w.kind='Family' and i.family_invitation and i.status='Accepted'
        and i.created_at is not null and i.recipient_id=p_subject) is true as eligible
    from public.invites i
    join public.workspaces w on w.id=i.workspace_id
    join auth.users u on u.id=p_subject
    where w.owner_id<>p_subject
      and (i.recipient_id=p_subject or
        (i.recipient_id is null and lower(i.email)=lower(u.email)))
  )
  select jsonb_build_object(
    'requires_review',coalesce(bool_or(not eligible),false),
    'accepted',coalesce(jsonb_agg(to_jsonb(a)-'eligible' order by a.id) filter(where eligible),'[]'::jsonb))
  from affected a
$$;

-- Recheck the same retained history on completion and restore. A restored
-- object with its old email but no Auth reference must also stop recovery.
create function mushavo_internal.check_detached_family_invitations(
  p_subject uuid,p_accepted jsonb,p_allow_closed boolean default false)
returns void language plpgsql security invoker set search_path='' as $$
begin
  if p_subject is null or jsonb_typeof(p_accepted) is distinct from 'array'
      or exists(select from public.invites where recipient_id=p_subject) then
    raise sqlstate 'PT409' using message='The invitation contact history needs review.';
  end if;
  if exists(
    select from jsonb_to_recordset(p_accepted)
      as saved(id uuid,workspace_id uuid,owner_id uuid,created_at timestamptz,role text,relationship_role text)
    left join public.invites i on i.id=saved.id
    left join public.workspaces w on w.id=saved.workspace_id
    -- Only a replay of an already completed case may encounter a Family
    -- subsequently closed by its owner. Both original IDs must then be absent.
    where not (p_allow_closed is true and i.id is null and w.id is null)
      and (i.id is null or i.email is not null or i.recipient_id is not null
      or i.workspace_id is distinct from saved.workspace_id or w.owner_id is distinct from saved.owner_id
      or w.kind is distinct from 'Family' or not i.family_invitation or i.status<>'Accepted'
      or i.created_at is distinct from saved.created_at or i.role is distinct from saved.role
      or i.relationship_role is distinct from saved.relationship_role)
  ) then
    raise sqlstate 'PT409' using message='The retained Family invitation history does not match the recorded decision.';
  end if;
end $$;

-- This private step belongs inside the approved erasure transaction, after
-- all safeguards have passed and before deleting the Auth identity. The
-- manifest comes from the signed decision, never from a customer form.
create function mushavo_internal.detach_accepted_family_invitations(p_subject uuid,p_accepted jsonb)
returns void language plpgsql security invoker set search_path='' as $$
declare current_plan jsonb;
begin
  lock table public.workspaces,public.invites in share row exclusive mode nowait;
  perform from auth.users where id=p_subject for update;
  if not found then
    raise sqlstate 'PT409' using message='The accepting account could not be verified.';
  end if;
  current_plan:=mushavo_internal.family_invitation_erasure_plan(p_subject);
  if (current_plan->>'requires_review')::boolean
      or current_plan->'accepted' is distinct from p_accepted then
    raise sqlstate 'PT409' using message='The invitation history changed or requires review.';
  end if;
  update public.invites i set email=null,recipient_id=null
  from jsonb_to_recordset(p_accepted) as allowed(id uuid)
  where i.id=allowed.id and i.recipient_id=p_subject;
end $$;

revoke all on function mushavo_internal.family_invitation_erasure_plan(uuid),
  mushavo_internal.detach_accepted_family_invitations(uuid,jsonb),
  mushavo_internal.check_detached_family_invitations(uuid,jsonb,boolean)
  from public,anon,authenticated,service_role;

-- Retained history is visible through the same owner-only branch as before.
-- Only a pending invitation can offer an action.
create or replace function mushavo_internal.family_invitations(p_owner_workspace uuid,p_pending_only boolean)
returns jsonb language sql stable security definer set search_path='' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id',i.id,'workspace_id',w.id,'workspace_name',w.name,'email',i.email,
    'role',i.relationship_role,'incoming',coalesce(i.recipient_id=auth.uid(),false),
    'status',i.status,'created_at',i.created_at,
    'can_cancel',i.status='Pending' and w.owner_id=auth.uid() and w.id=p_owner_workspace and mushavo_internal.family_writable(w.id),
    'can_accept',i.status='Pending' and i.recipient_id=auth.uid() and mushavo_internal.family_writable(w.id)
  ) order by i.created_at desc nulls last,i.id desc),'[]'::jsonb)
  from public.invites i join public.workspaces w on w.id=i.workspace_id
  where exists(select from public.users where user_id=auth.uid()) and w.kind='Family'
    and ((i.recipient_id=auth.uid() and lower(i.email)=lower(auth.jwt()->>'email')
          and (select public.invitation_mailbox_verified()))
      or (w.id=p_owner_workspace and w.owner_id=auth.uid()))
    and (not p_pending_only or i.status='Pending')
$$;

commit;

begin;

-- Pending reviews and completed decisions are private. The operator, reason
-- and target snapshot never go into an invoice, customer history or alert.
create table mushavo_internal.staff_grant_reviews (
  request uuid primary key default gen_random_uuid(),
  operator_id uuid not null,
  owner_id uuid not null,
  reason text not null check (length(reason) between 5 and 500),
  requested_seats integer not null check (requested_seats between 1 and 100),
  proposal jsonb not null,
  created_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null default (clock_timestamp()+interval '10 minutes'),
  applied_at timestamptz,
  workspace_id uuid,
  billing_history_id bigint unique,
  check ((applied_at is null)=(workspace_id is null) and (applied_at is null)=(billing_history_id is null))
);
create index staff_grant_pending on mushavo_internal.staff_grant_reviews(expires_at) where applied_at is null;
alter table mushavo_internal.staff_grant_reviews enable row level security;
revoke all on mushavo_internal.staff_grant_reviews from public,anon,authenticated,service_role;

-- Serialize decisions with other grants, customer billing submissions and
-- invoice approval. Recheck live admission even when a preview already exists.
create function mushavo_internal.grant_owner(p_email text) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare customer jsonb;
begin
  select jsonb_build_object('owner',u.id,'email',u.email) into strict customer
    from auth.users u join public.users c on c.user_id=u.id
    where lower(u.email)=lower(trim(p_email)) and u.email_confirmed_at is not null
      and u.deleted_at is null and not coalesce(u.is_anonymous,false)
      and (u.banned_until is null or u.banned_until<=now())
    for no key update of u,c;
  return customer;
exception when no_data_found or too_many_rows then
  raise exception 'Enter the email of one active, confirmed customer.';
end $$;

create function mushavo_internal.grant_blocked(w public.workspaces) returns text
language sql stable security invoker set search_path='' as $$
  select case
    when w.suspended then 'This workspace is suspended.'
    when w.next_seats_at>now() then 'A renewal is scheduled for this workspace.'
    when exists(select from public.invoices i where i.status='In review' and
      (i.workspace_id=w.id or (i.workspace_id is null and i.user_id=w.owner_id
        and i.plan=w.kind and i.purchase_type is null)))
      then 'Review the pending payment first.'
  end
$$;

create function mushavo_internal.staff_grant_options(p_email text) returns jsonb
language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare customer jsonb; options jsonb;
begin
  perform mushavo_internal.require_session_role(array['Super Admin']);
  customer:=mushavo_internal.grant_owner(p_email);
  select jsonb_agg(jsonb_build_object(
    'id',w.id,'name',w.name,'kind',w.kind,'plan',w.plan,'currency',w.currency,
    'paid_through',w.paid_through,'seats',mushavo_internal.effective_workspace_seats(w.id),
    'eligible',x.blocked is null,'blocked_reason',x.blocked
  ) order by (w.kind='Personal') desc,w.kind,w.name,w.id) into options
  from public.workspaces w
  cross join lateral (select mushavo_internal.grant_blocked(w) as blocked) x
  where w.owner_id=(customer->>'owner')::uuid;
  return customer||jsonb_build_object('workspaces',coalesce(options,'[]'::jsonb),'can_create',true);
end $$;

-- Preview and confirmation use the same locked decision. Only explicit new
-- shared workspaces may be inserted. Existing workspaces are selected by ID.
create function mushavo_internal.grant_proposal(p_email text,p_owner uuid,p_workspace uuid,
  p_create boolean,p_kind text,p_name text,p_until date,p_seats integer) returns jsonb
language plpgsql security invoker set search_path='' set timezone='UTC' as $$
declare
  customer jsonb; w public.workspaces; blocked text; previous jsonb;
  places integer; expiry timestamptz; preferred text;
begin
  if p_create is distinct from (p_workspace is null) or p_kind is null
     or p_kind not in ('Personal','Family','Business') or (p_create and p_kind='Personal')
     or length(trim(coalesce(p_name,''))) not between 1 and 100 then
    raise exception 'Choose an existing workspace or explicitly create a new Family or Business workspace.';
  end if;
  if p_until is null or not isfinite(p_until) or p_until<=current_date then
    raise exception 'Choose a future end date.';
  end if;
  if p_seats is null or p_seats not between 1 and 100 or (p_kind='Personal' and p_seats<>1) then
    raise exception 'Choose 1 seat for Personal or 1 to 100 seats for a shared workspace.';
  end if;
  customer:=mushavo_internal.grant_owner(p_email);
  if p_owner is distinct from (customer->>'owner')::uuid then
    raise exception 'The customer changed. Look up the owner again.';
  end if;
  expiry:=(p_until+1)::timestamptz;
  places:=p_seats;
  if p_create then
    p_name:=trim(p_name);
    -- A differently cased or spaced spelling must not create a duplicate.
    perform from public.workspaces where owner_id=p_owner and kind=p_kind order by id for update;
    if exists(select from public.workspaces where owner_id=p_owner and kind=p_kind
                and lower(trim(name))=lower(p_name)) then
      raise exception 'That workspace already exists. Select it from the list or choose another name.';
    end if;
    if exists(select from public.invoices i where i.user_id=p_owner and i.plan=p_kind
         and i.status='In review' and i.workspace_id is null
         and (i.purchase_type is null or lower(trim(i.workspace_name))=lower(p_name))) then
      raise exception 'Review the pending payment first.';
    end if;
    select currency into preferred from public.workspaces where owner_id=p_owner and kind='Personal' for share;
    preferred:=coalesce(preferred,'USD');
  else
    select * into w from public.workspaces
      where id=p_workspace and owner_id=p_owner and kind=p_kind and name=p_name for update;
    if not found then raise exception 'The selected workspace changed. Look up the owner again.'; end if;
    blocked:=mushavo_internal.grant_blocked(w);
    if blocked is not null then raise exception '%',blocked; end if;
    preferred:=w.currency;
    places:=greatest(mushavo_internal.effective_workspace_seats(w.id),p_seats);
    expiry:=greatest(w.paid_through,expiry);
    previous:=jsonb_build_object('plan',w.plan,'paid_through',w.paid_through,
      'seats',mushavo_internal.effective_workspace_seats(w.id),'currency',w.currency,
      'term_started_at',w.term_started_at,'billing_cycle',w.billing_cycle,'billing_currency',w.billing_currency,
      'next_seats_at',w.next_seats_at,'next_cycle',w.next_cycle,'next_currency',w.next_currency);
    if w.plan=p_kind and w.paid_through=expiry and (previous->>'seats')::int=places then
      raise exception 'This would not change the subscription. Choose a later end date or more seats.';
    end if;
  end if;
  return customer||jsonb_build_object('workspace',p_workspace,'create',p_create,'kind',p_kind,
    'name',p_name,'until',p_until,'before',previous,
    'after',jsonb_build_object('plan',p_kind,'paid_through',expiry,'seats',places,'currency',preferred));
end $$;

create function mushavo_internal.staff_grant_preview(p_email text,p_owner uuid,p_workspace uuid,p_create boolean,
  p_kind text,p_name text,p_until date,p_seats integer,p_reason text) returns jsonb
language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare proposal jsonb; review mushavo_internal.staff_grant_reviews;
begin
  perform mushavo_internal.require_session_role(array['Super Admin']);
  p_reason:=regexp_replace(coalesce(p_reason,''),'^[[:space:]]+|[[:space:]]+$','','g');
  if length(p_reason) not between 5 and 500 then raise exception 'Enter a private reason of 5 to 500 characters.'; end if;
  delete from mushavo_internal.staff_grant_reviews where applied_at is null and expires_at<=now();
  proposal:=mushavo_internal.grant_proposal(p_email,p_owner,p_workspace,p_create,p_kind,p_name,p_until,p_seats);
  insert into mushavo_internal.staff_grant_reviews(operator_id,owner_id,reason,requested_seats,proposal)
    values(auth.uid(),p_owner,p_reason,p_seats,proposal) returning * into review;
  return proposal||jsonb_build_object('request',review.request,'reason',review.reason,'expires_at',review.expires_at);
end $$;

create function mushavo_internal.staff_grant_apply(p_request uuid) returns jsonb
language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare
  review mushavo_internal.staff_grant_reviews; proposal jsonb; target uuid; grant_kind text;
  w public.workspaces; history_id bigint; expiry timestamptz; places integer;
begin
  perform mushavo_internal.require_session_role(array['Super Admin']);
  select * into review from mushavo_internal.staff_grant_reviews
    where request=p_request and operator_id=auth.uid() for update;
  if not found then raise exception 'This review is unavailable. Preview the grant again.'; end if;
  proposal:=review.proposal;
  -- A network retry by the original operator returns the original receipt.
  if review.applied_at is null then
    target:=(proposal->>'workspace')::uuid;
    grant_kind:=proposal->>'kind';
    if mushavo_internal.grant_proposal(proposal->>'email',review.owner_id,target,
       (proposal->>'create')::boolean,grant_kind,proposal->>'name',(proposal->>'until')::date,review.requested_seats)
       is distinct from proposal then
      raise exception 'The subscription changed. Preview the grant again.';
    end if;
    if review.expires_at<=clock_timestamp() then raise exception 'This review expired. Preview the grant again.'; end if;
    expiry:=(proposal#>>'{after,paid_through}')::timestamptz;
    places:=(proposal#>>'{after,seats}')::int;
    if target is null then
      insert into public.workspaces(owner_id,name,kind,plan,paid_through,term_started_at,seats,currency)
        values(review.owner_id,proposal->>'name',grant_kind,grant_kind,expiry,now(),places,proposal#>>'{after,currency}')
        returning * into w;
    else
      -- Preserve the effective paid term when a previously scheduled renewal
      -- has already taken effect. A future renewal is blocked above.
      update public.workspaces set plan=grant_kind,paid_through=expiry,seats=places,
        term_started_at=coalesce(next_seats_at,term_started_at,now()),
        billing_cycle=coalesce(next_cycle,billing_cycle),billing_currency=coalesce(next_currency,billing_currency),
        next_seats=null,next_seats_at=null,next_cycle=null,next_currency=null
        where id=target returning * into strict w;
    end if;
    insert into mushavo_internal.billing_history(workspace_id,plan,cycle,seats,started_at,paid_through,purchase_type)
      values(w.id,w.plan,w.billing_cycle,w.seats,now(),w.paid_through,'Staff grant') returning id into history_id;
    update mushavo_internal.staff_grant_reviews set applied_at=clock_timestamp(),workspace_id=w.id,billing_history_id=history_id
      where request=p_request returning * into review;
  end if;
  return proposal||jsonb_build_object('request',review.request,'reason',review.reason,'expires_at',review.expires_at,
    'workspace',review.workspace_id,'applied_at',review.applied_at);
end $$;

-- The old name-based route cannot supply an explicit target, reason or review.
create or replace function public.staff_grant(p_email text,p_kind text,p_name text,p_until date,p_seats integer)
returns void language plpgsql security invoker set search_path='' as $$
begin
  if (public.app_access()->>'staff_role') is distinct from 'Super Admin' then raise insufficient_privilege; end if;
  raise exception 'Update the app or reload the website to review this grant before applying it.';
end $$;
drop function mushavo_internal.staff_grant(text,text,text,date,integer);

create function public.staff_grant_options(p_email text)
returns jsonb language sql security invoker set search_path=''
return mushavo_internal.staff_grant_options(p_email);
create function public.staff_grant_preview(p_email text,p_owner uuid,p_workspace uuid,p_create boolean,
  p_kind text,p_name text,p_until date,p_seats integer,p_reason text)
returns jsonb language sql security invoker set search_path=''
return mushavo_internal.staff_grant_preview(p_email,p_owner,p_workspace,p_create,p_kind,p_name,p_until,p_seats,p_reason);
create function public.staff_grant_apply(p_request uuid)
returns jsonb language sql security invoker set search_path=''
return mushavo_internal.staff_grant_apply(p_request);

revoke all on function mushavo_internal.grant_owner(text),mushavo_internal.grant_blocked(public.workspaces),
  mushavo_internal.grant_proposal(text,uuid,uuid,boolean,text,text,date,integer)
  from public,anon,authenticated,service_role;
revoke all on function public.staff_grant_options(text),public.staff_grant_apply(uuid),
  mushavo_internal.staff_grant_options(text),mushavo_internal.staff_grant_apply(uuid),
  mushavo_internal.staff_grant_preview(text,uuid,uuid,boolean,text,text,date,integer,text),
  public.staff_grant_preview(text,uuid,uuid,boolean,text,text,date,integer,text)
  from public,anon,authenticated,service_role;
grant execute on function public.staff_grant_options(text),public.staff_grant_apply(uuid),
  mushavo_internal.staff_grant_options(text),mushavo_internal.staff_grant_apply(uuid),
  mushavo_internal.staff_grant_preview(text,uuid,uuid,boolean,text,text,date,integer,text),
  public.staff_grant_preview(text,uuid,uuid,boolean,text,text,date,integer,text) to authenticated;

notify pgrst,'reload schema';
commit;

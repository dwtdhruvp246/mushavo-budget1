begin;

-- The queue handles review and cancellation only. There is no account, workspace or file deletion here.
create table mushavo_internal.account_deletion_requests (
  id uuid primary key references public.enquiries(id),
  user_id uuid not null references auth.users(id),
  scope_signature text not null,
  status text not null default 'Pending review' check(status in ('Pending review','Cancelled','Review closed','Needs confirmation')),
  submitted_at timestamptz not null default clock_timestamp()
);
alter table mushavo_internal.account_deletion_requests enable row level security;
revoke all on mushavo_internal.account_deletion_requests from public, anon, authenticated;
create unique index one_pending_deletion_review on mushavo_internal.account_deletion_requests(user_id) where status='Pending review';
create index account_deletion_latest on mushavo_internal.account_deletion_requests(user_id,submitted_at desc);

-- Only counts and the customer's own workspace names leave this private helper. The
-- digest also changes if a different person takes a place or a workspace changes owners.
create function mushavo_internal.deletion_impact(subject uuid) returns jsonb
language sql stable security invoker set search_path='' as $$
  with affected as (
    select w.id,w.name,w.kind,w.owner_id,(w.owner_id=subject) as owned,
      coalesce(w.owner_id<>subject and membership.invitation_membership,false) as needs_mailbox,
      case when w.owner_id=subject then coalesce((select jsonb_agg(m.user_id order by m.user_id)
        from public.members m where m.workspace_id=w.id and m.user_id<>subject),'[]') else '[]'::jsonb end as members,
      case when w.owner_id=subject then coalesce((select jsonb_agg(i.id order by i.id)
        from public.invites i where i.workspace_id=w.id and i.status='Pending'),'[]') else '[]'::jsonb end as invites
    from public.workspaces w left join public.members membership
      on membership.workspace_id=w.id and membership.user_id=subject
    where w.owner_id=subject or membership.user_id is not null
  )
  select jsonb_build_object(
    'owned',coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name,'kind',kind,'members',jsonb_array_length(members),
      'invitations',jsonb_array_length(invites)) order by id) filter(where owned),'[]'),
    'joined',coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name,'kind',kind) order by id)
      filter(where not owned and auth.uid()=subject and public.member_role(id) is not null),'[]'),
    'requires_mailbox',coalesce(bool_or(needs_mailbox),false),
    'signature',encode(sha256(convert_to(coalesce(jsonb_agg(to_jsonb(a) order by id),'[]')::text,'UTF8')),'hex')
  ) from affected a;
$$;
revoke all on function mushavo_internal.deletion_impact(uuid) from public,anon,authenticated;

create function public.account_deletion_preview() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare subject uuid:=auth.uid(); impact jsonb; request jsonb; restricted boolean;
begin
  if not exists(select from public.users where user_id=subject) then
    raise insufficient_privilege using message='Sign in to your customer account to review a deletion request.';
  end if;
  impact:=mushavo_internal.deletion_impact(subject);
  select jsonb_build_object('id',r.id,'status',r.status,'submitted_at',r.submitted_at,
    'stale',(r.status='Pending review' and r.scope_signature<>(impact->>'signature')))
    into request from mushavo_internal.account_deletion_requests r
    where r.user_id=subject order by r.submitted_at desc,r.id desc limit 1;
  -- The confirmation digest covers hidden memberships for stale-review checks.
  -- Expose it to the client only after it can see the entire list being confirmed.
  restricted:=(impact->>'requires_mailbox')::boolean and not public.invitation_mailbox_verified();
  return jsonb_build_object('scope',(impact-'requires_mailbox') || jsonb_build_object(
    'restricted',restricted,'signature',case when not restricted then impact->>'signature' end,
    'review_session',case when (impact->>'requires_mailbox')::boolean and not restricted then auth.jwt()->>'session_id' end
  ),'request',request);
end $$;

create function public.request_account_deletion(p_id uuid,p_signature text,p_review_session uuid default null) returns void
language plpgsql security definer set search_path='' as $$
declare subject uuid:=auth.uid(); claims jsonb:=auth.jwt(); impact jsonb; reply_to text; active_signature text;
begin
  perform from public.users where user_id=subject for update;
  if not found then raise insufficient_privilege using message='Customer access required.'; end if;
  if not exists(select from auth.sessions s where s.user_id=subject and s.id::text=claims->>'session_id'
       and (s.not_after is null or s.not_after>clock_timestamp()))
     or not exists(select from jsonb_array_elements(claims->'amr') m where m->>'method'='password'
       and jsonb_typeof(m->'timestamp')='number'
       and (m->>'timestamp')::numeric between extract(epoch from clock_timestamp())-300 and extract(epoch from clock_timestamp())+5)
    then raise insufficient_privilege using message='Confirm your password again to submit a deletion request.';
  end if;
  if p_id is null then raise sqlstate 'PT400' using message='Open a new deletion request.'; end if;
  -- Replaying an earlier operation never reopens it or queues a second review.
  if exists(select from mushavo_internal.account_deletion_requests where id=p_id and user_id=subject) then return; end if;
  impact:=mushavo_internal.deletion_impact(subject);
  -- Password reauthentication uses a new session. Check that the caller still
  -- holds a live same-account mailbox proof from the session which showed the scope.
  if (impact->>'requires_mailbox')::boolean and not exists(
    select from mushavo_internal.invitation_mailboxes v
      join auth.sessions s on s.id=v.session_id and s.user_id=v.user_id
      join auth.users u on u.id=v.user_id and lower(u.email)=v.email
      where v.user_id=subject and v.session_id=p_review_session and v.email=lower(claims->>'email')
        and (s.not_after is null or s.not_after>clock_timestamp())
  ) then raise insufficient_privilege using message='Verify your email and review the full workspace list before confirming.'; end if;
  if p_signature is distinct from (impact->>'signature') then raise sqlstate 'PT409' using message='Workspace access changed. Review the updated list before confirming.'; end if;
  select scope_signature into active_signature from mushavo_internal.account_deletion_requests where user_id=subject and status='Pending review';
  if found then
    if active_signature=p_signature then return; end if;
    raise sqlstate 'PT409' using message='Cancel the earlier request and review the updated list.';
  end if;
  if (select count(*) from mushavo_internal.account_deletion_requests
      where user_id=subject and submitted_at>=clock_timestamp()-interval '1 hour')>=5 then
    raise sqlstate 'PT429' using message='Several requests were submitted recently. Check your request status or contact Support.';
  end if;
  select email into strict reply_to from auth.users where id=subject;
  insert into public.enquiries(id,email,topic,message) values(p_id,reply_to,'Account deletion request',
    'The customer confirmed their sign-in password and reviewed the affected workspaces. Independently verify the requester and current ownership, and address retention before any fulfillment. Closing this enquiry records only the outcome of the review.');
  insert into mushavo_internal.account_deletion_requests(id,user_id,scope_signature) values(p_id,subject,p_signature);
end $$;

create function public.cancel_account_deletion_request(p_id uuid) returns void
language plpgsql security definer set search_path='' as $$
declare subject uuid:=auth.uid(); state text;
begin
  if not exists(select from public.users where user_id=subject) then raise insufficient_privilege using message='Customer access required.'; end if;
  -- Lock the same queue row first as the staff review path.
  perform from public.enquiries e where e.id=p_id and exists(
    select from mushavo_internal.account_deletion_requests r where r.id=e.id and r.user_id=subject) for update;
  if not found then raise insufficient_privilege using message='This request is unavailable.'; end if;
  select status into state from mushavo_internal.account_deletion_requests where id=p_id;
  if state='Cancelled' then return; end if;
  if state<>'Pending review' then raise sqlstate 'PT409' using message='This review has already ended.'; end if;
  update mushavo_internal.account_deletion_requests set status='Cancelled' where id=p_id;
  update public.enquiries set status='Closed' where id=p_id;
end $$;

-- Link the existing staff queue's Close action to the customer-visible review state.
create function mushavo_internal.record_deletion_review() returns trigger
language plpgsql security definer set search_path='' as $$
declare request mushavo_internal.account_deletion_requests; outcome text;
begin
  if new.status=old.status then return new; end if;
  select * into request from mushavo_internal.account_deletion_requests where id=new.id for update;
  if not found then return new; end if;
  if request.status='Cancelled' and new.status='Closed' and auth.uid()=request.user_id then return new; end if;
  if coalesce(public.app_access()->>'staff_role','') not in ('Support','Super Admin') then
    raise insufficient_privilege using message='Authorised support access required.';
  end if;
  if request.status<>'Pending review' then raise sqlstate 'PT409' using message='This review has already ended.'; end if;
  if new.status='Closed' then
    outcome:=case when (mushavo_internal.deletion_impact(request.user_id)->>'signature')=request.scope_signature
      then 'Review closed' else 'Needs confirmation' end;
    update mushavo_internal.account_deletion_requests set status=outcome where id=new.id;
  end if;
  return new;
end $$;
revoke all on function mushavo_internal.record_deletion_review() from public,anon,authenticated;
create trigger record_deletion_review before update of status on public.enquiries for each row
  when (old.topic='Account deletion request') execute function mushavo_internal.record_deletion_review();

revoke all on function public.account_deletion_preview(),public.request_account_deletion(uuid,text,uuid),public.cancel_account_deletion_request(uuid) from public,anon,authenticated;
grant execute on function public.account_deletion_preview(),public.request_account_deletion(uuid,text,uuid),public.cancel_account_deletion_request(uuid) to authenticated;
notify pgrst,'reload schema';
commit;

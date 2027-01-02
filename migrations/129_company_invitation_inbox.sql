-- Controls 10–24, 36, 38–40, 51, 58–59, 79–80, 83–84 and 119.
-- Ordinary sign-in after confirmation must lead back to the employee's
-- invitation. Keep the old array unchanged so 1.4.0 cannot submit a link
-- through the legacy UUID-only endpoints. Do not bind or accept on read.
begin;

do $inbox$
declare
  src text:=pg_get_functiondef('mushavo_internal.business_onboarding()'::regprocedure);
  marker text;
begin
  marker:='invitations jsonb:=''[]'';';
  if array_length(string_to_array(src,marker),1) is distinct from 2 then
    raise exception 'Review Business onboarding variables';
  end if;
  src:=replace(src,marker,marker||' links jsonb;');
  marker:='return jsonb_build_object(''mode'',coalesce(preference.mode,';
  if array_length(string_to_array(src,marker),1) is distinct from 2 then
    raise exception 'Review Business onboarding response';
  end if;
  execute replace(src,marker,$patch$
  -- business_confirmation has already checked the live Business-only
  -- binding and rejected staff. Explicitly require current mailbox proof.
  if verified and mushavo_internal.company_invitation_actor() then
    select jsonb_agg(jsonb_build_object(
      'id',i.id,'workspace_id',w.id,'workspace_name',w.name,'role',i.role,
      'expires_at',i.expires_at,'revision',q.revision,
      'can_accept',not owns and not employed and not purchasing and
         mushavo_internal.used_workspace_seats(w.id)<=least(mushavo_internal.effective_workspace_seats(w.id),coalesce(w.next_seats,100))
    ) order by q.requested_at desc,i.id) into links
    from public.invites i
    join mushavo_internal.company_invitation_mail q on q.invitation=i.id
    join public.workspaces w on w.id=i.workspace_id and w.kind='Business' and w.owner_id=q.requested_by
    where lower(i.email)=lower(auth.jwt()->>'email') and (i.recipient_id is null or i.recipient_id=who)
      and i.company_link and not i.family_invitation and i.status='Pending' and i.expires_at>statement_timestamp()
      and q.state='sent' and q.token_digest is not null
      and not w.suspended and w.paid_through>statement_timestamp()
      and exists(select from public.users where user_id=w.owner_id);
  end if;
  return (case when links is null then '{}'::jsonb else jsonb_build_object('link_invitations',links) end)
    ||jsonb_build_object('mode',coalesce(preference.mode,$patch$);
end $inbox$;

-- The two authenticated paths share one locking, authorization and mutation
-- procedure. This private function is invoker-only and has no client grants.
-- A token always takes the original email route. An inbox decision requires
-- a verified Business login, the exact reviewed invitation and a current
-- password. No caller receives or supplies a token digest.
create function mushavo_internal.decide_company_invitation(
  p_token text,p_accept boolean,p_consent boolean,
  p_id uuid,p_revision integer,p_workspace uuid,p_role text,p_name text
) returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  subject uuid:=auth.uid();
  inbox boolean:=p_id is not null;
  binding text;
  code bytea;
  w public.workspaces;
  i public.invites;
  offer_id uuid;
  company uuid;
  proof_at timestamptz;
  decision text:=case when p_accept then 'Accepted' else 'Declined' end;
begin
  if not mushavo_internal.separated() or not mushavo_internal.company_invitation_actor()
      or exists(select from public.staff where user_id=subject)
      or (inbox and (not mushavo_internal.business_signup_session() or not mushavo_internal.invitation_access(true))) then
    raise sqlstate 'MB403' using message='Sign in with the verified invited email and password.';
  end if;
  if not exists(
    select from jsonb_array_elements(auth.jwt()->'amr') a where a->>'method'='password'
      and to_timestamp((a->>'timestamp')::double precision)>statement_timestamp()-interval '5 minutes'
  ) then
    if inbox then raise sqlstate 'MB401' using message='Sign in again with your password to review this invitation.'; end if;
    raise sqlstate 'MB403' using message='Sign in with the verified invited email and password.';
  end if;
  if p_accept is null or (p_accept and p_consent is not true) then
    raise sqlstate 'MB422' using message='Confirm that you agree to join this company.';
  end if;
  if inbox then
    -- Resolve from the authenticated email before locking any company.
    select q.invitation,f.workspace_id,q.token_digest into offer_id,company,code
      from mushavo_internal.company_invitation_mail q join public.invites f on f.id=q.invitation
      where f.id=p_id and f.workspace_id=p_workspace and f.company_link and not f.family_invitation
        and lower(f.email)=lower(auth.jwt()->>'email') and (f.recipient_id is null or f.recipient_id=subject)
        and f.status='Pending' and q.state='sent' and q.revision=p_revision;
  else
    if p_token is null or p_token!~'^[0-9a-f]{64}$' then
      raise sqlstate 'MB410' using message='Invitation unavailable. Ask the owner for a new invitation.';
    end if;
    code:=sha256(convert_to(p_token,'UTF8'));
    select q.invitation,f.workspace_id into offer_id,company from mushavo_internal.company_invitation_mail q
      join public.invites f on f.id=q.invitation where q.token_digest=code;
  end if;
  if offer_id is null or code is null then
    raise sqlstate 'MB410' using message='Invitation unavailable. Ask the owner for a new invitation.';
  end if;
  -- Preserve the lock order in the original email path and recheck the
  -- displayed company name, role and mail revision under the same locks.
  select * into w from public.workspaces where id=company and kind='Business' for update;
  select * into i from public.invites where id=offer_id and workspace_id=w.id and company_link for update;
  if not found or i.status<>'Pending' or i.expires_at is null or i.expires_at<=clock_timestamp()
    or w.suspended or w.paid_through is null or w.paid_through<=clock_timestamp()
    or (inbox and (w.name is distinct from p_name or i.role is distinct from p_role or i.family_invitation)) then
    raise sqlstate 'MB410' using message='Invitation unavailable. Ask the owner for a new invitation.';
  end if;
  perform from mushavo_internal.company_invitation_mail where invitation=i.id and requested_by=w.owner_id
    and token_digest=code and state in ('sending','sent') and (not inbox or (revision=p_revision and state='sent')) for update;
  if not found or not exists(select from public.users where user_id=w.owner_id) then
    raise sqlstate 'MB410' using message='Invitation unavailable. Ask the owner for a new invitation.';
  end if;
  select account_type into binding from mushavo_internal.identity_scope where user_id=subject for update;
  if not found or lower(i.email) is distinct from lower(auth.jwt()->>'email')
      or (i.recipient_id is not null and i.recipient_id<>subject)
      or not mushavo_internal.company_invitation_actor() or (inbox and binding is distinct from 'business') then
    raise sqlstate 'MB403' using message='Sign in with the verified invited email and password.';
  end if;
  perform from auth.users u join auth.sessions s on s.user_id=u.id
    where u.id=subject and lower(u.email)=lower(i.email) and u.email_confirmed_at is not null
      and s.id::text=auth.jwt()->>'session_id' and (s.not_after is null or s.not_after>clock_timestamp())
      and not exists(select from public.staff where user_id=u.id)
    for share of u,s;
  if not found then raise sqlstate 'MB403' using message='Please sign in again.'; end if;
  if not mushavo_internal.invitation_access(true) then
    if inbox then raise sqlstate 'MB403' using message='Verify the invited email address.'; end if;
    select c.verified_at into proof_at from mushavo_internal.company_mailbox_challenge c
      join mushavo_internal.company_invitation_mail m on m.invitation=c.invitation and m.revision=c.revision
      where c.user_id=subject and c.invitation=i.id and c.state='verified'
        and c.session_id::text=auth.jwt()->>'session_id' and c.expires_at>clock_timestamp()
        and m.token_digest=code for update of c;
    if not found then
      raise sqlstate 'MB428' using message='Verify the invited email address for this company.';
    end if;
  end if;
  if p_accept then
    if exists(select from public.workspaces where owner_id=subject and kind='Business')
      or exists(select from public.members m join public.workspaces x on x.id=m.workspace_id
        where m.user_id=subject and x.kind='Business')
      or exists(select from public.invoices where user_id=subject and plan='Business'
        and purchase_type='new' and status='In review') then
      raise sqlstate 'MB409' using message='This login already has a company role or a company order in review.';
    end if;
    if binding in ('personal','legacy') and not exists(
        select from public.workspaces where owner_id=subject and kind in ('Personal','Family')
        union all select from public.members m join public.workspaces x on x.id=m.workspace_id
          where m.user_id=subject and x.kind='Family'
      ) then
      raise sqlstate 'MB403' using message='Sign in with the verified invited email and password.';
    end if;
    if mushavo_internal.used_workspace_seats(w.id)>least(mushavo_internal.effective_workspace_seats(w.id),coalesce(w.next_seats,100)) then
      raise sqlstate 'MB409' using message='This workspace has reached its reserved place limit.';
    end if;
    update mushavo_internal.company_invitation_mail set accepting=subject where invitation=i.id;
    insert into public.members(workspace_id,user_id,role,invitation_membership) values(w.id,subject,i.role,true);
    if proof_at is not null then
      insert into mushavo_internal.company_membership_proof(invitation,workspace_id,user_id,verified_at)
        values(i.id,w.id,subject,proof_at);
    end if;
  end if;
  -- Existing company_invitation_notice and audit_team_invite record exactly
  -- one decision. Closing the link clears the digest and temporary claim.
  update public.invites set status=decision,recipient_id=subject
    where id=i.id and status='Pending' and expires_at>clock_timestamp() and w.paid_through>clock_timestamp();
  if not found then raise sqlstate 'MB410' using message='Invitation expired.'; end if;
  return jsonb_build_object('status',decision,'workspace_id',w.id);
end $$;
revoke all on function mushavo_internal.decide_company_invitation(text,boolean,boolean,uuid,integer,uuid,text,text)
  from public,anon,authenticated,service_role,supabase_auth_admin;

-- Keep the existing token entry point and its grants. A client cannot pass
-- a trusted inbox identity by changing a token or adding optional arguments.
create or replace function mushavo_internal.answer_company_invitation(p_token text,p_accept boolean,p_consent boolean)
returns jsonb language sql security definer set search_path=''
  return mushavo_internal.decide_company_invitation(p_token,p_accept,p_consent,null,null,null,null,null);

create function mushavo_internal.answer_company_inbox(
  p_id uuid,p_revision integer,p_workspace uuid,p_role text,p_name text,p_accept boolean,p_consent boolean
) returns jsonb language sql security definer set search_path=''
  return mushavo_internal.decide_company_invitation(null,p_accept,p_consent,p_id,p_revision,p_workspace,p_role,p_name);

create function public.answer_company_inbox(
  p_id uuid,p_revision integer,p_workspace uuid,p_role text,p_name text,p_accept boolean,p_consent boolean
) returns jsonb language sql security invoker set search_path=''
  return mushavo_internal.answer_company_inbox(p_id,p_revision,p_workspace,p_role,p_name,p_accept,p_consent);

revoke all on function public.answer_company_inbox(uuid,integer,uuid,text,text,boolean,boolean),
  mushavo_internal.answer_company_inbox(uuid,integer,uuid,text,text,boolean,boolean)
  from public,anon,authenticated,service_role,supabase_auth_admin;
grant execute on function public.answer_company_inbox(uuid,integer,uuid,text,text,boolean,boolean),
  mushavo_internal.answer_company_inbox(uuid,integer,uuid,text,text,boolean,boolean) to authenticated;
notify pgrst,'reload schema';
commit;

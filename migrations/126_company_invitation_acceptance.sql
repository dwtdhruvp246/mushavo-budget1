-- A verified, consenting employee can add Business access to a Personal
-- sign-in. No new power to open orders, transfer companies or grant roles.
begin;

-- Permit exactly the membership being installed by the verified transaction.
-- The claim is in a non-exposed, non-writable table. It disappears on the
-- terminal invitation update, and any failed transaction rolls it back.
do $permissions$
declare src text; marker text;
begin
  src:=pg_get_functiondef('mushavo_internal.guard_affiliation()'::regprocedure);
  marker:='if scope is null or not exists(select from public.users where user_id=subject) or';
  if array_length(string_to_array(src,marker),1)<>2 then raise exception 'Review company affiliation guard'; end if;
  execute replace(src,marker,$patch$
  if not is_owner and domain='Business' and scope in ('personal','legacy') and subject=auth.uid() then
    if new.invitation_membership and exists(
      select from mushavo_internal.company_invitation_mail t join public.invites i on t.invitation=i.id
      where t.accepting=subject and i.workspace_id=space and i.role=new.role and i.status='Pending'
        and i.company_link and i.expires_at>clock_timestamp() and lower(i.email)=lower(auth.jwt()->>'email')
    ) then scope:='business'; end if;
  end if;
  $patch$||marker);

  src:=pg_get_functiondef('mushavo_internal.guard_invitation_scope()'::regprocedure);
  marker:='select kind into strict domain from public.workspaces where id=new.workspace_id;';
  if array_length(string_to_array(src,marker),1)<>2 then raise exception 'Review company recipient guard'; end if;
  execute replace(src,marker,marker||$patch$
  if new.company_link and domain='Business' and new.status='Accepted' and scope in ('personal','legacy')
      and new.recipient_id=auth.uid() and exists(select from mushavo_internal.company_invitation_mail
        where invitation=new.id and accepting=new.recipient_id) then
    scope:='business';
  end if;$patch$);

  -- Reuse the existing mixed sign-in projection for approved memberships only.
  -- The durable Personal identity stays unchanged. Removing a member restores
  -- the old Personal sign-in automatically, with all household rights intact.
  src:=pg_get_functiondef('mushavo_internal.account_context()'::regprocedure);
  marker:='scope:=binding;';
  if array_length(string_to_array(src,marker),1)<>2 then raise exception 'Review workspace profiles'; end if;
  execute replace(src,marker,$patch$
    if binding='personal' and mushavo_internal.separated() and exists(
      select from public.members m join public.workspaces w on w.id=m.workspace_id and w.kind='Business'
      join public.invites i on i.workspace_id=w.id and i.recipient_id=m.user_id
      where m.user_id=subject and m.invitation_membership and i.status='Accepted' and i.company_link
        and lower(i.email)=lower(auth.jwt()->>'email') and public.member_role(w.id) is not null
    ) then binding:='legacy'; end if;
    scope:=binding;$patch$);
end $permissions$;

create function mushavo_internal.answer_company_invitation(p_token text,p_accept boolean,p_consent boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  subject uuid:=auth.uid();
  binding text;
  code bytea;
  w public.workspaces;
  i public.invites;
  offer_id uuid;
  company uuid;
  decision text:=case when p_accept then 'Accepted' else 'Declined' end;
begin
  if not mushavo_internal.separated() or not mushavo_internal.company_invitation_actor()
      or not mushavo_internal.invitation_access(true) or not exists(
        select from jsonb_array_elements(auth.jwt()->'amr') a where a->>'method'='password'
          and to_timestamp((a->>'timestamp')::double precision)>statement_timestamp()-interval '5 minutes')
      or exists(select from public.staff where user_id=subject) then
    raise sqlstate 'MB403' using message='Sign in with the verified invited email and password.';
  end if;
  if p_accept is null or (p_accept and p_consent is not true) then
    raise sqlstate 'MB422' using message='Confirm that you agree to join this company.';
  end if;
  if p_token is null or p_token!~'^[0-9a-f]{64}$' then
    raise sqlstate 'MB410' using message='Invitation unavailable. Ask the owner for a new invitation.';
  end if;
  code:=sha256(convert_to(p_token,'UTF8'));
  select q.invitation,f.workspace_id into offer_id,company from mushavo_internal.company_invitation_mail q
    join public.invites f on f.id=q.invitation where q.token_digest=code;
  if not found then
    raise sqlstate 'MB410' using message='Invitation unavailable. Ask the owner for a new invitation.';
  end if;
  -- Match the existing acceptance lock order, then recheck the exact digest
  -- under lock. An older email cannot win against a resend or cancellation.
  select * into w from public.workspaces where id=company and kind='Business' for update;
  select * into i from public.invites where id=offer_id and workspace_id=w.id and company_link for update;
  if not found or i.status<>'Pending' or i.expires_at is null or i.expires_at<=clock_timestamp()
    or w.suspended or w.paid_through is null or w.paid_through<=clock_timestamp() then
    raise sqlstate 'MB410' using message='Invitation unavailable. Ask the owner for a new invitation.';
  end if;
  perform from mushavo_internal.company_invitation_mail where invitation=i.id and requested_by=w.owner_id
    and token_digest=code and state in ('sending','sent') for update;
  if not found or not exists(select from public.users where user_id=w.owner_id) then
    raise sqlstate 'MB410' using message='Invitation unavailable. Ask the owner for a new invitation.';
  end if;
  select account_type into binding from mushavo_internal.identity_scope where user_id=subject for update;
  if not found or lower(i.email) is distinct from lower(auth.jwt()->>'email')
      or (i.recipient_id is not null and i.recipient_id<>subject)
      or not mushavo_internal.company_invitation_actor() or not mushavo_internal.invitation_access(true) then
    raise sqlstate 'MB403' using message='Sign in with the verified invited email and password.';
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
  end if;
  -- Existing company_invitation_notice and audit_team_invite record exactly
  -- one decision. Closing the link clears the digest and temporary claim.
  update public.invites set status=decision,recipient_id=subject
    where id=i.id and status='Pending' and expires_at>clock_timestamp() and w.paid_through>clock_timestamp();
  if not found then raise sqlstate 'MB410' using message='Invitation expired.'; end if;
  return jsonb_build_object('status',decision,'workspace_id',w.id);
end $$;
create function public.answer_company_invitation(p_token text,p_accept boolean,p_consent boolean)
returns jsonb language sql security invoker set search_path=''
 return mushavo_internal.answer_company_invitation(p_token,p_accept,p_consent);
revoke all on function mushavo_internal.answer_company_invitation(text,boolean,boolean),
  public.answer_company_invitation(text,boolean,boolean) from public,anon,authenticated,service_role,supabase_auth_admin;
grant execute on function mushavo_internal.answer_company_invitation(text,boolean,boolean),
  public.answer_company_invitation(text,boolean,boolean) to authenticated;
notify pgrst,'reload schema';
commit;

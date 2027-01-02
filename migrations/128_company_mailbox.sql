-- A password plus an invitation link is insufficient when there is no
-- independently confirmed signup at today's email address. Verify the exact
-- live password session. Never create a general mailbox or deletion proof.
begin;
create extension if not exists pgcrypto with schema extensions;
select vault.create_secret(gen_random_uuid()::text||gen_random_uuid()::text,'mushavo_company_mailbox_mac')
 where not exists(select from vault.secrets where name='mushavo_company_mailbox_mac');

-- Only the accepted membership survives sign-out and an isolated restore.
-- Neither codes nor their digests are copied to invitation or membership rows.
create table mushavo_internal.company_membership_proof(
  invitation uuid primary key references public.invites(id) on delete cascade,
  workspace_id uuid not null,
  user_id uuid not null,
  verified_at timestamptz not null,
  foreign key(workspace_id,user_id) references public.members(workspace_id,user_id) on delete cascade,
  unique(workspace_id,user_id)
);
create table mushavo_internal.company_mailbox_challenge(
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references auth.users on delete cascade,
  session_id uuid not null references auth.sessions on delete cascade,
  invitation uuid not null references public.invites on delete cascade,
  revision integer not null,
  requested_at timestamptz not null,
  expires_at timestamptz not null,
  state text not null default 'waiting' check(state in ('waiting','sending','sent','failed','verified')),
  failures smallint not null default 0 check(failures between 0 and 5),
  code_mac bytea,
  verified_at timestamptz,
  check((state='verified')=(verified_at is not null)),
  check((state in ('sending','sent'))=(code_mac is not null))
);
create index company_code_offer on mushavo_internal.company_mailbox_challenge(invitation);
create table mushavo_internal.company_mailbox_limits(
  user_id uuid not null references auth.users on delete cascade,
  requested_at timestamptz not null
);
create index company_mailbox_recent on mushavo_internal.company_mailbox_limits(user_id,requested_at);
alter table mushavo_internal.company_membership_proof enable row level security;
alter table mushavo_internal.company_mailbox_challenge enable row level security;
alter table mushavo_internal.company_mailbox_limits enable row level security;
revoke all on mushavo_internal.company_membership_proof,mushavo_internal.company_mailbox_challenge,
  mushavo_internal.company_mailbox_limits from public,anon,authenticated,service_role,supabase_auth_admin;

-- A change of address invalidates evidence even if the user later changes back.
-- Password changes revoke pending challenges only. Member removal is covered
-- by the composite FK, including removal followed by a new invitation.
create function mushavo_internal.clear_company_mailbox()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if tg_table_schema='auth' then
    delete from mushavo_internal.company_mailbox_challenge where user_id=new.id;
    if lower(new.email) is distinct from lower(old.email) then
      delete from mushavo_internal.company_membership_proof where user_id=new.id;
    end if;
  elsif tg_table_name='invites' then
    delete from mushavo_internal.company_mailbox_challenge where invitation=new.id;
    delete from mushavo_internal.company_membership_proof where invitation=new.id;
  else
    delete from mushavo_internal.company_mailbox_challenge where invitation=new.invitation;
  end if;
  return null;
end $$;
create trigger company_mailbox_credentials after update of email,encrypted_password on auth.users for each row
  when (old.encrypted_password is distinct from new.encrypted_password or lower(old.email) is distinct from lower(new.email))
  execute function mushavo_internal.clear_company_mailbox();
create trigger company_mailbox_offer after update of email,workspace_id,status,recipient_id,role on public.invites for each row
  when ((old.status='Accepted' and (old.status,old.email,old.recipient_id,old.workspace_id) is distinct from
            (new.status,new.email,new.recipient_id,new.workspace_id))
     or (old.status='Pending' and (old.email,old.workspace_id,old.role) is distinct from (new.email,new.workspace_id,new.role)))
  execute function mushavo_internal.clear_company_mailbox();
create trigger company_mailbox_revision after update of revision,state on mushavo_internal.company_invitation_mail
  for each row when (old.revision<>new.revision or new.state in ('closed','failed'))
  execute function mushavo_internal.clear_company_mailbox();

create function mushavo_internal.company_code_mac(p_id uuid,p_code text)
returns bytea language sql stable security invoker set search_path='' as $$
  select extensions.hmac('company-join/'||p_id::text||'/'||p_code,decrypted_secret,'sha256')
    from vault.decrypted_secrets where name='mushavo_company_mailbox_mac'
$$;

-- Request and check never create accounts, membership or authenticated sessions.
-- The request window is shared across sessions, even after a sign-out.
create function mushavo_internal.company_mailbox_step(p_token text,p_code text,p_request boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  subject uuid:=auth.uid();
  sid uuid:=(auth.jwt()->>'session_id')::uuid;
  until_at timestamptz;
  stamp timestamptz;
  job record;
  challenge mushavo_internal.company_mailbox_challenge;
begin
  select max(to_timestamp((a->>'timestamp')::double precision))+interval '5 minutes' into until_at
    from jsonb_array_elements(auth.jwt()->'amr') a where a->>'method'='password';
  if not mushavo_internal.separated() or not mushavo_internal.company_invitation_actor()
     or until_at is null or until_at<=clock_timestamp() or exists(select from public.staff where user_id=subject)
     or mushavo_internal.invitation_access(true) then
    raise sqlstate 'MB403' using message='Sign in again with the invited email and password.';
  end if;
  if p_token is null or p_token!~'^[0-9a-f]{64}$' then
    raise sqlstate 'MB410' using message='Open your latest invitation.';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('company-mailbox:'||subject::text,0));
  select i.id,i.expires_at,m.revision,w.paid_through,s.not_after into job
    from mushavo_internal.company_invitation_mail m
    join public.invites i on i.id=m.invitation and i.company_link and i.status='Pending'
    join public.workspaces w on w.id=i.workspace_id and w.kind='Business' and w.owner_id=m.requested_by
    join auth.users u on u.id=subject and lower(u.email)=lower(i.email)
    join auth.sessions s on s.id=sid and s.user_id=u.id
    where m.token_digest=sha256(convert_to(p_token,'UTF8')) and m.state in ('sending','sent')
      and not w.suspended and w.paid_through>clock_timestamp() and i.expires_at>clock_timestamp()
      and lower(i.email)=lower(auth.jwt()->>'email')
      and exists(select from public.users where user_id=w.owner_id)
    for share of i,m,u,s;
  if not found then raise sqlstate 'MB410' using message='Open your latest invitation.'; end if;
  stamp:=clock_timestamp();
  until_at:=least(until_at,job.expires_at,job.paid_through,job.not_after);
  if until_at<=stamp then raise sqlstate 'MB403' using message='Sign in again to continue.'; end if;
  if p_request then
    if not exists(select from mushavo_internal.notice_mail_config where enabled_at<=stamp) then
      raise sqlstate 'MB503' using message='Verification emails are temporarily unavailable.';
    end if;
    if exists(select 1 from mushavo_internal.company_mailbox_limits
      where user_id=subject and requested_at>stamp-interval '1 hour'
      having count(*)>=5 or max(requested_at)>stamp-interval '1 minute') then
      raise sqlstate 'MB429' using message='Wait before requesting another verification code.';
    end if;
    insert into mushavo_internal.company_mailbox_limits values(subject,stamp);
    delete from mushavo_internal.company_mailbox_challenge where user_id=subject;
    insert into mushavo_internal.company_mailbox_challenge(user_id,session_id,invitation,revision,requested_at,expires_at)
      values(subject,sid,job.id,job.revision,stamp,until_at);
    perform mushavo_internal.wake_notice_mail();
    return '{"requested":true}'::jsonb;
  end if;
  select * into challenge from mushavo_internal.company_mailbox_challenge
    where user_id=subject and session_id=sid and invitation=job.id and revision=job.revision
      and state in ('sending','sent') and expires_at>stamp and failures<5 for update;
  if not found then return '{"verified":false}'::jsonb; end if;
  if p_code is null or p_code!~'^[0-9]{6}$'
      or challenge.code_mac is distinct from mushavo_internal.company_code_mac(challenge.id,p_code) then
    update mushavo_internal.company_mailbox_challenge set failures=failures+1,
      state=case when failures=4 then 'failed' else state end,
      code_mac=case when failures=4 then null else code_mac end where id=challenge.id;
    return '{"verified":false}'::jsonb;
  end if;
  update mushavo_internal.company_mailbox_challenge set code_mac=null,state='verified',verified_at=clock_timestamp()
    where id=challenge.id;
  return '{"verified":true}'::jsonb;
end $$;
create function public.request_company_mailbox_code(p_token text) returns jsonb
language sql security invoker set search_path=''
 return mushavo_internal.company_mailbox_step(p_token,null,true);
create function public.verify_company_mailbox_code(p_token text,p_code text) returns jsonb
language sql security invoker set search_path=''
 return mushavo_internal.company_mailbox_step(p_token,p_code,false);

-- Only the existing service worker sees the six digits, once, at claim time.
create function mushavo_internal.claim_company_code()
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  task record;
  number_ integer;
  digits text;
  stamp timestamptz:=clock_timestamp();
begin
  delete from mushavo_internal.company_mailbox_limits where requested_at<=stamp-interval '1 hour';
  delete from mushavo_internal.company_mailbox_challenge where expires_at<=stamp;
  select c.id,c.revision,c.expires_at,i.email into task
    from mushavo_internal.company_mailbox_challenge c
    join public.invites i on i.id=c.invitation and i.company_link and i.status='Pending' and i.expires_at>stamp
    join mushavo_internal.company_invitation_mail m on m.invitation=c.invitation and m.revision=c.revision
    join public.workspaces w on w.id=i.workspace_id and w.kind='Business' and w.owner_id=m.requested_by
    join auth.users u on u.id=c.user_id and lower(u.email)=lower(i.email)
    join auth.sessions s on s.id=c.session_id and s.user_id=u.id and (s.not_after is null or s.not_after>stamp)
    join mushavo_internal.notice_mail_config f on f.enabled_at<=c.requested_at
    where c.state='waiting' and c.expires_at>stamp and m.state in ('sending','sent')
      and not w.suspended and w.paid_through>stamp and mushavo_internal.notice_customer(u.id)
      and exists(select from public.users where user_id=w.owner_id)
    order by c.requested_at,c.id limit 1 for update of i,m,c skip locked;
  if not found then return null; end if;
  loop
    number_:=('x'||left(gen_random_uuid()::text,5))::bit(20)::integer;
    exit when number_<1000000;
  end loop;
  digits:=lpad(number_::text,6,'0');
  update mushavo_internal.company_mailbox_challenge set state='sending',
    code_mac=mushavo_internal.company_code_mac(task.id,digits) where id=task.id;
  return jsonb_build_object('type','verify','id',task.id,'revision',task.revision,
    'email',task.email,'code',digits,'expires_at',task.expires_at);
end $$;

do $worker$
declare src text; marker text;
begin
  src:=pg_get_functiondef('mushavo_internal.claim_company_invitation_mail()'::regprocedure);
  marker:='if not mushavo_internal.separated() then return null; end if;';
  if array_length(string_to_array(src,marker),1)<>2 then raise exception 'Review company mail claims'; end if;
  execute replace(src,marker,marker||$patch$
  declare verification jsonb:=mushavo_internal.claim_company_code();
  begin
    if verification is not null then return verification; end if;
  end;$patch$);
  src:=pg_get_functiondef('mushavo_internal.finish_company_invitation_mail(uuid,integer,boolean)'::regprocedure);
  marker:='update mushavo_internal.company_invitation_mail set';
  if array_length(string_to_array(src,marker),1)<>2 then raise exception 'Review company delivery acknowledgements'; end if;
  execute replace(src,marker,$patch$
  update mushavo_internal.company_mailbox_challenge set
    state=case when p_sent then 'sent' else 'failed' end,
    code_mac=case when p_sent then code_mac else null end
    where id=p_id and revision=p_revision and state='sending' and p_sent is not null;
  if found then return true; end if;
  $patch$||marker);
end $worker$;

-- Signups continue through the original trusted confirmation check. For a
-- legacy mailbox, require an independent code on the same authenticated
-- password session and same still-pending version of this one offer.
do $acceptance$
declare src text:=pg_get_functiondef('mushavo_internal.answer_company_invitation(text,boolean,boolean)'::regprocedure);
  marker text;
begin
  marker:='or not mushavo_internal.invitation_access(true)';
  if array_length(string_to_array(src,marker),1)<>3 then raise exception 'Review original mailbox gates'; end if;
  src:=replace(src,marker,'');
  src:=replace(src,'decision text:=case when p_accept','proof_at timestamptz; decision text:=case when p_accept');
  marker:='if p_accept then';
  if array_length(string_to_array(src,marker),1)<>2 then raise exception 'Review company decisions'; end if;
  src:=replace(src,marker,$patch$
  perform from auth.users u join auth.sessions s on s.user_id=u.id
    where u.id=subject and lower(u.email)=lower(i.email) and u.email_confirmed_at is not null
      and s.id::text=auth.jwt()->>'session_id' and (s.not_after is null or s.not_after>clock_timestamp())
      and not exists(select from public.staff where user_id=u.id)
    for share of u,s;
  if not found then raise sqlstate 'MB403' using message='Please sign in again.'; end if;
  if not mushavo_internal.invitation_access(true) then
    select c.verified_at into proof_at from mushavo_internal.company_mailbox_challenge c
      join mushavo_internal.company_invitation_mail m on m.invitation=c.invitation and m.revision=c.revision
      where c.user_id=subject and c.invitation=i.id and c.state='verified'
        and c.session_id::text=auth.jwt()->>'session_id' and c.expires_at>clock_timestamp()
        and m.token_digest=code for update of c;
    if not found then
      raise sqlstate 'MB428' using message='Verify the invited email address for this company.';
    end if;
  end if;
  $patch$||marker);
  marker:='values(w.id,subject,i.role,true);';
  if array_length(string_to_array(src,marker),1)<>2 then raise exception 'Review verified employee binding'; end if;
  execute replace(src,marker,marker||$patch$
    if proof_at is not null then
      insert into mushavo_internal.company_membership_proof(invitation,workspace_id,user_id,verified_at)
        values(i.id,w.id,subject,proof_at);
    end if;$patch$);
end $acceptance$;

-- A verified and accepted company membership may be used on later live
-- sessions exactly as an originally confirmed signup. Never change the
-- Family, staff, deletion or general invitation verification predicates.
create function mushavo_internal.confirmed_company_membership(p_workspace uuid)
returns boolean language sql stable security definer set search_path='' as $$
  select mushavo_internal.separated() and mushavo_internal.company_invitation_actor()
    and not exists(select from public.staff where user_id=auth.uid())
    and exists(
      select from mushavo_internal.company_membership_proof p
      join public.members m on m.workspace_id=p.workspace_id and m.user_id=p.user_id and m.invitation_membership
      join public.invites i on i.id=p.invitation and i.recipient_id=p.user_id and i.workspace_id=p.workspace_id
      join auth.users u on u.id=p.user_id and lower(u.email)=lower(i.email)
      where p.user_id=auth.uid() and p.workspace_id=p_workspace and i.status='Accepted' and i.company_link
        and lower(i.email)=lower(auth.jwt()->>'email')
    )
$$;
do $role$
declare src text:=pg_get_functiondef('public.member_role(uuid)'::regprocedure);
  marker text:='or (x.kind in (''Family'',''Business'')';
begin
  if array_length(string_to_array(src,marker),1)<>2 then raise exception 'Review role checks'; end if;
  execute replace(src,marker,'or (x.kind=''Business'' and mushavo_internal.confirmed_company_membership(w)) '||marker);
end $role$;
create policy own_company_mailbox_membership on public.members for select to authenticated using (
  user_id=(select auth.uid()) and invitation_membership and public.member_role(workspace_id) is not null
  and exists(select from public.workspaces w where w.id=workspace_id and w.kind='Business')
);
revoke all on function mushavo_internal.clear_company_mailbox(),mushavo_internal.company_code_mac(uuid,text),
  mushavo_internal.company_mailbox_step(text,text,boolean),mushavo_internal.claim_company_code(),
  mushavo_internal.confirmed_company_membership(uuid),public.request_company_mailbox_code(text),
  public.verify_company_mailbox_code(text,text) from public,anon,authenticated,service_role,supabase_auth_admin;
grant execute on function mushavo_internal.company_mailbox_step(text,text,boolean),
  public.request_company_mailbox_code(text),public.verify_company_mailbox_code(text,text) to authenticated;
notify pgrst,'reload schema';
commit;

begin;

-- Only enable an existing, live mail installation. A new installation or a
-- recovery rehearsal starts with no event capture, no catch-up, and no sends.
create table mushavo_internal.notice_mail_config(
  singleton boolean primary key default true check(singleton),
  enabled_at timestamptz,
  last_wake_tx bigint
);
insert into mushavo_internal.notice_mail_config(enabled_at)
  select case when exists(select from mushavo_internal.payment_mail_config
    where enabled_at<=now()) then now() end;

-- Event references only. Never copy a support body, sender, invitation address
-- or payment details. An address survives the account only long enough to
-- deliver a deletion confirmation. All other mail resolves a live recipient.
create table mushavo_internal.notice_mail(
  id uuid primary key default gen_random_uuid(),
  kind text not null check(kind in ('welcome','cashbook_ending','cashbook_expired',
    'family_invite','family_accepted','family_rejected','ticket_submitted',
    'ticket_closed','support_reply','deletion_completed')),
  source uuid not null,
  revision bigint not null default 0,
  recipient uuid not null,
  deleted_address text check(deleted_address is null or kind='deletion_completed'),
  created_at timestamptz not null default now(),
  deadline timestamptz not null,
  next_attempt timestamptz not null default now(),
  attempts integer not null default 0,
  state text not null default 'waiting' check(state in ('waiting','sending','sent','cancelled','failed','unknown')),
  lease uuid,
  leased_at timestamptz,
  unique(kind,source,revision)
);
create index notice_mail_waiting on mushavo_internal.notice_mail(next_attempt,id) where state='waiting';
create index notice_mail_recipient on mushavo_internal.notice_mail(recipient);
create index notice_trial_deadlines on public.workspaces(cashbook_trial_ends_at)
  where kind='Personal' and not suspended;
alter table mushavo_internal.notice_mail enable row level security;
alter table mushavo_internal.notice_mail_config enable row level security;
revoke all on mushavo_internal.notice_mail,mushavo_internal.notice_mail_config from public,anon,authenticated,service_role;

-- These checks also run under the worker lock just before sending. Phone
-- notification preferences are deliberately separate from transactional mail.
create function mushavo_internal.notice_customer(p_user uuid) returns boolean
language sql stable security invoker set search_path='' as $$
  select exists(
    select from auth.users u join public.users c on c.user_id=u.id
    where u.id=p_user and u.email_confirmed_at is not null and mushavo_internal.is_customer_signup(u)
      and not exists(select from public.staff s where s.user_id=u.id))
$$;
create function mushavo_internal.notice_trial(p_home public.workspaces,p_clock timestamptz) returns boolean
language sql stable security invoker set search_path='' as $$
  select p_home.kind='Personal' and not p_home.suspended
    and (p_home.plan<>'Personal' or p_home.paid_through is null or p_home.paid_through<=p_clock)
    and not exists(select from public.workspaces f where f.kind='Family'
      and not f.suspended and f.paid_through>p_clock and (
        f.owner_id=p_home.owner_id or exists(select from public.members m where m.workspace_id=f.id and m.user_id=p_home.owner_id)))
$$;

-- pg_net starts only after commit. Don't wait for another transaction, hold
-- up the user for a transport issue, or start a second worker per transaction.
-- The existing five-minute job recovers missed starts and retryable failures.
create function mushavo_internal.wake_notice_mail() returns void
language plpgsql security invoker set search_path='' set lock_timeout='75ms' as $$
begin
  if not pg_try_advisory_xact_lock(hashtextextended('mushavo-notice-worker',0)) then return; end if;
  update mushavo_internal.notice_mail_config set last_wake_tx=txid_current()
    where singleton and enabled_at<=now() and last_wake_tx is distinct from txid_current();
  if found then perform mushavo_internal.dispatch_reminder_worker(); end if;
exception when others then
  raise warning 'Notice worker deferred (SQLSTATE %)',sqlstate;
end $$;

create function mushavo_internal.capture_notice_mail() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  launched timestamptz; target uuid; origin uuid; event text; saved_address text;
  version_key bigint:=0; actor auth.users;
begin
  -- A real Auth deletion is the only completion event. Closing a request
  -- or asking for proof of address must never generate a deletion receipt.
  if tg_argv[0]='delete' then
    if old.deleted_at is not null then return old; end if;
    delete from mushavo_internal.notice_mail where recipient=old.id and kind<>'deletion_completed';
  end if;
  select enabled_at into launched from mushavo_internal.notice_mail_config where enabled_at<=now();
  if launched is null then
    if tg_op='DELETE' then return old; end if;
    return new;
  end if;
  case tg_argv[0]
    when 'delete' then
      if old.email_confirmed_at is not null and mushavo_internal.is_customer_signup(old)
        and not exists(select from public.staff s where s.user_id=old.id)
        and exists(select from public.users c where c.user_id=old.id) then
        event:='deletion_completed'; target:=old.id; origin:=old.id; saved_address:=lower(old.email);
      end if;
    when 'profile','confirmation' then
      if tg_argv[0]='profile' then target:=new.user_id; else target:=new.id; end if;
      select * into actor from auth.users where id=target;
      if actor.created_at>=launched and actor.email_confirmed_at>=launched and actor.invited_at is null then
        event:='welcome'; origin:=target;
      end if;
    when 'invite' then
      if new.family_invitation and new.recipient_id is not null and mushavo_internal.family_writable(new.workspace_id) then
        origin:=new.id;
        if tg_op='INSERT' then
          if new.status='Pending' then event:='family_invite'; target:=new.recipient_id; end if;
        elsif old.status='Pending' and new.status in ('Accepted','Declined') then
          event:=case when new.status='Accepted' then 'family_accepted' else 'family_rejected' end;
          select owner_id into target from public.workspaces where id=new.workspace_id;
        end if;
      end if;
    when 'ticket' then
      if tg_op='INSERT' then event:='ticket_submitted';
      elsif new.status='Closed' and old.status<>'Closed' then
        event:='ticket_closed'; version_key:=txid_current();
      end if;
      if event is not null then
        origin:=new.id; target:=mushavo_internal.ticket_recipient(new.id);
      end if;
    when 'reply' then
      if exists(select from public.staff where user_id=new.author and role in ('Super Admin','Support'))
        and not exists(select from mushavo_internal.ticket_requester r where r.ticket_id=new.ticket_id
          and r.closed_txid=txid_current()) then
        event:='support_reply'; origin:=new.id; target:=mushavo_internal.ticket_recipient(new.ticket_id);
      end if;
  end case;
  if event is not null and target is not null and (event='deletion_completed' or mushavo_internal.notice_customer(target)) then
    insert into mushavo_internal.notice_mail(kind,source,revision,recipient,deleted_address,deadline)
      values(event,origin,version_key,target,saved_address,now()+interval '24 hours')
      on conflict(kind,source,revision) do nothing;
    if found then perform mushavo_internal.wake_notice_mail(); end if;
  end if;
  if tg_op='DELETE' then return old; end if;
  return new;
exception when others then
  -- A notice failure must not block signup, a support reply or deletion.
  raise warning 'Notice capture deferred (SQLSTATE %)',sqlstate;
  if tg_op='DELETE' then return old; end if;
  return new;
end $$;

create trigger zz_welcome_mail after insert on public.users
 for each row execute function mushavo_internal.capture_notice_mail('profile');
create trigger zz_confirmation_mail after update of email_confirmed_at on auth.users
 for each row when (old.email_confirmed_at is null and new.email_confirmed_at is not null)
 execute function mushavo_internal.capture_notice_mail('confirmation');
create trigger zz_deletion_mail before delete on auth.users
 for each row execute function mushavo_internal.capture_notice_mail('delete');
create trigger zz_soft_deletion_mail before update of deleted_at on auth.users
 for each row when (old.deleted_at is null and new.deleted_at is not null)
 execute function mushavo_internal.capture_notice_mail('delete');
create trigger zz_family_mail after insert or update of status on public.invites
 for each row execute function mushavo_internal.capture_notice_mail('invite');
create trigger zz_ticket_mail after insert or update of status on public.tickets
 for each row execute function mushavo_internal.capture_notice_mail('ticket');
create trigger zz_support_mail after insert on public.ticket_messages
 for each row execute function mushavo_internal.capture_notice_mail('reply');

-- The two indexed ranges only touch imminent or recently elapsed deadlines.
-- A past milestone is never replayed at launch or after eligibility is lost.
create function mushavo_internal.enqueue_notice_mail() returns boolean
language plpgsql security invoker set search_path='' as $$
declare launched timestamptz;
begin
  update mushavo_internal.notice_mail set state='unknown',lease=null,deleted_address=null
    where state='sending' and leased_at<=now()-interval '10 minutes';
  update mushavo_internal.notice_mail set state='cancelled',deleted_address=null
    where state='waiting' and deadline<=now();
  delete from mushavo_internal.notice_mail where created_at<now()-interval '30 days';
  select enabled_at into launched from mushavo_internal.notice_mail_config where enabled_at<=now();
  if launched is null then return false; end if;
  insert into mushavo_internal.notice_mail(kind,source,recipient,deadline)
    select event.kind,w.id,w.owner_id,w.cashbook_trial_ends_at-event.lead_time+interval '24 hours'
    from (values ('cashbook_ending',interval '72 hours'),('cashbook_expired',interval '0')) as event(kind,lead_time)
    join public.workspaces w on w.kind='Personal' and not w.suspended
      and w.cashbook_trial_ends_at>=launched+event.lead_time
      and w.cashbook_trial_ends_at>now()+event.lead_time-interval '24 hours'
      and w.cashbook_trial_ends_at<=now()+event.lead_time
    where mushavo_internal.notice_customer(w.owner_id) and mushavo_internal.notice_trial(w,now())
      and not exists(select from mushavo_internal.notice_mail d where d.kind=event.kind and d.source=w.id and d.revision=0)
    on conflict(kind,source,revision) do nothing;
  return exists(select from mushavo_internal.notice_mail d
    where d.state='waiting' and d.next_attempt<=now() and d.created_at>=launched);
end $$;

-- Never hold an address for an active account. Re-resolve the owner, relevant
-- membership and current event before passing the minimum data to the worker.
create function mushavo_internal.notice_payload(d mushavo_internal.notice_mail) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare actor auth.users; dest text; wid uuid; trial_end timestamptz; display_name text; ticket uuid;
begin
  if d.deadline<=now() then return null; end if;
  if d.kind='deletion_completed' then
    if d.deleted_address is null or exists(select from auth.users u where u.deleted_at is null
        and (u.id=d.recipient or lower(u.email)=d.deleted_address)) then return null; end if;
    dest:=d.deleted_address;
  else
    if not mushavo_internal.notice_customer(d.recipient) then return null; end if;
    select * into strict actor from auth.users where id=d.recipient;
    dest:=lower(actor.email);
    case
      when d.kind='welcome' then
        if actor.invited_at is not null then return null; end if;
        display_name:=nullif(left(btrim(actor.raw_user_meta_data->>'full_name'),80),'');
      when d.kind in ('cashbook_ending','cashbook_expired') then
        select w.id,w.cashbook_trial_ends_at into wid,trial_end
          from public.workspaces w where w.id=d.source and w.owner_id=d.recipient
            and mushavo_internal.notice_trial(w,now())
            and w.cashbook_trial_ends_at=d.deadline-interval '24 hours'
              +case when d.kind='cashbook_ending' then interval '72 hours' else interval '0' end;
        if not found then return null; end if;
      when d.kind in ('family_invite','family_accepted','family_rejected') then
        select w.id into wid from public.invites i join public.workspaces w on w.id=i.workspace_id
          where i.id=d.source and i.family_invitation and mushavo_internal.family_writable(w.id)
            and ((d.kind='family_invite' and i.status='Pending' and i.recipient_id=d.recipient and lower(i.email)=dest)
              or (d.kind in ('family_accepted','family_rejected') and w.owner_id=d.recipient
                and i.status=case when d.kind='family_accepted' then 'Accepted' else 'Declined' end));
        if not found then return null; end if;
        if d.kind='family_invite' then wid:=null; end if;
      when d.kind in ('support_reply','ticket_submitted','ticket_closed') then
        if d.kind='support_reply' then
          select m.ticket_id into ticket from public.ticket_messages m
            join public.staff s on s.user_id=m.author and s.role in ('Support','Super Admin')
            where m.id=d.source and m.author<>d.recipient;
        else ticket:=d.source; end if;
        select t.workspace_id into wid from public.tickets t join public.workspaces w on w.id=t.workspace_id
          where t.id=ticket and not w.suspended and mushavo_internal.ticket_recipient(t.id)=d.recipient
            and (d.kind<>'ticket_closed' or (t.status='Closed' and exists(
              select from mushavo_internal.ticket_requester r where r.ticket_id=t.id and r.closed_txid=d.revision)));
        if not found then return null; end if;
      else return null;
    end case;
  end if;
  return jsonb_strip_nulls(jsonb_build_object('kind',d.kind,'to',dest,'workspace',wid,'name',display_name,'expires_at',trial_end));
end $$;

create function mushavo_internal.claim_notice_mail(p_token text) returns jsonb
language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare d mushavo_internal.notice_mail; payload jsonb; ticket uuid;
begin
  if public.reminder_job_authorized(p_token) is not true then raise insufficient_privilege; end if;
  for d in select q.* from mushavo_internal.notice_mail q where q.state='waiting' and q.next_attempt<=now()
    and exists(select from mushavo_internal.notice_mail_config c where q.created_at>=c.enabled_at and c.enabled_at<=now())
    order by q.next_attempt,q.id limit 50 for update of q skip locked loop
    payload:=mushavo_internal.notice_payload(d);
    if payload is null then
      update mushavo_internal.notice_mail set state='cancelled',deleted_address=null where id=d.id;
      continue;
    end if;
    ticket:=gen_random_uuid();
    update mushavo_internal.notice_mail set state='sending',lease=ticket,leased_at=now(),attempts=attempts+1 where id=d.id;
    return payload||jsonb_build_object('id',d.id,'lease',ticket);
  end loop;
  return null;
end $$;

create function mushavo_internal.finish_notice_mail(p_id uuid,p_lease uuid,p_state text,p_provider text)
returns void language plpgsql security definer set search_path='' as $$
begin
  -- Do not retain provider text. Unknown outcomes are terminal to avoid
  -- duplicated mail. Only an explicit retryable rejection may be retried.
  update mushavo_internal.notice_mail set
    state=case when p_state='retry' then case when attempts<4 and deadline>now()+interval '5 minutes'*attempts
      then 'waiting' else 'failed' end else p_state end,
    next_attempt=now()+interval '5 minutes'*attempts,lease=null,
    deleted_address=case when p_state='retry' and attempts<4 and deadline>now()+interval '5 minutes'*attempts then deleted_address end
    where id=p_id and state='sending' and lease=p_lease and p_state in ('sent','failed','retry','unknown');
  if not found then raise exception 'Notice lease unavailable'; end if;
end $$;
create function public.claim_notice_mail(p_token text) returns jsonb
 language sql security invoker set search_path=''
 return mushavo_internal.claim_notice_mail(p_token);
create function public.finish_notice_mail(p_id uuid,p_lease uuid,p_state text,p_provider text) returns void
 language sql security invoker set search_path=''
 return mushavo_internal.finish_notice_mail(p_id,p_lease,p_state,p_provider);

revoke all on function mushavo_internal.notice_customer(uuid),mushavo_internal.notice_trial(public.workspaces,timestamptz),
  mushavo_internal.wake_notice_mail(),mushavo_internal.capture_notice_mail(),mushavo_internal.enqueue_notice_mail(),
  mushavo_internal.notice_payload(mushavo_internal.notice_mail),mushavo_internal.claim_notice_mail(text),
  mushavo_internal.finish_notice_mail(uuid,uuid,text,text),public.claim_notice_mail(text),
  public.finish_notice_mail(uuid,uuid,text,text) from public,anon,authenticated,service_role;
grant execute on function mushavo_internal.claim_notice_mail(text),mushavo_internal.finish_notice_mail(uuid,uuid,text,text),
  public.claim_notice_mail(text),public.finish_notice_mail(uuid,uuid,text,text) to service_role;

create or replace function mushavo_internal.reminder_tick() returns void
language plpgsql security definer set search_path='' as $$
declare subscription_due boolean:=false; payment_due boolean:=false; notice_due boolean:=false;
begin
  perform mushavo_internal.enqueue_reminders();
  begin
    subscription_due:=mushavo_internal.enqueue_subscription_mail();
  exception when others then
    raise warning 'Subscription notifications deferred (SQLSTATE %)',sqlstate;
  end;
  begin
    payment_due:=mushavo_internal.enqueue_payment_mail();
  exception when others then
    raise warning 'Payment notifications deferred (SQLSTATE %)',sqlstate;
  end;
  begin
    notice_due:=mushavo_internal.enqueue_notice_mail();
  exception when others then
    raise warning 'Customer notices deferred (SQLSTATE %)',sqlstate;
  end;
  if not notice_due and not subscription_due and not payment_due
    and not exists(select from mushavo_internal.reminder_deliveries where state='waiting' and next_attempt<=now())
    and exists(select from mushavo_internal.reminder_transport where probed_at>now()-interval '6 hours') then return; end if;
  perform mushavo_internal.dispatch_reminder_worker();
end $$;
revoke all on function mushavo_internal.reminder_tick() from public,anon,authenticated,service_role;
commit;

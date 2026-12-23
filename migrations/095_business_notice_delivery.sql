begin;

-- The existing notice worker handles retry, ambiguous outcomes and address
-- validation. Deploy its expanded fixed templates before enabling this queue.
alter table mushavo_internal.notice_mail drop constraint notice_mail_kind_check;
alter table mushavo_internal.notice_mail add constraint notice_mail_kind_check check(kind in
  ('welcome','cashbook_ending','cashbook_expired','family_invite','family_accepted','family_rejected',
   'ticket_submitted','ticket_closed','support_reply','deletion_completed','business_invite','business'));

-- A verified, bound invitation may predate account creation. Do not email
-- arbitrary addresses, replay pre-launch invites, or send a second channel.
create function mushavo_internal.capture_business_invite() returns trigger
language plpgsql security definer set search_path='' as $$
declare who uuid; invitation uuid; launched timestamptz;
begin
  if tg_argv[0]='invite' then who:=new.recipient_id; invitation:=new.id;
  elsif tg_argv[0]='profile' then who:=new.user_id;
  else who:=new.id; end if;
  if who is null then return null; end if;
  select greatest(enabled_at,mushavo_internal.business_launch()) into launched
    from mushavo_internal.notice_mail_config where enabled_at<=now();
  if launched is null or mushavo_internal.business_invite_push(who) or not mushavo_internal.notice_customer(who)
    then return null; end if;
  insert into mushavo_internal.notice_mail(kind,source,recipient,deadline)
    select 'business_invite',i.id,who,now()+interval '1 day'
    from public.invites i join auth.users u on u.id=i.recipient_id and lower(u.email)=lower(i.email)
    join public.workspaces w on w.id=i.workspace_id and w.kind='Business'
    where i.recipient_id=who and (invitation is null or i.id=invitation)
      and not i.family_invitation and i.status='Pending' and i.created_at>=launched
      and mushavo_internal.workspace_writable(w.id)
    on conflict(kind,source,revision) do nothing;
  if found then perform mushavo_internal.wake_notice_mail(); end if;
  return null;
exception when others then
  raise warning 'Business invitation mail deferred (SQLSTATE %)',sqlstate;
  return null;
end $$;
create trigger zz_business_invite_mail after insert or update of recipient_id on public.invites
  for each row when (not new.family_invitation and new.status='Pending' and new.recipient_id is not null)
  execute function mushavo_internal.capture_business_invite('invite');
create trigger zz_business_invite_profile after insert on public.users
  for each row execute function mushavo_internal.capture_business_invite('profile');
create trigger zz_business_invite_confirmed after update of email_confirmed_at on auth.users
  for each row when (old.email_confirmed_at is null and new.email_confirmed_at is not null)
  execute function mushavo_internal.capture_business_invite('confirmed');

-- A configured company clock takes precedence. Unconfigured companies use the
-- same owner preference fallback on both channels, including during DST.
create function mushavo_internal.business_term_zone(w public.workspaces) returns text
language sql stable security invoker set search_path='' as $$
  select coalesce(w.business_preferences->>'timezone',
    (select r.timezone from public.reminder_preferences r where r.workspace_id=w.id and r.recipient=w.owner_id),
    (select r.timezone from public.workspaces h join public.reminder_preferences r
      on r.workspace_id=h.id and r.recipient=w.owner_id where h.kind='Personal' and h.owner_id=w.owner_id),'UTC')
$$;

-- The same current, private recipient projection drives discovery and claim.
-- An access notice after removal carries no link back to the company.
create function mushavo_internal.business_delivery(p_clock timestamptz)
returns table(id uuid,recipient uuid,workspace_id uuid,kind text,push boolean,mail boolean,
              total integer,category text,route text,reference text)
language sql stable security invoker set search_path='' as $$
  select o.id,o.recipient,o.workspace_id,o.kind,o.push,
    o.mail and (o.kind in ('access','removed') or not exists(
      select from public.members m where m.workspace_id=o.workspace_id and m.user_id=o.recipient
      and m.invitation_membership and not exists(select from public.invites i
        where i.workspace_id=m.workspace_id and i.recipient_id=m.user_id
          and i.status='Accepted' and lower(i.email)=lower(u.email)))),
    o.total,
    case when o.kind in ('access','removed') then 'invitations'
         when o.kind='supplier_due' then 'bills' else 'payments' end,
    case when o.kind in ('access','removed') then 'business_access' else 'business_notice' end,
    case when o.kind in ('access','removed') then '' else o.workspace_id::text end
  from mushavo_internal.business_outbox(p_clock) o
  join auth.users u on u.id=o.recipient
  where (o.push or o.mail) and mushavo_internal.notice_customer(o.recipient)
    and mushavo_internal.push_identity(o.recipient)
    and (o.kind in ('access','removed') or exists(select from public.workspaces w
      where w.id=o.workspace_id and w.kind='Business' and not w.suspended and w.paid_through>p_clock
        and exists(select from mushavo_internal.business_people(w.id) p where p.uid=o.recipient)))
$$;

create function mushavo_internal.business_mail_payload(d mushavo_internal.notice_mail,dest text) returns jsonb
language sql stable security invoker set search_path='' as $$
  select jsonb_strip_nulls(jsonb_build_object('to',dest,'kind','business','event',b.kind,
    'workspace',case when b.route='business_notice' then b.workspace_id end,
    'total',case when b.kind='business_digest' then b.total end))
  from mushavo_internal.business_delivery(now()) b
  where b.id=d.source and b.recipient=d.recipient and b.mail
$$;

-- Fixed lock-screen copy only. No company, claimant, amount, reason,
-- reference number, proof or contact address is sent to Firebase.
create function mushavo_internal.business_push_copy(p_kind text) returns jsonb
language sql immutable security invoker set search_path='' as $$
  select jsonb_build_object('title','Mushavo Business','body',case p_kind
    when 'review' then 'A Business request needs your review.'
    when 'decision' then 'Your submission has an update. Sign in to see the decision.'
    when 'reimbursement_due' then 'A reimbursement needs your attention.'
    when 'reimbursed' then 'A reimbursement was recorded. Sign in to see your balance.'
    when 'reversal' then 'A reimbursement was reversed. Sign in to check the balance.'
    when 'supplier_due' then 'A supplier bill needs your attention.'
    when 'budget_warning' then 'A Business budget has reached its limit.'
    when 'account_difference' then 'An account difference needs your attention.'
    when 'payment_reversed' then 'A payment reversal needs your attention.'
    when 'access' then 'Your Business access has changed. Open your private notifications.'
    when 'removed' then 'Your Business access has changed. Open your private notifications.'
    when 'blocked' then 'A Business review is blocked. Check the team settings.'
    else 'Open your Business notifications to review an update.' end)
$$;

-- Use the existing one-minute poll, independently of device registration.
-- Never refresh workspaces on every lease, retry or Android fast wake.
create function mushavo_internal.business_notice_tick() returns void
language plpgsql security invoker set search_path='' as $$
declare new_mail boolean;
begin
  if not pg_try_advisory_xact_lock(hashtextextended('business-notice-collector',0)) then return; end if;
  perform mushavo_internal.refresh_business_outbox(now());
  with events as materialized (
    select * from mushavo_internal.business_delivery(now())
  ), mail as (
    insert into mushavo_internal.notice_mail(kind,source,recipient,deadline)
    select 'business',e.id,e.recipient,now()+interval '1 day' from events e where e.mail
      and exists(select from mushavo_internal.notice_mail_config c where c.enabled_at<=now())
      and not exists(select from mushavo_internal.notice_mail q
        where q.kind='business' and q.source=e.id and q.revision=0)
    on conflict(kind,source,revision) do nothing returning id
  ), phone as (
    -- Each opted-in installation gets at most one copy of a stage. Earlier
    -- releases cannot resolve the Business tap and keep their old alerts.
    insert into mushavo_internal.android_push_queue(device,recipient,kind,route,reference,event,due_at,expires_at)
    select d.device,e.recipient,e.category,e.route,e.reference,'business:'||e.id||':'||e.kind,
      now(),now()+interval '1 day'
    from events e join mushavo_internal.android_push_devices d on d.recipient=e.recipient
    where e.push and exists(select from mushavo_internal.android_push_config where enabled)
      and string_to_array(d.version,'.')::int[]>=array[1,3,20]
      and d.prefs->>e.category='true' and mushavo_internal.push_active(d)
      and not exists(select from mushavo_internal.android_push_queue q
        where q.device=d.device and q.recipient=e.recipient and q.kind=e.category
          and q.event='business:'||e.id||':'||e.kind)
    on conflict(device,recipient,kind,event) do nothing
  ) select exists(select from mail) into new_mail;
  if new_mail then perform mushavo_internal.wake_notice_mail(); end if;
exception when others then
  raise warning 'Business notification collection deferred (SQLSTATE %)',sqlstate;
end $$;

revoke all on function mushavo_internal.capture_business_invite(),
  mushavo_internal.business_term_zone(public.workspaces),
  mushavo_internal.business_delivery(timestamptz),
  mushavo_internal.business_mail_payload(mushavo_internal.notice_mail,text),
  mushavo_internal.business_push_copy(text),mushavo_internal.business_notice_tick()
  from public,anon,authenticated,service_role;

-- Extend the existing workers only at verified points, preserving the
-- invitation session checks, leases, sender authorization and retry policy.
do $migration$
declare change record; definition text;
begin
  for change in select * from (values
    ('mushavo_internal.notice_payload(mushavo_internal.notice_mail)'::regprocedure,
      $old$      when d.kind='welcome' then$old$,
      $new$      when d.kind='business' then
        return mushavo_internal.business_mail_payload(d,dest);
      when d.kind='business_invite' then
        if mushavo_internal.business_invite_push(d.recipient)
          or not exists(select from public.invites i join public.workspaces w on w.id=i.workspace_id
            where i.id=d.source and i.status='Pending' and not i.family_invitation and w.kind='Business'
              and i.recipient_id=d.recipient and lower(i.email)=dest and mushavo_internal.workspace_writable(w.id))
          then return null; end if;
      when d.kind='welcome' then$new$),
    ('mushavo_internal.android_change_targets(text,uuid)'::regprocedure,
      $old$      where i.id=keypart::uuid and i.status='Pending' and not i.family_invitation$old$,
      $new$      where i.id=keypart::uuid and i.status='Pending' and not i.family_invitation
        and mushavo_internal.business_invite_push(i.recipient_id)
        and not exists(select from mushavo_internal.notice_mail m where m.kind='business_invite'
          and m.source=i.id and m.revision=0 and m.state in ('sent','sending','unknown'))$new$),
    ('mushavo_internal.check_android_event(uuid,text,text,text,text,text,uuid)'::regprocedure,
      $old$  if p_kind in ('bills','support') and not exists($old$,
      $new$  if (p_kind in ('bills','support') or p_route='business_notice') and not exists($new$),
    ('mushavo_internal.check_android_event(uuid,text,text,text,text,text,uuid)'::regprocedure,
      $old$  if p_route='subscription_changed' then$old$,
      $new$  if p_route in ('business_notice','business_access') then
    return string_to_array(p_version,'.')::int[]>=array[1,3,20] and exists(
      select from mushavo_internal.business_delivery(now()) b
      where b.id=split_part(p_event,':',2)::uuid and b.recipient=p_recipient and b.push
        and b.route=p_route and b.reference=p_reference and b.category=p_kind
        and p_event='business:'||b.id||':'||b.kind);
  end if;
  if p_route='subscription_changed' then$new$),
    ('mushavo_internal.claim_android_push(integer)'::regprocedure,
      $old$        when q.kind='bills' and q.event like 'overdue:%' then$old$,
      $new$        when q.route in ('business_notice','business_access') then
          mushavo_internal.business_push_copy(split_part(q.event,':',3))
        when q.kind='bills' and q.event like 'overdue:%' then$new$),
    ('mushavo_internal.subscription_candidates(timestamptz,uuid)'::regprocedure,
      $old$     and not exists(select from public.invoices i where i.workspace_id=w.id and i.status='In review')$old$,
      $new$     and not exists(select from public.invoices i where i.workspace_id=w.id and i.status='In review'
       and (w.kind<>'Business' or i.purchase_type='renew'))$new$),
    ('mushavo_internal.subscription_candidates(timestamptz,uuid)'::regprocedure,
      $old$   select e.*,coalesce(pref.timezone,home.timezone,'UTC') as tz from events e$old$,
      $new$   select e.*,case when company.kind='Business' then mushavo_internal.business_term_zone(company)
     else coalesce(pref.timezone,home.timezone,'UTC') end as tz from events e
   join public.workspaces company on company.id=e.wid$new$),
    ('mushavo_internal.android_scheduled_events(timestamptz,uuid,text)'::regprocedure,
      $old$coalesce(r.timezone,f.zone) as tz$old$,
      $new$case when w.kind='Business' then mushavo_internal.business_term_zone(w)
        else coalesce(r.timezone,f.zone) end as tz$new$),
    ('mushavo_internal.android_scheduled_events(timestamptz,uuid,text)'::regprocedure,
      $old$      and not exists(select from public.invoices i where i.workspace_id=x.wid and i.status='In review')$old$,
      $new$      and not exists(select from public.invoices i where i.workspace_id=x.wid and i.status='In review'
        and (x.workspace_kind<>'Business' or i.purchase_type='renew'))$new$)
  ) as patches(proc,anchor,replacement) loop
    definition:=pg_get_functiondef(change.proc);
    if array_length(string_to_array(definition,change.anchor),1) is distinct from 2 then
      raise exception 'Review changed notification worker %',change.proc;
    end if;
    execute replace(definition,change.anchor,change.replacement);
  end loop;
end $migration$;

select cron.schedule('mushavo-android-push','* * * * *',
  'select mushavo_internal.business_notice_tick(); select mushavo_internal.android_push_tick()');
commit;

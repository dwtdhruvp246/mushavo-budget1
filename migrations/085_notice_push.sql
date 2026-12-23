begin;

-- Customer ticket alerts go only to the signed-in customer who opened the
-- ticket and still has access. Existing tickets have no creator field, so
-- use their workspace owner. A deleted requester must never be reassigned.
create table mushavo_internal.ticket_requester (
  ticket_id uuid primary key references public.tickets(id) on delete cascade,
  requester uuid references auth.users(id) on delete set null,
  closed_txid bigint
);
alter table mushavo_internal.ticket_requester enable row level security;
revoke all on mushavo_internal.ticket_requester from public,anon,authenticated,service_role;
create index ticket_requester_user on mushavo_internal.ticket_requester(requester);

create function mushavo_internal.ticket_recipient(p_ticket uuid) returns uuid
language sql stable security invoker set search_path='' as $$
  select c.user_id
    from public.tickets t join public.workspaces w on w.id=t.workspace_id
    left join mushavo_internal.ticket_requester a on a.ticket_id=t.id
    join public.users c on c.user_id=case when a.ticket_id is null then w.owner_id else a.requester end
    where t.id=p_ticket and not w.suspended and (
      w.owner_id=c.user_id or exists(select from public.members m
        where m.workspace_id=w.id and m.user_id=c.user_id))
$$;
revoke all on function mushavo_internal.ticket_recipient(uuid) from public,anon,authenticated,service_role;

create function mushavo_internal.track_ticket_requester() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if tg_op='INSERT' then
    if auth.uid() is not null then
      insert into mushavo_internal.ticket_requester(ticket_id,requester) values(new.id,auth.uid());
    end if;
  elsif old.status is distinct from new.status then
    if new.status='Closed' then
      insert into mushavo_internal.ticket_requester(ticket_id,requester,closed_txid)
        select new.id,w.owner_id,txid_current() from public.workspaces w where w.id=new.workspace_id
        on conflict(ticket_id) do update set closed_txid=excluded.closed_txid;
    elsif old.status='Closed' then
      update mushavo_internal.ticket_requester set closed_txid=null where ticket_id=new.id;
    end if;
  end if;
  return null;
end $$;
revoke all on function mushavo_internal.track_ticket_requester() from public,anon,authenticated,service_role;

-- This must run before the Android and mail hooks for the same row.
create trigger a_ticket_requester after insert or update of status on public.tickets
  for each row execute function mushavo_internal.track_ticket_requester();

-- No first-run alert for a balance that was already overdue before launch.
alter table mushavo_internal.android_push_config
  add column overdue_from timestamptz not null default now();

CREATE OR REPLACE FUNCTION mushavo_internal.record_android_change()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare k text:=tg_argv[0]; source text;
begin
  if not exists(select from mushavo_internal.android_push_config where enabled) or
     not exists(select from mushavo_internal.android_push_devices) then return null; end if;
  case k
    when 'staff' then
      if new.state='resolved' then return null; end if;
      if new.kind in ('sales','signups') then
        -- Aggregate the daily registration and currency rows into a single alert.
        source:='digest:'||(new.meta->>'day');
      elsif new.kind in ('payment_mail','reminder_mail','subscription_mail') then
        source:='mail:'||(new.meta->>'day');
      else source:='staff:'||new.version; end if;
    when 'payment' then
      if new.status not in ('In review','Approved','Declined') then return null; end if;
      if tg_op='UPDATE' and old.status=new.status then return null; end if;
      source:='payment:'||new.id||':'||new.status;
    when 'reply' then
      if not exists(select from public.staff where user_id=new.author and role in ('Support','Super Admin')) then
        return null;
      end if;
      -- staff_ticket_reply closes first, then writes the final message.
      -- The closure already alerts the requester for that transaction.
      if exists(select from mushavo_internal.ticket_requester r
          where r.ticket_id=new.ticket_id and r.closed_txid=txid_current()) then return null; end if;
      source:='reply:'||new.id;
    when 'closed' then
      if old.status is not distinct from new.status or new.status<>'Closed' then return null; end if;
      source:='closed:'||new.id||':'||txid_current();
    when 'invite' then
      if new.family_invitation then
        if tg_op<>'UPDATE' or old.status<>'Pending' or new.status not in ('Accepted','Declined')
          then return null; end if;
        source:='decision:'||new.id||':'||new.status;
      else
        if new.status<>'Pending' or new.recipient_id is null then return null; end if;
        source:='invite:'||new.id;
      end if;
    when 'signup' then
      -- A restored customer profile is not a new registration.
      if not exists(select from auth.users where id=new.user_id and created_at>=now()-interval '5 minutes') then
        return null;
      end if;
      source:='signup:'||new.user_id;
    when 'release' then
      if new.mode='off' then return null; end if;
      source:='release:'||new.revision;
    else return null;
  end case;
  insert into mushavo_internal.android_changes(event) values(source);
  return null;
exception when others then
  raise warning 'Android event capture skipped (% / %)',k,sqlstate;
  return null;
end $function$
;

drop trigger android_invite_event on public.invites;
create trigger android_invite_event after insert or update of status,recipient_id on public.invites
  for each row execute function mushavo_internal.record_android_change('invite');
create trigger android_ticket_closed after update of status on public.tickets
  for each row execute function mushavo_internal.record_android_change('closed');

CREATE OR REPLACE FUNCTION mushavo_internal.android_change_targets(p_event text, p_user uuid DEFAULT NULL::uuid)
 RETURNS TABLE(recipient uuid, kind text, route text, reference text)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare topic text:=split_part(p_event,':',1); keypart text:=split_part(p_event,':',2);
begin
  if topic in ('staff','digest','mail') then
    return query
      select distinct s.user_id,'admin'::text,
        case a.kind when 'invoice' then 'staff_review' when 'ticket' then 'staff_ticket'
          when 'instructions' then 'staff_instructions' when 'enquiry' then 'staff_enquiry'
          when 'deletion' then 'staff_deletion'
          when 'sales' then 'staff_digest' when 'signups' then 'staff_digest'
          when 'payment_mail' then 'staff_mail' when 'subscription_mail' then 'staff_mail'
          when 'reminder_mail' then 'staff_mail' else 'staff_config' end,
        case when a.kind in ('invoice','ticket') then a.source else '' end
      from mushavo_internal.staff_alerts a cross join public.staff s
      left join mushavo_internal.staff_alert_preferences ap on ap.reader=s.user_id
      where (p_user is null or p_user=s.user_id) and a.state<>'resolved'
        and case topic when 'staff' then a.version=keypart::bigint
          when 'digest' then a.kind in ('sales','signups') and a.meta->>'day'=keypart
          when 'mail' then a.kind in ('payment_mail','subscription_mail','reminder_mail') and a.meta->>'day'=keypart
          else false end
        and case
          when a.kind='invoice' then s.role in ('Finance','Super Admin') and exists(
            select from public.invoices i where i.id=a.source::uuid and i.status='In review' and i.user_id<>s.user_id)
          when a.kind='instructions' then s.role in ('Finance','Super Admin') and exists(
            select from mushavo_internal.visible_instruction_requests i where i.id=a.source::uuid and i.closed_at is null)
          when a.kind in ('ticket','enquiry','deletion') then s.role in ('Support','Super Admin')
          when a.kind in ('role','price','plan','method') then s.role='Super Admin' and coalesce(ap.changes,true)
          when a.kind in ('sales','signups') then s.role='Super Admin' and coalesce(ap.daily,true)
          when a.kind in ('payment_mail','subscription_mail','reminder_mail') then s.role='Super Admin' and coalesce(ap.delivery,true)
          else false end;
  elsif topic='signup' then
    return query select s.user_id,'admin'::text,'staff_signup'::text,''::text
      from public.staff s left join mushavo_internal.staff_alert_preferences ap on ap.reader=s.user_id
      where s.role='Super Admin' and coalesce(ap.daily,true) and (p_user is null or p_user=s.user_id)
        and exists(select from public.users c join auth.users u on u.id=c.user_id
          where c.user_id=keypart::uuid and mushavo_internal.is_customer_signup(u));
  elsif topic='payment' then
    return query select i.user_id,'payments'::text,
      case i.status when 'Approved' then 'payment_approved' when 'Declined' then 'payment_declined'
        else 'payment_submitted' end,w.id::text
      from public.invoices i join public.users c on c.user_id=i.user_id
      join public.workspaces w on w.id=coalesce(i.workspace_id,i.source_workspace_id) and w.owner_id=i.user_id
      where i.id=keypart::uuid and (p_user is null or i.user_id=p_user) and not w.suspended
        and i.status=split_part(p_event,':',3) and i.status in ('In review','Approved','Declined')
        and (i.status<>'Approved' or i.receipt is not null);
  elsif topic='reply' then
    return query select c.user_id,'support'::text,'support_reply'::text,t.workspace_id::text
      from public.ticket_messages m join public.tickets t on t.id=m.ticket_id
      join public.users c on c.user_id=mushavo_internal.ticket_recipient(t.id)
      where m.id=keypart::uuid and m.author<>c.user_id and (p_user is null or c.user_id=p_user);
  elsif topic='closed' then
    return query select c.user_id,'support'::text,'support_reply'::text,t.workspace_id::text
      from public.tickets t join mushavo_internal.ticket_requester a on a.ticket_id=t.id
      join public.users c on c.user_id=mushavo_internal.ticket_recipient(t.id)
      where t.id=keypart::uuid and t.status='Closed'
        and p_event='closed:'||t.id||':'||a.closed_txid
        and (p_user is null or c.user_id=p_user);
  elsif topic='decision' then
    -- Only the owner may invite a person to a Family workspace. No member
    -- names, email addresses or invitation IDs are sent to the phone.
    return query select w.owner_id,'invitations'::text,'invitation'::text,w.id::text
      from public.invites i join public.workspaces w on w.id=i.workspace_id
      join public.users c on c.user_id=w.owner_id
      where i.id=keypart::uuid and i.family_invitation and w.kind='Family' and not w.suspended
        and i.status in ('Accepted','Declined') and p_event='decision:'||i.id||':'||i.status
        and (p_user is null or w.owner_id=p_user);
  elsif topic='invite' then
    -- Preserve incoming Business alerts. This also suppresses any incoming
    -- Family notification enqueued but not yet claimed when this ships.
    return query select i.recipient_id,'invitations'::text,'invitation'::text,''::text
      from public.invites i join public.users c on c.user_id=i.recipient_id
      join auth.users u on u.id=c.user_id and lower(u.email)=lower(i.email) and u.email_confirmed_at is not null
      join public.workspaces w on w.id=i.workspace_id and w.kind='Business'
      where i.id=keypart::uuid and i.status='Pending' and not i.family_invitation
        and (p_user is null or i.recipient_id=p_user) and mushavo_internal.workspace_writable(i.workspace_id);
  elsif topic='release' then
    return query select distinct d.recipient,'updates'::text,'update'::text,''::text
      from mushavo_internal.android_push_devices d
      cross join (select * from mushavo_internal.android_release_history order by revision desc limit 1) a
      where (p_user is null or d.recipient=p_user) and a.revision=keypart::integer and a.mode<>'off'
        and string_to_array(d.version,'.')::int[] < string_to_array(a.version,'.')::int[];
  end if;
end $function$
;

CREATE OR REPLACE FUNCTION mushavo_internal.android_scheduled_events(p_clock timestamp with time zone, p_user uuid DEFAULT NULL::uuid, p_space text DEFAULT NULL::text)
 RETURNS TABLE(recipient uuid, kind text, route text, reference text, event text)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  with phones as (
    select distinct on (d.recipient,k.category) d.recipient,d.zone,k.category,d.created_at
      from mushavo_internal.android_push_devices d cross join (values ('bills'),('subscription')) k(category)
      where d.prefs->>'enabled'='true' and d.prefs->>k.category='true' and d.updated_at>p_clock-interval '90 days'
        and (p_user is null or d.recipient=p_user)
      order by d.recipient,k.category,d.updated_at desc,d.device
  ), spaces as (
    select f.recipient as uid,f.category,f.created_at,w.id as wid,w.kind as workspace_kind,
      w.owner_id,w.plan,w.paid_through,coalesce(r.timezone,f.zone) as tz,coalesce(r.local_time,time '09:00') as local_time
      from phones f join public.users u on u.user_id=f.recipient
      join public.workspaces w on w.owner_id=f.recipient or (f.category='bills' and w.kind='Family'
        and exists(select from public.members m where m.user_id=f.recipient and m.workspace_id=w.id))
      left join public.reminder_preferences r on r.workspace_id=w.id and r.recipient=f.recipient and r.enabled
      where not w.suspended and (p_space is null or w.id::text=p_space)
  )
  -- Each device can receive one overdue summary per workspace and local
  -- date. A second unpaid bill cannot create a second summary. slots uses
  -- the effective due date, but payments still match the nominal installment.
  select x.uid,'bills'::text,'bill_due'::text,x.wid::text,
    (case when timing.late then 'overdue:' else 'due:' end)||x.wid||':'||clock.local_now::date
    from spaces x cross join lateral (select p_clock at time zone x.tz as local_now) clock
    cross join (values (false),(true)) timing(late)
    where x.category='bills' and x.workspace_kind in ('Personal','Family')
      and mushavo_internal.workspace_writable(x.wid) and clock.local_now::time>=x.local_time
      and (not timing.late or exists(select from mushavo_internal.android_push_config config
        where clock.local_now::date > (config.overdue_from at time zone x.tz)::date))
      and exists (
        select from public.bills b
        cross join lateral mushavo_internal.slots(b.id,
          case when timing.late then clock.local_now::date-1 else clock.local_now::date end,
          case when timing.late then clock.local_now::date-1 else clock.local_now::date+b.reminder end) s
        where b.workspace_id=x.wid and not b.paused and not b.purchase
          and (x.workspace_kind='Personal' or b.responsible=x.uid)
          and (x.workspace_kind<>'Personal' or (x.plan<>'Free' and x.paid_through>p_clock)
            or not exists(select from mushavo_internal.free_items(x.wid) f where f.id=b.id and not f.active))
          and s.amount>coalesce((select sum(p.amount) from public.payments p
            where p.bill_id=b.id and p.due_date=s.nominal and p.voided_at is null),0))
  union all
  select x.uid,'subscription'::text,case when phase.step=0 then 'expired' else 'expiring' end,x.wid::text,
      'term:'||x.wid||':'||extract(epoch from x.paid_through)||':'||phase.step
    from spaces x cross join lateral (select p_clock at time zone x.tz as n,x.paid_through at time zone x.tz as e) clock
    cross join lateral (select case when x.paid_through<=p_clock then 0
      when clock.n::time>=least(time '09:00',clock.e::time) then clock.e::date-clock.n::date end as step) phase
    where x.category='subscription' and x.plan=x.workspace_kind and x.plan<>'Free'
      and x.paid_through>p_clock-interval '24 hours' and x.paid_through>=x.created_at
      and (phase.step in (1,3) or (phase.step=0 and x.paid_through<=p_clock))
      and not exists(select from public.invoices i where i.workspace_id=x.wid and i.status='In review')
$function$
;

CREATE OR REPLACE FUNCTION mushavo_internal.check_android_event(p_recipient uuid, p_kind text, p_route text, p_reference text, p_event text, p_version text, p_session uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
begin
  if p_kind in ('bills','support') and not exists(
    select from public.workspaces w where w.id::text=p_reference and not w.suspended and
      (w.owner_id=p_recipient or exists(select from public.members m
        where m.workspace_id=w.id and m.user_id=p_recipient and (not m.invitation_membership or exists(
          select from mushavo_internal.invitation_mailboxes v join auth.users u
            on u.id=v.user_id and lower(u.email)=v.email
          where v.user_id=m.user_id and v.session_id=p_session)
        -- Mirror member_role and invitation_access for a current session
        -- whose original address was verified at signup. Never consult the
        -- background worker's auth.uid() as a proxy for the phone owner.
        or (w.kind in ('Family','Business') and exists(
          select from auth.users u join auth.sessions s on s.user_id=u.id and s.id=p_session
          join public.invites i on i.recipient_id=u.id and i.workspace_id=w.id
            and i.status='Accepted' and lower(i.email)=lower(u.email)
          where u.id=m.user_id and mushavo_internal.is_customer_signup(u)
            and u.raw_app_meta_data->>'provider'='email'
            and u.confirmation_sent_at is not null and u.email_confirmed_at>=u.confirmation_sent_at
            and s.created_at>=u.email_confirmed_at and (s.not_after is null or s.not_after>now())
            and u.invited_at is null and not coalesce(u.is_sso_user,false)
            and not exists(select from mushavo_internal.mailbox_changes changed
              where changed.user_id=u.id)))))))
    then return false; end if;
  if p_route='subscription_changed' then
    -- Ownership, eligibility and the current expiry may have changed while
    -- waiting. Only the newest effective grant may reach this workspace.
    return p_kind='subscription' and exists(
      select from mushavo_internal.billing_history h
        join public.workspaces w on w.id=h.workspace_id
        join public.users u on u.user_id=w.owner_id
      where h.id=split_part(p_event,':',2)::bigint and p_event='grant:'||h.id
        and h.purchase_type='Staff grant' and h.invoice_id is null
        and w.id::text=p_reference and w.owner_id=p_recipient and not w.suspended
        and w.plan=h.plan and w.plan=w.kind and w.paid_through=h.paid_through
        and w.paid_through>now());
  end if;
  if p_kind in ('bills','subscription') then
    return exists(select from mushavo_internal.android_scheduled_events(now(),p_recipient,p_reference) s
      where s.recipient=p_recipient and s.kind=p_kind and s.route=p_route and s.event=p_event);
  end if;
  if p_kind='updates' and not exists(
    select from (select * from mushavo_internal.android_release_history order by revision desc limit 1) a
    where a.mode<>'off' and 'release:'||a.revision=p_event
      and string_to_array(p_version,'.')::int[] < string_to_array(a.version,'.')::int[])
    then return false; end if;
  return exists(select from mushavo_internal.android_change_targets(p_event,p_recipient) a
    where a.recipient=p_recipient and a.kind=p_kind and a.route=p_route and a.reference=p_reference);
exception when invalid_text_representation or numeric_value_out_of_range then return false;
end $function$
;

CREATE OR REPLACE FUNCTION mushavo_internal.claim_android_push(p_limit integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  batch jsonb:='[]'; q mushavo_internal.android_push_queue;
  a mushavo_internal.android_announcements; d mushavo_internal.android_push_devices;
  cap integer:=greatest(1,least(20,coalesce(p_limit,10)));
  copy_text jsonb; ticket uuid; valid boolean;
begin
  if not exists(select from mushavo_internal.android_push_config where enabled) then return batch; end if;
  if pg_try_advisory_xact_lock(hashtextextended('android-push-collector',0)) then
    update mushavo_internal.android_push_config set wake_pending_until=null
      where wake_pending_until is not null;
    if not found then perform mushavo_internal.prepare_android_push(); end if;
  end if;
  for q in select * from mushavo_internal.android_push_queue
        where state='waiting' and due_at<=now() and expires_at>now() and attempts<5
        order by due_at,id limit cap*5 for update skip locked loop
    select * into d from mushavo_internal.android_push_devices where device=q.device and recipient=q.recipient;
    valid:=found and mushavo_internal.push_active(d) and d.prefs->>mushavo_internal.android_preference_key(q.kind,q.route)='true';
    copy_text:=null;
    if q.route='test' then
      if q.kind='updates' and q.announcement is null and q.reference=''
         and d.recipient=q.recipient and d.device=q.device and mushavo_internal.push_active(d)
         and q.event like 'test:'||d.session_id::text||':%' then
        copy_text:=jsonb_build_object('title','Mushavo Budget test',
          'body','This phone received your test notification. Tap to check your settings.');
      end if;
    elsif valid and q.announcement is not null then
      select * into a from mushavo_internal.android_announcements where id=q.announcement;
      if found and a.cancelled_at is null and mushavo_internal.push_identity(a.author)
         and exists(select from public.staff where user_id=a.author and role='Super Admin')
         and mushavo_internal.push_audience(d,a.audience,a.target,a.email) then
        copy_text:=jsonb_build_object('title',a.title,'body',a.body);
      end if;
    elsif valid and mushavo_internal.check_android_event(q.recipient,q.kind,q.route,q.reference,q.event,d.version,d.session_id) then
      -- Keep the Android 1.3.18 tap destinations and per-category settings.
      -- Only the fixed, privacy-safe display text changes by event.
      copy_text:=case
        when q.kind='bills' and q.event like 'overdue:%' then
          jsonb_build_object('title','Overdue bill reminder','body','A bill is past due. Open Payments to review the outstanding balance.')
        when q.kind='support' and q.event like 'closed:%' then
          jsonb_build_object('title','Support ticket closed','body','Your ticket was closed. Open Support to read the conversation.')
        when q.kind='invitations' and q.event like 'decision:%:Accepted' then
          jsonb_build_object('title','Family invitation accepted','body','Open Family & Members to see your updated household.')
        when q.kind='invitations' and q.event like 'decision:%:Declined' then
          jsonb_build_object('title','Family invitation declined','body','Open Family & Members to review your invitations.')
        else mushavo_internal.android_event_copy(q.route) end;
    end if;
    if nullif(copy_text->>'title','') is null or nullif(copy_text->>'body','') is null then
      update mushavo_internal.android_push_queue set state='skipped',completed_at=now() where id=q.id;
      continue;
    end if;
    ticket:=gen_random_uuid();
    update mushavo_internal.android_push_queue set lease=ticket,lease_until=now()+interval '3 minutes',
      fingerprint=sha256(convert_to(d.token,'UTF8')),state='sending',attempts=attempts+1 where id=q.id;
    batch:=batch||jsonb_build_array(jsonb_build_object('id',q.id,'lease',ticket,'token',d.token,
      'device',d.device,'binding',d.device,'kind',q.kind,'route',q.route,'reference',q.reference,
      'ttl',least(3600,greatest(1,floor(extract(epoch from q.expires_at-now()))::int)),
      'title',copy_text->>'title','body',copy_text->>'body'));
    exit when jsonb_array_length(batch)>=cap;
  end loop;
  return batch;
end $function$
;

commit;

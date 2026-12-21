begin;

-- No historical scan of transactions, tickets, registrations or broadcasts.
-- Capture only new source identifiers. Fan-out and network activity happen
-- after commit, away from the user session. No queue row contains an email,
-- proof, reference number, ticket text, balance, bill name or customer name.
create table mushavo_internal.android_changes(
  id bigint generated always as identity primary key,
  event text not null,
  recorded_at timestamptz not null default now()
);
alter table mushavo_internal.android_changes enable row level security;
revoke all on mushavo_internal.android_changes from public,anon,authenticated,service_role;
revoke all on sequence mushavo_internal.android_changes_id_seq from public,anon,authenticated,service_role;

create function mushavo_internal.record_android_change() returns trigger
language plpgsql security definer set search_path='' as $$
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
      source:='reply:'||new.id;
    when 'invite' then
      if new.status<>'Pending' or new.recipient_id is null then return null; end if;
      source:='invite:'||new.id;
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
end $$;
revoke all on function mushavo_internal.record_android_change() from public,anon,authenticated,service_role;
create trigger android_staff_event after insert or update of version on mushavo_internal.staff_alerts
  for each row execute function mushavo_internal.record_android_change('staff');
create trigger android_invoice_event after insert or update of status on public.invoices
  for each row execute function mushavo_internal.record_android_change('payment');
create trigger android_reply_event after insert on public.ticket_messages
  for each row execute function mushavo_internal.record_android_change('reply');
create trigger android_invite_event after insert or update of recipient_id on public.invites
  for each row execute function mushavo_internal.record_android_change('invite');
create trigger android_registration_event after insert on public.users
  for each row execute function mushavo_internal.record_android_change('signup');
create trigger android_update_event after insert on mushavo_internal.android_release_history
  for each row execute function mushavo_internal.record_android_change('release');

-- Resolve using live rows both at fan-out and again just before leasing.
create function mushavo_internal.android_change_targets(p_event text,p_user uuid default null)
returns table(recipient uuid,kind text,route text,reference text)
language plpgsql stable security invoker set search_path='' as $$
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
    -- Tickets belong to the workspace. A member loses eligibility on removal.
    return query select c.user_id,'support'::text,'support_reply'::text,w.id::text
      from public.ticket_messages m join public.tickets t on t.id=m.ticket_id
      join public.workspaces w on w.id=t.workspace_id and not w.suspended
      join public.users c on c.user_id=w.owner_id or exists(select from public.members b
        where b.user_id=c.user_id and b.workspace_id=w.id)
      where m.id=keypart::uuid and m.author<>c.user_id and (p_user is null or c.user_id=p_user);
  elsif topic='invite' then
    -- The invitation itself is only readable after the app's mailbox challenge.
    -- No workspace, sender, email or invitation identifier leaves the server.
    return query select i.recipient_id,'invitations'::text,'invitation'::text,''::text
      from public.invites i join public.users c on c.user_id=i.recipient_id
      join auth.users u on u.id=c.user_id and lower(u.email)=lower(i.email) and u.email_confirmed_at is not null
      where i.id=keypart::uuid and i.status='Pending' and (p_user is null or i.recipient_id=p_user)
        and mushavo_internal.workspace_writable(i.workspace_id);
  elsif topic='release' then
    return query select distinct d.recipient,'updates'::text,'update'::text,''::text
      from mushavo_internal.android_push_devices d
      cross join (select * from mushavo_internal.android_release_history order by revision desc limit 1) a
      where (p_user is null or d.recipient=p_user) and a.revision=keypart::integer and a.mode<>'off'
        and string_to_array(d.version,'.')::int[] < string_to_array(a.version,'.')::int[];
  end if;
end $$;

-- Use the most recently active opted-in phone's time zone per category when
-- the workspace has no reminder setting. Push does not enable or require email.
-- One daily reminder per workspace even if several bills fall due together.
create function mushavo_internal.android_scheduled_events(p_clock timestamptz,
  p_user uuid default null,p_space text default null)
returns table(recipient uuid,kind text,route text,reference text,event text)
language sql stable security invoker set search_path='' as $$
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
  select x.uid,'bills'::text,'bill_due'::text,x.wid::text,'due:'||x.wid||':'||clock.local_now::date
    from spaces x cross join lateral (select p_clock at time zone x.tz as local_now) clock
    where x.category='bills' and x.workspace_kind in ('Personal','Family')
      and mushavo_internal.workspace_writable(x.wid) and clock.local_now::time>=x.local_time
      and exists (
        select from public.bills b
        cross join lateral mushavo_internal.slots(b.id,clock.local_now::date,clock.local_now::date+b.reminder) s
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
$$;

create or replace function mushavo_internal.check_android_event(p_recipient uuid,p_kind text,p_route text,
  p_reference text,p_event text,p_version text,p_session uuid) returns boolean
language plpgsql stable security invoker set search_path='' as $$
begin
  if p_kind in ('bills','support') and not exists(
    select from public.workspaces w where w.id::text=p_reference and not w.suspended and
      (w.owner_id=p_recipient or exists(select from public.members m
        where m.workspace_id=w.id and m.user_id=p_recipient and (not m.invitation_membership or exists(
          select from mushavo_internal.invitation_mailboxes v join auth.users u
            on u.id=v.user_id and lower(u.email)=v.email
          where v.user_id=m.user_id and v.session_id=p_session)))))
    then return false; end if;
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
end $$;

create or replace function mushavo_internal.collect_android_push() returns void
language plpgsql security invoker set search_path='' as $$
declare pending record; target record;
begin
  if not exists(select from mushavo_internal.android_push_config where enabled) then return; end if;
  for pending in select * from mushavo_internal.android_changes order by id
    limit 250 for update skip locked loop
    begin
      if pending.recorded_at>now()-interval '1 day' then
        for target in select * from mushavo_internal.android_change_targets(pending.event) loop
          perform mushavo_internal.queue_android_push(target.recipient,target.kind,target.route,
            target.reference,pending.event,now(),pending.recorded_at+interval '1 day');
        end loop;
      end if;
      delete from mushavo_internal.android_changes where id=pending.id;
    exception when others then
      raise warning 'Android change % deferred (%)',pending.id,sqlstate;
    end;
  end loop;
  if not exists(select from mushavo_internal.android_push_devices) then return; end if;
  for target in select * from mushavo_internal.android_scheduled_events(now()) loop
    perform mushavo_internal.queue_android_push(target.recipient,target.kind,target.route,target.reference,target.event);
  end loop;
end $$;

-- All automatic notification text is fixed. Never interpolate source data
-- into a lock-screen message. Opening the app checks access again.
create or replace function mushavo_internal.android_event_copy(p_route text) returns jsonb
language sql immutable security invoker set search_path='' as $$
  select jsonb_build_object('title',title,'body',body)
  from (values
    ('bill_due','Bill reminder','Check your upcoming bills in Mushavo Budget.'),
    ('payment_submitted','Payment submitted','Your payment is awaiting review.'),
    ('payment_approved','Payment reviewed','Open Mushavo Budget to see your payment status.'),
    ('payment_declined','Payment reviewed','Open Mushavo Budget to see your payment status.'),
    ('expiring','Renewal reminder','Your subscription is ending soon. Check your renewal options.'),
    ('expired','Subscription update','Your subscription has ended. Open your workspace to review it.'),
    ('support_reply','Support reply','You have a new reply from Mushavo Budget support.'),
    ('invitation','Workspace invitation','Open Mushavo Budget to check your invitations.'),
    ('update','App update','A newer version of Mushavo Budget is available.'),
    ('staff_review','Payment review','A payment is waiting for review.'),
    ('staff_instructions','Payment instructions','A customer has requested payment instructions.'),
    ('staff_enquiry','New enquiry','Open the staff console to review a new enquiry.'),
    ('staff_ticket','Support ticket','A support ticket needs your attention.'),
    ('staff_deletion','Account request','An account deletion request needs review.'),
    ('staff_config','Admin settings','Staff access, pricing or payment settings have changed.'),
    ('staff_signup','New registration','A customer has joined Mushavo Budget.'),
    ('staff_digest','Daily summary','Open the staff console for the latest activity summary.'),
    ('staff_mail','Email delivery','Check the staff console for emails that need review.')
  ) as messages(route,title,body) where route=p_route
$$;
revoke all on function mushavo_internal.android_change_targets(text,uuid),
  mushavo_internal.android_scheduled_events(timestamptz,uuid,text),
  mushavo_internal.collect_android_push(),
  mushavo_internal.check_android_event(uuid,text,text,text,text,text,uuid),
  mushavo_internal.android_event_copy(text)
  from public,anon,authenticated,service_role;
commit;

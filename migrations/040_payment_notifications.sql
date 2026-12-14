begin;

-- All mail work runs after commit, on the existing scheduler. Re-enable explicitly
-- after installation or recovery. Never restore the switch, queue or event stamps.
create table mushavo_internal.payment_mail_config (
  singleton boolean primary key default true check (singleton),
  enabled_at timestamptz
);
insert into mushavo_internal.payment_mail_config default values;

-- A draft can be days old when its reference is submitted. created_at cannot
-- distinguish that transition from a payment already waiting before activation.
create table mushavo_internal.payment_review_entry (
  invoice_id uuid primary key references public.invoices on delete cascade,
  entered_at timestamptz not null default now()
);
create table mushavo_internal.payment_mail (
  id uuid primary key default gen_random_uuid(),
  invoice_id uuid not null references public.invoices on delete cascade,
  recipient uuid not null references auth.users on delete cascade,
  kind text not null check(kind in ('review','declined','purchase','places')),
  state text not null default 'waiting' check(state in ('waiting','sending','sent','unknown','failed','cancelled')),
  created_at timestamptz not null default now(), next_attempt timestamptz not null default now(),
  attempts int not null default 0, lease uuid, leased_at timestamptz, provider_id text,
  unique(invoice_id,recipient,kind)
);
create index payment_mail_due on mushavo_internal.payment_mail(next_attempt) where state='waiting';
create index payment_mail_reviewed on public.invoices(reviewed_at) where status in ('Approved','Declined');
alter table mushavo_internal.payment_mail_config enable row level security;
alter table mushavo_internal.payment_review_entry enable row level security;
alter table mushavo_internal.payment_mail enable row level security;
revoke all on mushavo_internal.payment_mail_config, mushavo_internal.payment_review_entry,
  mushavo_internal.payment_mail from public,anon,authenticated,service_role;

-- Record just the transition time. A notification failure must never reject
-- an otherwise valid submission. No recipients, mail leases or HTTP calls here.
create function mushavo_internal.mark_payment_review() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if tg_op='UPDATE' and old.status='In review' then return null; end if;
  if exists(select from mushavo_internal.payment_mail_config where enabled_at<=now()) then
    insert into mushavo_internal.payment_review_entry(invoice_id) values(new.id) on conflict do nothing;
  end if;
  return null;
exception when others then
  raise warning 'Payment notification stamp unavailable (SQLSTATE %)',sqlstate;
  return null;
end $$;
create trigger payment_review_entered after insert or update of status on public.invoices
  for each row when (new.status='In review') execute function mushavo_internal.mark_payment_review();

-- Authorization, ownership and current invoice status are checked both when
-- discovering events and again when leasing. Store IDs, never email addresses.
create function mushavo_internal.payment_mail_candidates(p_clock timestamptz)
returns table(invoice_id uuid,recipient uuid,kind text,workspace_id uuid)
language sql stable set search_path='' as $$
  with enabled as (
    select greatest(enabled_at,p_clock-interval '7 days') as since
      from mushavo_internal.payment_mail_config where singleton and enabled_at<=p_clock
  )
  select i.id,s.user_id,'review'::text,null::uuid
    from enabled c
    join mushavo_internal.payment_review_entry e on e.entered_at between c.since and p_clock
    join public.invoices i on i.id=e.invoice_id and i.status='In review'
    join public.staff s on s.role in ('Finance','Super Admin') and s.user_id<>i.user_id
    join auth.users u on u.id=s.user_id and u.email_confirmed_at is not null
      and nullif(btrim(u.email),'') is not null and u.deleted_at is null
      and not coalesce(u.is_anonymous,false) and (u.banned_until is null or u.banned_until<=p_clock)
  union all
  select i.id,i.user_id,event.kind,w.id
    from enabled c
    join public.invoices i on i.status in ('Approved','Declined') and i.reviewed_at between c.since and p_clock
    join public.users cu on cu.user_id=i.user_id
    join auth.users u on u.id=cu.user_id and u.email_confirmed_at is not null and mushavo_internal.is_customer_signup(u)
    join public.workspaces w on w.owner_id=i.user_id and not w.suspended and w.id=case
        when i.status='Declined' and i.purchase_type='new' and i.workspace_id is null then i.source_workspace_id
        else i.workspace_id end
    cross join lateral (select case
      when i.status='Declined' then 'declined'
      when i.purchase_type='seats' then 'places'
      when i.purchase_type='new' then 'purchase'
      -- Exact complement of 038's Personal renewal rule. A first paid
      -- Personal term also uses the renew action, but must get one receipt.
      when i.plan='Personal' and i.purchase_type='renew' and not exists(
        select from mushavo_internal.billing_history h where h.workspace_id=w.id and h.plan='Personal'
          and h.invoice_id is distinct from i.id and h.paid_through<=i.term_start
      ) then 'purchase'
    end as kind) event
   where event.kind is not null and not exists(select from public.staff s where s.user_id=i.user_id)
     and (i.status='Declined' or (
       i.receipt is not null and i.amount>0 and i.plan=w.kind and i.term_end is not null
       and exists(select from mushavo_internal.billing_history h where h.invoice_id=i.id
         and h.workspace_id=w.id and h.purchase_type=i.purchase_type and h.plan=i.plan
         and h.currency=i.currency and h.amount=i.amount)
       and not exists(select from mushavo_internal.subscription_mail d where d.invoice_id=i.id)
     ))
$$;

create function mushavo_internal.enqueue_payment_mail() returns boolean
language plpgsql set search_path='' as $$
begin
  update mushavo_internal.payment_mail set state='unknown',lease=null
    where state='sending' and leased_at<now()-interval '10 minutes';
  delete from mushavo_internal.payment_mail where created_at<now()-interval '30 days';
  delete from mushavo_internal.payment_review_entry where entered_at<now()-interval '7 days';
  if not exists(select from mushavo_internal.payment_mail_config where enabled_at<=now()) then return false; end if;
  insert into mushavo_internal.payment_mail(invoice_id,recipient,kind)
    select invoice_id,recipient,kind from mushavo_internal.payment_mail_candidates(now())
    on conflict do nothing;
  update mushavo_internal.payment_mail d set state='cancelled'
    where d.state='waiting' and not exists(
      select from mushavo_internal.payment_mail_candidates(now()) c
      where c.invoice_id=d.invoice_id and c.recipient=d.recipient and c.kind=d.kind);
  return exists(select from mushavo_internal.payment_mail where state='waiting' and next_attempt<=now());
end $$;

create or replace function mushavo_internal.reminder_tick() returns void
language plpgsql security definer set search_path='' as $$
declare subscription_due boolean:=false; payment_due boolean:=false;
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
  if not subscription_due and not payment_due
    and not exists(select from mushavo_internal.reminder_deliveries where state='waiting' and next_attempt<=now())
    and exists(select from mushavo_internal.reminder_transport where probed_at>now()-interval '6 hours') then return; end if;
  perform mushavo_internal.dispatch_reminder_worker();
end $$;

-- Keep the same private worker contract and the existing scheduler credential.
-- 038 still handles all three expiry notices and all genuine renewal receipts.
alter function public.claim_subscription_mail(text) set schema mushavo_internal;
alter function public.finish_subscription_mail(uuid,uuid,text,text) set schema mushavo_internal;
create function public.claim_subscription_mail(p_token text) returns jsonb
language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare msg jsonb; d mushavo_internal.payment_mail; wid uuid;
begin
  -- This call validates the scheduler token even when its own queue is empty.
  msg:=mushavo_internal.claim_subscription_mail(p_token);
  if msg is not null then return msg; end if;
  if not exists(select from mushavo_internal.payment_mail where state='waiting' and next_attempt<=now())
    then return null; end if;
  select q.id,c.workspace_id into d.id,wid
    from mushavo_internal.payment_mail q
    join mushavo_internal.payment_mail_candidates(now()) c using(invoice_id,recipient,kind)
    where q.state='waiting' and q.next_attempt<=now()
    order by q.next_attempt,q.id limit 1 for update of q skip locked;
  if not found then return null; end if;
  update mushavo_internal.payment_mail q set state='sending',leased_at=now(),lease=gen_random_uuid(),attempts=q.attempts+1
    where q.id=d.id returning q.* into d;
  select jsonb_build_object('id',d.id,'lease',d.lease,'kind',d.kind,'to',lower(u.email)) ||
    case when d.kind='review' then jsonb_build_object('invoice',i.id,'no_charge',i.amount=0)
         when d.kind='declined' then jsonb_build_object('invoice',i.id,'workspace',wid,'no_charge',i.amount=0)
         else jsonb_build_object('workspace',wid,'receipt',i.receipt,'approved_at',i.reviewed_at,
           'amount',i.amount::text,'currency',i.currency,'plan',i.plan,'cycle',i.cycle,
           'paid_through',i.term_end,'timezone',coalesce(pref.timezone,home.timezone,'UTC')) end
    into strict msg
    from public.invoices i join auth.users u on u.id=d.recipient
    left join public.reminder_preferences pref on pref.workspace_id=wid and pref.recipient=u.id
    left join public.workspaces personal on personal.owner_id=u.id and personal.kind='Personal'
    left join public.reminder_preferences home on home.workspace_id=personal.id and home.recipient=u.id
    where i.id=d.invoice_id;
  return msg;
end $$;
create function public.finish_subscription_mail(p_id uuid,p_lease uuid,p_state text,p_provider text) returns void
language plpgsql security definer set search_path='' as $$
begin
  update mushavo_internal.payment_mail set
    state=case when p_state='retry' then case when attempts<4 then 'waiting' else 'failed' end else p_state end,
    next_attempt=now()+interval '5 minutes'*attempts,provider_id=left(p_provider,160),lease=null
    where id=p_id and lease=p_lease and state='sending' and p_state in ('sent','retry','unknown','failed');
  if not found then perform mushavo_internal.finish_subscription_mail(p_id,p_lease,p_state,p_provider); end if;
end $$;

revoke all on function mushavo_internal.mark_payment_review(),mushavo_internal.payment_mail_candidates(timestamptz),
  mushavo_internal.enqueue_payment_mail(),mushavo_internal.claim_subscription_mail(text),
  mushavo_internal.finish_subscription_mail(uuid,uuid,text,text),public.claim_subscription_mail(text),
  public.finish_subscription_mail(uuid,uuid,text,text) from public,anon,authenticated,service_role;
grant execute on function public.claim_subscription_mail(text),public.finish_subscription_mail(uuid,uuid,text,text) to service_role;
notify pgrst,'reload schema';
commit;

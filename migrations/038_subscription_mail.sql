begin;
-- Installation and data recovery both start with outbound subscription mail off.
-- Reuse the five-minute scheduler. No mail or queue work in the payment transaction.
create table mushavo_internal.subscription_mail_config (
  singleton boolean primary key default true check(singleton),
  enabled_at timestamptz
);
insert into mushavo_internal.subscription_mail_config default values;
create table mushavo_internal.subscription_mail (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces on delete cascade,
  owner_id uuid not null references auth.users on delete cascade,
  kind text not null check(kind in ('three_days','one_day','expired','approved')),
  term_end timestamptz not null,
  invoice_id uuid unique references public.invoices on delete cascade,
  created_at timestamptz not null default now(),
  state text not null default 'waiting' check(state in ('waiting','sending','sent','unknown','failed','cancelled')),
  next_attempt timestamptz not null default now(), attempts int not null default 0,
  lease uuid, leased_at timestamptz, provider_id text,
  check ((kind='approved')=(invoice_id is not null))
);
-- One warning per term, even if the worker restarts or the owner's time zone changes.
create unique index subscription_mail_term on mushavo_internal.subscription_mail(workspace_id,term_end,kind)
  where invoice_id is null;
create index subscription_mail_due on mushavo_internal.subscription_mail(next_attempt) where state='waiting';
create index subscription_mail_expiry on public.workspaces(paid_through) where plan<>'Free' and not suspended;
create index subscription_mail_reviews on public.invoices(reviewed_at) where purchase_type='renew' and status='Approved';
alter table mushavo_internal.subscription_mail_config enable row level security;
alter table mushavo_internal.subscription_mail enable row level security;
revoke all on mushavo_internal.subscription_mail_config,mushavo_internal.subscription_mail from public,anon,authenticated,service_role;

-- The same eligibility rules are applied at discovery and again just before handoff.
-- Calendar days use the owner's workspace zone, then their personal zone, then UTC.
create function mushavo_internal.subscription_candidates(p_clock timestamptz, p_workspace uuid default null)
returns table(workspace_id uuid, owner_id uuid, kind text, term_end timestamptz, invoice_id uuid, zone text)
language sql stable set search_path='' as $$
 with enabled as (
   select enabled_at from mushavo_internal.subscription_mail_config where singleton and enabled_at<=p_clock
 ), events as (
   select w.id as wid,w.owner_id as uid,w.paid_through as ends,null::uuid as inv
   from public.workspaces w cross join enabled c
   where w.plan<>'Free' and not w.suspended and w.plan=w.kind
     and (p_workspace is null or w.id=p_workspace)
     and w.paid_through>=c.enabled_at and w.paid_through>p_clock-interval '24 hours'
     and w.paid_through<p_clock+interval '5 days'
     and not exists(select from public.invoices i where i.workspace_id=w.id and i.status='In review')
   union all
   select w.id,w.owner_id,i.term_end,i.id
   from public.invoices i join public.workspaces w on w.id=i.workspace_id and w.owner_id=i.user_id
   cross join enabled c
   where i.status='Approved' and i.purchase_type='renew' and i.receipt is not null
     and i.reviewed_at>=greatest(c.enabled_at,p_clock-interval '7 days') and i.reviewed_at<=p_clock
     and i.term_end is not null and i.plan=w.kind and not w.suspended
     and (p_workspace is null or w.id=p_workspace)
     -- A first upgrade from Personal Free also uses purchase_type=renew.
     and (i.plan<>'Personal' or exists(
       select from mushavo_internal.billing_history h where h.workspace_id=w.id and h.plan='Personal'
         and h.invoice_id is distinct from i.id and h.paid_through<=i.term_start))
 ), recipients as (
   select e.*,coalesce(pref.timezone,home.timezone,'UTC') as tz from events e
   join public.users cu on cu.user_id=e.uid
   join auth.users u on u.id=e.uid and u.email_confirmed_at is not null
     and mushavo_internal.is_customer_signup(u)
   left join public.reminder_preferences pref on pref.workspace_id=e.wid and pref.recipient=e.uid
   left join public.workspaces personal on personal.owner_id=e.uid and personal.kind='Personal'
   left join public.reminder_preferences home on home.workspace_id=personal.id and home.recipient=e.uid
   where u.email is not null and not exists (select from public.staff s where s.user_id=e.uid)
 )
 select r.wid,r.uid,k.event,r.ends,r.inv,r.tz from recipients r
 cross join lateral (select p_clock at time zone r.tz as local_now,r.ends at time zone r.tz as local_end) t
 cross join lateral (select case
   when r.inv is not null then 'approved'
   when r.ends<=p_clock then 'expired'
   -- Send by 09:00 or the expiry clock time if earlier. Never catch up on the wrong day.
   when t.local_now::time>=least(time '09:00',t.local_end::time) then
     case t.local_end::date-t.local_now::date when 3 then 'three_days' when 1 then 'one_day' end
   end as event) k where k.event is not null
$$;

-- Display the current like-for-like price, never a historical charge. Mirror quote_values
-- for a full term, including the price catalogue's included places and Business term rates.
create function mushavo_internal.subscription_payload(d mushavo_internal.subscription_mail, p_zone text)
returns jsonb language plpgsql stable set search_path='' set timezone='UTC' as $$
declare
 w public.workspaces; i public.invoices; price public.prices; included int;
 cur text; v_cycle text; extra int; months int; total numeric; rate numeric; addr text;
begin
 select * into strict w from public.workspaces where id=d.workspace_id and owner_id=d.owner_id;
 select lower(email) into strict addr from auth.users where id=d.owner_id;
 if d.kind='approved' then
   select * into strict i from public.invoices where id=d.invoice_id and workspace_id=w.id and user_id=w.owner_id and status='Approved';
   total:=i.amount; cur:=i.currency; v_cycle:=i.cycle;
 else
   v_cycle:=case when w.next_seats_at<=now() then w.next_cycle else w.billing_cycle end;
   cur:=case when w.next_seats_at<=now() then w.next_currency else w.billing_currency end;
   select p.* into price from public.prices p where p.plan=w.kind and p.active
     and p.cycle=v_cycle and p.currency=cur;
   if found then
     select coalesce(price.included_seats,c.included_seats) into included from public.billing_catalog c where c.plan=w.kind;
     extra:=greatest(0,(case when w.kind='Personal' then 1 else mushavo_internal.effective_workspace_seats(w.id) end)-included);
     months:=case v_cycle when 'Annual' then 12 else 1 end;
     rate:=case when w.kind='Business' then coalesce(price.term_seat_price,months*price.monthly_seat_price)
                else months*price.monthly_seat_price end;
     if extra=0 or rate is not null then
       total:=round(price.amount+extra*coalesce(rate,0),public.currency_scale(cur));
       if not public.valid_currency_amount(cur,total) then total:=null; end if;
     end if;
   end if;
 end if;
 return jsonb_build_object('id',d.id,'lease',d.lease,'kind',d.kind,'workspace',w.id,'to',addr,
   'name',coalesce(i.workspace_name,w.name),'plan',w.kind,'paid_through',d.term_end,'timezone',p_zone,
   'cycle',v_cycle,'currency',cur,'amount',total::text,'receipt',i.receipt,'approved_at',i.reviewed_at);
end $$;

create function mushavo_internal.enqueue_subscription_mail() returns boolean
language plpgsql set search_path='' as $$
begin
 update mushavo_internal.subscription_mail set state='unknown',lease=null
   where state='sending' and leased_at<now()-interval '10 minutes';
 delete from mushavo_internal.subscription_mail where created_at<now()-interval '30 days';
 if not exists(select from mushavo_internal.subscription_mail_config where enabled_at<=now()) then return false; end if;
 insert into mushavo_internal.subscription_mail(workspace_id,owner_id,kind,term_end,invoice_id)
 select workspace_id,owner_id,kind,term_end,invoice_id from mushavo_internal.subscription_candidates(now())
 on conflict do nothing;
 -- Pending payments suspend a warning without consuming it. An old term can never
 -- match the new paid-through date and is not eligible for dispatch.
 update mushavo_internal.subscription_mail d set state='cancelled'
 where d.state='waiting' and (d.created_at<now()-interval '7 days' or
   (d.kind in ('three_days','one_day') and d.term_end<=now()) or
   (d.kind='expired' and d.term_end<=now()-interval '24 hours') or
   (d.invoice_id is null and not exists(select from public.workspaces w where w.id=d.workspace_id
      and w.paid_through=d.term_end and w.owner_id=d.owner_id and w.plan<>'Free' and not w.suspended)));
 return exists(select from mushavo_internal.subscription_mail d
   join mushavo_internal.subscription_candidates(now()) c using(workspace_id,owner_id,kind,term_end)
   where d.state='waiting' and d.next_attempt<=now() and d.invoice_id is not distinct from c.invoice_id);
end $$;

create or replace function mushavo_internal.reminder_tick() returns void
language plpgsql security definer set search_path='' as $$
declare subscription_due boolean:=false;
begin
  perform mushavo_internal.enqueue_reminders();
  begin
    subscription_due:=mushavo_internal.enqueue_subscription_mail();
  exception when others then
    raise warning 'Subscription notifications deferred (SQLSTATE %)',sqlstate;
  end;
  if not subscription_due and not exists(select from mushavo_internal.reminder_deliveries where state='waiting' and next_attempt<=now())
    and exists(select from mushavo_internal.reminder_transport where probed_at>now()-interval '6 hours') then return; end if;
  perform mushavo_internal.dispatch_reminder_worker();
end $$;

create function public.claim_subscription_mail(p_token text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare d mushavo_internal.subscription_mail; zone_name text;
begin
 if not public.reminder_job_authorized(p_token) then raise insufficient_privilege; end if;
 if not exists(select from mushavo_internal.subscription_mail where state='waiting' and next_attempt<=now())
   then return null; end if;
 select q.id,c.zone into d.id,zone_name
 from mushavo_internal.subscription_mail q
 join mushavo_internal.subscription_candidates(now()) c using(workspace_id,owner_id,kind,term_end)
 where q.state='waiting' and q.next_attempt<=now() and q.invoice_id is not distinct from c.invoice_id
 order by (q.kind='approved') desc,q.next_attempt,q.id limit 1 for update of q skip locked;
 if not found then return null; end if;
 update mushavo_internal.subscription_mail q set state='sending',leased_at=now(),lease=gen_random_uuid(),attempts=q.attempts+1
   where q.id=d.id returning q.* into d;
 return mushavo_internal.subscription_payload(d,zone_name);
end $$;
create function public.finish_subscription_mail(p_id uuid,p_lease uuid,p_state text,p_provider text) returns void
language sql security definer set search_path='' as $$
 update mushavo_internal.subscription_mail set
   state=case when p_state='retry' then case when attempts<4 then 'waiting' else 'failed' end else p_state end,
   next_attempt=now()+interval '5 minutes'*attempts,provider_id=left(p_provider,160),lease=null
 where id=p_id and lease=p_lease and state='sending' and p_state in('sent','retry','unknown','failed')
$$;
revoke all on function mushavo_internal.subscription_candidates(timestamptz,uuid),
 mushavo_internal.subscription_payload(mushavo_internal.subscription_mail,text),
 mushavo_internal.enqueue_subscription_mail(),public.claim_subscription_mail(text),
 public.finish_subscription_mail(uuid,uuid,text,text) from public,anon,authenticated,service_role;
grant execute on function public.claim_subscription_mail(text),public.finish_subscription_mail(uuid,uuid,text,text) to service_role;
notify pgrst,'reload schema';
commit;

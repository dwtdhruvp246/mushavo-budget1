begin;

-- Both discovery and delivery use these functions. A review remains visible
-- in the staff console, but only a verified Finance reviewer gets the email.
-- The customer half and the subscription queue already exclude all staff.
create or replace function mushavo_internal.payment_mail_candidates(p_clock timestamptz)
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
    join public.staff s on s.role='Finance' and s.user_id<>i.user_id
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

-- A staff member may also have a customer identity. Retain their opt-in
-- and continue to handle requested verification codes separately.
create or replace function mushavo_internal.reminder_candidates(p_time timestamptz,p_pref uuid default null)
returns table(preference uuid,bill_id uuid,nominal date,local_day date) language sql stable set search_path='' as $$
 select rp.id,b.id,s.nominal,clock.local_now::date from public.reminder_preferences rp
 join public.workspaces w on w.id=rp.workspace_id join public.users admitted on admitted.user_id=rp.recipient
 join auth.users u on u.id=rp.recipient join public.bills b on b.workspace_id=w.id and not b.paused and not b.purchase
 cross join lateral(select p_time at time zone rp.timezone as local_now) clock
 cross join lateral mushavo_internal.slots(b.id,clock.local_now::date,clock.local_now::date+b.reminder) s
 where rp.enabled
 and not exists(select from public.staff s where s.user_id=rp.recipient and s.role='Super Admin')
 and (p_pref is null or rp.id=p_pref) and clock.local_now::time>=rp.local_time and rp.verified_address_hash=sha256(convert_to(lower(u.email),'UTF8'))
 and mushavo_internal.workspace_writable(w.id) and ((w.kind='Personal' and w.owner_id=rp.recipient)
   or (w.kind='Family' and b.responsible=rp.recipient and (w.owner_id=rp.recipient or exists(select from public.members m where m.workspace_id=w.id and m.user_id=rp.recipient))))
 and (w.kind<>'Personal' or (w.plan<>'Free' and w.paid_through>p_time) or not exists(select from mushavo_internal.free_items(w.id) f where f.id=b.id and not f.active))
 and s.amount>coalesce((select sum(p.amount) from public.payments p where p.bill_id=b.id and p.due_date=s.nominal and p.voided_at is null),0)
$$;

-- Invalidate only unclaimed notifications. Preserve provider history,
-- in-progress leases, requested verification codes and customer mail.
update mushavo_internal.payment_mail m set state='cancelled'
  from public.staff s where m.recipient=s.user_id and s.role='Super Admin'
    and m.state='waiting' and m.kind='review';
update mushavo_internal.reminder_deliveries d set state='cancelled'
  from public.reminder_preferences p join public.staff s on s.user_id=p.recipient
  where d.preference=p.id and s.role='Super Admin' and d.kind='due' and d.state='waiting';

commit;

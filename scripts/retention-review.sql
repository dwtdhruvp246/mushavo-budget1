-- Run as an authorised database operator in a fresh session. Keep the results
-- in a restricted register. These are review candidates, never disposal orders.
-- Reconcile the register before acting. Record decisions and legal or dispute
-- holds separately and recheck exceptions at least every 90 days.
begin transaction read only;
set local time zone 'Africa/Harare';

with completed as (
  -- An account request covers every workspace it owned. The request date and
  -- the end of the cancellation window are not the actual date of closure.
  select c.kind, c.id, c.workspace_id, max(e.at)::date as completed_on
  from mushavo_internal.closures c
  left join mushavo_internal.closure_events e
    on e.request_id=c.id and e.action='Completed'
  where c.kind in ('account','workspace') and c.status='Completed'
  group by c.kind,c.id,c.workspace_id
), support as (
  -- Neither source records closed_at. Age is an initial filter only, even
  -- where the last visible reply happened to coincide with closure.
  select 'ticket' as kind,t.id,greatest(t.created_at,max(m.created_at))::date as activity
  from public.tickets t left join public.ticket_messages m on m.ticket_id=t.id
  where t.status='Closed' group by t.id,t.created_at
  union all
  select 'support enquiry',q.id,q.created_at::date
  from public.enquiries q where q.status='Closed' and q.topic='Support'
), invoice_age as (
  -- Restrict Finance screening to Mushavo's own approved subscription
  -- invoices. The last statutory entry may be in a separate accounting book.
  select i.id,greatest(i.created_at::date,i.payment_date,i.reviewed_at::date) as activity
  from public.invoices i where i.status='Approved'
), candidates as (
  select 'initial review' as review,c.kind as source,c.id as reference,
    c.completed_on as evidence_date,c.completed_on+30 as check_date,
    case when c.completed_on is null then 'Confirm missing completion date'
         when c.completed_on+30<current_date then 'Check for outstanding initial review'
         else 'Review within 30 days of completion' end as next_step
  from completed c
  union all
  select 'restricted history',c.kind,c.id,c.completed_on,
    (c.completed_on+interval '24 months')::date,'Review restricted financial and audit records'
  from completed c where (c.completed_on+interval '24 months')::date<=current_date
  union all
  -- Account-wide closure detaches owner IDs. A detached workspace without a
  -- separate request needs reconciliation. Do not infer its former owner.
  select 'reconcile closure','workspace',w.id,null::date,null::date,
    'Confirm parent request and completion date in the restricted register'
  from public.workspaces w where w.owner_id is null
    and not exists (select from completed c where c.kind='workspace' and c.workspace_id=w.id)
  union all
  select 'support age screen',s.kind,s.id,s.activity,(s.activity+interval '12 months')::date,
    'Confirm actual closure date before applying the 12-month review'
  from support s where s.activity is null or (s.activity+interval '12 months')::date<=current_date
  union all
  select 'finance age screen','subscription invoice',i.id,i.activity,(i.activity+interval '6 years')::date,
    'Finance to confirm tax applicability and six years from the last accounting entry'
  from invoice_age i where i.activity is null or (i.activity+interval '6 years')::date<=current_date
)
select review,source,reference,evidence_date,check_date,next_step
from candidates order by check_date nulls first,review,source,reference;
rollback;

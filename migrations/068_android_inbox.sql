begin;

-- A notification tap contains a dispatch UUID only. Re-read the current
-- signed-in owner's results here, without placing private details in FCM.
create function mushavo_internal.android_inbox(p_id uuid,p_offset integer)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  actor uuid:=auth.uid();
  sid text:=auth.jwt()->>'session_id';
  access_state jsonb:=public.app_access();
  customer boolean:=(access_state->>'customer')::boolean is true;
  staff_member boolean:=(access_state->>'staff_role') is not null;
  result jsonb;
begin
  if actor is null or sid is null or not (customer or staff_member)
    or (access_state->>'staff_mfa_required')::boolean is true
    or not mushavo_internal.push_identity(actor)
    or not exists(select from auth.sessions s where s.user_id=actor and s.id::text=sid
      and (s.not_after is null or s.not_after>now()))
    then raise insufficient_privilege using message='Sign in again to view your notifications.'; end if;
  if p_offset is null or p_offset<0 or (p_id is not null and p_offset<>0)
    then raise invalid_parameter_value using message='Choose a valid inbox page.'; end if;

  with
  -- A submitted-payment alert may be opened after a decision. Resolve the
  -- original invoice from the private event and show its latest state.
  tapped_payment as (
    select split_part(q.event,':',2) as invoice_key
      from mushavo_internal.android_push_queue q
      where p_id is not null and q.id=p_id and q.recipient=actor and q.kind='payments'
        and q.route in ('payment_submitted','payment_approved','payment_declined')
        and split_part(q.event,':',1)='payment'
        and (q.state='accepted' or (q.state='sending' and q.lease_until>now()))
  ),
  -- Use the immutable recipient captured for each dispatch. Never rebuild
  -- historical audiences from today's plan, email or device ownership. An
  -- immediate tap may race the sender's acknowledgement on the same delivery.
  delivered as (
    select distinct on (q.announcement) q.id,q.announcement
      from mushavo_internal.android_push_queue q
      where q.recipient=actor and q.kind='announcements' and q.route='announcement'
        and q.announcement is not null and (p_id is null or p_id=q.id)
        and (q.state='accepted' or (p_id=q.id and q.state='sending' and q.lease_until>now()))
      order by q.announcement,q.completed_at,q.id
  ),
  messages as (
    select d.id,a.expanded_at as stamp,
      jsonb_build_object('id',d.id,'kind','announcements','route','announcement',
        'created_at',a.expanded_at,'title',a.title,'body',a.body) as entry
      from delivered d join mushavo_internal.android_announcements a on a.id=d.announcement
      where a.cancelled_at is null and a.expanded_at<=now()
        and a.scheduled_at between now()-interval '90 days' and now()
        and case a.audience when 'staff' then staff_member when 'individual' then a.target=actor
          when 'all' then true else customer end
    union all
    -- Read the purchaser's own transactions even if this phone never opted
    -- into push. Staff review authority is intentionally irrelevant here.
    select i.id,coalesce(i.reviewed_at,i.created_at),
      jsonb_build_object(
        'id',i.id,'kind','payments','created_at',coalesce(i.reviewed_at,i.created_at),
        'route',case i.status when 'Approved' then 'payment_approved'
          when 'Declined' then 'payment_declined' else 'payment_submitted' end,
        'title',case when i.amount=0 then 'Request ' else 'Payment ' end ||
          case i.status when 'Approved' then 'approved' when 'Declined' then 'declined' else 'submitted' end,
        'body',case when i.amount=0 then 'Your no-charge request ' else 'Your payment ' end ||
          case i.status when 'Approved' then 'was approved.' when 'Declined' then 'was declined.'
            else 'is awaiting review.' end,
        'workspace_id',w.id,'workspace_name',coalesce(nullif(i.workspace_name,''),w.name),
        'plan',i.plan,'cycle',i.cycle,'amount',i.amount::text,'currency',i.currency,'status',i.status,
        'review_reason',case when i.status='Declined' then i.review_reason end,
        'receipt',case when i.status='Approved' then i.receipt end,
        'submitted_at',i.created_at,'reviewed_at',i.reviewed_at,'payment_date',i.payment_date,
        'term_start',i.term_start,'term_end',i.term_end,'seats',i.seats,'method',i.method)
      from public.invoices i join public.workspaces w on w.id=coalesce(i.workspace_id,
        case when i.purchase_type='new' and i.status<>'Approved' then i.source_workspace_id end)
      where customer and i.user_id=actor and w.owner_id=actor and not w.suspended
        and i.status in ('In review','Approved','Declined')
        and (i.status<>'Approved' or i.receipt is not null)
        and (p_id is null or i.id=p_id or i.id::text=(select invoice_key from tapped_payment))
  ),
  page as (
    select id,stamp,entry from messages order by stamp desc nulls last,id desc
    limit 21 offset p_offset
  )
  select jsonb_build_object(
    'items',coalesce((select jsonb_agg(r.entry order by r.stamp desc nulls last,r.id desc)
      from (select * from page order by stamp desc nulls last,id desc limit 20) r),'[]'::jsonb),
    'has_more',(select count(*)>20 from page))
    into result;
  return result;
end $$;

create function public.android_inbox(p_id uuid default null,p_offset integer default 0)
returns jsonb language sql stable security invoker set search_path=''
return mushavo_internal.android_inbox(p_id,p_offset);
revoke all on function public.android_inbox(uuid,integer),mushavo_internal.android_inbox(uuid,integer)
  from public,anon,authenticated,service_role;
grant execute on function public.android_inbox(uuid,integer),mushavo_internal.android_inbox(uuid,integer)
  to authenticated;

-- Keep migration 063's staff and MFA boundaries for both new phone actions.
create or replace function public.check_app_request()
returns void language plpgsql stable security invoker set search_path='' as $$
declare access_record jsonb; endpoint text;
begin
  if current_user<>'authenticated' then return; end if;
  access_record:=public.app_access();
  endpoint:=trim(both '/' from coalesce(current_setting('request.path',true),''));
  if (access_record->>'staff_mfa_required')::boolean then
    if endpoint='rpc/app_access' then return; end if;
    if endpoint in ('rpc/staff_navigation','rpc/staff_ticket_reply','rpc/staff_finance_navigation','rpc/staff_finance_report','rpc/close_payment_request','rpc/staff_invoice_detail','rpc/staff_directory_detail','rpc/staff_price_detail','rpc/staff_payment_methods','rpc/save_payment_method',
      'rpc/staff_notifications','rpc/read_staff_notifications','rpc/save_staff_notification_preferences','rpc/staff_alert_detail',
      'rpc/android_release_settings','rpc/save_android_release',
      'rpc/android_push_device','rpc/android_push_centre','rpc/preview_android_announcement','rpc/post_android_announcement','rpc/cancel_android_announcement',
      'rpc/android_inbox','rpc/android_push_test')
       or (access_record->>'customer')::boolean is not true then
      raise sqlstate 'PT403' using message='Verify your staff sign-in.', detail='staff_mfa_required';
    end if;
  end if;
  if (access_record->>'customer')::boolean then return; end if;
  if access_record->>'staff_role' is null then
    raise sqlstate 'PT403' using message='Access to this account is unavailable.';
  end if;
  if endpoint not in('rpc/app_access','rpc/staff_navigation','rpc/staff_ticket_reply','rpc/staff_finance_navigation','rpc/staff_finance_report','rpc/close_payment_request','staff','prices','billing_catalog','enquiries','tickets','ticket_messages',
     'invoices','rpc/platform_directory','rpc/staff_grant','rpc/review_invoice','rpc/billing_review','rpc/staff_family_allowance','rpc/customer_access_directory',
     'rpc/staff_invoice_detail','rpc/staff_directory_detail','rpc/staff_price_detail','rpc/staff_payment_methods','rpc/save_payment_method',
      'rpc/staff_notifications','rpc/read_staff_notifications','rpc/save_staff_notification_preferences','rpc/staff_alert_detail',
      'rpc/android_release_notice','rpc/android_release_settings','rpc/save_android_release',
      'rpc/android_push_device','rpc/android_push_centre','rpc/preview_android_announcement','rpc/post_android_announcement','rpc/cancel_android_announcement',
      'rpc/android_inbox','rpc/android_push_test')
    then raise sqlstate 'PT403' using message='This account has staff access. Open the staff console.'; end if;
end $$;
notify pgrst,'reload schema';
commit;

begin;

-- Read the original decisions. A confirmed invoice and its history row
-- describe one action. Existing term snapshots are evidence, never actions.
create function mushavo_internal.staff_subscription_activity(p_query text,p_offset integer)
returns jsonb language plpgsql stable security definer set search_path='' set timezone='UTC' as $$
declare
  needle text:=lower(trim(p_query));
  result jsonb;
begin
  perform mushavo_internal.require_session_role(array['Super Admin']);
  if p_query is null or length(p_query)>160 or p_offset is null or p_offset<0 or p_offset%20<>0 then
    raise invalid_parameter_value using message='Check the search text and page number.';
  end if;

  with events as (
    select 'grant:'||h.id as id,h.id as history_id,coalesce(r.applied_at,h.started_at) as occurred_at,
      r.operator_id,coalesce(r.owner_id,w.owner_id) as owner_id,
      coalesce(r.workspace_id,h.workspace_id) as workspace_id,
      coalesce(r.proposal->>'name',w.name) as workspace_name,
      h.plan,h.invoice_id,null::uuid as receipt
    from mushavo_internal.billing_history h
    left join mushavo_internal.staff_grant_reviews r on r.billing_history_id=h.id and r.applied_at is not null
    left join public.workspaces w on w.id=h.workspace_id
    where h.invoice_id is null and h.purchase_type='Staff grant'
    union all
    select 'invoice:'||i.id,h.id,i.reviewed_at,i.reviewed_by,i.user_id,i.workspace_id,
      coalesce(i.workspace_name,w.name),i.plan,i.id,i.receipt
    from public.invoices i
    left join mushavo_internal.billing_history h on h.invoice_id=i.id
    left join public.workspaces w on w.id=i.workspace_id
    where i.status='Approved'
  ), matches as (
    select e.*,actor.email as operator_email,customer.email as owner_email
    from events e
    left join auth.users actor on actor.id=e.operator_id and actor.deleted_at is null
    left join auth.users customer on customer.id=e.owner_id and customer.deleted_at is null
    where needle='' or strpos(lower(concat_ws(chr(10),e.workspace_name,e.workspace_id,
      e.owner_id,customer.email,e.operator_id,actor.email,e.plan,e.invoice_id,e.receipt)),needle)>0
  ), page as (
    select * from matches order by occurred_at desc nulls last,history_id desc nulls last,id desc
    limit 20 offset p_offset
  ), details as (
    select p.*,
      case when p.invoice_id is null then 'grant'
           -- Pre-015 approvals had no confirmed action or term. The migration
           -- assigned 'renew' for matching workspaces, not necessarily renewals.
           when i.term_start is null or i.term_end is null then 'approval'
           when i.purchase_type='renew' and i.plan='Personal'
             and mushavo_internal.first_personal_sale(i.id) then 'new'
           else coalesce(i.purchase_type,'approval') end as kind,
      r.reason,r.proposal->'before' as snapshot,
      coalesce(r.proposal#>>'{before,next_seats_at}',r.proposal#>>'{before,term_started_at}')::timestamptz as grant_start,
      case when r.applied_at is not null then h.started_at end as grant_time,
      i.quote_snapshot->'current_seats' as quoted_seats,
      i.term_start,coalesce(i.term_end,h.paid_through) as paid_through,coalesce(i.seats,h.seats) as seats
    from page p
    left join public.invoices i on i.id=p.invoice_id
    left join mushavo_internal.billing_history h on h.id=p.history_id
    left join mushavo_internal.staff_grant_reviews r on r.billing_history_id=h.id and r.applied_at is not null
  ), activity as (
    select d.occurred_at,d.history_id,d.id,
      jsonb_build_object(
        'id',d.id,'occurred_at',d.occurred_at,'kind',d.kind,
        'operator_id',d.operator_id,'operator_email',d.operator_email,
        'owner_id',d.owner_id,'owner_email',d.owner_email,
        'workspace_id',d.workspace_id,'workspace_name',d.workspace_name,
        'reason',d.reason,'invoice_id',d.invoice_id,'receipt',d.receipt,
        'before',case
          when d.grant_time is not null and jsonb_typeof(d.snapshot)='object' then jsonb_build_object(
            'plan',d.snapshot->'plan','seats',d.snapshot->'seats','started_at',d.grant_start,
            'paid_through',d.snapshot->'paid_through')
          when d.kind='seats' then jsonb_build_object(
            'plan',d.plan,'seats',d.quoted_seats,'started_at',d.term_start,'paid_through',d.paid_through)
          when d.kind='new' and d.plan='Personal' and d.quoted_seats='1'::jsonb and prior.plan is null
            then jsonb_build_object('plan','Free','seats',1,'started_at',null,'paid_through',null)
          when d.kind in ('grant','renew') and d.grant_time is null and prior.plan is not null then
            jsonb_build_object('plan',prior.plan,'seats',prior.seats,'started_at',prior.term_start,
              'paid_through',prior.paid_through)
          end,
        'after',jsonb_build_object('plan',d.plan,'seats',d.seats,'paid_through',d.paid_through,
          'started_at',coalesce(d.term_start,d.grant_start,d.grant_time))
      ) as item
    from details d
    -- Use the preceding entitlement for the same workspace only. Grant and
    -- seat history rows store the change time, not necessarily the term start.
    left join lateral (
      select h.plan,h.seats,h.paid_through,
        case when h.invoice_id is not null then i.term_start
             when h.purchase_type='Existing term' then h.started_at
             when r.applied_at is not null then coalesce(
               (r.proposal#>>'{before,next_seats_at}')::timestamptz,
               (r.proposal#>>'{before,term_started_at}')::timestamptz,h.started_at) end as term_start
      from mushavo_internal.billing_history h
      left join public.invoices i on i.id=h.invoice_id
      left join mushavo_internal.staff_grant_reviews r on r.billing_history_id=h.id
      where h.workspace_id=d.workspace_id and h.id<d.history_id and h.paid_through is not null
      order by h.id desc limit 1
    ) prior on true
  )
  select jsonb_build_object('role','Super Admin','offset',p_offset,'total',(select count(*) from matches),
    'rows',coalesce(jsonb_agg(item order by occurred_at desc nulls last,history_id desc nulls last,id desc),'[]'::jsonb))
    into result from activity;
  return result;
end $$;

create function public.staff_subscription_activity(p_query text,p_offset integer)
returns jsonb language sql stable security invoker set search_path=''
return mushavo_internal.staff_subscription_activity(p_query,p_offset);
revoke all on function public.staff_subscription_activity(text,integer),
  mushavo_internal.staff_subscription_activity(text,integer) from public,anon,authenticated,service_role;
grant execute on function public.staff_subscription_activity(text,integer),
  mushavo_internal.staff_subscription_activity(text,integer) to authenticated;

-- Add the RPC to the existing staff-only and second-factor request checks.
do $guard$
declare
  src text:=pg_get_functiondef('public.check_app_request()'::regprocedure);
  marker constant text:=$match$'rpc/staff_grant_apply'$match$;
begin
  if array_length(string_to_array(src,marker),1) is distinct from 3 or strpos(src,'rpc/staff_subscription_activity')>0 then
    raise exception 'Review the staff request allowlist before deploying subscription activity';
  end if;
  execute replace(src,marker,marker||$extra$,'rpc/staff_subscription_activity'$extra$);
end $guard$;
notify pgrst,'reload schema';
commit;

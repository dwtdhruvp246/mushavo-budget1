begin;

-- An initial Personal upgrade reuses the existing Free workspace and therefore
-- has the billing action 'renew'. Classify confirmed paid sales for display
-- only. Match 038/040, including prior Staff grants, even outside the report
-- period. Keep the original action for legacy invoices with incomplete history.
create function mushavo_internal.first_personal_sale(p_invoice uuid)
returns boolean language sql stable security definer set search_path='' as $$
  select exists(
    select from public.invoices i
    where i.id=p_invoice and i.plan='Personal' and i.purchase_type='renew'
      and i.status='Approved' and i.amount>0 and i.receipt is not null
      and i.term_start is not null and i.term_end is not null
      and (select public.app_access()->>'staff_role') in ('Finance','Super Admin')
      and exists(select from mushavo_internal.billing_history h
        where h.invoice_id=i.id and h.workspace_id=i.workspace_id and h.plan=i.plan
          and h.purchase_type=i.purchase_type and h.amount=i.amount and h.currency=i.currency)
      and not exists(select from mushavo_internal.billing_history h
        where h.workspace_id=i.workspace_id and h.plan='Personal'
          and h.invoice_id is distinct from i.id and h.paid_through<=i.term_start)
  )
$$;

-- Preserve 056's validation and UTC reporting window, including the
-- restriction on detailed analytics. This function reads no private history.
create function mushavo_internal.finance_window(
  p_start date, p_end date, p_plan text, p_currency text, p_offset integer, p_detail boolean
) returns table(staff_role text,from_day date,to_day date,as_of_time timestamptz)
language plpgsql stable security invoker set search_path='' set timezone='UTC' as $$
begin
  staff_role:=public.app_access()->>'staff_role';
  as_of_time:=statement_timestamp();
  if (staff_role in ('Super Admin','Finance')) is not true or
     (p_detail and staff_role<>'Super Admin') then
    raise insufficient_privilege using message='An authorised finance role and verified session are required.';
  end if;
  if p_start is null and p_end is null then
    p_start:=date_trunc('month',as_of_time)::date;
    p_end:=as_of_time::date;
  end if;
  if p_start is null or p_end is null or p_start<date '0001-01-01'
    or p_end>date '9999-12-31' or p_end<p_start then
    raise invalid_parameter_value using message='Choose a valid start and end date.';
  end if;
  if p_end-p_start>=366 or p_detail is null
    or (p_plan in ('','Personal','Family','Business')) is not true
    or (p_currency='' or public.currency_scale(p_currency) is not null) is not true
    or p_offset is null or p_offset<0 or p_offset%50<>0 or (not p_detail and p_offset<>0) then
    raise invalid_parameter_value using message='Check the report filters and choose up to 366 days.';
  end if;
  from_day:=p_start;
  to_day:=p_end;
  return next;
end $$;

-- Use the same pre-bound SQL pattern as 062. The report still reads invoices
-- under the caller's RLS. No access to the private schema or history table.
revoke all on function mushavo_internal.first_personal_sale(uuid),
  mushavo_internal.finance_window(date,date,text,text,integer,boolean)
  from public,anon,authenticated,service_role;
grant execute on function mushavo_internal.first_personal_sale(uuid),
  mushavo_internal.finance_window(date,date,text,text,integer,boolean) to authenticated;

create or replace function public.staff_finance_report(
  p_start date, p_end date, p_plan text, p_currency text, p_offset integer, p_detail boolean
) returns jsonb language sql stable security invoker
  set search_path='' set timezone='UTC' set datestyle='ISO, YMD'
return (
  with params as materialized (
    select * from mushavo_internal.finance_window(p_start,p_end,p_plan,p_currency,p_offset,p_detail)
  ), scoped as materialized (
    select i.id,i.reviewed_at,i.plan,
      case when p_detail and i.plan='Personal' and i.purchase_type='renew'
          and i.status='Approved' and i.amount>0 and i.workspace_id is not null
        then case when mushavo_internal.first_personal_sale(i.id) then 'new' else i.purchase_type end
        else i.purchase_type end as purchase_type,
      i.currency,i.amount,i.status,
      i.status='Approved' and i.amount>0 as sale
    from public.invoices i cross join params
    where (p_plan='' or i.plan=p_plan) and (p_currency='' or i.currency=p_currency)
      and (i.status in ('In review','Awaiting payment') or
        (i.status in ('Approved','Declined') and i.reviewed_at>=params.from_day and i.reviewed_at<params.to_day+1))
  ), totals as (
    select currency,
      coalesce(sum(amount) filter (where sale),0)::text as income,
      count(*) filter (where sale) as sales,
      count(*) filter (where status='In review') as in_review,
      coalesce(sum(amount) filter (where status='In review'),0)::text as in_review_amount,
      count(*) filter (where status='Awaiting payment') as awaiting,
      coalesce(sum(amount) filter (where status='Awaiting payment'),0)::text as awaiting_amount,
      count(*) filter (where status='Declined') as declined,
      count(*) filter (where status='Approved' and amount=0) as free
    from scoped group by currency
  ), breakdown as (
    select currency,plan,purchase_type,count(*) as sales,sum(amount)::text as income
    from scoped where p_detail and sale group by currency,plan,purchase_type
  ), trend as (
    select currency,reviewed_at::date as day,count(*) as sales,sum(amount)::text as income
    from scoped where p_detail and sale group by currency,reviewed_at::date
  ), decisions as (
    select id,reviewed_at,purchase_type from scoped where p_detail and status in ('Approved','Declined')
  ), audit_page as (
    select i.id,i.reference,i.receipt,i.reviewed_at,i.reviewed_by,i.payment_date,
      i.plan,i.cycle,page.purchase_type,i.currency,i.amount::text as amount,i.status,i.method
    from (select id,purchase_type from decisions order by reviewed_at desc,id desc limit 50 offset p_offset) page
      join public.invoices i on i.id=page.id
  )
  select jsonb_build_object(
    'role',staff_role,'start',from_day,'end',to_day,'as_of',as_of_time,'plan',p_plan,'currency',p_currency,
    'currencies',coalesce((select jsonb_agg(distinct currency order by currency) from public.invoices),'[]'::jsonb),
    'totals',coalesce((select jsonb_agg(t order by t.currency) from totals t),'[]'::jsonb),
    'breakdown',coalesce((select jsonb_agg(b order by b.currency,b.plan,b.purchase_type) from breakdown b),'[]'::jsonb),
    'trend',coalesce((select jsonb_agg(d order by d.currency,d.day) from trend d),'[]'::jsonb),
    'audit_total',(select count(*) from decisions),
    'audit',coalesce((select jsonb_agg(a order by a.reviewed_at desc,a.id desc) from audit_page a),'[]'::jsonb)
  ) from params
);

-- The Finance invoice linked from the audit should show the same category.
create or replace function public.staff_invoice_detail(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  access_state jsonb := public.app_access();
  detail jsonb;
begin
  if (access_state->>'staff_role' in ('Finance','Super Admin')) is not true then
    raise insufficient_privilege using message='An authorised finance role and verified session are required.';
  end if;
  select jsonb_build_object(
    'id',i.id,'user_id',i.user_id,'plan',i.plan,'cycle',i.cycle,'currency',i.currency,'amount',i.amount::text,
    'status',i.status,'reference',i.reference,'created_at',i.created_at,'reviewed_at',i.reviewed_at,'receipt',i.receipt,
    'purchase_type',case when mushavo_internal.first_personal_sale(i.id) then 'new' else i.purchase_type end,
    'seats',i.seats,'workspace_id',i.workspace_id,
    'workspace_name',coalesce(i.workspace_name,w.name),'source_workspace_id',i.source_workspace_id,'source_workspace_name',src.name,
    'payment_country',i.quote_snapshot->>'payment_country','method',i.method,'payment_date',i.payment_date,'notes',i.notes,'proof_path',i.proof_path,'term_start',i.term_start,
    'term_end',i.term_end,'review_reason',i.review_reason,'payer_name',i.payer_name,
    'account',jsonb_build_object('id',buyer.id,'name',coalesce(nullif(btrim(buyer.raw_user_meta_data->>'full_name'),''),
      nullif(btrim(buyer.raw_user_meta_data->>'name'),'')),'email',buyer.email,
      'profile_available',case when access_state->>'staff_role'='Super Admin' then buyer.deleted_at is null
        and buyer.email is not null and exists(select from public.users c where c.user_id=buyer.id) end),
    'reviewer',case when reviewer.id is not null then jsonb_build_object('id',reviewer.id,
      'name',coalesce(nullif(btrim(reviewer.raw_user_meta_data->>'full_name'),''),nullif(btrim(reviewer.raw_user_meta_data->>'name'),'')),
      'email',reviewer.email) end
  ) into detail
  from public.invoices i
    join auth.users buyer on buyer.id=i.user_id
    left join auth.users reviewer on reviewer.id=i.reviewed_by
    left join public.workspaces w on w.id=i.workspace_id
    left join public.workspaces src on src.id=i.source_workspace_id
  where i.id=p_id;
  if detail is null then raise sqlstate 'PT404' using message='Invoice unavailable.'; end if;
  return detail || jsonb_build_object('role',access_state->>'staff_role','customer',access_state->'customer');
end $$;

notify pgrst,'reload schema';
commit;

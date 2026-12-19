begin;

-- Keep invoice RLS in effect and use the same UTC approval rule as the daily
-- sales digest (053). The open queues are a current snapshot, even when the
-- selected review period is historical.
create function public.staff_finance_report(
  p_start date, p_end date, p_plan text, p_currency text, p_offset integer, p_detail boolean
) returns jsonb language plpgsql stable security invoker
  set search_path='' set timezone='UTC' set datestyle='ISO, YMD' as $$
declare
  staff_role text := public.app_access()->>'staff_role';
  as_of_time timestamptz := statement_timestamp();
  report jsonb;
begin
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

  -- Aggregate the whole selection before paging. Only the audit page needs
  -- payment references and reviewer IDs. Monetary values travel as decimals.
  with scoped as materialized (
    select i.id,i.reviewed_at,i.plan,i.purchase_type,i.currency,i.amount,i.status,
      i.status='Approved' and i.amount>0 as sale
    from public.invoices i
    where (p_plan='' or i.plan=p_plan) and (p_currency='' or i.currency=p_currency)
      and (i.status in ('In review','Awaiting payment') or
        (i.status in ('Approved','Declined') and i.reviewed_at>=p_start and i.reviewed_at<p_end+1))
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
    select id,reviewed_at from scoped where p_detail and status in ('Approved','Declined')
  ), audit_page as (
    select i.id,i.reference,i.receipt,i.reviewed_at,i.reviewed_by,i.payment_date,
      i.plan,i.cycle,i.purchase_type,i.currency,i.amount::text as amount,i.status,i.method
    from (select id from decisions order by reviewed_at desc,id desc limit 50 offset p_offset) page
      join public.invoices i on i.id=page.id
  )
  select jsonb_build_object(
    'role',staff_role,'start',p_start,'end',p_end,'as_of',as_of_time,'plan',p_plan,'currency',p_currency,
    'currencies',coalesce((select jsonb_agg(distinct currency order by currency) from public.invoices),'[]'::jsonb),
    'totals',coalesce((select jsonb_agg(t order by t.currency) from totals t),'[]'::jsonb),
    'breakdown',coalesce((select jsonb_agg(b order by b.currency,b.plan,b.purchase_type) from breakdown b),'[]'::jsonb),
    'trend',coalesce((select jsonb_agg(d order by d.currency,d.day) from trend d),'[]'::jsonb),
    'audit_total',(select count(*) from decisions),
    'audit',coalesce((select jsonb_agg(a order by a.reviewed_at desc,a.id desc) from audit_page a),'[]'::jsonb)
  ) into report;
  return report;
end $$;

-- Opt in on the first view to load the snapshot with the normal navigation
-- request. Existing clients and invoice search keep their original responses.
create function public.staff_navigation(p_tab text,p_offset integer,p_finance boolean)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare
  result jsonb := public.staff_navigation(p_tab,p_offset);
begin
  if p_finance and p_offset=0 and (
      (p_tab='Finance' and result->>'role' in ('Super Admin','Finance'))
      or (p_tab='Analytics' and result->>'role'='Super Admin')) then
    result:=result || jsonb_build_object('finance',
      public.staff_finance_report(null,null,'','',0,p_tab='Analytics'));
  end if;
  return result;
end $$;

revoke all on function public.staff_finance_report(date,date,text,text,integer,boolean),
  public.staff_navigation(text,integer,boolean) from public,anon,authenticated,service_role;
grant execute on function public.staff_finance_report(date,date,text,text,integer,boolean),
  public.staff_navigation(text,integer,boolean) to authenticated;

-- As in 052, staff-only accounts must reach the RPC and dual accounts must
-- verify their staff session before using it. The report checks the role.
create or replace function public.check_app_request()
returns void language plpgsql stable security invoker set search_path='' as $$
declare access_record jsonb; endpoint text;
begin
  if current_user<>'authenticated' then return; end if;
  access_record:=public.app_access();
  endpoint:=trim(both '/' from coalesce(current_setting('request.path',true),''));
  if (access_record->>'staff_mfa_required')::boolean then
    if endpoint='rpc/app_access' then return; end if;
    if endpoint in ('rpc/staff_navigation','rpc/staff_finance_navigation','rpc/staff_finance_report','rpc/close_payment_request','rpc/staff_invoice_detail','rpc/staff_directory_detail','rpc/staff_price_detail','rpc/staff_payment_methods','rpc/save_payment_method',
      'rpc/staff_notifications','rpc/read_staff_notifications','rpc/save_staff_notification_preferences','rpc/staff_alert_detail')
       or (access_record->>'customer')::boolean is not true then
      raise sqlstate 'PT403' using message='Verify your staff sign-in.', detail='staff_mfa_required';
    end if;
  end if;
  if (access_record->>'customer')::boolean then return; end if;
  if access_record->>'staff_role' is null then
    raise sqlstate 'PT403' using message='Access to this account is unavailable.';
  end if;
  if endpoint not in('rpc/app_access','rpc/staff_navigation','rpc/staff_finance_navigation','rpc/staff_finance_report','rpc/close_payment_request','staff','prices','billing_catalog','enquiries','tickets','ticket_messages',
     'invoices','rpc/platform_directory','rpc/staff_grant','rpc/review_invoice','rpc/billing_review','rpc/staff_family_allowance','rpc/customer_access_directory',
     'rpc/staff_invoice_detail','rpc/staff_directory_detail','rpc/staff_price_detail','rpc/staff_payment_methods','rpc/save_payment_method',
      'rpc/staff_notifications','rpc/read_staff_notifications','rpc/save_staff_notification_preferences','rpc/staff_alert_detail')
    then raise sqlstate 'PT403' using message='This account has staff access. Open the staff console.'; end if;
end $$;
notify pgrst,'reload schema';
commit;

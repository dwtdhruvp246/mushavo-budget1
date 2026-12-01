begin;

-- External transfers can be made by a person or company other than the signed-in
-- buyer. Keep the name they report separate from the purchasing account.
alter table public.invoices add column payer_name text check (
  payer_name is null or (amount > 0 and payer_name=btrim(payer_name) and
    length(payer_name) between 1 and 160 and payer_name !~ '[[:cntrl:]]')
);

-- Keep the original RPC signatures for cached clients. The new signatures reuse
-- their authorization, quote, proof and review-state checks in the same transaction.
create function public.billing_submit(p_id uuid,p_workspace uuid,p_price uuid,p_purchase text,p_seats int,p_name text,
  p_quote jsonb,p_method text,p_date date,p_ref text,p_notes text,p_proof text,p_payer_name text)
returns uuid language plpgsql security definer set search_path='' as $$
declare
  reported text := nullif(btrim(p_payer_name),'');
  previous_name text;
  replay boolean;
  charge numeric;
begin
  -- The original writer takes this same customer lock. Check before delegating
  -- so retrying a legacy request cannot add a name to another submission.
  perform from public.users where user_id=auth.uid() for update;
  if not found then raise insufficient_privilege; end if;
  select payer_name into previous_name from public.invoices where id=p_id and user_id=auth.uid();
  replay := found;
  perform public.billing_submit(p_id,p_workspace,p_price,p_purchase,p_seats,p_name,p_quote,p_method,p_date,p_ref,p_notes,p_proof);
  select amount into strict charge from public.invoices where id=p_id and user_id=auth.uid();
  if charge>0 and (reported is null or length(reported)>160 or reported ~ '[[:cntrl:]]') then
    raise exception 'Enter the name of the person or company that made the payment (up to 160 characters).';
  elsif charge=0 and reported is not null then
    raise exception 'A payer does not apply to a no-charge request.';
  end if;
  if replay then
    if previous_name is distinct from reported then raise exception 'Request identifier already used'; end if;
  elsif reported is not null then
    update public.invoices set payer_name=reported where id=p_id;
  end if;
  return p_id;
end $$;

create function public.submit_invoice(p_id uuid,p_ref text,p_payer_name text)
returns void language plpgsql security definer set search_path='' as $$
declare
  reported text := nullif(btrim(p_payer_name),'');
  original public.invoices;
begin
  perform from public.users where user_id=auth.uid() for update;
  if not found then raise insufficient_privilege; end if;
  select * into strict original from public.invoices where id=p_id and user_id=auth.uid() for update;
  if original.amount>0 and (reported is null or length(reported)>160 or reported ~ '[[:cntrl:]]') then
    raise exception 'Enter the name of the person or company that made the payment (up to 160 characters).';
  elsif original.amount=0 and reported is not null then
    raise exception 'A payer does not apply to a no-charge request.';
  end if;
  perform public.submit_invoice(p_id,p_ref);
  if original.status='Awaiting payment' then
    update public.invoices set payer_name=reported where id=p_id;
  elsif original.payer_name is distinct from reported then
    raise exception 'This invoice was already submitted with different payment details.';
  end if;
end $$;

create function public.staff_invoice_detail(p_id uuid) returns jsonb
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
    'purchase_type',i.purchase_type,'seats',i.seats,'workspace_id',i.workspace_id,
    'workspace_name',coalesce(i.workspace_name,w.name),'source_workspace_id',i.source_workspace_id,'source_workspace_name',src.name,
    'method',i.method,'payment_date',i.payment_date,'notes',i.notes,'proof_path',i.proof_path,'term_start',i.term_start,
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

-- Read identity only for the current page of invoices. Directory permissions
-- stay unchanged, including for staff who can review payments only.
create function public.staff_finance_navigation(p_offset integer) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  access_state jsonb := public.app_access();
  result jsonb;
begin
  if (access_state->>'staff_role' in ('Finance','Super Admin')) is not true then
    raise insufficient_privilege using message='An authorised finance role and verified session are required.';
  end if;
  select jsonb_build_object('role',access_state->>'staff_role','customer',access_state->'customer',
    'total',(select count(*) from public.invoices),
    'rows',coalesce(jsonb_agg((to_jsonb(page)-'user_id') || jsonb_build_object('account_email',buyer.email)
      order by page.created_at desc,page.id desc),'[]'::jsonb)) into result
  from (
    select id,user_id,plan,workspace_name,currency,amount::text,status,reference,created_at,payer_name
    from public.invoices order by created_at desc,id desc limit 50 offset greatest(0,coalesce(p_offset,0))
  ) page join auth.users buyer on buyer.id=page.user_id;
  return result;
end $$;

revoke all on function public.billing_submit(uuid,uuid,uuid,text,int,text,jsonb,text,date,text,text,text,text),
  public.submit_invoice(uuid,text,text),public.staff_invoice_detail(uuid),public.staff_finance_navigation(integer)
  from public,anon,authenticated;
grant execute on function public.billing_submit(uuid,uuid,uuid,text,int,text,jsonb,text,date,text,text,text,text),
  public.submit_invoice(uuid,text,text),public.staff_invoice_detail(uuid),public.staff_finance_navigation(integer)
  to authenticated;

create or replace function public.staff_navigation(p_tab text, p_offset integer default 0)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare
  access_state jsonb := public.app_access();
  staff_role text := access_state->>'staff_role';
  result jsonb := jsonb_build_object('role',staff_role,'customer',access_state->'customer','rows','[]'::jsonb,'total',0);
  permitted boolean;
  current_timepoint timestamptz := statement_timestamp();
  window_start timestamptz := (date_trunc('day',current_timepoint at time zone 'UTC') - interval '29 days') at time zone 'UTC';
  source record;
  services jsonb := '[]';
  service_summary jsonb;
  workspace_stats jsonb;
  list_sql text;
  list_order text;
  page_rows jsonb;
  row_total bigint;
begin
  permitted := case staff_role
    when 'Super Admin' then p_tab in ('Dashboard','Analytics','Workspaces','Users','Plans','Finance','Enquiries','Support','Settings')
    when 'Finance' then p_tab in ('Dashboard','Finance')
    when 'Support' then p_tab in ('Dashboard','Enquiries','Support')
    else false end;
  if permitted is not true then return result; end if;

  if p_tab='Finance' then return public.staff_finance_navigation(p_offset); end if;

  if p_tab in ('Dashboard','Analytics') then
    -- Only approved source identifiers below enter the query. The exact queue count
    -- spans all dates; the bounded chart and recent details cover the last 30 UTC days.
    for source in
      select * from (values
        ('enquiries','topic','New','Support'),
        ('tickets','subject','Open','Support'),
        ('invoices','plan','In review','Finance')
      ) as spec(relation,title_column,queue_status,required_role)
      where staff_role in ('Super Admin',spec.required_role)
    loop
      execute format($query$
        select jsonb_build_object(
          'key',$1::text,
          'count',(select count(*) from public.%1$I where status=$2),
          'buckets',coalesce((
            select jsonb_agg(to_jsonb(daily) order by daily.day)
            from (select (created_at at time zone 'UTC')::date as day,count(*) as count
                  from public.%1$I where created_at between $3 and $4 group by 1) daily
          ),'[]'::jsonb),
          'recent',case when $5 then coalesce((
            select jsonb_agg(to_jsonb(recent) order by recent.created_at desc,recent.id desc)
            from (select id,created_at,%2$I as title from public.%1$I
                  where created_at between $3 and $4 order by created_at desc,id desc limit 5) recent
          ),'[]'::jsonb) else '[]'::jsonb end)
      $query$,source.relation,source.title_column)
      into service_summary using source.relation,source.queue_status,window_start,current_timepoint,p_tab='Dashboard';
      services := services || jsonb_build_array(service_summary);
    end loop;

    if p_tab='Analytics' then
      with directory as materialized (
        select wid,workspace,kind,plan from public.platform_directory()
      ), kinds as (
        select kind,count(*) as count from directory group by kind
      ), mix as (
        select k.kind,coalesce(counts.count,0) as count,k.ord
        from (values ('Personal',1),('Family',2),('Business',3)) k(kind,ord)
        left join kinds counts using(kind)
      )
      select jsonb_build_object(
        'mix',(select jsonb_agg(jsonb_build_object('kind',kind,'count',count) order by ord) from mix),
        'total',(select coalesce(sum(count),0) from mix),
        'customers',(select count(*) from public.customer_access_directory()),
        'prices',(select count(*) from public.prices where active),
        'directory',coalesce((select jsonb_agg(to_jsonb(d) order by d.workspace,d.wid)
          from (select * from directory order by workspace,wid limit 4) d),'[]'::jsonb)
      ) into workspace_stats;
    end if;
    return result || jsonb_build_object('overview',jsonb_build_object(
      'now',current_timepoint,'services',services,'workspaces',workspace_stats));
  end if;

  if p_tab='Settings' then
    return result || jsonb_build_object('total',(select count(*) from public.prices where active));
  end if;

  -- The projections and ordering below are fixed. Limit the rows sent to the
  -- browser and keep money as exact decimal strings. Full invoice details stay
  -- on their existing detail path.
  case p_tab
    when 'Workspaces' then
      list_sql := 'select wid,workspace,kind,plan,email from public.platform_directory()';
      list_order := 'workspace,wid';
    when 'Users' then
      list_sql := 'select user_id,email,confirmed from public.customer_access_directory()';
      list_order := 'email,user_id';
    when 'Plans' then
      list_sql := 'select id,plan,cycle,currency,amount::text, included_seats,
        monthly_seat_price::text,term_seat_price::text,payment_instructions from public.prices where active';
      list_order := 'plan,cycle,currency,id';
    when 'Enquiries' then
      list_sql := 'select id,name,topic,email,country,status,message,created_at from public.enquiries';
      list_order := 'created_at desc,id desc';
    when 'Support' then
      list_sql := 'select id,subject,status,message,created_at from public.tickets';
      list_order := 'created_at desc,id desc';
  end case;

  -- Materialize directory functions once. For ordinary tables the planner can
  -- count separately and stop the ordered row read as soon as it has one page.
  execute format($query$
    with visible as %s (%s)
    select (select count(*) from visible),
      coalesce((select jsonb_agg(to_jsonb(p)-'created_at' order by %s)
                from (select * from visible order by %s limit 50 offset $1) p),'[]'::jsonb)
  $query$, case when p_tab in ('Workspaces','Users') then 'materialized' else 'not materialized' end,
    list_sql,list_order,list_order)
  into row_total,page_rows using greatest(0,coalesce(p_offset,0));

  return result || jsonb_build_object('total',row_total,'rows',page_rows);
end;
$$;
notify pgrst,'reload schema';
commit;

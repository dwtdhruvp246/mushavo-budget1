begin;

-- Each navigation obtains the caller's current staff role and the permitted section
-- in the same database snapshot. Existing clients can keep their individual endpoints.
-- These indexes serve both the date window and the stable ordering of the first page.
create index enquiries_staff_recent on public.enquiries(created_at desc,id desc);
create index tickets_staff_recent on public.tickets(created_at desc,id desc);
create index invoices_staff_recent on public.invoices(created_at desc,id desc);

create function public.staff_navigation(p_tab text, p_offset integer default 0)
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
    when 'Finance' then
      list_sql := 'select id,plan,workspace_name,currency,amount::text,status,reference,created_at from public.invoices';
      list_order := 'created_at desc,id desc';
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
revoke all on function public.staff_navigation(text,integer) from public,anon,authenticated;
grant execute on function public.staff_navigation(text,integer) to authenticated;

-- Extend the existing staff-only allowlist by this one read endpoint. Role
-- enforcement remains inside each permitted operation.
create or replace function public.check_app_request()
returns void language plpgsql stable security invoker set search_path='' as $$
declare access_record jsonb; endpoint text;
begin
  if current_user<>'authenticated' then return; end if;
  access_record:=public.app_access();
  if (access_record->>'customer')::boolean then return; end if;
  if access_record->>'staff_role' is null then
    raise sqlstate 'PT403' using message='Access to this account is unavailable.';
  end if;
  endpoint:=trim(both '/' from coalesce(current_setting('request.path',true),''));
  if endpoint not in('rpc/app_access','rpc/staff_navigation','staff','prices','billing_catalog','enquiries','tickets','ticket_messages',
     'invoices','rpc/platform_directory','rpc/staff_grant','rpc/review_invoice','rpc/billing_review','rpc/staff_family_allowance','rpc/customer_access_directory')
    then raise sqlstate 'PT403' using message='This account has staff access. Open the staff console.'; end if;
end $$;
notify pgrst,'reload schema';
commit;

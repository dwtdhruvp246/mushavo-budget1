begin;

-- Keep the original navigation signatures for existing clients. These overloads
-- require all search arguments so PostgREST can resolve each request by its keys.
-- A blank filter means all. strpos treats percent and underscore as literal text.

-- Names are already visible on the Super Admin detail screens (026). Check the
-- same role before reading Auth. Keep names and metadata out of list responses.
create function public.staff_directory_navigation(
  p_tab text, p_offset integer, p_query text, p_filter text, p_plan text
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  access_state jsonb := public.app_access();
  needle text;
  row_total bigint;
  page_rows jsonb;
begin
  if access_state->>'staff_role' is distinct from 'Super Admin' then
    raise insufficient_privilege using message='A verified Super Admin session is required.';
  end if;
  if p_offset is null or p_offset<0 or p_query is null or length(p_query)>160 or
    (case p_tab
      when 'Workspaces' then p_filter in ('','Personal','Family','Business')
        and p_plan in ('','Free','Personal','Family','Business')
      when 'Users' then p_filter in ('','Confirmed','Pending') and p_plan=''
    end) is not true then
    raise invalid_parameter_value using message='Check the directory search and filters.';
  end if;
  needle := lower(btrim(p_query));

  if p_tab='Workspaces' then
    with matching as materialized (
      select w.id as wid,w.name as workspace,w.kind,w.plan,u.email::text as email
      from public.workspaces w join auth.users u on u.id=w.owner_id
      where (p_filter='' or w.kind=p_filter) and (p_plan='' or w.plan=p_plan)
        and (needle='' or strpos(lower(w.name),needle)>0 or strpos(w.id::text,needle)>0
          or strpos(lower(u.email),needle)>0
          or strpos(lower(coalesce(nullif(btrim(u.raw_user_meta_data->>'full_name'),''),
                                   nullif(btrim(u.raw_user_meta_data->>'name'),''))),needle)>0)
    )
    select (select count(*) from matching),
      coalesce(jsonb_agg(to_jsonb(page) order by page.workspace,page.wid),'[]'::jsonb)
    into row_total,page_rows
    from (select * from matching order by workspace,wid limit 50 offset p_offset) page;
  else
    with matching as materialized (
      select c.user_id,u.email::text as email,u.email_confirmed_at is not null as confirmed
      from public.users c join auth.users u on u.id=c.user_id
      where u.deleted_at is null and u.email is not null
        and (p_filter='' or (u.email_confirmed_at is not null)=(p_filter='Confirmed'))
        and (needle='' or strpos(lower(u.email),needle)>0 or strpos(c.user_id::text,needle)>0
          or strpos(lower(coalesce(nullif(btrim(u.raw_user_meta_data->>'full_name'),''),
                                   nullif(btrim(u.raw_user_meta_data->>'name'),''))),needle)>0)
    )
    select (select count(*) from matching),
      coalesce(jsonb_agg(to_jsonb(page) order by page.email,page.user_id),'[]'::jsonb)
    into row_total,page_rows
    from (select * from matching order by email,user_id limit 50 offset p_offset) page;
  end if;
  return jsonb_build_object('role',access_state->'staff_role','customer',access_state->'customer',
    'total',row_total,'rows',page_rows);
end $$;

-- The invoice list uses the original monetary strings and account email from
-- 025. Never search or return upload paths, internal notes or payment details.
create function public.staff_finance_navigation(
  p_offset integer, p_query text, p_filter text, p_plan text
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  access_state jsonb := public.app_access();
  needle text;
  row_total bigint := 0;
  page_rows jsonb := '[]';
  request_total bigint := 0;
  request_rows jsonb := '[]';
begin
  if (access_state->>'staff_role' in ('Super Admin','Finance')) is not true then
    raise insufficient_privilege using message='An authorised finance role and verified session are required.';
  end if;
  if p_offset is null or p_offset<0 or p_query is null or length(p_query)>160
    or (p_filter in ('','Awaiting payment','In review','Approved','Declined','Requests')) is not true
    or (p_plan in ('','Personal','Family','Business')) is not true then
    raise invalid_parameter_value using message='Check the finance search and filters.';
  end if;
  needle := lower(btrim(p_query));

  if p_filter<>'Requests' then
    with matching as materialized (
      select i.id,i.plan,i.workspace_name,i.currency,i.amount::text as amount,i.status,
        i.reference,i.created_at,i.payer_name,u.email as account_email
      from public.invoices i join auth.users u on u.id=i.user_id
      where (p_filter='' or i.status=p_filter) and (p_plan='' or i.plan=p_plan)
        and (needle='' or strpos(lower(i.reference),needle)>0 or strpos(i.id::text,needle)>0
          or strpos(lower(i.workspace_name),needle)>0 or strpos(lower(i.payer_name),needle)>0
          or strpos(lower(u.email),needle)>0 or strpos(lower(i.plan),needle)>0
          or strpos(lower(i.currency),needle)>0 or strpos(i.amount::text,needle)>0
          or strpos(lower(i.status),needle)>0)
    )
    select (select count(*) from matching),
      coalesce(jsonb_agg(to_jsonb(page) order by page.created_at desc,page.id desc),'[]'::jsonb)
    into row_total,page_rows
    from (select * from matching order by created_at desc,id desc limit 50 offset p_offset) page;
  end if;

  -- In the combined view the invoice list owns the pager. The Requests filter
  -- gives the open instruction queue its own complete oldest-first pagination.
  if p_filter in ('','Requests') then
    with matching as materialized (
      select r.id,r.email,r.plan,r.cycle,r.currency,r.country,r.created_at
      from mushavo_internal.visible_instruction_requests r
      where r.closed_at is null and (p_plan='' or r.plan=p_plan)
        and (needle='' or strpos(lower(r.email),needle)>0 or strpos(lower(r.plan),needle)>0
          or strpos(lower(r.country),needle)>0 or strpos(lower(r.currency),needle)>0
          or strpos(lower(r.cycle),needle)>0 or strpos(r.id::text,needle)>0)
    )
    select (select count(*) from matching),
      coalesce(jsonb_agg(to_jsonb(page) order by page.created_at,page.id),'[]'::jsonb)
    into request_total,request_rows
    from (select * from matching where p_filter='Requests' or p_offset=0
          order by created_at,id limit 50 offset p_offset) page;
  end if;
  return jsonb_build_object('role',access_state->'staff_role','customer',access_state->'customer',
    'total',row_total,'rows',page_rows,'payment_request_count',request_total,'payment_requests',request_rows);
end $$;

-- Both signatures share the existing endpoint and MFA checks in 052. Preserve
-- the caller's RLS policies for enquiries and tickets, including dual accounts.
create function public.staff_navigation(
  p_tab text, p_offset integer, p_query text, p_filter text, p_plan text
) returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare
  access_state jsonb := public.app_access();
  staff_role text := access_state->>'staff_role';
  result jsonb := jsonb_build_object('role',staff_role,'customer',access_state->'customer',
                                      'total',0,'rows','[]'::jsonb);
  needle text;
  row_total bigint;
  page_rows jsonb;
begin
  if (p_tab in ('Workspaces','Users','Finance','Enquiries','Support')) is not true then
    raise invalid_parameter_value using message='Choose a searchable staff section.';
  end if;
  if (staff_role='Super Admin' or (staff_role='Finance' and p_tab='Finance')
      or (staff_role='Support' and p_tab in ('Enquiries','Support'))) is not true then
    return result;
  end if;
  if p_tab in ('Workspaces','Users') then
    return public.staff_directory_navigation(p_tab,p_offset,p_query,p_filter,p_plan);
  elsif p_tab='Finance' then
    return public.staff_finance_navigation(p_offset,p_query,p_filter,p_plan);
  end if;

  if p_offset is null or p_offset<0 or p_query is null or length(p_query)>160
    or p_plan is distinct from '' or
    (case p_tab
      when 'Enquiries' then p_filter in ('','New','Open','Closed')
      when 'Support' then p_filter in ('','Open','Waiting for customer','Closed')
    end) is not true then
    raise invalid_parameter_value using message='Check the search and status filter.';
  end if;
  needle := lower(btrim(p_query));
  -- Count and order narrow keys, fetching message bodies only for this page.
  if p_tab='Enquiries' then
    with matching as materialized (
      select e.id,e.created_at from public.enquiries e
      where (p_filter='' or e.status=p_filter)
        and (needle='' or strpos(lower(e.name),needle)>0 or strpos(lower(e.topic),needle)>0
          or strpos(lower(e.email),needle)>0 or strpos(lower(e.country),needle)>0
          or strpos(lower(e.message),needle)>0 or strpos(e.id::text,needle)>0)
    ), page as (select * from matching order by created_at desc,id desc limit 50 offset p_offset)
    select (select count(*) from matching),
      coalesce(jsonb_agg(jsonb_build_object('id',e.id,'name',e.name,'topic',e.topic,'email',e.email,
        'country',e.country,'status',e.status,'message',e.message)
        order by page.created_at desc,page.id desc),'[]'::jsonb)
    into row_total,page_rows
    from page join public.enquiries e on e.id=page.id;
  else
    with matching as materialized (
      select t.id,t.created_at from public.tickets t
      where (p_filter='' or t.status=p_filter)
        and (needle='' or strpos(lower(t.subject),needle)>0 or strpos(lower(t.message),needle)>0
          or strpos(t.id::text,needle)>0)
    ), page as (select * from matching order by created_at desc,id desc limit 50 offset p_offset)
    select (select count(*) from matching),
      coalesce(jsonb_agg(jsonb_build_object('id',t.id,'subject',t.subject,'status',t.status,'message',t.message)
        order by page.created_at desc,page.id desc),'[]'::jsonb)
    into row_total,page_rows
    from page join public.tickets t on t.id=page.id;
  end if;
  return result || jsonb_build_object('total',row_total,'rows',page_rows);
end $$;

revoke all on function public.staff_navigation(text,integer,text,text,text),
  public.staff_directory_navigation(text,integer,text,text,text),
  public.staff_finance_navigation(integer,text,text,text) from public,anon,authenticated,service_role;
grant execute on function public.staff_navigation(text,integer,text,text,text),
  public.staff_directory_navigation(text,integer,text,text,text),
  public.staff_finance_navigation(integer,text,text,text) to authenticated;
notify pgrst,'reload schema';
commit;

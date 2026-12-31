-- Phase 3. A company purchase belongs to a verified customer until Finance
-- approves it. An account with no workspace can still get a quote and a receipt.
begin;
alter table mushavo_internal.browser_checkouts
  alter column workspace_id drop not null,
  add constraint company_handoff_only check(workspace_id is not null or
    (not draft and purchase_type='new' and plan='Business' and cycle='Annual' and new_name is not null));
alter table mushavo_internal.payment_instruction_requests
  alter column workspace_id drop not null,
  add constraint company_instructions_only check(workspace_id is not null or (plan='Business' and cycle='Annual'));
create unique index company_instructions_open on mushavo_internal.payment_instruction_requests
  (owner_id,country,currency) where workspace_id is null and closed_at is null;
create index company_new_orders on public.invoices(user_id,created_at desc,id desc)
  where source_workspace_id is null and plan='Business' and purchase_type='new';

-- Also called at approval time, when the active session belongs to Finance.
create function mushavo_internal.company_buyer(subject uuid) returns boolean
language sql stable security invoker set search_path='' as $$
  select mushavo_internal.separated() and exists(
    select from auth.users u join public.users c on c.user_id=u.id
      join mushavo_internal.identity_scope a on a.user_id=u.id and a.account_type='business'
    where u.id=subject and u.email_confirmed_at is not null and mushavo_internal.is_customer_signup(u)
      and u.is_super_admin is not true and not exists(select from public.staff where user_id=subject)
      and not exists(select from public.members m join public.workspaces w on w.id=m.workspace_id
        where m.user_id=subject and w.kind='Business'))
$$;
revoke all on function mushavo_internal.company_buyer(uuid) from public,anon,authenticated,service_role;

-- Serialize against account_member in 120, including concurrent invitations
-- to unrelated companies. A declined payment releases the reservation.
create function mushavo_internal.reserve_company_role() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if tg_table_name='members' then
    if exists(select from public.workspaces where id=new.workspace_id and kind='Business')
      and exists(select from public.invoices where user_id=new.user_id and source_workspace_id is null
        and purchase_type='new' and plan='Business' and status='In review'
        and quote_snapshot->'business_order'='true'::jsonb) then
      raise insufficient_privilege using message='A Business payment is in review. Check Business orders first.';
    end if;
  else
    update mushavo_internal.identity_scope set revision=revision+1 where user_id=new.user_id;
    if not mushavo_internal.company_buyer(new.user_id) then
      raise insufficient_privilege using message='Only an eligible Business account may start a company.';
    end if;
  end if;
  return null;
end $$;
revoke all on function mushavo_internal.reserve_company_role() from public,anon,authenticated,service_role;
create trigger company_member_reservation after insert or update of workspace_id,user_id on public.members
  for each row execute function mushavo_internal.reserve_company_role();
create trigger company_order_reservation after insert on public.invoices for each row
  when (new.source_workspace_id is null and new.quote_snapshot->'business_order'='true'::jsonb)
  execute function mushavo_internal.reserve_company_role();

-- Keep 048's exact decimal, seat, availability, expiry and duplicate-order
-- calculations. A missing workspace is valid for one specific purchase only.
do $patch$
declare
  src text:=pg_get_functiondef('mushavo_internal.quote_values(uuid,uuid,text,integer,text,timestamptz)'::regprocedure);
  owner_check text:=$m$select * into strict w from public.workspaces where id=p_workspace and owner_id=auth.uid()
    and exists(select from public.users where user_id=auth.uid());$m$;
  catalog_check text:='select * into strict catalog from public.billing_catalog where plan=price.plan;';
  result text:='return jsonb_build_object(';
begin
  if array_length(string_to_array(src,owner_check),1)<>2 or array_length(string_to_array(src,catalog_check),1)<>2
    or array_length(string_to_array(src,result),1)<>2 then raise exception 'Review quote function before upgrading'; end if;
  src:=replace(src,owner_check,$m$if p_workspace is null then
    if p_purchase is distinct from 'new' or not mushavo_internal.business_signup_session()
       or not mushavo_internal.company_buyer(auth.uid()) then
      raise insufficient_privilege using message='Sign in to an eligible Business account.';
    end if;
    if p_name ~ '[[:cntrl:]]' or p_name ~ U&'[\202A-\202E\2066-\2069]' or btrim(p_name) ~ '^[[:space:]]*$' then
      raise invalid_parameter_value using message='Enter a valid company name.';
    end if;
    w.owner_id:=auth.uid(); w.kind:='Business'; w.suspended:=false;
  else
    $m$||owner_check||$m$
  end if;$m$);
  src:=replace(src,catalog_check,catalog_check||$m$
  if p_workspace is null then
    if price.plan<>'Business' or price.cycle<>'Annual' or not coalesce(price.amount>0,false) then
      raise invalid_parameter_value using message='Select an available annual Business plan.';
    end if;
  elsif mushavo_internal.separated() and p_purchase='new' and (price.plan='Business' or w.kind='Business') then
    raise insufficient_privilege using message='Start a new company from your Business account.';
  end if;$m$);
  execute replace(src,result,$m$return (case when p_workspace is null then
    jsonb_build_object('business_order',true,'buyer_id',auth.uid()) else '{}'::jsonb end) || jsonb_build_object($m$);
end $patch$;

create function mushavo_internal.start_company_checkout(p_price uuid,p_seats integer,p_name text,p_country text)
returns uuid language plpgsql security definer set search_path='' as $$
declare
  buyer_id uuid:=auth.uid();
  stamp timestamptz:=statement_timestamp();
  q jsonb;
  prior mushavo_internal.browser_checkouts;
  result uuid;
begin
  perform from public.users where user_id=buyer_id for update;
  if not found then raise insufficient_privilege; end if;
  q:=public.billing_quote(null,p_price,'new',p_seats,p_name,p_country);
  select b.* into prior from mushavo_internal.browser_checkouts b
    where b.buyer=buyer_id and b.workspace_id is null and b.price_id=p_price and b.currency=q->>'currency'
      and b.requested_seats=p_seats and b.new_name=q->>'name' and b.payment_country is not distinct from p_country
      and b.expires_at>stamp and not exists(select from public.invoices where id=b.request_id)
    order by b.expires_at desc limit 1;
  if found and prior.expires_at>stamp+interval '3 minutes' then return prior.id; end if;
  if (select count(*) from mushavo_internal.browser_checkouts where buyer=buyer_id and expires_at>stamp)>=32 then
    raise exception 'Too many open checkouts. Please wait before starting another.';
  end if;
  insert into mushavo_internal.browser_checkouts
    (buyer,workspace_id,price_id,plan,cycle,currency,purchase_type,requested_seats,new_name,payment_country,request_id,draft,expires_at)
    values(buyer_id,null,p_price,'Business','Annual',q->>'currency','new',p_seats,q->>'name',p_country,
      coalesce(prior.request_id,gen_random_uuid()),false,stamp+interval '30 minutes') returning id into result;
  return result;
end $$;

-- Recognise a detached handoff only for its original verified buyer. No
-- payment details are stored in the handoff. Resolve status before requoting.
do $patch$
declare
  src text:=pg_get_functiondef('mushavo_internal.read_browser_checkout(uuid)'::regprocedure);
  marker text:='select b.* into c from mushavo_internal.browser_checkouts b';
begin
  if array_length(string_to_array(src,marker),1)<>2 then raise exception 'Review checkout reader'; end if;
  execute replace(src,marker,$m$select b.* into c from mushavo_internal.browser_checkouts b
    where b.id=p_id and b.buyer=actor and b.workspace_id is null and b.expires_at>statement_timestamp();
  if found then
    if not mushavo_internal.business_signup_session() then raise insufficient_privilege; end if;
    select * into inv from public.invoices i where i.id=c.request_id and i.user_id=actor
      and i.source_workspace_id is null and i.plan='Business' and i.purchase_type='new'
      and i.quote_snapshot->'business_order'='true'::jsonb;
    if not found then
      q:=public.billing_quote(null,c.price_id,'new',c.requested_seats,c.new_name,c.payment_country);
      if q->>'currency' is distinct from c.currency then raise exception 'Select a current Business offer.'; end if;
    end if;
    return jsonb_build_object('workspace_id',null,'business_order',true,'buyer_id',actor,'plan',c.plan,
      'cycle',c.cycle,'currency',c.currency,'price_id',c.price_id,'purchase_type',c.purchase_type,
      'requested_seats',c.requested_seats,'name',c.new_name,'payment_country',c.payment_country,
      'request_id',c.request_id,'invoice_id',inv.id,'status',inv.status,'amount',coalesce(inv.amount::text,q->>'amount'),
      'expires_at',c.expires_at,'prices',case when q is null then '[]'::jsonb else jsonb_build_array(
        jsonb_build_object('id',c.price_id,'plan',c.plan,'cycle',c.cycle,'currency',c.currency,'active',true,
          'amount',q->>'base_amount','included_seats',q->'included_seats','term_seat_price',q->>'term_seat_price')) end);
  end if;
  $m$||marker);
end $patch$;

-- Preserve the canonical writer, its payer-name wrapper, request replay,
-- country, quote comparison, clock, reference, proof and payment safeguards.
do $patch$
declare
  src text:=pg_get_functiondef('public.billing_submit(uuid,uuid,uuid,text,integer,text,jsonb,text,date,text,text,text)'::regprocedure);
  guard text:=$m$perform from public.workspaces where id=p_workspace and owner_id=auth.uid() for update;
  if not found then raise insufficient_privilege; end if;$m$;
  replay text:='invo.source_workspace_id=p_workspace';
begin
  if array_length(string_to_array(src,guard),1)<>2 or array_length(string_to_array(src,replay),1)<>2 then
    raise exception 'Review billing writer'; end if;
  src:=replace(src,guard,$m$if p_workspace is null then
    if not mushavo_internal.business_signup_session() or p_purchase is distinct from 'new'
      or p_quote->'business_order' is distinct from 'true'::jsonb
      or p_quote->>'buyer_id' is distinct from auth.uid()::text
      or p_quote->>'payment_country' is null then raise insufficient_privilege; end if;
    if not exists(select from public.invoices where id=p_id and user_id=auth.uid()) then
      perform from mushavo_internal.browser_checkouts b where b.buyer=auth.uid() and b.workspace_id is null
        and b.request_id=p_id and b.price_id=p_price and b.requested_seats=p_seats and b.new_name=trim(p_name)
        and b.currency=p_quote->>'currency' and b.expires_at>statement_timestamp() for share;
      if not found then raise insufficient_privilege using message='Reopen Business checkout.'; end if;
    end if;
  else
    $m$||guard||$m$
  end if;$m$);
  execute replace(src,replay,'invo.source_workspace_id is not distinct from p_workspace');
end $patch$;

-- Cached clients can omit the payer on historical workspace orders. Only
-- the validated payer-name overload may reach the detached order path.
alter function public.billing_submit(uuid,uuid,uuid,text,integer,text,jsonb,text,date,text,text,text)
  set schema mushavo_internal;
revoke all on function mushavo_internal.billing_submit(uuid,uuid,uuid,text,integer,text,jsonb,text,date,text,text,text)
  from public,anon,authenticated,service_role;
create function public.billing_submit(p_id uuid,p_workspace uuid,p_price uuid,p_purchase text,p_seats integer,p_name text,
  p_quote jsonb,p_method text,p_date date,p_ref text,p_notes text,p_proof text)
returns uuid language plpgsql security definer set search_path='' as $$
begin
  if p_workspace is null then raise insufficient_privilege; end if;
  return mushavo_internal.billing_submit(p_id,p_workspace,p_price,p_purchase,p_seats,p_name,p_quote,p_method,p_date,p_ref,p_notes,p_proof);
end $$;
revoke all on function public.billing_submit(uuid,uuid,uuid,text,integer,text,jsonb,text,date,text,text,text)
  from public,anon,service_role;
grant execute on function public.billing_submit(uuid,uuid,uuid,text,integer,text,jsonb,text,date,text,text,text)
  to authenticated;
do $patch$
declare
  src text:=pg_get_functiondef('public.billing_submit(uuid,uuid,uuid,text,integer,text,jsonb,text,date,text,text,text,text)'::regprocedure);
  marker text:='perform public.billing_submit(';
begin
  if array_length(string_to_array(src,marker),1)<>2 then raise exception 'Review payer validation'; end if;
  execute replace(src,marker,'perform mushavo_internal.billing_submit(');
end $patch$;

-- Allow a verified prospective owner to request Finance instructions before
-- a workspace exists. The queue and alerts share the same private view.
do $patch$
declare
  src text:=pg_get_functiondef('public.request_payment_instructions(uuid,uuid,text,integer,text,text)'::regprocedure);
  marker text:='if not found then raise insufficient_privilege using message=''The workspace owner must request instructions.'';';
  dedup text:='r.workspace_id=p_workspace';
begin
  if array_length(string_to_array(src,marker),1)<>2 or array_length(string_to_array(src,dedup),1)<>2 then
    raise exception 'Review payment requests'; end if;
  src:=replace(src,marker,replace(marker,'if not found','if p_workspace is not null and not found'));
  execute replace(src,dedup,'r.workspace_id is not distinct from p_workspace');
end $patch$;
create or replace view mushavo_internal.visible_instruction_requests with (security_invoker=true) as
  select r.id,u.email,r.plan,r.cycle,r.currency,r.country,r.created_at,r.closed_at
    from mushavo_internal.payment_instruction_requests r
    join public.users cu on cu.user_id=r.owner_id
    join auth.users u on u.id=cu.user_id and u.email_confirmed_at is not null and mushavo_internal.is_customer_signup(u)
    left join public.workspaces w on w.id=r.workspace_id and w.owner_id=r.owner_id and not w.suspended
    where w.id is not null or (r.workspace_id is null and mushavo_internal.company_buyer(r.owner_id));

-- The existing Finance MFA, invoice lock, status checks and transaction still
-- create the workspace, receipt and term history together. Never infer a new
-- company from a deleted historical source or from the requester's name.
do $patch$
declare
  src text:=pg_get_functiondef('mushavo_internal.billing_review(uuid,boolean,text)'::regprocedure);
  marker text:=$m$elsif action='new' then
    if i.source_workspace_id is null or not exists$m$;
begin
  if array_length(string_to_array(src,marker),1)<>2 then raise exception 'Review Finance approvals'; end if;
  execute replace(src,marker,$m$elsif action='new' and i.quote_snapshot->'business_order'='true'::jsonb then
    if i.plan<>'Business' or i.cycle<>'Annual' or target is not null or i.source_workspace_id is not null
      or i.quote_snapshot->>'buyer_id' is distinct from i.user_id::text or not mushavo_internal.company_buyer(i.user_id)
      then raise exception 'Check the purchasing Business account before approval.'; end if;
    preferred:=i.currency;
  $m$||marker);
end $patch$;

create function mushavo_internal.business_orders() returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  if not mushavo_internal.business_signup_session() then raise insufficient_privilege; end if;
  return (select coalesce(jsonb_agg(to_jsonb(r) order by r.created_at desc,r.id desc),'[]'::jsonb)
    from (select i.id,i.workspace_id,i.workspace_name,i.amount::text as amount,i.currency,i.status,
          case when i.status='Declined' then i.review_reason end as review_reason,i.created_at,i.receipt
      from public.invoices i where i.user_id=auth.uid() and i.source_workspace_id is null
        and i.plan='Business' and i.purchase_type='new' and i.quote_snapshot->'business_order'='true'::jsonb
      order by i.created_at desc,i.id desc limit 50) r);
end $$;
create function public.start_company_checkout(p_price uuid,p_seats integer,p_name text,p_country text default null)
returns uuid language sql security invoker set search_path=''
return mushavo_internal.start_company_checkout(p_price,p_seats,p_name,p_country);
create function public.business_orders() returns jsonb language sql stable security invoker set search_path=''
return mushavo_internal.business_orders();
revoke all on function public.start_company_checkout(uuid,integer,text,text),
  mushavo_internal.start_company_checkout(uuid,integer,text,text),public.business_orders(),mushavo_internal.business_orders()
  from public,anon,authenticated,service_role,supabase_auth_admin;
grant execute on function public.start_company_checkout(uuid,integer,text,text),
  mushavo_internal.start_company_checkout(uuid,integer,text,text),public.business_orders(),mushavo_internal.business_orders()
  to authenticated;
notify pgrst,'reload schema';
commit;

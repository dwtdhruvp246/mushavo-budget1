begin;

-- A checkout link identifies a short-lived selection, never a session, a
-- payment or an entitlement. Keep country-specific instructions, amounts,
-- references and proof files out of the handoff. Like sessions, these rows
-- must not be restored from a budget backup.
create table mushavo_internal.browser_checkouts (
  id uuid primary key default gen_random_uuid(),
  buyer uuid not null references public.users(user_id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  price_id uuid not null,
  plan text not null,
  cycle text not null,
  currency text not null,
  purchase_type text check (purchase_type in ('new','renew','seats')),
  requested_seats integer check (requested_seats between 1 and 100),
  new_name text check (length(new_name) between 1 and 100),
  payment_country text,
  -- Private idempotency key for billing_submit. An existing draft instead
  -- keeps its original id so submit_invoice can only update the same row.
  request_id uuid not null,
  draft boolean not null,
  expires_at timestamptz not null,
  check (draft or (purchase_type is not null and requested_seats is not null))
);
alter table mushavo_internal.browser_checkouts enable row level security;
revoke all on mushavo_internal.browser_checkouts from public,anon,authenticated,service_role;
create index browser_checkout_buyer on mushavo_internal.browser_checkouts(buyer,expires_at);
create index browser_checkout_workspace on mushavo_internal.browser_checkouts(workspace_id);
create index browser_checkout_expiry on mushavo_internal.browser_checkouts(expires_at);
-- Expiry is enforced on every read, regardless of cleanup timing.
select cron.schedule('mushavo-checkout-cleanup','*/15 * * * *',
  'delete from mushavo_internal.browser_checkouts where expires_at<=now()');

create function mushavo_internal.start_browser_checkout(
  p_workspace uuid,p_price uuid,p_purchase text,p_seats integer,p_name text,p_country text,p_invoice uuid
) returns uuid language plpgsql security definer set search_path='' as $$
declare
  actor uuid:=auth.uid();
  moment timestamptz:=statement_timestamp();
  target public.workspaces;
  inv public.invoices;
  c mushavo_internal.browser_checkouts;
  q jsonb;
  prior mushavo_internal.browser_checkouts;
begin
  -- Serialize double taps and concurrent submissions just like billing_submit.
  perform from public.users u where u.user_id=actor for update;
  if not found or (public.app_access()->>'staff_mfa_required')::boolean is true then
    raise insufficient_privilege using message='Sign in to the workspace owner account.';
  end if;
  select * into target from public.workspaces w
    where w.id=p_workspace and w.owner_id=actor and not w.suspended for share;
  if not found then raise insufficient_privilege using message='Checkout unavailable for this workspace.'; end if;
  c.buyer:=actor;
  c.workspace_id:=target.id;
  c.draft:=p_invoice is not null;
  c.expires_at:=moment+interval '30 minutes';
  if c.draft then
    if coalesce(p_price::text,p_purchase,p_seats::text,p_name,p_country) is not null then
      raise invalid_parameter_value using message='Choose an existing draft or a new quote.';
    end if;
    select * into inv from public.invoices i where i.id=p_invoice and i.user_id=actor
      and coalesce(i.workspace_id,i.source_workspace_id)=target.id
      and i.status='Awaiting payment' and (i.currency<>'USD' or i.amount=0);
    if not found then raise insufficient_privilege using message='Payment draft unavailable. Get a current quote.'; end if;
    c.request_id:=inv.id;
    c.price_id:=inv.price_id;
    c.plan:=inv.plan;
    c.cycle:=inv.cycle;
    c.currency:=inv.currency;
    c.purchase_type:=inv.purchase_type;
    c.requested_seats:=(inv.quote_snapshot->>'requested_seats')::int;
  else
    if p_purchase='new' then
      if target.kind<>'Personal' then
        raise invalid_parameter_value using message='Start new workspaces from your Personal budget.';
      end if;
      c.new_name:=nullif(btrim(p_name),'');
    end if;
    q:=public.billing_quote(target.id,p_price,p_purchase,p_seats,c.new_name,p_country);
    c.request_id:=gen_random_uuid();
    c.price_id:=p_price;
    c.plan:=q->>'plan';
    c.cycle:=q->>'cycle';
    c.currency:=q->>'currency';
    c.purchase_type:=p_purchase;
    c.requested_seats:=p_seats;
    c.payment_country:=p_country;
  end if;

  -- A retry reuses the link. If it will expire shortly, issue a fresh
  -- link with the same request ID, keeping both tabs on the same order.
  select b.* into prior from mushavo_internal.browser_checkouts b
    where b.buyer=actor and b.workspace_id=target.id and b.expires_at>moment
      and b.draft=c.draft and b.price_id=c.price_id and b.plan=c.plan
      and b.currency=c.currency and b.cycle=c.cycle
      and b.purchase_type is not distinct from c.purchase_type
      and b.requested_seats is not distinct from c.requested_seats
      and b.new_name is not distinct from c.new_name
      and b.payment_country is not distinct from c.payment_country
      and (case when c.draft then b.request_id=c.request_id
                else not exists(select from public.invoices i where i.id=b.request_id) end)
    order by b.expires_at desc limit 1;
  if found then
    if prior.expires_at>moment+interval '3 minutes' then return prior.id; end if;
    c.request_id:=prior.request_id;
  end if;
  if (select count(*) from mushavo_internal.browser_checkouts b where b.buyer=actor and b.expires_at>moment)>=32 then
    raise exception 'Too many open checkouts. Please wait before starting another.';
  end if;
  insert into mushavo_internal.browser_checkouts(
    buyer,workspace_id,price_id,plan,cycle,currency,purchase_type,requested_seats,
    new_name,payment_country,request_id,draft,expires_at)
    values(c.buyer,c.workspace_id,c.price_id,c.plan,c.cycle,c.currency,c.purchase_type,c.requested_seats,
      c.new_name,c.payment_country,c.request_id,c.draft,c.expires_at) returning id into c.id;
  return c.id;
end $$;

create function mushavo_internal.read_browser_checkout(p_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  actor uuid:=auth.uid();
  c mushavo_internal.browser_checkouts;
  inv public.invoices;
  q jsonb;
begin
  select b.* into c from mushavo_internal.browser_checkouts b
    join public.users u on u.user_id=b.buyer
    join public.workspaces w on w.id=b.workspace_id and w.owner_id=u.user_id and not w.suspended
    where b.id=p_id and b.buyer=actor and b.expires_at>statement_timestamp();
  if not found or (public.app_access()->>'staff_mfa_required')::boolean is true then
    raise insufficient_privilege using message='Checkout unavailable. Check your account or open a new link.';
  end if;
  -- Check status before asking for a quote. A submitted request must
  -- display its state even while another sale would be blocked.
  select * into inv from public.invoices i where i.id=c.request_id and i.user_id=actor
    and (case when c.draft then coalesce(i.workspace_id,i.source_workspace_id)
              else i.source_workspace_id end)=c.workspace_id;
  if not found then
    if c.draft then raise insufficient_privilege using message='Payment draft unavailable.'; end if;
    q:=public.billing_quote(c.workspace_id,c.price_id,c.purchase_type,c.requested_seats,
      c.new_name,c.payment_country);
    if (q->>'plan',q->>'cycle',q->>'currency') is distinct from (c.plan,c.cycle,c.currency) then
      raise exception 'The plan changed. Please choose a current offer.';
    end if;
  end if;
  return jsonb_build_object('workspace_id',c.workspace_id,'price_id',c.price_id,
    'plan',c.plan,'cycle',c.cycle,'currency',c.currency,'purchase_type',c.purchase_type,
    'requested_seats',c.requested_seats,'name',c.new_name,'payment_country',c.payment_country,
    'request_id',c.request_id,'invoice_id',inv.id,'status',inv.status,'amount',inv.amount::text,
    'expires_at',c.expires_at);
end $$;

create function public.start_browser_checkout(p_workspace uuid,p_price uuid default null,p_purchase text default null,
  p_seats integer default null,p_name text default null,p_country text default null,p_invoice uuid default null)
returns uuid language sql security invoker set search_path=''
return mushavo_internal.start_browser_checkout(p_workspace,p_price,p_purchase,p_seats,p_name,p_country,p_invoice);
create function public.read_browser_checkout(p_id uuid)
returns jsonb language sql stable security invoker set search_path=''
return mushavo_internal.read_browser_checkout(p_id);

revoke all on function public.start_browser_checkout(uuid,uuid,text,int,text,text,uuid),
  public.read_browser_checkout(uuid),mushavo_internal.start_browser_checkout(uuid,uuid,text,int,text,text,uuid),
  mushavo_internal.read_browser_checkout(uuid) from public,anon,authenticated,service_role;
grant execute on function public.start_browser_checkout(uuid,uuid,text,int,text,text,uuid),
  public.read_browser_checkout(uuid),mushavo_internal.start_browser_checkout(uuid,uuid,text,int,text,text,uuid),
  mushavo_internal.read_browser_checkout(uuid) to authenticated;
notify pgrst,'reload schema';
commit;

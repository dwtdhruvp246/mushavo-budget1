begin;
-- Keep plan switches independent of price publication. Returning active prices
-- preserves accurate comparisons and existing subscribers' renewal options.
-- These replacements preserve the grants and caller checks from 019, 021, 015.
create or replace function public.public_plan_comparison()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'plans', coalesce((
      select jsonb_agg(jsonb_build_object(
        'plan', c.plan, 'available', c.available, 'features', c.features, 'item_limit', c.item_limit,
        'included_seats', c.included_seats) order by k.ordinal)
      from (values ('Free',1),('Personal',2),('Family',3),('Business',4)) k(plan,ordinal)
      join public.billing_catalog c on c.plan=k.plan
    ), '[]'::jsonb),
    'prices', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', p.id, 'plan', p.plan, 'cycle', p.cycle, 'currency', p.currency,
        'amount', p.amount::text, 'decimal_value', p.amount::text,
        'included_seats', p.included_seats) order by p.plan,p.cycle,p.currency)
      from public.prices p
      where p.active and p.plan in ('Personal','Family','Business')
    ), '[]'::jsonb)
  );
$$;

-- An existing Family allowance is not a new purchase.
create or replace function public.family_hub(p_workspace uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  w public.workspaces; owns boolean; editable boolean; active_count int:=0; pending_count int:=0;
  place_count int:=0; owned int; allowance int; subscribed boolean; total int:=0; people jsonb:='[]'::jsonb;
begin
  select * into strict w from public.workspaces x where x.id=p_workspace and exists(select 1 from public.users where user_id=auth.uid()) and x.kind in ('Family','Personal')
    and (x.owner_id=auth.uid() or (x.kind='Family' and public.member_role(x.id) is not null));
  owns:=w.kind='Family' and w.owner_id=auth.uid();
  editable:=owns and mushavo_internal.family_writable(w.id);
  select count(*),coalesce(bool_or(not suspended and paid_through>now()),false) into owned,subscribed
    from public.workspaces where owner_id=auth.uid() and kind='Family';
  select greatest(owned,coalesce((select family_workspace_allowance from public.users where user_id=auth.uid()),0)) into allowance;
  if w.kind='Family' then
    select 1+count(*) into active_count from public.members where workspace_id=w.id;
    select count(*) into pending_count from public.invites where workspace_id=w.id and status='Pending';
    place_count:=mushavo_internal.effective_workspace_seats(w.id);
    select count(*) into total from public.bills where workspace_id=w.id and not paused;
    with active_rows as (
      select w.owner_id id,'Owner'::text role,'-infinity'::timestamptz joined_at
      union all select user_id,relationship_role,joined_at from public.members where workspace_id=w.id
    ), roster_rows as (
      select r.id,r.role,r.joined_at,'Active'::text status,
        coalesce(nullif(trim(u.raw_user_meta_data->>'full_name'),''),nullif(trim(u.raw_user_meta_data->>'name'),''),u.email,'Family member') display_name,
        u.email,coalesce(nullif(u.phone,''),u.raw_user_meta_data->>'phone') phone,coalesce(u.raw_user_meta_data->>'colour',u.raw_user_meta_data->>'color') colour
      from active_rows r join auth.users u on u.id=r.id
      union all select user_id,relationship_role,joined_at,'Removed',display_name,email,phone,colour
        from mushavo_internal.removed_family_members where workspace_id=w.id
    ), workload as (
      select responsible,count(*) assigned from public.bills where workspace_id=w.id and not paused group by responsible
    )
    select coalesce(jsonb_agg(jsonb_build_object('id',r.id,'role',r.role,'status',r.status,'name',r.display_name,
        'email',r.email,'phone',r.phone,'colour',r.colour,'assigned',coalesce(a.assigned,0)
      ) order by (r.role='Owner') desc,r.joined_at nulls first,r.id),'[]'::jsonb) into people
    from roster_rows r left join workload a on a.responsible=r.id;
  end if;
  return jsonb_build_object('owner',owns,'editable',editable,'owned',owned,'limit',allowance,'subscribed',subscribed,
    'family_offer',case
      when not exists(select from public.prices where plan='Family' and active) then 'coming_soon'
      when exists(select from public.billing_catalog where plan='Family' and available) then 'available'
      else 'unavailable' end,
    'can_create',subscribed and owned<allowance,'paid',place_count,'active',active_count,'pending',pending_count,
    'available',greatest(0,place_count-active_count-pending_count),'payments',total,
    'started',case when w.next_seats_at<=now() then w.next_seats_at else w.term_started_at end,'paid_through',w.paid_through,
    'pending_seats',owns and exists(select 1 from public.invoices where workspace_id=w.id and purchase_type in('seats','renew') and status='In review'),
    'pending_new',exists(select 1 from public.invoices where user_id=auth.uid() and plan='Family' and purchase_type='new' and status='In review'),
    'mailbox_verified',public.invitation_mailbox_verified(),'people',people,'invitations',mushavo_internal.family_invitations(case when owns then w.id end,false),
    'pending_cleanup',exists(select 1 from mushavo_internal.family_receipt_cleanup where owner_id=auth.uid()));
end$$;

-- The first paid Personal term uses the renewal API against a Free workspace.
-- Later renewals, including expired subscriptions, keep their existing rights.
create or replace function mushavo_internal.quote_values(p_workspace uuid,p_price uuid,p_purchase text,p_seats int,p_name text,p_clock timestamptz)
returns jsonb language plpgsql stable security definer set search_path='' set timezone='UTC' as $$
declare
  w public.workspaces; price public.prices; catalog public.billing_catalog;
  months int; included int; target_seats int; current_seats int; current_cycle text; current_currency text;
  started timestamptz; ending timestamptz; m_start timestamptz; m_end timestamptz; current_month int;
  full_months int:=0; fraction numeric:=0; total numeric; term_rate numeric; extra int;
begin
  select * into strict w from public.workspaces where id=p_workspace and owner_id=auth.uid()
    and exists(select from public.users where user_id=auth.uid());
  if w.suspended then raise exception 'Workspace suspended'; end if;
  select * into strict price from public.prices where id=p_price and active;
  select * into strict catalog from public.billing_catalog where plan=price.plan;
  if p_purchase is null or p_purchase not in('new','renew','seats') or
    (not catalog.available and (p_purchase='new' or (price.plan='Personal' and w.plan='Free'))) or
    (p_purchase='new' and (price.plan='Personal' or length(trim(coalesce(p_name,''))) not between 1 and 100))
    or (p_purchase<>'new' and price.plan<>w.kind) or (p_purchase='seats' and w.kind='Personal') then
    raise exception 'This purchase is unavailable for the selected workspace'; end if;
  if p_purchase<>'new' and (w.next_seats_at>p_clock or exists(
    select from public.invoices i where i.workspace_id=w.id and i.purchase_type in('seats','renew') and i.status='In review'))
    then raise exception 'The workspace already has a pending payment or scheduled renewal'; end if;
  if p_purchase='new' and exists(select from public.invoices i where i.user_id=w.owner_id and i.plan=price.plan
    and i.purchase_type='new' and i.status='In review') then raise exception 'A new workspace payment awaits review'; end if;
  months:=case price.cycle when 'Annual' then 12 else 1 end;
  included:=coalesce(price.included_seats,catalog.included_seats);
  current_seats:=case when w.kind='Personal' then 1 else mushavo_internal.effective_workspace_seats(w.id) end;
  current_cycle:=case when w.next_seats_at<=p_clock then w.next_cycle else w.billing_cycle end;
  current_currency:=case when w.next_seats_at<=p_clock then w.next_currency else w.billing_currency end;
  term_rate:=case when price.plan='Business' then coalesce(price.term_seat_price,price.monthly_seat_price*months)
                  else price.monthly_seat_price*months end;
  if p_seats is null or p_seats not between 1 and 100 then raise exception 'Choose between 1 and 100 places'; end if;
  if p_purchase='seats' then
    started:=case when w.next_seats_at<=p_clock then w.next_seats_at else w.term_started_at end;
    ending:=w.paid_through;
    if started is null or started>p_clock or ending is null or ending<=p_clock
      or current_cycle is distinct from price.cycle or current_currency is distinct from price.currency
      then raise exception 'Current term dates, cycle and billing currency are required'; end if;
    target_seats:=current_seats+p_seats;
    if target_seats>100 or term_rate is null then raise exception 'Requested places unavailable'; end if;
    if price.plan='Family' then
      -- Each anniversary is computed from the original start (including month-end and leap-year anchors).
      select max(n) into current_month from generate_series(0,months-1) n where started+make_interval(months=>n)<=p_clock;
      m_start:=started+make_interval(months=>current_month);
      m_end:=least(ending,started+make_interval(months=>current_month+1));
      select count(*) into full_months from generate_series(current_month+2,months) n where started+make_interval(months=>n)<=ending;
      fraction:=case when p_clock < m_start+(m_end-m_start)/2 then 0.5 else 0 end;
      total:=round(p_seats*price.monthly_seat_price*(full_months+fraction),public.currency_scale(price.currency));
    else
      fraction:=extract(epoch from ending-p_clock)/extract(epoch from ending-started);
      total:=round(p_seats*term_rate*fraction,public.currency_scale(price.currency));
    end if;
    extra:=p_seats;
  else
    target_seats:=p_seats;
    if target_seats<included or (price.plan='Personal' and target_seats<>1)
      or (p_purchase='renew' and target_seats<mushavo_internal.used_workspace_seats(w.id))
      then raise exception 'Places must cover the included minimum and active or reserved people'; end if;
    extra:=greatest(0,target_seats-included);
    if extra>0 and term_rate is null then raise exception 'Additional places are not configured'; end if;
    started:=case when p_purchase='renew' then greatest(p_clock,w.paid_through) else p_clock end;
    ending:=started+make_interval(months=>months);
    total:=round(price.amount+extra*coalesce(term_rate,0),public.currency_scale(price.currency));
  end if;
  if not public.valid_currency_amount(price.currency,total) then raise exception 'Quote exceeds supported amount'; end if;
  return jsonb_build_object(
    'workspace_id',w.id,'price_id',price.id,'plan',price.plan,'cycle',price.cycle,'currency',price.currency,
    'purchase_type',p_purchase,'name',case when p_purchase='new' then trim(p_name) else w.name end,
    'seats',target_seats,'included_seats',included,'current_seats',case when p_purchase='new' then 0 else current_seats end,
    'extra_seats',extra,'requested_seats',p_seats,'base_amount',price.amount::text,'monthly_seat_price',price.monthly_seat_price::text,
    'term_seat_price',term_rate::text,'amount',total::text,'full_months',full_months,'current_fraction',fraction::text,
    'term_start',started,'term_end',ending,'billing_month_start',m_start,'billing_month_end',m_end,
    'instructions',price.payment_instructions,'quoted_at',p_clock,'expires_at',least(p_clock+interval '15 minutes',
      case when p_purchase='seats' then ending else 'infinity'::timestamptz end));
end $$;

-- Serialize a first purchase with an Admin changing availability. Older
-- drafts without a quote snapshot also pass here when submitted. Already
-- submitted payments can still be reviewed and retried without a new sale.
create function mushavo_internal.guard_plan_sale()
returns trigger language plpgsql security invoker set search_path='' as $$
begin
  if tg_op='UPDATE' and old.status=new.status then return new; end if;
  if new.purchase_type='new' or (new.plan='Personal' and exists(
      select from public.workspaces w where w.id=coalesce(new.workspace_id,new.source_workspace_id) and w.plan='Free'
  )) then
    perform from public.prices p where p.id=new.price_id and p.active and p.plan=new.plan for share;
    if not found then raise exception 'This price is unavailable. Check the current plans.'; end if;
    perform from public.billing_catalog c where c.plan=new.plan and c.available for share;
    if not found then raise exception 'This plan is closed to new purchases.'; end if;
  end if;
  return new;
end $$;
revoke all on function mushavo_internal.guard_plan_sale() from public,anon,authenticated,service_role;
create trigger guard_plan_sale before insert or update of status on public.invoices
  for each row when (new.status in ('Awaiting payment','In review'))
  execute function mushavo_internal.guard_plan_sale();

-- Free controls standalone signup. A paid choice is only a reference to
-- a live offer. It never grants a paid term, a workspace role or approval.
-- Keep the deferred staff exclusions and current identity checks from 012.
create or replace function mushavo_internal.register_new_customer()
returns trigger language plpgsql security definer set search_path='' as $$
declare
  customer auth.users;
  selected text;
begin
  select u.* into customer from auth.users u
    where u.id=new.id and mushavo_internal.is_customer_signup(u)
      and not exists(select from public.staff s where s.user_id=u.id);
  if not found then return null; end if;
  selected:=customer.raw_user_meta_data->>'signup_price';
  if selected is null then
    perform from public.billing_catalog c where c.plan='Free' and c.available for share;
  else
    perform from public.prices p join public.billing_catalog c on c.plan=p.plan
      where p.id::text=selected and p.active and c.available for share of p,c;
  end if;
  if not found then raise exception 'Select an available plan before signing up.'; end if;
  insert into public.users(user_id) values(customer.id) on conflict (user_id) do nothing;
  return null;
end $$;

notify pgrst,'reload schema';
commit;

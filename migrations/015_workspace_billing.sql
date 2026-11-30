begin;

-- One Personal budget per customer, independent purchases for shared workspaces.
alter table public.workspaces drop constraint workspaces_owner_id_kind_key;
create unique index personal_workspace_per_owner on public.workspaces(owner_id,kind) where kind='Personal';
create index shared_workspaces_by_owner on public.workspaces(owner_id,kind) where kind<>'Personal';
alter table public.workspaces
  add column billing_cycle text check (billing_cycle in ('Monthly','Annual')),
  add column billing_currency text check(billing_currency is null or public.currency_scale(billing_currency) is not null),
  add column term_started_at timestamptz,
  add column suspended boolean not null default false,
  add column next_seats integer check (next_seats between 1 and 100),
  add column next_seats_at timestamptz,
  add column next_cycle text check(next_cycle in ('Monthly','Annual')),
  add column next_currency text;
alter table public.prices
  add column included_seats integer check(included_seats between 1 and 100),
  add column monthly_seat_price numeric check(monthly_seat_price is null or (monthly_seat_price>=0 and public.valid_currency_amount(currency,monthly_seat_price))),
  add column payment_instructions text not null default '';
grant insert(included_seats,monthly_seat_price,payment_instructions),
      update(amount,active,included_seats,monthly_seat_price,payment_instructions) on public.prices to authenticated;
create policy update_catalogue_price on public.prices for update to authenticated
  using(exists(select from public.staff where user_id=(select auth.uid()) and role='Super Admin'))
  with check(exists(select from public.staff where user_id=(select auth.uid()) and role='Super Admin'));
create policy admin_price_read on public.prices for select to authenticated
  using(exists(select from public.staff where user_id=(select auth.uid()) and role='Super Admin'));

create table public.billing_catalog(
  plan text primary key check(plan in('Free','Personal','Family','Business')),
  title text not null, description text not null, item_limit integer,
  included_seats integer not null check(included_seats between 1 and 100),
  features text[] not null, available boolean not null
);
insert into public.billing_catalog values
 ('Free','Free','Track the payments in your personal budget.',5,1,
  array['Finance analytics','Recurring payment schedules','Receipt and proof uploads'],true),
 ('Personal','Personal','Manage personal payments, receipts and reports.',null,1,
  array['Finance analytics','Recurring payment schedules','Receipt and proof uploads','Advanced reports','CSV export','Print and PDF reports'],true),
 ('Family','Family','Share a household budget and assign payments to family members.',null,5,
  array['Finance analytics','Recurring payment schedules','Receipt and proof uploads','Advanced reports','CSV export','Print and PDF reports','Member invitations'],true),
 ('Business','Business','Manage company spending, approvals and reports.',null,5,
  array['Finance analytics','Recurring payment schedules','Receipt and proof uploads','Advanced reports','CSV export','Print and PDF reports','Member invitations','Approval controls','Full audit history'],false);
alter table public.billing_catalog enable row level security;
revoke all on public.billing_catalog from public,anon,authenticated;
grant select on public.billing_catalog to authenticated;
grant update(title,description,available,features,included_seats) on public.billing_catalog to authenticated;
create policy read_catalogue on public.billing_catalog for select to authenticated using(true);
create policy edit_catalogue on public.billing_catalog for update to authenticated
  using(exists(select from public.staff where user_id=(select auth.uid()) and role='Super Admin'))
  with check(exists(select from public.staff where user_id=(select auth.uid()) and role='Super Admin'));

alter table public.invoices
  add column workspace_id uuid references public.workspaces on delete set null,
  add column source_workspace_id uuid references public.workspaces on delete set null,
  add column purchase_type text check(purchase_type in('new','renew','seats')),
  add column seats integer check(seats between 1 and 100),
  add column workspace_name text, add column method text, add column payment_date date,
  add column notes text, add column proof_path text, add column review_reason text,
  add column reviewed_by uuid references auth.users on delete set null,
  add column term_start timestamptz, add column term_end timestamptz,
  add column quote_snapshot jsonb;
create policy current_billing_access on public.invoices as restrictive for select to authenticated
  using(exists(select from public.users where user_id=(select auth.uid())) or
        exists(select from public.staff where user_id=(select auth.uid()) and role in('Finance','Super Admin')));
create index invoices_workspace_history on public.invoices(workspace_id,created_at desc);
create index invoices_source_history on public.invoices(source_workspace_id,created_at desc) where source_workspace_id is not null;
create index invoices_pending on public.invoices(user_id,plan) where status='In review';

-- Old invoices predate multiple shared workspaces. Capture their unambiguous association now.
update public.invoices i set workspace_id=w.id,workspace_name=w.name,purchase_type='renew'
  from public.workspaces w where i.user_id=w.owner_id and i.plan=w.kind;
update public.invoices i set source_workspace_id=w.id,purchase_type='new',workspace_name=i.plan||' workspace'
  from public.workspaces w where i.workspace_id is null and w.owner_id=i.user_id and w.kind='Personal'
    and i.status in('Awaiting payment','In review');
with latest as (
  select distinct on(workspace_id) workspace_id,cycle,currency from public.invoices
  where status='Approved' and workspace_id is not null order by workspace_id,reviewed_at desc nulls last,created_at desc
)
update public.workspaces w set billing_cycle=i.cycle,billing_currency=i.currency,
  term_started_at=w.paid_through-case i.cycle when 'Annual' then interval '1 year' else interval '1 month' end
  from latest i where w.id=i.workspace_id and w.paid_through is not null;

create table mushavo_internal.billing_history(
  id bigint generated always as identity primary key,
  workspace_id uuid references public.workspaces on delete set null,invoice_id uuid unique references public.invoices,
  plan text not null,cycle text,seats integer,started_at timestamptz,paid_through timestamptz,
  amount numeric,currency text,purchase_type text not null
);
create index billing_history_by_workspace on mushavo_internal.billing_history(workspace_id,id desc);
revoke all on mushavo_internal.billing_history from public,anon,authenticated;
insert into mushavo_internal.billing_history(workspace_id,invoice_id,plan,cycle,started_at,amount,currency,purchase_type)
select workspace_id,id,plan,cycle,reviewed_at,amount,currency,'renew' from public.invoices where status='Approved';
insert into mushavo_internal.billing_history(workspace_id,plan,cycle,seats,started_at,paid_through,currency,purchase_type)
select id,plan,billing_cycle,seats,term_started_at,paid_through,billing_currency,'Existing term' from public.workspaces where paid_through is not null;

create or replace function mushavo_internal.provision_customer_workspace()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  metadata jsonb;
  home_currency text;
begin
  select raw_user_meta_data into strict metadata from auth.users where id = new.user_id;
  home_currency := metadata->>'currency';
  if public.currency_scale(home_currency) is null then home_currency := 'USD'; end if;
  insert into public.workspaces(owner_id,name,currency,additional_currencies)
    select new.user_id, 'Personal workspace', home_currency, array(
      select distinct code
        from jsonb_array_elements_text(case when jsonb_typeof(metadata->'currencies') = 'array'
          then metadata->'currencies' else '[]'::jsonb end) as chosen(code)
        where code <> home_currency and public.currency_scale(code) is not null order by code
    )
    on conflict (owner_id,kind) where kind='Personal' do nothing;
  return new;
end;
$$;

create function mushavo_internal.workspace_writable(p_workspace uuid)
returns boolean language sql stable security definer set search_path='' as $$
  select exists(select from public.workspaces w where w.id=p_workspace and not w.suspended
    and (w.kind='Personal' or w.paid_through>now()))
$$;
create function mushavo_internal.effective_workspace_seats(p_workspace uuid)
returns int language sql stable security definer set search_path='' as $$
  select case when next_seats_at<=now() then next_seats else seats end from public.workspaces where id=p_workspace
$$;
create function mushavo_internal.used_workspace_seats(p_workspace uuid)
returns int language sql stable security definer set search_path='' as $$
  select (1+(select count(*) from public.members where workspace_id=p_workspace)+
    (select count(*) from public.invites where workspace_id=p_workspace and status='Pending'))::int
$$;
create or replace function public.member_role(w uuid)
returns text language sql stable security definer set search_path='' as $$
  select case when r.role is null then null when x.suspended or (x.kind<>'Personal' and (x.paid_through is null or x.paid_through<=now())) then 'Viewer' else r.role end
  from public.workspaces x cross join lateral (select case when x.owner_id=auth.uid() then 'Owner'
    else (select m.role from public.members m where m.workspace_id=w and m.user_id=auth.uid()) end as role) r
  where x.id=w and exists(select from public.users where user_id=auth.uid())
$$;

-- Apply future seat capacity at the renewal boundary. Pending invitations reserve a place.
create or replace function public.reserve_seat() returns trigger language plpgsql security definer set search_path='' as $$
declare w public.workspaces;
begin
  select * into strict w from public.workspaces where id=new.workspace_id for update;
  if w.owner_id is distinct from auth.uid() or public.member_role(w.id) is distinct from 'Owner' or w.kind='Personal'
    then raise exception 'Active owner access required'; end if;
  if exists(select from auth.users u where lower(u.email)=lower(new.email) and
    (u.id=w.owner_id or exists(select from public.members where workspace_id=w.id and user_id=u.id)))
    then raise exception 'Already a workspace member'; end if;
  if w.kind='Family' and not exists(select from auth.users u where lower(u.email)=lower(new.email))
    then raise exception 'Family invitations require a registered email'; end if;
  if mushavo_internal.used_workspace_seats(w.id)>=least(mushavo_internal.effective_workspace_seats(w.id),coalesce(w.next_seats,100))
    then raise exception 'All workspace places are taken'; end if;
  return new;
end $$;

alter table public.bills add column free_selected boolean not null default false;
create index billing_free_candidates on public.bills(workspace_id,free_selected desc,created_at,id) where not purchase and not paused;
create function mushavo_internal.free_items(w uuid)
returns table(id uuid,name text,active boolean) language sql stable security definer set search_path='' as $$
  select b.id,b.name,row_number() over(order by b.free_selected desc,b.created_at,b.id)<=5
  from public.bills b where b.workspace_id=w and not b.paused and not b.purchase
    and (b.recurrence<>'Once-off' or b.amount>coalesce((select sum(p.amount) from public.payments p where p.bill_id=b.id),0))
  order by b.free_selected desc,b.created_at,b.id
$$;
create function public.free_payment_states(p_workspace uuid)
returns table(id uuid,name text,active boolean) language sql stable security definer set search_path='' as $$
  select f.* from public.workspaces w cross join lateral mushavo_internal.free_items(w.id) f
  where w.id=p_workspace and w.owner_id=auth.uid() and w.kind='Personal' and (w.plan='Free' or w.paid_through<=now())
    and exists(select from public.users where user_id=auth.uid())
$$;
create function public.plan_paused(b public.bills)
returns boolean language sql stable security definer set search_path='' as $$
  select exists(select from public.free_payment_states(b.workspace_id) f where f.id=b.id and not f.active)
$$;
create function public.save_free_payments(p_workspace uuid,p_bills uuid[])
returns void language plpgsql security definer set search_path='' as $$
declare selected_count int;
begin
  perform from public.workspaces where id=p_workspace and owner_id=auth.uid() and kind='Personal'
    and not suspended and (plan='Free' or paid_through<=now()) and exists(select from public.users where user_id=auth.uid()) for update;
  if not found then raise exception 'An eligible Personal workspace is required'; end if;
  select count(*) into selected_count from mushavo_internal.free_items(p_workspace) f where f.id=any(p_bills);
  if cardinality(p_bills) is distinct from 5 or selected_count<>5 then raise exception 'Choose exactly five eligible payments'; end if;
  update public.bills set free_selected=(id=any(p_bills)) where workspace_id=p_workspace and free_selected is distinct from (id=any(p_bills));
end $$;
create function mushavo_internal.guard_schedule_change() returns trigger language plpgsql security definer set search_path='' as $$
declare w public.workspaces; target uuid;
begin
  if tg_table_name='payments' then
    select b.workspace_id,b.id into w.id,target from public.bills b where b.id=new.bill_id;
  else
    if (to_jsonb(new)-'free_selected')=(to_jsonb(old)-'free_selected') then return new; end if;
    if new.paused and not old.paused and (to_jsonb(new)-'paused')=(to_jsonb(old)-'paused') then return new; end if;
    w.id:=old.workspace_id; target:=old.id;
  end if;
  select x.* into strict w from public.workspaces x where x.id=w.id for update;
  if not mushavo_internal.workspace_writable(w.id) then raise exception 'Workspace is read-only'; end if;
  if w.kind='Personal' and (w.plan='Free' or w.paid_through<=now()) and exists(
    select from mushavo_internal.free_items(w.id) f where f.id=target and not f.active)
    then raise exception 'Paused by plan limit'; end if;
  return new;
end $$;
create trigger check_schedule_changes before update on public.bills for each row execute function mushavo_internal.guard_schedule_change();
create trigger check_recording_access before insert on public.payments for each row execute function mushavo_internal.guard_schedule_change();

alter table public.prices add column term_seat_price numeric check(term_seat_price is null or (term_seat_price>=0 and public.valid_currency_amount(currency,term_seat_price)));
grant insert(term_seat_price),update(term_seat_price) on public.prices to authenticated;
create function mushavo_internal.quote_values(p_workspace uuid,p_price uuid,p_purchase text,p_seats int,p_name text,p_clock timestamptz)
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
    (p_purchase='new' and (price.plan='Personal' or not catalog.available or length(trim(coalesce(p_name,''))) not between 1 and 100))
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
create function public.billing_quote(p_workspace uuid,p_price uuid,p_purchase text,p_seats int,p_name text)
returns jsonb language sql stable security definer set search_path='' as $$
  select mushavo_internal.quote_values(p_workspace,p_price,p_purchase,p_seats,p_name,now())
$$;

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
  values('billing-proofs','billing-proofs',false,10485760,array['image/jpeg','image/png','image/webp','application/pdf']);
create policy upload_billing_proof on storage.objects for insert to authenticated with check(
  bucket_id='billing-proofs' and (storage.foldername(name))[1]=(select auth.uid())::text and
  name ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[^/]+$' and exists(select from public.users where user_id=(select auth.uid())));
create policy view_billing_proof on storage.objects for select to authenticated using(
  bucket_id='billing-proofs' and (
    ((storage.foldername(name))[1]=(select auth.uid())::text and exists(select from public.users where user_id=(select auth.uid())))
    or (exists(select from public.staff where user_id=(select auth.uid()) and role in('Finance','Super Admin'))
      and exists(select from public.invoices i where i.proof_path=name))));

create function public.billing_submit(p_id uuid,p_workspace uuid,p_price uuid,p_purchase text,p_seats int,p_name text,
  p_quote jsonb,p_method text,p_date date,p_ref text,p_notes text,p_proof text)
returns uuid language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare q jsonb; invo public.invoices; amount_due numeric; clock_at timestamptz;
begin
  if p_id is null then raise exception 'Request identifier required'; end if;
  -- Serialize source selection, duplicate-ID retries and independently submitted new-workspace purchases for this buyer.
  perform from public.users where user_id=auth.uid() for update;
  if not found then raise insufficient_privilege; end if;
  perform from public.workspaces where id=p_workspace and owner_id=auth.uid() for update;
  if not found then raise insufficient_privilege; end if;
  select * into invo from public.invoices where id=p_id;
  if found then
    if invo.user_id=auth.uid() and invo.source_workspace_id=p_workspace and invo.price_id=p_price
       and invo.purchase_type=p_purchase and invo.quote_snapshot=p_quote and invo.method is not distinct from nullif(trim(p_method),'')
       and invo.payment_date is not distinct from p_date and invo.reference is not distinct from nullif(trim(p_ref),'')
       and invo.notes is not distinct from nullif(trim(p_notes),'') and invo.proof_path is not distinct from nullif(p_proof,'')
       and (p_quote->>'requested_seats')::int=p_seats and (p_purchase<>'new' or invo.workspace_name=trim(p_name))
       then return p_id; end if;
    raise exception 'Request identifier already used';
  end if;
  perform from public.prices where id=p_price for share;
  clock_at:=(p_quote->>'quoted_at')::timestamptz;
  if clock_at is null or clock_at>now() or clock_at<=now()-interval '15 minutes' then raise exception 'Refresh the expired quote'; end if;
  q:=mushavo_internal.quote_values(p_workspace,p_price,p_purchase,p_seats,p_name,clock_at);
  if q is distinct from p_quote or (q->>'expires_at')::timestamptz<=now() then raise exception 'Refresh the changed quote'; end if;
  if p_purchase='seats' and q->>'plan'='Family' and
    (mushavo_internal.quote_values(p_workspace,p_price,p_purchase,p_seats,p_name,now())->>'amount') is distinct from (q->>'amount')
    then raise exception 'Refresh the changed quote'; end if;
  amount_due:=(q->>'amount')::numeric;
  if amount_due>0 and (p_method is null or p_method not in('EFT','Bank deposit','Cash','Card','Other')
    or p_date is null or not isfinite(p_date) or p_date>current_date or length(trim(coalesce(p_ref,''))) not between 2 and 240)
    then raise exception 'Enter a payment method, valid date and payment reference'; end if;
  if amount_due=0 and (nullif(p_method,'') is not null or p_date is not null or nullif(p_ref,'') is not null or nullif(p_proof,'') is not null)
    then raise exception 'Payment details do not apply to a no-charge request'; end if;
  if length(coalesce(p_notes,''))>2000 then raise exception 'Notes exceed 2000 characters'; end if;
  if nullif(p_proof,'') is not null and (
    split_part(p_proof,'/',1)<>auth.uid()::text or split_part(p_proof,'/',2)<>p_id::text or
    not exists(select from storage.objects where bucket_id='billing-proofs' and name=p_proof and owner_id=auth.uid()::text))
    then raise exception 'Payment proof unavailable'; end if;
  insert into public.invoices(id,user_id,price_id,plan,cycle,currency,amount,status,reference,workspace_id,source_workspace_id,
    purchase_type,seats,workspace_name,method,payment_date,notes,proof_path,term_start,term_end,quote_snapshot)
  values(p_id,auth.uid(),p_price,q->>'plan',q->>'cycle',q->>'currency',amount_due,'In review',nullif(trim(p_ref),''),
    case when p_purchase<>'new' then p_workspace end,p_workspace,p_purchase,(q->>'seats')::int,q->>'name',nullif(trim(p_method),''),
    p_date,nullif(trim(p_notes),''),nullif(p_proof,''),(q->>'term_start')::timestamptz,(q->>'term_end')::timestamptz,q);
  return p_id;
end $$;

create function public.billing_review(p_id uuid,p_approve boolean,p_reason text)
returns void language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare
  i public.invoices; w public.workspaces; target uuid; preferred text; started timestamptz; ending timestamptz;
  total_seats int; cycle_months int; action text; current_seats int;
begin
  if not exists(select from public.staff where user_id=auth.uid() and role in('Finance','Super Admin')) or p_approve is null
    then raise insufficient_privilege using message='Finance access required'; end if;
  select * into strict i from public.invoices where id=p_id and user_id<>auth.uid() for update;
  if i.status=(case when p_approve then 'Approved' else 'Declined' end) then return; end if;
  if i.status<>'In review' then raise exception 'This invoice is not awaiting review'; end if;
  if length(coalesce(p_reason,''))>2000 then raise exception 'Review reason exceeds 2000 characters'; end if;
  if not p_approve then
    if nullif(trim(p_reason),'') is null then raise exception 'Enter a reason for declining this payment'; end if;
    update public.invoices set status='Declined',review_reason=nullif(trim(p_reason),''),reviewed_by=auth.uid(),reviewed_at=now() where id=p_id;
    return;
  end if;

  perform from auth.users where id=i.user_id for update;
  if i.quote_snapshot is not null and not exists(select from public.users where user_id=i.user_id) then
    raise exception 'The purchasing account no longer has customer access'; end if;
  select currency into preferred from public.workspaces where owner_id=i.user_id and kind='Personal';
  cycle_months:=case when i.cycle='Annual' then 12 else 1 end;
  target:=i.workspace_id;
  action:=i.purchase_type;
  if i.quote_snapshot is null then
    -- A legacy invoice has no shared-workspace selector. Resolve only an unambiguous existing term.
    if action='new' then
      if i.source_workspace_id is null or not exists(select from public.workspaces where id=i.source_workspace_id and owner_id=i.user_id and not suspended)
        then raise exception 'Source workspace no longer available'; end if;
    elsif target is null then
      if action='renew' then raise exception 'Purchased workspace no longer available'; end if;
      if (select count(*) from public.workspaces where owner_id=i.user_id and kind=i.plan)>1 then
        raise exception 'Legacy invoice has multiple possible workspaces. Reissue it for the selected workspace.';
      end if;
      select id into target from public.workspaces where owner_id=i.user_id and kind=i.plan;
    end if;
    action:=case when target is null then 'new' else 'renew' end;
  elsif action='new' then
    if i.source_workspace_id is null or not exists(select from public.workspaces where id=i.source_workspace_id and owner_id=i.user_id and not suspended)
      then raise exception 'Source workspace no longer available'; end if;
  elsif target is null then raise exception 'Purchased workspace no longer available';
  end if;

  if target is not null then
    select * into strict w from public.workspaces where id=target and owner_id=i.user_id and kind=i.plan for update;
    if w.suspended then raise exception 'Workspace suspended'; end if;
    current_seats:=mushavo_internal.effective_workspace_seats(w.id);
    if w.next_seats_at<=now() then
      update public.workspaces set seats=next_seats,billing_cycle=next_cycle,billing_currency=next_currency,
        term_started_at=next_seats_at,next_seats=null,next_seats_at=null,next_cycle=null,next_currency=null
        where id=w.id returning * into w;
    end if;
  end if;
  started:=coalesce(i.term_start,greatest(now(),w.paid_through));
  ending:=coalesce(i.term_end,started+make_interval(months=>cycle_months));
  total_seats:=coalesce(i.seats,current_seats,case when i.plan='Personal' then 1 else 5 end);
  if ending<=now() then raise exception 'The quoted term has ended. Request a fresh quote.'; end if;
  if action='new' then
    insert into public.workspaces(owner_id,name,kind,plan,currency,billing_currency,billing_cycle,term_started_at,paid_through,seats)
    values(i.user_id,coalesce(i.workspace_name,i.plan||' workspace'),i.plan,i.plan,coalesce(preferred,'USD'),i.currency,i.cycle,started,ending,total_seats)
    returning id into target;
  elsif action='seats' then
    if w.next_seats_at is not null or w.term_started_at is distinct from started or w.paid_through is distinct from ending
       or w.billing_cycle is distinct from i.cycle or w.billing_currency is distinct from i.currency
       or current_seats is distinct from (i.quote_snapshot->>'current_seats')::int
      then raise exception 'The workspace term changed after submission'; end if;
    update public.workspaces set seats=total_seats where id=target;
  else
    if w.next_seats_at is not null or (w.paid_through>started)
       or total_seats<mushavo_internal.used_workspace_seats(w.id)
      then raise exception 'The workspace term or reserved places changed after submission'; end if;
    if w.paid_through>now() and i.quote_snapshot is not null then
      update public.workspaces set plan=i.plan,paid_through=ending,next_seats_at=started,next_seats=total_seats,
        next_cycle=i.cycle,next_currency=i.currency where id=target;
    else
      update public.workspaces set plan=i.plan,paid_through=ending,term_started_at=started,billing_cycle=i.cycle,
        billing_currency=i.currency,seats=total_seats where id=target;
    end if;
  end if;
  update public.invoices set status='Approved',receipt=gen_random_uuid(),reviewed_by=auth.uid(),reviewed_at=now(),review_reason=nullif(trim(p_reason),''),
    workspace_id=target,workspace_name=coalesce(workspace_name,w.name,i.plan||' workspace'),purchase_type=action,
    term_start=started,term_end=ending,seats=total_seats where id=p_id;
  insert into mushavo_internal.billing_history(workspace_id,invoice_id,plan,cycle,seats,started_at,paid_through,amount,currency,purchase_type)
  values(target,i.id,i.plan,i.cycle,total_seats,case when action='seats' then now() else started end,ending,i.amount,i.currency,action);
end $$;
create or replace function public.review_invoice(p_id uuid,p_approve boolean)
returns void language sql security definer set search_path='' as $$select public.billing_review(p_id,p_approve,case when not p_approve then 'Declined in legacy review' end)$$;

create or replace function public.staff_grant(p_email text,p_kind text,p_name text,p_until date,p_seats int)
returns void language plpgsql security definer set search_path='' as $$
declare u uuid; preferred text; w public.workspaces; target uuid;
begin
  if not exists(select from public.staff where user_id=auth.uid() and role='Super Admin')
    or p_kind is null or p_kind not in('Personal','Family','Business') or p_until is null or p_until<=current_date or not isfinite(p_until)
    or p_seats is null or p_seats not between 1 and 100 or length(trim(coalesce(p_name,''))) not between 1 and 100
    then raise exception 'An authorized staff grant and future expiry are required'; end if;
  select id into strict u from auth.users where lower(email)=lower(trim(p_email)) and email_confirmed_at is not null for update;
  select currency into preferred from public.workspaces where owner_id=u and kind='Personal';
  if (select count(*) from public.workspaces where owner_id=u and kind=p_kind and (p_kind='Personal' or name=trim(p_name)))>1
    then raise exception 'Several workspaces match this grant name'; end if;
  select * into w from public.workspaces where owner_id=u and kind=p_kind and (p_kind='Personal' or name=trim(p_name)) for update;
  if found then
    if w.next_seats_at>now() or exists(select from public.invoices where workspace_id=w.id and status='In review') then
      raise exception 'Review the existing renewal or pending payment first'; end if;
    update public.workspaces set plan=p_kind,paid_through=greatest(paid_through,p_until+interval '1 day'),
      seats=greatest(mushavo_internal.effective_workspace_seats(w.id),p_seats),term_started_at=coalesce(term_started_at,now()),
      next_seats=null,next_seats_at=null,next_cycle=null,next_currency=null where id=w.id returning * into w;
  else
    insert into public.workspaces(owner_id,name,kind,plan,paid_through,term_started_at,seats,currency)
    values(u,trim(p_name),p_kind,p_kind,p_until+interval '1 day',now(),p_seats,coalesce(preferred,'USD')) returning * into w;
  end if;
  insert into mushavo_internal.billing_history(workspace_id,plan,cycle,seats,started_at,paid_through,purchase_type)
    values(w.id,p_kind,w.billing_cycle,w.seats,now(),w.paid_through,'Staff grant');
end $$;

create function public.billing_summary(p_workspace uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  w public.workspaces; profile_role text; used int; pending int; choices jsonb:='[]'; active_items int:=0;
  history_rows jsonb:='[]'; pending_plans jsonb:='[]'; catalog_rows jsonb; current_cycle text; cur text; started timestamptz;
  instructions text; pending_new_family boolean:=false;
begin
  if not exists(select from public.users where user_id=auth.uid()) then raise insufficient_privilege; end if;
  select * into strict w from public.workspaces where id=p_workspace and
    (owner_id=auth.uid() or exists(select from public.members where workspace_id=p_workspace and user_id=auth.uid()));
  profile_role:=case when w.owner_id=auth.uid() then 'Owner' else (select role from public.members where workspace_id=w.id and user_id=auth.uid()) end;
  select count(*) into pending from public.invites where workspace_id=w.id and status='Pending';
  used:=1+pending+(select count(*) from public.members where workspace_id=w.id);
  current_cycle:=case when w.next_seats_at<=now() then w.next_cycle else w.billing_cycle end;
  cur:=case when w.next_seats_at<=now() then w.next_currency else w.billing_currency end;
  started:=case when w.next_seats_at<=now() then w.next_seats_at else w.term_started_at end;
  if profile_role='Owner' then
    if w.kind='Personal' then
      if w.plan='Free' or w.paid_through<=now() then
        select coalesce(jsonb_agg(to_jsonb(f)),'[]'),count(*) filter(where active)
          into choices,active_items from mushavo_internal.free_items(w.id) f;
      else
        select count(*) into active_items from mushavo_internal.free_items(w.id);
      end if;
    end if;
    select coalesce(jsonb_agg(to_jsonb(h)-'workspace_id'-'id' order by h.id desc),'[]') into history_rows
      from mushavo_internal.billing_history h where h.workspace_id=w.id;
    select coalesce(jsonb_agg(distinct plan),'[]') into pending_plans from public.invoices i
      where i.user_id=auth.uid() and i.status='In review' and (i.workspace_id=w.id or (i.workspace_id is null and i.source_workspace_id=w.id));
    select p.payment_instructions into instructions from public.prices p where p.plan=w.kind and p.active
      and p.cycle=coalesce(current_cycle,'Monthly') and p.currency=coalesce(cur,w.currency)
      order by id limit 1;
  end if;
  select exists(select from public.invoices where user_id=auth.uid() and plan='Family' and purchase_type='new' and status='In review') into pending_new_family;
  select jsonb_agg(to_jsonb(c) order by array_position(array['Free','Personal','Family','Business'],c.plan))
    into catalog_rows from public.billing_catalog c;
  return jsonb_build_object('status',case when w.suspended then 'Suspended' when w.paid_through<=now() or (w.kind<>'Personal' and w.paid_through is null) then 'Expired' else 'Active' end,
    'role',profile_role,'plan',w.plan,'cycle',current_cycle,'currency',coalesce(cur,w.currency),'seats',case when w.kind='Personal' then 1 else mushavo_internal.effective_workspace_seats(w.id) end,
    'started_at',started,'paid_through',w.paid_through,'used',used,'active',used-pending,'pending',pending,
    'next_seats',case when w.next_seats_at>now() then w.next_seats end,'next_seats_at',case when w.next_seats_at>now() then w.next_seats_at end,
    'has_pending',profile_role='Owner' and exists(select from public.invoices where workspace_id=w.id and status='In review'),
    'pending_new_family',pending_new_family,'pending_plans',pending_plans,'instructions',instructions,
    'active_items',active_items,'free_items',choices,'catalog',catalog_rows,'history',history_rows);
end $$;

create function public.remove_free_payment(p_workspace uuid,p_bill uuid)
returns void language plpgsql security definer set search_path='' as $$
begin
  perform from public.workspaces where id=p_workspace and owner_id=auth.uid() and kind='Personal'
    and not suspended and (plan='Free' or paid_through<=now()) and exists(select from public.users where user_id=auth.uid()) for update;
  if not found then raise insufficient_privilege; end if;
  if exists(select from public.bills where id=p_bill and workspace_id=p_workspace and paused) then return; end if;
  if not exists(select from mushavo_internal.free_items(p_workspace) f where f.id=p_bill and not f.active) then
    raise exception 'Select a payment paused by the plan limit'; end if;
  update public.bills set paused=true where workspace_id=p_workspace and id=p_bill;
end $$;

create function public.workspace_writable(p_workspace uuid)
returns boolean language sql stable security definer set search_path='' as $$
  select public.member_role(p_workspace) is not null and mushavo_internal.workspace_writable(p_workspace)
$$;

alter policy change_workspace_currency on public.workspaces
  using(owner_id=(select auth.uid()) and not suspended and (kind='Personal' or paid_through>now()))
  with check(owner_id=(select auth.uid()) and not suspended and (kind='Personal' or paid_through>now()));

-- Older RPCs and direct table inserts share these checks, including imports from previously deployed clients.
create function mushavo_internal.guard_workspace_change() returns trigger language plpgsql security definer set search_path='' as $$
begin
  perform from public.workspaces where id=new.workspace_id for share;
  if not mushavo_internal.workspace_writable(new.workspace_id) then raise exception 'Workspace is read-only'; end if;
  return new;
end $$;
do $$
declare name text;
begin
  foreach name in array array['bills','accounts','movements','requests','budgets','members'] loop
    execute format('create trigger enforce_workspace_access before insert or update on public.%I for each row execute function mushavo_internal.guard_workspace_change()',name);
  end loop;
end $$;
-- Keep the pre-request access gate intact. Staff-only identities may visit their authorized billing endpoints.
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
  if endpoint not in('rpc/app_access','staff','prices','billing_catalog','enquiries','tickets','ticket_messages',
     'invoices','rpc/platform_directory','rpc/staff_grant','rpc/review_invoice','rpc/billing_review','rpc/staff_family_allowance','rpc/customer_access_directory')
    then raise sqlstate 'PT403' using message='This account has staff access. Open the staff console.'; end if;
end $$;

revoke all on function mushavo_internal.effective_workspace_seats(uuid),mushavo_internal.used_workspace_seats(uuid),
  mushavo_internal.workspace_writable(uuid),mushavo_internal.free_items(uuid),mushavo_internal.guard_schedule_change(),
  mushavo_internal.guard_workspace_change(),mushavo_internal.quote_values(uuid,uuid,text,int,text,timestamptz)
  from public,anon,authenticated;
revoke all on function public.workspace_writable(uuid),public.free_payment_states(uuid),public.plan_paused(public.bills),
  public.remove_free_payment(uuid,uuid),public.save_free_payments(uuid,uuid[]),public.billing_summary(uuid),
  public.billing_quote(uuid,uuid,text,int,text),public.billing_review(uuid,boolean,text),
  public.billing_submit(uuid,uuid,uuid,text,int,text,jsonb,text,date,text,text,text)
  from public,anon;
grant execute on function public.workspace_writable(uuid),public.free_payment_states(uuid),public.plan_paused(public.bills),
  public.remove_free_payment(uuid,uuid),public.save_free_payments(uuid,uuid[]),public.billing_summary(uuid),
  public.billing_quote(uuid,uuid,text,int,text),public.billing_review(uuid,boolean,text),
  public.billing_submit(uuid,uuid,uuid,text,int,text,jsonb,text,date,text,text,text)
  to authenticated;

-- Legacy clients submit a reference against an invoice draft. Bind future drafts to exactly one workspace.
create or replace function public.quote(p_price uuid,p_id uuid)
returns void language plpgsql security definer set search_path='' as $$
declare p public.prices; target public.workspaces; action text; qty int; q jsonb; i public.invoices;
begin
  perform from public.users where user_id=auth.uid() for update;
  if not found then raise insufficient_privilege; end if;
  select * into i from public.invoices where id=p_id;
  if found then
    if i.user_id=auth.uid() and i.price_id=p_price then return; end if;
    raise exception 'Request identifier already used';
  end if;
  select * into strict p from public.prices where id=p_price and active and plan<>'Business';
  if (select count(*) from public.workspaces where owner_id=auth.uid() and kind=p.plan)>1 then
    raise exception 'Choose which workspace to renew'; end if;
  select * into target from public.workspaces where owner_id=auth.uid() and kind=p.plan for update;
  action:='renew';
  if not found and p.plan='Family' then
    select * into strict target from public.workspaces where owner_id=auth.uid() and kind='Personal' for update;
    action:='new';
  end if;
  select coalesce(p.included_seats,c.included_seats) into qty from public.billing_catalog c where c.plan=p.plan;
  if action='renew' and p.plan<>'Personal' then qty:=greatest(qty,mushavo_internal.effective_workspace_seats(target.id)); end if;
  q:=mushavo_internal.quote_values(target.id,p.id,action,qty,p.plan||' workspace',now());
  insert into public.invoices(id,user_id,price_id,plan,cycle,currency,amount,workspace_id,source_workspace_id,purchase_type,
    seats,workspace_name,term_start,term_end,quote_snapshot)
  values(p_id,auth.uid(),p.id,p.plan,p.cycle,p.currency,(q->>'amount')::numeric,case when action='renew' then target.id end,
    target.id,action,qty,q->>'name',(q->>'term_start')::timestamptz,(q->>'term_end')::timestamptz,q);
end $$;
create or replace function public.submit_invoice(p_id uuid,p_ref text)
returns void language plpgsql security definer set search_path='' as $$
declare i public.invoices; updated_quote jsonb;
begin
  perform from public.users where user_id=auth.uid() for update;
  if not found then raise insufficient_privilege; end if;
  if length(trim(coalesce(p_ref,''))) not between 2 and 240 then raise exception 'Enter the payment reference'; end if;
  select * into strict i from public.invoices where id=p_id and user_id=auth.uid() for update;
  if i.status='In review' and i.reference=trim(p_ref) then return; end if;
  if i.status<>'Awaiting payment' then raise exception 'Invoice unavailable'; end if;
  if i.quote_snapshot is not null then
    perform from public.workspaces where id=i.source_workspace_id and owner_id=auth.uid() for update;
    updated_quote:=mushavo_internal.quote_values(i.source_workspace_id,i.price_id,i.purchase_type,
      (i.quote_snapshot->>'requested_seats')::int,i.workspace_name,now());
    if (updated_quote - array['quoted_at','expires_at','term_start','term_end']) <>
        (i.quote_snapshot - array['quoted_at','expires_at','term_start','term_end'])
      then raise exception 'Price or entitlement changed. Request a fresh invoice.'; end if;
  else
    perform from public.workspaces where id=coalesce(i.workspace_id,i.source_workspace_id) and owner_id=auth.uid() and not suspended for update;
    if not found then raise exception 'Workspace unavailable'; end if;
  end if;
  update public.invoices set reference=trim(p_ref),status='In review',quote_snapshot=coalesce(updated_quote,quote_snapshot),
    term_start=coalesce((updated_quote->>'term_start')::timestamptz,term_start),
    term_end=coalesce((updated_quote->>'term_end')::timestamptz,term_end) where id=p_id;
end $$;

notify pgrst,'reload schema';
commit;

-- ISO 4217 accounting precision. The offline catalogue test checks every code against this snapshot.
create function public.currency_scale(code text) returns integer
language sql immutable strict parallel safe set search_path = '' as $$
  select case
    when code in ('BIF','CLP','DJF','GNF','ISK','JPY','KMF','KRW','PYG','RWF','UGX','VND','VUV','XAF','XOF','XPF') then 0
    when code in ('AED','AFN','ALL','AMD','AOA','ARS','AUD','AWG','AZN','BAM','BBD','BDT','BMD','BND','BOB','BRL','BSD','BTN','BWP','BYN','BZD','CAD','CDF','CHF','CNY','COP','CRC','CUP','CVE','CZK','DKK','DOP','DZD','EGP','ERN','ETB','EUR','FJD','FKP','GBP','GEL','GHS','GIP','GMD','GTQ','GYD','HKD','HNL','HTG','HUF','IDR','ILS','INR','IRR','JMD','KES','KGS','KHR','KPW','KYD','KZT','LAK','LBP','LKR','LRD','LSL','MAD','MDL','MGA','MKD','MMK','MNT','MOP','MRU','MUR','MVR','MWK','MXN','MYR','MZN','NAD','NGN','NIO','NOK','NPR','NZD','PAB','PEN','PGK','PHP','PKR','PLN','QAR','RON','RSD','RUB','SAR','SBD','SCR','SDG','SEK','SGD','SHP','SLE','SOS','SRD','SSP','STN','SYP','SZL','THB','TJS','TMT','TOP','TRY','TTD','TWD','TZS','UAH','USD','UYU','UZS','VES','WST','XCD','XCG','YER','ZAR','ZMW','ZWG') then 2
    when code in ('BHD','IQD','JOD','KWD','LYD','OMR','TND') then 3
  end;
$$;

create function public.valid_currency_amount(code text, value numeric) returns boolean
language sql immutable parallel safe set search_path = '' as $$
  select coalesce(abs(value) < 100000000000000
    and value = trunc(value, public.currency_scale(code)), false);
$$;
revoke all on function public.currency_scale(text), public.valid_currency_amount(text,numeric) from public;
grant execute on function public.currency_scale(text), public.valid_currency_amount(text,numeric)
  to authenticated, service_role;

-- Use unconstrained numeric so Postgres validates the submitted decimal before any rounding.
do $$
declare
  relation_name text;
  amount_column text;
begin
  foreach relation_name in array array['workspaces','bills','movements','accounts','requests','budgets','prices','invoices'] loop
    if relation_name <> 'invoices' then
      execute format('alter table public.%I drop constraint %I',relation_name,relation_name||'_currency_check');
    end if;
    execute format('alter table public.%I add constraint %I check (public.currency_scale(currency) is not null)',
      relation_name,relation_name||'_currency_check');
    if relation_name <> 'workspaces' then
      amount_column := case when relation_name='accounts' then 'opening' else 'amount' end;
      execute format('alter table public.%I alter column %I type numeric',relation_name,amount_column);
      execute format('alter table public.%I add constraint %I check (public.valid_currency_amount(currency, %I))',
        relation_name,relation_name||'_currency_amount',amount_column);
    end if;
  end loop;
end;
$$;
alter table public.payments alter column amount type numeric;
create function mushavo_internal.check_payment_amount() returns trigger
language plpgsql set search_path = '' as $$
declare code text;
begin
  select currency into strict code from public.bills where id=new.bill_id;
  if not public.valid_currency_amount(code,new.amount) then
    raise check_violation using message = 'Check the amount and decimal places for ' || code || '.';
  end if;
  return new;
end;
$$;
revoke all on function mushavo_internal.check_payment_amount() from public, anon, authenticated;
create trigger payment_amount_precision before insert or update of amount,bill_id on public.payments
  for each row execute function mushavo_internal.check_payment_amount();

create or replace function mushavo_internal.provision_customer_workspace()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.workspaces(owner_id,name,currency)
    select u.id, 'Personal workspace',
      case when public.currency_scale(u.raw_user_meta_data->>'currency') is not null
        then u.raw_user_meta_data->>'currency' else 'ZAR' end
    from auth.users u where u.id=new.user_id
    on conflict (owner_id,kind) do nothing;
  return new;
end;
$$;

grant update(currency) on public.workspaces to authenticated;
create policy change_workspace_currency on public.workspaces for update to authenticated
  using (owner_id=(select auth.uid())) with check (owner_id=(select auth.uid()));

create or replace function public.record_payment(p_id uuid,p_bill uuid,p_due date,p_date date,p_amount numeric,
  p_method text,p_reference text,p_payer uuid default null,p_notes text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare b public.bills; existing public.payments; cadence int; n int;
begin
  select bills.* into strict b from public.bills join public.workspaces w on w.id=bills.workspace_id
    where bills.id=p_bill and public.member_role(w.id) in ('Owner','Reviewer','Member') and not bills.paused
      and (w.kind='Personal' or w.paid_through>now()) for update of bills;
  select * into existing from public.payments where id=p_id;
  if found then
    if existing.bill_id=p_bill and existing.due_date=p_due and existing.amount=p_amount and existing.recorder=auth.uid() then return; end if;
    raise exception 'Request identifier already used';
  end if;
  cadence := case b.recurrence when 'Monthly' then 1 when 'Quarterly' then 3 when 'Yearly' then 12
    when 'Every N months' then b.interval_count when 'Every N days' then -1 else 0 end;
  n := (extract(year from p_due)-extract(year from b.due_date))*12+extract(month from p_due)-extract(month from b.due_date);
  if (cadence=-1 and (p_due<b.due_date or mod(p_due-b.due_date,b.interval_count)<>0)) or n<0
     or (cadence=0 and p_due<>b.due_date)
     or (cadence>0 and (mod(n,cadence)<>0 or (b.due_date+make_interval(months=>n))::date<>p_due))
    then raise exception 'Invalid due occurrence'; end if;
  if not public.valid_currency_amount(b.currency,p_amount) then raise exception 'Check the amount for %.', b.currency; end if;
  if p_date>current_date or p_amount<=0 or
    p_amount>b.amount-coalesce((select sum(amount) from public.payments where bill_id=p_bill and due_date=p_due),0)
    then raise exception 'Check the paid date and current remaining balance'; end if;
  if p_payer is not null and not exists(select 1 from public.roster(b.workspace_id) where id=p_payer)
    then raise exception 'Payer must be an active member'; end if;
  insert into public.payments(id,bill_id,due_date,paid_date,amount,method,reference,recorder,payer,payer_name,recorder_name,notes)
    values(p_id,p_bill,p_due,p_date,p_amount,p_method,p_reference,auth.uid(),coalesce(p_payer,auth.uid()),
      (select name from public.roster(b.workspace_id) where id=coalesce(p_payer,auth.uid())),
      (select name from public.roster(b.workspace_id) where id=auth.uid()),p_notes);
end;
$$;

create or replace function public.record_purchase(p_id uuid,p_workspace uuid,p_name text,p_amount numeric,p_currency text,
  p_category text,p_date date,p_method text,p_ref text,p_notes text,p_payer uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(public.member_role(p_workspace),'') not in ('Owner','Member','Reviewer') then raise exception 'Access required'; end if;
  insert into public.bills(id,workspace_id,name,amount,currency,category,due_date,recurrence,responsible,purchase)
    values(p_id,p_workspace,p_name,p_amount,p_currency,p_category,p_date,'Once-off',auth.uid(),true)
    on conflict(id) do nothing;
  if not found and not exists(select 1 from public.bills where id=p_id and purchase and workspace_id=p_workspace
      and amount=p_amount and currency=p_currency and due_date=p_date) then
    raise exception 'Request identifier already used for another purchase';
  end if;
  perform public.record_payment(p_id,p_id,p_date,p_date,p_amount,p_method,p_ref,p_payer,p_notes);
end;
$$;

create or replace function public.review_invoice(p_id uuid,p_approve boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare i public.invoices; term interval; preferred text;
begin
  if not exists(select 1 from public.staff where user_id=auth.uid() and role in('Finance','Super Admin'))
    then raise exception 'Finance access required'; end if;
  select * into strict i from public.invoices where id=p_id and user_id<>auth.uid() for update;
  if i.status='Approved' and p_approve then return; end if;
  if i.status<>'In review' then raise exception 'This invoice is not awaiting review'; end if;
  if p_approve then
    term := case when i.cycle='Monthly' then interval '1 month' else interval '1 year' end;
    select currency into preferred from public.workspaces where owner_id=i.user_id and kind='Personal';
    insert into public.workspaces(owner_id,name,kind,currency,plan,paid_through)
      values(i.user_id,i.plan||' workspace',i.plan,coalesce(preferred,i.currency),i.plan,now()+term)
      on conflict(owner_id,kind) do update set plan=i.plan,paid_through=greatest(now(),public.workspaces.paid_through)+term;
  end if;
  update public.invoices set status=case when p_approve then 'Approved' else 'Declined' end,
    receipt=case when p_approve then gen_random_uuid() end,reviewed_at=now() where id=p_id;
end;
$$;

create or replace function public.staff_grant(p_email text,p_kind text,p_name text,p_until date,p_seats int)
returns void language plpgsql security definer set search_path = '' as $$
declare u uuid; preferred text;
begin
  if not exists(select 1 from public.staff where user_id=auth.uid() and role='Super Admin') or
     p_kind not in('Personal','Family','Business') or p_until<=current_date then
    raise exception 'An authorized staff grant and future expiry are required';
  end if;
  select id into strict u from auth.users where lower(email)=lower(trim(p_email)) and email_confirmed_at is not null;
  select currency into preferred from public.workspaces where owner_id=u and kind='Personal';
  insert into public.workspaces(owner_id,name,kind,plan,paid_through,seats,currency)
    values(u,p_name,p_kind,p_kind,p_until+interval '1 day',p_seats,coalesce(preferred,'ZAR'))
    on conflict(owner_id,kind) do update set plan=p_kind,paid_through=greatest(public.workspaces.paid_through,excluded.paid_through),
      seats=greatest(public.workspaces.seats,excluded.seats);
end;
$$;
notify pgrst, 'reload schema';

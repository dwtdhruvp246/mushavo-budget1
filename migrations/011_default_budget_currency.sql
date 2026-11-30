-- Apply the new default to future workspaces and preserve explicit budgeting preferences.
alter table public.workspaces alter column currency set default 'USD';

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
    on conflict (owner_id,kind) do nothing;
  return new;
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
      values(i.user_id,i.plan||' workspace',i.plan,coalesce(preferred,'USD'),i.plan,now()+term)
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
    values(u,p_name,p_kind,p_kind,p_until+interval '1 day',p_seats,coalesce(preferred,'USD'))
    on conflict(owner_id,kind) do update set plan=p_kind,paid_through=greatest(public.workspaces.paid_through,excluded.paid_through),
      seats=greatest(public.workspaces.seats,excluded.seats);
end;
$$;

notify pgrst, 'reload schema';

-- Keep account preferences on the owner's Personal workspace, provisioned only after approval.
-- Workspace defaults and previously recorded amounts continue to use their existing columns.
create function public.valid_currency_selection(codes text[]) returns boolean
language sql immutable strict parallel safe set search_path = '' as $$
  select coalesce(array_ndims(codes), 1) = 1
    and cardinality(codes) <= 153
    and cardinality(codes) = (select count(distinct code) from unnest(codes) as c(code)
                             where public.currency_scale(code) is not null);
$$;
revoke all on function public.valid_currency_selection(text[]) from public, anon;
grant execute on function public.valid_currency_selection(text[]) to authenticated, service_role;

alter table public.workspaces add column additional_currencies text[] not null default '{}'
  check (public.valid_currency_selection(additional_currencies));
grant update(additional_currencies) on public.workspaces to authenticated;

create or replace function mushavo_internal.provision_customer_workspace()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  metadata jsonb;
  home_currency text;
begin
  select raw_user_meta_data into strict metadata from auth.users where id = new.user_id;
  home_currency := metadata->>'currency';
  if public.currency_scale(home_currency) is null then home_currency := 'ZAR'; end if;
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
notify pgrst, 'reload schema';

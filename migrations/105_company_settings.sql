begin;

-- Edit a configured company directly. Never complete a wizard, submit a first
-- record or copy unreviewed wizard values into the effective workspace.
create function mushavo_internal.save_company_settings(p_workspace uuid,p_expected jsonb,p_values jsonb)
returns void language plpgsql security definer set search_path='' as $$
declare
  w public.workspaces; prior public.business_setup;
  current_settings jsonb; draft jsonb; defaults jsonb; prefs jsonb;
  company_name text; primary_code text; extras text[]; draft_code text;
  field text; items text[];
begin
  -- Same lock order as the setup, account and first-record commands. Recheck
  -- ownership and access before comparing any private draft information.
  select * into w from public.workspaces where id=p_workspace and kind='Business'
    and owner_id=auth.uid() and business_setup_complete and not suspended and paid_through>now()
    for update;
  if not found or public.member_role(w.id) is distinct from 'Owner' or not public.workspace_writable(w.id) then
    raise insufficient_privilege using message='Only the active owner of a configured company can edit these settings.';
  end if;
  select * into prior from public.business_setup where workspace_id=w.id for update;
  draft:=coalesce(prior.draft,'{}'::jsonb);
  current_settings:=jsonb_build_object('name',w.name,'currency',w.currency,
    'additional_currencies',w.additional_currencies,'business_preferences',w.business_preferences,
    'draft',draft,'draft_version',prior.draft_version);
  if p_expected is distinct from current_settings then
    raise sqlstate 'MB409' using message='Company settings or a saved draft changed. Refresh and review the latest values.';
  end if;
  if jsonb_typeof(p_values) is distinct from 'object' or p_values='{}'::jsonb or octet_length(p_values::text)>24000 then
    raise exception 'Choose settings to change.';
  end if;
  if (p_values-array['name','currency','enabled','timezone','year_start','period_start','categories','tags'])<>'{}'::jsonb
     or exists(select from jsonb_each(p_values) e where jsonb_typeof(e.value)<>'string')
     or exists(select from jsonb_each_text(p_values) e where e.value~'[[:cntrl:]]') then
    raise exception 'Check the company settings fields.';
  end if;
  company_name:=coalesce(p_values->>'name',w.name);
  if p_values?'name' and (length(company_name) not between 2 and 120 or company_name<>btrim(company_name)) then
    raise exception 'Enter a company name of 2 to 120 characters.';
  end if;
  if p_values?'timezone' and not exists(select from pg_catalog.pg_timezone_names z where z.name=p_values->>'timezone') then
    raise exception 'Select a valid time zone.';
  end if;
  if p_values?'year_start' and p_values->>'year_start' !~ '^([1-9]|1[0-2])$' then
    raise exception 'Choose a financial year starting month from 1 to 12.';
  end if;
  if p_values?'period_start' and p_values->>'period_start' !~ '^([1-9]|1[0-9]|2[0-8])$' then
    raise exception 'Choose a reporting period start day from 1 to 28.';
  end if;
  foreach field in array array['categories','tags'] loop
    if p_values?field then
      items:=string_to_array(p_values->>field,',');
      if length(p_values->>field)>1000 or exists(select from unnest(items) i(item) where btrim(item)='')
         or cardinality(items)<>(select count(distinct lower(btrim(item))) from unnest(items) i(item)) then
        raise exception 'Use unique, non-empty names and keep each list within 1,000 characters.';
      end if;
    end if;
  end loop;
  primary_code:=w.currency;
  extras:=w.additional_currencies;
  if p_values ?| array['currency','enabled'] then
    primary_code:=p_values->>'currency';
    extras:=string_to_array(p_values->>'enabled',',');
    if public.currency_scale(primary_code) is null or public.valid_currency_selection(extras) is not true
       or primary_code=any(extras) then
      raise exception 'Choose a reporting currency and a valid list of other currencies.';
    end if;
    if nullif(btrim(draft->>'draft_title'),'') is not null then
      draft_code:=nullif(btrim(draft->>'draft_currency'),'');
      if draft_code is null and primary_code<>w.currency then
        raise exception 'Resolve the saved first record before changing the reporting currency.';
      end if;
      if draft_code=any(array_prepend(w.currency,w.additional_currencies))
        and not (draft_code=any(array_prepend(primary_code,extras))) then
        raise exception 'Keep the saved draft currency enabled or resolve that first record.';
      end if;
    end if;
  end if;

  -- Keep unrelated keys and prior setup progress. Older companies can have
  -- no setup row or a partial one. Supply missing defaults for older clients.
  defaults:=jsonb_build_object('name',w.name,'currency',w.currency,
    'enabled',array_to_string(w.additional_currencies,','),
    'timezone',coalesce(w.business_preferences->>'timezone','UTC'),
    'year_start',coalesce(w.business_preferences->>'year_start','1'),
    'period_start',coalesce(w.business_preferences->>'period_start','1'),
    'categories',coalesce(w.business_preferences->>'categories',''),
    'tags',coalesce(w.business_preferences->>'tags',''));
  prefs:=w.business_preferences||(p_values-array['name','currency','enabled']);
  -- Keep the existing account-currency guard, audit journal and owner
  -- notification triggers on this one effective change.
  update public.workspaces set name=company_name,currency=primary_code,
    additional_currencies=extras,business_preferences=prefs where id=w.id;
  insert into public.business_setup(workspace_id,draft) values(w.id,defaults||draft||p_values)
    on conflict(workspace_id) do update set draft=excluded.draft;
end$$;

create function public.save_company_settings(p_workspace uuid,p_expected jsonb,p_values jsonb)
returns void language sql security invoker set search_path=''
return mushavo_internal.save_company_settings(p_workspace,p_expected,p_values);
revoke all on function public.save_company_settings(uuid,jsonb,jsonb),
  mushavo_internal.save_company_settings(uuid,jsonb,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.save_company_settings(uuid,jsonb,jsonb),
  mushavo_internal.save_company_settings(uuid,jsonb,jsonb) to authenticated;
notify pgrst,'reload schema';
commit;

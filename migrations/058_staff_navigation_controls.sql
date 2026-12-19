begin;

-- Keep the existing RPCs available to older clients. All three arguments are
-- required so PostgREST can select this overload by the submitted keys.
create function public.staff_navigation(
  p_tab text, p_offset integer, p_country text
) returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare
  access_state jsonb := public.app_access();
  result jsonb := jsonb_build_object('role',access_state->'staff_role','customer',access_state->'customer');
  methods jsonb;
  plans jsonb;
begin
  -- The existing staff_navigation request gate also enforces MFA. Never
  -- include controls when a session has lost its verified Super Admin role.
  if access_state->>'staff_role' is distinct from 'Super Admin' then
    return result;
  end if;

  if p_tab='Payment Methods' and p_offset=0 then
    -- Keep country validation, role verification and market isolation in 041.
    -- The editor fetches payment details and revision separately on demand.
    select jsonb_agg(jsonb_build_object('key',m.item->'key','label',m.item->'label',
      'enabled',m.item->'enabled','country',m.item->'country') order by m.ord)
    into methods
    from jsonb_array_elements(public.staff_payment_methods(p_country=>p_country))
      with ordinality m(item,ord);
    return result || jsonb_build_object('country',p_country,'methods',methods);
  elsif p_tab='Plans' and p_country is null and p_offset>=0 then
    result := public.staff_navigation(p_tab=>p_tab,p_offset=>p_offset);

    -- The switches describe the entire catalogue, even on an empty page.
    -- A missing catalogue row leaves available null to disable the controls.
    select jsonb_agg(jsonb_build_object('plan',k.plan,'available',c.available,
      'priced',exists(select from public.prices p where p.plan=k.plan and p.active)) order by k.ord)
    into plans
    from unnest(array['Free','Personal','Family','Business']) with ordinality k(plan,ord)
    left join public.billing_catalog c on c.plan=k.plan;
    return result || jsonb_build_object('plans',plans);
  end if;
  raise invalid_parameter_value using message='Choose a valid staff control page.';
end $$;

revoke all on function public.staff_navigation(text,integer,text)
  from public,anon,authenticated,service_role;
grant execute on function public.staff_navigation(text,integer,text) to authenticated;
notify pgrst,'reload schema';
commit;

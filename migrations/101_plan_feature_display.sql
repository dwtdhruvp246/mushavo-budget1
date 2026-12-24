begin;

-- Display copy is independent of entitlement flags, billing rules, prices and
-- plan availability. NULL restores the catalogue defaults. [] displays no rows.
-- Keep the revision after a reset so an old tab cannot overwrite a later edit.
create table mushavo_internal.plan_feature_display (
  plan text primary key references public.billing_catalog(plan),
  revision integer not null check (revision>0),
  display_features jsonb check (jsonb_typeof(display_features)='array'),
  changed_by uuid not null,
  changed_at timestamptz not null default clock_timestamp()
);
alter table mushavo_internal.plan_feature_display enable row level security;
revoke all on mushavo_internal.plan_feature_display from public,anon,authenticated,service_role;

-- Never expose hidden text or editor metadata. Preserve the previous response
-- shape for plans using defaults. Explicitly preserve order and an empty list.
create function mushavo_internal.plan_display_fields(p_plan text) returns jsonb
language sql stable security invoker set search_path='' as $$
  select coalesce((
    select jsonb_build_object('display_features',coalesce((
      select jsonb_agg(jsonb_build_object('label',f.item->'label','scope',f.item->'scope',
        'available',f.item->'available','visible',true) order by f.pos)
      from jsonb_array_elements(d.display_features) with ordinality as f(item,pos)
      where f.item->'visible'='true'::jsonb
    ),'[]'::jsonb))
    from mushavo_internal.plan_feature_display d
    where d.plan=p_plan and d.display_features is not null
  ),'{}'::jsonb)
$$;
revoke all on function mushavo_internal.plan_display_fields(text) from public,anon,authenticated,service_role;

-- Preserve the access checks, purchase calculations, exact decimal amounts and
-- grants of 021, 028, 041 and 048. Only the three plan projections change.
-- The staff detail function runs as the caller and reads the public projection.
do $display$
declare
  change record;
  src text;
begin
  for change in select * from (values
    ('public.public_plan_comparison()'::regprocedure,
      $old$'included_seats', c.included_seats) order by k.ordinal$old$,
      $new$'included_seats', c.included_seats) || mushavo_internal.plan_display_fields(c.plan) order by k.ordinal$new$),
    ('mushavo_internal.billing_summary(uuid)'::regprocedure,
      $old$jsonb_agg(to_jsonb(c) order by array_position$old$,
      $new$jsonb_agg(to_jsonb(c) || mushavo_internal.plan_display_fields(c.plan) order by array_position$new$),
    ('public.staff_price_detail(uuid)'::regprocedure,
      $old$'features',c.features,'available',c.available) end$old$,
      $new$'features',c.features,'available',c.available) || coalesce((
        select jsonb_build_object('display_features',p.item->'display_features')
        from jsonb_array_elements(public.public_plan_comparison()->'plans') as p(item)
        where p.item->>'plan'=c.plan and p.item?'display_features'
      ),'{}'::jsonb) end$new$)
  ) as edits(endpoint,marker,replacement)
  loop
    src:=pg_get_functiondef(change.endpoint);
    if array_length(string_to_array(src,change.marker),1) is distinct from 2 then
      raise exception 'Review plan display projection in % before deploying',change.endpoint;
    end if;
    execute replace(src,change.marker,change.replacement);
  end loop;
end $display$;

-- Read all offers, even on a paginated Plans screen. The same public snapshot
-- supplies the preview prices. Only Super Admin can obtain hidden rows.
create function mushavo_internal.staff_plan_features() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  snapshot jsonb;
  plans jsonb;
begin
  perform mushavo_internal.require_session_role(array['Super Admin']);
  snapshot:=public.public_plan_comparison();
  select jsonb_agg(p.item || jsonb_build_object('display_features',d.display_features,
    'revision',coalesce(d.revision,0)) order by p.pos) into plans
  from jsonb_array_elements(snapshot->'plans') with ordinality p(item,pos)
  left join mushavo_internal.plan_feature_display d on d.plan=p.item->>'plan';
  return jsonb_build_object('plans',coalesce(plans,'[]'::jsonb),'prices',snapshot->'prices');
end $$;

create function mushavo_internal.save_plan_features(p_plan text,p_revision integer,p_rows jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  item jsonb;
  label text;
  scope text;
  labels text[]:=array[]::text[];
  clean jsonb;
  spaces constant text := U&'\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\200B\202F\205F\3000\FEFF';
  forbidden constant text := U&'[[:cntrl:]<>\2028\2029\202A-\202E\2066-\2069]';
begin
  perform mushavo_internal.require_session_role(array['Super Admin']);
  if p_revision is null or p_revision<0 or
     not exists(select from public.billing_catalog c where c.plan=p_plan) then
    raise invalid_parameter_value using message='Choose a current plan and revision.';
  end if;
  if p_rows is not null and p_rows<>'null'::jsonb then
    if jsonb_typeof(p_rows)<>'array' then
      raise invalid_parameter_value using message='Supply the plan feature list.';
    end if;
    if jsonb_array_length(p_rows)>40 then
      raise invalid_parameter_value using message='Use up to 40 features per plan.';
    end if;
    clean:='[]'::jsonb;
    for item in select value from jsonb_array_elements(p_rows) loop
      if jsonb_typeof(item)<>'object' then
        raise invalid_parameter_value using message='Check each feature row.';
      end if;
      if item-array['label','available','scope','visible']<>'{}'::jsonb
         or jsonb_typeof(item->'label') is distinct from 'string'
         or jsonb_typeof(item->'scope') is distinct from 'string'
         or jsonb_typeof(item->'available') is distinct from 'boolean'
         or jsonb_typeof(item->'visible') is distinct from 'boolean' then
        raise invalid_parameter_value using message='Check each feature name, description, inclusion and visibility.';
      end if;
      label:=btrim(item->>'label',spaces);
      scope:=btrim(item->>'scope',spaces);
      if char_length(label) not between 1 and 100 or char_length(scope)>160
         or label ~ forbidden or scope ~ forbidden then
        raise invalid_parameter_value using message='Use plain text with 1–100 characters for each feature and up to 160 for its description.';
      end if;
      if lower(label)=any(labels) then
        raise invalid_parameter_value using message='Use a different name for each feature on this plan.';
      end if;
      labels:=array_append(labels,lower(label));
      clean:=clean || jsonb_build_array(jsonb_build_object('label',label,'scope',scope,
        'available',item->'available','visible',item->'visible'));
    end loop;
  end if;

  -- The unique key serializes first saves. PostgreSQL rechecks the revision
  -- after waiting for any concurrent update to the same plan.
  if p_revision=0 then
    insert into mushavo_internal.plan_feature_display(plan,revision,display_features,changed_by)
      values(p_plan,1,clean,auth.uid()) on conflict(plan) do nothing;
  else
    update mushavo_internal.plan_feature_display
      set revision=revision+1,display_features=clean,changed_by=auth.uid(),changed_at=clock_timestamp()
      where plan=p_plan and revision=p_revision;
  end if;
  if not found then
    raise sqlstate '40001' using message='These plan features changed. Reload the plan before saving.';
  end if;
  return mushavo_internal.staff_plan_features();
end $$;

-- Bind the private helpers at creation. No schema access or direct table writes.
create function public.staff_plan_features() returns jsonb
language sql stable security invoker set search_path=''
return mushavo_internal.staff_plan_features();
create function public.save_plan_features(p_plan text,p_revision integer,p_rows jsonb) returns jsonb
language sql security invoker set search_path=''
return mushavo_internal.save_plan_features(p_plan,p_revision,p_rows);
revoke all on function public.staff_plan_features(),public.save_plan_features(text,integer,jsonb),
  mushavo_internal.staff_plan_features(),mushavo_internal.save_plan_features(text,integer,jsonb)
  from public,anon,authenticated,service_role;
grant execute on function public.staff_plan_features(),public.save_plan_features(text,integer,jsonb),
  mushavo_internal.staff_plan_features(),mushavo_internal.save_plan_features(text,integer,jsonb) to authenticated;

-- Apply the existing MFA and staff-only request checks to both routes.
do $guard$
declare
  src text:=pg_get_functiondef('public.check_app_request()'::regprocedure);
  marker constant text:=$match$'rpc/closure_admin'$match$;
begin
  if array_length(string_to_array(src,marker),1) is distinct from 3 or
     strpos(src,'rpc/staff_plan_features')>0 or strpos(src,'rpc/save_plan_features')>0 then
    raise exception 'Review staff request allowlist before deploying plan feature editing';
  end if;
  execute replace(src,marker,marker||$extra$,'rpc/staff_plan_features','rpc/save_plan_features'$extra$);
end $guard$;
notify pgrst,'reload schema';
commit;

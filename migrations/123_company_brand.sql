-- Phase 4. Each Business workspace can display an optional colour and initials.
-- No new column grants, uploads, external resources or changes to existing rows.
begin;

-- The earlier setup wizard rebuilds the effective preferences on completion.
-- Keep the approved brand even on retries from an older client. Never copy a
-- brand out of a wizard draft. The 105 settings editor already merges changes.
do $preserve$
declare
  src text:=pg_get_functiondef('public.save_business_setup(uuid,integer,jsonb,boolean)'::regprocedure);
  marker text:='business_preferences=jsonb_build_object(''timezone'',zone';
begin
  if array_length(string_to_array(src,marker),1)<>2 then raise exception 'Review the company setup writer'; end if;
  execute replace(src,marker,$body$business_preferences=
       (case when w.business_preferences ? 'brand' then jsonb_build_object('brand',w.business_preferences->'brand')
             else '{}'::jsonb end) || jsonb_build_object('timezone',zone$body$);
end $preserve$;

create function mushavo_internal.save_company_brand(p_workspace uuid,p_expected jsonb,p_brand jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  w public.workspaces;
  prior jsonb;
  chosen jsonb:=nullif(p_brand,'null'::jsonb);
begin
  if not mushavo_internal.business_signup_session() then
    raise insufficient_privilege using message='Sign in to the company owner account.';
  end if;
  select * into w from public.workspaces where id=p_workspace and kind='Business'
    and owner_id=auth.uid() and business_setup_complete and not suspended for update;
  -- A term can end while another settings edit holds the row lock.
  if not found or w.paid_through is null or w.paid_through<=clock_timestamp()
    or public.member_role(w.id) is distinct from 'Owner' or not public.workspace_writable(w.id)
    or not mushavo_internal.business_signup_session() then
    raise insufficient_privilege using message='Only the active owner of a configured company can change its appearance.';
  end if;

  prior:=nullif(w.business_preferences->'brand','null'::jsonb);
  if prior is distinct from nullif(p_expected,'null'::jsonb) then
    raise sqlstate 'MB409' using message='The company appearance changed. Refresh and check it before saving.';
  end if;
  if chosen is not null then
    if jsonb_typeof(chosen)<>'object' or octet_length(chosen::text)>96 then
      raise invalid_parameter_value using message='Select a company colour and initials.';
    end if;
    if chosen-array['accent','initials']<>'{}'::jsonb
      or jsonb_typeof(chosen->'accent') is distinct from 'string'
      or jsonb_typeof(chosen->'initials') is distinct from 'string'
      or (chosen->>'accent') collate "C" not in ('ocean','teal','plum','amber','slate')
      or length(chosen->>'initials')>3 or (chosen->>'initials') collate "C" ~ '[^A-Z0-9]' then
      raise invalid_parameter_value using message='Choose a listed colour and up to three uppercase letters or digits.';
    end if;
  end if;
  if chosen is not distinct from prior then return chosen; end if;
  update public.workspaces set business_preferences=case when chosen is null
    then business_preferences-'brand' else jsonb_set(business_preferences,'{brand}',chosen) end
    where id=w.id;

  -- 097 audits the other settings independently. Record exactly one owner-only
  -- entry for this change, without the company draft or other preferences.
  perform mushavo_internal.audit_business(w.id,'Settings','Setting changed','settings/'||w.id,'Company appearance',
    p_before=>case when prior is null then 'Default'
      else (prior->>'accent')||' / '||coalesce(nullif(prior->>'initials',''),'Automatic') end,
    p_after=>case when chosen is null then 'Default'
      else (chosen->>'accent')||' / '||coalesce(nullif(chosen->>'initials',''),'Automatic') end);
  return chosen;
end $$;
create function public.save_company_brand(p_workspace uuid,p_expected jsonb,p_brand jsonb)
returns jsonb language sql security invoker set search_path=''
return mushavo_internal.save_company_brand(p_workspace,p_expected,p_brand);
revoke all on function public.save_company_brand(uuid,jsonb,jsonb),mushavo_internal.save_company_brand(uuid,jsonb,jsonb)
  from public,anon,authenticated,service_role,supabase_auth_admin;
grant execute on function public.save_company_brand(uuid,jsonb,jsonb),mushavo_internal.save_company_brand(uuid,jsonb,jsonb)
  to authenticated;
notify pgrst,'reload schema';
commit;

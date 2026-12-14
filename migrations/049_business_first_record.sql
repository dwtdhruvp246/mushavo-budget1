-- One saved first record has one posting ID, even on different devices.
-- Keep the marker after posting so an old setup form cannot recreate a used draft.
begin;
alter table public.business_setup add column draft_version uuid;
update public.business_setup set draft_version=gen_random_uuid()
  where nullif(btrim(draft->>'draft_title'),'') is not null;

create or replace function public.save_business_setup(p_workspace uuid,p_step integer,p_values jsonb,p_finish boolean default false)
returns void language plpgsql security definer set search_path='' as $$
declare
  w public.workspaces; prefs jsonb; enabled text[]; curr text; zone text;
  previous public.business_setup; revision uuid; field text;
  draft_fields constant text[]:=array['draft_title','draft_type','draft_date','draft_currency','draft_amount'];
begin
  select * into strict w from public.workspaces where id=p_workspace and kind='Business'
    and owner_id=auth.uid() and public.workspace_writable(id) for update;
  if jsonb_typeof(p_values) is distinct from 'object' or octet_length(p_values::text)>24000
     or p_step is null or p_step not between 1 and 4 then raise exception 'Check the setup fields.'; end if;
  select * into previous from public.business_setup where workspace_id=w.id;
  prefs:=coalesce(previous.draft,'{}'::jsonb)||(p_values-'draft_version');
  revision:=previous.draft_version;
  if p_values ?| draft_fields then
    if nullif(p_values->>'draft_version','') is distinct from revision::text then
      raise exception 'This setup draft changed or was already recorded. Refresh and review the latest records.';
    end if;
    foreach field in array draft_fields loop
      if prefs->field is distinct from previous.draft->field then
        revision:=gen_random_uuid();
        exit;
      end if;
    end loop;
  end if;
  -- Reject an invalid zone on the page that asked for it, including saved edits.
  zone:=coalesce(prefs->>'timezone','UTC');
  if (p_values ? 'timezone' or p_finish) and not exists(
    select from pg_catalog.pg_timezone_names where name=zone
  ) then raise exception 'Select a valid time zone in Company details.'; end if;
  insert into public.business_setup(workspace_id,step,draft,draft_version)
    values(w.id,case when p_finish then 1 else p_step end,prefs,revision)
    on conflict(workspace_id) do update set step=excluded.step,draft=excluded.draft,draft_version=excluded.draft_version;
  if not p_finish then return; end if;
  curr:=coalesce(prefs->>'currency',w.currency);
  enabled:=array(select distinct upper(trim(x)) from unnest(string_to_array(prefs->>'enabled',',')) as codes(x)
    where trim(x)<>'' and upper(trim(x))<>curr);
  if length(trim(coalesce(prefs->>'name',w.name))) not between 2 and 120 or public.currency_scale(curr) is null
    or not public.valid_currency_selection(enabled)
    or coalesce((prefs->>'year_start')::int,1) not between 1 and 12 or coalesce((prefs->>'period_start')::int,1) not between 1 and 28
    then raise exception 'Check company name, currencies and reporting period.'; end if;
  update public.workspaces set name=trim(coalesce(prefs->>'name',w.name)),currency=curr,additional_currencies=enabled,
     business_setup_complete=true,business_preferences=jsonb_build_object('timezone',zone,'year_start',prefs->'year_start',
       'period_start',prefs->'period_start','categories',prefs->'categories','tags',prefs->'tags') where id=w.id;
end$$;

-- Preserve the 044 linked-account transaction and 043 command fingerprints.
alter function public.business_record(uuid,uuid,text,jsonb) rename to post_business_record;
alter function public.post_business_record(uuid,uuid,text,jsonb) set schema mushavo_internal;
revoke all on function mushavo_internal.post_business_record(uuid,uuid,text,jsonb) from public,anon,authenticated,service_role;

create function public.business_record(p_workspace uuid,p_id uuid,p_action text,p_values jsonb)
returns void language plpgsql security definer set search_path='' as $$
declare actor_id uuid:=auth.uid(); first_post boolean:=false;
begin
  if p_values->>'setup_draft'='yes' then
    perform from public.workspaces where id=p_workspace and kind='Business' and owner_id=actor_id
      and business_setup_complete and public.workspace_writable(id) for update;
    if not found then raise exception 'Only the owner can record this setup draft.'; end if;
    -- An acknowledged or interrupted retry must still match the original content.
    -- New submissions from an old page cannot fall through as ordinary entries.
    first_post:=not exists(select from mushavo_internal.business_commands where actor=actor_id and request_id=p_id);
    if first_post and not exists(
      select from public.business_setup s where s.workspace_id=p_workspace and s.draft_version=p_id
      and nullif(btrim(s.draft->>'draft_title'),'') is not null
      and p_action in ('Income received','Company expense','Supplier bill')
      and coalesce(nullif(s.draft->>'draft_type',''),'Income received')=p_action
    ) then raise exception 'This setup draft changed or was already recorded. Refresh and review the latest records.'; end if;
    if not first_post and not exists(
      select from mushavo_internal.business_commands where actor=actor_id and request_id=p_id
        and fingerprint=sha256(convert_to(jsonb_build_array(p_workspace,p_action,p_values)::text,'UTF8'))
    ) then raise exception 'This draft was already recorded with different details. Refresh and check Activity before making changes.'; end if;
  end if;
  perform mushavo_internal.post_business_record(p_workspace,p_id,p_action,p_values);
  if first_post then
    -- The preceding call cleared the first-record fields in the same transaction.
    update public.business_setup set draft_version=gen_random_uuid() where workspace_id=p_workspace and draft_version=p_id;
  end if;
end$$;
revoke all on function public.business_record(uuid,uuid,text,jsonb) from public,anon,service_role;
grant execute on function public.business_record(uuid,uuid,text,jsonb) to authenticated;
commit;

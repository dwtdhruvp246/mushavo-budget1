begin;

-- Retain the existing function signature, access checks and grants.
create or replace function mushavo_internal.business_notifications(p_workspace uuid,p_read text,p_preferences jsonb,p_count boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid:=auth.uid(); my_role text; w public.workspaces; paid boolean; selected uuid; handler uuid;
  setting text; prefs jsonb; choices jsonb:='[]'; result jsonb; f mushavo_internal.business_notice_preferences;
  route mushavo_internal.business_notice_routing; requested jsonb:=p_preferences;
begin
  if actor is null or public.member_role(p_workspace) is null then raise insufficient_privilege; end if;
  select * into w from public.workspaces where id=p_workspace and kind='Business' and not suspended for update;
  if not found or public.member_role(p_workspace) is null then raise insufficient_privilege; end if;
  select role into my_role from mushavo_internal.business_people(p_workspace) where uid=actor;
  if my_role is null then raise insufficient_privilege; end if;
  paid:=coalesce(w.paid_through>now(),false);
  if requested is not null then
    if jsonb_typeof(requested)<>'object' or (requested-array['email','push','decisions','digest','primary','bills','mode'])<>'{}'::jsonb
      or not (requested ?& array['email','push','decisions','digest'])
      or exists(select from jsonb_each(requested) x where x.key in ('email','push','digest','decisions')
        and jsonb_typeof(x.value)<>'boolean') then raise exception 'Check notification preferences.'; end if;
    if (requested->>'digest')::boolean and my_role not in ('Owner','Reviewer') then raise insufficient_privilege; end if;
    if requested ?| array['mode','primary','bills'] then
      if my_role<>'Owner' or not paid then raise insufficient_privilege; end if;
      setting:=requested->>'mode';
      if setting is null or setting not in ('primary','all') or not (requested ?& array['primary','bills']) then
        raise exception 'Select a valid delivery mode.'; end if;
      selected:=(requested->>'primary')::uuid; handler:=(requested->>'bills')::uuid;
      if exists(select from unnest(array[selected,handler]) as u(id) where u.id is not null
        and not exists(select from mushavo_internal.business_people(p_workspace) p where p.uid=u.id and p.role='Reviewer'))
        then raise exception 'Choose an active Reviewer in this company.'; end if;
      insert into mushavo_internal.business_notice_routing values(p_workspace,setting,selected,handler)
        on conflict(workspace_id) do update set mode=excluded.mode,primary_reviewer=excluded.primary_reviewer,
          bill_handler=excluded.bill_handler;
    end if;
    insert into mushavo_internal.business_notice_preferences as current_prefs
      (workspace_id,recipient,push,email,decisions,digest)
      values(p_workspace,actor,(requested->>'push')::boolean,(requested->>'email')::boolean,
        (requested->>'decisions')::boolean,(requested->>'digest')::boolean)
      on conflict(workspace_id,recipient) do update set push=excluded.push,
      -- Older clients send false for hidden options. Once the plan expires,
      -- only the owner still sees the personal email controls. Use the
      -- locked row, including preferences saved from another device.
      email=case when paid or my_role='Owner' then excluded.email else current_prefs.email end,
      decisions=case when paid or my_role='Owner' then excluded.decisions else current_prefs.decisions end,
      digest=case when paid or my_role='Owner' then excluded.digest else current_prefs.digest end,
      enabled_from=case when excluded.push and not current_prefs.push then now() else current_prefs.enabled_from end;
  end if;
  perform mushavo_internal.refresh_business_inbox(p_workspace,now());
  if p_count then
    return to_jsonb((select count(*) from mushavo_internal.business_notices n
      where n.workspace_id=p_workspace and n.recipient=actor and n.read_at is null and n.active and
        mushavo_internal.business_visible(n,my_role,paid)));
  end if;
  if p_read is not null then
    update mushavo_internal.business_notices n set read_at=now() where n.workspace_id=p_workspace
      and n.recipient=actor and n.read_at is null and (p_read='all' or n.id::text=p_read)
      and mushavo_internal.business_visible(n,my_role,paid);
  end if;
  select * into f from mushavo_internal.business_notice_preferences where workspace_id=p_workspace and recipient=actor;
  prefs:=jsonb_build_object('push',coalesce(f.push,false),'email',coalesce(f.email,true),
    'decisions',coalesce(f.decisions,false),'digest',coalesce(f.digest,false));
  if my_role='Owner' then
    select * into route from mushavo_internal.business_notice_routing where workspace_id=p_workspace;
    prefs:=prefs||jsonb_build_object('mode',coalesce(route.mode,'primary'),'primary',route.primary_reviewer,'bills',route.bill_handler);
    select coalesce(jsonb_agg(jsonb_build_object('id',p.uid,'name',coalesce(nullif(btrim(u.raw_user_meta_data->>'full_name'),''),
      nullif(btrim(u.raw_user_meta_data->>'name'),''),'Reviewer')) order by p.uid),'[]'::jsonb)
      into choices from mushavo_internal.business_people(p_workspace) p join auth.users u on u.id=p.uid where p.role='Reviewer';
  end if;
  select jsonb_build_object('items',coalesce(jsonb_agg(mushavo_internal.business_notice_json(n)
      order by n.created_at desc,n.id),'[]'::jsonb),'actions',count(*) filter(where n.action),
      'unread',count(*) filter(where n.read_at is null),'preferences',prefs,'reviewers',choices)
    into result from mushavo_internal.business_notices n where n.workspace_id=p_workspace and n.recipient=actor
      and n.active and mushavo_internal.business_visible(n,my_role,paid);
  return result;
end$$;

commit;

begin;

-- Keep the signature and grants used by installed apps. New clients send
-- {changes, expected} for the displayed fields they edited. The workspace
-- lock serialises old and new saves, including the first save with no row.
create or replace function mushavo_internal.business_notifications(p_workspace uuid,p_read text,p_preferences jsonb,p_count boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid:=auth.uid(); my_role text; w public.workspaces; paid boolean; selected uuid; handler uuid;
  setting text; prefs jsonb; choices jsonb:='[]'; result jsonb; f mushavo_internal.business_notice_preferences;
  route mushavo_internal.business_notice_routing; requested jsonb:=p_preferences;
  personal_keys constant text[]:=array['push','email','decisions','digest'];
  routing_keys constant text[]:=array['mode','primary','bills'];
  expected jsonb; snapshot jsonb; live_route jsonb;
begin
  if actor is null or public.member_role(p_workspace) is null then raise insufficient_privilege; end if;
  select * into w from public.workspaces where id=p_workspace and kind='Business' and not suspended for update;
  if not found or public.member_role(p_workspace) is null then raise insufficient_privilege; end if;
  select role into my_role from mushavo_internal.business_people(p_workspace) where uid=actor;
  if my_role is null then raise insufficient_privilege; end if;
  paid:=coalesce(w.paid_through>now(),false);
  if requested is not null then
    if jsonb_typeof(requested)<>'object' then raise exception 'Check notification preferences.'; end if;
    if requested ?| array['changes','expected'] then
      if p_read is not null or p_count is distinct from false or octet_length(requested::text)>2048
         or (requested-array['changes','expected'])<>'{}'::jsonb
         or jsonb_typeof(requested->'changes') is distinct from 'object'
         or jsonb_typeof(requested->'expected') is distinct from 'object' then
        raise exception 'Check notification preferences.';
      end if;
      expected:=requested->'expected';
      requested:=requested->'changes';
      if requested='{}'::jsonb or (requested-personal_keys-routing_keys)<>'{}'::jsonb
         or exists(select from jsonb_object_keys(requested) k where not expected ? k)
         or exists(select from jsonb_object_keys(expected) k where not requested ? k) then
        raise exception 'Check notification preferences.';
      end if;
      foreach snapshot in array array[requested,expected] loop
        if exists(select from jsonb_each(snapshot) x where x.key=any(personal_keys) and jsonb_typeof(x.value)<>'boolean') then
          raise exception 'Check notification preferences.';
        end if;
        if snapshot ?| routing_keys then
          if not (snapshot ?& routing_keys) or coalesce(snapshot->>'mode','') not in ('primary','all')
             or exists(select from jsonb_each_text(snapshot) x where x.key in ('primary','bills')
               and x.value !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') then
            raise exception 'Check the delivery mode and Reviewer selections.';
          end if;
        end if;
      end loop;
      if requested ?| personal_keys then
        if my_role<>'Owner' and (
            (requested ?| array['email','decisions'] and (not paid or my_role not in ('Reviewer','Member')))
            or (requested ? 'digest' and (not paid or my_role<>'Reviewer'))) then
          raise insufficient_privilege;
        end if;
        select * into f from mushavo_internal.business_notice_preferences
          where workspace_id=p_workspace and recipient=actor for update;
        prefs:=jsonb_build_object('push',coalesce(f.push,false),'email',coalesce(f.email,true),
          'decisions',coalesce(f.decisions,false),'digest',coalesce(f.digest,false));
        -- A retry may already have taken effect. Merge only with values read
        -- under the lock. No personal write for a routing-only request.
        if exists(select from jsonb_each(requested-routing_keys) x
            where prefs->x.key<>expected->x.key and prefs->x.key<>x.value) then
          raise sqlstate 'MB409' using message='Personal alerts changed. Refresh and review your preferences.';
        end if;
        if prefs @> (requested-routing_keys) then requested:=requested-personal_keys;
        else requested:=prefs||requested; end if;
      end if;
    else
      -- Legacy flat requests replace all personal choices, optionally with routing.
      if (requested-personal_keys-routing_keys)<>'{}'::jsonb or not (requested ?& personal_keys)
        or exists(select from jsonb_each(requested) x where x.key=any(personal_keys)
          and jsonb_typeof(x.value)<>'boolean') then raise exception 'Check notification preferences.'; end if;
      if (requested->>'digest')::boolean and my_role not in ('Owner','Reviewer') then raise insufficient_privilege; end if;
    end if;
    if requested ?| routing_keys then
      if my_role<>'Owner' or not paid then raise insufficient_privilege; end if;
      setting:=requested->>'mode';
      if setting is null or setting not in ('primary','all') or not (requested ?& routing_keys) then
        raise exception 'Select a valid delivery mode.'; end if;
      selected:=(requested->>'primary')::uuid; handler:=(requested->>'bills')::uuid;
      if expected is not null then
        -- The mode, primary Reviewer and supplier handler form one decision.
        select * into route from mushavo_internal.business_notice_routing where workspace_id=p_workspace for update;
        live_route:=jsonb_build_object('mode',coalesce(route.mode,'primary'),'primary',route.primary_reviewer,'bills',route.bill_handler);
        if live_route<>(expected-personal_keys) and live_route<>(requested-personal_keys) then
          raise sqlstate 'MB409' using message='Company routing changed. Refresh and review the latest selections.';
        end if;
      end if;
      if exists(select from unnest(array[selected,handler]) as u(id) where u.id is not null
        and not exists(select from mushavo_internal.business_people(p_workspace) p where p.uid=u.id and p.role='Reviewer'))
        then raise exception 'Choose an active Reviewer in this company.'; end if;
      if live_route is distinct from (requested-personal_keys) then
        insert into mushavo_internal.business_notice_routing values(p_workspace,setting,selected,handler)
          on conflict(workspace_id) do update set mode=excluded.mode,primary_reviewer=excluded.primary_reviewer,
            bill_handler=excluded.bill_handler;
      end if;
    end if;
    if requested ?| personal_keys then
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

begin;

-- A test is requested by the signed-in owner of one registration. Use the
-- normal sender and queue, never a custom destination or user-supplied text.
create function mushavo_internal.android_push_test(p_device uuid,p_send boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  who uuid:=auth.uid();
  sid uuid:=(auth.jwt()->>'session_id')::uuid;
  d mushavo_internal.android_push_devices;
  last_request mushavo_internal.android_push_queue;
  unavailable constant jsonb:='{"state":"unavailable","id":null}';
begin
  if who is null or sid is null or p_device is null or p_send is null
     or (public.app_access()->>'staff_mfa_required')::boolean is true then
    raise insufficient_privilege;
  end if;
  if not exists(select from mushavo_internal.android_push_config where enabled) then
    return unavailable;
  end if;
  if p_send then
    perform pg_advisory_xact_lock(hashtextextended('android-user:'||who::text,0));
  end if;
  select * into d from mushavo_internal.android_push_devices
    where recipient=who and session_id=sid and device=p_device;
  if not found or mushavo_internal.push_active(d) is not true then return unavailable; end if;
  select * into last_request from mushavo_internal.android_push_queue
    where recipient=who and device=p_device and kind='updates' and route='test'
      and event like 'test:'||sid::text||':%' and due_at>now()-interval '24 hours'
    order by due_at desc,id desc limit 1;
  if p_send and (last_request.id is null or last_request.due_at<=now()-interval '1 minute') then
    if (select count(*) from mushavo_internal.android_push_queue
         where recipient=who and kind='updates' and route='test' and due_at>now()-interval '1 hour')>=5 then
      return jsonb_build_object('state','limited','id',null);
    end if;
    insert into mushavo_internal.android_push_queue(device,recipient,kind,route,reference,event,due_at,expires_at)
      values(p_device,who,'updates','test','','test:'||sid::text||':'||gen_random_uuid()::text,
             now(),now()+interval '10 minutes') returning * into last_request;
  end if;
  return jsonb_build_object('state',coalesce(last_request.state,'none'),'id',last_request.id);
end $$;
create function public.android_push_test(p_device uuid,p_send boolean)
returns jsonb language sql security invoker set search_path=''
return mushavo_internal.android_push_test(p_device,p_send);
revoke all on function public.android_push_test(uuid,boolean),mushavo_internal.android_push_test(uuid,boolean)
  from public,anon,authenticated,service_role;
grant execute on function public.android_push_test(uuid,boolean),mushavo_internal.android_push_test(uuid,boolean)
  to authenticated;

-- A single explicitly requested test is independent of the update campaign
-- preference. Recheck permission, ownership and the original login at dispatch.
do $guard$
declare
  src text;
  old_branch constant text:='    if valid and q.announcement is not null then';
  new_branch constant text:=$branch$    if q.route='test' then
      if q.kind='updates' and q.announcement is null and q.reference=''
         and d.recipient=q.recipient and d.device=q.device and mushavo_internal.push_active(d)
         and q.event like 'test:'||d.session_id::text||':%' then
        copy_text:=jsonb_build_object('title','Mushavo Budget test',
          'body','This phone received your test notification. Tap to check your settings.');
      end if;
    elsif valid and q.announcement is not null then$branch$;
begin
  src:=pg_get_functiondef('mushavo_internal.claim_android_push(integer)'::regprocedure);
  if array_length(string_to_array(src,old_branch),1)<>2 or strpos(src,new_branch)>0 then
    raise exception 'Review the Android sender before enabling private tests';
  end if;
  execute replace(src,old_branch,new_branch);
end $guard$;
notify pgrst,'reload schema';
commit;

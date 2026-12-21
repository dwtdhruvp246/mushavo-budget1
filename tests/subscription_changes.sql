-- Controls 10–24, 36, 48–49, 58–59, 78–82, 85–89, 96 and 106–119.
-- Isolated, rolled-back fixtures. No sender, HTTP call or real registration.
begin;
set local timezone='UTC';
set constraints all immediate;

-- The integration suite runs after 071. Use the explicit Super Admin flow.
create function pg_temp.grant_term(p_owner uuid,p_space uuid,p_until date)
returns void language plpgsql as $$
declare
  request jsonb;
  target_name text:='Private group';
begin
  if p_space is not null then
    select name into strict target_name from public.workspaces where id=p_space and owner_id=p_owner;
  end if;
  request:=public.staff_grant_preview('grant-owner@example.invalid',p_owner,p_space,p_space is null,
    case when p_space is null then 'Family' else 'Personal' end,target_name,p_until,
    case when p_space is null then 4 else 1 end,'Private grant reason');
  perform public.staff_grant_apply((request->>'request')::uuid);
end $$;

do $$
declare
  buyer uuid:=gen_random_uuid(); other_user uuid:=gen_random_uuid(); manager uuid:=gen_random_uuid();
  sid uuid:=gen_random_uuid(); other_sid uuid:=gen_random_uuid();
  device_a uuid:=gen_random_uuid(); device_b uuid:=gen_random_uuid(); device_c uuid:=gen_random_uuid();
  home uuid; other_home uuid; rate_id uuid:=gen_random_uuid(); invoice_id uuid:=gen_random_uuid();
  buyer_claim text:=jsonb_build_object('sub',buyer,'session_id',sid,'aal','aal1')::text;
  manager_claim text:=jsonb_build_object('sub',manager,'aal','aal2')::text;
  old_prefs jsonb:='{"enabled":true,"bills":false,"payments":false,"subscription":true,"support":false,"invitations":false,"updates":true,"admin":false,"announcements":false}';
  opted jsonb:=old_prefs||'{"subscription":false,"updates":false,"grants":true}'::jsonb;
  v jsonb; batch jsonb; t jsonb; event_id text;
begin
  if has_function_privilege('authenticated','mushavo_internal.android_staff_grant()','execute')
     or has_function_privilege('anon','mushavo_internal.android_preference_key(text,text)','execute')
     or has_function_privilege('authenticated','public.claim_android_push(integer)','execute') then
    raise exception 'Android grants exposed a private operation';
  end if;
  insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data) values
    (buyer,'grant-owner@example.invalid',now(),'{}'),(other_user,'other-person@example.invalid',now(),'{}'),
    (manager,'grant-admin@example.invalid',now(),'{"staff_only":true}');
  insert into public.staff(user_id,role) values(manager,'Super Admin');
  insert into auth.sessions(id,user_id,created_at) values(sid,buyer,now()),(other_sid,other_user,now());
  select id into strict home from public.workspaces where owner_id=buyer and kind='Personal';
  select id into strict other_home from public.workspaces where owner_id=other_user and kind='Personal';
  insert into public.prices(id,plan,cycle,currency,amount) values(rate_id,'Personal','Monthly','USD',10);
  update mushavo_internal.android_push_config set enabled=true;

  perform set_config('request.jwt.claims',buyer_claim,true);
  v:=public.android_push_device('get',device_a,null,'1.3.10',null);
  if v#>'{prefs,grants}' is distinct from 'false'::jsonb then raise exception 'Grant alerts must default off'; end if;
  v:=public.android_push_device('save',device_b,repeat('b',120),'1.3.9',old_prefs);
  if v->'prefs' is distinct from old_prefs then raise exception 'Legacy settings changed'; end if;
  v:=public.android_push_device('get',device_b,null,'1.3.10',null);
  if v#>'{prefs,grants}' is distinct from 'false'::jsonb then raise exception 'Existing device enrolled implicitly'; end if;
  begin
    perform public.android_push_device('save',device_a,repeat('a',120),'1.3.10',old_prefs||'{"grants":"true"}');
    raise exception 'String consent accepted';
  exception when invalid_parameter_value then null; end;
  perform public.android_push_device('save',device_a,repeat('a',120),'1.3.10',opted);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',other_user,'session_id',other_sid)::text,true);
  perform public.android_push_device('save',device_c,repeat('c',120),'1.3.10',opted);
  -- An actual paid invoice is routed through the existing payment workflow.
  v:=public.billing_quote(other_home,rate_id,'renew',1,null,'ZA');
  perform public.billing_submit(invoice_id,other_home,rate_id,'renew',1,null,v,'Other',current_date,
    'Private reference',null,null,'Private payer');
  perform set_config('request.jwt.claims',manager_claim,true);
  perform public.billing_review(invoice_id,true,null);
  if exists(select from mushavo_internal.android_push_queue where route='subscription_changed') then
    raise exception 'A paid invoice triggered a manual grant alert';
  end if;

  -- One real grant and one identical retry. The term ends in three days,
  -- so the existing reminder and grant should go to different devices.
  perform pg_temp.grant_term(buyer,home,current_date+2);
  -- Simulate replay of the source row, independently of 071's own retry lock.
  insert into mushavo_internal.billing_history(workspace_id,plan,cycle,seats,started_at,paid_through,purchase_type)
    select h.workspace_id,h.plan,h.cycle,h.seats,h.started_at,h.paid_through,h.purchase_type
      from mushavo_internal.billing_history h where h.workspace_id=home and h.purchase_type='Staff grant';
  select event into strict event_id from mushavo_internal.android_push_queue where route='subscription_changed';
  if mushavo_internal.check_android_event(other_user,'subscription','subscription_changed',
       home::text,event_id,'1.3.10',other_sid) is not false then raise exception 'Wrong grant recipient'; end if;
  perform set_config('request.jwt.claims',buyer_claim,true);
  v:=public.android_push_device('save',device_a,repeat('a',120),'1.3.10',opted-'grants');
  if v#>'{prefs,grants}' is distinct from 'true'::jsonb then raise exception 'Omitted switch reset consent'; end if;
  batch:=public.claim_android_push(20);
  if jsonb_array_length(batch)<>2
    or not exists(select from jsonb_array_elements(batch) x
      where x->>'kind'='subscription' and x->>'route'='expiring' and x->>'device'=device_b::text)
    or batch::text like '%Private%' or batch::text like '%@example.invalid%' then
    raise exception 'Grant and expiry reminders were not independent and private';
  end if;
  select x into strict t from jsonb_array_elements(batch) x where x->>'route'='subscription_changed';
  if t->>'kind' is distinct from 'subscription' or t->>'reference' is distinct from home::text
    or t->>'device' is distinct from device_a::text
    or t->>'body' is distinct from 'Your subscription has changed. Open Mushavo Budget to view it.'
    or public.claim_android_push(20)<>'[]'::jsonb then raise exception 'Wrong or duplicated grant delivery'; end if;
  perform public.finish_android_push((t->>'id')::uuid,(t->>'lease')::uuid,'accepted',0);

  -- If two extensions happened before dispatch, only the current one is useful.
  perform set_config('request.jwt.claims',manager_claim,true);
  perform pg_temp.grant_term(buyer,home,current_date+20);
  perform pg_temp.grant_term(buyer,home,current_date+30);
  batch:=public.claim_android_push(20);
  if jsonb_array_length(batch)<>1 or batch#>>'{0,route}' is distinct from 'subscription_changed'
    or batch#>>'{0,device}' is distinct from device_a::text then raise exception 'Superseded or missing extension'; end if;

  -- Saving the opt-out cancels pending grants. The live claim must also
  -- recheck consent independently when an old lease returns to the queue.
  perform pg_temp.grant_term(buyer,home,current_date+40);
  perform set_config('request.jwt.claims',buyer_claim,true);
  perform public.android_push_device('save',device_a,repeat('a',120),'1.3.10',old_prefs||'{"grants":false}');
  if exists(select from mushavo_internal.android_push_queue where state='waiting' and route='subscription_changed')
    then raise exception 'Opt-out left a pending change'; end if;
  update mushavo_internal.android_push_queue set state='waiting',completed_at=null
    where state='skipped' and route='subscription_changed';
  if public.claim_android_push(20)<>'[]'::jsonb then raise exception 'Consent not rechecked before dispatch'; end if;
  perform public.android_push_device('save',device_a,repeat('a',120),'1.3.10',opted);
  perform set_config('request.jwt.claims',manager_claim,true);
  perform pg_temp.grant_term(buyer,home,current_date+50);
  update public.workspaces set suspended=true where id=home;
  if public.claim_android_push(20)<>'[]'::jsonb then raise exception 'Suspended workspace received a change'; end if;
  update public.workspaces set suspended=false where id=home;
  perform pg_temp.grant_term(buyer,null,current_date+60);
  if not exists(select from mushavo_internal.android_push_queue p join public.workspaces w on p.reference=w.id::text
       where w.kind='Family' and w.owner_id=buyer and p.device=device_a and p.state='waiting'
         and p.route='subscription_changed') then raise exception 'New shared workspace missing'; end if;
  delete from auth.sessions where id=sid;
  if public.claim_android_push(20)<>'[]'::jsonb then raise exception 'Revoked phone received a change'; end if;
end $$;
rollback;

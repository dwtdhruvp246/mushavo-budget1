begin;

-- Audit events are evidence, never accounting entries. In particular a
-- correction and the original payment must not both enter any money total.
create table mushavo_internal.business_audit_events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces,
  section text not null check (section in ('Requests','Bills','Payments','Income','Accounts','Budgets','Receipts','Team','Settings')),
  action text not null, ref text not null, title text not null,
  actor uuid, actor_name text, happened_at timestamptz,
  amount numeric, currency text, balance numeric,
  reason text, before_value text, after_value text, reference text,
  links text[] not null default '{}', legacy boolean not null default false,
  event_key text,
  unique(workspace_id,event_key),
  check (legacy or happened_at is not null)
);
create index business_audit_by_date on mushavo_internal.business_audit_events(workspace_id,happened_at desc nulls last,id);
create index business_audit_by_record on mushavo_internal.business_audit_events(workspace_id,ref);
create index business_audit_links on mushavo_internal.business_audit_events using gin(links);
alter table mushavo_internal.business_audit_events enable row level security;
revoke all on mushavo_internal.business_audit_events from public,anon,authenticated,service_role;

create function mushavo_internal.guard_business_audit() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  raise insufficient_privilege using message='Company audit history cannot be edited or deleted.';
end$$;
revoke all on function mushavo_internal.guard_business_audit() from public,anon,authenticated,service_role;
create trigger protect_business_audit before update or delete or truncate on mushavo_internal.business_audit_events
  for each statement execute function mushavo_internal.guard_business_audit();

-- A private writer used only by the business triggers and initial import.
-- Keep a stable name and ID after role changes, renames or account removal.
-- Missing historic names and timestamps are deliberately left unknown.
create function mushavo_internal.audit_business(
  p_workspace uuid,p_section text,p_action text,p_ref text,p_title text,p_actor uuid default null,
  p_at timestamptz default null,p_amount numeric default null,p_currency text default null,
  p_reason text default null,p_before text default null,p_after text default null,p_links text[] default '{}',
  p_actor_name text default null,p_legacy boolean default false,p_key text default null,
  p_balance numeric default null,p_reference text default null)
returns void language plpgsql security definer set search_path='' as $$
declare who uuid:=p_actor; person text:=nullif(btrim(p_actor_name),''); stamp timestamptz:=p_at;
begin
  if not exists(select from public.workspaces where id=p_workspace and kind='Business') then return; end if;
  if not p_legacy then
    who:=coalesce(who,auth.uid());
    stamp:=coalesce(stamp,clock_timestamp());
    if person is null and who is not null then
      select coalesce(nullif(btrim(u.raw_user_meta_data->>'full_name'),''),nullif(btrim(u.raw_user_meta_data->>'name'),''))
        into person from auth.users u where u.id=who;
    end if;
  end if;
  -- Some earlier roster labels fell back to the account email address.
  if position('@' in person)>0 then person:=null; end if;
  insert into mushavo_internal.business_audit_events
    (workspace_id,section,action,ref,title,actor,actor_name,happened_at,amount,currency,reason,
     before_value,after_value,links,legacy,event_key,balance,reference)
  values(p_workspace,p_section,p_action,p_ref,coalesce(nullif(p_title,''),p_action),who,left(person,160),
    stamp,p_amount,p_currency,p_reason,p_before,p_after,
    array_remove(coalesce(p_links,'{}'::text[]),null),p_legacy,p_key,p_balance,p_reference)
  on conflict(workspace_id,event_key) do nothing;
end$$;
revoke all on function mushavo_internal.audit_business(uuid,text,text,text,text,uuid,timestamptz,numeric,text,
  text,text,text,text[],text,boolean,text,numeric,text) from public,anon,authenticated,service_role;

-- The general feed is for finance roles only. For a record timeline, derive
-- ownership from the original company records, never from caller-provided
-- actor IDs or an event's descriptive text. Keep account and management data
-- out of limited-role results, even for a payment visible to the submitter.
create function mushavo_internal.business_audit(p_workspace uuid,p_record text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  who uuid:=auth.uid(); access_role text:=public.business_read_role(p_workspace);
  finance boolean; relationships text[]:='{}'; invoice uuid; request_id uuid;
  own_request boolean:=false; responsible boolean:=false; account_sources text[]:='{}';
  topic text:=split_part(p_record,'/',1); answer jsonb;
begin
  if who is null or access_role is null or access_role not in ('Owner','Reviewer','Member','Viewer')
    then return '[]'::jsonb; end if;
  finance:=access_role in ('Owner','Reviewer');
  if p_record is null then
    if not finance then return '[]'::jsonb; end if;
  else
    if length(p_record)>100 or p_record='' then return '[]'::jsonb; end if;
    if topic='request' then
      select r.id,r.creator=who,r.bill_id into request_id,own_request,invoice from public.requests r
        where r.workspace_id=p_workspace and 'request/'||r.id=p_record;
      if not finance and own_request is not true then return '[]'::jsonb; end if;
    elsif topic='bill' then
      select b.id into invoice from public.bills b where b.workspace_id=p_workspace and 'bill/'||b.id=p_record;
    elsif topic='payment' then
      select b.id into invoice from public.payments p join public.bills b on b.id=p.bill_id
        where b.workspace_id=p_workspace and 'payment/'||p.id=p_record;
    elsif not finance then return '[]'::jsonb;
    elsif topic in ('entry','fee') then
      -- Both sides of a transfer and its optional fee form one timeline.
      select coalesce(array_agg((case when sibling.kind='fee' then 'fee/' else 'entry/' end)||sibling.id),'{}'::text[])
        into account_sources
        from mushavo_internal.business_entries item join mushavo_internal.business_entries sibling
          on sibling.workspace_id=item.workspace_id and sibling.transfer_id=item.transfer_id
        where item.workspace_id=p_workspace and
          (case when item.kind='fee' then 'fee/' else 'entry/' end)||item.id=p_record;
    elsif topic='account' then
      select coalesce(array_agg(e.kind||'/'||e.source_id),'{}'::text[]) into account_sources
      from mushavo_internal.business_entries e
      where e.workspace_id=p_workspace and 'account/'||e.account_id=p_record and e.kind in ('income','payment');
    end if;
    if invoice is not null then
      select b.responsible=who into responsible from public.bills b where b.workspace_id=p_workspace and b.id=invoice;
      if request_id is null then
        select r.id,r.creator=who into request_id,own_request from public.requests r
          where r.workspace_id=p_workspace and r.bill_id=invoice;
      end if;
    end if;
    if not finance and own_request is not true and responsible is not true then return '[]'::jsonb; end if;
    relationships:=array_remove(array[p_record,'bill/'||invoice,
        case when finance or own_request then 'request/'||request_id end],null);
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
    'id',e.id,'section',e.section,'action',e.action,'ref',e.ref,'title',e.title,
    'actor_name',e.actor_name,'actor_code',right(e.actor::text,12),'happened_at',e.happened_at,
    'amount',e.amount::text,'currency',e.currency,'balance',e.balance::text,
    'reason',e.reason,'before_value',e.before_value,'after_value',e.after_value,
    'reference',case when finance or own_request then e.reference end,'links',case when finance then e.links else '{}'::text[] end,
    'legacy',e.legacy
  ) order by e.happened_at desc nulls last,e.id),'[]'::jsonb) into answer
  from mushavo_internal.business_audit_events e where e.workspace_id=p_workspace
    and (access_role='Owner' or e.section not in ('Team','Settings'))
    and (p_record is null or e.ref=any(relationships) or e.links&&relationships or e.ref=any(account_sources))
    and (finance or (e.section in ('Requests','Bills','Payments','Receipts') and
      ((e.ref='request/'||request_id and own_request is true) or e.ref='bill/'||invoice
        or exists(select from public.payments p where p.bill_id=invoice and 'payment/'||p.id=e.ref))));
  return answer;
end$$;
create function public.business_audit(p_workspace uuid,p_record text default null)
returns jsonb language sql stable security invoker set search_path=''
return mushavo_internal.business_audit(p_workspace,p_record);
revoke all on function public.business_audit(uuid,text),mushavo_internal.business_audit(uuid,text)
  from public,anon,authenticated,service_role;
grant execute on function public.business_audit(uuid,text),mushavo_internal.business_audit(uuid,text) to authenticated;

-- Owner-only events. Keep a snapshot of the affected person's label apart
-- from the person who acted. Include a stable discriminator for namesakes.
create function mushavo_internal.audit_member_label(person uuid)
returns text language sql stable strict security invoker set search_path='' as $$
  select coalesce((select left(coalesce(nullif(btrim(u.raw_user_meta_data->>'full_name'),''),
    nullif(btrim(u.raw_user_meta_data->>'name'),'')),160) from auth.users u where u.id=person),
    'Member')||' · ID '||right(person::text,12)
$$;
-- The invitation ID identifies the exact record. Never copy a contact
-- address, invitation credential or pending account binding to the audit.
create function mushavo_internal.audit_invite_label(i public.invites)
returns text language sql immutable strict security invoker set search_path='' as $$
  select 'Invitation '||right(i.id::text,12)||' · '||left(i.email,1)||'… · '||i.role
$$;
revoke all on function mushavo_internal.audit_member_label(uuid),mushavo_internal.audit_invite_label(public.invites)
  from public,anon,authenticated,service_role;

create function mushavo_internal.audit_team_change() returns trigger
language plpgsql security definer set search_path='' as $$
declare company uuid; person uuid; old_role text; new_role text; prior text; kind text; links text[]:='{}';
begin
  company:=case when tg_op='DELETE' then old.workspace_id else new.workspace_id end;
  if not exists(select from public.workspaces w where w.id=company and w.kind='Business') then return null; end if;
  if tg_table_name='invites' then
    if tg_op='UPDATE' then
      if new.status=old.status then return null; end if;
      prior:=old.status;
    end if;
    if new.status='Accepted' and new.recipient_id is not null then
      links:=array['member/'||new.recipient_id];
    end if;
    kind:=case when tg_op='INSERT' then 'Invitation created' else 'Invitation '||lower(new.status) end;
    perform mushavo_internal.audit_business(company,'Team',kind,'invite/'||new.id,
      mushavo_internal.audit_invite_label(new),p_before=>prior,p_after=>new.status,p_links=>links,
      p_key=>'invite/'||new.id||'/'||new.status);
  else
    if tg_op<>'INSERT' then person:=old.user_id; old_role:=old.role; end if;
    if tg_op<>'DELETE' then person:=new.user_id; new_role:=new.role; end if;
    if old_role is not distinct from new_role then return null; end if;
    kind:=case tg_op when 'INSERT' then 'Member joined' when 'DELETE' then 'Member removed' else 'Role changed' end;
    -- A genuine join after removal and a later return to the same role
    -- must remain distinct. Replaying the same state produces no event.
    perform mushavo_internal.audit_business(company,'Team',kind,'member/'||person,
      mushavo_internal.audit_member_label(person),p_before=>old_role,p_after=>new_role);
  end if;
  return null;
end$$;
revoke all on function mushavo_internal.audit_team_change() from public,anon,authenticated,service_role;
create trigger audit_team_invite after insert or update of status on public.invites
  for each row execute function mushavo_internal.audit_team_change();
create trigger audit_team_member after insert or update of role or delete on public.members
  for each row execute function mushavo_internal.audit_team_change();

-- Only effective company settings are relevant. Draft income or expense
-- fields, ordinary alert preferences and private routing tokens never enter here.
create function mushavo_internal.audit_company_values(w public.workspaces)
returns jsonb language sql stable security invoker set search_path='' as $$
  select jsonb_build_object(
    'Company name',w.name,
    'Reporting currency',w.currency,
    'Other currencies',coalesce(nullif(array_to_string(array(
      select code from unnest(w.additional_currencies) c(code) order by code),', '),''),'None'),
    'Time zone',coalesce(w.business_preferences->>'timezone','UTC'),
    'Financial year start month',coalesce(w.business_preferences->>'year_start','1'),
    'Reporting period start day',coalesce(w.business_preferences->>'period_start','1'),
    'Categories',coalesce(nullif(w.business_preferences->>'categories',''),'None'),
    'Organisation tags',coalesce(nullif(w.business_preferences->>'tags',''),'None'))
$$;
create function mushavo_internal.audit_routing_values(r mushavo_internal.business_notice_routing)
returns jsonb language sql stable security invoker set search_path='' as $$
  select jsonb_build_object(
    'Approval alerts',case when r.mode='all' then 'Everyone eligible' else 'One primary Reviewer' end,
    'Primary Reviewer',coalesce(mushavo_internal.audit_member_label(r.primary_reviewer),'Automatic'),
    'Supplier bill reminders',coalesce(mushavo_internal.audit_member_label(r.bill_handler),'Owner'))
$$;
revoke all on function mushavo_internal.audit_company_values(public.workspaces),
  mushavo_internal.audit_routing_values(mushavo_internal.business_notice_routing)
  from public,anon,authenticated,service_role;

create function mushavo_internal.audit_settings_change() returns trigger
language plpgsql security definer set search_path='' as $$
declare company uuid; prior jsonb; current_values jsonb; item record; explanation text;
  action_label text:='Setting changed';
begin
  if tg_table_name='workspaces' then
    if new.kind<>'Business' or not new.business_setup_complete then return null; end if;
    company:=new.id;
    current_values:=mushavo_internal.audit_company_values(new);
    if tg_op='UPDATE' and old.business_setup_complete then
      prior:=mushavo_internal.audit_company_values(old);
      if old.currency is distinct from new.currency then
        -- One in-app update for the Owner. A later currency change
        -- supersedes the notice, while all audit entries remain available.
        perform mushavo_internal.put_business_notice(company,new.owner_id,'settings:currency','reporting_currency',
          'Reporting currency changed',old.currency||' → '||new.currency||
          '. Recorded transactions keep their original currencies.',false,'Settings','',false,false,new.currency);
      end if;
    else
      action_label:='Company setup completed';
    end if;
  else
    company:=new.workspace_id;
    if not exists(select from public.workspaces w where w.id=company and w.kind='Business') then return null; end if;
    current_values:=mushavo_internal.audit_routing_values(new);
    if tg_op='INSERT' then
      prior:=mushavo_internal.audit_routing_values(null::mushavo_internal.business_notice_routing);
    else
      prior:=mushavo_internal.audit_routing_values(old);
      if pg_trigger_depth()>1 then explanation:='Assignment cleared automatically after an access change.'; end if;
    end if;
    action_label:='Notification routing changed';
  end if;
  for item in select key,value from jsonb_each_text(current_values) loop
    if item.value is distinct from (prior->>item.key) then
      perform mushavo_internal.audit_business(company,'Settings',action_label,'settings/'||company,item.key,
        p_reason=>explanation,p_before=>prior->>item.key,p_after=>item.value);
    end if;
  end loop;
  return null;
end$$;
revoke all on function mushavo_internal.audit_settings_change() from public,anon,authenticated,service_role;
create trigger audit_company_settings after insert or update of name,currency,additional_currencies,
  business_setup_complete,business_preferences on public.workspaces
  for each row execute function mushavo_internal.audit_settings_change();
create trigger audit_company_routing after insert or update of mode,primary_reviewer,bill_handler
  on mushavo_internal.business_notice_routing for each row execute function mushavo_internal.audit_settings_change();

-- Import only retained facts. Creation time cannot date a later decision,
-- joining time cannot date a role change and today's Owner may not have acted.
do $team_import$
declare i public.invites; member_row public.members; w public.workspaces; item record;
begin
  for w in select * from public.workspaces where kind='Business' loop
    for i in select * from public.invites where workspace_id=w.id loop
      perform mushavo_internal.audit_business(w.id,'Team','Invitation created','invite/'||i.id,
        mushavo_internal.audit_invite_label(i),p_at=>i.created_at,p_legacy=>true,p_key=>'invite/'||i.id||'/Pending');
      if i.status<>'Pending' then
        perform mushavo_internal.audit_business(w.id,'Team','Invitation '||lower(i.status),'invite/'||i.id,
          mushavo_internal.audit_invite_label(i),p_after=>i.status,
          p_links=>case when i.status='Accepted' and i.recipient_id is not null then array['member/'||i.recipient_id]
            else '{}'::text[] end,p_legacy=>true,p_key=>'invite/'||i.id||'/'||i.status);
      end if;
    end loop;
    for member_row in select * from public.members where workspace_id=w.id loop
      perform mushavo_internal.audit_business(w.id,'Team','Member joined','member/'||member_row.user_id,
        'Member · ID '||right(member_row.user_id::text,12),p_at=>member_row.joined_at,
        p_legacy=>true,p_key=>'initial-join/'||member_row.user_id);
      perform mushavo_internal.audit_business(w.id,'Team','Role at import','member/'||member_row.user_id,
        mushavo_internal.audit_member_label(member_row.user_id),p_after=>member_row.role,
        p_legacy=>true,p_key=>'initial-role/'||member_row.user_id);
    end loop;
    if w.business_setup_complete then
      for item in select key,value from jsonb_each_text(mushavo_internal.audit_company_values(w)||
        coalesce((select mushavo_internal.audit_routing_values(r) from mushavo_internal.business_notice_routing r
          where r.workspace_id=w.id),'{}'::jsonb)) loop
        perform mushavo_internal.audit_business(w.id,'Settings','Setting at import','settings/'||w.id,item.key,
          p_after=>item.value,p_legacy=>true,p_key=>'initial-setting/'||item.key);
      end loop;
    end if;
  end loop;
end $team_import$;

-- Finance. Capture only committed state transitions, never command attempts.
-- Use one projection for retained facts and live writes. Explicit fields only:
-- document paths, upload metadata and command tokens never enter the journal.
create function mushavo_internal.audit_finance_row(src text, j jsonb, prior jsonb, historical boolean)
returns void language plpgsql security invoker set search_path='' as $$
declare
  wid uuid:=(j->>'workspace_id')::uuid; rid uuid:=(j->>'id')::uuid;
  first_row boolean:=prior is null;
  cc text:=j->>'currency'; amt numeric:=(j->>'amount')::numeric;
  stamp timestamptz:=case when historical then (j->>'created_at')::timestamptz end;
  ref_key text; title text:=j->>'title'; refs text:=j->>'reference';
  links text[]:='{}'; due_left numeric; label text; hist jsonb; cycle integer;
  bill public.bills; req public.requests; acct mushavo_internal.business_accounts;
  target public.budgets; other mushavo_internal.business_entries;
  opening_amount numeric;
begin
  if src='payments' then
    select * into bill from public.bills where id=(j->>'bill_id')::uuid;
    wid:=bill.workspace_id;
    cc:=bill.currency;
  elsif src in ('business_checks','business_opening_history') then
    select * into acct from mushavo_internal.business_accounts where id=(j->>'account_id')::uuid;
    wid:=acct.workspace_id;
    cc:=acct.currency;
  elsif src='business_budget_revisions' then
    select * into target from public.budgets where id=(j->>'budget_id')::uuid;
    wid:=target.workspace_id;
  end if;
  if not exists(select from public.workspaces where id=wid and kind='Business') then return; end if;

  case src
    when 'requests' then
      ref_key:='request/'||rid;
      title:=j->>'record_type'||' · '||(j->>'title');
      if j->>'bill_id' is not null then links:=array['bill/'||(j->>'bill_id')]; end if;
      if first_row then
        perform mushavo_internal.audit_business(wid,'Requests','Submitted',ref_key,title,
          (j->>'creator')::uuid,stamp,amt,cc,
          p_after=>j->>'value_date',p_links=>links,p_actor_name=>coalesce(j->>'claimant_name',j->>'submitter_name'),
          p_legacy=>historical,p_key=>ref_key||'/submitted',p_reference=>refs);
      end if;
      if j->>'status' in ('Approved','Declined','Withdrawn')
          and j->>'status' is distinct from prior->>'status' then
        if j->>'status'='Withdrawn' then
          perform mushavo_internal.audit_business(wid,'Requests','Withdrawn',ref_key,title,
            (j->>'creator')::uuid,case when historical then (j->>'withdrawn_at')::timestamptz end,amt,cc,
            j->>'withdrawal_reason',p_actor_name=>coalesce(j->>'claimant_name',j->>'submitter_name'),
            p_legacy=>historical,p_key=>ref_key||'/decision',p_reference=>refs);
        else
          label:=case when j->>'record_type'='Company expense' and j->>'status'='Approved'
                            and j->>'creator'=j->>'reviewed_by' then 'Marked ready for payment' else j->>'status' end;
          perform mushavo_internal.audit_business(wid,'Requests',label,ref_key,title,
            (j->>'reviewed_by')::uuid,case when historical then (j->>'reviewed_at')::timestamptz end,
            amt,cc,j->>'review_reason',p_links=>links,p_actor_name=>j->>'reviewer_name',
            p_legacy=>historical,p_key=>ref_key||'/decision',
            p_balance=>case when not historical and j->>'status'='Approved' then amt end,p_reference=>refs);
        end if;
      end if;

    when 'bills' then
      ref_key:='bill/'||rid;
      select * into req from public.requests where workspace_id=wid and bill_id=rid;
      if found then links:=array['request/'||req.id]; end if;
      title:=concat_ws(' · ',j->>'name',j->>'supplier');
      refs:=nullif(concat_ws(' · ',req.reference,nullif(j->>'business_reference',req.reference)),'');
      -- The approval writer creates its underlying payable before linking
      -- the request. It is one obligation, so only the approval carries its
      -- value. A later match is a new fact, not another bill.
      if first_row and j->>'supplier_matched_at' is null and req.id is null then
        if j->>'supplier' is not null then
          perform mushavo_internal.audit_business(wid,'Bills','Supplier bill recorded',ref_key,title,
            p_at=>stamp,p_amount=>amt,p_currency=>cc,p_after=>concat_ws(' · ',j->>'recurrence','Due '||(j->>'due_date')),
            p_legacy=>historical,p_key=>ref_key||'/created',
            p_balance=>case when not historical then amt end,p_reference=>refs);
        else
          perform mushavo_internal.audit_business(wid,'Bills','Bill recorded',ref_key,title,
            p_at=>stamp,p_amount=>amt,p_currency=>cc,p_after=>j->>'due_date',
            p_legacy=>historical,p_key=>ref_key||'/created',p_reference=>refs);
        end if;
      end if;
      if j->>'supplier_matched_at' is not null and prior->>'supplier_matched_at' is null then
        if not historical then
          select amt-coalesce(sum(p.amount),0) into due_left from public.payments p
            where p.bill_id=rid and p.due_date=(j->>'due_date')::date and p.voided_at is null;
        end if;
        perform mushavo_internal.audit_business(wid,'Bills','Invoice matched',ref_key,title,
          (j->>'supplier_matched_by')::uuid,case when historical then (j->>'supplier_matched_at')::timestamptz end,
          amt,cc,p_before=>prior->>'due_date',p_after=>j->>'due_date',p_links=>links,
          p_legacy=>historical,p_key=>ref_key||'/matched',p_balance=>due_left,p_reference=>refs);
      end if;
      if j->>'business_stopped_at' is not null and prior->>'business_stopped_at' is null then
        perform mushavo_internal.audit_business(wid,'Bills','Schedule ended',ref_key,title,
          (j->>'business_stopped_by')::uuid,case when historical then (j->>'business_stopped_at')::timestamptz end,
          amt,cc,j->>'business_stop_reason',p_after=>'Through '||(j->>'business_repeat_through'),
          p_links=>links,p_actor_name=>j->>'business_stopped_name',p_legacy=>historical,
          p_key=>ref_key||'/ended',p_reference=>refs);
      end if;

    when 'payments' then
      ref_key:='payment/'||rid;
      select * into req from public.requests where workspace_id=wid and bill_id=bill.id;
      links:=array_remove(array['bill/'||bill.id,'request/'||req.id],null);
      title:=concat_ws(' · ',bill.name,bill.supplier,'Due '||(j->>'due_date'));
      refs:=nullif(concat_ws(' · ',req.reference,nullif(bill.business_reference,req.reference),refs),'');
      if not historical then
        select bill.amount-coalesce(sum(p.amount),0) into due_left from public.payments p
          where p.bill_id=bill.id and p.due_date=(j->>'due_date')::date and p.voided_at is null;
      end if;
      if first_row then
        perform mushavo_internal.audit_business(wid,'Payments','Payment recorded',ref_key,title,
          (j->>'recorder')::uuid,stamp,amt,cc,p_after=>concat_ws(' · ',j->>'paid_date',j->>'method'),
          p_links=>links,p_actor_name=>j->>'recorder_name',p_legacy=>historical,
          p_key=>ref_key||'/recorded',p_balance=>due_left,p_reference=>refs);
      end if;
      if j->>'voided_at' is not null and prior->>'voided_at' is null then
        perform mushavo_internal.audit_business(wid,'Payments','Payment reversed',ref_key,title,
          (j->>'voided_by')::uuid,case when historical then (j->>'voided_at')::timestamptz end,
          amt,cc,j->>'void_reason',p_links=>links,p_actor_name=>j->>'voided_by_name',
          p_legacy=>historical,p_key=>ref_key||'/reversal',p_balance=>due_left,p_reference=>refs);
      end if;

    when 'business_income' then
      ref_key:='income/'||rid;
      title:=concat_ws(' · ',title,j->>'party');
      if first_row then
        perform mushavo_internal.audit_business(wid,'Income','Income recorded',ref_key,title,
          (j->>'creator')::uuid,stamp,amt,cc,p_after=>concat_ws(' · ',j->>'value_date',j->>'source'),
          p_legacy=>historical,p_key=>ref_key||'/recorded',p_reference=>refs);
      end if;
      if j->>'voided_at' is not null and prior->>'voided_at' is null then
        perform mushavo_internal.audit_business(wid,'Income','Income voided',ref_key,title,
          (j->>'voided_by')::uuid,case when historical then (j->>'voided_at')::timestamptz end,
          amt,cc,j->>'void_reason',p_legacy=>historical,p_key=>ref_key||'/void',p_reference=>refs);
      end if;

    when 'budgets' then
      ref_key:='budget/'||rid;
      if historical then
        select h.old_amount into opening_amount from mushavo_internal.business_budget_revisions h
          where h.budget_id=rid and h.revision=1;
      end if;
      perform mushavo_internal.audit_business(wid,'Budgets','Budget set',ref_key,
        'Budget · '||(j->>'business_period_start')||' to '||(j->>'business_period_end'),
        p_amount=>coalesce(opening_amount,amt),p_currency=>cc,p_legacy=>historical,p_key=>ref_key||'/created');

    when 'business_budget_revisions' then
      ref_key:='budget/'||target.id;
      perform mushavo_internal.audit_business(wid,'Budgets','Budget revised',ref_key,
        'Budget · '||target.business_period_start||' to '||target.business_period_end,
        (j->>'actor')::uuid,case when historical then (j->>'changed_at')::timestamptz end,
        (j->>'new_amount')::numeric,cc,j->>'reason',j->>'old_amount',j->>'new_amount',
        p_actor_name=>j->>'actor_name',p_legacy=>historical,p_key=>ref_key||'/revision/'||(j->>'revision'));

    when 'business_accounts' then
      ref_key:='account/'||rid;
      title:=j->>'name';
      if first_row then
        if historical then
          select h.previous into opening_amount from mushavo_internal.business_opening_history h
            where h.account_id=rid order by h.created_at,h.id limit 1;
        end if;
        perform mushavo_internal.audit_business(wid,'Accounts','Account opened',ref_key,
          coalesce(j#>>'{restore_history,0,previous_name}',title),
          (j->>'created_by')::uuid,stamp,coalesce(opening_amount,(j->>'opening')::numeric),cc,
          p_after=>j->>'opening_date',p_legacy=>historical,p_key=>ref_key||'/opened',p_reference=>refs);
      end if;
      -- Each restoration snapshot contains the preceding archive as well.
      -- Use the cycle number, not the action timestamp, as retry identity.
      for hist,cycle in
        select val,idx::integer from jsonb_array_elements(j->'restore_history') with ordinality as r(val,idx)
          where idx>coalesce(jsonb_array_length(prior->'restore_history'),0)
      loop
        if historical then
          perform mushavo_internal.audit_business(wid,'Accounts','Account archived',ref_key,
            coalesce(hist->>'previous_name',title),(hist->>'archived_by')::uuid,(hist->>'archived_at')::timestamptz,
            p_legacy=>true,p_key=>ref_key||'/archive/'||cycle);
        end if;
        perform mushavo_internal.audit_business(wid,'Accounts','Account restored',ref_key,
          coalesce(hist->>'name',title),(hist->>'actor')::uuid,
          case when historical then (hist->>'restored_at')::timestamptz end,
          p_reason=>hist->>'reason',p_before=>hist->>'previous_name',p_after=>hist->>'name',
          p_actor_name=>hist->>'actor_name',p_legacy=>historical,p_key=>ref_key||'/restore/'||cycle);
      end loop;
      if (j->>'archived')::boolean and (prior->>'archived')::boolean is not true then
        cycle:=jsonb_array_length(j->'restore_history')+1;
        perform mushavo_internal.audit_business(wid,'Accounts','Account archived',ref_key,title,
          (j->>'archived_by')::uuid,case when historical then (j->>'archived_at')::timestamptz end,
          p_legacy=>historical,p_key=>ref_key||'/archive/'||cycle);
      end if;

    when 'business_opening_history' then
      ref_key:='account/'||acct.id;
      perform mushavo_internal.audit_business(wid,'Accounts','Opening corrected',ref_key,acct.name,
        (j->>'actor')::uuid,stamp,(j->>'corrected')::numeric,cc,j->>'reason',j->>'previous',j->>'corrected',
        p_actor_name=>j->>'actor_name',p_legacy=>historical,p_key=>'correction/'||rid);

    when 'business_checks' then
      ref_key:='account/'||acct.id;
      title:=acct.name||' · '||(j->>'as_of');
      if first_row then
        perform mushavo_internal.audit_business(wid,'Accounts',
          case when j->>'status'='draft' then 'Account checked' else 'Period signed off' end,
          ref_key,title,(j->>'actor')::uuid,stamp,(j->>'actual')::numeric,cc,j->>'notes',
          'Expected '||(j->>'expected'),'Counted '||(j->>'actual'),p_actor_name=>j->>'actor_name',
          p_legacy=>historical,p_key=>'check/'||rid);
      end if;
      if j->>'status'='reopened' and prior->>'status' is distinct from 'reopened' then
        perform mushavo_internal.audit_business(wid,'Accounts','Period reopened',ref_key,title,
          (j->>'reopened_by')::uuid,case when historical then (j->>'reopened_at')::timestamptz end,
          p_reason=>j->>'reason',p_before=>'Closed',p_after=>'Reopened',p_legacy=>historical,p_key=>'reopen/'||rid);
      end if;

    when 'business_entries' then
      -- Linked cash entries are covered by their income/payment source.
      -- Two transfer legs are one event. A retained fee is independent.
      if j->>'kind' in ('income','payment') or (j->>'kind'='transfer' and amt>0) then return; end if;
      select * into acct from mushavo_internal.business_accounts where id=(j->>'account_id')::uuid and workspace_id=wid;
      links:=array['account/'||acct.id];
      ref_key:='entry/'||rid;
      title:=acct.name||' · '||(j->>'label');
      if j->>'kind'='transfer' then
        label:='Transfer';
        select * into other from mushavo_internal.business_entries e
          where e.workspace_id=wid and e.transfer_id=(j->>'transfer_id')::uuid and e.kind='transfer' and e.amount>0;
        if found then links:=links||array['entry/'||other.id,'account/'||other.account_id]; end if;
      elsif j->>'kind'='fee' then
        label:='Transfer fee';
        ref_key:='fee/'||rid;
        select * into other from mushavo_internal.business_entries e
          where e.workspace_id=wid and e.transfer_id=(j->>'transfer_id')::uuid and e.kind='transfer' and e.amount<0;
        if found then links:=links||array['entry/'||other.id]; end if;
      else
        label:=case j->>'kind' when 'drawing' then 'Owner drawing' when 'contribution' then 'Owner contribution'
                        when 'loan_in' then 'Loan receipt' when 'loan_out' then 'Loan repayment' else 'Movement' end;
      end if;
      if first_row then
        perform mushavo_internal.audit_business(wid,'Accounts',label||' recorded',ref_key,title,
          (j->>'actor')::uuid,stamp,abs(amt),cc,j->>'notes',p_after=>j->>'value_date',p_links=>links,
          p_actor_name=>j->>'actor_name',p_legacy=>historical,p_key=>ref_key||'/recorded',p_reference=>refs);
      end if;
      if j->>'reversed_at' is not null and prior->>'reversed_at' is null then
        perform mushavo_internal.audit_business(wid,'Accounts',label||' reversed',ref_key,title,
          (j->>'reversed_by')::uuid,case when historical then (j->>'reversed_at')::timestamptz end,
          abs(amt),cc,j->>'reason',p_links=>links,p_legacy=>historical,p_key=>ref_key||'/reversal',p_reference=>refs);
      end if;
  end case;

  if j->>'proof_path' is not null and j->>'proof_path' is distinct from prior->>'proof_path' then
    perform mushavo_internal.audit_business(wid,'Receipts','Receipt linked',ref_key,title,
      p_links=>links,p_legacy=>historical,p_key=>ref_key||'/proof',p_reference=>refs);
  end if;
end$$;
revoke all on function mushavo_internal.audit_finance_row(text,jsonb,jsonb,boolean)
  from public,anon,authenticated,service_role;

create function mushavo_internal.capture_business_finance()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  perform mushavo_internal.audit_finance_row(tg_table_name,to_jsonb(new),
    case when tg_op='UPDATE' then to_jsonb(old) end,false);
  return null;
end$$;
revoke all on function mushavo_internal.capture_business_finance() from public,anon,authenticated,service_role;

create trigger audit_company_requests after insert or update of status,proof_path on public.requests
  for each row execute function mushavo_internal.capture_business_finance();
create trigger audit_company_bills after insert or update of supplier_matched_at,business_stopped_at,proof_path on public.bills
  for each row when (current_user='authenticated' or new.supplier is not null or new.purchase or new.proof_path is not null)
  execute function mushavo_internal.capture_business_finance();
create trigger audit_company_payments after insert or update of voided_at,proof_path on public.payments
  for each row execute function mushavo_internal.capture_business_finance();
create trigger audit_company_income after insert or update of voided_at,proof_path on public.business_income
  for each row execute function mushavo_internal.capture_business_finance();
create trigger audit_company_budgets after insert on public.budgets
  for each row execute function mushavo_internal.capture_business_finance();
create trigger audit_company_revisions after insert on mushavo_internal.business_budget_revisions
  for each row execute function mushavo_internal.capture_business_finance();
create trigger audit_company_accounts after insert or update of archived on mushavo_internal.business_accounts
  for each row execute function mushavo_internal.capture_business_finance();
create trigger audit_company_openings after insert on mushavo_internal.business_opening_history
  for each row execute function mushavo_internal.capture_business_finance();
create trigger audit_company_entries after insert or update of reversed_at on mushavo_internal.business_entries
  for each row execute function mushavo_internal.capture_business_finance();
create trigger audit_company_checks after insert or update of status on mushavo_internal.business_checks
  for each row execute function mushavo_internal.capture_business_finance();

-- Import only Business rows. Unknown historical attachment dates, bill authors,
-- original budget actors and earlier balances remain unknown. Nothing is sent.
do $financial_history$
declare item record;
begin
  for item in
    select 'requests' src,to_jsonb(r) j from public.requests r
      join public.workspaces w on w.id=r.workspace_id and w.kind='Business'
    union all select 'bills',to_jsonb(b) from public.bills b
      join public.workspaces w on w.id=b.workspace_id and w.kind='Business'
    union all select 'payments',to_jsonb(p) from public.payments p
      join public.bills b on b.id=p.bill_id join public.workspaces w on w.id=b.workspace_id and w.kind='Business'
    union all select 'business_income',to_jsonb(i) from public.business_income i
    union all select 'budgets',to_jsonb(b) from public.budgets b
      join public.workspaces w on w.id=b.workspace_id and w.kind='Business'
    union all select 'business_budget_revisions',to_jsonb(h) from mushavo_internal.business_budget_revisions h
    union all select 'business_accounts',to_jsonb(a) from mushavo_internal.business_accounts a
    union all select 'business_opening_history',to_jsonb(h) from mushavo_internal.business_opening_history h
    union all select 'business_entries',to_jsonb(e) from mushavo_internal.business_entries e
      where e.kind not in ('payment','income') and (e.kind<>'transfer' or e.amount<0)
    union all select 'business_checks',to_jsonb(c) from mushavo_internal.business_checks c
  loop
    perform mushavo_internal.audit_finance_row(item.src,item.j,null,true);
  end loop;
end $financial_history$;

notify pgrst,'reload schema';
commit;

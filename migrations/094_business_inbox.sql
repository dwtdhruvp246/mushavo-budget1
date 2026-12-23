begin;
-- Request decisions and disbursements come from committed state changes,
-- never the button click. Rebuild the open task audience at read/dispatch.
create function mushavo_internal.business_request_tasks(p_workspace uuid,p_clock timestamptz)
returns void language plpgsql set search_path='' as $$
declare
  q record; person record; lead_user uuid; target uuid; submitted timestamptz;
  started timestamptz:=clock_timestamp(); fanout boolean; payable boolean;
  launch timestamptz:=mushavo_internal.business_launch(); blocked boolean:=false;
  boss uuid; seats_left int; first_at timestamptz;
begin
  select owner_id into boss from public.workspaces where id=p_workspace and kind='Business';
  select exists(select from mushavo_internal.business_notice_routing where workspace_id=p_workspace and mode='all') into fanout;
  for q in
    select r.*,b.amount-coalesce((select sum(t.amount) from public.payments t
        where t.bill_id=b.id and t.due_date=b.due_date and t.voided_at is null),0) remaining
      from public.requests r left join public.bills b on b.id=r.bill_id and b.workspace_id=r.workspace_id
      where r.workspace_id=p_workspace and (r.status='Pending' or
        (r.status='Approved' and r.record_type='Employee claim' and b.id is not null))
      order by r.id
  loop
    payable:=q.status='Approved';
    if payable and q.remaining<=0 then continue; end if;
    submitted:=case when payable then q.reviewed_at else q.created_at end;
    lead_user:=mushavo_internal.business_lead(p_workspace,q.creator);
    if lead_user is null then blocked:=true; end if;
    target:=case when q.creator=boss or not exists(select from mushavo_internal.business_people(p_workspace) where uid=boss)
      then lead_user else boss end;
    for person in select * from mushavo_internal.business_people(p_workspace)
      where role in ('Reviewer','Owner') and uid<>q.creator order by uid loop
      perform mushavo_internal.put_business_notice(p_workspace,person.uid,'task:'||q.id,
        case when payable then 'reimbursement_due' else 'review' end,
        case when payable then 'Reimbursement outstanding' else q.record_type||' awaiting review' end,
        left(q.title,160)||' · '||q.currency||' '||trim_scale(case when payable then q.remaining else q.amount end)::text||
          case when payable then ' remaining' when submitted<=p_clock-interval '24 hours' then ' · Waiting over 24 hours' else '' end,
        true,'Requests & Approvals','request/'||q.id,
        submitted>=launch and case when payable then person.uid=lead_user and person.uid is distinct from q.reviewed_by
          else fanout or person.uid=lead_user end,
        not payable and submitted>=launch and person.uid=target and submitted<=p_clock-interval '24 hours',
        q.status,coalesce(submitted,launch));
    end loop;
  end loop;
  if blocked then
    select created_at into first_at from mushavo_internal.business_notices where workspace_id=p_workspace and
      recipient=boss and event_key='task:blocked' and active;
    perform mushavo_internal.put_business_notice(p_workspace,boss,'task:blocked','blocked','An independent reviewer is needed',
      'Assign an active Reviewer in Team so pending work can continue.',true,'Team','',true,
      first_at<=p_clock-interval '24 hours','',coalesce(first_at,p_clock));
  end if;
  select least(mushavo_internal.effective_workspace_seats(p_workspace),coalesce(next_seats,100))-
    mushavo_internal.used_workspace_seats(p_workspace) into seats_left from public.workspaces where id=p_workspace;
  if seats_left<=0 then
    select created_at into first_at from mushavo_internal.business_notices where workspace_id=p_workspace and
      recipient=boss and event_key='task:capacity' and active;
    perform mushavo_internal.put_business_notice(p_workspace,boss,'task:capacity','capacity','All team seats are in use',
      'Check pending invitations before adding more seats.',false,'Team','',false,
      first_at<=p_clock-interval '24 hours','',coalesce(first_at,p_clock));
  end if;
  update mushavo_internal.business_notices set active=false,action=false,read_at=coalesce(read_at,p_clock),push=false,mail=false
    where workspace_id=p_workspace and event_key like 'task:%' and active and touched_at<started;
end$$;

create function mushavo_internal.business_event() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  w public.workspaces; r public.requests; individual record; usr uuid; company uuid;
  remaining numeric; reversed boolean; recipients uuid; stage text; pref record; destination text;
begin
  if tg_table_name='payments' then
    if tg_op='UPDATE' and old.voided_at is not distinct from new.voided_at then return null; end if;
    select q.* into r from public.requests q join public.bills b on q.bill_id=b.id and q.workspace_id=b.workspace_id
      where q.bill_id=new.bill_id and q.status='Approved' and q.record_type='Employee claim';
    if not found then return null; end if;
    company:=r.workspace_id;
  elsif tg_op='DELETE' then company:=old.workspace_id;
  else company:=new.workspace_id; end if;
  select * into w from public.workspaces where id=company and kind='Business';
  if not found then return null; end if;
  if tg_table_name='requests' then
    if tg_op='INSERT' then
      if new.status<>'Pending' then return null; end if;
    elsif old.status=new.status then return null; end if;
    if exists(select from mushavo_internal.business_people(company) where uid=new.creator and role<>'Viewer') then
      perform mushavo_internal.put_business_notice(company,new.creator,'own:'||new.id,
        case when new.status in ('Approved','Declined') then 'decision' else 'submission' end,
        new.record_type||' '||case when new.status='Pending' then 'submitted' else lower(new.status) end,
        left(new.title,160)||case when new.status='Declined' then coalesce(' · '||left(new.review_reason,500),'')
          when new.status='Approved' and new.record_type='Employee claim' then ' · Awaiting reimbursement'
          else '' end,false,'Requests & Approvals','request/'||new.id,
        new.status in ('Approved','Declined'),new.status in ('Approved','Declined'),new.status);
      if new.status in ('Pending','Withdrawn') then
        update mushavo_internal.business_notices set read_at=now() where workspace_id=company and
          recipient=new.creator and event_key='own:'||new.id;
      end if;
    end if;
    update mushavo_internal.business_notices set active=false,action=false,push=false,mail=false,read_at=coalesce(read_at,now())
      where workspace_id=company and event_key='task:'||new.id and active and new.status<>'Pending';
  elsif tg_table_name='payments' then
    reversed:=new.voided_at is not null;
    select b.amount-coalesce(sum(t.amount) filter(where t.voided_at is null),0) into remaining
      from public.bills b left join public.payments t on t.bill_id=b.id and t.due_date=b.due_date
      where b.id=new.bill_id group by b.id;
    update mushavo_internal.business_notices set body=left(r.title,160)||' · '||
      case when remaining>0 then 'Reimbursement outstanding' else 'Reimbursement recorded' end
      where workspace_id=company and recipient=r.creator and event_key='own:'||r.id;
    -- A newer payment supersedes any unsent payment amount or old balance.
    update mushavo_internal.business_notices set push=false,mail=false
      where workspace_id=company and ref='request/'||r.id and kind in ('reimbursed','reversal') and active;
    if reversed then
      update mushavo_internal.business_notices set active=false,read_at=coalesce(read_at,now())
        where workspace_id=company and event_key='payment:'||new.id;
    end if;
    recipients:=mushavo_internal.business_lead(company,r.creator);
    for individual in select * from mushavo_internal.business_people(company) where
      (uid=r.creator and role<>'Viewer') or (reversed and role in ('Owner','Reviewer') and uid is distinct from new.voided_by)
    loop
      perform mushavo_internal.put_business_notice(company,individual.uid,'payment:'||new.id,
        case when reversed then 'reversal' else 'reimbursed' end,
        case when reversed then 'Reimbursement reversed' else 'Reimbursement recorded' end,
        left(r.title,160)||' · '||r.currency||' '||trim_scale(new.amount)::text||
          case when reversed then ' reversed' else ' recorded' end||' · '||r.currency||' '||trim_scale(remaining)::text||' remaining at this entry',
        false,'Requests & Approvals','request/'||r.id,
        individual.uid=r.creator or (reversed and individual.uid=recipients),
        case when reversed then individual.uid in (r.creator,w.owner_id) else remaining=0 end,
        case when reversed then 'reversed' else 'paid' end);
    end loop;
  elsif tg_table_name='members' then
    if tg_op='INSERT' then
      update mushavo_internal.business_notices set push=false,mail=false where workspace_id=company
        and recipient=new.user_id and kind in ('access','removed');
      return null;
    end if;
    if tg_op='UPDATE' and old.role=new.role then return null; end if;
    usr:=old.user_id;
    -- Remove the former role's history, delivery and routing before the role
    -- can be granted again. The private access notice has no workspace link.
    delete from mushavo_internal.business_notices where workspace_id=company and recipient=usr;
    update mushavo_internal.business_notice_routing
      set primary_reviewer=nullif(primary_reviewer,usr),bill_handler=nullif(bill_handler,usr)
      where workspace_id=company and usr in (primary_reviewer,bill_handler);
    select * into pref from mushavo_internal.business_notice_preferences where workspace_id=company and recipient=usr;
    if exists(select from public.users where user_id=usr) then
      perform mushavo_internal.put_business_notice(company,usr,'private:access',
        case when tg_op='DELETE' then 'removed' else 'access' end,
        case when tg_op='DELETE' then 'Business access removed' else 'Business role changed' end,
        w.name||case when tg_op='DELETE' then ' · You no longer have access.' else ' · Your new role is '||new.role||'.' end,
        false,'','',coalesce(pref.push,false),true);
    end if;
    if tg_op='DELETE' then
      delete from mushavo_internal.business_notice_preferences where workspace_id=company and recipient=usr;
    elsif new.role<>'Reviewer' then
      update mushavo_internal.business_notice_preferences set digest=false where workspace_id=company and recipient=usr;
    end if;
  elsif tg_table_name='invites' then
    if old.status='Pending' and new.status in ('Accepted','Declined') then
      perform mushavo_internal.put_business_notice(company,w.owner_id,'invite:'||new.id,'invitation_result',
        'Invitation '||lower(new.status),'Check Team for the updated seat availability.',false,'Team','',false,false,new.status);
    end if;
  elsif tg_table_name='invoices' then
    if w.owner_id=new.user_id and new.status in ('In review','Approved','Declined') then
      if new.status='Approved' then
        update mushavo_internal.business_notices n set action=false,read_at=coalesce(read_at,now())
          from public.invoices i where n.workspace_id=company and n.kind='plan_payment' and n.action and
            n.event_key='plan:'||i.id and i.workspace_id=company and i.purchase_type=new.purchase_type
            and i.created_at<=new.created_at and i.status='Declined';
      end if;
      perform mushavo_internal.put_business_notice(company,w.owner_id,'plan:'||new.id,'plan_payment',
        'Plan payment '||lower(new.status),case new.status when 'Approved' then 'View your receipt in billing.'
          when 'Declined' then 'Check the reason in billing before resubmitting.' else 'Waiting for Mushavo Finance review.' end,
        new.status='Declined','Subscription & Billing','',false,false,new.status);
    end if;
  end if;
  return null;
end$$;

create trigger company_request_notice after insert or update of status on public.requests
  for each row execute function mushavo_internal.business_event();
create trigger company_claim_notice after insert or update of voided_at on public.payments
  for each row execute function mushavo_internal.business_event();
create trigger company_access_notice after insert or update of role or delete on public.members
  for each row execute function mushavo_internal.business_event();
create trigger company_invitation_notice after update of status on public.invites
  for each row execute function mushavo_internal.business_event();
create trigger company_plan_notice after insert or update of status,workspace_id on public.invoices
  for each row execute function mushavo_internal.business_event();

-- Own each company's refresh in one transaction. Keep operating notices
-- separate from plan notifications and private changes after removal.
create function mushavo_internal.refresh_business_inbox(p_workspace uuid,p_clock timestamptz)
returns void language plpgsql set search_path='' as $$
declare w public.workspaces; zone_name text; today date; days_left int; financial record;
  reminder text; pay_review boolean; current_day timestamptz; active_plan boolean;
begin
  select * into w from public.workspaces where id=p_workspace and kind='Business' and not suspended;
  if not found then return; end if;
  zone_name:=mushavo_internal.business_term_zone(w);
  today:=(p_clock at time zone zone_name)::date;
  current_day:=(today+time '08:00') at time zone zone_name;
  days_left:=(w.paid_through at time zone zone_name)::date-today;
  active_plan:=coalesce(w.paid_through>p_clock,false);
  select exists(select from public.invoices i where i.workspace_id=w.id and i.status='In review'
    and i.purchase_type='renew') into pay_review;
  if not active_plan then
    insert into mushavo_internal.business_notices(workspace_id,recipient,event_key,kind,title,body,action,tab,version)
      select w.id,p.uid,'plan:readonly','plan_readonly','This company is read-only',
        'Contact the Owner about restoring access.',false,'',coalesce(w.paid_through::text,'unpaid')
      from mushavo_internal.business_people(p_workspace) p where p.role not in ('Owner','Viewer')
      on conflict(workspace_id,recipient,event_key) do update set active=true,version=excluded.version,read_at=null,created_at=p_clock,id=excluded.id
        where not business_notices.active;
  else
    update mushavo_internal.business_notices set active=false where workspace_id=p_workspace and kind='plan_readonly' and active;
    if w.business_setup_complete then
      perform mushavo_internal.business_request_tasks(p_workspace,p_clock);
      perform mushavo_internal.sync_business_finance(p_workspace,p_clock);
    end if;
  end if;
  if days_left<=3 and not pay_review then
    reminder:=case when not active_plan then 'expired' when days_left<=1 then 'one' else 'three' end;
    perform mushavo_internal.put_business_notice(w.id,w.owner_id,'plan:renew','plan_renewal',
      case when not active_plan then 'Business plan expired' else 'Business renewal due soon' end,
      'Plan end · '||to_char(w.paid_through at time zone zone_name,'YYYY-MM-DD HH24:MI')||' '||zone_name,
      true,'Subscription & Billing','',false,false,reminder||extract(epoch from w.paid_through)::text,p_clock);
  else
    update mushavo_internal.business_notices set active=false,action=false where workspace_id=p_workspace and kind='plan_renewal' and active;
  end if;
  -- Generate one daily summary envelope per opted-in person, with no
  -- balances or names. It is not a second inbox item.
  if active_plan and p_clock>=current_day and p_clock<current_day+interval '10 minutes' then
    for financial in select p.uid from mushavo_internal.business_people(w.id) p
      join mushavo_internal.business_notice_preferences f on f.recipient=p.uid and f.workspace_id=w.id
      where p.role in ('Owner','Reviewer') and f.digest and f.email and f.enabled_from<=current_day
    loop
      if exists(select from mushavo_internal.business_notices x where x.workspace_id=w.id and x.recipient=financial.uid
          and x.active and (x.action or x.kind in ('budget_warning','account_difference','account_signoff'))) then
        perform mushavo_internal.put_business_notice(w.id,financial.uid,'digest','business_digest',
          'Daily summary','',false,'','',false,true,today::text,current_day);
      end if;
    end loop;
  end if;
end$$;

create function mushavo_internal.refresh_business_outbox(p_clock timestamptz)
returns void language plpgsql set search_path='' as $$
declare target uuid;
begin
  for target in select id from public.workspaces where kind='Business' and not suspended and paid_through>p_clock
    order by id for update skip locked loop
    begin
      perform mushavo_internal.refresh_business_inbox(target,p_clock);
    exception when others then
      raise warning 'Company refresh deferred (SQLSTATE %)',sqlstate;
    end;
  end loop;
end$$;

create function mushavo_internal.business_outbox(p_clock timestamptz,p_only uuid default null)
returns table(id uuid,recipient uuid,workspace_id uuid,kind text,push boolean,mail boolean,total integer)
language sql stable set search_path='' as $$
  with events as (
    select n.*,
      case when n.push then mushavo_internal.business_finance_current(n,p_clock,false) else false end as fresh_push,
      case when n.mail then mushavo_internal.business_finance_current(n,p_clock,true) else false end as fresh_mail,
      n.kind in ('access','removed') as private_notice,
      p_clock at time zone coalesce(w.business_preferences->>'timezone','UTC') as local_time,
      coalesce(f.push,false) as push_on,coalesce(f.email,true) as email_on,
      coalesce(f.decisions,false) as want_decisions,coalesce(f.digest,false) as want_digest,
      f.enabled_from,w.paid_through,w.suspended,p.role,
      case when n.kind='business_digest' then
        (select count(*)::int from mushavo_internal.business_notices x
          where x.workspace_id=n.workspace_id and x.recipient=n.recipient and x.active
            and (x.action or x.kind in ('budget_warning','account_signoff','account_difference'))) else 0 end as amount
      from mushavo_internal.business_notices n join public.workspaces w on w.id=n.workspace_id
      left join mushavo_internal.business_notice_preferences f on f.recipient=n.recipient and f.workspace_id=w.id
      left join lateral mushavo_internal.business_people(n.workspace_id) p on p.uid=n.recipient
      where (p_only is null or n.id=p_only) and n.active and (n.push or n.mail) and n.send_after<=p_clock and n.send_after>p_clock-interval '48 hours'
        and n.send_after>=mushavo_internal.business_launch()
        and (n.kind not in ('review','reimbursement_due') or exists(select from public.requests q
          where q.workspace_id=n.workspace_id and n.ref='request/'||q.id and q.creator<>n.recipient
            and ((n.kind='review' and q.status='Pending') or (n.kind='reimbursement_due' and q.status='Approved'
              and q.record_type='Employee claim' and exists(select from public.bills b where b.id=q.bill_id
                and b.amount>coalesce((select sum(t.amount) from public.payments t where t.bill_id=b.id
                 and t.due_date=b.due_date and t.voided_at is null),0))))))
        and (n.kind<>'supplier_due' or exists(select from public.bills b
          where b.workspace_id=w.id and split_part(n.ref,'/',2)=b.id::text and not b.paused
            and (b.business_repeat_through is null or b.business_repeat_through>=split_part(n.ref,'/',3)::date)
            and b.amount>coalesce((select sum(t.amount) from public.payments t
              where t.bill_id=b.id and t.due_date=split_part(n.ref,'/',3)::date and t.voided_at is null),0)))
  )
  select e.id,e.recipient,e.workspace_id,e.kind,
    e.fresh_push and (e.private_notice or (e.push_on and e.send_after>=e.enabled_from))
      and e.local_time::time>=time '08:00' and e.local_time::time<time '20:00',
    e.fresh_mail and (e.private_notice or e.email_on) and (e.kind<>'decision' or e.want_decisions)
      and (e.kind<>'business_digest' or (e.want_digest and e.amount>0 and e.version=e.local_time::date::text)),e.amount
  from events e where e.private_notice or (not e.suspended and e.paid_through>p_clock
    and (e.role in ('Owner','Reviewer') or (e.role='Member' and e.kind in ('reimbursed','reversal','decision'))))
$$;

create function mushavo_internal.business_visible(n mushavo_internal.business_notices,p_role text,p_paid boolean)
returns boolean language sql immutable set search_path='' as $$
  select n.active and n.kind not in ('business_digest','access','removed') and case
    when n.kind='plan_readonly' then not p_paid and p_role in ('Member','Reviewer')
    when n.kind in ('plan_renewal','plan_payment') then p_role='Owner'
    when not p_paid then false
    when n.kind in ('blocked','capacity','invitation_result') then p_role='Owner'
    when n.kind in ('submission','decision','reimbursed','reversal') then p_role in ('Owner','Reviewer','Member')
    else p_role in ('Owner','Reviewer') end
$$;
create function mushavo_internal.business_notice_json(n mushavo_internal.business_notices)
returns jsonb language sql stable set search_path='' as $$
  select jsonb_build_object('id',n.id,'kind',n.kind,'title',n.title,'body',n.body,'created_at',n.created_at,
    'unread',n.read_at is null,'action',n.action,'tab',n.tab,'ref',n.ref)
$$;

-- Public wrappers run with the caller's grants. Only the private routines
-- cross RLS, and always scope the reader to auth.uid() and current role.
create function mushavo_internal.business_notifications(p_workspace uuid,p_read text,p_preferences jsonb,p_count boolean)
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
      on conflict(workspace_id,recipient) do update set push=excluded.push,email=excluded.email,
      decisions=excluded.decisions,digest=excluded.digest,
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


create function mushavo_internal.business_access_notices(p_read text,p_invite_push boolean,p_count boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); result jsonb;
begin
  if not exists(select from public.users where user_id=actor) then raise insufficient_privilege; end if;
  if p_count then return to_jsonb((select count(*) from mushavo_internal.business_notices
    where recipient=actor and active and read_at is null and kind in ('access','removed'))); end if;
  if p_invite_push is not null then
    insert into mushavo_internal.business_invitation_settings values(actor,p_invite_push)
      on conflict(recipient) do update set invite_push=excluded.invite_push;
  end if;
  update mushavo_internal.business_notices set read_at=now() where recipient=actor
    and kind in ('access','removed') and read_at is null and active and (p_read='all' or id::text=p_read);
  select jsonb_build_object('items',coalesce(jsonb_agg(mushavo_internal.business_notice_json(n)
    order by n.created_at desc,n.id),'[]'::jsonb),'unread',count(*) filter(where n.read_at is null),
      'invite_push',mushavo_internal.business_invite_push(actor)) into result
    from mushavo_internal.business_notices n where n.recipient=actor and n.active and n.kind in ('access','removed');
  return result;
end$$;

create function public.business_notifications(p_workspace uuid,p_read text default null,p_preferences jsonb default null)
returns jsonb language sql security invoker set search_path=''
return mushavo_internal.business_notifications(p_workspace,p_read,p_preferences,false);
create function public.business_access_notices(p_read text default null,p_invite_push boolean default null)
returns jsonb language sql security invoker set search_path=''
return mushavo_internal.business_access_notices(p_read,p_invite_push,false);
create function public.business_notice_count(p_workspace uuid)
returns integer language sql security invoker set search_path=''
return (case when p_workspace is null then mushavo_internal.business_access_notices(null,null,true)
  else mushavo_internal.business_notifications(p_workspace,null,null,true) end)::integer;

revoke all on function mushavo_internal.business_request_tasks(uuid,timestamptz),mushavo_internal.business_event(),
 mushavo_internal.refresh_business_inbox(uuid,timestamptz),mushavo_internal.refresh_business_outbox(timestamptz),
 mushavo_internal.business_outbox(timestamptz,uuid),mushavo_internal.business_visible(mushavo_internal.business_notices,text,boolean),
 mushavo_internal.business_notice_json(mushavo_internal.business_notices),
 mushavo_internal.business_notifications(uuid,text,jsonb,boolean),mushavo_internal.business_access_notices(text,boolean,boolean),
 public.business_notifications(uuid,text,jsonb),public.business_access_notices(text,boolean),public.business_notice_count(uuid)
 from public,anon,authenticated,service_role;
grant execute on function mushavo_internal.business_notifications(uuid,text,jsonb,boolean),
 mushavo_internal.business_access_notices(text,boolean,boolean),public.business_notifications(uuid,text,jsonb),
 public.business_access_notices(text,boolean),public.business_notice_count(uuid) to authenticated;
notify pgrst,'reload schema';
commit;

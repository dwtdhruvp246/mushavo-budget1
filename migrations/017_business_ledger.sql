-- Preserve established companies on upgrade. Only newly provisioned companies enter setup.
alter table public.workspaces
  add column business_setup_complete boolean not null default true,
  add column business_preferences jsonb not null default '{}';
alter table public.workspaces alter column business_setup_complete set default false;
update public.workspaces w set business_setup_complete=false where w.kind='Business'
  and not exists(select from public.bills b where b.workspace_id=w.id)
  and not exists(select from public.requests r where r.workspace_id=w.id)
  and not exists(select from public.budgets b where b.workspace_id=w.id)
  and not exists(select from public.members m where m.workspace_id=w.id);

create table public.business_setup (
  workspace_id uuid primary key references public.workspaces on delete cascade,
  step integer not null default 1 check(step between 1 and 4),
  draft jsonb not null default '{}'
);
create table public.business_income (
  id uuid primary key, workspace_id uuid not null references public.workspaces,
  title text not null check(length(trim(title)) between 1 and 160),
  party text not null check(length(trim(party)) between 1 and 160),
  amount numeric not null check(amount>0 and public.valid_currency_amount(currency,amount)),
  currency text not null, reporting_amount numeric not null check(reporting_amount>0 and public.valid_currency_amount(reporting_currency,reporting_amount)),
  reporting_currency text not null, value_date date not null, source text not null,
  category text not null, tag text, reference text, notes text, creator uuid not null references auth.users,
  created_at timestamptz not null default now(), voided_at timestamptz, voided_by uuid references auth.users, void_reason text
);
alter table public.requests add column record_type text not null default 'Spending request',
  add column value_date date, add column created_at timestamptz,
  add column category text, add column tag text, add column source text, add column reference text,
  add column notes text, add column reporting_amount numeric, add column reporting_currency text,
  add column reviewed_at timestamptz, add column reviewed_by uuid references auth.users, add column review_reason text;
alter table public.requests alter column created_at set default now();
alter table public.bills add column supplier text, add column business_reference text,
  add column business_tag text, add column reporting_amount numeric, add column reporting_currency text;
create index business_income_activity on public.business_income(workspace_id,value_date desc);
create index if not exists business_bills_workspace on public.bills(workspace_id,due_date);
create index if not exists business_payments_by_bill on public.payments(bill_id,due_date);
create index if not exists business_requests_workspace on public.requests(workspace_id,created_at desc);
alter table public.business_income enable row level security;
alter table public.business_setup enable row level security;
revoke all on public.business_income, public.business_setup from public,anon,authenticated;
grant select on public.business_income, public.business_setup to authenticated;
create policy business_income_finance on public.business_income for select to authenticated
  using (public.member_role(workspace_id) in ('Owner','Reviewer') and public.workspace_writable(workspace_id));
create policy business_setup_owner on public.business_setup for select to authenticated
  using (public.member_role(workspace_id)='Owner' and public.workspace_writable(workspace_id));

-- Existing payments and private proof paths inherit bill visibility. A contributor may inspect
-- their own approved obligation without being able to infer unrelated company totals.
create policy business_scope on public.bills as restrictive for select to authenticated using (
  not exists(select 1 from public.workspaces w where w.id=bills.workspace_id and w.kind='Business')
  or (public.workspace_writable(workspace_id) and
      (public.member_role(workspace_id) in ('Owner','Reviewer') or responsible=(select auth.uid())
       or exists(select 1 from public.requests r where r.bill_id=bills.id and r.creator=(select auth.uid()))))
);
create policy business_request_active on public.requests as restrictive for select to authenticated using(public.workspace_writable(workspace_id));
create policy business_budget_scope on public.budgets as restrictive for select to authenticated
  using(public.member_role(workspace_id) in ('Owner','Reviewer') and public.workspace_writable(workspace_id));

-- A legacy insert or settlement RPC must obey the same finance role as the company UI.
create function mushavo_internal.business_finance_writer() returns trigger language plpgsql security definer set search_path='' as $$
declare w uuid;
begin
  if tg_table_name='payments' then select workspace_id into w from public.bills where id=new.bill_id;
  else w:=new.workspace_id; end if;
  if exists(select 1 from public.workspaces where id=w and kind='Business')
    and auth.uid() is not null and (coalesce(public.member_role(w),'') not in ('Owner','Reviewer') or not public.workspace_writable(w))
    then raise exception 'Active company finance access is required.'; end if;
  return new;
end$$;
revoke all on function mushavo_internal.business_finance_writer() from public,anon,authenticated;
create trigger business_bill_writer before insert on public.bills for each row execute function mushavo_internal.business_finance_writer();
create trigger business_payment_writer before insert on public.payments for each row execute function mushavo_internal.business_finance_writer();

-- One caller-scoped operation provides the shared source rows for metrics, drilldowns, and
-- activity. RLS is applied by the invoker, and numeric columns cross JSON as exact decimals.
create function public.business_book(p_workspace uuid) returns jsonb language sql stable security invoker set search_path='' as $$
select jsonb_build_object(
 'bills',coalesce((select jsonb_agg(to_jsonb(b)||jsonb_build_object('amount',b.amount::text,'reporting_amount',b.reporting_amount::text))
   from public.bills b where b.workspace_id=w.id),'[]'::jsonb),
 'payments',coalesce((select jsonb_agg(to_jsonb(p)||jsonb_build_object('amount',p.amount::text))
   from public.payments p join public.bills b on p.bill_id=b.id where b.workspace_id=w.id),'[]'::jsonb),
 'requests',coalesce((select jsonb_agg(to_jsonb(r)||jsonb_build_object('amount',r.amount::text,'reporting_amount',r.reporting_amount::text))
   from public.requests r where r.workspace_id=w.id),'[]'::jsonb),
 'income',coalesce((select jsonb_agg(to_jsonb(i)||jsonb_build_object('amount',i.amount::text,'reporting_amount',i.reporting_amount::text))
   from public.business_income i where i.workspace_id=w.id),'[]'::jsonb),
 'budgets',coalesce((select jsonb_agg(to_jsonb(b)||jsonb_build_object('amount',b.amount::text))
   from public.budgets b where b.workspace_id=w.id),'[]'::jsonb),
 'setup',(select to_jsonb(s) from public.business_setup s where s.workspace_id=w.id)
) from public.workspaces w where w.id=p_workspace and w.kind='Business' and public.workspace_writable(w.id) and public.member_role(w.id) is not null;
$$;
revoke all on function public.business_book(uuid) from public,anon;
grant execute on function public.business_book(uuid) to authenticated;

create function public.save_business_setup(p_workspace uuid,p_step integer,p_values jsonb,p_finish boolean default false) returns void
language plpgsql security definer set search_path='' as $$
declare w public.workspaces; prefs jsonb; enabled text[]; curr text; zone text;
begin
  select * into strict w from public.workspaces where id=p_workspace and kind='Business' and owner_id=auth.uid() and public.workspace_writable(id) for update;
  if jsonb_typeof(p_values)<>'object' or octet_length(p_values::text)>24000 or p_step not between 1 and 4 then raise exception 'Check the setup fields.'; end if;
  insert into public.business_setup(workspace_id,step,draft) values(w.id,p_step,p_values)
    on conflict(workspace_id) do update set step=excluded.step,draft=business_setup.draft||excluded.draft returning draft into prefs;
  if not p_finish then return; end if;
  curr:=coalesce(prefs->>'currency',w.currency); zone:=coalesce(prefs->>'timezone','UTC');
  enabled:=array(select distinct upper(trim(x)) from unnest(string_to_array(prefs->>'enabled',',')) as codes(x) where trim(x)<>'' and upper(trim(x))<>curr);
  if length(trim(coalesce(prefs->>'name',w.name))) not between 2 and 120 or public.currency_scale(curr) is null
    or not public.valid_currency_selection(enabled) or not exists(select 1 from pg_catalog.pg_timezone_names where name=zone)
    or coalesce((prefs->>'year_start')::int,1) not between 1 and 12 or coalesce((prefs->>'period_start')::int,1) not between 1 and 28
    then raise exception 'Check company name, timezone, currencies and reporting period.'; end if;
  update public.workspaces set name=trim(coalesce(prefs->>'name',w.name)),currency=curr,additional_currencies=enabled,
     business_setup_complete=true,business_preferences=jsonb_build_object('timezone',zone,'year_start',prefs->'year_start',
       'period_start',prefs->'period_start','categories',prefs->'categories','tags',prefs->'tags') where id=w.id;
  update public.business_setup set step=1 where workspace_id=w.id;
end$$;
revoke all on function public.save_business_setup(uuid,integer,jsonb,boolean) from public,anon;
grant execute on function public.save_business_setup(uuid,integer,jsonb,boolean) to authenticated;

create table mushavo_internal.business_commands(actor uuid not null,request_id uuid not null,fingerprint bytea not null,primary key(actor,request_id));
revoke all on mushavo_internal.business_commands from public,anon,authenticated;
alter table mushavo_internal.business_commands enable row level security;

create function public.business_record(p_workspace uuid,p_id uuid,p_action text,p_values jsonb) returns void
language plpgsql security definer set search_path='' as $$
declare w public.workspaces; v_actor uuid:=auth.uid(); role_name text; finance boolean; submitted bytea;
  cc text; amt numeric; report numeric; dt date; operating_day date; typ text; source_name text; b uuid; r public.requests; target uuid; decision text;
begin
  select * into strict w from public.workspaces where id=p_workspace and kind='Business' and business_setup_complete and public.workspace_writable(id) for update;
  role_name:=public.member_role(w.id); finance:=role_name in('Owner','Reviewer');
  if v_actor is null or role_name is null or role_name='Viewer' or p_id is null or p_values is null or octet_length(p_values::text)>12000 then raise exception 'This action requires company access.'; end if;
  submitted:=sha256(convert_to(jsonb_build_array(w.id,p_action,p_values)::text,'UTF8'));
  insert into mushavo_internal.business_commands values(v_actor,p_id,submitted) on conflict do nothing;
  if not found then
    if exists(select 1 from mushavo_internal.business_commands command where command.actor=v_actor and command.request_id=p_id and command.fingerprint=submitted) then return; end if;
    raise exception 'This action identifier was already used.';
  end if;
  operating_day:=(now() at time zone coalesce(w.business_preferences->>'timezone','UTC'))::date;
  if p_action in ('Income received','Company expense','Supplier bill','Spending request','Employee claim') then
    cc:=p_values->>'currency'; amt:=(p_values->>'amount')::numeric; dt:=(p_values->>'date')::date;
    report:=case when cc=w.currency then amt else (p_values->>'reporting_amount')::numeric end;
    source_name:=p_values->>'source';
    if not coalesce(cc=any(array_prepend(w.currency,w.additional_currencies)),false) or amt is null or amt<=0
      or not public.valid_currency_amount(cc,amt) or report is null or report<=0 or not public.valid_currency_amount(w.currency,report)
      or dt is null or coalesce(length(trim(p_values->>'title')),0) not between 1 and 160
      or length(coalesce(p_values->>'notes',''))>1000 then raise exception 'Check the title, currency, amount, reporting amount, date and notes.'; end if;
    if p_action in('Income received','Company expense','Employee claim') and dt>operating_day then raise exception 'Select an actual date through today.'; end if;
    if p_action in('Income received','Employee claim') and coalesce(source_name,'') not in ('Cash','Bank transfer','Mobile money','Card','Other') then raise exception 'Choose a payment source.'; end if;
    if p_action='Income received' then
      if not finance then raise exception 'Company finance access is required.'; end if;
      insert into public.business_income(id,workspace_id,title,party,amount,currency,reporting_amount,reporting_currency,value_date,source,category,tag,reference,notes,creator)
        values(p_id,w.id,p_values->>'title',p_values->>'party',amt,cc,report,w.currency,dt,source_name,coalesce(p_values->>'category','Income'),p_values->>'tag',p_values->>'reference',p_values->>'notes',v_actor);
    elsif p_action='Supplier bill' then
      if not finance or coalesce(length(trim(p_values->>'party')),0) not between 2 and 160 then raise exception 'Choose a supplier and an authorized finance account.'; end if;
      typ:=coalesce(p_values->>'recurrence','Once-off');
      if typ not in('Once-off','Monthly','Quarterly','Yearly','Every N months') then raise exception 'Choose a valid recurrence.'; end if;
      if coalesce(p_values->>'reference','')<>'' and exists(select 1 from public.bills where workspace_id=w.id and lower(supplier)=lower(p_values->>'party') and lower(business_reference)=lower(p_values->>'reference')) and coalesce(p_values->>'duplicate','')<>'yes' then raise exception 'Possible duplicate supplier reference. Confirm to continue.'; end if;
      insert into public.bills(id,workspace_id,name,amount,currency,category,due_date,recurrence,interval_count,reminder,notes,responsible,supplier,business_reference,business_tag,reporting_amount,reporting_currency)
        values(p_id,w.id,p_values->>'title',amt,cc,coalesce(p_values->>'category','Supplier'),dt,typ,coalesce((p_values->>'interval')::int,1),coalesce((p_values->>'reminder')::int,3),coalesce(p_values->>'notes',''),v_actor,p_values->>'party',p_values->>'reference',p_values->>'tag',report,w.currency);
    else
      decision:='Pending';
      if p_action='Company expense' and p_values->>'owner_entry'='ready' and role_name='Owner' then
        decision:='Approved'; b:=p_id;
        insert into public.bills(id,workspace_id,name,amount,currency,category,due_date,recurrence,responsible,notes,reporting_amount,reporting_currency)
          values(b,w.id,p_values->>'title',amt,cc,coalesce(p_values->>'category','Expense'),dt,'Once-off',v_actor,coalesce(p_values->>'notes',''),report,w.currency);
      end if;
      insert into public.requests(id,workspace_id,creator,title,amount,currency,status,bill_id,record_type,value_date,category,tag,source,reference,notes,reporting_amount,reporting_currency,reviewed_at,reviewed_by)
        values(p_id,w.id,v_actor,p_values->>'title',amt,cc,decision,b,p_action,dt,p_values->>'category',p_values->>'tag',source_name,p_values->>'reference',p_values->>'notes',report,w.currency,
        case when b is not null then now() end, case when b is not null then v_actor end);
    end if;
    if role_name='Owner' and p_values->>'setup_draft'='yes' then
      update public.business_setup set draft=draft-'draft_title'-'draft_amount'-'draft_date'-'draft_currency'-'draft_type' where workspace_id=w.id;
    end if;
  elsif p_action='review' then
    if not finance then raise exception 'Review access is required.'; end if;
    target:=(p_values->>'record')::uuid;
    select * into strict r from public.requests where id=target and workspace_id=w.id and status='Pending' and creator<>v_actor for update;
    decision:=p_values->>'decision';
    if decision not in ('Approved','Declined') or decision is null then raise exception 'Choose a decision.'; end if;
    if decision='Declined' and coalesce(length(trim(p_values->>'reason')),0)<2 then raise exception 'Enter a reason.'; end if;
    if decision='Approved' then
      insert into public.bills(workspace_id,name,amount,currency,category,due_date,recurrence,responsible,notes,business_tag,business_reference,reporting_amount,reporting_currency)
        values(w.id,r.title,r.amount,r.currency,coalesce(r.category,'Business request'),coalesce(r.value_date,operating_day),'Once-off',r.creator,coalesce(r.notes,''),r.tag,r.reference,r.reporting_amount,r.reporting_currency) returning id into b;
    end if;
    update public.requests set status=decision,bill_id=b,reviewed_at=now(),reviewed_by=v_actor,review_reason=p_values->>'reason' where id=r.id;
  elsif p_action='settle' then
    if not finance or coalesce(p_values->>'source','') not in ('Cash','Bank transfer','Mobile money','Card','Other') then raise exception 'Finance access and a company payment source are required.'; end if;
    select id into strict b from public.bills where id=(p_values->>'bill')::uuid and workspace_id=w.id;
    perform public.record_payment(p_id,b,(p_values->>'due')::date,(p_values->>'date')::date,(p_values->>'amount')::numeric,p_values->>'source',p_values->>'reference',null,p_values->>'notes');
  elsif p_action='void' then
    if not finance or coalesce(length(trim(p_values->>'reason')),0) not between 2 and 500 then raise exception 'Finance access and a reason are required.'; end if;
    update public.business_income set voided_at=now(),voided_by=v_actor,void_reason=p_values->>'reason'
      where workspace_id=w.id and id=(p_values->>'record')::uuid and voided_at is null;
    if not found then raise exception 'This income is unavailable or already voided.'; end if;
  else raise exception 'Unknown company action.'; end if;
end$$;
revoke all on function public.business_record(uuid,uuid,text,jsonb) from public,anon;
grant execute on function public.business_record(uuid,uuid,text,jsonb) to authenticated;
-- A company invitation can precede signup. Bind existing identities immediately and capture
-- new accounts once they register so changed or reassigned email addresses cannot reveal
-- someone else's invitation history. An invitation grants no access to company ledger rows.
create function mushavo_internal.company_invite_recipient() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if not new.family_invitation and exists(select from public.workspaces where id=new.workspace_id and kind='Business') then
    new.email:=lower(trim(new.email));
    select u.id into new.recipient_id from auth.users u where lower(u.email)=new.email;
  end if;
  return new;
end$$;
revoke all on function mushavo_internal.company_invite_recipient() from public,anon,authenticated;
create trigger company_recipient before insert on public.invites for each row execute function mushavo_internal.company_invite_recipient();
update public.invites i set recipient_id=u.id from auth.users u where not i.family_invitation and i.recipient_id is null
  and i.status='Pending' and lower(i.email)=lower(u.email);
create index company_pending_invites on public.invites(lower(email)) where not family_invitation and status='Pending';
create function mushavo_internal.bind_company_invites() returns trigger language plpgsql security definer set search_path='' as $$
begin
  update public.invites set recipient_id=new.id where recipient_id is null and status='Pending' and not family_invitation
    and lower(email)=lower(new.email);
  return new;
end$$;
revoke all on function mushavo_internal.bind_company_invites() from public,anon,authenticated;
create trigger bind_company_invitations after insert or update of email on auth.users for each row execute function mushavo_internal.bind_company_invites();
-- The email can subsequently belong to a different person.
create function mushavo_internal.retire_company_invites() returns trigger language plpgsql security definer set search_path='' as $$
begin
  update public.invites set status='Cancelled' where recipient_id=old.id and not family_invitation and status='Pending';
  return old;
end$$;
revoke all on function mushavo_internal.retire_company_invites() from public,anon,authenticated;
create trigger retire_company_invitations before delete on auth.users for each row execute function mushavo_internal.retire_company_invites();
drop policy invited on public.invites;
create policy invited on public.invites for select to authenticated using(
  (public.member_role(workspace_id)='Owner' or recipient_id=(select auth.uid())) and exists(select from public.users where user_id=auth.uid())
);
create or replace function public.family_notifications() returns jsonb language sql stable security definer set search_path='' as $$
  with notices as (
    select value as notice from jsonb_array_elements(mushavo_internal.family_invitations(null,true))
    union all
    select jsonb_build_object('id',i.id,'workspace_id',w.id,'workspace_name',w.name,'kind','Business','email',i.email,'role',i.role,
      'incoming',true,'status',i.status,'created_at',i.created_at,'can_cancel',false,
      'can_accept',mushavo_internal.workspace_writable(w.id) and mushavo_internal.used_workspace_seats(w.id)<=
        least(mushavo_internal.effective_workspace_seats(w.id),coalesce(w.next_seats,100)))
    from public.invites i join public.workspaces w on w.id=i.workspace_id
    where w.kind='Business' and i.status='Pending' and (i.recipient_id=auth.uid() or (i.recipient_id is null and lower(i.email)=
      (select lower(u.email) from auth.users u where u.id=auth.uid()))) and exists(select from public.users where user_id=auth.uid())
  ) select coalesce(jsonb_agg(notice order by notice->>'created_at' desc nulls last,notice->>'id' desc),'[]'::jsonb) from notices;
$$;

create function public.company_member_role(p_workspace uuid,p_member uuid,p_role text) returns void
language plpgsql security definer set search_path='' as $$
begin
  perform from public.workspaces where id=p_workspace and kind='Business' and owner_id=auth.uid()
    and owner_id<>p_member and public.workspace_writable(id) for update;
  if not found or p_role is null or p_role not in ('Member','Reviewer','Viewer') then raise exception 'Active company owner access and an eligible role are required.'; end if;
  update public.members set role=p_role where workspace_id=p_workspace and user_id=p_member;
  if not found then raise exception 'This person is no longer a member.'; end if;
end$$;
revoke all on function public.company_member_role(uuid,uuid,text) from public,anon;
grant execute on function public.company_member_role(uuid,uuid,text) to authenticated;
notify pgrst,'reload schema';

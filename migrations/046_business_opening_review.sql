-- A saved plan has no cash effect. The owner reviews the exact version which
-- will become the company's opening book, including any intervening activity.
create table mushavo_internal.business_opening_drafts (
  workspace_id uuid primary key references public.workspaces(id) on delete cascade,
  version uuid not null, draft jsonb not null, saved_by uuid not null references auth.users,
  saved_at timestamptz not null default clock_timestamp()
);
alter table mushavo_internal.business_opening_drafts enable row level security;
revoke all on mushavo_internal.business_opening_drafts from public,anon,authenticated,service_role;

alter function public.business_account_book(uuid) set schema mushavo_internal;
revoke all on function mushavo_internal.business_account_book(uuid) from public,anon,authenticated,service_role;
create function public.business_account_book(p_workspace uuid)
returns jsonb language sql stable security definer set search_path='' as $$
  select mushavo_internal.business_account_book(p_workspace) ||
    case when public.business_read_role(p_workspace)='Owner' then
      jsonb_build_object('opening_draft',(select draft||jsonb_build_object('version',version)
        from mushavo_internal.business_opening_drafts where workspace_id=p_workspace))
    else '{}'::jsonb end
$$;
revoke all on function public.business_account_book(uuid) from public,anon,service_role;
grant execute on function public.business_account_book(uuid) to authenticated;

-- Retain the existing account rules after activation. An older client must
-- never activate a workspace by posting a single account.
alter function public.business_account_action(uuid,uuid,text,jsonb) set schema mushavo_internal;
revoke all on function mushavo_internal.business_account_action(uuid,uuid,text,jsonb) from public,anon,authenticated,service_role;
create function public.business_account_action(p_workspace uuid,p_id uuid,p_action text,p_values jsonb)
returns void language plpgsql security definer set search_path='' as $$
begin
  if p_action='create' then
    perform 1 from public.workspaces w where w.id=p_workspace and w.kind='Business'
      and w.owner_id=auth.uid() and public.workspace_writable(w.id) for update;
    if not found then raise exception 'The company Owner must make this change.'; end if;
    if not exists(select from mushavo_internal.business_accounts a where a.workspace_id=p_workspace) then
      raise exception 'Refresh and review all opening balances before starting account tracking.';
    end if;
  end if;
  perform mushavo_internal.business_account_action(p_workspace,p_id,p_action,p_values);
end$$;
revoke all on function public.business_account_action(uuid,uuid,text,jsonb) from public,anon,service_role;
grant execute on function public.business_account_action(uuid,uuid,text,jsonb) to authenticated;

-- Resolve authoritative dates, amounts, names and recorders from the ledger.
-- Never copy a client-provided balance into history or re-record a payment.
create function mushavo_internal.business_opening_sources(company uuid, start_day date)
returns table(kind text,source_id uuid,currency text,amount numeric,value_date date,
  label text,reference text,actor uuid,actor_name text)
language sql stable security invoker set search_path='' as $$
  select 'income',i.id,i.currency,i.amount,i.value_date,i.title,i.reference,i.creator,r.name
  from public.business_income i left join public.roster(company) r on r.id=i.creator
  where i.workspace_id=company and i.voided_at is null and i.value_date>=start_day
  union all
  select 'payment',p.id,b.currency,-p.amount,p.paid_date,b.name,p.reference,p.recorder,p.recorder_name
  from public.payments p join public.bills b on b.id=p.bill_id
  where b.workspace_id=company and p.voided_at is null and p.paid_date>=start_day
$$;
revoke all on function mushavo_internal.business_opening_sources(uuid,date) from public,anon,authenticated,service_role;

create function public.business_opening_action(p_workspace uuid,p_id uuid,p_action text,p_values jsonb)
returns void language plpgsql security definer set search_path='' as $$
declare
  w public.workspaces; who uuid:=auth.uid(); saved mushavo_internal.business_opening_drafts;
  plan jsonb; a jsonb; start_day date; today_local date; amt numeric; digest bytea;
  opening boolean:=p_action='activate'; assigned integer; posted integer;
begin
  select * into w from public.workspaces where id=p_workspace and kind='Business' and owner_id=who
    and business_setup_complete and public.member_role(id)='Owner' and public.workspace_writable(id) for update;
  if not found then raise exception 'Only the active company Owner can set up tracking.'; end if;
  if p_id is null or p_action is null or p_action not in ('save','activate','discard')
     or jsonb_typeof(p_values) is distinct from 'object' then raise exception 'Invalid opening request.'; end if;
  digest:=sha256(convert_to(jsonb_build_array('opening',w.id,p_action,p_values)::text,'UTF8'));
  insert into mushavo_internal.business_commands(actor,request_id,fingerprint)
    values(who,p_id,digest) on conflict do nothing;
  if not found then
    if exists(select from mushavo_internal.business_commands c where c.actor=who and c.request_id=p_id and c.fingerprint=digest)
      then return; end if;
    raise exception 'This action identifier was already used.';
  end if;
  if exists(select from mushavo_internal.business_accounts where workspace_id=w.id) then
    raise exception 'Account tracking has started. Refresh to see the active accounts.'; end if;
  select * into saved from mushavo_internal.business_opening_drafts where workspace_id=w.id;
  if (p_values->>'version')::uuid is distinct from saved.version or (p_action<>'save' and saved.version is null) then
    raise exception 'This draft has changed. Refresh and review the latest opening balances.'; end if;
  if p_action='discard' then
    delete from mushavo_internal.business_opening_drafts where workspace_id=w.id;
    return;
  end if;
  if opening and (p_values->'confirmed' is distinct from 'true'::jsonb or p_values- 'confirmed' - 'version'<>'{}'::jsonb) then
    raise exception 'Confirm the reviewed draft before starting account tracking.'; end if;
  plan:=case when opening then saved.draft else p_values-'version' end;
  if jsonb_typeof(plan->'accounts') is distinct from 'array' or jsonb_typeof(plan->'assignments') is distinct from 'array'
      or coalesce(plan->>'date','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      or plan - 'accounts' - 'assignments' - 'date'<>'{}'::jsonb then
    raise exception 'Check the start date, accounts and assignments.'; end if;
  start_day:=(plan->>'date')::date;
  today_local:=(now() at time zone coalesce(w.business_preferences->>'timezone','UTC'))::date;
  if start_day>today_local then raise exception 'Choose a start date through today.'; end if;
  if opening and jsonb_array_length(plan->'accounts')=0 then raise exception 'Add at least one account.'; end if;
  for a in select value from jsonb_array_elements(plan->'accounts') loop
    if jsonb_typeof(a) is distinct from 'object' or (a->>'id')::uuid is null
      or jsonb_typeof(a->'name') is distinct from 'string' or jsonb_typeof(a->'kind') is distinct from 'string'
      or jsonb_typeof(a->'verified') not in ('boolean','null')
      or jsonb_typeof(a->'reference') not in ('string','null')
      or jsonb_typeof(a->'department') not in ('string','null')
      or jsonb_typeof(a->'opening') not in ('string','null')
      or coalesce(length(btrim(a->>'name',E' \n\r\t')),0) not between 1 and 80
      or coalesce(length(btrim(a->>'kind',E' \n\r\t')),0) not between 1 and 60
      or length(a->>'department')>80 or length(a->>'reference')>160
      or public.currency_scale(a->>'currency') is null
      or (opening and not coalesce((a->>'currency')=any(array_prepend(w.currency,w.additional_currencies)),false))
      then raise exception 'Check each account name, type and enabled currency.'; end if;
    if opening and (a->'verified' is distinct from 'true'::jsonb or nullif(btrim(a->>'reference',E' \n\r\t'),'') is null
      or nullif(a->>'opening','') is null) then
      raise exception 'Verify each opening balance and enter its statement or count reference.'; end if;
    if nullif(a->>'opening','') is not null then
      if (a->>'opening') !~ '^[0-9]+([.][0-9]+)?$' then raise exception 'Enter a valid opening balance.'; end if;
      amt:=(a->>'opening')::numeric;
      if not public.valid_currency_amount(a->>'currency',amt) then
        raise exception 'Check the amount and decimal places for %.',a->>'currency'; end if;
    end if;
  end loop;
  if exists(select from jsonb_array_elements(plan->'accounts') x group by lower(btrim(x->>'name',E' \n\r\t')) having count(*)>1)
    or exists(select from jsonb_array_elements(plan->'accounts') x group by (x->>'id')::uuid having count(*)>1) then
      raise exception 'Give each opening account a unique name and identifier.'; end if;
  assigned:=jsonb_array_length(plan->'assignments');
  if exists(select from jsonb_array_elements(plan->'assignments') x
      where jsonb_typeof(x)<>'object' or coalesce(x->>'date','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
        or jsonb_typeof(x->'amount') is distinct from 'string'
        or (x->>'amount') !~ '^[0-9]+([.][0-9]+)?$') then
    raise exception 'Use the original transaction date and exact amount for each assignment.'; end if;
  if exists(select from jsonb_array_elements(plan->'assignments') x group by x->>'kind',(x->>'source_id')::uuid having count(*)>1)
    then raise exception 'Assign each transaction only once.'; end if;

  -- While the workspace is locked, match every selected source to its actual
  -- company, date, amount, currency and one proposed account. Unassigned rows
  -- can remain in a draft. Activation must cover the entire set exactly once.
  if assigned<>(select count(*) from jsonb_to_recordset(plan->'assignments')
      as x(kind text,source_id uuid,account uuid,date date,amount numeric,currency text)
    join mushavo_internal.business_opening_sources(w.id,start_day) s on (s.kind,s.source_id)=(x.kind,x.source_id)
    join jsonb_to_recordset(plan->'accounts') as d(id uuid,currency text) on d.id=x.account
    where d.currency=s.currency and s.currency=x.currency and s.value_date=x.date
      and s.value_date<=today_local and abs(s.amount)=x.amount)
    or (opening and assigned<>(select count(*) from mushavo_internal.business_opening_sources(w.id,start_day))) then
      raise exception 'Review assignments again. Refresh to include current receipts and payments in their original currency.';
  end if;
  if not opening then
    insert into mushavo_internal.business_opening_drafts(workspace_id,version,draft,saved_by) values(w.id,p_id,plan,who)
    on conflict(workspace_id) do update set version=excluded.version,draft=excluded.draft,saved_by=excluded.saved_by,saved_at=clock_timestamp();
    return;
  end if;

  insert into mushavo_internal.business_accounts(id,workspace_id,name,kind,department,currency,opening,opening_date,reference,created_by)
  select (x->>'id')::uuid,w.id,btrim(x->>'name',E' \n\r\t'),btrim(x->>'kind',E' \n\r\t'),nullif(btrim(x->>'department'),''),
    x->>'currency',(x->>'opening')::numeric,start_day,btrim(x->>'reference',E' \n\r\t'),who
    from jsonb_array_elements(plan->'accounts') x;
  insert into mushavo_internal.business_entries(workspace_id,account_id,currency,kind,amount,value_date,label,reference,source_id,actor,actor_name)
  select w.id,x.account,s.currency,s.kind,s.amount,s.value_date,s.label,s.reference,s.source_id,s.actor,s.actor_name
    from jsonb_to_recordset(plan->'assignments') as x(kind text,source_id uuid,account uuid)
    join mushavo_internal.business_opening_sources(w.id,start_day) s on (s.kind,s.source_id)=(x.kind,x.source_id);
  get diagnostics posted=row_count;
  if posted<>assigned then raise exception 'The ledger changed. Refresh and check the opening again.'; end if;
  perform mushavo_internal.check_company_balance(b.id) from mushavo_internal.business_accounts b where b.workspace_id=w.id;
  delete from mushavo_internal.business_opening_drafts where workspace_id=w.id;
end$$;
revoke all on function public.business_opening_action(uuid,uuid,text,jsonb) from public,anon,service_role;
grant execute on function public.business_opening_action(uuid,uuid,text,jsonb) to authenticated;

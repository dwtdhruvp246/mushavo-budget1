-- Company accounts are private to Business. The first opening activates account
-- selection for new receipts and disbursements in this workspace only.
create table mushavo_internal.business_accounts (
  id uuid primary key, workspace_id uuid not null references public.workspaces,
  name text not null check(length(name) between 1 and 80),
  kind text not null check(length(kind) between 1 and 60),
  department text check(length(department)<=80), currency text not null,
  opening numeric not null check(opening>=0 and public.valid_currency_amount(currency,opening)),
  opening_date date not null check(isfinite(opening_date)), reference text check(length(reference)<=160),
  created_at timestamptz not null default clock_timestamp(), created_by uuid not null references auth.users,
  archived boolean not null default false, archived_at timestamptz, archived_by uuid references auth.users,
  unique(workspace_id,id,currency)
);
create unique index business_account_name on mushavo_internal.business_accounts(workspace_id, lower(name)) where not archived;

create table mushavo_internal.business_entries (
  id uuid primary key default gen_random_uuid(), workspace_id uuid not null, account_id uuid not null,
  currency text not null, value_date date not null check(isfinite(value_date)),
  amount numeric not null check(amount<>0 and public.valid_currency_amount(currency,amount)),
  kind text not null check(kind in ('income','payment','transfer','fee','contribution','drawing','loan_in','loan_out')),
  source_id uuid, transfer_id uuid, reference text, label text not null, notes text,
  reporting_currency text, reporting_amount numeric,
  created_at timestamptz not null default clock_timestamp(), actor uuid not null references auth.users, actor_name text,
  reversed_at timestamptz, reversed_by uuid references auth.users, reason text,
  foreign key(workspace_id,account_id,currency) references mushavo_internal.business_accounts(workspace_id,id,currency),
  check ((kind in ('income','payment'))=(source_id is not null)),
  check ((kind in ('transfer','fee'))=(transfer_id is not null)),
  check ((reversed_at is null)=(reversed_by is null) and (reversed_at is null)=(reason is null))
);
create unique index business_entry_source on mushavo_internal.business_entries(kind,source_id) where source_id is not null;
create unique index business_transfer_legs on mushavo_internal.business_entries(transfer_id,kind,(amount<0)) where transfer_id is not null;
create index business_entry_dates on mushavo_internal.business_entries(account_id,value_date);
create index business_entry_workspace on mushavo_internal.business_entries(workspace_id,created_at);

create table mushavo_internal.business_checks (
  id uuid primary key, account_id uuid not null references mushavo_internal.business_accounts,
  as_of date not null, expected numeric not null, actual numeric not null,
  notes text, status text not null check(status in ('draft','closed','reopened')),
  actor uuid not null references auth.users, actor_name text, created_at timestamptz not null default clock_timestamp(),
  reopened_at timestamptz, reopened_by uuid references auth.users, reason text,
  check(status<>'closed' or expected=actual)
);
create index business_checks_dates on mushavo_internal.business_checks(account_id,as_of desc);
create table mushavo_internal.business_opening_history (
  id uuid primary key, account_id uuid not null references mushavo_internal.business_accounts,
  previous numeric not null, corrected numeric not null, reason text not null,
  actor uuid not null references auth.users, actor_name text, created_at timestamptz not null default clock_timestamp()
);
alter table mushavo_internal.business_accounts enable row level security;
alter table mushavo_internal.business_entries enable row level security;
alter table mushavo_internal.business_checks enable row level security;
alter table mushavo_internal.business_opening_history enable row level security;
revoke all on mushavo_internal.business_accounts, mushavo_internal.business_entries,
  mushavo_internal.business_checks, mushavo_internal.business_opening_history from public, anon, authenticated, service_role;

-- Every writer locks the company first, matching business_record. Check the
-- closing balance of every affected day, including later days after a backdate.
create function mushavo_internal.check_company_balance(p_account uuid)
returns void language plpgsql security invoker set search_path='' as $$
declare initial numeric; cc text;
begin
  select opening,currency into strict initial,cc from mushavo_internal.business_accounts where id=p_account;
  if exists(select from (
    select initial+sum(sum(amount)) over(order by value_date) as balance
    from mushavo_internal.business_entries where account_id=p_account and reversed_at is null group by value_date
  ) daily where balance<0 or not public.valid_currency_amount(cc,balance)) then
    raise exception 'Check the recorded balance. This change would leave insufficient funds or exceed the account limit.';
  end if;
end$$;
revoke all on function mushavo_internal.check_company_balance(uuid) from public,anon,authenticated,service_role;

create function mushavo_internal.ensure_company_date(p_account uuid,p_date date,p_today date)
returns void language plpgsql security invoker set search_path='' as $$
begin
  if p_date is null or p_date>p_today or not exists(select from mushavo_internal.business_accounts
    where id=p_account and not archived and opening_date<=p_date) then
    raise exception 'Choose an active account and a date between opening and today.'; end if;
  if exists(select from mushavo_internal.business_checks where account_id=p_account and status='closed' and as_of>=p_date)
    then raise exception 'This date is reconciled. Ask the Owner to reopen the period before changing it.'; end if;
end$$;
revoke all on function mushavo_internal.ensure_company_date(uuid,date,date) from public,anon,authenticated,service_role;

-- Keep the account identifiers out of requests, bills and payments, which can
-- also be visible to employees. Only the company finance roles see this book.
create function public.business_account_book(p_workspace uuid)
returns jsonb language sql stable security definer set search_path='' as $$
select jsonb_build_object(
  'accounts',coalesce((select jsonb_agg(to_jsonb(a)||jsonb_build_object('opening',a.opening::text,
      'balance',(a.opening+coalesce((select sum(e.amount) from mushavo_internal.business_entries e
        where e.account_id=a.id and e.reversed_at is null),0))::text) order by a.archived,lower(a.name),a.id)
    from mushavo_internal.business_accounts a where a.workspace_id=p_workspace),'[]'::jsonb),
  'entries',coalesce((select jsonb_agg(to_jsonb(e)||jsonb_build_object('amount',e.amount::text,
    'reporting_amount',e.reporting_amount::text) order by e.value_date desc,e.created_at desc,e.id)
    from mushavo_internal.business_entries e where e.workspace_id=p_workspace),'[]'::jsonb),
  'checks',coalesce((select jsonb_agg(to_jsonb(c)||jsonb_build_object('expected',c.expected::text,'actual',c.actual::text)
    order by c.as_of desc,c.created_at desc) from mushavo_internal.business_checks c
    join mushavo_internal.business_accounts a on a.id=c.account_id where a.workspace_id=p_workspace),'[]'::jsonb),
  'corrections',coalesce((select jsonb_agg(to_jsonb(h)||jsonb_build_object('previous',h.previous::text,'corrected',h.corrected::text)
    order by h.created_at desc) from mushavo_internal.business_opening_history h
    join mushavo_internal.business_accounts a on a.id=h.account_id where a.workspace_id=p_workspace),'[]'::jsonb)
) where public.business_read_role(p_workspace) in ('Owner','Reviewer')
$$;
revoke all on function public.business_account_book(uuid) from public,anon,service_role;
grant execute on function public.business_account_book(uuid) to authenticated;

create or replace function public.business_book(p_workspace uuid) returns jsonb language sql stable security invoker set search_path='' as $$
select jsonb_build_object(
 'cashbook',public.business_account_book(w.id),
 'read_role',public.business_read_role(w.id),'read_only',not public.workspace_writable(w.id),
 'bills',coalesce((select jsonb_agg(to_jsonb(b)||jsonb_build_object('amount',b.amount::text,'reporting_amount',b.reporting_amount::text))
   from public.bills b where b.workspace_id=w.id),'[]'::jsonb),
 'payments',coalesce((select jsonb_agg(to_jsonb(p)||jsonb_build_object('amount',p.amount::text))
   from public.payments p join public.bills b on p.bill_id=b.id where b.workspace_id=w.id and p.voided_at is null),'[]'::jsonb),
 'reversed_payments',coalesce((select jsonb_agg(to_jsonb(p)||jsonb_build_object('amount',p.amount::text))
   from public.payments p join public.bills b on p.bill_id=b.id where b.workspace_id=w.id and p.voided_at is not null),'[]'::jsonb),
 'requests',coalesce((select jsonb_agg(to_jsonb(r)||jsonb_build_object('amount',r.amount::text,'reporting_amount',r.reporting_amount::text)
   -- Only legacy claims without snapshots require the current workspace roster.
   ||case when r.record_type='Employee claim' then jsonb_build_object(
     'claimant_name',coalesce(r.claimant_name,(select nullif(btrim(name),'') from public.roster(w.id) where id=r.creator)),
     'reviewer_name',case when r.reviewed_by is not null then coalesce(r.reviewer_name,
       (select nullif(btrim(name),'') from public.roster(w.id) where id=r.reviewed_by)) end) else '{}'::jsonb end)
   from public.requests r where r.workspace_id=w.id),'[]'::jsonb),
 'income',coalesce((select jsonb_agg(to_jsonb(i)||jsonb_build_object('amount',i.amount::text,'reporting_amount',i.reporting_amount::text))
   from public.business_income i where i.workspace_id=w.id),'[]'::jsonb),
 'budgets',coalesce((select jsonb_agg(to_jsonb(b)||jsonb_build_object('amount',b.amount::text))
   from public.budgets b where b.workspace_id=w.id),'[]'::jsonb),
 'setup',(select to_jsonb(s) from public.business_setup s where s.workspace_id=w.id)
) from public.workspaces w where w.id=p_workspace and w.kind='Business' and public.business_read_role(w.id) is not null;
$$;
revoke all on function public.business_book(uuid) from public,anon;
grant execute on function public.business_book(uuid) to authenticated;

create function public.business_account_action(p_workspace uuid,p_id uuid,p_action text,p_values jsonb)
returns void language plpgsql security definer set search_path='' as $$
declare
  w public.workspaces; a mushavo_internal.business_accounts; dest mushavo_internal.business_accounts;
  entry mushavo_internal.business_entries; cmd_hash bytea; who uuid:=auth.uid(); who_name text; access_role text;
  dt date; today_local date; first_open date; last_post date; cc text; nm text; typ text;
  amt numeric; fee numeric; report_fee numeric; expected numeric; actual numeric; ref text; note text; why text;
  closing boolean:=coalesce(p_values->>'close'='yes',false); xfer uuid;
begin
  select * into w from public.workspaces where id=p_workspace and kind='Business'
    and business_setup_complete and public.workspace_writable(id) for update;
  if not found then raise exception 'Company accounts are unavailable.'; end if;
  access_role:=public.member_role(w.id);
  if who is null or coalesce(access_role,'') not in ('Owner','Reviewer') or p_id is null
    or p_action is null or jsonb_typeof(p_values) is distinct from 'object' or octet_length(p_values::text)>8000
    then raise exception 'An active company finance role is required.'; end if;
  if access_role<>'Owner' and (p_action not in ('transfer','reverse','check') or closing)
    then raise exception 'The company Owner must make this change.'; end if;
  cmd_hash:=sha256(convert_to(jsonb_build_array('accounts',w.id,p_action,p_values)::text,'UTF8'));
  insert into mushavo_internal.business_commands(actor,request_id,fingerprint) values(who,p_id,cmd_hash) on conflict do nothing;
  if not found then
    if exists(select from mushavo_internal.business_commands c where c.actor=who and c.request_id=p_id and c.fingerprint=cmd_hash)
      then return; end if;
    raise exception 'This action identifier was already used.';
  end if;
  today_local:=(now() at time zone coalesce(w.business_preferences->>'timezone','UTC'))::date;
  select name into who_name from public.roster(w.id) where id=who;
  ref:=nullif(btrim(p_values->>'reference',E' \r\n\t'),'');
  note:=nullif(btrim(p_values->>'notes',E' \r\n\t'),'');
  why:=nullif(btrim(p_values->>'reason',E' \r\n\t'),'');
  if length(ref)>160 or length(note)>500 or length(why)>500
    then raise exception 'Use a reference up to 160 characters and notes up to 500.'; end if;
  if p_action in ('correct_opening','reverse','reverse_funds','reopen') and coalesce(length(why),0)<2
    then raise exception 'Enter the reason for this correction.'; end if;
  if p_action='create' then
    typ:=btrim(p_values->>'kind',E' \t\r\n'); nm:=btrim(p_values->>'name',E' \t\r\n');
    cc:=p_values->>'currency'; amt:=(p_values->>'opening')::numeric; dt:=(p_values->>'opening_date')::date;
    if coalesce(length(nm),0) not between 1 and 80 or coalesce(length(typ),0) not between 1 and 60
      or length(p_values->>'department')>80 or dt is null or not isfinite(dt) or dt>today_local
      or not coalesce(cc=any(array_prepend(w.currency,w.additional_currencies)),false)
      or amt<0 or not public.valid_currency_amount(cc,amt)
      then raise exception 'Check the account name, type, currency, opening balance and start date.'; end if;
    if exists(select from mushavo_internal.business_accounts b where b.workspace_id=w.id and not b.archived and lower(b.name)=lower(nm))
      then raise exception 'An active account already has this name.'; end if;
    select min(opening_date) into first_open from mushavo_internal.business_accounts where workspace_id=w.id;
    if first_open is null then
      select greatest((select max(value_date) from public.business_income where workspace_id=w.id and voided_at is null),
        (select max(p.paid_date) from public.payments p join public.bills b on b.id=p.bill_id
          where b.workspace_id=w.id and p.voided_at is null)) into last_post;
      if dt<=last_post then
        raise exception 'Use a start date after %. Include earlier receipts and payments in the opening balance.',last_post; end if;
    elsif dt<first_open then raise exception 'Account tracking started on %. Choose that date or later.',first_open;
    end if;
    insert into mushavo_internal.business_accounts(id,workspace_id,name,kind,department,currency,opening,opening_date,reference,created_by)
      values(p_id,w.id,nm,typ,nullif(trim(p_values->>'department'),''),cc,amt,dt,ref,who);
    return;
  end if;

  if p_action in ('reverse','reverse_funds') then
    if p_action='reverse' then
      xfer:=(p_values->>'transfer')::uuid;
      select * into entry from mushavo_internal.business_entries e where e.workspace_id=w.id
        and e.kind='transfer' and e.transfer_id=xfer and e.amount<0 and e.reversed_at is null;
    else
      select * into entry from mushavo_internal.business_entries e where e.workspace_id=w.id and e.id=(p_values->>'entry')::uuid
        and e.kind in ('contribution','drawing','loan_in','loan_out') and e.reversed_at is null;
    end if;
    if not found then raise exception 'This movement is unavailable or already reversed.'; end if;
    dt:=entry.value_date;
    perform mushavo_internal.ensure_company_date(entry.account_id,dt,today_local);
    if p_action='reverse' then
      select b.* into strict dest from mushavo_internal.business_entries e
        join mushavo_internal.business_accounts b on b.id=e.account_id
        where e.workspace_id=w.id and e.transfer_id=xfer and e.kind='transfer' and e.amount=-entry.amount and e.reversed_at is null;
      perform mushavo_internal.ensure_company_date(dest.id,dt,today_local);
    end if;
    update mushavo_internal.business_entries e set reversed_at=now(), reversed_by=who, reason=why
      where e.workspace_id=w.id and e.reversed_at is null and (e.id=entry.id or
        (e.transfer_id=xfer and (e.kind='transfer' or (e.kind='fee' and p_values->>'reverse_fee'='yes'))));
    perform mushavo_internal.check_company_balance(entry.account_id);
    if dest.id is not null then perform mushavo_internal.check_company_balance(dest.id); end if;
    return;
  end if;

  select * into a from mushavo_internal.business_accounts b where b.id=(p_values->>'account')::uuid
    and b.workspace_id=w.id and not b.archived;
  if not found then raise exception 'Choose an active account in this company.'; end if;
  dt:=(p_values->>'date')::date;
  if p_action='archive' then
    if a.opening+coalesce((select sum(e.amount) from mushavo_internal.business_entries e
       where account_id=a.id and reversed_at is null),0)<>0 or exists(
      select from mushavo_internal.business_checks c where c.account_id=a.id and c.status<>'closed'
        and not exists(select from mushavo_internal.business_checks d where d.account_id=a.id and d.status='closed' and d.as_of>=c.as_of))
      then raise exception 'Clear the balance and finish outstanding reconciliations before archiving.'; end if;
    update mushavo_internal.business_accounts set archived=true,archived_by=who,archived_at=now() where id=a.id;
  elsif p_action='correct_opening' then
    perform mushavo_internal.ensure_company_date(a.id,a.opening_date,today_local);
    amt:=(p_values->>'opening')::numeric;
    if not public.valid_currency_amount(a.currency,amt) or amt<0 or amt=a.opening then raise exception 'Enter a different valid opening balance.'; end if;
    insert into mushavo_internal.business_opening_history(id,account_id,previous,corrected,reason,actor,actor_name)
      values(p_id,a.id,a.opening,amt,why,who,who_name);
    update mushavo_internal.business_accounts set opening=amt where id=a.id;
    perform mushavo_internal.check_company_balance(a.id);
  elsif p_action='reopen' then
    if not exists(select from mushavo_internal.business_checks where account_id=a.id and as_of=dt and status='closed')
      then raise exception 'Choose a signed-off date.'; end if;
    update mushavo_internal.business_checks set status='reopened',reopened_at=now(),reopened_by=who,reason=why
      where account_id=a.id and as_of>=dt and status='closed';
  elsif p_action='check' then
    perform mushavo_internal.ensure_company_date(a.id,dt,today_local);
    actual:=(p_values->>'actual')::numeric;
    select a.opening+coalesce(sum(e.amount),0) into expected from mushavo_internal.business_entries e
      where e.account_id=a.id and e.reversed_at is null and value_date<=dt;
    if not public.valid_currency_amount(a.currency,actual) or actual<0 then raise exception 'Enter the amount on the statement or cash count.'; end if;
    if closing and expected<>actual then raise exception 'Resolve the difference before signing off.'; end if;
    if (closing or expected<>actual) and note is null then raise exception 'Enter an evidence reference or explain the difference.'; end if;
    insert into mushavo_internal.business_checks(id,account_id,as_of,expected,actual,notes,status,actor,actor_name)
      values(p_id,a.id,dt,expected,actual,note,case when closing then 'closed' else 'draft' end,who,who_name);
  elsif p_action in ('funds','transfer') then
    perform mushavo_internal.ensure_company_date(a.id,dt,today_local);
    amt:=(p_values->>'amount')::numeric;
    if not public.valid_currency_amount(a.currency,amt) or amt<=0 or ref is null then raise exception 'Enter a positive amount and a unique reference.'; end if;
    if exists(select from mushavo_internal.business_entries e where e.account_id=a.id and e.reversed_at is null
      and e.value_date=dt and e.kind in ('transfer','contribution','drawing','loan_in','loan_out')
      and lower(regexp_replace(e.reference,'[[:space:]]+','','g'))=lower(regexp_replace(ref,'[[:space:]]+','','g')))
      then raise exception 'This account already has a movement on this date with this reference.'; end if;
    if p_action='funds' then
      typ:=p_values->>'kind';
      if note is null then raise exception 'Enter a reason for the movement.'; end if;
      if typ is null or typ not in ('contribution','drawing','loan_in','loan_out') then raise exception 'Choose the type of movement.'; end if;
      insert into mushavo_internal.business_entries(id,workspace_id,account_id,currency,kind,amount,value_date,label,reference,notes,actor,actor_name)
        values(p_id,w.id,a.id,a.currency,typ,case when typ in ('drawing','loan_out') then -amt else amt end,dt,
          case typ when 'contribution' then 'Owner contribution' when 'drawing' then 'Owner drawing' when 'loan_in' then 'Loan received'
            else 'Loan principal paid' end,ref,note,who,who_name);
    else
      select * into dest from mushavo_internal.business_accounts where id=(p_values->>'to')::uuid and not archived
        and workspace_id=w.id and currency=a.currency and id<>a.id;
      if not found then raise exception 'Choose a different company account in the same currency.'; end if;
      perform mushavo_internal.ensure_company_date(dest.id,dt,today_local);
      fee:=coalesce(nullif(p_values->>'fee','')::numeric,0);
      if not public.valid_currency_amount(a.currency,fee) or fee<0 then raise exception 'Enter a valid transfer fee.'; end if;
      insert into mushavo_internal.business_entries(workspace_id,account_id,currency,kind,amount,value_date,label,reference,notes,transfer_id,actor,actor_name)
        values(w.id,a.id,a.currency,'transfer',-amt,dt,'To '||dest.name,ref,note,p_id,who,who_name),
              (w.id,dest.id,a.currency,'transfer',amt,dt,'From '||a.name,ref,note,p_id,who,who_name);
      if fee>0 then
        report_fee:=case when a.currency=w.currency then fee else nullif(p_values->>'reporting_fee','')::numeric end;
        if not public.valid_currency_amount(w.currency,report_fee) or report_fee<=0 then raise exception 'Enter the fee in the reporting currency.'; end if;
        insert into mushavo_internal.business_entries(workspace_id,account_id,currency,kind,amount,value_date,label,reference,notes,
          transfer_id,actor,actor_name,reporting_currency,reporting_amount)
          values(w.id,a.id,a.currency,'fee',-fee,dt,'Transfer fee',ref,note,p_id,who,who_name,w.currency,-report_fee);
      end if;
      perform mushavo_internal.check_company_balance(dest.id);
    end if;
    perform mushavo_internal.check_company_balance(a.id);
  else raise exception 'Unknown account action.'; end if;
end$$;
revoke all on function public.business_account_action(uuid,uuid,text,jsonb) from public,anon,service_role;
grant execute on function public.business_account_action(uuid,uuid,text,jsonb) to authenticated;

-- Keep all original purchasing, approval, rounding and duplicate protections.
-- The private command and the linked cash movement commit in one transaction.
alter function public.business_record(uuid,uuid,text,jsonb) set schema mushavo_internal;
revoke all on function mushavo_internal.business_record(uuid,uuid,text,jsonb) from public,anon,authenticated,service_role;

create function public.business_record(p_workspace uuid,p_id uuid,p_action text,p_values jsonb) returns void
language plpgsql security definer set search_path='' as $$
declare w public.workspaces; a mushavo_internal.business_accounts; e mushavo_internal.business_entries;
  actor_id uuid:=auth.uid(); dt date; today_local date; cc text; amt numeric; description text; k text;
begin
  -- Commands without a cash effect continue through the existing role and retry checks.
  if p_action in ('Income received','settle','void','reverse_settlement') then
    select * into strict w from public.workspaces where id=p_workspace and kind='Business' and business_setup_complete
      and public.workspace_writable(id) for update;
    if exists(select from mushavo_internal.business_accounts where workspace_id=w.id)
      and not exists(select from mushavo_internal.business_commands where actor=actor_id and request_id=p_id) then
      if coalesce(public.member_role(w.id),'') not in ('Owner','Reviewer') then raise exception 'Company finance access is required.'; end if;
      today_local:=(now() at time zone coalesce(w.business_preferences->>'timezone','UTC'))::date;
      if p_action in ('Income received','settle') then
        dt:=(p_values->>'date')::date; amt:=(p_values->>'amount')::numeric;
        if p_action='settle' then
          -- A retry of a historic payment cannot create a new debit, even after reversal.
          if exists(select from public.payments where id=p_id) then raise exception 'Payment already recorded.'; end if;
          k:='payment'; amt:=-amt;
          select b.currency,b.name into strict cc,description from public.bills b
            where b.workspace_id=w.id and b.id=(p_values->>'bill')::uuid;
        else
          k:='income'; cc:=p_values->>'currency'; description:=p_values->>'title';
        end if;
        select * into a from mushavo_internal.business_accounts b where b.workspace_id=w.id and not b.archived
          and b.id=nullif(p_values->>'account','')::uuid and b.currency=cc;
        if not found then raise exception 'Select an active company account in the same currency. Refresh to load the latest form.'; end if;
        perform mushavo_internal.ensure_company_date(a.id,dt,today_local);
        if not public.valid_currency_amount(cc,amt) or amt=0 then raise exception 'Enter a valid non-zero amount.'; end if;
        insert into mushavo_internal.business_entries(workspace_id,account_id,currency,kind,amount,value_date,label,reference,source_id,actor,actor_name)
          values(w.id,a.id,cc,k,amt,dt,description,p_values->>'reference',p_id,actor_id,
            (select name from public.roster(w.id) where id=actor_id));
      else
        select * into e from mushavo_internal.business_entries t where t.workspace_id=w.id
          and t.kind=case when p_action='void' then 'income' else 'payment' end
          and t.source_id=(p_values->>'record')::uuid and t.reversed_at is null;
        -- A pre-opening transaction belongs to the earlier ledger only.
        if found then
          perform mushavo_internal.ensure_company_date(e.account_id,e.value_date,today_local);
          if coalesce(length(trim(p_values->>'reason')),0) not between 2 and 500 then raise exception 'Enter a correction reason.'; end if;
          update mushavo_internal.business_entries set reversed_at=now(),reversed_by=actor_id,reason=trim(p_values->>'reason') where id=e.id;
          a.id:=e.account_id;
        end if;
      end if;
    elsif p_values->>'account' is not null and not exists(select from mushavo_internal.business_accounts where workspace_id=w.id) then
      raise exception 'Set up company accounts before assigning this transaction.';
    end if;
  end if;
  perform mushavo_internal.business_record(p_workspace,p_id,p_action,p_values);
  if a.id is not null then perform mushavo_internal.check_company_balance(a.id); end if;
end$$;
revoke all on function public.business_record(uuid,uuid,text,jsonb) from public,anon,service_role;
grant execute on function public.business_record(uuid,uuid,text,jsonb) to authenticated;

-- Protect the older direct purchase and payment calls too. They cannot create
-- an unassigned payment once a company has started tracking balances.
create function mushavo_internal.require_company_posting() returns trigger
language plpgsql security definer set search_path='' as $$
declare company uuid;
begin
  select w.id into company from public.workspaces w join public.bills b on b.workspace_id=w.id
    where b.id=new.bill_id and w.kind='Business' for update of w;
  if found and exists(select from mushavo_internal.business_accounts a where a.workspace_id=company)
    and not exists(select from mushavo_internal.business_entries e where e.workspace_id=company and e.kind='payment'
      and e.source_id=new.id and e.amount=-new.amount and e.value_date=new.paid_date and e.actor=new.recorder)
    then raise exception 'Refresh and choose the company account used for this payment.'; end if;
  return new;
end$$;
revoke all on function mushavo_internal.require_company_posting() from public,anon,authenticated,service_role;
create trigger business_require_account before insert on public.payments for each row
  execute function mushavo_internal.require_company_posting();

-- Prevent a currency change from stranding funds in an active account.
create function mushavo_internal.keep_company_currencies() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if exists(select from mushavo_internal.business_accounts a where a.workspace_id=new.id and not a.archived
      and not (a.currency=any(array_prepend(new.currency,new.additional_currencies)))) then
    raise exception 'Keep the currency of each active account enabled, or clear and archive the account first.'; end if;
  return new;
end$$;
revoke all on function mushavo_internal.keep_company_currencies() from public,anon,authenticated,service_role;
create trigger business_account_currencies before update of currency,additional_currencies on public.workspaces
  for each row when (old.kind='Business') execute function mushavo_internal.keep_company_currencies();

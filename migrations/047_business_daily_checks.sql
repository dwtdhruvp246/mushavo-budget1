-- A signed balance can differ from the ledger only by evidenced timing
-- items. Existing aggregate checks predate item-level review and remain valid.
alter table mushavo_internal.business_checks
  add column items jsonb check (jsonb_typeof(items)='array'),
  add column prior uuid,
  add column carried text not null default '0';

-- This function runs inside the account command, under the workspace lock.
-- Store amounts as exact decimals. The JSON reader already includes new columns
-- from the check row and restricts them to Owner and Reviewer.
create function mushavo_internal.business_daily_check(p_workspace uuid,p_id uuid,p_values jsonb)
returns void language plpgsql security invoker set search_path='' as $$
declare
  w public.workspaces; a mushavo_internal.business_accounts; previous mushavo_internal.business_checks;
  who uuid:=auth.uid(); latest uuid; check_day date; today_local date; observed numeric; recorded numeric;
  closing boolean:=coalesce(p_values->>'close'='yes',false);
  note text:=nullif(btrim(p_values->>'notes',E' \t\r\n'),''); fingerprint_value bytea;
  details jsonb; n_expected int; n_matched int; n_unique int; outstanding numeric;
begin
  select * into w from public.workspaces
    where id=p_workspace and kind='Business' and business_setup_complete
      and public.member_role(id) in ('Owner','Reviewer') and public.workspace_writable(id) for update;
  if not found or who is null or p_id is null or (closing and w.owner_id<>who) then
    raise exception 'An active finance role is required. Only the Owner can sign off.'; end if;
  fingerprint_value:=sha256(convert_to(jsonb_build_array('accounts',w.id,'check',p_values)::text,'UTF8'));
  insert into mushavo_internal.business_commands(actor,request_id,fingerprint)
    values(who,p_id,fingerprint_value) on conflict do nothing;
  if not found then
    if exists(select from mushavo_internal.business_commands c where c.actor=who and c.request_id=p_id and c.fingerprint=fingerprint_value)
      then return; end if;
    raise exception 'This action identifier was already used.';
  end if;

  select * into a from mushavo_internal.business_accounts
    where id=(p_values->>'account')::uuid and workspace_id=w.id and not archived;
  if not found then raise exception 'Choose an active account in this company.'; end if;
  check_day:=(p_values->>'date')::date;
  today_local:=(now() at time zone coalesce(w.business_preferences->>'timezone','UTC'))::date;
  perform mushavo_internal.ensure_company_date(a.id,check_day,today_local);
  select * into previous from mushavo_internal.business_checks c where c.account_id=a.id and c.status='closed'
    order by c.as_of desc limit 1;
  select c.id into latest from mushavo_internal.business_checks c where c.account_id=a.id
    order by c.created_at desc,c.id desc limit 1;
  if jsonb_typeof(p_values->'items') is distinct from 'array' or not (p_values ?& array['prior','version','basis'])
     or (p_values->>'prior')::uuid is distinct from previous.id
     or (p_values->>'version')::uuid is distinct from latest then
    raise exception 'Refresh the account and review the latest check before saving.'; end if;
  if length(note)>500 or jsonb_typeof(p_values->'notes') not in ('string','null') then
    raise exception 'Enter a reference or explanation up to 500 characters.'; end if;
  observed:=nullif(p_values->>'actual','')::numeric;
  if not public.valid_currency_amount(a.currency,observed) or observed<0 then
    raise exception 'Enter the statement or counted balance in the account currency.'; end if;
  select a.opening+coalesce(sum(e.amount),0) into recorded from mushavo_internal.business_entries e
    where e.account_id=a.id and e.value_date<=check_day and e.reversed_at is null;
  if recorded is distinct from (p_values->>'basis')::numeric then
    raise exception 'This balance changed. Refresh and review the entries again.'; end if;
  if exists(select from jsonb_array_elements(p_values->'items') item
    where jsonb_typeof(item->'cleared') is distinct from 'boolean'
       or jsonb_typeof(item->'reference') not in ('string','null') or length(item->>'reference')>160
       or (closing and item->'cleared'='false'::jsonb and nullif(btrim(item->>'reference',E' \t\r\n'),'') is null)) then
    raise exception 'Mark each entry and give every outstanding item a timing reference before sign-off.'; end if;

  -- A carried item keeps its original transaction ID across as many closing
  -- dates as necessary. Reopening the original period also reopens later ones.
  with eligible as (
    select e.id,e.amount from mushavo_internal.business_entries e
    where e.account_id=a.id and e.reversed_at is null and e.value_date<=check_day
      and (previous.id is null or e.value_date>previous.as_of or e.id in (
        select old.entry from jsonb_to_recordset(previous.items) old(entry uuid,cleared boolean) where not old.cleared
      ))
  ), submitted as (
    select x.entry,x.cleared,nullif(btrim(x.reference,E' \t\r\n'),'') as reference
    from jsonb_to_recordset(p_values->'items') x(entry uuid,cleared boolean,reference text)
  )
  select (select count(*) from eligible),count(*),count(distinct e.id),
    coalesce(sum(e.amount) filter(where not s.cleared),0),
    coalesce(jsonb_agg(jsonb_build_object('entry',e.id,'cleared',s.cleared,'reference',s.reference)
      order by e.id),'[]'::jsonb)
  into n_expected,n_matched,n_unique,outstanding,details
  from eligible e join submitted s on e.id=s.entry;
  if n_expected<>n_matched or n_unique<>n_matched or n_matched<>jsonb_array_length(p_values->'items') then
    raise exception 'Review every eligible entry exactly once. Refresh if the account changed.'; end if;
  if closing and observed<>recorded-outstanding then
    raise exception 'Resolve the unexplained difference before signing off.'; end if;
  if (closing or observed<>recorded-outstanding) and note is null then
    raise exception 'Enter an evidence reference or explain the difference.'; end if;
  insert into mushavo_internal.business_checks(id,account_id,as_of,expected,actual,notes,status,
    actor,actor_name,items,prior,carried)
    values(p_id,a.id,check_day,recorded-outstanding,observed,note,case when closing then 'closed' else 'draft' end,
      who,(select name from public.roster(w.id) where id=who),details,previous.id,outstanding::text);
end$$;
revoke all on function mushavo_internal.business_daily_check(uuid,uuid,jsonb) from public,anon,authenticated,service_role;

create or replace function public.business_account_action(p_workspace uuid,p_id uuid,p_action text,p_values jsonb)
returns void language plpgsql security definer set search_path='' as $$
begin
  if p_action='check' then
    perform mushavo_internal.business_daily_check(p_workspace,p_id,p_values);
    return;
  end if;
  if p_action in ('create','archive') then
    perform 1 from public.workspaces w where w.id=p_workspace and w.kind='Business'
      and w.owner_id=auth.uid() and public.workspace_writable(w.id) for update;
    if not found then raise exception 'The company Owner must make this change.'; end if;
    if p_action='create' and not exists(select from mushavo_internal.business_accounts a where a.workspace_id=p_workspace) then
      raise exception 'Refresh and review all opening balances before starting account tracking.';
    end if;
    if p_action='archive' and exists (
      select from jsonb_array_elements((
        select c.items from mushavo_internal.business_checks c join mushavo_internal.business_accounts a on a.id=c.account_id
        where a.workspace_id=p_workspace and a.id=(p_values->>'account')::uuid and c.status='closed'
        order by c.as_of desc limit 1
      )) item where item->'cleared'='false'::jsonb
    ) then raise exception 'Clear all carried items before archiving this account.'; end if;
  end if;
  perform mushavo_internal.business_account_action(p_workspace,p_id,p_action,p_values);
end$$;
revoke all on function public.business_account_action(uuid,uuid,text,jsonb) from public,anon,service_role;
grant execute on function public.business_account_action(uuid,uuid,text,jsonb) to authenticated;

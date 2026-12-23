-- Restore the same account ID and keep both sides of every archive/restore cycle.
-- The existing finance-only account reader includes this history via to_jsonb(a).
alter table mushavo_internal.business_accounts
  add column restore_history jsonb not null default '[]'::jsonb check(jsonb_typeof(restore_history)='array');

create or replace function public.business_account_action(p_workspace uuid,p_id uuid,p_action text,p_values jsonb)
returns void language plpgsql security definer set search_path='' as $$
declare
  w public.workspaces; a mushavo_internal.business_accounts; fee mushavo_internal.business_entries;
  latest mushavo_internal.business_checks; who uuid:=auth.uid(); cmd bytea; why text; nm text;
begin
  if p_action='check' then
    perform mushavo_internal.business_daily_check(p_workspace,p_id,p_values);
    return;
  end if;
  if p_action in ('create','archive','restore','reverse_fee') then
    select * into w from public.workspaces x where x.id=p_workspace and x.kind='Business'
      and x.owner_id=who and x.business_setup_complete and public.member_role(x.id)='Owner'
      and public.workspace_writable(x.id) for update;
    if not found then raise exception 'The active company Owner must make this change.'; end if;
    if p_id is null or jsonb_typeof(p_values) is distinct from 'object' or octet_length(p_values::text)>8000 then
      raise exception 'Check the account action and try again.'; end if;
    if p_action='create' and not exists(select from mushavo_internal.business_accounts b where b.workspace_id=w.id) then
      raise exception 'Refresh and review all opening balances before starting account tracking.';
    end if;
  end if;

  -- Do not recheck a completed archive against later business activity if the
  -- original response was lost. The existing writer verifies its fingerprint.
  if p_action='archive' and not exists(
    select from mushavo_internal.business_commands c where c.actor=who and c.request_id=p_id
  ) then
    select * into a from mushavo_internal.business_accounts b
      where b.workspace_id=w.id and b.id=(p_values->>'account')::uuid and not b.archived;
    if not found then raise exception 'Choose an active account in this company.'; end if;
    select * into latest from mushavo_internal.business_checks c
      where c.account_id=a.id and c.status='closed' order by c.as_of desc,c.created_at desc limit 1;
    if exists(select from jsonb_array_elements(latest.items) item where item->'cleared'='false'::jsonb) then
      raise exception 'Clear all carried items before archiving this account.'; end if;
    if exists(select from mushavo_internal.business_entries e where e.account_id=a.id and e.reversed_at is null
        and (latest.id is null or e.value_date>latest.as_of)) then
      raise exception 'Sign off all entries before archiving this account.'; end if;
    -- Existing rules still require zero balance and no open or reopened checks.
  end if;
  if p_action is null or p_action not in ('restore','reverse_fee') then
    perform mushavo_internal.business_account_action(p_workspace,p_id,p_action,p_values);
    return;
  end if;

  cmd:=sha256(convert_to(jsonb_build_array('accounts',w.id,p_action,p_values)::text,'UTF8'));
  insert into mushavo_internal.business_commands(actor,request_id,fingerprint) values(who,p_id,cmd) on conflict do nothing;
  if not found then
    if exists(select from mushavo_internal.business_commands c where c.actor=who and c.request_id=p_id and c.fingerprint=cmd)
      then return; end if;
    raise exception 'This action identifier was already used.';
  end if;
  why:=btrim(p_values->>'reason',E' \t\r\n');
  if jsonb_typeof(p_values->'reason') is distinct from 'string' or length(why) not between 2 and 500
     or why !~ '[^[:space:]].*[^[:space:]]' then
    raise exception 'Give a reason between 2 and 500 characters.'; end if;

  if p_action='restore' then
    select * into a from mushavo_internal.business_accounts b where b.workspace_id=w.id and b.archived
      and b.id=(p_values->>'account')::uuid and b.archived_at=(p_values->>'archived_at')::timestamptz for update;
    if not found then raise exception 'Refresh and select the current archived account.'; end if;
    if not coalesce(a.currency=any(array_prepend(w.currency,w.additional_currencies)),false) then
      raise exception 'Enable % in Settings before restoring this account.',a.currency; end if;
    nm:=btrim(p_values->>'name',E' \t\r\n');
    if jsonb_typeof(p_values->'name') is distinct from 'string' or length(nm) not between 1 and 80 then
      raise exception 'Enter an account name up to 80 characters.'; end if;
    if exists(select from mushavo_internal.business_accounts b where b.workspace_id=w.id and not b.archived
        and lower(b.name)=lower(nm)) then
      raise exception 'An active account already has this name. Choose another name for the restored account.'; end if;
    update mushavo_internal.business_accounts set
      restore_history=a.restore_history||jsonb_build_array(jsonb_build_object(
        'archived_at',a.archived_at,'archived_by',a.archived_by,'previous_name',a.name,'name',nm,
        'restored_at',clock_timestamp(),'actor',who,'actor_name',(select name from public.roster(w.id) where id=who),
        'reason',why)),
      name=nm, archived=false, archived_at=null, archived_by=null where id=a.id;
    return;
  end if;

  -- Only a retained fee can be corrected independently. Both signed transfer
  -- legs must already be reversed. Never reopen or change either principal.
  select * into fee from mushavo_internal.business_entries e where e.workspace_id=w.id and e.id=(p_values->>'entry')::uuid
    and e.kind='fee' and e.amount<0 and e.reversed_at is null for update;
  if not found or (select count(*) from mushavo_internal.business_entries t
    where t.workspace_id=w.id and t.transfer_id=fee.transfer_id and t.kind='transfer' and t.reversed_at is not null)<>2
    or not exists(select from mushavo_internal.business_entries t where t.workspace_id=w.id and t.transfer_id=fee.transfer_id
      and t.kind='transfer' and t.amount<0 and t.account_id=fee.account_id) then
    raise exception 'Select a retained fee from a reversed transfer.'; end if;
  perform mushavo_internal.ensure_company_date(fee.account_id,fee.value_date,
    (now() at time zone coalesce(w.business_preferences->>'timezone','UTC'))::date);
  update mushavo_internal.business_entries set reversed_at=now(),reversed_by=who,reason=why where id=fee.id;
  perform mushavo_internal.check_company_balance(fee.account_id);
end$$;
revoke all on function public.business_account_action(uuid,uuid,text,jsonb) from public,anon,service_role;
grant execute on function public.business_account_action(uuid,uuid,text,jsonb) to authenticated;

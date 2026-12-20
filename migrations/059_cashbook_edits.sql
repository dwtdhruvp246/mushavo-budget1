begin;

-- Keep the movement ID, sign, source and creation timestamp. The original
-- account and amounts are retained privately for each correction.
alter table public.movements add column edit_revision integer not null default 0;
create table mushavo_internal.cashbook_edits (
  movement_id uuid not null references public.movements(id) on delete cascade,
  revision integer not null check (revision>0),
  actor_id uuid not null,
  request_id uuid not null,
  edited_at timestamptz not null default now(),
  previous_account uuid not null,
  previous_amount numeric not null,
  previous_date date not null,
  previous_label text not null,
  previous_category text,
  previous_notes text,
  primary key (movement_id,revision),
  unique (actor_id,request_id)
);
alter table mushavo_internal.cashbook_edits enable row level security;
revoke all on mushavo_internal.cashbook_edits from public,anon,authenticated;

-- Conversion of a manual debit can also change its notes. An editor opened
-- before conversion, detachment or removal of a source must reload the entry.
create function mushavo_internal.cashbook_link_revision() returns trigger
language plpgsql set search_path='' as $$
begin
  new.edit_revision:=old.edit_revision+1;
  return new;
end $$;
revoke all on function mushavo_internal.cashbook_link_revision() from public,anon,authenticated;
create trigger cashbook_link_revision before update of payment_id on public.movements
  for each row when (old.payment_id is distinct from new.payment_id)
  execute function mushavo_internal.cashbook_link_revision();

create function public.cashbook_edit_info(p_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  entry public.movements;
  reason text;
  account_locked boolean:=true;
begin
  select m.* into entry from public.movements m
    join public.accounts a on a.id=m.account_id and a.workspace_id=m.workspace_id and a.currency=m.currency
    join public.workspaces w on w.id=m.workspace_id
    where m.id=p_id and m.reversal is null and m.transfer_id is null
      and w.kind='Personal' and w.owner_id=auth.uid() and public.member_role(w.id)='Owner'
      and mushavo_internal.workspace_writable(w.id);
  if not found then raise insufficient_privilege using message='This Cashbook entry is unavailable for editing.'; end if;

  if exists(select from public.accounts a where a.id=entry.account_id and a.archived) then
    reason:='The account is archived. Only the description, category and notes can change.';
  elsif exists(select from public.statement_matches s where s.movement_id=entry.id) then
    reason:='The statement history fixes the account, amount and date.';
  elsif exists(select from public.expected_inflows i where i.movement_id=entry.id) then
    reason:='The payday forecast uses this entry. The account, amount and date are fixed.';
  elsif exists(select from public.set_aside_entries e where e.movement_id=entry.id)
     or exists(select from public.set_aside_targets t join public.payments p on p.occurrence_id=t.occurrence_id
       where p.id=entry.payment_id and t.workspace_id=entry.workspace_id and not t.closed) then
    reason:='A set-aside target uses this payment. The account, amount and date are fixed.';
  elsif entry.payment_id is not null then
    reason:='The payment sets the amount and paid date. Cashbook edits keep the payment unchanged.';
    account_locked:=false;
  elsif entry.source_name is not null or entry.source_due_date is not null then
    reason:='The original payment is unavailable. Its account, amount and date are fixed.';
  else
    account_locked:=false;
  end if;
  return jsonb_build_object('revision',entry.edit_revision,'locked',reason is not null,
    'reason',reason,'account_locked',account_locked);
end $$;

create function public.edit_cashbook_entry(
  p_id uuid,p_revision integer,p_request uuid,p_account uuid,p_amount numeric,
  p_date date,p_label text,p_category text,p_notes text
) returns void language plpgsql security definer set search_path='' as $$
declare
  space_id uuid;
  source_id uuid;
  entry public.movements;
  account public.accounts;
  info jsonb;
  signed_amount numeric;
  delta numeric;
  reserved numeric;
  balance numeric;
begin
  select m.workspace_id,m.account_id into space_id,source_id
    from public.movements m join public.workspaces w on w.id=m.workspace_id
    where m.id=p_id and w.kind='Personal' and w.owner_id=auth.uid() and public.member_role(w.id)='Owner';
  if not found then raise insufficient_privilege using message='This Cashbook entry is unavailable for editing.'; end if;

  -- Match transfer/import lock ordering. Serialize with reservations and
  -- archive, and with the workspace lock taken by save_payday.
  perform a.id from public.accounts a where a.workspace_id=space_id and a.id in (source_id,p_account)
    order by a.id for no key update;
  perform from public.workspaces where id=space_id for share;
  perform mushavo_internal.personal_owner(space_id,true);
  select m.* into entry from public.movements m where m.id=p_id and m.workspace_id=space_id for update;
  if not found then raise insufficient_privilege using message='This Cashbook entry is unavailable for editing.'; end if;
  if not mushavo_internal.new_command(p_request,jsonb_build_array(
    'edit Cashbook entry',p_id,p_revision,p_account,trim_scale(p_amount),p_date,p_label,p_category,p_notes
  )) then return; end if;

  info:=public.cashbook_edit_info(entry.id);
  if p_revision is distinct from entry.edit_revision or entry.account_id is distinct from source_id then
    raise exception 'This Cashbook entry has changed. Refresh and try again.';
  end if;
  if not public.valid_currency_amount(entry.currency,p_amount) or p_amount<=0
     or p_date is null or not isfinite(p_date) then
    raise exception 'Check the amount and date for this account.';
  end if;
  if nullif(btrim(p_label),'') is null or length(p_label)>160 or length(p_category)>80 or length(p_notes)>1000 then
    raise exception 'Check the description, category and notes.';
  end if;
  signed_amount:=case when entry.amount<0 then -p_amount else p_amount end;
  if (info->>'locked')::boolean and (signed_amount,p_date) is distinct from (entry.amount,entry.value_date) then
    raise exception using message=info->>'reason';
  end if;
  if p_account is distinct from entry.account_id then
    if (info->>'account_locked')::boolean then raise exception using message=info->>'reason'; end if;
    if not exists(select from public.accounts where id=p_account and workspace_id=space_id
      and currency=entry.currency and not archived) then
      raise exception 'Choose an active account in the same currency.';
    end if;
    if entry.payment_id is not null and exists(
      select from public.movements m where m.account_id=p_account and m.amount=signed_amount
        and m.value_date=p_date and m.reversal is null and m.transfer_id is null
        and m.payment_id is null and m.source_name is null
    ) then
      raise exception 'A matching manual Cash Out exists. Reverse this posting and link the existing debit instead.';
    end if;
  end if;
  if (entry.account_id,entry.amount,entry.value_date,entry.label,entry.category,entry.notes)
    is not distinct from (p_account,signed_amount,p_date,btrim(p_label),p_category,p_notes) then return; end if;

  -- Only a reduction to today's balance can consume cash already reserved.
  for account in select a.* from public.accounts a where a.id in (entry.account_id,p_account) loop
    delta:=(case when account.id=p_account and p_date<=current_date then signed_amount else 0 end)
          -(case when account.id=entry.account_id and entry.value_date<=current_date then entry.amount else 0 end);
    if delta>=0 then continue; end if;
    select coalesce(sum(e.amount),0) into reserved from public.set_aside_entries e
      join public.set_aside_targets t on t.id=e.target_id where t.account_id=account.id;
    if reserved>0 then
      select (case when account.balance_date<=current_date then account.opening else 0 end)+coalesce(sum(m.amount),0)
        into balance from public.movements m where m.account_id=account.id and m.reversal is null and m.value_date<=current_date;
      if balance+delta<reserved then raise exception 'Release money set aside in this account before reducing its balance.'; end if;
    end if;
  end loop;

  insert into mushavo_internal.cashbook_edits(movement_id,revision,actor_id,request_id,
    previous_account,previous_amount,previous_date,previous_label,previous_category,previous_notes)
  values(entry.id,entry.edit_revision+1,auth.uid(),p_request,entry.account_id,entry.amount,
    entry.value_date,entry.label,entry.category,entry.notes);
  update public.movements set account_id=p_account,amount=signed_amount,value_date=p_date,
    label=btrim(p_label),category=p_category,notes=p_notes,edit_revision=entry.edit_revision+1 where id=entry.id;

  -- Migration 033 checks amount/date changes against the new account and date.
  -- Moving an entry can also affect the old account or an earlier period.
  if (entry.account_id,entry.value_date) is distinct from (p_account,p_date) then
    update public.statement_imports set reconciled=false where reconciled and
      ((account_id=entry.account_id and period_end>=entry.value_date) or (account_id=p_account and period_end>=p_date));
    update public.payday_plan_accounts set checked_on=null where
      (account_id=entry.account_id and checked_on>=entry.value_date) or (account_id=p_account and checked_on>=p_date);
  end if;
end $$;

revoke all on function public.cashbook_edit_info(uuid),
  public.edit_cashbook_entry(uuid,integer,uuid,uuid,numeric,date,text,text,text) from public,anon,authenticated,service_role;
grant execute on function public.cashbook_edit_info(uuid),
  public.edit_cashbook_entry(uuid,integer,uuid,uuid,numeric,date,text,text,text) to authenticated;
notify pgrst,'reload schema';
commit;

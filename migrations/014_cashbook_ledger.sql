-- Legacy entries have an unknown creation time. Only new entries receive a timestamp.
alter table public.movements
  add column created_at timestamptz,
  add column category text check (length(category)<=80),
  add column notes text check (length(notes)<=1000),
  add column source_name text,
  add column source_due_date date;
alter table public.movements alter column created_at set default now();

update public.movements m set source_name=b.name,source_due_date=p.due_date
from public.payments p join public.bills b on b.id=p.bill_id where m.payment_id=p.id;
alter table public.movements drop constraint movements_payment_id_fkey,
  add foreign key(payment_id) references public.payments(id) on delete set null;

create function mushavo_internal.cash_payment_snapshot() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.payment_id is not null then
    select b.name,p.due_date into strict new.source_name,new.source_due_date
      from public.payments p join public.bills b on b.id=p.bill_id where p.id=new.payment_id;
  end if;
  return new;
end;
$$;
revoke all on function mushavo_internal.cash_payment_snapshot() from public,anon,authenticated;
create trigger cash_source before insert or update of payment_id on public.movements
for each row execute function mushavo_internal.cash_payment_snapshot();

create index if not exists cash_account_dates on public.movements(account_id,value_date,id);
create index if not exists cash_transfer_pair on public.movements(transfer_id) where transfer_id is not null;

-- The generated account ID doubles as the creation intent so an interrupted
-- acknowledgement can be retried without creating, or adopting, another account.
create function public.create_cashbook_account(p_request_id uuid,p_workspace uuid,p_name text,p_kind text,
  p_currency text,p_opening numeric,p_balance_date date) returns uuid
language plpgsql security definer set search_path='' as $$
declare w public.workspaces; existing public.accounts;
begin
  select * into w from public.workspaces where id=p_workspace and kind='Personal' and owner_id=auth.uid()
    and public.member_role(id)='Owner' and exists(select 1 from public.users u where u.user_id=auth.uid()) for share;
  if w.id is null or p_request_id is null then raise exception 'Cashbook workspace unavailable.'; end if;
  -- Serialize repeated requests before reading the original; distinct accounts may save concurrently.
  perform pg_advisory_xact_lock(hashtextextended('cash-account:'||p_request_id::text,0));
  select * into existing from public.accounts where id=p_request_id;
  if existing.id is not null then
    if existing.workspace_id is distinct from w.id or existing.name is distinct from trim(p_name)
      or existing.kind is distinct from p_kind or existing.currency is distinct from p_currency
      or existing.opening is distinct from p_opening or existing.balance_date is distinct from p_balance_date then
      raise exception 'This request was already used for another account.';
    end if;
    return existing.id;
  end if;
  if p_currency is null or not(p_currency=w.currency or p_currency=any(w.additional_currencies)) then
    raise exception 'Choose an enabled workspace currency.';
  end if;
  insert into public.accounts(id,workspace_id,name,kind,currency,opening,balance_date)
    values(p_request_id,w.id,trim(p_name),p_kind,p_currency,p_opening,p_balance_date);
  return p_request_id;
end;
$$;
revoke all on function public.create_cashbook_account(uuid,uuid,text,text,text,numeric,date) from public,anon,authenticated;
grant execute on function public.create_cashbook_account(uuid,uuid,text,text,text,numeric,date) to authenticated;

create function public.archive_cashbook_account(p_account uuid) returns void
language plpgsql security definer set search_path='' as $$
begin
  update public.accounts a set archived=true from public.workspaces w
    where a.id=p_account and w.id=a.workspace_id and w.kind='Personal' and w.owner_id=auth.uid()
      and exists(select 1 from public.users u where u.user_id=auth.uid());
  if not found then raise exception 'Cashbook account unavailable.'; end if;
end;
$$;

create function public.save_cashbook_entry(
  p_request_id uuid,p_account uuid,p_kind text,p_amount numeric,p_date date,p_label text,
  p_payment uuid,p_target uuid,p_received numeric,p_notes text,p_category text,p_convert uuid
) returns void language plpgsql security definer set search_path='' as $$
declare
  actor uuid:=auth.uid();
  src public.accounts;
  dest public.accounts;
  paid public.payments;
  bill public.bills;
  old_debit public.movements;
  original bytea;
  fingerprint_value bytea;
  transfer_key uuid;
begin
  if actor is null or p_request_id is null or not exists(select 1 from public.users u where u.user_id=actor) then
    raise exception 'Sign in to your Cashbook.';
  end if;
  select a.* into src from public.accounts a join public.workspaces w on w.id=a.workspace_id
    where a.id=p_account and w.kind='Personal' and w.owner_id=actor;
  if src.id is null then raise exception 'Cashbook account unavailable.'; end if;

  fingerprint_value:=sha256(convert_to(jsonb_build_array('cashbook-ledger',p_account,p_kind,trim_scale(p_amount),
    p_date,p_label,p_payment,p_target,trim_scale(p_received),p_notes,p_category,p_convert)::text,'UTF8'));
  insert into mushavo_internal.cash_requests(actor_id,request_id,fingerprint) values(actor,p_request_id,fingerprint_value)
    on conflict(actor_id,request_id) do nothing;
  if not found then
    select fingerprint into strict original from mushavo_internal.cash_requests where actor_id=actor and request_id=p_request_id;
    if original<>fingerprint_value then raise exception 'This request was already used for a different movement.'; end if;
    return;
  end if;

  -- Lock both accounts in the same order for opposing transfers, including archive races.
  perform a.id from public.accounts a where a.workspace_id=src.workspace_id
    and (a.id=src.id or (p_kind='Transfer' and a.id=p_target)) order by a.id for update;
  if (select a.archived from public.accounts a where a.id=src.id) then raise exception 'Choose an active Cashbook account.'; end if;
  if length(p_category)>80 or length(p_notes)>1000 then raise exception 'Check the category and notes lengths.'; end if;

  if p_kind='Cash Out' then
    select p.* into paid from public.payments p join public.bills b on b.id=p.bill_id
      where p.id=p_payment and b.workspace_id=src.workspace_id and b.currency=src.currency for update of p;
    if paid.id is null then raise exception 'Choose a recorded payment in the account currency.'; end if;
    select * into strict bill from public.bills where id=paid.bill_id;
    if exists(select 1 from public.movements m where m.payment_id=paid.id and m.reversal is null) then
      raise exception 'This payment is already linked.';
    end if;
    select m.* into old_debit from public.movements m where m.account_id=src.id
      and m.payment_id is null and m.source_name is null and m.transfer_id is null and m.reversal is null
      and m.value_date=paid.paid_date and m.currency=src.currency and m.amount=-paid.amount
      and (p_convert is null or m.id=p_convert) order by m.id limit 1 for update;
    if p_convert is not null then
      if old_debit.id is null then raise exception 'The selected manual Cash Out no longer matches.'; end if;
      update public.movements set payment_id=paid.id,notes=coalesce(p_notes,notes) where id=old_debit.id;
    elsif old_debit.id is not null then
      raise exception 'A matching manual Cash Out exists. Confirm its conversion before saving.';
    else
      insert into public.movements(workspace_id,account_id,label,currency,value_date,amount,payment_id,category,notes)
        values(src.workspace_id,src.id,bill.name,src.currency,paid.paid_date,-paid.amount,paid.id,left(bill.category,80),p_notes);
    end if;
    return;
  end if;

  if p_kind is null or p_kind not in ('Cash In','Transfer') or p_date is null or nullif(trim(p_label),'') is null
    or length(p_label)>160 or p_amount is null or p_amount<=0 or (p_kind='Cash In' and p_amount<0.01) then
    raise exception 'Enter a valid movement, amount, date and description.';
  end if;
  if p_kind='Transfer' then
    select * into dest from public.accounts where id=p_target and id<>src.id and workspace_id=src.workspace_id and not archived;
    if dest.id is null or p_received is null or p_received<=0 or (src.currency=dest.currency and p_amount<>p_received) then
      raise exception 'Choose a different receiving account and check the received amount.';
    end if;
    transfer_key:=gen_random_uuid();
    insert into public.movements(workspace_id,account_id,label,currency,value_date,amount,transfer_id,notes)
      values(src.workspace_id,dest.id,p_label,dest.currency,p_date,p_received,transfer_key,p_notes);
  end if;
  insert into public.movements(workspace_id,account_id,label,currency,value_date,amount,transfer_id,category,notes)
    values(src.workspace_id,src.id,p_label,src.currency,p_date,case when transfer_key is null then p_amount else -p_amount end,
      transfer_key,p_category,p_notes);
end;
$$;

create or replace function public.reverse_cash(p_id uuid,p_reason text) returns void
language plpgsql security definer set search_path='' as $$
declare entry public.movements;
begin
  if p_reason is null or length(trim(p_reason)) not between 3 and 500 then
    raise exception 'Enter a reversal reason of 3–500 characters.';
  end if;
  select m.* into entry from public.movements m join public.workspaces w on w.id=m.workspace_id where m.id=p_id
    and w.kind='Personal' and w.owner_id=auth.uid() and exists(select 1 from public.users u where u.user_id=auth.uid());
  if entry.id is null then raise exception 'Cashbook entry unavailable.'; end if;
  perform m.id from public.movements m where m.workspace_id=entry.workspace_id and (m.id=entry.id or m.transfer_id=entry.transfer_id)
    order by m.id for update;
  update public.movements m set reversal=trim(p_reason) where m.workspace_id=entry.workspace_id and m.reversal is null
    and (m.id=entry.id or m.transfer_id=entry.transfer_id);
  if not found and not exists(select from public.movements m where m.id=entry.id and m.reversal=trim(p_reason)) then
    raise exception 'This Cashbook entry was already reversed with a different reason.';
  end if;
end;
$$;

revoke all on function public.save_cashbook_entry(uuid,uuid,text,numeric,date,text,uuid,uuid,numeric,text,text,uuid),public.archive_cashbook_account(uuid) from public,anon,authenticated;
grant execute on function public.save_cashbook_entry(uuid,uuid,text,numeric,date,text,uuid,uuid,numeric,text,text,uuid),public.archive_cashbook_account(uuid) to authenticated;
notify pgrst, 'reload schema';

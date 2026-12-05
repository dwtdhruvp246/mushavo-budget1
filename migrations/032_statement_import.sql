begin;
create or replace function public.save_cashbook_entry(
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
    or length(p_label)>160 or p_amount is null or p_amount<=0 or not public.valid_currency_amount(src.currency,p_amount) then
    raise exception 'Enter a valid movement, amount, date and description.';
  end if;
  if p_kind='Transfer' then
    select * into dest from public.accounts where id=p_target and id<>src.id and workspace_id=src.workspace_id and not archived;
    if dest.id is null or p_received is null or p_received<=0 or not public.valid_currency_amount(dest.currency,p_received) or (src.currency=dest.currency and p_amount<>p_received) then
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

create table public.statement_imports(
  id uuid primary key,workspace_id uuid not null,account_id uuid not null,currency text not null,
  digest text not null check(digest~'^[0-9a-f]{64}$'), source text not null check(length(source) between 1 and 80),
  state text not null default 'draft' check(state in('draft','posted')), created_at timestamptz not null default now(),
  posted_at timestamptz, period_start date, period_end date, opening numeric, closing numeric, reconciled boolean not null default false,
  unique(account_id,digest),unique(id,account_id), foreign key(workspace_id,account_id,currency) references public.accounts(workspace_id,id,currency) on delete cascade,
  check(period_start is null or period_end>=period_start)
);
create table public.statement_lines(
  id uuid primary key default gen_random_uuid(), batch_id uuid not null, account_id uuid not null, row_no integer not null check(row_no between 1 and 1000),
  booked date not null check(isfinite(booked)), net numeric not null check(net<>0), fee numeric not null default 0 check(fee>=0),
  description text not null check(length(description) between 1 and 160), reference text check(length(reference)<=160),
  provider_id text check(length(provider_id) between 1 and 160), source text not null, decision text, duplicate_of uuid,
  unique(batch_id,row_no), unique(id,account_id), foreign key(batch_id,account_id) references public.statement_imports(id,account_id) on delete cascade,
  foreign key(duplicate_of,account_id) references public.statement_lines(id,account_id)
);
create unique index canonical_provider_transaction on public.statement_lines(account_id,source,provider_id)
  where provider_id is not null and decision in('match','payment','bill','purchase','income','refund','transfer','opening');
create index statement_candidates on public.statement_lines(account_id,booked,net);
create table public.statement_matches(
  id uuid primary key default gen_random_uuid(),line_id uuid not null,account_id uuid not null,part text not null check(part in('main','fee')),
  movement_id uuid not null, created_movement boolean not null, created_payment uuid references public.payments on delete set null,
  attached_payment boolean not null default false, corrected_at timestamptz,
  foreign key(line_id,account_id) references public.statement_lines(id,account_id) on delete cascade,
  foreign key(account_id,movement_id) references public.movements(account_id,id) on delete cascade
);
create unique index active_statement_component on public.statement_matches(line_id,part) where corrected_at is null;
create unique index statement_matched_once on public.statement_matches(movement_id) where corrected_at is null;
create table public.payment_voids(
  payment_id uuid primary key references public.payments on delete cascade, line_id uuid not null references public.statement_lines on delete cascade,
  reason text not null check(length(trim(reason)) between 3 and 500), actor uuid not null,created_at timestamptz not null default now()
);
alter table public.statement_imports enable row level security;
alter table public.statement_lines enable row level security;
alter table public.statement_matches enable row level security;
alter table public.payment_voids enable row level security;
revoke all on public.statement_imports,public.statement_lines,public.statement_matches,public.payment_voids from public,anon,authenticated;
grant select on public.statement_imports,public.statement_lines,public.statement_matches,public.payment_voids to authenticated;
create policy import_owner on public.statement_imports for select to authenticated using(public.personal_planning_access(workspace_id));
create policy line_owner on public.statement_lines for select to authenticated using(exists(select from public.statement_imports i where i.id=batch_id));
create policy match_owner on public.statement_matches for select to authenticated using(exists(select from public.statement_lines l where l.id=line_id));
create policy void_owner on public.payment_voids for select to authenticated using(exists(select from public.statement_lines l where l.id=line_id));

create function public.stage_statement(p_id uuid,p_account uuid,p_digest text,p_source text,p_rows jsonb,p_period jsonb) returns uuid
language plpgsql security definer set search_path='' as $$
declare a public.accounts; result uuid; line jsonb; n int:=0; delta numeric; fee_value numeric;
begin
  select * into strict a from public.accounts where id=p_account and public.personal_planning_access(workspace_id) for update;
  perform mushavo_internal.personal_owner(a.workspace_id,true);
  if a.archived or jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) not between 1 and 1000 then raise exception 'Choose an active account and 1–1,000 statement rows.'; end if;
  select id into result from public.statement_imports where account_id=a.id and digest=p_digest;
  if found then return result; end if;
  if (p_period->>'opening' is not null and not public.valid_currency_amount(a.currency,(p_period->>'opening')::numeric))
    or (p_period->>'closing' is not null and not public.valid_currency_amount(a.currency,(p_period->>'closing')::numeric)) then raise exception 'Invalid statement balances.'; end if;
  insert into public.statement_imports(id,workspace_id,account_id,currency,digest,source,period_start,period_end,opening,closing)
    values(p_id,a.workspace_id,a.id,a.currency,p_digest,trim(p_source),(p_period->>'start')::date,(p_period->>'end')::date,
      (p_period->>'opening')::numeric,(p_period->>'closing')::numeric);
  for line in select value from jsonb_array_elements(p_rows) loop
    n:=n+1; delta:=(line->>'net')::numeric; fee_value:=coalesce((line->>'fee')::numeric,0);
    if (line->>'currency') is distinct from a.currency or not public.valid_currency_amount(a.currency,delta) or delta=0 or
      not public.valid_currency_amount(a.currency,fee_value) or fee_value<0 or (delta<0 and fee_value>=-delta and fee_value<>0)
      or (line->>'date')::date>current_date then raise exception 'Check the currency, date, amount or fee on row %.',n; end if;
    insert into public.statement_lines(batch_id,account_id,row_no,booked,net,fee,description,reference,provider_id,source)
      values(p_id,a.id,n,(line->>'date')::date,delta,fee_value,trim(line->>'description'),nullif(trim(line->>'reference'),''),
        nullif(trim(line->>'provider_id'),''),trim(p_source));
  end loop;
  return p_id;
end $$;

-- Use the established payment and Cashbook commands for all real money. Statement evidence records which objects it owns.
create function mushavo_internal.post_component(l public.statement_lines,a public.accounts,part_name text,delta numeric,choice jsonb) returns void
language plpgsql set search_path='' as $$
declare action text:=choice->>'action'; m public.movements; p public.payments; key uuid:=gen_random_uuid(); linked uuid; fresh boolean:=false;
  created_pay uuid; attached boolean:=false; description text:=case when part_name='fee' then left(l.description,148)||' fee' else l.description end;
  pay_id uuid; b public.bills; dest public.accounts; source_account uuid; dest_account uuid; sent numeric; received numeric;
begin
  if action='match' then
    select * into m from public.movements where id=(choice->>'movement')::uuid and account_id=a.id and amount=delta and currency=a.currency and reversal is null for update;
  elsif action in('payment','purchase','bill') then
    if delta>=0 then raise exception 'A spending row must be a debit.'; end if;
    if action='payment' then pay_id:=(choice->>'payment')::uuid;
    elsif action='purchase' then
      pay_id:=gen_random_uuid(); created_pay:=pay_id;
      perform public.record_purchase(pay_id,a.workspace_id,description,-delta,a.currency,case when part_name='fee' then 'Fees' else coalesce(nullif(choice->>'category',''),'Other') end,
        l.booked,'Other',l.reference,null,null);
    else
      select * into strict b from public.bills where id=(choice->>'bill')::uuid and workspace_id=a.workspace_id and currency=a.currency;
      pay_id:=gen_random_uuid(); created_pay:=pay_id;
      perform public.pay_installment(pay_id,b.id,(choice->>'nominal')::date,l.booked,-delta,'Other',l.reference,null,null,(choice->>'revision')::bigint);
    end if;
    select p0.* into p from public.payments p0 join public.bills x on x.id=p0.bill_id where p0.id=pay_id and x.workspace_id=a.workspace_id and
      x.currency=a.currency and p0.amount=-delta and p0.voided_at is null for update of p0;
    if p.id is null then raise exception 'No matching recorded payment.'; end if;
    select * into m from public.movements where payment_id=pay_id and reversal is null;
    if m.id is not null and m.account_id<>a.id then raise exception 'The payment already belongs to a different account.'; end if;
    if m.id is null then
      linked:=(choice->>'movement')::uuid;
      perform public.save_cashbook_entry(key,a.id,'Cash Out',null,null,null,pay_id,null,null,null,null,linked);
      select * into strict m from public.movements where payment_id=pay_id and reversal is null;
      fresh:=linked is null; attached:=linked is not null;
    end if;
  elsif action in('income','refund') then
    if delta<=0 then raise exception 'A credit needs a positive account impact.'; end if;
    perform public.save_cashbook_entry(key,a.id,'Cash In',delta,l.booked,description,null,null,null,null,case when action='refund' then 'Refund' else 'Income' end,null);
    select * into strict m from public.movements where account_id=a.id and id=curr_setting('mushavo.just_posted',true)::uuid;
    fresh:=true;
  elsif action='transfer' then
    select * into dest from public.accounts where id=(choice->>'other')::uuid and workspace_id=a.workspace_id and not archived and id<>a.id;
    if dest.id is null then raise exception 'Choose the other Personal account.'; end if;
    if delta<0 then source_account:=a.id; dest_account:=dest.id; sent:=-delta; received:=(choice->>'other_amount')::numeric;
    else source_account:=dest.id; dest_account:=a.id; received:=delta; sent:=(choice->>'other_amount')::numeric; end if;
    perform public.save_cashbook_entry(key,source_account,'Transfer',sent,l.booked,description,null,dest_account,received,null,null,null);
    select * into strict m from public.movements where id=curr_setting('mushavo.just_posted',true)::uuid;
    if m.account_id<>a.id then select * into strict m from public.movements where transfer_id=m.transfer_id and account_id=a.id; end if;
    fresh:=true;
  else raise exception 'Choose how to post every selected component.'; end if;
  if m.id is null or m.amount<>delta then raise exception 'The selected movement no longer matches.'; end if;
  insert into public.statement_matches(line_id,account_id,part,movement_id,created_movement,created_payment,attached_payment)
    values(l.id,a.id,part_name,m.id,fresh,created_pay,attached);
end $$;

-- Expose the exact newly inserted movement to the enclosing SQL command, including two identical legitimate deposits.
create function mushavo_internal.capture_statement_movement() returns trigger language plpgsql set search_path='' as $$
begin perform set_config('mushavo.just_posted',new.id::text,true); return new; end $$;
create trigger capture_statement_movement after insert on public.movements for each row execute function mushavo_internal.capture_statement_movement();
create function mushavo_internal.require_active_payment() returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.payment_id is not null and exists(select from public.payments where id=new.payment_id and voided_at is not null) then raise exception 'This payment was corrected.'; end if;
  return new;
end $$;
create trigger require_active_payment before insert or update of payment_id on public.movements for each row execute function mushavo_internal.require_active_payment();

create function mushavo_internal.decide_statement_line(l public.statement_lines,a public.accounts,d jsonb) returns void
language plpgsql set search_path='' as $$
declare how text:=d->>'action'; original public.statement_lines; delta numeric;
begin
    if how is null then raise exception 'Review statement row %.',l.row_no; end if;
    if how='duplicate' then
      select prior.* into original from public.statement_lines prior where prior.id=(d->>'original')::uuid and prior.account_id=a.id
        and prior.net=l.net and prior.decision in('match','payment','bill','purchase','income','refund','transfer','opening') and prior.id<>l.id;
      if original.id is null then raise exception 'Choose the matching posted statement row.'; end if;
      update public.statement_lines set decision=how,duplicate_of=original.id where id=l.id;
    elsif how in('opening','ignore') then
      if how='opening' and l.booked>a.balance_date then raise exception 'This row is after the opening balance.'; end if;
      update public.statement_lines set decision=how,duplicate_of=null where id=l.id;
    else
      if l.booked<=a.balance_date and coalesce((d->>'outside_opening')::boolean,false)=false then raise exception 'Confirm whether this row is already included in the opening balance.'; end if;
      delta:=l.net+l.fee;
      perform mushavo_internal.post_component(l,a,'main',delta,d);
      if l.fee>0 then perform mushavo_internal.post_component(l,a,'fee',-l.fee,coalesce(d->'fee_match',jsonb_build_object('action','purchase'))); end if;
      update public.statement_lines set decision=how,duplicate_of=null where id=l.id;
    end if;
end $$;
revoke all on function mushavo_internal.decide_statement_line(public.statement_lines,public.accounts,jsonb) from public,anon,authenticated;

create function public.commit_statement(p_id uuid,p_batch uuid,p_decisions jsonb) returns void
language plpgsql security definer set search_path='' as $$
declare batch public.statement_imports; a public.accounts; l public.statement_lines; d jsonb;
  all_posted boolean; balance numeric;
begin
  select * into strict batch from public.statement_imports where id=p_batch and public.personal_planning_access(workspace_id);
  perform mushavo_internal.personal_owner(batch.workspace_id,true);
  if jsonb_typeof(p_decisions) is distinct from 'object' then raise exception 'Review each statement row.'; end if;
  perform ac.id from public.accounts ac where ac.workspace_id=batch.workspace_id and (ac.id=batch.account_id or ac.id in(
    select nullif(value->>'other','')::uuid from jsonb_each(p_decisions))) order by ac.id for update;
  select * into strict batch from public.statement_imports where id=p_batch for update;
  if not mushavo_internal.new_command(p_id,jsonb_build_array('commit statement',p_batch,p_decisions)) then return; end if;
  if batch.state<>'draft' then raise exception 'Open a draft import.'; end if;
  select * into strict a from public.accounts where id=batch.account_id and not archived;
  if batch.opening is not null and batch.closing is not null and batch.opening+(select sum(net) from public.statement_lines where batch_id=batch.id)<>batch.closing then
    raise exception 'Statement rows do not reconcile from opening to closing balance.'; end if;
  for l in select * from public.statement_lines where batch_id=batch.id order by row_no loop
    d:=p_decisions->l.id::text;
    perform mushavo_internal.decide_statement_line(l,a,d);
  end loop;
  select bool_and(decision<>'ignore') into all_posted from public.statement_lines where batch_id=batch.id;
  select a.opening+coalesce(sum(amount),0) into balance from public.movements where account_id=a.id and reversal is null and value_date<=batch.period_end;
  update public.statement_imports set state='posted',posted_at=now(),reconciled=coalesce(all_posted and closing=balance and opening is not null
    and period_start<=period_end and period_start<=coalesce((select max(i.period_end)+1 from public.statement_imports i where i.account_id=a.id and i.reconciled),a.balance_date+1)
    and period_end>=a.balance_date and not exists(select from public.statement_lines where batch_id=batch.id and booked not between batch.period_start and batch.period_end),false) where id=batch.id;
end $$;

create function public.correct_statement_line(p_id uuid,p_line uuid,p_reason text) returns void language plpgsql security definer set search_path='' as $$
declare l public.statement_lines; a public.accounts; part public.statement_matches; m public.movements;
begin
  select x.* into strict l from public.statement_lines x join public.statement_imports i on i.id=x.batch_id where x.id=p_line and public.personal_planning_access(i.workspace_id);
  select * into strict a from public.accounts where id=l.account_id for update;
  perform mushavo_internal.personal_owner(a.workspace_id,true);
  if not mushavo_internal.new_command(p_id,jsonb_build_array('correct statement',p_line,p_reason)) then return; end if;
  if length(trim(coalesce(p_reason,''))) not between 3 and 500 then raise exception 'Enter a reason for the correction.'; end if;
  perform from public.statement_lines where id=l.id for update;
  if exists(select from public.statement_lines where duplicate_of=l.id) then raise exception 'Another statement depends on this match.'; end if;
  if not exists(select from public.statement_matches where line_id=l.id and corrected_at is null) then raise exception 'No active posting to correct.'; end if;
  for part in select * from public.statement_matches where line_id=l.id and corrected_at is null order by statement_matches.part loop
    select * into strict m from public.movements where id=part.movement_id for update;
    if part.created_payment is not null and exists(select from public.movements other where other.payment_id=part.created_payment and other.reversal is null and other.id<>m.id)
      then raise exception 'The created payment has another active Cashbook posting. Resolve it before correction.'; end if;
    if part.created_movement then
      if m.transfer_id is not null and exists(select from public.statement_matches sm join public.movements leg on leg.id=sm.movement_id
        where leg.transfer_id=m.transfer_id and sm.line_id<>l.id and sm.corrected_at is null) then raise exception 'The transfer is also reconciled in its other account.'; end if;
      if m.reversal is null then perform public.reverse_cash(m.id,p_reason); end if;
    elsif part.attached_payment then
      if exists(select from public.set_aside_entries e join public.set_aside_targets t on t.id=e.target_id where e.movement_id=m.id and not t.closed
        group by e.target_id having sum(e.amount)<0) then raise exception 'The target used these funds. Resolve the Cashbook reversal before detaching this posting.'; end if;
      update public.movements set payment_id=null,source_name=null,source_due_date=null where id=m.id;
    end if;
    if part.created_payment is not null then
      insert into public.payment_voids(payment_id,line_id,reason,actor) values(part.created_payment,l.id,p_reason,auth.uid());
      update public.payments set voided_at=now() where id=part.created_payment;
      update public.bills set paused=true where id=part.created_payment and purchase;
    end if;
    update public.statement_matches set corrected_at=now() where line_id=l.id and id=part.id and corrected_at is null;
  end loop;
  update public.statement_lines set decision='corrected' where id=l.id;
  update public.statement_imports set reconciled=false where account_id=a.id and period_end>=l.booked;
end $$;
create function public.repost_statement_line(p_id uuid,p_line uuid,p_decision jsonb) returns void language plpgsql security definer set search_path='' as $$
declare l public.statement_lines; a public.accounts; batch public.statement_imports;
begin
  select i.* into strict batch from public.statement_imports i join public.statement_lines x on x.batch_id=i.id where x.id=p_line and i.state='posted'
    and public.personal_planning_access(i.workspace_id);
  perform mushavo_internal.personal_owner(batch.workspace_id,true);
  if not mushavo_internal.new_command(p_id,jsonb_build_array('repost statement',p_line,p_decision)) then return; end if;
  perform ac.id from public.accounts ac where ac.workspace_id=batch.workspace_id and ac.id in(batch.account_id,(p_decision->>'other')::uuid) order by ac.id for update;
  select * into strict a from public.accounts where id=batch.account_id and not archived;
  select * into strict l from public.statement_lines where id=p_line and decision in('ignore','duplicate','opening','corrected') for update;
  if exists(select from public.statement_lines where duplicate_of=p_line) then raise exception 'Resolve dependent duplicate evidence first.'; end if;
  perform mushavo_internal.decide_statement_line(l,a,p_decision);
  update public.statement_imports set reconciled=false where account_id=a.id and period_end>=l.booked;
end $$;
revoke all on function public.repost_statement_line(uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.repost_statement_line(uuid,uuid,jsonb) to authenticated;
revoke all on function mushavo_internal.post_component(public.statement_lines,public.accounts,text,numeric,jsonb),
 mushavo_internal.capture_statement_movement(),mushavo_internal.require_active_payment() from public,anon,authenticated;
revoke all on function public.stage_statement(uuid,uuid,text,text,jsonb,jsonb),public.commit_statement(uuid,uuid,jsonb),public.correct_statement_line(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.stage_statement(uuid,uuid,text,text,jsonb,jsonb),public.commit_statement(uuid,uuid,jsonb),public.correct_statement_line(uuid,uuid,text) to authenticated;
notify pgrst,'reload schema';
commit;

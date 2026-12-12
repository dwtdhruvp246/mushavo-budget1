begin;
-- Keep the empty legacy column for older clients that select all price columns.
-- Never migrate or overwrite a populated payment destination without a review.
alter table public.prices add constraint price_instructions_retired check(payment_instructions='');
revoke select on public.prices from public,anon;
revoke select(payment_instructions) on public.prices from public,anon;
grant select(id,plan,cycle,currency,amount,active,included_seats,monthly_seat_price,term_seat_price)
  on public.prices to anon;

create table mushavo_internal.payment_methods (
  key text primary key check(key in ('bank_transfer','ecocash','innbucks','cash','other')),
  label text unique not null,
  position integer unique not null,
  details jsonb not null default '{}' check(jsonb_typeof(details)='object'),
  enabled boolean not null default false,
  revision integer not null default 0
);
insert into mushavo_internal.payment_methods(key,label,position) values
 ('bank_transfer','Bank transfer',1),('ecocash','EcoCash',2),('innbucks','InnBucks',3),('cash','Cash',4),('other','Other',5);
-- Record who changed a destination without retaining old bank or mobile details in the audit log.
create table mushavo_internal.payment_method_changes (
  key text references mushavo_internal.payment_methods(key),
  revision integer not null, enabled boolean not null, changed_at timestamptz not null default now(),
  changed_by uuid references auth.users on delete set null,
  primary key(key,revision)
);
alter table mushavo_internal.payment_methods enable row level security;
alter table mushavo_internal.payment_method_changes enable row level security;
revoke all on mushavo_internal.payment_methods,mushavo_internal.payment_method_changes from public,anon,authenticated,service_role;

create function public.staff_payment_methods() returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  perform mushavo_internal.require_session_role(array['Super Admin']);
  return (select jsonb_agg(to_jsonb(m)-'position' order by m.position) from mushavo_internal.payment_methods m);
end $$;

create function public.save_payment_method(p_key text,p_details jsonb,p_enabled boolean,p_revision integer)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  entry mushavo_internal.payment_methods; fields text[]; field text; val text; normalized jsonb:='{}';
begin
  perform mushavo_internal.require_session_role(array['Super Admin']);
  select * into entry from mushavo_internal.payment_methods where key=p_key for update;
  if not found or p_enabled is null or p_revision is null or jsonb_typeof(p_details) is distinct from 'object' then
    raise exception 'Choose a payment method and check its details.'; end if;
  fields:=case when p_key='bank_transfer' then array['bank','account_name','account_number','branch']
               when p_key in ('ecocash','innbucks') then array['name','number'] else array['instructions'] end;
  for field in select jsonb_object_keys(p_details) loop
    if (field<>'note' and field<>all(fields)) or jsonb_typeof(p_details->field)<>'string' then
      raise exception 'Use only the listed fields for this payment method.'; end if;
    val:=btrim(replace(replace(p_details->>field,E'\r\n',E'\n'),E'\r',E'\n'), E' \t\n');
    if length(val)>(case when field in ('note','instructions') then 1000 when field in ('account_number','number') then 64 else 160 end)
       or (case when field in ('note','instructions') then replace(val,E'\n','') else val end) ~ '[[:cntrl:]]'
       or val ~ U&'[\202A-\202E\2066-\2069]' then
       raise exception 'Check the length and formatting of the payment details.'; end if;
    if val<>'' then normalized:=normalized||jsonb_build_object(field,val); end if;
  end loop;
  if p_enabled and not (normalized ?& fields) then raise exception 'Complete the required details before enabling this method.'; end if;
  if entry.revision<>p_revision then
    if entry.revision=p_revision+1 and entry.enabled=p_enabled and entry.details=normalized then return to_jsonb(entry)-'position'; end if;
    raise sqlstate '40001' using message='This method was changed elsewhere. Refresh and review it before saving.';
  end if;
  if entry.enabled is distinct from p_enabled or entry.details is distinct from normalized then
    update mushavo_internal.payment_methods set details=normalized,enabled=p_enabled,revision=revision+1
      where key=p_key returning * into entry;
    insert into mushavo_internal.payment_method_changes(key,revision,enabled,changed_by)
      values(entry.key,entry.revision,entry.enabled,auth.uid());
  end if;
  return to_jsonb(entry)-'position';
end $$;
revoke all on function public.staff_payment_methods(),public.save_payment_method(text,jsonb,boolean,integer) from public,anon,service_role;
grant execute on function public.staff_payment_methods(),public.save_payment_method(text,jsonb,boolean,integer) to authenticated;

-- Only quote an enabled USD destination on a positive, server-priced purchase.
-- The owner summary carries the labels, never the receiving account numbers.
create function mushavo_internal.enabled_payment_methods(p_currency text,p_details boolean)
returns jsonb language sql stable set search_path='' as $$
  select coalesce(jsonb_agg(case when p_details then to_jsonb(m)-'position'-'enabled'
    else jsonb_build_object('key',m.key,'label',m.label) end order by m.position),'[]'::jsonb)
  from mushavo_internal.payment_methods m where m.enabled and p_currency='USD'
$$;
revoke all on function mushavo_internal.enabled_payment_methods(text,boolean) from public,anon,authenticated,service_role;

create or replace function public.billing_quote(p_workspace uuid,p_price uuid,p_purchase text,p_seats int,p_name text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare result jsonb;
begin
  result:=mushavo_internal.quote_values(p_workspace,p_price,p_purchase,p_seats,p_name,now());
  return result||jsonb_build_object('payment_methods',case when (result->>'amount')::numeric>0
    then mushavo_internal.enabled_payment_methods(result->>'currency',true) else '[]'::jsonb end);
end $$;

alter function public.billing_summary(uuid) set schema mushavo_internal;
revoke all on function mushavo_internal.billing_summary(uuid) from public,anon,authenticated,service_role;
create function public.billing_summary(p_workspace uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare summary jsonb;
begin
  summary:=mushavo_internal.billing_summary(p_workspace);
  if summary->>'role'='Owner' and summary->>'status'<>'Suspended' then
    summary:=summary||jsonb_build_object('payment_methods',mushavo_internal.enabled_payment_methods('USD',false));
  end if;
  return summary;
end $$;
revoke all on function public.billing_summary(uuid) from public,anon,service_role;
grant execute on function public.billing_summary(uuid) to authenticated;

create or replace function public.billing_submit(p_id uuid,p_workspace uuid,p_price uuid,p_purchase text,p_seats int,p_name text,
  p_quote jsonb,p_method text,p_date date,p_ref text,p_notes text,p_proof text)
returns uuid language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare q jsonb; invo public.invoices; amount_due numeric; clock_at timestamptz; options jsonb;
begin
  if p_id is null then raise exception 'Request identifier required'; end if;
  -- Serialize source selection, duplicate-ID retries and independently submitted new-workspace purchases for this buyer.
  perform from public.users where user_id=auth.uid() for update;
  if not found then raise insufficient_privilege; end if;
  perform from public.workspaces where id=p_workspace and owner_id=auth.uid() for update;
  if not found then raise insufficient_privilege; end if;
  select * into invo from public.invoices where id=p_id;
  if found then
    if invo.user_id=auth.uid() and invo.source_workspace_id=p_workspace and invo.price_id=p_price
       and invo.purchase_type=p_purchase and invo.quote_snapshot=(p_quote-'payment_methods') and invo.method is not distinct from nullif(trim(p_method),'')
       and invo.payment_date is not distinct from p_date and invo.reference is not distinct from nullif(trim(p_ref),'')
       and invo.notes is not distinct from nullif(trim(p_notes),'') and invo.proof_path is not distinct from nullif(p_proof,'')
       and (p_quote->>'requested_seats')::int=p_seats and (p_purchase<>'new' or invo.workspace_name=trim(p_name))
       then return p_id; end if;
    raise exception 'Request identifier already used';
  end if;
  perform from public.prices where id=p_price for share;
  clock_at:=(p_quote->>'quoted_at')::timestamptz;
  if clock_at is null or clock_at>now() or clock_at<=now()-interval '15 minutes' then raise exception 'Refresh the expired quote'; end if;
  q:=mushavo_internal.quote_values(p_workspace,p_price,p_purchase,p_seats,p_name,clock_at);
  -- Never copy the bank details into invoice snapshots, backups of invoices or payment history.
  if q is distinct from (p_quote-'payment_methods') or (q->>'expires_at')::timestamptz<=now() then raise exception 'Refresh the changed quote'; end if;
  if p_purchase='seats' and q->>'plan'='Family' and
    (mushavo_internal.quote_values(p_workspace,p_price,p_purchase,p_seats,p_name,now())->>'amount') is distinct from (q->>'amount')
    then raise exception 'Refresh the changed quote'; end if;
  amount_due:=(q->>'amount')::numeric;
  if amount_due>0 then
    perform from mushavo_internal.payment_methods order by position for share;
    options:=mushavo_internal.enabled_payment_methods(q->>'currency',true);
    if coalesce(p_quote->'payment_methods','[]'::jsonb) is distinct from options then
      raise exception 'Payment instructions changed. Refresh the quote before continuing.'; end if;
    -- Keep the legacy reference-entry flow usable while no destinations are configured.
    if p_method is null or (options='[]'::jsonb and p_method not in('EFT','Bank deposit','Cash','Card','Other'))
      or (options<>'[]'::jsonb and not exists(select from jsonb_array_elements(options) m where m->>'label'=p_method))
      then raise exception 'Choose a currently available payment method. If it is missing, open Subscription at mushavobudget.com.'; end if;
  end if;
  if amount_due>0 and (p_date is null or not isfinite(p_date) or p_date>current_date or length(trim(coalesce(p_ref,''))) not between 2 and 240)
    then raise exception 'Enter a payment method, valid date and payment reference'; end if;
  if amount_due=0 and (nullif(p_method,'') is not null or p_date is not null or nullif(p_ref,'') is not null or nullif(p_proof,'') is not null)
    then raise exception 'Payment details do not apply to a no-charge request'; end if;
  if length(coalesce(p_notes,''))>2000 then raise exception 'Notes exceed 2000 characters'; end if;
  if nullif(p_proof,'') is not null and (
    split_part(p_proof,'/',1)<>auth.uid()::text or split_part(p_proof,'/',2)<>p_id::text or
    not exists(select from storage.objects where bucket_id='billing-proofs' and name=p_proof and owner_id=auth.uid()::text))
    then raise exception 'Payment proof unavailable'; end if;
  insert into public.invoices(id,user_id,price_id,plan,cycle,currency,amount,status,reference,workspace_id,source_workspace_id,
    purchase_type,seats,workspace_name,method,payment_date,notes,proof_path,term_start,term_end,quote_snapshot)
  values(p_id,auth.uid(),p_price,q->>'plan',q->>'cycle',q->>'currency',amount_due,'In review',nullif(trim(p_ref),''),
    case when p_purchase<>'new' then p_workspace end,p_workspace,p_purchase,(q->>'seats')::int,q->>'name',nullif(trim(p_method),''),
    p_date,nullif(trim(p_notes),''),nullif(p_proof,''),(q->>'term_start')::timestamptz,(q->>'term_end')::timestamptz,q);
  return p_id;
end $$;

create or replace function public.submit_invoice(p_id uuid,p_ref text)
returns void language plpgsql security definer set search_path='' as $$
declare i public.invoices; updated_quote jsonb;
begin
  perform from public.users where user_id=auth.uid() for update;
  if not found then raise insufficient_privilege; end if;
  if length(trim(coalesce(p_ref,''))) not between 2 and 240 then raise exception 'Enter the payment reference'; end if;
  select * into strict i from public.invoices where id=p_id and user_id=auth.uid() for update;
  if i.status='In review' and i.reference=trim(p_ref) then return; end if;
  if i.status<>'Awaiting payment' then raise exception 'Invoice unavailable'; end if;
  if i.amount>0 and i.currency='USD' then
    perform from mushavo_internal.payment_methods order by position for share;
    if exists(select from mushavo_internal.payment_methods where enabled) then
      raise exception 'Open a new quote in Subscription to select your payment method.';
    end if;
  end if;
  if i.quote_snapshot is not null then
    perform from public.workspaces where id=i.source_workspace_id and owner_id=auth.uid() for update;
    updated_quote:=mushavo_internal.quote_values(i.source_workspace_id,i.price_id,i.purchase_type,
      (i.quote_snapshot->>'requested_seats')::int,i.workspace_name,now());
    if (updated_quote - array['quoted_at','expires_at','term_start','term_end']) <>
        (i.quote_snapshot - array['quoted_at','expires_at','term_start','term_end'])
      then raise exception 'Price or entitlement changed. Request a fresh invoice.'; end if;
  else
    perform from public.workspaces where id=coalesce(i.workspace_id,i.source_workspace_id) and owner_id=auth.uid() and not suspended for update;
    if not found then raise exception 'Workspace unavailable'; end if;
  end if;
  update public.invoices set reference=trim(p_ref),status='In review',quote_snapshot=coalesce(updated_quote,quote_snapshot),
    term_start=coalesce((updated_quote->>'term_start')::timestamptz,term_start),
    term_end=coalesce((updated_quote->>'term_end')::timestamptz,term_end) where id=p_id;
end $$;

create or replace function public.check_app_request()
returns void language plpgsql stable security invoker set search_path='' as $$
declare access_record jsonb; endpoint text;
begin
  if current_user<>'authenticated' then return; end if;
  access_record:=public.app_access();
  endpoint:=trim(both '/' from coalesce(current_setting('request.path',true),''));
  if (access_record->>'staff_mfa_required')::boolean then
    if endpoint='rpc/app_access' then return; end if;
    if endpoint in ('rpc/staff_navigation','rpc/staff_invoice_detail','rpc/staff_directory_detail','rpc/staff_price_detail','rpc/staff_payment_methods','rpc/save_payment_method')
       or (access_record->>'customer')::boolean is not true then
      raise sqlstate 'PT403' using message='Verify your staff sign-in.', detail='staff_mfa_required';
    end if;
  end if;
  if (access_record->>'customer')::boolean then return; end if;
  if access_record->>'staff_role' is null then
    raise sqlstate 'PT403' using message='Access to this account is unavailable.';
  end if;
  if endpoint not in('rpc/app_access','rpc/staff_navigation','staff','prices','billing_catalog','enquiries','tickets','ticket_messages',
     'invoices','rpc/platform_directory','rpc/staff_grant','rpc/review_invoice','rpc/billing_review','rpc/staff_family_allowance','rpc/customer_access_directory',
     'rpc/staff_invoice_detail','rpc/staff_directory_detail','rpc/staff_price_detail','rpc/staff_payment_methods','rpc/save_payment_method')
    then raise sqlstate 'PT403' using message='This account has staff access. Open the staff console.'; end if;
end $$;
notify pgrst,'reload schema';
commit;

begin;
-- Existing destinations and their change history belong to Zimbabwe only.
-- No other country inherits those accounts. Do not infer location from USD.
create function mushavo_internal.valid_payment_country(code text) returns boolean
language sql immutable set search_path='' as $$
  select coalesce(code=any(string_to_array('AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW',' ')),false)
$$;

alter table mushavo_internal.payment_method_changes
  drop constraint payment_method_changes_key_fkey,
  drop constraint payment_method_changes_pkey,
  add column country text not null default 'ZW';
alter table mushavo_internal.payment_methods
  drop constraint payment_methods_pkey,
  drop constraint payment_methods_label_key,
  drop constraint payment_methods_position_key,
  add column country text not null default 'ZW',
  add primary key(country,key),
  add unique(country,label), add unique(country,position),
  add check(mushavo_internal.valid_payment_country(country)),
  add check(country='ZW' or key not in ('ecocash','innbucks'));
alter table mushavo_internal.payment_methods alter column country drop default;
alter table mushavo_internal.payment_method_changes
  alter column country drop default,
  add primary key(country,key,revision),
  add foreign key(country,key) references mushavo_internal.payment_methods(country,key);

-- Render new countries as empty drafts without creating data on read.
create function mushavo_internal.payment_templates(p_country text)
returns table(key text,label text,"position" int) language sql immutable set search_path='' as $$
  select * from (values ('bank_transfer','Bank transfer',1),('ecocash','EcoCash',2),
    ('innbucks','InnBucks',3),('cash','Cash',4),('other','Other',5)) v
  where p_country='ZW' or v.column1 not in ('ecocash','innbucks')
$$;
revoke all on function mushavo_internal.payment_templates(text),mushavo_internal.valid_payment_country(text)
  from public,anon,authenticated,service_role;

-- Retire the global signatures so stale clients cannot edit the wrong market.
drop function public.staff_payment_methods();
drop function public.save_payment_method(text,jsonb,boolean,integer);
drop function mushavo_internal.enabled_payment_methods(text,boolean);
drop function public.billing_quote(uuid,uuid,text,int,text);

create function public.staff_payment_methods(p_country text) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  perform mushavo_internal.require_session_role(array['Super Admin']);
  if not mushavo_internal.valid_payment_country(p_country) then
    raise invalid_parameter_value using message='Select a valid payment country.'; end if;
  return (select jsonb_agg(jsonb_build_object('country',p_country,'key',t.key,'label',t.label,
      'enabled',coalesce(m.enabled,false),'revision',coalesce(m.revision,0),'details',coalesce(m.details,'{}'::jsonb)) order by t.position)
    from mushavo_internal.payment_templates(p_country) t
    left join mushavo_internal.payment_methods m on m.country=p_country and m.key=t.key);
end $$;

create function public.save_payment_method(p_key text,p_details jsonb,p_enabled boolean,p_revision integer,p_country text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  entry mushavo_internal.payment_methods; fields text[]; field text; val text; normalized jsonb:='{}';
begin
  perform mushavo_internal.require_session_role(array['Super Admin']);
  if not mushavo_internal.valid_payment_country(p_country)
     or not exists(select from mushavo_internal.payment_templates(p_country) t where t.key=p_key) then
    raise invalid_parameter_value using message='Choose an available method for this country.'; end if;
  -- Serialize an initial activation even if no row exists yet.
  perform pg_advisory_xact_lock(412026,hashtext(p_country));
  insert into mushavo_internal.payment_methods(country,key,label,position)
    select p_country,t.key,t.label,t.position from mushavo_internal.payment_templates(p_country) t where t.key=p_key
    on conflict(country,key) do nothing;
  select * into entry from mushavo_internal.payment_methods where country=p_country and key=p_key for update;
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
      where country=p_country and key=p_key returning * into entry;
    insert into mushavo_internal.payment_method_changes(country,key,revision,enabled,changed_by)
      values(p_country,entry.key,entry.revision,entry.enabled,auth.uid());
  end if;
  return to_jsonb(entry)-'position';
end $$;
revoke all on function public.staff_payment_methods(text),public.save_payment_method(text,jsonb,boolean,integer,text) from public,anon,service_role;
grant execute on function public.staff_payment_methods(text),public.save_payment_method(text,jsonb,boolean,integer,text) to authenticated;

create function mushavo_internal.enabled_payment_methods(p_currency text,p_country text)
returns jsonb language sql stable set search_path='' as $$
  select coalesce(jsonb_agg(to_jsonb(m)-'position'-'enabled' order by m.position),'[]'::jsonb)
  from mushavo_internal.payment_methods m where m.enabled and m.country=p_country and p_currency='USD'
$$;
revoke all on function mushavo_internal.enabled_payment_methods(text,text) from public,anon,authenticated,service_role;

-- Keep a price preview for clients without a chosen country. No list of
-- destinations is returned until an owner chooses where they are paying from.
create function public.billing_quote(p_workspace uuid,p_price uuid,p_purchase text,p_seats int,p_name text,p_country text default null)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare result jsonb;
begin
  result:=mushavo_internal.quote_values(p_workspace,p_price,p_purchase,p_seats,p_name,now());
  if p_country is not null and not mushavo_internal.valid_payment_country(p_country) then
    raise invalid_parameter_value using message='Select a valid payment country.'; end if;
  return result||jsonb_build_object('payment_country',p_country,'payment_methods',case when (result->>'amount')::numeric>0
    then mushavo_internal.enabled_payment_methods(result->>'currency',p_country) else '[]'::jsonb end);
end $$;
revoke all on function public.billing_quote(uuid,uuid,text,int,text,text) from public,anon,service_role;
grant execute on function public.billing_quote(uuid,uuid,text,int,text,text) to authenticated;

create or replace function public.billing_summary(p_workspace uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare summary jsonb;
begin
  summary:=mushavo_internal.billing_summary(p_workspace);
  if summary->>'role'='Owner' and summary->>'status'<>'Suspended' then
    summary:=summary||jsonb_build_object('payment_country_required',true,'payment_methods','[]'::jsonb);
  end if;
  return summary;
end $$;

create or replace function public.billing_submit(p_id uuid,p_workspace uuid,p_price uuid,p_purchase text,p_seats int,p_name text,
  p_quote jsonb,p_method text,p_date date,p_ref text,p_notes text,p_proof text)
returns uuid language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare q jsonb; invo public.invoices; amount_due numeric; clock_at timestamptz; options jsonb;
  chosen text:=p_quote->>'payment_country';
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
  if chosen is not null and not mushavo_internal.valid_payment_country(chosen) then
    raise invalid_parameter_value using message='Select a valid payment country.'; end if;
  if p_quote ? 'payment_country' then q:=q||jsonb_build_object('payment_country',chosen); end if;
  -- Never copy the bank details into invoice snapshots, backups of invoices or payment history.
  if q is distinct from (p_quote-'payment_methods') or (q->>'expires_at')::timestamptz<=now() then raise exception 'Refresh the changed quote'; end if;
  if p_purchase='seats' and q->>'plan'='Family' and
    (mushavo_internal.quote_values(p_workspace,p_price,p_purchase,p_seats,p_name,now())->>'amount') is distinct from (q->>'amount')
    then raise exception 'Refresh the changed quote'; end if;
  amount_due:=(q->>'amount')::numeric;
  if amount_due>0 then
    if chosen is not null then
      perform pg_advisory_xact_lock_shared(412026,hashtext(chosen));
    elsif q->>'currency'='USD' and exists(select from mushavo_internal.payment_methods where enabled) then
      raise exception 'Choose your payment country on a new quote at mushavobudget.com.';
    end if;
    options:=mushavo_internal.enabled_payment_methods(q->>'currency',chosen);
    if coalesce(p_quote->'payment_methods','[]'::jsonb) is distinct from options then
      raise exception 'Payment instructions changed. Refresh the quote before continuing.'; end if;
    -- A selected country with no published details permits only a reference
    -- arranged with Finance. Older clients see no account details at all.
    if p_method is null or (options='[]'::jsonb and
        (case when chosen is null then p_method not in ('EFT','Bank deposit','Cash','Card','Other') else p_method<>'Other' end))
      or (options<>'[]'::jsonb and not exists(select from jsonb_array_elements(options) m where m->>'label'=p_method))
      then raise exception 'Choose a currently available payment method for your country.'; end if;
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

create or replace function public.staff_invoice_detail(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  access_state jsonb := public.app_access();
  detail jsonb;
begin
  if (access_state->>'staff_role' in ('Finance','Super Admin')) is not true then
    raise insufficient_privilege using message='An authorised finance role and verified session are required.';
  end if;
  select jsonb_build_object(
    'id',i.id,'user_id',i.user_id,'plan',i.plan,'cycle',i.cycle,'currency',i.currency,'amount',i.amount::text,
    'status',i.status,'reference',i.reference,'created_at',i.created_at,'reviewed_at',i.reviewed_at,'receipt',i.receipt,
    'purchase_type',i.purchase_type,'seats',i.seats,'workspace_id',i.workspace_id,
    'workspace_name',coalesce(i.workspace_name,w.name),'source_workspace_id',i.source_workspace_id,'source_workspace_name',src.name,
    'payment_country',i.quote_snapshot->>'payment_country','method',i.method,'payment_date',i.payment_date,'notes',i.notes,'proof_path',i.proof_path,'term_start',i.term_start,
    'term_end',i.term_end,'review_reason',i.review_reason,'payer_name',i.payer_name,
    'account',jsonb_build_object('id',buyer.id,'name',coalesce(nullif(btrim(buyer.raw_user_meta_data->>'full_name'),''),
      nullif(btrim(buyer.raw_user_meta_data->>'name'),'')),'email',buyer.email,
      'profile_available',case when access_state->>'staff_role'='Super Admin' then buyer.deleted_at is null
        and buyer.email is not null and exists(select from public.users c where c.user_id=buyer.id) end),
    'reviewer',case when reviewer.id is not null then jsonb_build_object('id',reviewer.id,
      'name',coalesce(nullif(btrim(reviewer.raw_user_meta_data->>'full_name'),''),nullif(btrim(reviewer.raw_user_meta_data->>'name'),'')),
      'email',reviewer.email) end
  ) into detail
  from public.invoices i
    join auth.users buyer on buyer.id=i.user_id
    left join auth.users reviewer on reviewer.id=i.reviewed_by
    left join public.workspaces w on w.id=i.workspace_id
    left join public.workspaces src on src.id=i.source_workspace_id
  where i.id=p_id;
  if detail is null then raise sqlstate 'PT404' using message='Invoice unavailable.'; end if;
  return detail || jsonb_build_object('role',access_state->>'staff_role','customer',access_state->'customer');
end $$;

notify pgrst,'reload schema';
commit;

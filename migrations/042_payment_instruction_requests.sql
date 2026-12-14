begin;

-- This private owner request is separate from public contact and Support.
-- The verified reply address is read at review time, never copied here.
create table mushavo_internal.payment_instruction_requests (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users on delete cascade,
  workspace_id uuid not null references public.workspaces on delete cascade,
  plan text not null check(plan in ('Personal','Family','Business')),
  cycle text not null check(cycle in ('Monthly','Annual')),
  currency text not null check(public.currency_scale(currency) is not null),
  country text not null check(mushavo_internal.valid_payment_country(country)),
  created_at timestamptz not null default clock_timestamp(),
  closed_at timestamptz,
  closed_by uuid references auth.users on delete set null
);
alter table mushavo_internal.payment_instruction_requests enable row level security;
revoke all on mushavo_internal.payment_instruction_requests from public,anon,authenticated,service_role;
create unique index payment_instruction_open on mushavo_internal.payment_instruction_requests
  (owner_id,workspace_id,plan,cycle,currency,country) where closed_at is null;
create index payment_instruction_recent on mushavo_internal.payment_instruction_requests(owner_id,created_at);
create index payment_instruction_oldest on mushavo_internal.payment_instruction_requests(created_at,id) where closed_at is null;

create function public.request_payment_instructions(
  p_workspace uuid,p_price uuid,p_purchase text,p_seats int,p_name text,p_country text
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  buyer uuid:=auth.uid();
  q jsonb;
begin
  if not mushavo_internal.valid_payment_country(p_country) then
    raise invalid_parameter_value using message='Select a valid payment country.';
  end if;
  -- Serialize duplicate clicks and the rolling limit across this owner's workspaces.
  perform from public.users cu join auth.users u on u.id=cu.user_id
    where cu.user_id=buyer and u.email_confirmed_at is not null and mushavo_internal.is_customer_signup(u)
    for update of cu;
  if not found then
    raise insufficient_privilege using message='Sign in with a confirmed customer email to request instructions.';
  end if;
  perform from public.workspaces w where w.id=p_workspace and w.owner_id=buyer and not w.suspended for share;
  if not found then raise insufficient_privilege using message='The workspace owner must request instructions.'; end if;
  -- Use the same country lock as destination edits in 041. Derive all financial
  -- fields from a fresh server quote, never from a submitted snapshot or message.
  perform pg_advisory_xact_lock_shared(412026,hashtext(p_country));
  q:=public.billing_quote(p_workspace,p_price,p_purchase,p_seats,p_name,p_country);
  if q->>'payment_country' is distinct from p_country or coalesce((q->>'amount')::numeric,0)<=0
    or q->'payment_methods' is distinct from '[]'::jsonb then
    raise sqlstate 'PT400' using message='Refresh your quote to check the payment instructions.';
  end if;
  if exists(select from mushavo_internal.payment_instruction_requests r
    where r.owner_id=buyer and r.workspace_id=p_workspace and r.country=p_country and r.closed_at is null
      and r.plan=q->>'plan' and r.cycle=q->>'cycle' and r.currency=q->>'currency') then
    return '{"requested":true}'::jsonb;
  end if;
  if (select count(*) from mushavo_internal.payment_instruction_requests
      where owner_id=buyer and created_at>statement_timestamp()-interval '1 hour')>=4 then
    raise sqlstate 'PT429' using message='You can make four new payment instruction requests per hour. Please try again later.';
  end if;
  insert into mushavo_internal.payment_instruction_requests(owner_id,workspace_id,plan,cycle,currency,country)
    values(buyer,p_workspace,q->>'plan',q->>'cycle',q->>'currency',p_country);
  return '{"requested":true}'::jsonb;
end $$;

-- Preserve the invoice page, total, roles and existing MFA check from 025.
-- Only the first page includes requests. No private quote details or notes.
alter function public.staff_finance_navigation(integer) set schema mushavo_internal;
revoke all on function mushavo_internal.staff_finance_navigation(integer) from public,anon,authenticated,service_role;
create function public.staff_finance_navigation(p_offset integer)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare result jsonb;
begin
  result:=mushavo_internal.staff_finance_navigation(p_offset);
  return result || (
    with open_requests as materialized (
      select r.id,u.email,r.plan,r.cycle,r.currency,r.country,r.created_at
        from mushavo_internal.payment_instruction_requests r
        join public.users cu on cu.user_id=r.owner_id
        join auth.users u on u.id=cu.user_id and u.email_confirmed_at is not null and mushavo_internal.is_customer_signup(u)
        join public.workspaces w on w.id=r.workspace_id and w.owner_id=r.owner_id and not w.suspended
        where r.closed_at is null
    ), page as (
      select * from open_requests where greatest(0,coalesce(p_offset,0))=0 order by created_at,id limit 50
    )
    select jsonb_build_object('payment_request_count',(select count(*) from open_requests),
      'payment_requests',coalesce(jsonb_agg(to_jsonb(page) order by created_at,id),'[]'::jsonb)) from page
  );
end $$;

create function public.close_payment_request(p_id uuid) returns void
language plpgsql security definer set search_path='' as $$
begin
  perform mushavo_internal.require_session_role(array['Finance','Super Admin']);
  update mushavo_internal.payment_instruction_requests
    set closed_at=clock_timestamp(),closed_by=auth.uid() where id=p_id and closed_at is null;
  if not found and not exists(select from mushavo_internal.payment_instruction_requests where id=p_id) then
    raise sqlstate 'PT404' using message='Payment request unavailable.';
  end if;
end $$;
revoke all on function public.request_payment_instructions(uuid,uuid,text,int,text,text),
  public.staff_finance_navigation(integer),public.close_payment_request(uuid) from public,anon,authenticated,service_role;
grant execute on function public.request_payment_instructions(uuid,uuid,text,int,text,text),
  public.staff_finance_navigation(integer),public.close_payment_request(uuid) to authenticated;

create or replace function public.check_app_request()
returns void language plpgsql stable security invoker set search_path='' as $$
declare access_record jsonb; endpoint text;
begin
  if current_user<>'authenticated' then return; end if;
  access_record:=public.app_access();
  endpoint:=trim(both '/' from coalesce(current_setting('request.path',true),''));
  if (access_record->>'staff_mfa_required')::boolean then
    if endpoint='rpc/app_access' then return; end if;
    if endpoint in ('rpc/staff_navigation','rpc/staff_finance_navigation','rpc/close_payment_request','rpc/staff_invoice_detail','rpc/staff_directory_detail','rpc/staff_price_detail','rpc/staff_payment_methods','rpc/save_payment_method')
       or (access_record->>'customer')::boolean is not true then
      raise sqlstate 'PT403' using message='Verify your staff sign-in.', detail='staff_mfa_required';
    end if;
  end if;
  if (access_record->>'customer')::boolean then return; end if;
  if access_record->>'staff_role' is null then
    raise sqlstate 'PT403' using message='Access to this account is unavailable.';
  end if;
  if endpoint not in('rpc/app_access','rpc/staff_navigation','rpc/staff_finance_navigation','rpc/close_payment_request','staff','prices','billing_catalog','enquiries','tickets','ticket_messages',
     'invoices','rpc/platform_directory','rpc/staff_grant','rpc/review_invoice','rpc/billing_review','rpc/staff_family_allowance','rpc/customer_access_directory',
     'rpc/staff_invoice_detail','rpc/staff_directory_detail','rpc/staff_price_detail','rpc/staff_payment_methods','rpc/save_payment_method')
    then raise sqlstate 'PT403' using message='This account has staff access. Open the staff console.'; end if;
end $$;
notify pgrst,'reload schema';
commit;

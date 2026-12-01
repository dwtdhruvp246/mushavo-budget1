begin;

-- This is a staff view of one published offer. Use the same price and feature
-- catalogue as Subscription. The table policies also apply to this read.
create function public.staff_price_detail(p_id uuid) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare
  access_state jsonb := public.app_access();
  price jsonb;
  catalog jsonb;
begin
  if access_state->>'staff_role' = 'Super Admin' then
    select jsonb_build_object('id',p.id,'plan',p.plan,'cycle',p.cycle,'currency',p.currency,
        'amount',p.amount::text,'included_seats',p.included_seats,'monthly_seat_price',p.monthly_seat_price::text,
        'term_seat_price',p.term_seat_price::text,'payment_instructions',p.payment_instructions),
      case when c.plan is not null then jsonb_build_object('plan',c.plan,'title',c.title,'description',c.description,
        'item_limit',c.item_limit,'included_seats',c.included_seats,'features',c.features,'available',c.available) end
    into price,catalog
    from public.prices p left join public.billing_catalog c on c.plan=p.plan
    where p.id=p_id and p.active;
  end if;
  return jsonb_build_object('role',access_state->'staff_role','customer',access_state->'customer',
                            'record',price,'catalog',catalog);
end $$;
revoke all on function public.staff_price_detail(uuid) from public,anon,authenticated;
grant execute on function public.staff_price_detail(uuid) to authenticated;

-- Staff-only sessions can open the price detail through the same MFA gate as
-- the other staff record readers. The reader then checks the live assignment.
create or replace function public.check_app_request()
returns void language plpgsql stable security invoker set search_path='' as $$
declare access_record jsonb; endpoint text;
begin
  if current_user<>'authenticated' then return; end if;
  access_record:=public.app_access();
  endpoint:=trim(both '/' from coalesce(current_setting('request.path',true),''));
  if (access_record->>'staff_mfa_required')::boolean then
    if endpoint='rpc/app_access' then return; end if;
    if endpoint in ('rpc/staff_navigation','rpc/staff_invoice_detail','rpc/staff_directory_detail','rpc/staff_price_detail')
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
     'rpc/staff_invoice_detail','rpc/staff_directory_detail','rpc/staff_price_detail')
    then raise sqlstate 'PT403' using message='This account has staff access. Open the staff console.'; end if;
end $$;
notify pgrst,'reload schema';
commit;

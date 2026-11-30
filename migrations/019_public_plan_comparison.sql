begin;

-- Publish the same feature catalogue as Subscription with just the fields a
-- visitor needs. Keep direct catalogue access restricted to signed-in users.
create function public.public_plan_comparison()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'plans', coalesce((
      select jsonb_agg(jsonb_build_object(
        'plan', c.plan, 'features', c.features, 'item_limit', c.item_limit,
        'included_seats', c.included_seats) order by k.ordinal)
      from (values ('Free',1),('Personal',2),('Family',3),('Business',4)) k(plan,ordinal)
      join public.billing_catalog c on c.plan=k.plan
    ), '[]'::jsonb),
    'prices', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', p.id, 'plan', p.plan, 'cycle', p.cycle, 'currency', p.currency,
        'amount', p.amount::text, 'decimal_value', p.amount::text,
        'included_seats', p.included_seats) order by p.plan,p.cycle,p.currency)
      from public.prices p
      where p.active and p.plan in ('Personal','Family','Business')
    ), '[]'::jsonb)
  );
$$;
revoke all on function public.public_plan_comparison() from public,anon,authenticated;
grant execute on function public.public_plan_comparison() to anon,authenticated;

notify pgrst,'reload schema';
commit;

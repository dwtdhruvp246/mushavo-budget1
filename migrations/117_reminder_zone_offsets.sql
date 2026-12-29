begin;
-- Keep the original identifiers for saved preferences and older clients.
-- The clock and time zone rules are the same ones used to select due bills.
create function public.reminder_zone_offsets(p_at timestamptz default statement_timestamp())
returns jsonb language sql stable strict security invoker set search_path='' as $$
  select jsonb_agg(jsonb_build_object(
    'zone',z.name,
    'minutes',round(extract(epoch from (timezone(z.name,p_at)-timezone('UTC',p_at)))/60)::integer
  ) order by z.name collate pg_catalog."C")
  from pg_catalog.pg_timezone_names z
$$;
revoke all on function public.reminder_zone_offsets(timestamptz) from public,anon,authenticated,service_role;
grant execute on function public.reminder_zone_offsets(timestamptz) to authenticated;
notify pgrst,'reload schema';
commit;

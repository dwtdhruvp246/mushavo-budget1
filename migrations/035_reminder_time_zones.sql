begin;

create function public.reminder_time_zones() returns text[]
language sql stable security invoker set search_path = '' as $$
  select array_agg(name order by name collate pg_catalog."C")
  from pg_catalog.pg_timezone_names;
$$;
revoke all on function public.reminder_time_zones() from public, anon, authenticated;
grant execute on function public.reminder_time_zones() to authenticated;

notify pgrst, 'reload schema';
commit;

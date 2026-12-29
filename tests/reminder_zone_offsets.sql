-- All reminder identifiers, including saved aliases, at the same instant.
begin;
set local plpgsql.check_asserts=on;
set local timezone='Pacific/Chatham';
do $$begin
  assert has_function_privilege('authenticated','public.reminder_zone_offsets(timestamptz)','execute');
  assert not has_function_privilege('anon','public.reminder_zone_offsets(timestamptz)','execute');
  assert not has_function_privilege('service_role','public.reminder_zone_offsets(timestamptz)','execute');
end$$;
set local role authenticated;
do $$
declare
  zones text[]:=public.reminder_time_zones();
  result jsonb:=public.reminder_zone_offsets();
  winter jsonb;
  summer jsonb;
begin
  assert (select array_agg(x.zone order by x.zone collate pg_catalog."C")
    from jsonb_to_recordset(result) as x(zone text,minutes int))=zones;
  assert not exists(select from jsonb_to_recordset(result) as x(zone text,minutes int)
    left join pg_catalog.pg_timezone_names z on z.name=x.zone
    where z.name is null or x.minutes is null or abs(x.minutes)>840
       or make_interval(mins=>x.minutes)<>z.utc_offset);
  select jsonb_object_agg(x.zone,x.minutes) into winter
    from jsonb_to_recordset(public.reminder_zone_offsets('2027-01-15 12:00Z')) x(zone text,minutes int);
  select jsonb_object_agg(x.zone,x.minutes) into summer
    from jsonb_to_recordset(public.reminder_zone_offsets('2027-07-15 12:00Z')) x(zone text,minutes int);
  assert winter @> '{"UTC":0,"Africa/Harare":120,"Africa/Johannesburg":120,"Asia/Kathmandu":345,"America/St_Johns":-210,"America/New_York":-300,"Pacific/Chatham":825,"Europe/London":0}';
  assert summer @> '{"UTC":0,"Africa/Harare":120,"Africa/Johannesburg":120,"Asia/Kathmandu":345,"America/St_Johns":-150,"America/New_York":-240,"Pacific/Chatham":765,"Europe/London":60}';
  assert summer->'America/New_York'=summer->'US/Eastern';
end$$;
rollback;

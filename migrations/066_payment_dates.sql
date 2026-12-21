begin;

-- The user supplies a calendar date and the browser's zone, never the clock.
-- Keep subscription terms, audit timestamps and Business operating days intact.
-- Older clients or unknown zone identifiers retain UTC payment validation.
create or replace function mushavo_internal.payment_day(p_instant timestamptz)
returns date language plpgsql stable security invoker set search_path='' as $$
declare
  headers text := nullif(current_setting('request.headers',true),'');
  zone_name text;
begin
  if headers is not null then
    zone_name := substring(headers::jsonb->>'x-client-info' from '^mushavo-budget/1 tz=([A-Za-z0-9_+/-]{1,80})$');
    if zone_name is not null and zone_name like '%/%'
       and exists(select 1 from pg_catalog.pg_timezone_names where name=zone_name) then
      return (p_instant at time zone zone_name)::date;
    end if;
  end if;
  return (p_instant at time zone 'UTC')::date;
end $$;
revoke all on function mushavo_internal.payment_day(timestamptz) from public,anon,authenticated,service_role;

-- Keep each function's exact parameters, permissions, locks and existing
-- validations. Replace the one paid-date comparison in each canonical writer.
-- Both record_purchase and record_payment delegate to pay_installment.
-- The payer-name billing overload delegates to the twelve-argument version.
do $migration$
declare
  writer regprocedure;
  definition text;
  old_guard constant text := 'p_date>current_date';
  new_guard constant text := 'p_date>mushavo_internal.payment_day(statement_timestamp())';
begin
  foreach writer in array array[
    'public.pay_installment(uuid,uuid,date,date,numeric,text,text,uuid,text,bigint)'::regprocedure,
    'public.edit_personal_payment(uuid,integer,uuid,numeric,date,text,text,text,text,text)'::regprocedure,
    'public.post_cashbook_payment(uuid,uuid,uuid,uuid,date,bigint,uuid,numeric,date,text,text,text,text,uuid,numeric)'::regprocedure,
    'public.billing_submit(uuid,uuid,uuid,text,integer,text,jsonb,text,date,text,text,text)'::regprocedure
  ] loop
    select pg_catalog.pg_get_functiondef(oid) into strict definition
    from pg_catalog.pg_proc where oid=writer and prosecdef;
    if strpos(definition,old_guard)=0 and array_length(string_to_array(definition,new_guard),1)=2 then
      continue;
    end if;
    if array_length(string_to_array(definition,old_guard),1)<>2 or strpos(definition,new_guard)>0 then
      raise exception 'Review changed payment date guard in %',writer;
    end if;
    execute replace(definition,old_guard,new_guard);
  end loop;
end $migration$;

notify pgrst,'reload schema';
commit;

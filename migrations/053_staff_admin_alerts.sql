begin;

-- Only a Super Admin may read these kinds through staff_notifications.
-- Record the change, never the identity of a staff member or a payment destination.
create function mushavo_internal.staff_config_changed()
returns trigger language plpgsql security definer set search_path='' as $$
declare
  kind text := tg_argv[0];
  label text := case tg_op when 'INSERT' then 'added' when 'UPDATE' then 'changed' else 'removed' end;
  meta jsonb;
begin
  case kind
    when 'role' then
      if tg_op='UPDATE' and old.role=new.role and old.user_id=new.user_id then return null; end if;
      meta:=jsonb_build_object('change',label,'role',coalesce(new.role,old.role));
      if tg_op='UPDATE' then meta:=meta||jsonb_build_object('previous',old.role); end if;
    when 'method' then
      meta:=jsonb_build_object('country',new.country,'method',new.key,'enabled',new.enabled);
    when 'plan' then
      meta:=jsonb_build_object('plan',new.plan,'available',new.available);
    when 'price' then
      if tg_op='UPDATE' and old is not distinct from new then return null; end if;
      meta:=jsonb_build_object('change',label,'plan',coalesce(new.plan,old.plan),
        'cycle',coalesce(new.cycle,old.cycle),'currency',coalesce(new.currency,old.currency),
        'active',coalesce(new.active,false),'price_id',coalesce(new.id,old.id));
  end case;
  perform mushavo_internal.staff_alert(kind,gen_random_uuid()::text,clock_timestamp(),meta);
  return null;
exception when others then
  -- Keep staff access and catalogue writes independent of a notification outage.
  raise warning 'Could not log staff configuration alert (% / %)',kind,sqlstate;
  return null;
end $$;
revoke all on function mushavo_internal.staff_config_changed() from public,anon,authenticated,service_role;

create trigger staff_role_alert after insert or update or delete on public.staff
  for each row execute function mushavo_internal.staff_config_changed('role');
-- This ledger gets one insert per saved revision, even if the client retries.
create trigger staff_method_alert after insert on mushavo_internal.payment_method_changes
  for each row execute function mushavo_internal.staff_config_changed('method');
create trigger staff_price_alert after insert or update or delete on public.prices
  for each row execute function mushavo_internal.staff_config_changed('price');
create trigger staff_plan_alert after update of available on public.billing_catalog
  for each row when (old.available is distinct from new.available)
  execute function mushavo_internal.staff_config_changed('plan');

-- Count transitions to a terminal error, grouped by service and UTC day. Never
-- retry a delivery here. The source queues contain private data and age out.
create table mushavo_internal.staff_delivery_totals (
  day date not null,
  kind text not null check(kind in ('payment_mail','subscription_mail','reminder_mail')),
  failed bigint not null, unknown bigint not null, primary key(day,kind)
);
alter table mushavo_internal.staff_delivery_totals enable row level security;
revoke all on mushavo_internal.staff_delivery_totals from public,anon,authenticated,service_role;

create function mushavo_internal.staff_delivery_problem()
returns trigger language plpgsql security definer set search_path='' as $$
declare
  stamp timestamptz := clock_timestamp();
  totals mushavo_internal.staff_delivery_totals;
begin
  if tg_op='UPDATE' and old.state in ('failed','unknown') then return null; end if;
  insert into mushavo_internal.staff_delivery_totals as t(day,kind,failed,unknown)
    values((stamp at time zone 'UTC')::date,tg_argv[0],(new.state='failed')::int,(new.state='unknown')::int)
    on conflict(day,kind) do update set failed=t.failed+excluded.failed,unknown=t.unknown+excluded.unknown
    returning * into totals;
  perform mushavo_internal.staff_alert(totals.kind,to_char(totals.day,'YYYY-MM-DD'),stamp,
    jsonb_build_object('day',totals.day,'failed',totals.failed,'unknown',totals.unknown));
  return null;
exception when others then
  -- Never roll back the mail worker's acknowledgement or expose its payload.
  raise warning 'Could not log staff delivery alert (% / %)',tg_argv[0],sqlstate;
  return null;
end $$;
revoke all on function mushavo_internal.staff_delivery_problem() from public,anon,authenticated,service_role;

create trigger staff_payment_mail_alert after insert or update of state on mushavo_internal.payment_mail
  for each row when (new.state in ('failed','unknown'))
  execute function mushavo_internal.staff_delivery_problem('payment_mail');
create trigger staff_subscription_mail_alert after insert or update of state on mushavo_internal.subscription_mail
  for each row when (new.state in ('failed','unknown'))
  execute function mushavo_internal.staff_delivery_problem('subscription_mail');
create trigger staff_reminder_mail_alert after insert or update of state on mushavo_internal.reminder_deliveries
  for each row when (new.state in ('failed','unknown'))
  execute function mushavo_internal.staff_delivery_problem('reminder_mail');

-- Publish only completed UTC days, once, with no writes on signup or approval.
-- The first window starts at installation. No historical events are replayed.
create table mushavo_internal.staff_digest_cursor (
  singleton boolean primary key default true check(singleton),
  since timestamptz not null default clock_timestamp()
);
alter table mushavo_internal.staff_digest_cursor enable row level security;
revoke all on mushavo_internal.staff_digest_cursor from public,anon,authenticated,service_role;
insert into mushavo_internal.staff_digest_cursor default values;

create function mushavo_internal.publish_staff_digest()
returns void language plpgsql security invoker set search_path='' set timezone='UTC' as $$
declare
  first_at timestamptz;
  until_at timestamptz := date_trunc('day',now());
  row_data record;
begin
  select since into first_at from mushavo_internal.staff_digest_cursor
    where singleton and since<until_at for update skip locked;
  if not found then return; end if;
  -- An Auth-only identity is not a new customer. A restored customer grant on
  -- an existing login must not count that older registration a second time.
  for row_data in
    select a.created_at::date as day,count(*) as registrations
    from auth.users a join public.users u on u.user_id=a.id
    where a.created_at>=first_at and a.created_at<until_at
    group by 1 order by 1
  loop
    perform mushavo_internal.staff_alert('signups',to_char(row_data.day,'YYYY-MM-DD'),clock_timestamp(),
      jsonb_build_object('day',row_data.day,'count',row_data.registrations));
  end loop;
  -- Review time is the date of approval. Retain exact decimal strings in
  -- each original currency, excluding no-charge approvals and draft quotes.
  for row_data in
    select reviewed_at::date as day,currency,count(*) as paid,sum(amount) as total
    from public.invoices where status='Approved' and amount>0 and reviewed_at>=first_at and reviewed_at<until_at
    group by 1,2 order by 1,2
  loop
    perform mushavo_internal.staff_alert('sales',to_char(row_data.day,'YYYY-MM-DD')||':'||row_data.currency,
      clock_timestamp(),jsonb_build_object('day',row_data.day,'currency',row_data.currency,
        'count',row_data.paid,'amount',row_data.total::text));
  end loop;
  update mushavo_internal.staff_digest_cursor set since=until_at where singleton;
end $$;
revoke all on function mushavo_internal.publish_staff_digest() from public,anon,authenticated,service_role;
-- pg_cron is installed by 034. The hourly check catches up after downtime.
select cron.schedule('mushavo-staff-digest','5 * * * *','select mushavo_internal.publish_staff_digest()');
commit;

begin;

-- Old records and staff queue access are preserved. Public clients submit only through the bounded RPC.
alter table public.enquiries alter column name drop not null, alter column country drop not null;
revoke insert on public.enquiries from public, anon, authenticated;
revoke insert (name,email,country,topic,message) on public.enquiries from public, anon, authenticated;
drop policy if exists submit on public.enquiries;

create schema contact_intake;
revoke all on schema contact_intake from public, anon, authenticated;
create table contact_intake.contact_window (
  hour_id bigint not null,
  network_key bytea not null,
  sender_key bytea not null
);
alter table contact_intake.contact_window enable row level security;
revoke all on contact_intake.contact_window from public, anon, authenticated;

create function contact_intake.receive_contact(
  p_request_id uuid, p_email text, p_message text, p_topic text, p_name text, p_country text
) returns void language plpgsql security definer set search_path = '' as $$
declare
  reply_to text;
  note text;
  name_given text;
  region text;
  stamp timestamptz;
  this_hour bigint;
  origin_address inet;
  origin_subnet text := 'unknown';
  network_fingerprint bytea;
  sender_fingerprint bytea;
  limited boolean;
  retry_minutes integer;
begin
  if octet_length(p_message)>20000 or octet_length(p_name)>480 or octet_length(p_email)>1016
    or octet_length(p_country)>400 or octet_length(p_topic)>80 then
    raise sqlstate 'PT413' using message='One of the fields is too long. Please shorten it and try again.';
  end if;
  reply_to := lower(btrim(p_email, E' \t\r\n'));
  note := btrim(p_message, E' \t\r\n');
  name_given := nullif(btrim(p_name, E' \t\r\n'), '');
  region := nullif(btrim(p_country, E' \t\r\n'), '');
  if p_request_id is null or reply_to is null or length(reply_to)>254 or
     reply_to !~ '^[^[:space:]@<>]+@[^[:space:]@<>]+\.[^[:space:]@<>]+$' then
    raise sqlstate 'PT400' using message='Enter a valid reply email.';
  end if;
  if note is null or length(note) not between 10 and 5000 then
    raise sqlstate 'PT400' using message='Use between 10 and 5,000 characters for your message.';
  end if;
  if p_topic is null or p_topic not in
    ('Support','Sales','Subscription renewal','Setup help','Country availability','Partnership','Privacy') then
    raise sqlstate 'PT400' using message='Choose an enquiry topic.';
  end if;
  if length(name_given)>120 or name_given ~ '[[:cntrl:]]' then
    raise sqlstate 'PT400' using message='Use a name of up to 120 characters.';
  end if;
  if p_topic='Country availability' then
    if region is null or length(region)>100 or region ~ '[[:cntrl:]]' then
      raise sqlstate 'PT400' using message='Enter your country or region (up to 100 characters).';
    end if;
  else
    region := null;
  end if;

  -- Supabase's Data API forwards the source address through PostgREST. The shared cap also
  -- applies to traffic with missing, varying or malformed headers and rotating email addresses.
  begin
    origin_address := btrim(split_part(
      nullif(current_setting('request.headers',true),'')::jsonb->>'x-forwarded-for',',',1))::inet;
    if origin_address is not null then
      origin_subnet := network(set_masklen(origin_address, case family(origin_address) when 4 then 32 else 64 end))::text;
    end if;
  exception when invalid_text_representation then
    origin_subnet := 'unknown';
  end;

  -- Serialize just contact admissions so simultaneous submissions cannot overshoot a quota.
  perform pg_advisory_xact_lock(662024,20);
  if exists(select 1 from public.enquiries where id=p_request_id) then return; end if;
  stamp := clock_timestamp();
  this_hour := floor(extract(epoch from stamp) / 3600)::bigint;
  network_fingerprint := sha256(convert_to(this_hour::text || ':' || origin_subnet,'UTF8'));
  sender_fingerprint := sha256(convert_to(this_hour::text || ':' || reply_to,'UTF8'));
  select count(*)>=120 or count(*) filter(where network_key=network_fingerprint)>=12
    or count(*) filter(where sender_key=sender_fingerprint)>=4 into limited
    from contact_intake.contact_window where hour_id=this_hour;
  if limited then
    retry_minutes := ceil(((this_hour+1)*3600-extract(epoch from stamp))/60);
    raise sqlstate 'PT429' using message=format('The contact form has received too many messages. Please try again in %s %s.',
      retry_minutes,case when retry_minutes=1 then 'minute' else 'minutes' end);
  end if;
  delete from contact_intake.contact_window where hour_id<>this_hour;
  insert into contact_intake.contact_window values(this_hour,network_fingerprint,sender_fingerprint);
  insert into public.enquiries(id,name,email,country,topic,message)
    values (p_request_id,name_given,reply_to,region,p_topic,note);
end;
$$;
revoke all on function contact_intake.receive_contact(uuid,text,text,text,text,text) from public,anon,authenticated;
grant usage on schema contact_intake to anon;
grant execute on function contact_intake.receive_contact(uuid,text,text,text,text,text) to anon;

-- The frontend deliberately submits without a customer session, even if the visitor is signed in.
-- Gateway response status counts for this one path separate accepted/replayed, invalid, limited and failed requests.
create function public.submit_contact(
  p_request_id uuid, p_email text, p_message text, p_topic text default 'Support',
  p_name text default null, p_country text default null
) returns void language sql security invoker set search_path = '' as $$
  select contact_intake.receive_contact(p_request_id,p_email,p_message,p_topic,p_name,p_country);
$$;
revoke all on function public.submit_contact(uuid,text,text,text,text,text) from public,anon,authenticated;
grant execute on function public.submit_contact(uuid,text,text,text,text,text) to anon;

notify pgrst, 'reload schema';
commit;

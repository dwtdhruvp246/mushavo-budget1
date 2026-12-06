begin;

create or replace function public.reminder_settings(p_workspace uuid,p_action text,p_zone text,p_time time,p_code text default null) returns text
language plpgsql security definer set search_path='' as $$
declare p public.reminder_preferences; v mushavo_internal.reminder_verification; addr text; hashed bytea; secret text;
  code_number integer; code_digest bytea;
begin
  if auth.uid() is null then raise insufficient_privilege; end if;
  if p_action='off' then
    update public.reminder_preferences set enabled=false,verified_at=null,verified_address_hash=null where workspace_id=p_workspace and recipient=auth.uid() returning * into p;
    update mushavo_internal.reminder_deliveries set state='cancelled',code=null where preference=p.id and state='waiting';
    delete from mushavo_internal.reminder_verification where preference=p.id; return 'disabled';
  end if;
  if not exists(select from public.workspaces w where w.id=p_workspace and w.kind in('Personal','Family') and public.member_role(w.id) is not null
    and mushavo_internal.workspace_writable(w.id)) then raise insufficient_privilege using message='An active workspace is required.'; end if;
  select lower(email) into strict addr from auth.users where id=auth.uid(); hashed:=sha256(convert_to(addr,'UTF8'));
  if p_action='request' then
    if not public.reminder_sender_available() then raise exception 'Email delivery is awaiting Zoho sender authorization.'; end if;
    if not exists(select from pg_timezone_names where name=p_zone) or p_time is null then raise exception 'Choose a valid time and time zone.'; end if;
    insert into public.reminder_preferences(workspace_id,recipient,timezone,local_time) values(p_workspace,auth.uid(),p_zone,p_time)
      on conflict(workspace_id,recipient) do update set timezone=excluded.timezone,local_time=excluded.local_time returning * into p;
    if p.enabled and p.verified_address_hash=hashed then return 'enabled'; end if;
    select * into v from mushavo_internal.reminder_verification where preference=p.id;
    if v.requested_at>now()-interval '2 minutes' and v.address_hash=hashed then return 'pending'; end if;
    if (select count(*) from mushavo_internal.reminder_deliveries where preference=p.id and kind='verify' and local_day>=current_date-1)>=6 then raise exception 'Try verification again tomorrow.'; end if;
    -- The first 20 bits of a random UUID give 1,048,576 equally likely values.
    -- Reject the excess so every six-digit code is equally likely on first issue.
    loop
      code_number := ('x' || left(gen_random_uuid()::text, 5))::bit(20)::integer;
      continue when code_number >= 1000000;
      secret := lpad(code_number::text, 6, '0');
      code_digest := sha256(convert_to(secret, 'UTF8'));
      exit when code_digest is distinct from v.digest;
    end loop;
    insert into mushavo_internal.reminder_verification(preference,digest,address_hash,expires) values(p.id,code_digest,hashed,now()+interval '30 minutes')
      on conflict(preference) do update set digest=excluded.digest,address_hash=excluded.address_hash,expires=excluded.expires,attempts=0,requested_at=now();
    update public.reminder_preferences set enabled=false,verified_at=null,verified_address_hash=null where id=p.id;
    update mushavo_internal.reminder_deliveries set state='cancelled',code=null where preference=p.id and kind='verify' and state='waiting';
    insert into mushavo_internal.reminder_deliveries(preference,local_day,kind,code) values(p.id,current_date,'verify',secret);
    return 'pending';
  elsif p_action='confirm' then
    select * into strict p from public.reminder_preferences where workspace_id=p_workspace and recipient=auth.uid() for update;
    select * into v from mushavo_internal.reminder_verification where preference=p.id for update;
    if v.preference is null or v.expires<=now() or v.attempts>=5 or v.address_hash<>hashed then return 'expired'; end if;
    update mushavo_internal.reminder_verification set attempts=attempts+1 where preference=p.id;
    if v.digest is distinct from sha256(convert_to(upper(trim(p_code)),'UTF8')) then return 'incorrect'; end if;
    update public.reminder_preferences set enabled=true,verified_at=now(),verified_address_hash=hashed where id=p.id;
    update mushavo_internal.reminder_verification set expires=now() where preference=p.id; return 'enabled';
  end if;
  raise exception 'Unknown reminder setting.';
end $$;

commit;

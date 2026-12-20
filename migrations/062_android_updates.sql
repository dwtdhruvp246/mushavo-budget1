begin;

-- The latest revision is the current setting. Each successful change leaves a
-- private audit record, including withdrawals. Never publish by migrating.
create table mushavo_internal.android_release_history (
  revision integer primary key check(revision>=0),
  version text not null,
  mode text not null check(mode in ('off','optional','required')),
  message text not null,
  url text not null,
  changed_by uuid,
  changed_at timestamptz not null default clock_timestamp(),
  check ((revision=0 and changed_by is null and mode='off') or
         (revision>0 and changed_by is not null))
);
alter table mushavo_internal.android_release_history enable row level security;
revoke all on mushavo_internal.android_release_history from public,anon,authenticated,service_role;
insert into mushavo_internal.android_release_history(revision,version,mode,message,url)
  values (0,'','off','','');

-- Read only the newest row, including when it withdraws a previous notice.
-- No login is needed. Do not expose history, the editor, or unpublished fields.
create function mushavo_internal.android_release_notice() returns jsonb
language sql stable security definer set search_path='' as $$
  select case when mode<>'off' then
    jsonb_build_object('version',version,'mode',mode,'message',message,'url',url)
  end from mushavo_internal.android_release_history order by revision desc limit 1;
$$;

create function mushavo_internal.android_release_settings() returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  perform mushavo_internal.require_session_role(array['Super Admin']);
  return (select jsonb_build_object('revision',revision,'version',version,'mode',mode,'message',message,'url',url)
    from mushavo_internal.android_release_history order by revision desc limit 1);
end $$;

create function mushavo_internal.save_android_release(
  p_revision integer,p_version text,p_mode text,p_message text,p_url text
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  previous mushavo_internal.android_release_history%rowtype;
  saved mushavo_internal.android_release_history%rowtype;
  -- Include non-breaking spaces, Unicode line breaks, zero width space and BOM.
  whitespace constant text := U&'\0009\000A\000B\000C\000D\0020\0085\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\200B\2028\2029\202F\205F\3000\FEFF';
begin
  perform mushavo_internal.require_session_role(array['Super Admin']);
  select * into strict previous from mushavo_internal.android_release_history order by revision desc limit 1;
  if p_revision is distinct from previous.revision then
    raise sqlstate '40001' using message='The Android notice changed. Refresh and review it before saving.';
  end if;
  if p_mode='off' then
    -- Withdrawal must still work if the form contains invalid or blank edits.
    p_version:=previous.version;
    p_message:=previous.message;
    p_url:=previous.url;
  else
    if p_mode is null or p_mode not in ('optional','required') then
      raise invalid_parameter_value using message='Choose an Android update mode.';
    end if;
    if p_version is null or p_version collate "C" !~ '^(0|[1-9][0-9]{0,3})([.](0|[1-9][0-9]{0,3})){2}$' then
      raise invalid_parameter_value using message='Enter an Android version such as 1.2.3.';
    end if;
    if p_message is null or char_length(p_message)>400 or btrim(p_message,whitespace)='' then
      raise invalid_parameter_value using message='Enter an update message of 1 to 400 characters.';
    end if;
    if p_url is null or p_url not in (
      'https://mushavobudget.com/downloads/Mushavo-Budget-'||p_version||'.apk',
      'https://github.com/dwtdhruvp246/mushavo-budget1/releases/download/v'||p_version||'/Mushavo-Budget-'||p_version||'.apk'
    ) then
      raise invalid_parameter_value using message='Use the official APK download link for this Android version.';
    end if;
  end if;

  -- Racing writers for the same revision contend for one primary key. Never
  -- overwrite a newer decision, even if it committed after our first read.
  insert into mushavo_internal.android_release_history(revision,version,mode,message,url,changed_by)
    values(p_revision+1,p_version,p_mode,p_message,p_url,auth.uid())
    on conflict(revision) do nothing returning * into saved;
  if not found then
    raise sqlstate '40001' using message='The Android notice changed. Refresh and review it before saving.';
  end if;
  return jsonb_build_object('revision',saved.revision,'version',saved.version,'mode',saved.mode,
    'message',saved.message,'url',saved.url);
end $$;

-- The private schema stays closed to the API roles. SQL-standard RETURN
-- binds each helper at creation time, without granting schema USAGE or
-- exposing a privileged function directly in public.
revoke all on function mushavo_internal.android_release_notice(),mushavo_internal.android_release_settings(),
  mushavo_internal.save_android_release(integer,text,text,text,text) from public,anon,authenticated,service_role;
grant execute on function mushavo_internal.android_release_notice() to anon,authenticated;
grant execute on function mushavo_internal.android_release_settings(),
  mushavo_internal.save_android_release(integer,text,text,text,text) to authenticated;

create function public.android_release_notice() returns jsonb
language sql stable security invoker set search_path=''
return mushavo_internal.android_release_notice();
create function public.android_release_settings() returns jsonb
language sql stable security invoker set search_path=''
return mushavo_internal.android_release_settings();
create function public.save_android_release(
  p_revision integer,p_version text,p_mode text,p_message text,p_url text
) returns jsonb language sql security invoker set search_path=''
return mushavo_internal.save_android_release(p_revision,p_version,p_mode,p_message,p_url);

revoke all on function public.android_release_notice(),public.android_release_settings(),
  public.save_android_release(integer,text,text,text,text) from public,anon,authenticated,service_role;
grant execute on function public.android_release_notice() to anon,authenticated;
grant execute on function public.android_release_settings(),
  public.save_android_release(integer,text,text,text,text) to authenticated;

-- Extend the staff-only and MFA route lists from migration 057. Preserve
-- the Finance report and ticket reply checks. Both private admin functions
-- enforce the current role independently, including for dual staff accounts.
create or replace function public.check_app_request()
returns void language plpgsql stable security invoker set search_path='' as $$
declare access_record jsonb; endpoint text;
begin
  if current_user<>'authenticated' then return; end if;
  access_record:=public.app_access();
  endpoint:=trim(both '/' from coalesce(current_setting('request.path',true),''));
  if (access_record->>'staff_mfa_required')::boolean then
    if endpoint='rpc/app_access' then return; end if;
    if endpoint in ('rpc/staff_navigation','rpc/staff_ticket_reply','rpc/staff_finance_navigation','rpc/staff_finance_report','rpc/close_payment_request','rpc/staff_invoice_detail','rpc/staff_directory_detail','rpc/staff_price_detail','rpc/staff_payment_methods','rpc/save_payment_method',
      'rpc/staff_notifications','rpc/read_staff_notifications','rpc/save_staff_notification_preferences','rpc/staff_alert_detail',
      'rpc/android_release_settings','rpc/save_android_release')
       or (access_record->>'customer')::boolean is not true then
      raise sqlstate 'PT403' using message='Verify your staff sign-in.', detail='staff_mfa_required';
    end if;
  end if;
  if (access_record->>'customer')::boolean then return; end if;
  if access_record->>'staff_role' is null then
    raise sqlstate 'PT403' using message='Access to this account is unavailable.';
  end if;
  if endpoint not in('rpc/app_access','rpc/staff_navigation','rpc/staff_ticket_reply','rpc/staff_finance_navigation','rpc/staff_finance_report','rpc/close_payment_request','staff','prices','billing_catalog','enquiries','tickets','ticket_messages',
     'invoices','rpc/platform_directory','rpc/staff_grant','rpc/review_invoice','rpc/billing_review','rpc/staff_family_allowance','rpc/customer_access_directory',
     'rpc/staff_invoice_detail','rpc/staff_directory_detail','rpc/staff_price_detail','rpc/staff_payment_methods','rpc/save_payment_method',
      'rpc/staff_notifications','rpc/read_staff_notifications','rpc/save_staff_notification_preferences','rpc/staff_alert_detail',
      'rpc/android_release_notice','rpc/android_release_settings','rpc/save_android_release')
    then raise sqlstate 'PT403' using message='This account has staff access. Open the staff console.'; end if;
end $$;
notify pgrst,'reload schema';
commit;

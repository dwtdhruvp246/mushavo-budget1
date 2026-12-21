begin;
do $$begin
 if public.android_push_credentials('wrong') is not null or public.android_push_credentials(null) is not null
    or has_function_privilege('anon','public.android_push_credentials(text)','execute')
    or has_function_privilege('authenticated','public.android_push_credentials(text)','execute')
    or has_function_privilege('authenticated','mushavo_internal.android_push_tick(boolean)','execute')
    or has_function_privilege('service_role','mushavo_internal.android_push_tick(boolean)','execute')
    or not has_function_privilege('service_role','public.android_push_credentials(text)','execute')
    or mushavo_internal.android_push_tick(false) is not null
    or mushavo_internal.android_push_tick(true) is not null then
    raise exception 'Android scheduler not isolated';
 end if;
 if public.android_push_credentials((select decrypted_secret from vault.decrypted_secrets where name='android_push_cron'))
   is distinct from '{}'::jsonb then raise exception 'unexpected Firebase configuration'; end if;
end$$;
rollback;

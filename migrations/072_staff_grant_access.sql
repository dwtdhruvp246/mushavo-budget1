begin;
-- Share the same request-level MFA checks as the existing staff-only actions.
do $guard$
declare
  src text:=pg_get_functiondef('public.check_app_request()'::regprocedure);
  marker constant text:=$match$'rpc/android_inbox','rpc/android_push_test'$match$;
begin
  if array_length(string_to_array(src,marker),1)<>3 or strpos(src,'rpc/staff_grant_preview')>0 then
    raise exception 'Review the staff request allowlist before deploying the grant review flow';
  end if;
  execute replace(src,marker,marker||$extra$,
      'rpc/staff_grant_options','rpc/staff_grant_preview','rpc/staff_grant_apply'$extra$);
end $guard$;
notify pgrst,'reload schema';
commit;

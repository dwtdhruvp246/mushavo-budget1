begin;

-- Leave the Terms version, existing receipts and pending confirmations intact.
-- Both the signed-in review and a fresh signup must name the same Privacy
-- version. An older signup marker cannot acknowledge the updated disclosure.
do $revision$
declare
  endpoint regprocedure;
  src text;
  expected_terms constant text:=$terms$terms constant text:='2026-12-24.1'$terms$;
  old_privacy constant text:=$old$privacy constant text:='2026-12-24.1'$old$;
  new_privacy constant text:=$new$privacy constant text:='2026-12-26.1'$new$;
begin
  foreach endpoint in array array[
    'mushavo_internal.policy_acceptance_status()'::regprocedure,
    'mushavo_internal.record_signup_agreement()'::regprocedure
  ] loop
    src:=pg_get_functiondef(endpoint);
    if array_length(string_to_array(src,expected_terms),1) is distinct from 2 or
       array_length(string_to_array(src,old_privacy),1) is distinct from 2 then
      raise exception 'Unexpected policy versions in %. Check the current release before updating.',endpoint;
    end if;
    execute replace(src,old_privacy,new_privacy);
  end loop;
end $revision$;

notify pgrst,'reload schema';
commit;

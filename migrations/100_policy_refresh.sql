begin;

-- Publish the same pair for a new signup and a signed-in review. Keep
-- historical receipts and pending signups exactly as originally submitted.
-- Confirmation of an older signup records only its original document pair.
do $revision$
declare
  endpoint regprocedure;
  src text;
  old_terms constant text:=$old$terms constant text:='2026-12-21.2'$old$;
  old_privacy constant text:=$old$privacy constant text:='2026-12-21.3'$old$;
  new_terms constant text:=$new$terms constant text:='2026-12-24.1'$new$;
  new_privacy constant text:=$new$privacy constant text:='2026-12-24.1'$new$;
begin
  foreach endpoint in array array[
    'mushavo_internal.policy_acceptance_status()'::regprocedure,
    'mushavo_internal.record_signup_agreement()'::regprocedure
  ] loop
    src:=pg_get_functiondef(endpoint);
    if array_length(string_to_array(src,old_terms),1) is distinct from 2 or
       array_length(string_to_array(src,old_privacy),1) is distinct from 2 then
      raise exception 'Unexpected policy versions in %. Check the current release before updating.',endpoint;
    end if;
    execute replace(replace(src,old_terms,new_terms),old_privacy,new_privacy);
  end loop;
end $revision$;

notify pgrst,'reload schema';
commit;

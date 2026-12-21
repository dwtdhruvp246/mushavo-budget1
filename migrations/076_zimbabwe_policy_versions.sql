begin;

-- Only advance the current document pair. Preserve the session, staff and
-- ownership checks, existing grants and every prior dated acceptance.
do $revise$
declare
  src text:=pg_get_functiondef('mushavo_internal.policy_acceptance_status()'::regprocedure);
  old_terms constant text:=$old$terms constant text:='2026-12-21.1'$old$;
  old_privacy constant text:=$old$privacy constant text:='2026-12-21.2'$old$;
  new_terms constant text:=$new$terms constant text:='2026-12-21.2'$new$;
  new_privacy constant text:=$new$privacy constant text:='2026-12-21.3'$new$;
begin
  if array_length(string_to_array(src,old_terms),1) is distinct from 2 or
     array_length(string_to_array(src,old_privacy),1) is distinct from 2 then
    raise exception 'Review the published policies before changing their versions';
  end if;
  execute replace(replace(src,old_terms,new_terms),old_privacy,new_privacy);
end $revise$;
notify pgrst,'reload schema';
commit;

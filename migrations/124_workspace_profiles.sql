-- Add a self-only, read-only view of existing workspace types to account_context.
-- The selected view cannot grant, create or move a workspace or change a staff role.
begin;
create or replace function mushavo_internal.account_context() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  subject uuid:=auth.uid();
  access jsonb:=public.app_access();
  scope text;
  binding text;
  result jsonb;
  household boolean;
  company boolean;
begin
  if subject is null then raise insufficient_privilege using message='Sign in again.'; end if;
  if (access->>'customer')::boolean is true and (access->>'staff_mfa_required')::boolean is not true then
    select account_type into binding from mushavo_internal.identity_scope where user_id=subject;
  end if;
  if access->>'staff_role' is not null or (access->>'staff_mfa_required')::boolean is true then
    scope:='staff';
  else
    scope:=binding;
  end if;
  if scope is null then raise insufficient_privilege using message='Account access unavailable.'; end if;
  result:=jsonb_build_object('user_id',subject,'account_type',scope);
  if binding='legacy' and mushavo_internal.separated() then
    select bool_or(kind in ('Personal','Family')),bool_or(kind='Business') into household,company from (
      select w.kind from public.workspaces w where w.owner_id=subject
      union all
      select w.kind from public.members m join public.workspaces w on w.id=m.workspace_id where m.user_id=subject
    ) existing;
    result:=result||jsonb_build_object('workspace_profiles',
       array_remove(array[case when household then 'personal' end,case when company then 'business' end],null));
  end if;
  return result;
end $$;
revoke all on function mushavo_internal.account_context() from public,anon,service_role;
grant execute on function mushavo_internal.account_context() to authenticated;
notify pgrst,'reload schema';
commit;

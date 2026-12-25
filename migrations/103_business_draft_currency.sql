-- Keep the existing 091 owner, revision, retry and duplicate-income checks.
-- Draft currency changes take effect only once company setup is complete.
create or replace function public.business_record(p_workspace uuid,p_id uuid,p_action text,p_values jsonb)
returns void language plpgsql security definer set search_path='' as $$
declare actor_id uuid:=auth.uid(); first_post boolean:=false; check_income boolean:=false;
begin
  if p_values->>'setup_draft'='yes' then
    perform from public.workspaces where id=p_workspace and kind='Business' and owner_id=actor_id
      and business_setup_complete and public.workspace_writable(id) for update;
    if not found then raise exception 'Only the owner can record this setup draft.'; end if;
    -- An acknowledged or interrupted retry must still match the original content.
    -- New submissions from an old page cannot fall through as ordinary entries.
    first_post:=not exists(select from mushavo_internal.business_commands where actor=actor_id and request_id=p_id);
    if first_post and not exists(
      select from public.business_setup s where s.workspace_id=p_workspace and s.draft_version=p_id
      and nullif(btrim(s.draft->>'draft_title'),'') is not null
      and p_action in ('Income received','Company expense','Supplier bill')
      and coalesce(nullif(s.draft->>'draft_type',''),'Income received')=p_action
    ) then raise exception 'This setup draft changed or was already recorded. Refresh and review the latest records.'; end if;
    -- Older clients substituted the reporting currency if a draft used a
    -- newly selected currency that was not yet enabled on the workspace.
    -- Check the saved draft under the workspace lock, before any posting.
    if first_post and exists(
      select from public.business_setup s join public.workspaces w on w.id=s.workspace_id
      where s.workspace_id=p_workspace and s.draft_version=p_id
        and nullif(btrim(s.draft->>'draft_currency'),'') is not null
        and not coalesce((s.draft->>'draft_currency')=any(array_prepend(w.currency,w.additional_currencies)),false)
    ) then raise exception 'Enable the saved draft currency in Company details and finish setup before recording this draft.'; end if;
    if not first_post and not exists(
      select from mushavo_internal.business_commands where actor=actor_id and request_id=p_id
        and fingerprint=sha256(convert_to(jsonb_build_array(p_workspace,p_action,p_values)::text,'UTF8'))
    ) then raise exception 'This draft was already recorded with different details. Refresh and check Activity before making changes.'; end if;
  end if;
  -- Only a new command is subject to confirmation. Holding the same company lock
  -- as the existing writer also serializes two finance users submitting together.
  if p_action='Income received' and p_values->>'separate_income' is distinct from 'yes' then
    perform from public.workspaces w where w.id=p_workspace and w.kind='Business'
      and w.business_setup_complete and public.workspace_writable(w.id)
      and public.member_role(w.id) in ('Owner','Reviewer') for update;
    if not found then raise exception 'Company finance access is required.'; end if;
    check_income:=not exists(select from mushavo_internal.business_commands c where c.actor=actor_id and c.request_id=p_id);
  end if;

  perform mushavo_internal.post_business_record(p_workspace,p_id,p_action,p_values);

  -- Use the actual receipt and account, after the usual role, amount, date,
  -- account and period checks. Raising rolls back both ledger rows, the command
  -- ID and any draft changes, so a corrected form can reuse the same key.
  if check_income and exists(
    select from public.business_income n
    join public.business_income i on i.workspace_id=n.workspace_id and i.value_date=n.value_date
      and i.currency=n.currency and i.amount=n.amount and i.voided_at is null and i.id<>n.id
    left join mushavo_internal.business_entries entry_n on entry_n.workspace_id=n.workspace_id and entry_n.kind='income'
      and entry_n.source_id=n.id and entry_n.reversed_at is null
    left join mushavo_internal.business_entries entry_i on entry_i.workspace_id=i.workspace_id and entry_i.kind='income'
      and entry_i.source_id=i.id and entry_i.reversed_at is null
    where n.id=p_id and n.workspace_id=p_workspace
      and entry_n.account_id is not distinct from entry_i.account_id
      and lower(btrim(regexp_replace(i.party,'[[:space:]]+',' ','g')))=
          lower(btrim(regexp_replace(n.party,'[[:space:]]+',' ','g')))
      and lower(regexp_replace(coalesce(i.reference,''),'[[:space:]]+','','g'))=
          lower(regexp_replace(coalesce(n.reference,''),'[[:space:]]+','','g'))
  ) then
    raise exception using errcode='MB412',
      message='Possible duplicate income. Check Activity before saving a separate receipt in the updated app.';
  end if;
  if first_post then
    -- The preceding call cleared the first-record fields in the same transaction.
    update public.business_setup set draft_version=gen_random_uuid() where workspace_id=p_workspace and draft_version=p_id;
  end if;
end$$;
revoke all on function public.business_record(uuid,uuid,text,jsonb) from public,anon,service_role;
grant execute on function public.business_record(uuid,uuid,text,jsonb) to authenticated;

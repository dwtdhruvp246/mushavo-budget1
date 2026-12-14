begin;

-- The existing private payment-proofs bucket is limited to 10 MiB, JPEG,
-- PNG, WebP and PDF. Its original payment-id paths remain readable. The
-- business/ namespace also distinguishes a request from its bill when an
-- owner-entered expense uses the same UUID for both. business_book uses
-- each row's normal visibility rules and includes these paths automatically.
alter table public.requests add column proof_path text;
alter table public.bills add column proof_path text;
alter table public.business_income add column proof_path text;

-- This predicate runs under the Storage caller's own record SELECT policies.
-- The attachment RPC below uses the same eligibility check under its owner
-- privileges, so the write check also binds the precise workspace and creator.
create function mushavo_internal.business_receipt_access(
  p_path text,p_owner text,p_action text,p_workspace uuid default null
) returns boolean language plpgsql volatile security invoker set search_path='' as $$
declare
  actor uuid:=auth.uid(); kind text; target uuid; company uuid;
  linked text; creator_id uuid; editable boolean; access_role text;
begin
  if actor is null or p_path is null or p_path !~
    '^business/(request|bill|income|payment)/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}[.](jpe?g|png|webp|pdf)$'
    then return false; end if;
  kind:=split_part(p_path,'/',2);
  target:=split_part(p_path,'/',3)::uuid;
  if p_action='discard' then
    if p_owner is distinct from actor::text then return false; end if;
    -- Serialize a Storage API cleanup with a late attach of the same object.
    -- This volatile function reads the linked path again after a waiting lock.
    perform pg_advisory_xact_lock(hashtextextended('payment-proofs/'||p_path,0));
  end if;
  if kind='request' then
    select workspace_id,proof_path,creator,status<>'Declined'
      into company,linked,creator_id,editable from public.requests where id=target;
  elsif kind='bill' then
    select workspace_id,proof_path,true into company,linked,editable from public.bills where id=target;
  elsif kind='income' then
    select workspace_id,proof_path,voided_at is null
      into company,linked,editable from public.business_income where id=target;
  else
    select b.workspace_id,p.proof_path,p.voided_at is null
      into company,linked,editable from public.payments p join public.bills b on b.id=p.bill_id where p.id=target;
  end if;
  if not found or public.business_read_role(company) is null then return false; end if;
  if p_action='read' then
    -- Only the uploader may inspect a staged file or a losing upload.
    return linked=p_path or p_owner=actor::text;
  elsif p_action='discard' then
    return linked is distinct from p_path;
  end if;
  access_role:=public.member_role(company);
  if p_owner is distinct from actor::text or not public.workspace_writable(company)
    or (access_role in ('Owner','Reviewer') or
        (access_role='Member' and kind='request' and creator_id=actor)) is not true
    then return false; end if;
  if p_action='stage' then return editable and linked is null; end if;
  if p_action='link' and company=p_workspace then
    if linked=p_path then return true; end if;
    if linked is not null then
      raise exception using errcode='MB409',message='Another receipt is already attached to this record.';
    end if;
    return editable;
  end if;
  return false;
end $$;
revoke all on function mushavo_internal.business_receipt_access(text,text,text,uuid)
  from public,anon,authenticated,service_role;
grant execute on function mushavo_internal.business_receipt_access(text,text,text,uuid) to authenticated;

-- The customer approval guard on payment-proofs from 008 remains restrictive.
-- No update or upsert policy. Restoring missing linked bytes is an operator task.
create policy business_receipt_upload on storage.objects for insert to authenticated with check (
  bucket_id='payment-proofs' and mushavo_internal.business_receipt_access(name,owner_id,'stage')
);
create policy business_receipt_read on storage.objects for select to authenticated using (
  bucket_id='payment-proofs' and mushavo_internal.business_receipt_access(name,owner_id,'read')
);
create policy business_receipt_cleanup on storage.objects for delete to authenticated using (
  bucket_id='payment-proofs' and mushavo_internal.business_receipt_access(name,owner_id,'discard')
);

-- Customers have no direct write privileges on any proof_path column. Link
-- exactly one existing, caller-owned upload without replaying the ledger write.
create function public.attach_business_proof(p_workspace uuid,p_kind text,p_id uuid,p_path text)
returns void language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); meta jsonb; mime text;
begin
  if actor is null or p_workspace is null or p_id is null or p_path is null
    or p_kind is null or p_kind not in ('request','bill','income','payment')
    or split_part(p_path,'/',2)<>p_kind or split_part(p_path,'/',3)<>p_id::text
    then raise exception 'Check the company record and receipt.'; end if;
  perform from public.workspaces w where w.id=p_workspace and w.kind='Business'
    and public.workspace_writable(w.id) and public.member_role(w.id) in ('Owner','Reviewer','Member')
    for update;
  if not found then raise insufficient_privilege using message='Company record unavailable.'; end if;
  perform pg_advisory_xact_lock(hashtextextended('payment-proofs/'||p_path,0));
  select o.metadata into meta from storage.objects o where o.bucket_id='payment-proofs'
    and o.name=p_path and o.owner_id=actor::text;
  if not found then raise exception 'Receipt upload unavailable.'; end if;
  mime:=case split_part(p_path,'.',2) when 'jpg' then 'image/jpeg' when 'jpeg' then 'image/jpeg'
    when 'png' then 'image/png' when 'webp' then 'image/webp' when 'pdf' then 'application/pdf' end;
  if mime is null or meta->>'mimetype' is distinct from mime
    or not (case when meta->>'size' ~ '^[0-9]{1,8}$' then (meta->>'size')::int between 1 and 10485760 else false end)
    then raise exception 'Select a JPEG, PNG, WebP or PDF up to 10 MiB.'; end if;
  if mushavo_internal.business_receipt_access(p_path,actor::text,'link',p_workspace) is not true
    then raise insufficient_privilege using message='Company record unavailable.'; end if;

  -- Keep the record immutable on a retry, including a second submit after a
  -- lost response. A legacy review or payment attachment may be competing here.
  if p_kind='request' then
    update public.requests set proof_path=p_path where id=p_id and proof_path is null and status<>'Declined';
  elsif p_kind='bill' then
    update public.bills set proof_path=p_path where id=p_id and proof_path is null;
  elsif p_kind='income' then
    update public.business_income set proof_path=p_path where id=p_id and proof_path is null and voided_at is null;
  else
    update public.payments set proof_path=p_path where id=p_id and proof_path is null and voided_at is null;
  end if;
  if not found then
    -- Re-evaluate after the row lock so a competing legacy link raises MB409.
    if mushavo_internal.business_receipt_access(p_path,actor::text,'link',p_workspace) is not true
      then raise insufficient_privilege using message='Company record unavailable.'; end if;
  end if;
end $$;
revoke all on function public.attach_business_proof(uuid,text,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.attach_business_proof(uuid,text,uuid,text) to authenticated;

notify pgrst,'reload schema';
commit;

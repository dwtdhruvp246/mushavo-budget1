-- A receipt is staged by its recorder, then linked once to one payment.
-- Shared readers use the ordinary payment RLS rules and only see the linked file.
alter policy read_proof on storage.objects using (
  bucket_id='payment-proofs' and exists (
    select from public.payments p
    where p.id=substring(storage.objects.name from '^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/')::uuid and
      (p.proof_path=storage.objects.name or (p.recorder=(select auth.uid()) and storage.objects.owner_id=(select auth.uid())::text))
  )
);

-- Existing objects and immutable payment history are preserved. New objects can
-- only be staged for a writable bill. Permit restoring the exact linked path.
alter policy upload_proof on storage.objects with check (
  bucket_id='payment-proofs' and exists (
    select from public.payments p join public.bills b on b.id=p.bill_id
    where p.id=substring(storage.objects.name from '^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/')::uuid and p.recorder=(select auth.uid())
      and (p.proof_path is null or p.proof_path=storage.objects.name)
      and public.member_role(b.workspace_id) in ('Owner','Reviewer','Member')
  )
);

-- A failed competing upload can only be discarded after a *different* path
-- won the payment row lock. No unlinked object still eligible for attachment,
-- linked receipt, other recorder's file, or billing invoice qualifies here.
create policy discard_superseded_payment_upload on storage.objects for delete to authenticated using (
  bucket_id='payment-proofs' and owner_id=(select auth.uid())::text and exists (
    select from public.payments p
    where p.id=substring(storage.objects.name from '^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/')::uuid and p.recorder=(select auth.uid())
      and p.proof_path is not null and p.proof_path<>storage.objects.name
  )
);

-- An old workspace-deletion queue entry must not expose or delete a receipt
-- belonging to a later payment that happens to reuse the same identifier.
create or replace function public.family_cleanup_permitted(p_path text)
returns boolean language sql stable security definer set search_path='' as $$
  select exists(select from mushavo_internal.family_receipt_cleanup c where c.owner_id=auth.uid() and c.path=p_path)
    and not exists(select from public.payments p where p.id=substring(p_path from '^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/')::uuid);
$$;
create or replace function public.family_cleanup_paths() returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  delete from mushavo_internal.family_receipt_cleanup c where c.owner_id=auth.uid()
    and not exists(select from storage.objects o where o.bucket_id='payment-proofs' and o.name=c.path);
  return (select coalesce(jsonb_agg(chunk.path),'[]'::jsonb) from (
    select c.path from mushavo_internal.family_receipt_cleanup c where c.owner_id=auth.uid()
      and public.family_cleanup_permitted(c.path) order by c.path limit 100
  ) chunk);
end $$;

create or replace function public.attach_proof(p_id uuid,p_path text)
returns void language plpgsql security definer set search_path='' as $$
declare linked text;
begin
  if p_path is null or split_part(p_path,'/',1)<>p_id::text or
    exists(select from mushavo_internal.family_receipt_cleanup c where c.path=p_path) or not exists (
    select from storage.objects o where o.bucket_id='payment-proofs' and o.name=p_path and o.owner_id=auth.uid()::text
  ) then raise exception 'File unavailable'; end if;
  select p.proof_path into linked from public.payments p join public.bills b on b.id=p.bill_id
    where p.id=p_id and p.recorder=auth.uid() and public.member_role(b.workspace_id) in ('Owner','Reviewer','Member')
    for update of p;
  if not found then raise insufficient_privilege using message='Payment unavailable'; end if;
  if linked=p_path then return; end if;
  if linked is not null then
    raise exception using errcode='MB409',message='Another receipt is already attached to this payment.';
  end if;
  update public.payments set proof_path=p_path where id=p_id;
end $$;

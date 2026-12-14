begin;

-- The request already owns its approval history and access rules. Keep a snapshot
-- alongside the IDs so membership and display name changes cannot rewrite it.
alter table public.requests add column submitter_name text;

-- Older entries only have IDs. Use current names within that same company's
-- roster. Do not infer a reviewer or decision date when neither was recorded.
with roster as (
  select m.workspace_id, m.user_id, nullif(btrim(coalesce(u.raw_user_meta_data->>'full_name',u.email)),'') as name
  from (
    select id as workspace_id, owner_id as user_id from public.workspaces where kind='Business'
    union all
    select m.workspace_id, m.user_id from public.members m
    join public.workspaces w on w.id=m.workspace_id where w.kind='Business'
  ) m join auth.users u on u.id=m.user_id and u.deleted_at is null
), names as (
  select r.id, s.name as submitter, v.name as reviewer
  from public.requests r
  left join roster s on s.workspace_id=r.workspace_id and s.user_id=r.creator
  left join roster v on v.workspace_id=r.workspace_id and v.user_id=r.reviewed_by
  where r.record_type in ('Spending request','Company expense')
)
update public.requests r set submitter_name=n.submitter, reviewer_name=coalesce(r.reviewer_name,n.reviewer)
  from names n where n.id=r.id and (n.submitter is not null or n.reviewer is not null);

-- The existing employee claim trigger continues to own claimant and reimbursement history.
create function mushavo_internal.business_review_names() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  if new.record_type not in ('Spending request','Company expense') or auth.uid() is null then
    return new;
  end if;
  if tg_op='INSERT' then
    select nullif(btrim(name),'') into new.submitter_name from public.roster(new.workspace_id) where id=new.creator;
  end if;
  -- Includes an owner's ready-for-payment expense and the older review_request form.
  if new.status in ('Approved','Declined') and (tg_op='INSERT' or old.status='Pending') then
    new.reviewed_by:=auth.uid();
    new.reviewed_at:=now();
    select nullif(btrim(name),'') into new.reviewer_name from public.roster(new.workspace_id) where id=new.reviewed_by;
  end if;
  return new;
end$$;
revoke all on function mushavo_internal.business_review_names() from public,anon,authenticated,service_role;
create trigger business_review_names before insert or update of status on public.requests
  for each row execute function mushavo_internal.business_review_names();

commit;

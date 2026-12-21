begin;

-- An independent, self-reported plan. These actions do not reserve funds,
-- post Cashbook movements, pay bills or grant subscription entitlements.
create table mushavo_internal.savings_goals (
  id uuid primary key,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null check(length(trim(name)) between 1 and 100),
  currency text not null check(public.currency_scale(currency) is not null),
  target numeric not null check(target>0 and public.valid_currency_amount(currency,target)),
  due_on date check(due_on between date '0001-01-01' and date '9999-12-31'),
  archived boolean not null default false,
  revision integer not null default 1 check(revision>0),
  created_at timestamptz not null default now()
);
create index savings_by_workspace on mushavo_internal.savings_goals(workspace_id,archived,due_on);
create table mushavo_internal.savings_goal_actions (
  request_id uuid primary key,
  goal_id uuid not null references mushavo_internal.savings_goals(id) on delete cascade,
  actor uuid not null,
  revision integer not null check(revision>0),
  action text not null check(action in ('create','edit','add','reduce','archive','reopen')),
  payload jsonb not null,
  delta numeric not null check(case action when 'add' then delta>0 when 'reduce' then delta<0 else delta=0 end),
  recorded_at timestamptz not null default now(),
  unique(goal_id,revision)
);
alter table mushavo_internal.savings_goals enable row level security;
alter table mushavo_internal.savings_goal_actions enable row level security;
revoke all on mushavo_internal.savings_goals,mushavo_internal.savings_goal_actions from public,anon,authenticated,service_role;

-- Use the live workspace role, including admission, invitation verification,
-- expiry and suspension. Personal goals are visible only to their owner.
create function mushavo_internal.savings_goals(p_workspace uuid) returns jsonb
language plpgsql stable security definer set search_path='' set timezone='UTC' as $$
declare who uuid:=auth.uid(); access_role text; items jsonb;
begin
  select public.member_role(w.id) into access_role from public.workspaces w where w.id=p_workspace
    and (w.kind='Family' or (w.kind='Personal' and w.owner_id=who));
  if who is null or access_role is null then raise insufficient_privilege using message='Savings goals are unavailable in this workspace.'; end if;
  select jsonb_agg(jsonb_build_object(
    'id',g.id,'revision',g.revision,'name',g.name,'currency',g.currency,'target',g.target::text,
    'due_on',g.due_on,'archived',g.archived,'saved',amounts.saved::text,'mine',amounts.mine::text,
    'recent',coalesce((select jsonb_agg(jsonb_build_object(
      'at',e.recorded_at,'amount',e.delta::text,'by_me',e.actor=who) order by e.revision desc)
      from (select a.recorded_at,a.delta,a.actor,a.revision from mushavo_internal.savings_goal_actions a
            where a.goal_id=g.id and a.delta<>0 order by a.revision desc limit 5) e),'[]'::jsonb)
  ) order by g.archived,amounts.saved>=g.target,g.due_on nulls last,g.created_at desc,g.id)
  into items
  from mushavo_internal.savings_goals g cross join lateral (
    select coalesce(sum(a.delta),0) as saved,coalesce(sum(a.delta) filter(where a.actor=who),0) as mine
    from mushavo_internal.savings_goal_actions a where a.goal_id=g.id
  ) amounts where g.workspace_id=p_workspace;
  return jsonb_build_object('workspace',p_workspace,'role',access_role,'goals',coalesce(items,'[]'::jsonb));
end $$;

create function mushavo_internal.save_savings_goal(p_workspace uuid,p_request uuid,p_goal uuid,p_revision integer,p_action text,p_values jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  who uuid:=auth.uid(); access_role text; w public.workspaces;
  goal mushavo_internal.savings_goals; prior mushavo_internal.savings_goal_actions;
  code text; title text; deadline date; raw_amount text; amount_value numeric;
  saved numeric; mine numeric; change_value numeric:=0;
begin
  -- Membership changes lock the workspace too. Serialize the access check,
  -- revision check, per-person totals and append in a single transaction.
  perform from public.users where user_id=who for share;
  if not found then raise insufficient_privilege; end if;
  select * into w from public.workspaces where id=p_workspace
    and (kind='Family' or (kind='Personal' and owner_id=who))
    and public.member_role(id) in ('Owner','Reviewer','Member') for no key update;
  if not found then raise insufficient_privilege using message='You cannot change goals in this workspace.'; end if;
  if who<>w.owner_id then
    perform from public.members where workspace_id=p_workspace and user_id=who for share;
  end if;
  access_role:=public.member_role(p_workspace);
  if access_role is null or access_role not in ('Owner','Reviewer','Member')
    or (p_action not in ('add','reduce') and access_role='Member') then
    raise insufficient_privilege using message='You cannot make this change.';
  end if;
  if p_request is null or p_goal is null or p_revision is null or p_revision<0
    or p_action is null or p_action not in ('create','edit','add','reduce','archive','reopen')
    or jsonb_typeof(p_values) is distinct from 'object' then raise exception 'Choose a valid savings action.'; end if;

  select * into prior from mushavo_internal.savings_goal_actions where request_id=p_request;
  if found then
    if prior.actor=who and prior.goal_id=p_goal and prior.action=p_action and prior.payload=p_values
      and prior.revision-1=p_revision and exists(select from mushavo_internal.savings_goals where id=p_goal and workspace_id=p_workspace)
      then return mushavo_internal.savings_goals(p_workspace); end if;
    raise exception 'This request was already used. Refresh your goals.';
  end if;
  if p_action='create' then
    if p_goal<>p_request or p_revision<>0 then raise exception 'Start a new goal.'; end if;
  else
    select * into goal from mushavo_internal.savings_goals where id=p_goal and workspace_id=p_workspace for update;
    if not found or goal.revision<>p_revision or goal.archived is distinct from (p_action='reopen') then
      raise exception 'This goal changed. Return to your goals and try again.';
    end if;
    select coalesce(sum(delta),0),coalesce(sum(delta) filter(where actor=who),0) into saved,mine
      from mushavo_internal.savings_goal_actions where goal_id=p_goal;
  end if;
  if p_action in ('create','edit','add','reduce') then
    code:=p_values->>'currency';
    if public.currency_scale(code) is null or (p_action<>'create' and code is distinct from goal.currency)
      or (p_action='create' and w.kind='Personal' and code<>w.currency and not (code=any(coalesce(w.additional_currencies,'{}'::text[])))) then
      raise exception 'Choose a valid currency for this goal.';
    end if;
    raw_amount:=p_values->>(case when p_action in ('add','reduce') then 'amount' else 'target' end);
    if raw_amount is null or length(raw_amount)>32 or raw_amount!~'^[0-9]+([.][0-9]+)?$' then
      raise exception 'Enter a positive amount in the goal currency.'; end if;
    amount_value:=raw_amount::numeric;
    if amount_value<=0 or not public.valid_currency_amount(code,amount_value) then
      raise exception 'Check the amount and decimal places for %.',code; end if;
  end if;
  if p_action in ('create','edit') then
    title:=regexp_replace(coalesce(p_values->>'name',''),'^[[:space:]]+|[[:space:]]+$','','g');
    if p_values-array['name','currency','target','due_on']<>'{}'::jsonb or jsonb_typeof(p_values->'name') is distinct from 'string'
      or length(title) not between 1 and 100 then raise exception 'Enter a goal name of up to 100 characters.'; end if;
    if p_values->>'due_on' is not null then
      if (p_values->>'due_on')!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'Choose a valid target date.'; end if;
      deadline:=(p_values->>'due_on')::date;
    end if;
    if amount_value<saved then raise exception 'The target cannot be below the amount already recorded.'; end if;
  elsif p_action in ('add','reduce') then
    if p_values-array['currency','amount']<>'{}'::jsonb then raise exception 'Check the contribution.'; end if;
    if p_action='add' and amount_value>goal.target-saved then raise exception 'This exceeds the amount still needed.'; end if;
    if p_action='reduce' and amount_value>mine then raise exception 'You can only reduce your own recorded savings.'; end if;
    change_value:=case when p_action='add' then amount_value else -amount_value end;
  elsif p_values<>'{}'::jsonb then raise exception 'Check the savings action.';
  end if;

  if p_action='create' then
    insert into mushavo_internal.savings_goals(id,workspace_id,name,currency,target,due_on)
      values(p_goal,p_workspace,title,code,amount_value,deadline);
  else
    update mushavo_internal.savings_goals set revision=revision+1,
      name=case when p_action='edit' then title else name end,
      target=case when p_action='edit' then amount_value else target end,
      due_on=case when p_action='edit' then deadline else due_on end,
      archived=(p_action='archive')
      where id=p_goal;
  end if;
  insert into mushavo_internal.savings_goal_actions(request_id,goal_id,actor,revision,action,payload,delta)
    values(p_request,p_goal,who,p_revision+1,p_action,p_values,change_value);
  return mushavo_internal.savings_goals(p_workspace);
end $$;

create function public.savings_goals(p_workspace uuid)
returns jsonb language sql stable security invoker set search_path=''
return mushavo_internal.savings_goals(p_workspace);
create function public.save_savings_goal(p_workspace uuid,p_request uuid,p_goal uuid,p_revision integer,p_action text,p_values jsonb)
returns jsonb language sql security invoker set search_path=''
return mushavo_internal.save_savings_goal(p_workspace,p_request,p_goal,p_revision,p_action,p_values);
revoke all on function public.savings_goals(uuid),mushavo_internal.savings_goals(uuid),
  public.save_savings_goal(uuid,uuid,uuid,integer,text,jsonb),mushavo_internal.save_savings_goal(uuid,uuid,uuid,integer,text,jsonb)
  from public,anon,authenticated,service_role;
grant execute on function public.savings_goals(uuid),mushavo_internal.savings_goals(uuid),
  public.save_savings_goal(uuid,uuid,uuid,integer,text,jsonb),mushavo_internal.save_savings_goal(uuid,uuid,uuid,integer,text,jsonb)
  to authenticated;
notify pgrst,'reload schema';
commit;

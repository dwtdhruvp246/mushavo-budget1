begin;

-- A prompt delay is independent of email consent, saved delivery times and
-- verification challenges. No row is needed until someone chooses Later.
create table mushavo_internal.reminder_prompt_delays (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  recipient uuid not null references public.users(user_id) on delete cascade,
  remind_at timestamptz not null,
  primary key(workspace_id,recipient)
);
create index reminder_prompt_recipient on mushavo_internal.reminder_prompt_delays(recipient);
alter table mushavo_internal.reminder_prompt_delays enable row level security;
revoke all on mushavo_internal.reminder_prompt_delays from public,anon,authenticated,service_role;

create function mushavo_internal.reminder_prompt(p_workspace uuid,p_later boolean)
returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare
  actor uuid:=auth.uid();
  instant timestamptz:=statement_timestamp();
  state jsonb:=public.reminder_status(p_workspace);
  eligible boolean;
  deadline timestamptz;
begin
  -- Use exactly the same Personal/Family membership and verification rules
  -- as the settings dialog, even when called from a previously open screen.
  if actor is null or state is null then
    raise insufficient_privilege using message='Email reminder settings unavailable.';
  end if;
  if p_later is null then raise invalid_parameter_value; end if;

  -- A pending code can still be entered while new deliveries are paused.
  -- Keep the existing Super Admin restriction on automated bill email.
  eligible:=(state->>'active')::boolean and
    not exists(select from public.staff s where s.user_id=actor and s.role='Super Admin') and (
    state->>'status'='pending' or
    (state->>'status' in ('disabled','expired') and public.reminder_sender_available())
  );
  if eligible then
    if p_later then
      -- Repeated clicks or retries from another device keep the original
      -- deadline. Only an elapsed delay can be replaced.
      insert into mushavo_internal.reminder_prompt_delays as previous(workspace_id,recipient,remind_at)
        values(p_workspace,actor,instant+interval '72 hours')
        on conflict(workspace_id,recipient) do update set remind_at=excluded.remind_at
        where previous.remind_at<=instant;
    end if;
    select d.remind_at into deadline from mushavo_internal.reminder_prompt_delays d
      where d.workspace_id=p_workspace and d.recipient=actor and d.remind_at>instant;
  end if;
  return jsonb_build_object('show',eligible and deadline is null,'status',state->>'status',
                            'remind_at',deadline,'server_time',instant);
end $$;

-- Resolve the private helper here without granting private schema access.
create function public.reminder_prompt(p_workspace uuid,p_later boolean default false)
returns jsonb language sql security invoker set search_path=''
return mushavo_internal.reminder_prompt(p_workspace,p_later);
revoke all on function public.reminder_prompt(uuid,boolean),
  mushavo_internal.reminder_prompt(uuid,boolean) from public,anon,authenticated,service_role;
grant execute on function public.reminder_prompt(uuid,boolean),
  mushavo_internal.reminder_prompt(uuid,boolean) to authenticated;
notify pgrst,'reload schema';
commit;

begin;

-- Keep workspace visibility and ticket creation. Only support_update may change status.
drop policy owned on public.tickets;
create policy workspace_ticket_read on public.tickets for select to authenticated
  using (workspace_id in (select id from public.workspaces));
create policy workspace_ticket_create on public.tickets for insert to authenticated
  with check (workspace_id in (select id from public.workspaces));

-- The existing AFTER INSERT trigger runs after add_reply has checked visibility
-- and before staff notifications. Raising here rolls back the whole message.
-- A concurrent close and a customer reply must agree on which completed first.
create or replace function public.reopen_ticket()
returns trigger language plpgsql security definer set search_path='' as $$
declare ticket_status text; workspace uuid;
begin
  if (public.app_access()->>'staff_role') in ('Support','Super Admin') then
    return new;
  end if;
  select t.status,t.workspace_id into strict ticket_status,workspace
    from public.tickets t where t.id=new.ticket_id for no key update;
  if ticket_status='Closed' then
    raise sqlstate 'MB410' using message='This ticket is closed. Open a new support ticket if you still need help.';
  end if;
  if ticket_status='Waiting for customer' and public.member_role(workspace) is not null then
    update public.tickets set status='Open' where id=new.ticket_id;
  end if;
  return new;
end $$;
revoke all on function public.reopen_ticket() from public,anon,authenticated;

-- A staff reply and its selected status must both succeed. Compare the status
-- shown when the thread opened so an older staff tab cannot undo a closure.
create function public.staff_ticket_reply(p_id uuid,p_body text,p_status text,p_expected_status text)
returns void language plpgsql security invoker set search_path='' as $$
begin
  if ((public.app_access()->>'staff_role') in ('Support','Super Admin')) is not true then
    raise insufficient_privilege using message='Verified Support or Super Admin access is required.';
  end if;
  update public.tickets set status=p_status where id=p_id and status=p_expected_status;
  if not found then
    raise sqlstate 'MB409' using message='The ticket changed. Your reply was not sent. Open the thread again to check its status.';
  end if;
  insert into public.ticket_messages(ticket_id,body) values (p_id,p_body);
end $$;
revoke all on function public.staff_ticket_reply(uuid,text,text,text) from public,anon;
grant execute on function public.staff_ticket_reply(uuid,text,text,text) to authenticated;

-- Include the staff action in the existing MFA and staff-only request lists.
create or replace function public.check_app_request()
returns void language plpgsql stable security invoker set search_path='' as $$
declare access_record jsonb; endpoint text;
begin
  if current_user<>'authenticated' then return; end if;
  access_record:=public.app_access();
  endpoint:=trim(both '/' from coalesce(current_setting('request.path',true),''));
  if (access_record->>'staff_mfa_required')::boolean then
    if endpoint='rpc/app_access' then return; end if;
    if endpoint in ('rpc/staff_navigation','rpc/staff_ticket_reply','rpc/staff_finance_navigation','rpc/staff_finance_report','rpc/close_payment_request','rpc/staff_invoice_detail','rpc/staff_directory_detail','rpc/staff_price_detail','rpc/staff_payment_methods','rpc/save_payment_method',
      'rpc/staff_notifications','rpc/read_staff_notifications','rpc/save_staff_notification_preferences','rpc/staff_alert_detail')
       or (access_record->>'customer')::boolean is not true then
      raise sqlstate 'PT403' using message='Verify your staff sign-in.', detail='staff_mfa_required';
    end if;
  end if;
  if (access_record->>'customer')::boolean then return; end if;
  if access_record->>'staff_role' is null then
    raise sqlstate 'PT403' using message='Access to this account is unavailable.';
  end if;
  if endpoint not in('rpc/app_access','rpc/staff_navigation','rpc/staff_ticket_reply','rpc/staff_finance_navigation','rpc/staff_finance_report','rpc/close_payment_request','staff','prices','billing_catalog','enquiries','tickets','ticket_messages',
     'invoices','rpc/platform_directory','rpc/staff_grant','rpc/review_invoice','rpc/billing_review','rpc/staff_family_allowance','rpc/customer_access_directory',
     'rpc/staff_invoice_detail','rpc/staff_directory_detail','rpc/staff_price_detail','rpc/staff_payment_methods','rpc/save_payment_method',
      'rpc/staff_notifications','rpc/read_staff_notifications','rpc/save_staff_notification_preferences','rpc/staff_alert_detail')
    then raise sqlstate 'PT403' using message='This account has staff access. Open the staff console.'; end if;
end $$;
notify pgrst,'reload schema';
commit;

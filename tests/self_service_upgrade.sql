\if :before_upgrade
-- These rows represent identities created before self-service signup was available.
insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data) values
 ('72000000-0000-4000-a000-000000000001','waiting@example.invalid',now(),'{"currency":"KWD","currencies":["JPY"]}'),
 ('72000000-0000-4000-a000-000000000002','unconfirmed@example.invalid',null,'{}'),
 ('72000000-0000-4000-a000-000000000003','staff-only@example.invalid',now(),'{}'),
 ('72000000-0000-4000-a000-000000000004','suspended@example.invalid',now(),'{}'),
 ('72000000-0000-4000-a000-000000000005','existing-customer@example.invalid',now(),'{}');
insert into public.staff(user_id,role) values ('72000000-0000-4000-a000-000000000003','Support');
insert into public.users(user_id) values ('72000000-0000-4000-a000-000000000004'),('72000000-0000-4000-a000-000000000005');
delete from public.users where user_id='72000000-0000-4000-a000-000000000004';
update public.workspaces set name='Retained personal budget',currency='ZAR'
  where owner_id='72000000-0000-4000-a000-000000000005' and kind='Personal';
\else
do $$
begin
  if not exists(select from public.workspaces where owner_id='72000000-0000-4000-a000-000000000001'
      and kind='Personal' and currency='KWD' and additional_currencies=array['JPY']) then
    raise exception 'Formerly waiting customer missing signup currency preferences';
  end if;
  if (select count(*) from public.users where user_id in
      ('72000000-0000-4000-a000-000000000001','72000000-0000-4000-a000-000000000002'))<>2 then
    raise exception 'Pending customers were not enrolled';
  end if;
  if exists(select from auth.users where id='72000000-0000-4000-a000-000000000002' and email_confirmed_at is not null) then
    raise exception 'Enrollment changed email verification state';
  end if;
  if exists(select from public.users where user_id in
      ('72000000-0000-4000-a000-000000000003','72000000-0000-4000-a000-000000000004'))
     or exists(select from public.workspaces where owner_id='72000000-0000-4000-a000-000000000003')
     or not exists(select from public.staff where user_id='72000000-0000-4000-a000-000000000003' and role='Support') then
    raise exception 'Staff-only or revoked access changed';
  end if;
  if not exists(select from public.workspaces where owner_id='72000000-0000-4000-a000-000000000005'
      and name='Retained personal budget' and currency='ZAR') then
    raise exception 'Migration changed existing workspace settings';
  end if;
end;
$$;
\endif

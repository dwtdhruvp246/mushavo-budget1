\if :before_upgrade
insert into auth.users(id,email) values ('10000000-0000-4000-a000-000000000099','legacy-fixture@example.invalid');
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-4000-a000-000000000099',true);
insert into public.accounts(workspace_id,name,kind,currency,opening,balance_date)
select id,'Original wallet','Cash','USD',30,'2024-02-01' from public.workspaces where kind='Personal';
select public.cash_entry((select id from public.accounts where name='Original wallet'),'Cash In',17,'2024-02-02','Original entry',null,null,null);
commit;
\else
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-4000-a000-000000000099',true);
do $$begin
  if (select count(*) from public.movements) <> 1 or
      (select amount from public.movements where label='Original entry') is distinct from 17 or
      (select opening from public.accounts where name='Original wallet') is distinct from 30 then
    raise exception 'Existing cashbook history changed during upgrade';
  end if;
end$$;
rollback;
\endif

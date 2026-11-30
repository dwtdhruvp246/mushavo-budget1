begin;
-- Exercise signup and workspace access in the same rollback-only test transaction.
set constraints all immediate;
insert into auth.users(id,email) values ('10000000-0000-4000-a000-000000000001','fixture-owner@example.invalid'),('10000000-0000-4000-a000-000000000002','fixture-other@example.invalid');
set local role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-4000-a000-000000000001',true);
insert into public.bills(workspace_id,name,amount,currency,category,due_date,recurrence) values ((select id from public.workspaces limit 1),'Synthetic electricity',120,'USD','Utilities','2024-01-31','Monthly');
select public.record_payment('30000000-0000-4000-a000-000000000001',(select id from public.bills limit 1),'2024-02-29','2024-02-28',50,'Cash','Fixture');
select public.record_payment('30000000-0000-4000-a000-000000000001',(select id from public.bills limit 1),'2024-02-29','2024-02-28',50,'Cash','Fixture');
do $$begin if (select count(*) from public.payments)<>1 or (select sum(amount) from public.payments)<>50 then raise exception 'Retry assertion failed';end if;end$$;
select public.record_payment('30000000-0000-4000-a000-000000000002',(select id from public.bills limit 1),'2024-02-29','2024-03-03',70,'Cash','Fixture');
do $$begin if (select sum(amount) from public.payments)<>120 then raise exception 'Balance assertion failed';end if;end$$;
select set_config('request.jwt.claim.sub','10000000-0000-4000-a000-000000000002',true);
do $$begin if exists(select 1 from public.payments) or exists(select 1 from public.bills) then raise exception 'Isolation failed';end if;end$$;
rollback;

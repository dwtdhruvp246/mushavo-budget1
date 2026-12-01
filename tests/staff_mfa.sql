begin;
set constraints all immediate;
insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data) values
  ('22000000-0000-4000-a000-000000000001','mfa-owner@example.invalid',now(),'{}'),
  ('22000000-0000-4000-a000-000000000002','mfa-finance@example.invalid',now(),'{}');
insert into public.staff values ('22000000-0000-4000-a000-000000000002','Finance');
insert into auth.mfa_factors(user_id,id,factor_type,status,created_at,updated_at) values
  ('22000000-0000-4000-a000-000000000002','22000000-0000-4000-a000-000000000003','totp','verified',now(),now());
insert into public.prices(id,plan,cycle,currency,amount) values
  ('22000000-0000-4000-a000-000000000004','Personal','Monthly','USD',10);
insert into public.invoices(user_id,price_id,plan,cycle,currency,amount,proof_path) values
  ('22000000-0000-4000-a000-000000000001','22000000-0000-4000-a000-000000000004','Personal','Monthly','USD',10,
   '22000000-0000-4000-a000-000000000001/22000000-0000-4000-a000-000000000005/fixture.pdf');
insert into storage.objects(bucket_id,name) values
  ('billing-proofs','22000000-0000-4000-a000-000000000001/22000000-0000-4000-a000-000000000005/fixture.pdf');
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"22000000-0000-4000-a000-000000000002","aal":"aal1"}',true);
do $$
begin
  if (public.app_access()->>'staff_mfa_required')::boolean is not true or exists(select from public.staff)
    or exists(select from storage.objects where bucket_id='billing-proofs') then raise exception 'Factor gate did not protect staff-only reads'; end if;
  if exists(select from public.invoices where user_id='22000000-0000-4000-a000-000000000001') then raise exception 'Staff invoice was visible without verification'; end if;
  begin perform public.billing_review('22000000-0000-4000-a000-000000000099',true,null);
    raise exception 'Staff write did not require a verified session';
  exception when insufficient_privilege then null;
  end;
  begin perform public.review_invoice('22000000-0000-4000-a000-000000000099',true);
    raise exception 'Legacy staff write did not require a verified session';
  exception when insufficient_privilege then null;
  end;
end $$;
select set_config('request.jwt.claims','{"sub":"22000000-0000-4000-a000-000000000002","aal":"aal2"}',true);
do $$ begin
  if (public.app_access()->>'staff_role') is distinct from 'Finance' or not exists(select from storage.objects where bucket_id='billing-proofs')
    then raise exception 'Verified Finance could not read billing proof'; end if;
  if exists(select from public.platform_directory()) then raise exception 'Verification expanded staff role'; end if;
end $$;
select set_config('request.jwt.claims','{"sub":"22000000-0000-4000-a000-000000000001","aal":"aal1"}',true);
do $$ begin
  if not exists(select from storage.objects where bucket_id='billing-proofs') then raise exception 'Customer lost their own receipt'; end if;
end $$;
rollback;

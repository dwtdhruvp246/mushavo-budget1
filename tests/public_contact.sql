-- Transactional controls on synthetic enquiries only.
begin;
set local role anon;
select set_config('request.headers','{"x-forwarded-for":"192.0.2.1"}',true);
do $$
declare
  request_id uuid := '20000000-0100-4000-8000-000000000001';
  regional_id uuid := '20000000-0100-4000-8000-000000000002';
begin
  if has_any_column_privilege('anon','public.enquiries','INSERT') or
     has_any_column_privilege('authenticated','public.enquiries','INSERT') or
     has_table_privilege('anon','public.enquiries','SELECT') or
     has_table_privilege('anon','contact_intake.contact_window','SELECT,INSERT,UPDATE,DELETE') then
    raise exception 'Only the submission function may write or disclose intake records';
  end if;
  perform public.submit_contact(request_id,'  Example@Example.Invalid ','A general question.');
  perform public.submit_contact(request_id,'  Example@Example.Invalid ','A general question.');
  perform public.submit_contact(regional_id,'regional@example.invalid','Do you support my currency?',
    'Country availability','  Example  ','  Kenya  ');
  begin
    perform public.submit_contact(gen_random_uuid(),'regional@example.invalid','Do you support my currency?','Country availability');
    raise exception 'Missing region should prompt the visitor';
  exception when sqlstate 'PT400' then null; end;
  begin
    perform public.submit_contact(gen_random_uuid(),'bad','Example question.');
    raise exception 'Missing reply address should prompt the visitor';
  exception when sqlstate 'PT400' then null; end;
  begin
    perform public.submit_contact(gen_random_uuid(),'test@example.invalid','x');
    raise exception 'A short message should prompt the visitor';
  exception when sqlstate 'PT400' then null; end;
  begin
    perform public.submit_contact(gen_random_uuid(),'test@example.invalid','Example question.','Support',repeat('x',121));
    raise exception 'An overlong name should prompt the visitor';
  exception when sqlstate 'PT400' then null; end;
  begin
    perform public.submit_contact(gen_random_uuid(),'test@example.invalid','Example question.','Other');
    raise exception 'Unrecognised topic should prompt the visitor';
  exception when sqlstate 'PT400' then null; end;

  for i in 1..3 loop
    perform public.submit_contact(gen_random_uuid(),'EXAMPLE@example.invalid','Another fictional question.','Privacy',null,'discard');
  end loop;
  begin
    perform public.submit_contact(gen_random_uuid(),'example@example.invalid','One more fictional question.');
    raise exception 'Expected an email submission limit';
  exception when sqlstate 'PT429' then null; end;
  perform public.submit_contact(request_id,'example@example.invalid','A general question.');
  for i in 1..7 loop
    perform public.submit_contact(gen_random_uuid(),'contact-'||i||'@example.invalid','A general question.');
  end loop;
  begin
    perform public.submit_contact(gen_random_uuid(),'another@example.invalid','A general question.');
    raise exception 'Expected a network submission limit';
  exception when sqlstate 'PT429' then null; end;
end $$;

reset role;
do $$
begin
  if (select count(*) from public.enquiries where id='20000000-0100-4000-8000-000000000001'
       and name is null and country is null and email='example@example.invalid' and topic='Support' and status='New')<>1
    or not exists (select from public.enquiries where id='20000000-0100-4000-8000-000000000002'
       and country='Kenya' and name='Example')
    or (select count(*) from public.enquiries where email='example@example.invalid')<>4
    or exists(select from public.enquiries where topic='Privacy' and country='discard') then
    raise exception 'The support queue did not retain the correct submissions';
  end if;
end $$;
-- Seed the last slots using synthetic counters without generating external traffic.
insert into contact_intake.contact_window
select floor(extract(epoch from clock_timestamp())/3600)::bigint,'\x00'::bytea,'\x00'::bytea
  from generate_series(1,108);
set local role anon;
select set_config('request.headers','{"x-forwarded-for":"198.51.100.21"}',true);
do $$
begin
  begin
    perform public.submit_contact(gen_random_uuid(),'unrelated@example.invalid','A new fictional question.');
    raise exception 'Expected the aggregate admission limit across sources';
  exception when sqlstate 'PT429' then null; end;
end $$;
-- Different missing or invalid forwarded values share the unknown-source quota.
reset role;
delete from contact_intake.contact_window;
set local role anon;
select set_config('request.headers','{}',true);
do $$
begin
  for i in 1..12 loop
    perform public.submit_contact(gen_random_uuid(),'unknown-'||i||'@example.invalid','A general question.');
  end loop;
  perform set_config('request.headers','{"x-forwarded-for":"unparseable"}',true);
  begin
    perform public.submit_contact(gen_random_uuid(),'unknown-extra@example.invalid','A general question.');
    raise exception 'Missing and malformed addresses must share the fallback quota';
  exception when sqlstate 'PT429' then null; end;
end $$;
rollback;

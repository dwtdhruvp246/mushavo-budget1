-- Disposable local database only. Exercise both Business payment routes.
begin;
set local plpgsql.check_asserts=on;
set constraints all immediate;
insert into auth.users(id,email) values
  ('b8900000-0000-4000-8000-000000000001','end-owner@example.invalid'),
  ('b8900000-0000-4000-8000-000000000002','end-reviewer@example.invalid'),
  ('b8900000-0000-4000-8000-000000000003','end-member@example.invalid'),
  ('b8900000-0000-4000-8000-000000000004','end-viewer@example.invalid');
insert into public.workspaces(id,owner_id,kind,name,plan,paid_through,currency,seats,business_setup_complete,business_preferences)
  select id,'b8900000-0000-4000-8000-000000000001','Business','Demo','Business',now()+interval '1 year','USD',4,true,
    '{"timezone":"Africa/Johannesburg"}'::jsonb
  from (values ('b8900000-0000-4000-8000-000000000011'::uuid),('b8900000-0000-4000-8000-000000000012')) t(id);
insert into public.members(workspace_id,user_id,role) values
  ('b8900000-0000-4000-8000-000000000011','b8900000-0000-4000-8000-000000000002','Reviewer'),
  ('b8900000-0000-4000-8000-000000000011','b8900000-0000-4000-8000-000000000003','Member'),
  ('b8900000-0000-4000-8000-000000000011','b8900000-0000-4000-8000-000000000004','Viewer');
set local role authenticated;
do $$
declare
  boss uuid:='b8900000-0000-4000-8000-000000000001';
  reviewer uuid:='b8900000-0000-4000-8000-000000000002';
  w uuid:='b8900000-0000-4000-8000-000000000011'; other uuid:='b8900000-0000-4000-8000-000000000012';
  series uuid:=gen_random_uuid(); future uuid:=gen_random_uuid(); single_id uuid:=gen_random_uuid();
  advance uuid:=gen_random_uuid(); first_id uuid:=gen_random_uuid(); who uuid; args jsonb; item jsonb;
  today_local date:=(now() at time zone 'Africa/Johannesburg')::date;
  anchor date:=date_trunc('month',today_local)::date;
  next_day date:=(anchor+interval '1 month')::date;
  later date:=(anchor+interval '2 months')::date;
begin
  assert not has_function_privilege('anon','public.end_business_schedule(uuid,uuid,date,text)','execute');
  assert not has_column_privilege('authenticated','public.bills','business_repeat_through','UPDATE');
  perform set_config('request.jwt.claim.sub',boss::text,true);
  args:=jsonb_build_object('title','Test lease','amount','100.00','currency','USD','party','Demo property',
    'recurrence','Monthly','date',anchor,'reminder',0);
  perform public.business_record(w,series,'Supplier bill',args);
  perform public.business_record(w,future,'Supplier bill',args||jsonb_build_object('title','Future lease','date',next_day));
  perform public.business_record(w,single_id,'Supplier bill',args||'{"title":"Other","recurrence":"Once-off"}'::jsonb);
  foreach who in array array['b8900000-0000-4000-8000-000000000003'::uuid,'b8900000-0000-4000-8000-000000000004'::uuid] loop
    perform set_config('request.jwt.claim.sub',who::text,true);
    begin
      perform public.end_business_schedule(w,series,today_local,'Disallowed');
      raise exception 'Member or Viewer ended a schedule';
    exception when insufficient_privilege then null; end;
  end loop;
  perform set_config('request.jwt.claim.sub',boss::text,true);
  begin
    perform public.end_business_schedule(other,series,today_local,'Wrong company');
    raise exception 'Schedule crossed companies';
  exception when others then if sqlerrm not like 'Choose a recurring supplier bill%' then raise; end if; end;
  begin
    perform public.end_business_schedule(w,single_id,today_local,'Wrong record');
    raise exception 'Stopped a once-off bill';
  exception when others then if sqlerrm not like 'Choose a recurring supplier bill%' then raise; end if; end;
  begin
    perform public.end_business_schedule(w,series,today_local-1,'Remove history');
    raise exception 'Backdated stop';
  exception when others then if sqlerrm not like 'Choose today or a later date%' then raise; end if; end;
  begin
    perform public.end_business_schedule(w,series,today_local,'  ');
    raise exception 'Blank stop reason';
  exception when others then if sqlerrm not like 'Enter a reason%' then raise; end if; end;
  -- End before the first scheduled occurrence without deleting the source.
  perform public.end_business_schedule(w,future,today_local,'Future order cancelled');
  assert exists(select from public.bills where id=future and due_date=next_day and business_repeat_through=today_local and not paused);
  args:=jsonb_build_object('bill',series,'amount','40.00','source','Cash','date',today_local,'due',anchor);
  perform public.business_record(w,first_id,'settle',args);
  perform public.business_record(w,advance,'settle',args||jsonb_build_object('due',next_day));
  begin
    perform public.end_business_schedule(w,series,today_local,'Would hide payment');
    raise exception 'Cutoff crossed advance payment';
  exception when others then if sqlerrm not like 'A later instalment%' then raise; end if; end;
  perform public.business_record(w,gen_random_uuid(),'reverse_settlement',jsonb_build_object('record',advance,'reason','Test reversal'));
  begin
    perform public.end_business_schedule(w,series,today_local,'Would hide reversal');
    raise exception 'Cutoff crossed reversal';
  exception when others then if sqlerrm not like 'A later instalment%' then raise; end if; end;
  perform set_config('request.jwt.claim.sub',reviewer::text,true);
  perform public.end_business_schedule(w,series,next_day,'Lease terminated');
  perform public.end_business_schedule(w,series,next_day,'Lease terminated');
  begin
    perform public.end_business_schedule(w,series,later,'Amend cutoff');
    raise exception 'Changed an existing stop';
  exception when others then if sqlerrm not like 'This schedule already%' then raise; end if; end;
  select v into strict item from jsonb_array_elements(public.business_book(w)->'bills') v where v->>'id'=series::text;
  assert item->>'business_stop_reason'='Lease terminated' and item->>'business_stopped_by'=reviewer::text
    and item->>'business_stopped_at' is not null and item->>'business_repeat_through'=next_day::text
    and item->>'due_date'=anchor::text and item->>'reminder'='0' and item->>'paused'='false';
  assert exists(select from public.payments where id=first_id and amount=40 and due_date=anchor and voided_at is null);
  assert exists(select from public.payments where id=advance and due_date=next_day and voided_at is not null);
  perform public.business_record(w,gen_random_uuid(),'settle',args||'{"amount":"60.00"}'::jsonb);
  perform public.business_record(w,gen_random_uuid(),'settle',args||jsonb_build_object('amount','100.00','due',next_day));
  begin
    perform public.business_record(w,gen_random_uuid(),'settle',args||jsonb_build_object('due',later));
    raise exception 'Stale Business form created a future liability';
  exception when others then if sqlerrm not like 'This due date is after%' then raise; end if; end;
  begin
    perform public.record_payment(gen_random_uuid(),series,later,today_local,15,'Cash','LATE');
    raise exception 'Legacy payment created a future liability';
  exception when others then if sqlerrm not like 'This due date is after%' then raise; end if; end;
  assert (select sum(amount)=200 from public.payments where bill_id=series and voided_at is null);
end $$;
reset role;
update public.workspaces set paid_through=now()-interval '1 day' where id='b8900000-0000-4000-8000-000000000011';
set local role authenticated;
do $$
begin
  perform set_config('request.jwt.claim.sub','b8900000-0000-4000-8000-000000000001',true);
  begin
    perform public.end_business_schedule('b8900000-0000-4000-8000-000000000011',gen_random_uuid(),current_date+2,'Expired');
    raise exception 'Expiry not enforced';
  exception when insufficient_privilege then null; end;
end $$;
rollback;

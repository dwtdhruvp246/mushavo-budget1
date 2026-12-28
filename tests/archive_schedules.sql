-- Fictional accounts, run inside the isolated test database only.
begin;
set local timezone='UTC';
set local plpgsql.check_asserts=on;
set constraints all immediate;
create function pg_temp.ak(n int) returns uuid language sql immutable as $$
  select ('11200000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
insert into auth.users(id,email,raw_user_meta_data) values
  (pg_temp.ak(1),'archive-owner@example.invalid','{"currency":"USD","full_name":"Example owner"}'),
  (pg_temp.ak(2),'archive-peer@example.invalid','{"currency":"USD"}');
update public.workspaces set plan='Personal',paid_through=now()+interval '1 year'
  where owner_id=pg_temp.ak(1) and kind='Personal';
insert into public.workspaces(id,owner_id,name,kind,plan,currency,seats,paid_through)
  values(pg_temp.ak(10),pg_temp.ak(1),'Archive family','Family','Family','USD',5,now()+interval '1 year');
insert into public.workspaces(id,owner_id,name,kind,plan,currency,seats,paid_through,business_setup_complete,business_preferences)
  values(pg_temp.ak(11),pg_temp.ak(1),'Archive company','Business','Business','USD',5,now()+interval '1 year',true,'{"timezone":"UTC"}');
set local role authenticated;
select set_config('request.jwt.claim.sub',pg_temp.ak(1)::text,true);
do $$
declare home uuid; family uuid:=pg_temp.ak(10); co uuid:=pg_temp.ak(11); b uuid;
  d date:=current_date; w uuid; arg jsonb; revision bigint; p uuid;
begin
  select id into strict home from public.workspaces where owner_id=auth.uid() and kind='Personal';
  assert not has_function_privilege('anon','public.archive_payment_schedule(uuid,uuid,boolean,text,date)','execute');
  assert not has_column_privilege('authenticated','public.bills','archive_cancel','UPDATE');
  foreach w in array array[home,family] loop
    foreach b in array array[gen_random_uuid(),gen_random_uuid()] loop
      perform public.save_dashboard_schedule(b,false,w,'Rent',500,'USD','Housing',case when w=family then auth.uid() end,
        'Every N days',30,d-3,3,'');
      p:=gen_random_uuid();
      perform public.record_payment(p,b,d-3,d,300,'Cash','Receipt retained');
      begin
        perform public.archive_payment_schedule(w,b,true,'',d);
        raise exception using errcode='XX000',message='Blank cancellation reason accepted';
      exception when raise_exception then null; end;
      begin
        perform public.archive_payment_schedule(case when w=family then home else family end,b,false,null,d);
        raise exception using errcode='XX000',message='Cross-workspace archive accepted';
      exception when raise_exception then null; end;
      perform set_config('request.jwt.claim.sub',pg_temp.ak(2)::text,true);
      begin
        perform public.archive_payment_schedule(w,b,false,null,d);
        raise exception using errcode='XX000',message='Unauthorized archive accepted';
      exception when insufficient_privilege then null; end;
      perform set_config('request.jwt.claim.sub',pg_temp.ak(1)::text,true);
      if not exists(select from public.bills where workspace_id=w and archived_at is not null) then
        for i in 1..2 loop
          perform public.archive_payment_schedule(w,b,false,null,d);
        end loop;
        select plan_revision into strict revision from public.bills where id=b;
        assert (select not archive_cancel and archived_by=auth.uid() and archive_through=d and not paused
          and (public.installment_plan(x)#>>'{slots,0,has_history}')::boolean from public.bills x where id=b);
        begin
          perform public.archive_payment_schedule(w,b,true,'Conflict',d);
          raise exception using errcode='XX000',message='Retry rewrote archive';
        exception when raise_exception then null; end;
        perform public.pay_installment(gen_random_uuid(),b,d-3,d,200,'Cash','Keep',null,null,revision);
        assert (select sum(amount)=500 from public.payments where bill_id=b);
      else
        perform public.archive_payment_schedule(w,b,true,'No longer owed',d);
        assert (select archive_cancel and archive_reason='No longer owed' from public.bills where id=b);
        select plan_revision into strict revision from public.bills where id=b;
        begin
          perform public.pay_installment(gen_random_uuid(),b,d-3,d,200,'Cash','Cancelled',null,null,revision);
          raise exception using errcode='XX000',message='Cancelled balance was payable';
        exception when raise_exception then null; end;
      end if;
      assert (select amount=300 and reference='Receipt retained' and voided_at is null from public.payments where id=p);
      begin
        perform public.pay_installment(gen_random_uuid(),b,d+27,d,200,'Cash','Future',null,null,revision);
        raise exception using errcode='XX000',message='Deleted schedule still generates new installments';
      exception when raise_exception then null; end;
    end loop;
  end loop;
  b:=pg_temp.ak(21);
  perform public.business_record(co,b,'Supplier bill',jsonb_build_object('title','Local trial','amount','500','currency','USD',
    'party','Trial provider','recurrence','Monthly','date',d-1));
  arg:=jsonb_build_object('bill',b,'due',d-1,'amount','300','source','Cash','date',d);
  perform public.business_record(co,gen_random_uuid(),'settle',arg);
  perform public.archive_payment_schedule(co,b,true,'No remaining charge',d);
  begin
    perform public.business_record(co,gen_random_uuid(),'settle',arg||'{"amount":"200"}'::jsonb);
    raise exception using errcode='XX000',message='Cancelled supplier balance was payable';
  exception when raise_exception then null; end;
  assert (select sum(amount)=300 from public.payments where bill_id=b and voided_at is null);
  assert exists(select from jsonb_array_elements(public.business_book(co)->'bills') x where x->>'id'=b::text and (x->>'archive_cancel')::boolean);
end $$;
rollback;

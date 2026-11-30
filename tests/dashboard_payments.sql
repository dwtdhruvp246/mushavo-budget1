begin;
set constraints all immediate;
insert into auth.users(id,email) values
 ('37500000-0000-4000-a000-000000000001','dashboard-one@example.invalid'),
 ('37500000-0000-4000-a000-000000000002','dashboard-two@example.invalid');
set local role authenticated;
select set_config('request.jwt.claim.sub','37500000-0000-4000-a000-000000000001',true);
do $$
declare
  wid uuid; bid constant uuid:='37500000-0000-4000-a000-000000000009';
begin
  select id into strict wid from public.workspaces where owner_id=auth.uid() and kind='Personal';
  for i in 1..2 loop
    perform public.save_dashboard_schedule(bid,false,wid,'Water',20.35,'USD','Utilities',null,'Monthly',1,'2024-01-31',5,'Meter');
  end loop;
  if (select count(*) from public.bills where id=bid)<>1 then raise exception 'Duplicate schedule'; end if;
  perform public.save_dashboard_schedule(bid,true,wid,'Water',30.35,'USD','Utilities',null,'Monthly',1,'2024-01-31',4,'Meter');
  perform public.record_payment('37500000-0000-4000-a000-000000000011',bid,'2024-02-29','2024-02-28',10.25,'Card','first',null,'Installment');
  begin
    perform public.save_dashboard_schedule(bid,true,wid,'Water',10,'USD','Utilities',null,'Monthly',1,'2024-01-31',4,'Meter');
    raise exception 'UNEXPECTED past amount changed';
  exception when raise_exception then
    if sqlerrm not like 'Dates, currency and amount are fixed%' then raise; end if;
  end;
  perform public.save_dashboard_schedule(bid,true,wid,'Water usage',30.35,'USD','Utilities',null,'Monthly',1,'2024-01-31',1,'Updated');
  perform public.record_payment('37500000-0000-4000-a000-000000000012',bid,'2024-02-29','2024-02-29',20.10,'Card','rest',null,null);
  if (select sum(amount) from public.payments where bill_id=bid)<>30.35 then raise exception 'Wrong installment balance'; end if;
  perform public.save_dashboard_schedule('37500000-0000-4000-a000-000000000014',false,wid,'Month end',5,'USD','Other',
    null,'Monthly',1,'2024-02-29',2,'',31);
  perform public.record_payment('37500000-0000-4000-a000-000000000015','37500000-0000-4000-a000-000000000014',
    '2024-03-31','2024-03-30',5,'Cash','Month end');
  begin
    perform public.record_payment('37500000-0000-4000-a000-000000000016','37500000-0000-4000-a000-000000000014',
      '2024-03-29','2024-03-29',5,'Cash','Wrong day');
    raise exception 'UNEXPECTED paid on invalid due date';
  exception when raise_exception then
    if sqlerrm<>'Invalid due occurrence' then raise; end if;
  end;
  perform set_config('request.jwt.claim.sub','37500000-0000-4000-a000-000000000002',true);
  begin
    perform public.save_dashboard_schedule(bid,true,wid,'Secret',30.35,'USD','Utilities',null,'Monthly',1,'2024-01-31',1,'');
    raise exception 'UNEXPECTED peer edit';
  exception when insufficient_privilege then null;
  end;
  if exists(select from public.payments where bill_id=bid) then raise exception 'Peer Personal history exposed'; end if;
end;
$$;
rollback;

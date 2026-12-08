begin;
set constraints all immediate;
insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data) values
('77000000-0000-4000-a000-000000000001','bill-owner@example.invalid',now(),'{}'),
('77000000-0000-4000-a000-000000000002','bill-member@example.invalid',now(),'{}'),
('77000000-0000-4000-a000-000000000003','bill-staff@example.invalid',now(),'{"staff_only":true}');
insert into public.staff(user_id,role) values('77000000-0000-4000-a000-000000000003','Finance');
insert into public.prices(id,plan,cycle,currency,amount,included_seats,monthly_seat_price,term_seat_price) values
('77000000-0000-4000-a000-000000000010','Family','Annual','USD',120,2,5,null),
('77000000-0000-4000-a000-000000000011','Business','Monthly','KWD',10.005,1,null,20.005);
insert into public.prices(id,plan,cycle,currency,amount,payment_instructions) values
('77000000-0000-4000-a000-000000000012','Personal','Monthly','USD',12.50,'Fixture transfer instructions'),
('77000000-0000-4000-a000-000000000013','Personal','Annual','USD',120,'');
set local role authenticated;
select set_config('request.jwt.claim.sub','77000000-0000-4000-a000-000000000001',true);
do $$
declare
  personal uuid; buyer uuid:=auth.uid(); finance uuid:='77000000-0000-4000-a000-000000000003';
  price uuid:='77000000-0000-4000-a000-000000000012'; request_id uuid:='77000000-0000-4000-a000-000000000022';
  q jsonb; summary jsonb; invoice public.invoices; original_receipt uuid;
begin
  select id into strict personal from public.workspaces where owner_id=buyer and kind='Personal' and plan='Free' and paid_through is null;
  q:=public.billing_quote(personal,'77000000-0000-4000-a000-000000000013','renew',1,null);
  if q->>'instructions' is distinct from '' or (q->>'amount')::numeric is distinct from 120 then
    raise exception 'Blank manual instructions changed the published annual quote'; end if;
  q:=public.billing_quote(personal,price,'renew',1,null);
  if q->>'instructions' is distinct from 'Fixture transfer instructions' or (q->>'amount')::numeric is distinct from 12.50 then
    raise exception 'The first Personal quote lost its configured instructions or price'; end if;
  perform public.billing_submit(request_id,personal,price,'renew',1,null,q,'EFT',current_date,'First Personal',null,null,'Fixture payer');
  perform public.billing_submit(request_id,personal,price,'renew',1,null,q,'EFT',current_date,'First Personal',null,null,'Fixture payer');
  select * into strict invoice from public.invoices where workspace_id=personal;
  if invoice.id<>request_id or invoice.status<>'In review' or invoice.payer_name is distinct from 'Fixture payer'
     or not exists(select from public.workspaces where id=personal and plan='Free' and paid_through is null) then
    raise exception 'First submission must leave one invoice in review and the same workspace Free'; end if;

  perform set_config('request.jwt.claim.sub',finance::text,true);
  perform public.billing_review(request_id,true,null);
  select receipt into strict original_receipt from public.invoices where id=request_id;
  perform public.billing_review(request_id,true,null);
  perform set_config('request.jwt.claim.sub',buyer::text,true);
  select * into strict invoice from public.invoices where user_id=buyer;
  summary:=public.billing_summary(personal);
  if invoice.status<>'Approved' or original_receipt is null or invoice.receipt is distinct from original_receipt
     or invoice.amount<>12.50 or invoice.currency<>'USD' or invoice.workspace_id is distinct from personal or invoice.reviewed_by is distinct from finance
     or not exists(select from public.workspaces where id=personal and owner_id=buyer and kind='Personal' and plan='Personal'
       and term_started_at=(q->>'term_start')::timestamptz and paid_through=(q->>'term_end')::timestamptz and paid_through>now())
     or (select count(*) from public.workspaces where owner_id=buyer)<>1 then
    raise exception 'Finance approval must upgrade the existing workspace for exactly the quoted term and issue one receipt'; end if;
  if jsonb_array_length(summary->'history') is distinct from 1 or summary#>>'{history,0,invoice_id}' is distinct from request_id::text
     or (summary#>>'{history,0,amount}')::numeric is distinct from 12.50
     or exists(select from public.movements where workspace_id=personal) then
    raise exception 'First Personal approval must book one billing payment without a cashbook charge'; end if;
end $$;
do $$
declare p uuid; q jsonb; request_id uuid:='77000000-0000-4000-a000-000000000020'; blocked boolean;
begin
  select id into strict p from public.workspaces where kind='Personal';
  q:=public.billing_quote(p,'77000000-0000-4000-a000-000000000010','new',4,'Home');
  if (q->>'amount')::numeric<>240 then raise exception 'Incorrect annual price'; end if;
  blocked:=false;
  begin
    perform public.billing_submit(request_id,p,(q->>'price_id')::uuid,'new',4,'Home',q||'{"amount":"1.00"}','Cash',current_date,'Ref',null,null);
  exception when others then blocked:=true; end;
  if not blocked then raise exception 'Altered quote accepted'; end if;
  blocked:=false;
  begin
    perform public.billing_submit(request_id,p,(q->>'price_id')::uuid,'new',4,'Home',q,'Cash',current_date,'Ref',null,
      '77000000-0000-4000-a000-000000000002/'||request_id||'/proof.pdf');
  exception when others then blocked:=true; end;
  if not blocked then raise exception 'A proof belonging to another subject was accepted'; end if;
  perform public.billing_submit(request_id,p,(q->>'price_id')::uuid,'new',4,'Home',q,'Cash',current_date,'Ref',null,null);
  perform public.billing_submit(request_id,p,(q->>'price_id')::uuid,'new',4,'Home',q,'Cash',current_date,'Ref',null,null);
  if exists(select from public.workspaces where kind='Family') or not (public.billing_summary(p)->>'pending_new_family')::boolean then
    raise exception 'Pending purchase changed access or disappeared from billing'; end if;
  blocked:=false;
  begin perform public.billing_quote(p,(q->>'price_id')::uuid,'new',4,'Duplicate');
  exception when others then blocked:=true; end;
  if not blocked then raise exception 'Parallel pending purchase allowed'; end if;
end $$;
select set_config('request.jwt.claim.sub','77000000-0000-4000-a000-000000000003',true);
select public.billing_review('77000000-0000-4000-a000-000000000020',true,null);
select public.billing_review('77000000-0000-4000-a000-000000000020',true,null);
select set_config('request.jwt.claim.sub','77000000-0000-4000-a000-000000000001',true);
do $$
declare w public.workspaces; q jsonb; req uuid:='77000000-0000-4000-a000-000000000021';
begin
  select * into strict w from public.workspaces where kind='Family';
  if w.seats<>4 or (select receipt is null from public.invoices where id='77000000-0000-4000-a000-000000000020')
    then raise exception 'New workspace or receipt incomplete'; end if;
  q:=public.billing_quote(w.id,'77000000-0000-4000-a000-000000000010','seats',1,null);
  if (q->>'amount')::numeric<>57.50 or (q->>'full_months')::int<>11 then raise exception 'First-half Family quote incorrect'; end if;
  perform public.billing_submit(req,w.id,(q->>'price_id')::uuid,'seats',1,null,q,'EFT',current_date,'Seat 1',null,null);
  if w.seats<>(public.billing_summary(w.id)->>'seats')::int then raise exception 'Pending seats changed capacity'; end if;
end $$;
select set_config('request.jwt.claim.sub','77000000-0000-4000-a000-000000000003',true);
select public.billing_review('77000000-0000-4000-a000-000000000021',true,null);
reset role;
do $$
declare w public.workspaces; q jsonb; anchor timestamptz:='2026-01-31T12:00:00Z'; requested uuid; price uuid:='77000000-0000-4000-a000-000000000010';
begin
  perform set_config('request.jwt.claim.sub','77000000-0000-4000-a000-000000000001',true);
  select * into strict w from public.workspaces where kind='Family' and owner_id=auth.uid();
  if w.seats<>5 or w.paid_through<>(select term_end from public.invoices where id='77000000-0000-4000-a000-000000000020') then raise exception 'Seat approval changed term'; end if;
  update public.workspaces set term_started_at=anchor,paid_through=anchor+interval '1 year' where id=w.id;
  q:=mushavo_internal.quote_values(w.id,price,'seats',1,null,'2026-02-16T12:00:00Z');
  if (q->>'amount')::numeric<>55 then raise exception 'Second-half Family quote incorrect'; end if;
  q:=mushavo_internal.quote_values(w.id,price,'seats',1,null,'2027-01-26T12:00:00Z');
  if (q->>'amount')::numeric<>0 then raise exception 'Final days should be free'; end if;
  update public.workspaces set term_started_at=now()-interval '1 year'+interval '1 day',paid_through=now()+interval '1 day' where id=w.id;
  q:=public.billing_quote(w.id,price,'seats',1,null);
  requested:=public.billing_submit(gen_random_uuid(),w.id,price,'seats',1,null,q,null,null,null,null,null);
  perform set_config('request.jwt.claim.sub','77000000-0000-4000-a000-000000000003',true);
  perform public.billing_review(requested,true,null);
  if (select seats from public.workspaces where id=w.id)<>6 then raise exception 'No-charge approval failed'; end if;
  perform set_config('request.jwt.claim.sub','77000000-0000-4000-a000-000000000001',true);
  q:=public.billing_quote(w.id,price,'new',2,'Second household');
  requested:=public.billing_submit(gen_random_uuid(),w.id,price,'new',2,'Second household',q,'Card',current_date,'Second',null,null);
  perform set_config('request.jwt.claim.sub','77000000-0000-4000-a000-000000000003',true);
  perform public.billing_review(requested,true,null);
  if (select count(*) from public.workspaces where owner_id=w.owner_id and kind='Family')<>2 then raise exception 'Second Family replaced first'; end if;
  insert into public.members(workspace_id,user_id,role) values(w.id,'77000000-0000-4000-a000-000000000002','Viewer');
end $$;
set local role authenticated;
select set_config('request.jwt.claim.sub','77000000-0000-4000-a000-000000000002',true);
do $$
declare w public.workspaces; q jsonb; blocked boolean:=false;
begin
  select * into strict w from public.workspaces where kind='Family';
  q:=public.billing_summary(w.id);
  if (q->>'role')<>'Viewer' or jsonb_array_length(q->'history')<>0 or exists(select from public.invoices) then raise exception 'Owner billing data leaked'; end if;
  begin perform public.billing_quote(w.id,'77000000-0000-4000-a000-000000000010','renew',5,null);
  exception when others then blocked:=true; end;
  if not blocked then raise exception 'Member quoted for owner'; end if;
end $$;
reset role;
do $$
declare w uuid; req uuid; q jsonb; blocked boolean; chosen uuid[]; paused_id uuid; business uuid; p uuid:='77000000-0000-4000-a000-000000000011';
begin
  perform set_config('request.jwt.claim.sub','77000000-0000-4000-a000-000000000001',true);
  select id into w from public.workspaces where owner_id=auth.uid() and kind='Personal';
  update public.workspaces set plan='Personal',paid_through=now()+interval '1 month' where id=w;
  insert into public.bills(workspace_id,name,currency,amount,category,due_date,recurrence,created_at)
  select w,'Schedule '||n,'USD',10,'Other',current_date,'Monthly',now()+n*interval '1 minute' from generate_series(1,7)n;
  update public.workspaces set paid_through=now()-interval '1 second' where id=w;
  if (select count(*) from public.free_payment_states(w) where active)<>5 then raise exception 'Fallback failed'; end if;
  select array_agg(id) into chosen from (select id from public.bills where workspace_id=w order by name desc limit 5) s;
  perform public.save_free_payments(w,chosen);
  select id into paused_id from public.free_payment_states(w) where not active limit 1;
  blocked:=false;
  begin perform public.record_payment(gen_random_uuid(),paused_id,current_date,current_date,1,'Cash','Blocked');
  exception when others then blocked:=true; end;
  if not blocked then raise exception 'Paused bill accepted a payment'; end if;
  perform public.remove_free_payment(w,paused_id);
  if exists(select from public.free_payment_states(w) where id=paused_id) then raise exception 'Removal failed'; end if;

  insert into public.workspaces(owner_id,kind,plan,name,billing_currency,billing_cycle,seats,term_started_at,paid_through)
    values(auth.uid(),'Business','Business','Company','KWD','Monthly',3,now()-interval '10 days',now()+interval '10 days') returning id into business;
  q:=public.billing_quote(business,p,'seats',1,null);
  if (q->>'amount')::numeric<>10.003 then raise exception 'Business term proration or 3-decimal currency precision failed'; end if;
  req:=public.billing_submit(gen_random_uuid(),business,p,'seats',1,null,q,'EFT',current_date,'Company payment',null,null);
  perform set_config('request.jwt.claim.sub','77000000-0000-4000-a000-000000000003',true);
  perform public.billing_review(req,false,'Unreadable reference');
  if (select seats from public.workspaces where id=business)<>3 or (select review_reason from public.invoices where id=req)<>'Unreadable reference' then raise exception 'Decline changed entitlement'; end if;
  perform set_config('request.jwt.claim.sub','77000000-0000-4000-a000-000000000001',true);
  q:=public.billing_quote(business,p,'renew',2,null);
  req:=public.billing_submit(gen_random_uuid(),business,p,'renew',2,null,q,'EFT',current_date,'Renewal',null,null);
  perform set_config('request.jwt.claim.sub','77000000-0000-4000-a000-000000000003',true);
  perform public.billing_review(req,true,null);
  if not exists(select from public.workspaces where id=business and seats=3 and next_seats=2 and next_seats_at>now())
     or exists(select from public.movements where workspace_id=business) then raise exception 'Scheduled renewal or billing isolation failed'; end if;
end $$;
reset role;
update public.workspaces set paid_through=now()-interval '1 hour' where kind='Family' and name='Home';
set local role authenticated;
select set_config('request.jwt.claim.sub','77000000-0000-4000-a000-000000000002',true);
do $$
declare family uuid; blocked boolean:=false;
begin
  select id into strict family from public.workspaces where kind='Family';
  if public.workspace_writable(family) or public.member_role(family)<>'Viewer' or public.billing_summary(family)->>'status'<>'Expired'
    then raise exception 'Family expiry did not preserve read-only access'; end if;
  begin
    insert into public.bills(workspace_id,name,amount,currency,category,due_date,recurrence,responsible)
      values(family,'Unauthorized',1,'USD','Other',current_date,'Monthly',auth.uid());
  exception when others then blocked:=true; end;
  if not blocked then raise exception 'Expired Family accepted an operational write'; end if;
end $$;
rollback;

-- Fictional customers only. Exercise the same conditional update as the Plans
-- screen, the public catalogue and both generations of the billing API.
begin;
set constraints all immediate;
create schema plan_fixture;
grant usage on schema plan_fixture to authenticated;
create function plan_fixture.id(n int) returns uuid language sql immutable as $$
  select ('48000000-0000-4000-a000-'||lpad(n::text,12,'0'))::uuid;
$$;
create function plan_fixture.actor(n int, assurance text default 'aal2') returns void language sql as $$
  select set_config('request.jwt.claims',jsonb_build_object('sub',plan_fixture.id(n),'aal',assurance)::text,true);
$$;
create function plan_fixture.switch(p_plan text,p_on boolean) returns void language plpgsql as $$
declare previous_claims text:=current_setting('request.jwt.claims');
begin
  perform plan_fixture.actor(4);
  update public.billing_catalog set available=p_on where plan=p_plan and available<>p_on;
  if not found then raise exception 'Admin could not change % to %',p_plan,p_on; end if;
  update public.billing_catalog set available=p_on where plan=p_plan and available<>p_on;
  if found then raise exception 'A stale edit matched a changed plan'; end if;
  perform set_config('request.jwt.claims',previous_claims,true);
end $$;
grant execute on all functions in schema plan_fixture to authenticated;
insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data)
  select plan_fixture.id(n),'plans-'||n||'@example.invalid',now(),
    case when n between 2 and 4 then '{"staff_only":true}'::jsonb else '{}'::jsonb end
  from generate_series(1,5) n;
insert into public.staff(user_id,role) values
  (plan_fixture.id(2),'Finance'),(plan_fixture.id(3),'Support'),(plan_fixture.id(4),'Super Admin');
insert into auth.mfa_factors(user_id,id,factor_type,status,created_at,updated_at)
  values(plan_fixture.id(4),gen_random_uuid(),'totp','verified',now(),now());
insert into public.prices(id,plan,cycle,currency,amount,included_seats,monthly_seat_price,active) values
  (plan_fixture.id(11),'Personal','Monthly','USD',10,1,null,true),
  (plan_fixture.id(12),'Family','Monthly','USD',20,2,3,true),
  (plan_fixture.id(13),'Business','Monthly','USD',30,3,4,false);
-- Older invoice drafts predate the quote snapshot. Neither a first Personal
-- upgrade nor a new Family purchase may bypass a later sales pause.
insert into public.invoices(id,user_id,price_id,plan,cycle,currency,amount,workspace_id,source_workspace_id,purchase_type)
  select plan_fixture.id(i),w.owner_id,p.id,p.plan,p.cycle,p.currency,p.amount,
    case when p.plan='Personal' then w.id end,w.id,case when p.plan='Personal' then 'renew' else 'new' end
  from public.workspaces w cross join (values (21,11),(22,12)) f(i,n)
  join public.prices p on p.id=plan_fixture.id(f.n)
  where w.owner_id=plan_fixture.id(1) and w.kind='Personal';
update public.workspaces set plan='Personal',paid_through=now()-interval '1 day'
  where owner_id=plan_fixture.id(5) and kind='Personal';

set local role authenticated;
do $$
declare n int; w uuid;
begin
  foreach n in array array[1,2,3,4] loop
    perform plan_fixture.actor(n,case when n=4 then 'aal1' else 'aal2' end);
    update public.billing_catalog set available=not available;
    if found then raise exception 'Unverified or unauthorised user changed plan availability'; end if;
  end loop;
  perform plan_fixture.actor(4);
  perform set_config('request.path','/billing_catalog',true);
  perform public.check_app_request();
  if (public.app_access()->>'staff_role') is distinct from 'Super Admin'
    or (select count(*) from public.billing_catalog)<>4 then raise exception 'Admin cannot load all four switches'; end if;
  perform plan_fixture.actor(1);
  select id into strict w from public.workspaces where owner_id=auth.uid() and plan='Free';
  perform plan_fixture.switch('Free',false);
  perform plan_fixture.switch('Business',true);
  if public.workspace_writable(w) is not true or public.billing_summary(w)->>'plan' is distinct from 'Free'
    then raise exception 'Closing Free affected an existing workspace'; end if;
  begin
    perform public.billing_quote(w,plan_fixture.id(13),'new',3,'Company');
    raise exception using errcode='XX000',message='Quoted an inactive price';
  exception when no_data_found or raise_exception or sqlstate 'PT400' then null; end;
end $$;
reset role;
-- Changing the Free option must not lock existing customers out or
-- accidentally grant paid access from a price selected at signup.
do $$
declare n int; offer text;
begin
  for n in 1..3 loop
    offer:=case n when 1 then null when 2 then 'invalid' else plan_fixture.id(13)::text end;
    begin
      insert into auth.users(id,email,raw_user_meta_data)
        values(plan_fixture.id(70+n),'closed-'||n||'@example.invalid',jsonb_build_object('signup_price',offer));
      raise exception using errcode='XX000',message='A disabled or missing signup offer was accepted';
    exception when raise_exception then
      if sqlerrm <> 'Select an available plan before signing up.' then raise; end if;
    end;
  end loop;
  insert into auth.users(id,email,raw_user_meta_data)
    values(plan_fixture.id(74),'paid-choice@example.invalid',jsonb_build_object('signup_price',plan_fixture.id(12)));
  if not exists(select from public.workspaces where owner_id=plan_fixture.id(74) and kind='Personal' and plan='Free')
    or exists(select from public.workspaces where owner_id=plan_fixture.id(74) and kind<>'Personal')
    then raise exception 'Paid signup selection must never grant paid privileges'; end if;
  insert into auth.users(id,email,raw_app_meta_data)
    values(plan_fixture.id(75),'plans-048-staff-only@example.invalid','{"staff_only":true}');
  if exists(select from public.users where user_id=plan_fixture.id(75))
    then raise exception 'Staff-only exclusion lost'; end if;
end $$;
set local role anon;
do $$
declare listing jsonb:=public.public_plan_comparison();
begin
  if has_any_column_privilege('anon','public.billing_catalog','update')
    or not (listing->'plans' @> '[{"plan":"Free","available":false},{"plan":"Personal","available":true},
                                  {"plan":"Family","available":true},{"plan":"Business","available":true}]')
    or listing->'prices' @> '[{"plan":"Business"}]' then
    raise exception 'Public plan flags, missing price or write protection incorrect'; end if;
end $$;
reset role;
set local role authenticated;
do $$
declare
  w uuid; company uuid; n int; draft int; price uuid; purchase text; q jsonb; listing jsonb;
  plan_name text; title text; request_id uuid:=plan_fixture.id(30);
begin
  perform plan_fixture.actor(4);
  update public.prices set active=true where id=plan_fixture.id(13);
  if not found then raise exception 'Admin could not activate the Business price'; end if;
  perform plan_fixture.actor(1);
  select id into strict w from public.workspaces where owner_id=auth.uid() and kind='Personal';
  perform plan_fixture.switch('Free',true);
  -- Each quote succeeds before its own switch changes. Keep the old quote
  -- and invoice draft to exercise stale tabs and direct links.
  for n in 1..3 loop
    price:=plan_fixture.id(10+n);
    select plan into strict plan_name from public.prices where id=price;
    purchase:=case when n=1 then 'renew' else 'new' end;
    title:=case when n>1 then 'Fixture '||plan_name end;
    q:=public.billing_quote(w,price,purchase,n,title,'ZW');
    if (q->>'amount')::numeric is distinct from n*10 then raise exception 'Wrong price for %',plan_name; end if;
    if n<3 then perform public.quote(price,plan_fixture.id(23+n)); end if;
    perform plan_fixture.switch(plan_name,false);
    listing:=public.public_plan_comparison();
    if not (listing->'plans' @> jsonb_build_array(jsonb_build_object('plan',plan_name,'available',false)))
      or not (listing->'prices' @> jsonb_build_array(jsonb_build_object('id',price)))
      or not (public.billing_summary(w)->'catalog' @> jsonb_build_array(jsonb_build_object('plan',plan_name,'available',false)))
      then raise exception 'Switch and active price were not independent for %',plan_name; end if;
    begin
      perform public.billing_quote(w,price,purchase,n,title,'ZW');
      raise exception using errcode='XX000',message='Closed plan quoted';
    exception when raise_exception or insufficient_privilege or sqlstate 'PT400' then null; end;
    begin
      perform public.request_payment_instructions(w,price,purchase,n,title,'ZW');
      raise exception using errcode='XX000',message='Closed plan accepted a new request for payment details';
    exception when raise_exception or insufficient_privilege or sqlstate 'PT400' then null; end;
    begin
      perform public.billing_submit(request_id,w,price,purchase,n,title,q,'Other',current_date,'Fixture',null,null,'Owner');
      raise exception using errcode='XX000',message='Stale quote submitted after plan closure';
    exception when raise_exception or insufficient_privilege or sqlstate 'PT400' then null; end;
    if n<3 then
      begin
        perform public.quote(price,gen_random_uuid());
        raise exception using errcode='XX000',message='Legacy quote issued after plan closure';
      exception when raise_exception or insufficient_privilege or sqlstate 'PT400' then null; end;
      foreach draft in array array[20+n,23+n] loop
        begin
          if draft<=22 then perform public.submit_invoice(plan_fixture.id(draft),'Legacy');
          else perform public.submit_invoice(plan_fixture.id(draft),'Legacy','Owner'); end if;
          raise exception using errcode='XX000',message='Legacy draft submitted after plan closure';
        exception when raise_exception or insufficient_privilege or sqlstate 'PT400' then null; end;
      end loop;
    end if;
  end loop;
  if (select count(*) from public.invoices where user_id=auth.uid() and status='Awaiting payment')<>4
    or exists(select from public.invoices where user_id=auth.uid() and status='In review')
    then raise exception 'A blocked action changed billing history'; end if;

  -- A submitted proof remains reviewable. Retrying the same ID while closed
  -- cannot create a second charge. Paid customers can renew and add places.
  perform plan_fixture.switch('Business',true);
  q:=public.billing_quote(w,price,'new',3,title,'ZW');
  perform public.billing_submit(request_id,w,price,'new',3,title,q,'Other',current_date,'Fixture',null,null,'Owner');
  perform plan_fixture.switch('Business',false);
  perform public.billing_submit(request_id,w,price,'new',3,title,q,'Other',current_date,'Fixture',null,null,'Owner');
  perform plan_fixture.actor(2);
  perform public.billing_review(request_id,true,null);
  perform plan_fixture.actor(1);
  select id into strict company from public.workspaces where owner_id=auth.uid() and kind='Business';
  if public.workspace_writable(company) is not true or jsonb_array_length(public.billing_summary(company)->'history')<>1
    or (public.billing_quote(company,price,'renew',3,null)->>'amount')::numeric is distinct from 30
    or (public.billing_quote(company,price,'seats',1,null)->>'seats')::int is distinct from 4
    then raise exception 'Closed plan lost paid access or could not renew or add places'; end if;
  perform plan_fixture.actor(5);
  select id into strict w from public.workspaces where owner_id=auth.uid() and kind='Personal';
  q:=public.billing_quote(w,plan_fixture.id(11),'renew',1,null,'ZW');
  perform public.billing_submit(plan_fixture.id(31),w,plan_fixture.id(11),'renew',1,null,q,'Other',current_date,'Renewal',null,null,'Owner');
  if not exists(select from public.invoices where id=plan_fixture.id(31) and status='In review')
    then raise exception 'Expired paid Personal customer lost renewal access'; end if;
end $$;
rollback;

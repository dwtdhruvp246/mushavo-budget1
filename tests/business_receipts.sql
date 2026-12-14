-- Isolated receipt metadata only. No customer uploads or external Storage calls.
begin;
set constraints all immediate;
set local plpgsql.check_asserts=on;
create function pg_temp.k(n int) returns uuid language sql immutable as $$
  select ('51000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
create function pg_temp.actor(n int) returns void language sql as $$
  select set_config('request.jwt.claim.sub',pg_temp.k(n)::text,true)
$$;
create function pg_temp.obj(kind text,n int,file_id int default 100,ext text default 'pdf')
returns text language sql immutable as $$
  select 'business/'||kind||'/'||pg_temp.k(n)||'/'||pg_temp.k(file_id)||'.'||ext
$$;
create function pg_temp.stage(path text, mime text default 'application/pdf', bytes int default 731)
returns void language sql as $$
  insert into storage.objects(bucket_id,name,owner_id,metadata)
  values ('payment-proofs',path,auth.uid()::text,jsonb_build_object('mimetype',mime,'size',bytes))
$$;
create function pg_temp.can_read(path text) returns boolean language sql as $$
  select exists(select from storage.objects where bucket_id='payment-proofs' and name=path)
$$;
-- Exercise the cleanup predicate without deleting any files through SQL.
create function pg_temp.can_discard(path text) returns boolean language sql security invoker
  return exists(select from storage.objects where bucket_id='payment-proofs' and name=path
    and mushavo_internal.business_receipt_access(name,owner_id,'discard'));
create function pg_temp.deny_upload(path text) returns void language plpgsql as $$
begin
  perform pg_temp.stage(path);
  raise exception using errcode='XX000',message='Unexpected upload accepted';
exception when insufficient_privilege then null;
end$$;
create function pg_temp.deny_link(company uuid,kind text,n int,path text,expected text default '42501')
returns void language plpgsql as $$
begin
  perform public.attach_business_proof(company,kind,pg_temp.k(n),path);
  raise exception using errcode='XX000',message='Unexpected receipt link accepted';
exception when insufficient_privilege or raise_exception or sqlstate 'MB409' then
  if sqlstate<>expected then raise; end if;
end$$;
do $$declare relation text;
begin
  assert not has_function_privilege('anon','public.attach_business_proof(uuid,text,uuid,text)','EXECUTE');
  assert not has_function_privilege('service_role','public.attach_business_proof(uuid,text,uuid,text)','EXECUTE');
  assert exists(select from storage.buckets where id='payment-proofs' and not public
    and file_size_limit=10485760 and allowed_mime_types @> array['image/jpeg','image/png','image/webp','application/pdf']);
  foreach relation in array array['public.requests','public.bills','public.payments','public.business_income'] loop
    assert not has_column_privilege('authenticated',relation,'proof_path','INSERT,UPDATE');
  end loop;
end$$;
insert into auth.users(id,email)
  select pg_temp.k(n),'business-receipts-'||n||'@example.invalid' from generate_series(1,6) n;
insert into public.workspaces(id,owner_id,kind,name,plan,paid_through,currency,seats,business_setup_complete)
  select pg_temp.k(n),pg_temp.k(1),'Business','Receipt demo '||n,'Business',now()+interval '1 year','USD',8,true
  from generate_series(10,11) n;
insert into public.members(workspace_id,user_id,role)
  select pg_temp.k(10),pg_temp.k(n),role from (values(2,'Reviewer'),(3,'Member'),(4,'Viewer'),(5,'Member')) x(n,role);
set local role authenticated;
do $$
declare
  w uuid:=pg_temp.k(10); other uuid:=pg_temp.k(11);
  claim text:=pg_temp.obj('request',21); competing text:=pg_temp.obj('request',21,101);
  expense text:=pg_temp.obj('request',22,102,'png'); order_file text:=pg_temp.obj('request',23);
  invoice text:=pg_temp.obj('bill',24); receipt text:=pg_temp.obj('payment',25,100,'jpg');
  sale text:=pg_temp.obj('income',26,100,'webp'); old_path text:=pg_temp.k(27)||'/old.pdf';
  secondary text:=pg_temp.obj('income',26,102); b jsonb;
  base jsonb:='{"title":"Sample","currency":"USD","amount":"12","date":"2025-10-03","source":"Cash","party":"Example"}';
  pay jsonb:=jsonb_build_object('bill',pg_temp.k(24),'due','2025-10-03','date','2025-10-04','amount','4','source','Cash');
begin
  perform pg_temp.actor(3);
  perform public.business_record(w,pg_temp.k(21),'Employee claim',base);
  perform public.business_record(w,pg_temp.k(22),'Company expense',base);
  perform public.business_record(w,pg_temp.k(23),'Spending request',base);
  perform public.business_record(w,pg_temp.k(28),'Employee claim',base);
  perform public.business_record(w,pg_temp.k(29),'Employee claim',base);
  perform public.business_record(w,pg_temp.k(32),'Employee claim',base);
  perform pg_temp.stage(pg_temp.obj('request',29));
  perform pg_temp.deny_link(w,'request',29,pg_temp.obj('request',29,101),'P0001');
  perform pg_temp.deny_upload(claim||'/extra');
  perform pg_temp.deny_upload(pg_temp.obj('request',21,101,'txt'));
  perform pg_temp.stage(claim);
  perform pg_temp.stage(competing);
  assert pg_temp.can_read(claim) and pg_temp.can_discard(competing);
  perform pg_temp.actor(2);
  assert not pg_temp.can_read(claim) and not pg_temp.can_discard(competing);
  perform pg_temp.deny_link(w,'request',21,claim,'P0001');
  perform pg_temp.actor(3);
  perform public.attach_business_proof(w,'request',pg_temp.k(21),claim);
  perform public.attach_business_proof(w,'request',pg_temp.k(21),claim);
  perform pg_temp.deny_link(w,'request',21,competing,'MB409');
  assert not pg_temp.can_discard(claim) and pg_temp.can_discard(competing);
  perform pg_temp.deny_upload(pg_temp.obj('request',21,102));
  perform pg_temp.actor(5);
  assert not pg_temp.can_read(claim);
  perform pg_temp.deny_upload(pg_temp.obj('request',22));
  perform pg_temp.actor(4);
  assert not pg_temp.can_read(claim);
  perform pg_temp.deny_upload(pg_temp.obj('request',22));

  perform pg_temp.actor(2);
  assert pg_temp.can_read(claim) and not pg_temp.can_read(competing);
  perform pg_temp.stage(expense,'image/png',10485760);
  perform pg_temp.deny_link(w,'bill',22,expense,'P0001');
  perform pg_temp.deny_link(w,'request',23,expense,'P0001');
  perform public.attach_business_proof(w,'request',pg_temp.k(22),expense);
  perform public.business_record(w,pg_temp.k(24),'Supplier bill',base);
  perform public.business_record(w,pg_temp.k(25),'settle',pay||'{"reference":"new"}');
  perform public.business_record(w,pg_temp.k(27),'settle',pay||'{"reference":"earlier"}');
  perform pg_temp.stage(old_path);
  perform public.attach_proof(pg_temp.k(27),old_path);
  perform public.business_record(w,pg_temp.k(26),'Income received',base);
  perform pg_temp.stage(secondary,'application/pdf',10485761);
  perform pg_temp.deny_link(w,'income',26,secondary,'P0001');
  perform pg_temp.stage(pg_temp.obj('income',26,103),'image/png');
  perform pg_temp.deny_link(w,'income',26,pg_temp.obj('income',26,103),'P0001');
  perform pg_temp.stage(sale,'image/webp');
  perform public.attach_business_proof(w,'income',pg_temp.k(26),sale);
  perform pg_temp.actor(1);
  perform pg_temp.stage(order_file);
  perform pg_temp.deny_link(other,'request',23,order_file);
  perform public.attach_business_proof(w,'request',pg_temp.k(23),order_file);
  perform pg_temp.stage(invoice);
  perform public.attach_business_proof(w,'bill',pg_temp.k(24),invoice);
  perform pg_temp.stage(receipt,'image/jpeg');
  perform public.attach_business_proof(w,'payment',pg_temp.k(25),receipt);
  assert pg_temp.can_read(old_path) and pg_temp.can_read(sale) and not pg_temp.can_read(secondary);
  b:=public.business_book(w);
  assert jsonb_array_length(b->'payments')=2 and jsonb_array_length(b->'bills')=1;
  assert b#>>'{bills,0,proof_path}'=invoice and b#>>'{income,0,proof_path}'=sale;
  assert b->'requests' @> jsonb_build_array(jsonb_build_object('proof_path',claim),
    jsonb_build_object('proof_path',expense),jsonb_build_object('proof_path',order_file));
  assert b->'payments' @> jsonb_build_array(jsonb_build_object('proof_path',receipt),jsonb_build_object('proof_path',old_path));
  assert public.business_book(other)::text not like '%'||claim||'%';
  perform pg_temp.actor(3);
  assert pg_temp.can_read(expense) and pg_temp.can_read(order_file);
  assert not pg_temp.can_read(invoice) and not pg_temp.can_read(old_path) and not pg_temp.can_read(sale);
  perform pg_temp.stage(pg_temp.obj('request',28));
  perform pg_temp.actor(1);
  perform public.business_record(w,gen_random_uuid(),'review',jsonb_build_object(
    'record',pg_temp.k(28),'decision','Declined','reason','Wrong team'));
  perform public.business_record(w,gen_random_uuid(),'reverse_settlement',jsonb_build_object(
    'record',pg_temp.k(25),'reason','Correct amount'));
  perform public.business_record(w,gen_random_uuid(),'void',jsonb_build_object(
    'record',pg_temp.k(26),'reason','Wrong invoice'));
  assert public.business_book(w)#>>'{reversed_payments,0,proof_path}'=receipt;
  assert pg_temp.can_read(receipt) and pg_temp.can_read(sale);
  -- A previously uploaded receipt cannot be linked after a correction.
  perform public.business_record(w,pg_temp.k(30),'Income received',base);
  perform pg_temp.stage(pg_temp.obj('income',30));
  perform public.business_record(w,gen_random_uuid(),'void',jsonb_build_object(
    'record',pg_temp.k(30),'reason','Wrong receipt'));
  perform pg_temp.deny_link(w,'income',30,pg_temp.obj('income',30));
  perform public.business_record(w,pg_temp.k(31),'settle',pay||'{"reference":"correction"}');
  perform pg_temp.stage(pg_temp.obj('payment',31));
  perform public.business_record(w,gen_random_uuid(),'reverse_settlement',jsonb_build_object(
    'record',pg_temp.k(31),'reason','Wrong amount'));
  perform pg_temp.deny_link(w,'payment',31,pg_temp.obj('payment',31));
  assert pg_temp.can_discard(pg_temp.obj('income',30)) and pg_temp.can_discard(pg_temp.obj('payment',31));
  perform pg_temp.actor(3);
  perform pg_temp.deny_link(w,'request',28,pg_temp.obj('request',28));
  perform pg_temp.deny_upload(pg_temp.obj('request',28,101));
  perform pg_temp.actor(6);
  assert public.business_book(w) is null and not pg_temp.can_read(claim) and not pg_temp.can_read(receipt);
end$$;

reset role;
-- Simulate a linked object missing from Storage. Customers cannot replace it.
update public.requests set proof_path=pg_temp.obj('request',32) where id=pg_temp.k(32);
set local role authenticated;
do $$begin
  perform pg_temp.actor(3);
  perform pg_temp.deny_upload(pg_temp.obj('request',32));
end$$;
reset role;
update public.workspaces set paid_through=now()-interval '1 day' where id=pg_temp.k(10);
set local role authenticated;
do $$begin
  perform pg_temp.actor(2);
  assert pg_temp.can_read(pg_temp.obj('request',21));
  perform pg_temp.deny_upload(pg_temp.obj('request',29,104));
  perform pg_temp.actor(3);
  assert pg_temp.can_read(pg_temp.obj('request',21));
  perform pg_temp.deny_link(pg_temp.k(10),'request',29,pg_temp.obj('request',29));
end$$;
reset role;
update public.workspaces set paid_through=now()+interval '1 month' where id=pg_temp.k(10);
delete from public.members where workspace_id=pg_temp.k(10) and user_id=pg_temp.k(3);
set local role authenticated;
do $$begin
  perform pg_temp.actor(3);
  assert not pg_temp.can_read(pg_temp.obj('request',21)) and not pg_temp.can_read(pg_temp.obj('request',21,101));
  perform pg_temp.deny_link(pg_temp.k(10),'request',29,pg_temp.obj('request',29));
end$$;
reset role;
update public.workspaces set suspended=true where id=pg_temp.k(10);
set local role authenticated;
do $$begin
  perform pg_temp.actor(1);
  assert not pg_temp.can_read(pg_temp.obj('request',21)) and not pg_temp.can_read(pg_temp.k(27)||'/old.pdf');
  perform pg_temp.deny_upload(pg_temp.obj('request',29,104));
end$$;
rollback;

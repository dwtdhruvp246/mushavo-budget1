-- Two pages can independently post the same setup draft after an interrupted save.
begin;
set constraints all immediate;
insert into auth.users(id,email) values
  ('de010000-0000-4000-8000-000000000001','draft-owner@example.invalid'),
  ('de010000-0000-4000-8000-000000000002','draft-reviewer@example.invalid');
insert into public.workspaces(id,owner_id,kind,name,plan,paid_through,currency,seats)
  values('de020000-0000-4000-8000-000000000001','de010000-0000-4000-8000-000000000001',
    'Business','Draft company','Business',now()+interval '1 year','USD',10);
insert into public.members(workspace_id,user_id,role) values
  ('de020000-0000-4000-8000-000000000001','de010000-0000-4000-8000-000000000002','Reviewer');
set local role authenticated;
select set_config('request.jwt.claim.sub','de010000-0000-4000-8000-000000000001',true);
do $$
declare
  w uuid:='de020000-0000-4000-8000-000000000001';
  bank uuid:=gen_random_uuid(); opening uuid:=gen_random_uuid(); version uuid; other uuid;
  draft jsonb:='{"draft_title":"Sale","draft_type":"Income received","draft_amount":"1200","draft_currency":"USD","draft_date":"2024-01-03"}';
  sale jsonb:='{"title":"Sale","party":"Customer","amount":"1200","currency":"USD","date":"2024-01-03","source":"Bank transfer","setup_draft":"yes"}';
  item jsonb:='{"title":"Supplies","party":"Paper shop","amount":"75","date":"2024-01-05","source":"Cash","currency":"USD","setup_draft":"yes"}';
  book jsonb; action text; prev uuid;
begin
  begin
    perform public.save_business_setup(w,2,'{"timezone":"Harare"}');
    assert false,'Invalid time zone advanced beyond Company details';
  exception when raise_exception then assert sqlerrm like 'Select a valid time zone%'; end;
  perform public.save_business_setup(w,2,'{"timezone":"Africa/Harare"}');
  perform public.save_business_setup(w,4,draft,false);
  version:=(public.business_book(w)#>>'{setup,draft_version}')::uuid;
  assert version is not null;
  perform public.save_business_setup(w,4,draft||jsonb_build_object('draft_version',version),true);
  assert public.business_book(w)#>>'{setup,draft_version}'=version::text;
  perform public.business_opening_action(w,opening,'save',jsonb_build_object(
    'version',null,'date','2024-01-01','assignments','[]'::jsonb,'accounts',jsonb_build_array(
      jsonb_build_object('id',bank,'name','Bank','kind','Current','currency','USD','opening','500','reference','Statement','verified',true))));
  perform public.business_opening_action(w,gen_random_uuid(),'activate',jsonb_build_object('version',opening,'confirmed',true));
  begin
    perform public.business_record(w,version,'Income received',sale);
    assert false,'Missing account accepted';
  exception when raise_exception then assert sqlerrm like 'Select an active company account%'; end;
  assert public.business_book(w)#>>'{setup,draft_version}'=version::text;
  sale:=sale||jsonb_build_object('account',bank);
  begin
    perform public.business_record(w,gen_random_uuid(),'Income received',sale);
    assert false,'Obsolete client used an unrelated draft key';
  exception when raise_exception then assert sqlerrm like 'This setup draft changed%'; end;
  perform set_config('request.jwt.claim.sub','de010000-0000-4000-8000-000000000002',true);
  begin
    perform public.business_record(w,version,'Income received',sale);
    assert false,'Reviewer posted the owner draft';
  exception when raise_exception then assert sqlerrm like 'Only the owner%'; end;
  perform set_config('request.jwt.claim.sub','de010000-0000-4000-8000-000000000001',true);
  perform public.business_record(w,version,'Income received',sale);
  perform public.business_record(w,version,'Income received',sale);
  begin
    perform public.business_record(w,version,'Income received',sale||'{"amount":"1201"}'::jsonb);
    assert false,'Changed retry was accepted';
  exception when raise_exception then assert sqlerrm like 'This draft was already recorded%'; end;
  begin
    perform public.save_business_setup(w,4,draft||jsonb_build_object('draft_version',version),true);
    assert false,'Outdated setup page recreated a posted draft';
  exception when raise_exception then assert sqlerrm like 'This setup draft changed%'; end;
  book:=public.business_book(w);
  assert book#>>'{setup,draft,draft_title}' is null and jsonb_array_length(book->'income')=1;
  assert (book#>>'{cashbook,accounts,0,balance}')::numeric=1700 and jsonb_array_length(book#>'{cashbook,entries}')=1;
  other:=(book#>>'{setup,draft_version}')::uuid;
  assert other<>version;
  -- A deliberate edit replaces the version. An older page cannot post it.
  perform public.save_business_setup(w,4,draft||jsonb_build_object('draft_version',other),true);
  prev:=(public.business_book(w)#>>'{setup,draft_version}')::uuid;
  foreach action in array array['Company expense','Supplier bill'] loop
    perform public.save_business_setup(w,4,jsonb_build_object('draft_title','Supplies','draft_amount','75',
      'draft_currency','USD','draft_date','2024-01-05','draft_type',action,'draft_version',prev),true);
    other:=(public.business_book(w)#>>'{setup,draft_version}')::uuid;
    assert other<>prev;
    begin
      perform public.business_record(w,prev,'Income received',sale);
      assert false,'A replaced draft was posted';
    exception when raise_exception then assert sqlerrm like 'This setup draft changed%'; end;
    if action='Company expense' then item:=item||'{"owner_entry":"ready"}'::jsonb;
    else item:=item-'owner_entry'; end if;
    perform public.business_record(w,other,action,item);
    perform public.business_record(w,other,action,item);
    prev:=(public.business_book(w)#>>'{setup,draft_version}')::uuid;
  end loop;
  book:=public.business_book(w);
  assert jsonb_array_length(book->'requests')=1 and jsonb_array_length(book->'bills')=2;
  assert (book#>>'{cashbook,accounts,0,balance}')::numeric=1700;
  -- Distinct intentionally identical sales must be allowed.
  perform public.save_business_setup(w,4,draft||jsonb_build_object('draft_version',prev),true);
  other:=(public.business_book(w)#>>'{setup,draft_version}')::uuid;
  perform public.business_record(w,version,'Income received',sale);
  assert public.business_book(w)#>>'{setup,draft_version}'=other::text;
  begin
    perform public.business_record(w,other,'Income received',sale);
    assert false,'A duplicate sale needs confirmation';
  exception when sqlstate 'MB412' then null; end;
  assert public.business_book(w)#>>'{setup,draft_version}'=other::text;
  assert public.business_book(w)#>>'{setup,draft,draft_title}'='Sale';
  assert jsonb_array_length(public.business_book(w)#>'{cashbook,entries}')=1;
  perform public.business_record(w,other,'Income received',sale||'{"separate_income":"yes"}');
  perform public.business_record(w,other,'Income received',sale||'{"separate_income":"yes"}');
  book:=public.business_book(w);
  assert jsonb_array_length(book->'income')=2 and (book#>>'{cashbook,accounts,0,balance}')::numeric=2900;
  -- The reporting currency is still USD until Finish setup. A previous
  -- client must not change a saved ZAR draft silently on the first post.
  prev:=(book#>>'{setup,draft_version}')::uuid;
  perform public.save_business_setup(w,4,jsonb_build_object('enabled','ZAR','draft_title','Freight',
    'draft_amount','250','draft_currency','ZAR','draft_date','2024-01-05',
    'draft_type','Company expense','draft_version',prev),false);
  other:=(public.business_book(w)#>>'{setup,draft_version}')::uuid;
  item:='{"title":"Freight","owner_entry":"ready","amount":"250","date":"2024-01-05","currency":"USD","setup_draft":"yes"}';
  begin
    perform public.business_record(w,other,'Company expense',item);
    assert false,'A draft in a pending currency was posted as USD';
  exception when raise_exception then assert sqlerrm like 'Enable the saved draft currency%'; end;
  -- Completed receipt retries remain valid even during new setup edits.
  perform public.business_record(w,version,'Income received',sale);
  book:=public.business_book(w);
  assert book#>>'{setup,draft_version}'=other::text and book#>>'{setup,draft,draft_currency}'='ZAR';
  assert jsonb_array_length(book->'requests')=1 and jsonb_array_length(book->'income')=2;
  perform public.save_business_setup(w,4,'{}',true);
  item:=item||'{"currency":"ZAR","reporting_amount":"15"}'::jsonb;
  perform public.business_record(w,other,'Company expense',item);
  perform public.business_record(w,other,'Company expense',item);
  book:=public.business_book(w);
  assert jsonb_array_length(book->'requests')=2;
  assert exists(select from jsonb_array_elements(book->'requests') r
    where r->>'currency'='ZAR' and (r->>'amount')::numeric=250);
  assert book#>>'{setup,draft,draft_title}' is null;
end $$;
rollback;

begin;
set constraints all immediate;
insert into auth.users(id,email) values
 ('a6500000-0000-4000-8000-000000000001','planner-one@example.invalid'),
 ('a6500000-0000-4000-8000-000000000002','planner-two@example.invalid'),
 ('a6500000-0000-4000-8000-000000000003','planner-viewer@example.invalid');
insert into public.workspaces(id,owner_id,name,kind,currency,plan,paid_through,seats)
 values('a6500000-0000-4000-8000-000000000020','a6500000-0000-4000-8000-000000000001','Family fixture','Family','USD','Family',now()+interval '1 year',5);
insert into public.members(workspace_id,user_id,role) values('a6500000-0000-4000-8000-000000000020','a6500000-0000-4000-8000-000000000003','Viewer');
update mushavo_internal.reminder_transport set ready_at=now();
set local role authenticated;
select set_config('request.jwt.claim.sub','a6500000-0000-4000-8000-000000000001',true);
do $$
declare space uuid; family uuid:='a6500000-0000-4000-8000-000000000020'; acct uuid:='a6500000-0000-4000-8000-000000000010';
 b uuid:='a6500000-0000-4000-8000-000000000011'; paid uuid:='a6500000-0000-4000-8000-000000000012';
 target uuid:='a6500000-0000-4000-8000-000000000013'; fam_bill uuid:='a6500000-0000-4000-8000-000000000021';
 d date:=current_date; o public.bill_occurrences; dry jsonb; batch uuid; single public.statement_lines; decision jsonb; intent uuid:=gen_random_uuid();
 income uuid; line2 uuid; cap numeric; diag text; denial boolean;
begin
 select id into strict space from public.workspaces where owner_id=auth.uid() and kind='Personal';
 perform public.create_cashbook_account(acct,space,'Everyday','Bank','USD',2200,d-1);
 perform public.save_dashboard_schedule(b,false,space,'Large fixture bill',1000,'USD','Other',null,'Monthly',1,d+2,3,'');
 perform public.record_payment(paid,b,d+2,d,200,'Card','Already paid',null,null);
 perform public.save_cashbook_entry(gen_random_uuid(),acct,'Cash Out',null,null,null,paid,null,null,null,null,null);
 select * into strict o from public.bill_occurrences where bill_id=b and nominal_due=d+2;
 if (select occurrence_id from public.payments where id=paid)<>o.id then raise exception 'Payment lost original installment'; end if;
 perform public.manage_set_aside(target,b,d+2,'create',jsonb_build_object('account',acct,'by',d+2,'first',d,'days',7));
 perform public.manage_set_aside(gen_random_uuid(),b,d+2,'reserve',jsonb_build_object('amount','300'));
 select coalesce(sum(amount),0) into cap from public.movements where account_id=acct;
 if cap<>-200 then raise exception 'Earmark moved actual money'; end if;
 perform public.save_payday(gen_random_uuid(),space,'USD','plan',jsonb_build_object('payday',d+4,'timezone','UTC','accounts',
   jsonb_build_array(jsonb_build_object('id',acct,'daily','0','reviewed',true))));
 perform public.save_payday(gen_random_uuid(),space,'USD','fund',jsonb_build_object('account',acct,'bill',b));
 perform public.save_payday(gen_random_uuid(),space,'USD','inflow',jsonb_build_object('account',acct,'date',d+3,'label','Expected pay','amount','300'));
 dry:=public.payday_forecast(space,'USD',jsonb_build_object(acct::text,'250'));
 if dry->>'state'<>'covered' or (select min((value->>'low')::numeric) from jsonb_array_elements(dry->'days'))<>950 then
   raise exception 'Wrong projected minimum or completeness: %',dry; end if;
 if (dry->'days'->3->>'cash')::numeric<>1250 then raise exception 'Wrong closing cash'; end if;
 batch:=public.stage_statement(gen_random_uuid(),acct,repeat('a',64),'Fixture Bank',jsonb_build_array(jsonb_build_object(
   'date',d,'net','-200','currency','USD','description','Bank debit','provider_id','ABC')),'{}');
 select * into strict single from public.statement_lines where batch_id=batch;
 decision:=jsonb_build_object(single.id::text,jsonb_build_object('action','payment','payment',paid));
 perform public.commit_statement(intent,batch,decision);
 perform public.commit_statement(intent,batch,decision);
 if (select count(*) from public.movements where account_id=acct)<>1 or (select sum(amount) from public.payments where bill_id=b)<>200 then raise exception 'Double-posted bank debit'; end if;
 perform public.correct_statement_line(gen_random_uuid(),single.id,'Remove evidence only');
 if exists(select from public.movements where payment_id=paid and reversal is not null) then raise exception 'Reversed preexisting posting'; end if;
 batch:=public.stage_statement(gen_random_uuid(),acct,repeat('b',64),'Wallet',jsonb_build_array(jsonb_build_object(
   'date',d,'net','-205','fee','5','currency','USD','description','Wallet spending')),'{}');
 select id into strict line2 from public.statement_lines where batch_id=batch;
 perform public.commit_statement(gen_random_uuid(),batch,jsonb_build_object(line2::text,jsonb_build_object('action','purchase')));
 if (select sum(m.amount) from public.statement_matches x join public.movements m on m.id=x.movement_id where x.line_id=line2)<>-205 then raise exception 'Wallet fee mismatch'; end if;
 perform public.correct_statement_line(gen_random_uuid(),line2,'Incorrect statement');
 if (select count(*) from public.payment_voids where line_id=line2)<>2 then raise exception 'Import-created purchase/fee survived correction'; end if;
 perform public.repost_statement_line(gen_random_uuid(),line2,jsonb_build_object('action','purchase'));
 if (select count(*) from public.statement_matches where line_id=line2 and corrected_at is null)<>2 then raise exception 'A corrected row could not be reviewed again'; end if;
 perform public.edit_installment(gen_random_uuid(),b,d+2,0,'edit',jsonb_build_object('amount',1100,'date',d+2,'reason','Confirmed bill adjustment'));
 select * into strict o from public.bill_occurrences where id=o.id;
 if o.amount<>1100 or not exists(select from public.bill_amount_adjustments where occurrence_id=o.id) then raise exception 'Partial adjustment lost its audit'; end if;
 denial:=false;
 begin perform public.edit_installment(gen_random_uuid(),b,d+2,1,'skip','{}'); exception when others then denial:=true; end;
 if not denial then raise exception 'Skipped a partly paid bill'; end if;
 perform public.pay_installment(gen_random_uuid(),b,d+2,d,900,'Cash','settle',null,null,1);
 select id into strict income from public.payments where bill_id=b and amount=900;
 perform public.save_cashbook_entry(gen_random_uuid(),acct,'Cash Out',null,null,null,income,null,null,null,null,null);
 if (select sum(amount) from public.set_aside_entries where target_id=target)<>0 then raise exception 'Reserve was not consumed exactly once'; end if;
 perform public.reverse_cash((select id from public.movements where payment_id=income),'Fixture reversal');
 if (select sum(amount) from public.set_aside_entries where target_id=target)<>300 then raise exception 'Reversed debit did not restore the reserve'; end if;
 perform public.save_dashboard_schedule(fam_bill,false,family,'Family obligation',5,'USD','Other',auth.uid(),'Once-off',1,d,0,'');
 perform public.manage_set_aside(gen_random_uuid(),fam_bill,d,'create',jsonb_build_object('by',d,'first',d,'days',7));
 if not (public.reminder_time_zones() @> array['UTC','Africa/Johannesburg','America/New_York','Asia/Kathmandu','US/Eastern'])
   then raise exception 'Missing supported reminder time zones'; end if;
 if has_function_privilege('anon','public.reminder_time_zones()','execute') then raise exception 'Anonymous access to reminder time zones'; end if;
 denial:=false;
 begin
   perform public.reminder_settings(space,'request','Mars/Olympus','00:00');
 exception when raise_exception then
   if sqlerrm<>'Choose a valid time and time zone.' then raise; end if;
   denial:=true;
 end;
 if not denial then raise exception 'Accepted an unsupported reminder time zone'; end if;
 if public.reminder_settings(space,'request','UTC','00:00')<>'pending' then raise exception 'Consent not requested'; end if;
 if public.reminder_settings(space,'confirm',null,null,'WRONG')<>'incorrect' then raise exception 'Accepted an invalid code'; end if;
 perform set_config('request.jwt.claim.sub','a6500000-0000-4000-8000-000000000003',true);
 if exists(select from public.bill_occurrences where bill_id=b) or exists(select from public.statement_lines where id=line2) or exists(select from public.payday_plans where workspace_id=space)
   then raise exception 'Family viewer saw Personal information'; end if;
 if not exists(select from public.set_aside_targets where workspace_id=family) then raise exception 'Viewer could not read Family target'; end if;
 denial:=false; begin perform public.manage_set_aside(gen_random_uuid(),fam_bill,d,'reserve','{"amount":1}'); exception when insufficient_privilege then denial:=true; end;
 if not denial then raise exception 'Viewer changed target'; end if;
 perform set_config('request.jwt.claim.sub','a6500000-0000-4000-8000-000000000002',true);
 if exists(select from public.bill_schedule_versions where workspace_id in(space,family)) or exists(select from public.reminder_preferences where workspace_id=space) then raise exception 'Peer visibility exceeded scope'; end if;
 denial:=false;begin perform public.payday_forecast(space,'USD');exception when insufficient_privilege then denial:=true;end;
 if not denial then raise exception 'Peer forecast allowed';end if;
 if has_table_privilege('authenticated','public.statement_lines','insert') or has_function_privilege('anon','public.pay_installment(uuid,uuid,date,date,numeric,text,text,uuid,text,bigint)','execute')
   then raise exception 'Client can bypass authenticated commands'; end if;
end $$;
reset role;
-- Use synthetic verification mail only. The test transaction is rolled back.
do $$ declare pref public.reminder_preferences; challenge text; code text; job jsonb; worker_token text; due_bill uuid:=gen_random_uuid(); role_bill uuid:=gen_random_uuid(); uid uuid:='a6500000-0000-4000-8000-000000000001';
 family uuid:='a6500000-0000-4000-8000-000000000020'; stale_job uuid:=gen_random_uuid();
 family_pref uuid; previous_code text; current_code text; legacy_code constant text:='A0B1C2D3E4';
 fixture_endpoint constant text:='https://verification-dispatch.example.invalid/job';
begin
 select * into strict pref from public.reminder_preferences where recipient=uid;
 perform set_config('request.jwt.claim.sub',uid::text,true);
 if not exists(select from mushavo_internal.reminder_deliveries where preference=pref.id and state='waiting' and kind='verify')
   then raise exception 'An unavailable sender endpoint lost the verification request'; end if;
 perform vault.create_secret(fixture_endpoint,'mushavo_reminder_endpoint');
 perform mushavo_internal.reminder_tick();
 if (select count(*) from net.http_request_queue where url=fixture_endpoint)<>1
   then raise exception 'Scheduled job did not recover a pending verification'; end if;
 perform public.reminder_settings(family,'request','Africa/Harare','09:00');
 if (select count(*) from net.http_request_queue where url=fixture_endpoint and method='POST' and
     headers->>'X-Mushavo-Job'=(select decrypted_secret from vault.decrypted_secrets where name='mushavo_reminder_cron_token'))<>2
   then raise exception 'New verification did not immediately queue an authenticated worker invocation'; end if;
 perform public.reminder_settings(family,'request','Africa/Harare','09:00');
 if (select count(*) from net.http_request_queue where url=fixture_endpoint)<>2
   then raise exception 'Repeated request scheduled a second worker during cooldown'; end if;
 select id into strict family_pref from public.reminder_preferences where workspace_id=family and recipient=uid;
 select d.code into strict previous_code from mushavo_internal.reminder_deliveries d where preference=family_pref and state='waiting';
 update mushavo_internal.reminder_verification set requested_at=now()-interval '3 minutes' where preference=family_pref;
 perform public.reminder_settings(family,'request','Africa/Harare','09:00');
 select d.code into strict current_code from mushavo_internal.reminder_deliveries d where preference=family_pref and state='waiting';
 if current_code is null or current_code !~ '^[0-9]{6}$' then raise exception 'Replacement code must contain six digits'; end if;
 if public.reminder_settings(family,'confirm',null,null,previous_code) is distinct from 'incorrect' then raise exception 'A replaced code was accepted'; end if;
 update mushavo_internal.reminder_verification set attempts=4 where preference=family_pref;
 if public.reminder_settings(family,'confirm',null,null,'wrong') is distinct from 'incorrect' then raise exception 'Invalid final attempt was accepted'; end if;
 if public.reminder_settings(family,'confirm',null,null,current_code) is distinct from 'expired' then raise exception 'Code remained usable after five failed attempts'; end if;
 -- Simulate a still-valid challenge issued by the previous release.
 update mushavo_internal.reminder_verification set digest=sha256(convert_to(legacy_code,'UTF8')),attempts=0 where preference=family_pref;
 if public.reminder_settings(family,'confirm',null,null,lower(legacy_code)) is distinct from 'enabled' then raise exception 'Outstanding earlier code was rejected'; end if;
 perform public.reminder_settings(family,'off',null,null);
 if has_function_privilege('anon','mushavo_internal.dispatch_reminder_worker()','execute')
   or has_function_privilege('authenticated','mushavo_internal.dispatch_new_verification()','execute')
   then raise exception 'Mail dispatch helpers exposed to a client'; end if;
 insert into mushavo_internal.reminder_deliveries(id,preference,bill_id,nominal,local_day,kind,next_attempt)
 values(stale_job,pref.id,'a6500000-0000-4000-8000-000000000011',current_date-1,current_date-1,'due',now()-interval '1 hour');
 -- A previously leased challenge can return for retry after the user requested a replacement.
 insert into mushavo_internal.reminder_deliveries(preference,local_day,kind,code,next_attempt)
 values(pref.id,current_date,'verify','SUPERSEDED',now()-interval '1 hour');
 select decrypted_secret into worker_token from vault.decrypted_secrets where name='mushavo_reminder_cron_token';
 job:=public.claim_bill_reminder(worker_token);
 if job->>'kind' is distinct from 'verify' or not exists(select from mushavo_internal.reminder_deliveries where id=stale_job and state='waiting')
   then raise exception 'Verification waited behind an older daily delivery'; end if;
 challenge:=job->>'code';
 if challenge is null or challenge !~ '^[0-9]{6}$' then raise exception 'First verification email must contain six digits'; end if;
 perform public.finish_bill_reminder((job->>'id')::uuid,(job->>'lease')::uuid,'sent','fictional verification receipt');
 if public.claim_bill_reminder(worker_token) is not null then raise exception 'Verification was claimed twice'; end if;
 code:=public.reminder_settings(pref.workspace_id,'confirm',null,null,challenge);
 if code<>'enabled' then raise exception 'Valid mailbox verification failed'; end if;
 if public.reminder_settings(pref.workspace_id,'confirm',null,null,challenge) is distinct from 'expired' then raise exception 'A used code was accepted twice'; end if;
 perform public.save_dashboard_schedule(due_bill,false,pref.workspace_id,'Reminder test',1,'USD','Other',null,'Once-off',1,current_date,0,'');
 perform mushavo_internal.enqueue_reminders(); perform mushavo_internal.enqueue_reminders();
 if (select count(*) from mushavo_internal.reminder_deliveries where bill_id=due_bill)<>1 then raise exception 'Missed eligible reminder or queued it twice'; end if;
 job:=public.claim_bill_reminder(worker_token);
 if job->>'bill' is distinct from due_bill::text or job->>'kind'<>'due' then raise exception 'Incorrect background delivery'; end if;
 perform public.finish_bill_reminder((job->>'id')::uuid,(job->>'lease')::uuid,'sent','fictional provider receipt');
 if public.claim_bill_reminder(worker_token) is not null then raise exception 'Delivery was claimed again'; end if;
 if exists(select from mushavo_internal.reminder_deliveries where preference=pref.id and kind='due' group by bill_id,nominal,local_day having count(*)>1) then raise exception 'Duplicate daily reminder'; end if;
 -- A customer may also be assigned to staff. Keep saved preferences but
 -- suppress routine mail when Super Admin access is assigned after queueing.
 perform public.save_dashboard_schedule(role_bill,false,pref.workspace_id,'Role change reminder',1,'USD','Other',null,'Once-off',1,current_date,0,'');
 perform mushavo_internal.enqueue_reminders();
 if not exists(select from mushavo_internal.reminder_deliveries where bill_id=role_bill and state='waiting')
   then raise exception 'Incomplete role change fixture'; end if;
 insert into public.staff(user_id,role) values(uid,'Super Admin');
 if exists(select from mushavo_internal.reminder_candidates(now(),pref.id))
   then raise exception 'Super Admin eligible for a daily reminder'; end if;
 -- Inspect the row in a new statement after the claim updates its state.
 job:=public.claim_bill_reminder(worker_token);
 if job is not null then raise exception 'Queued daily reminder handed off after promotion'; end if;
 if not exists(select from mushavo_internal.reminder_deliveries
     where bill_id=role_bill and state='cancelled' and attempts=0)
   then raise exception 'Existing reminder was not cancelled without an attempt'; end if;
 if not exists(select from public.reminder_preferences where id=pref.id and enabled)
   then raise exception 'A staff role change erased a reminder preference'; end if;
 delete from public.staff where user_id=uid;
 if not exists(select from mushavo_internal.reminder_candidates(now(),pref.id) where bill_id=role_bill)
   then raise exception 'Customer eligibility did not resume'; end if;
 update public.bills set paused=true where id='a6500000-0000-4000-8000-000000000011';
 perform public.manage_set_aside(gen_random_uuid(),'a6500000-0000-4000-8000-000000000011',current_date+2,'release',jsonb_build_object('amount',300));
 if (select sum(amount) from public.set_aside_entries where target_id='a6500000-0000-4000-8000-000000000013')<>0 then raise exception 'Paused schedule trapped an account earmark'; end if;
 perform public.reminder_settings(pref.workspace_id,'off',null,null);
 if exists(select from mushavo_internal.reminder_candidates(now(),pref.id)) then raise exception 'Unsubscribed recipient eligible'; end if;
end $$;
rollback;

import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {runReminderJob} from '../supabase/functions/bill-reminders/delivery.mjs';

const [statusFile,project]=process.argv.slice(2);
assert.match(project,/^mb-audit-src-[a-zA-Z0-9]+$/);
const status=JSON.parse(readFileSync(statusFile,'utf8'));
function loopback(address) {
  const url=new URL(address);
  assert.ok(url.protocol==='http:' && ['localhost','127.0.0.1'].includes(url.hostname));
  return url.origin;
}
const db=loopback(status.API_URL);
const inbox=loopback(status.MAILPIT_URL || status.INBUCKET_URL || 'http://127.0.0.1:54324');
function sql(statement) {
  return execFileSync('docker',['exec','-i','supabase_db_'+project,'sh','-c',
    'export PGPASSWORD="$POSTGRES_PASSWORD"; exec psql -XqAt -v ON_ERROR_STOP=1 -h 127.0.0.1 -U supabase_admin -d postgres'],
    {input:statement,encoding:'utf8'}).trim();
}
assert.equal(sql("select count(*) from vault.secrets where name='mushavo_reminder_endpoint'"),'0');
assert.equal(sql('select enabled_at is null from mushavo_internal.subscription_mail_config where singleton'),'t');
const token=sql("select decrypted_secret from vault.decrypted_secrets where name='mushavo_reminder_cron_token'");
assert.ok(token.length>=32);
const env={SUPABASE_URL:db,SUPABASE_SERVICE_ROLE_KEY:status.SERVICE_ROLE_KEY,
  ZOHO_CLIENT_ID:'fixture',ZOHO_CLIENT_SECRET:'fixture',ZOHO_REFRESH_TOKEN:'fixture',ZOHO_MAIL_ACCOUNT_ID:'1'};
const owner=randomUUID(), member=randomUUID(), finance=randomUUID(), workspace=randomUUID(), price=randomUUID();
const declined=randomUUID(), approved=randomUUID(), email='owner-'+owner+'@example.invalid';
const subjects=[
  'Your Mushavo Budget subscription expires in 3 days',
  'Your subscription expires tomorrow',
  'Your subscription has expired',
  'Subscription renewed successfully – Payment receipt'
];
const attempts=[];
async function mailbox(path,body) {
  const res=await fetch(inbox+'/api/v1/'+path,{method:body?'POST':'GET',redirect:'error',
    headers:{'Content-Type':'application/json'},body:body && JSON.stringify(body)});
  assert.ok(res.ok,'Isolated inbox returned '+res.status);
  if(!body)return res.json();
}
// Only PostgREST and the local inbox can receive requests. No live Zoho credentials or HTTP calls.
async function localDelivery(input,options) {
  const url=new URL(input);
  if(url.origin===db && url.pathname.startsWith('/rest/v1/rpc/'))return fetch(url,{...options,redirect:'error'});
  if(url.href==='https://accounts.zoho.com/oauth/v2/token')return Response.json({access_token:'fixture'});
  assert.equal(url.href,'https://mail.zoho.com/api/accounts/1/messages');
  const mail=JSON.parse(options.body);
  attempts.push([mail.fromAddress,mail.toAddress,mail.subject,mail.mailFormat]);
  assert.equal(mail.toAddress,email);
  await mailbox('send',{From:{Email:mail.fromAddress},To:[{Email:mail.toAddress}],Subject:mail.subject,HTML:mail.content});
  return Response.json({status:{code:200},data:{messageId:randomUUID()}});
}
async function deliver() {
  const req=new Request(db+'/functions/v1/bill-reminders',{method:'POST',headers:{'X-Mushavo-Job':token}});
  assert.equal((await runReminderJob(req,k=>env[k],localDelivery)).status,200);
}
async function check(expected,receipt) {
  // Concurrent claimers and a repeated scheduler pass must agree on a single delivery.
  sql('select mushavo_internal.reminder_tick()');
  await Promise.all([deliver(),deliver()]);
  sql('select mushavo_internal.reminder_tick()');
  await deliver();
  assert.deepEqual(attempts,subjects.slice(0,expected).map(subject=>['notifications@mushavobudget.com',email,subject,'html']));
  const messages=(await mailbox('messages')).messages.filter(m=>m.To.some(to=>to.Address===email));
  assert.equal(messages.length,expected);
  const matches=messages.filter(m=>m.Subject===subjects[expected-1]);
  assert.equal(matches.length,1);
  const item=await mailbox('message/'+matches[0].ID);
  assert.deepEqual(item.To.map(to=>to.Address),[email]);
  assert.match(item.HTML,/USD 24\.50/);
  assert.match(item.HTML,/Family/);
  assert.doesNotMatch(item.HTML,/Private test reference|Fictional payer/);
  const link=new URL(item.HTML.match(/<a [^>]*href="([^"]+)"/)[1].replaceAll('&amp;','&'));
  assert.equal(link.origin+link.pathname,'https://mushavobudget.com/workspace');
  assert.equal(link.searchParams.get('workspace'),workspace);
  assert.equal(link.searchParams.get('tab'),'Subscription');
  if(receipt) {
    assert.equal(link.searchParams.get('receipt'),receipt);
    assert.ok(!link.searchParams.has('renew'));
  } else {
    assert.equal(link.searchParams.get('renew'),'1');
    const end=sql(`select paid_through from public.workspaces where id='${workspace}'`);
    assert.equal(Date.parse(link.searchParams.get('expires')),Date.parse(end));
  }
}
function submit(id) {
  sql(`begin;
    set local role authenticated;
    set local request.jwt.claim.sub='${owner}';
    select public.billing_submit('${id}','${workspace}','${price}','renew',3,null,
      public.billing_quote('${workspace}','${price}','renew',3,null),'EFT',current_date,
      'Private test reference',null,null,'Fictional payer');
    commit;`);
}
function review(id,accept) {
  sql(`begin;
    set local role authenticated;
    set local request.jwt.claims='{"sub":"${finance}","aal":"aal2"}';
    select public.billing_review('${id}',${accept},'Fixture decision');
    select public.billing_review('${id}',${accept},'Fixture decision');
    commit;`);
}

sql(`begin;
  set constraints all immediate;
  insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data) values
    ('${owner}','${email}',now(),'{}'),
    ('${member}','member-${member}@example.invalid',now(),'{}'),
    ('${finance}','finance-${finance}@example.invalid',now(),'{"staff_only":true}');
  insert into public.staff(user_id,role) values ('${finance}','Finance');
  insert into auth.mfa_factors(user_id,id,factor_type,status,created_at,updated_at) values
    ('${finance}',gen_random_uuid(),'totp','verified',now(),now());
  insert into public.prices(id,plan,cycle,currency,amount,included_seats,monthly_seat_price)
    values ('${price}','Family','Monthly','USD',20,2,4.50);
  insert into public.workspaces(id,owner_id,kind,plan,name,billing_currency,billing_cycle,seats,term_started_at,paid_through)
    values ('${workspace}','${owner}','Family','Family','Inbox household','USD','Monthly',3,
      now()-interval '27 days',(date_trunc('day',now() at time zone 'UTC') at time zone 'UTC') + interval '3 days');
  insert into public.members(workspace_id,user_id,role) values ('${workspace}','${member}','Viewer');
  update mushavo_internal.subscription_mail_config set enabled_at=now()-interval '5 minutes' where singleton;
  commit;`);
try {
  await check(1);
  sql(`update public.workspaces set paid_through=(date_trunc('day',now() at time zone 'UTC') at time zone 'UTC') + interval '1 day' where id='${workspace}'`);
  // The payment can arrive between the five-minute scheduler and the sender.
  sql('select mushavo_internal.reminder_tick()');
  assert.equal(sql(`select count(*) from mushavo_internal.subscription_mail where workspace_id='${workspace}' and state='waiting'`),'1');
  submit(declined);
  sql('select mushavo_internal.reminder_tick()');
  await deliver();
  assert.equal(attempts.length,1,'Reminders must pause during payment review');
  review(declined,false);
  await check(2);
  sql(`update public.workspaces set paid_through=now()-interval '1 minute' where id='${workspace}'`);
  await check(3);
  submit(approved);
  review(approved,true);
  const receipt=sql(`select i.receipt from public.invoices i join public.workspaces w on w.id=i.workspace_id
    where i.id='${approved}' and i.status='Approved' and i.amount=24.50 and w.paid_through=i.term_end and w.paid_through>now()`);
  assert.match(receipt,/^[0-9a-f-]{36}$/);
  await check(4,receipt);
} finally {
  // The worker sees committed rows. Remove only this rehearsal's fixtures before the restore test.
  sql(`begin;
    update mushavo_internal.subscription_mail_config set enabled_at=null where singleton;
    delete from mushavo_internal.billing_history where workspace_id='${workspace}';
    delete from public.invoices where id in ('${approved}','${declined}');
    delete from public.prices where id='${price}';
    delete from public.members where workspace_id='${workspace}';
    delete from public.workspaces where owner_id in ('${owner}','${member}');
    delete from public.staff where user_id='${finance}';
    delete from auth.mfa_factors where user_id='${finance}';
    delete from auth.users where id in ('${owner}','${member}','${finance}');
    commit;`);
}
console.log('Isolated inbox received all four owner emails once. Review pause, decline, approval, extra seat price and receipt link passed.');

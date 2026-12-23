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
assert.equal(sql('select enabled_at is null from mushavo_internal.notice_mail_config where singleton'),'t');
const token=sql("select decrypted_secret from vault.decrypted_secrets where name='mushavo_reminder_cron_token'");
assert.ok(token.length>=32);
const env={SUPABASE_URL:db,SUPABASE_SERVICE_ROLE_KEY:status.SERVICE_ROLE_KEY,
  ZOHO_CLIENT_ID:'fixture',ZOHO_CLIENT_SECRET:'fixture',ZOHO_REFRESH_TOKEN:'fixture',ZOHO_MAIL_ACCOUNT_ID:'1'};
const owner=randomUUID(), email='notices-'+owner+'@example.invalid';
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
try {
  sql(`begin;
    update mushavo_internal.notice_mail_config set enabled_at=now()-interval '1 second';
    insert into auth.users(id,email,created_at,raw_app_meta_data,raw_user_meta_data)
      values('${owner}','${email}',now(),'{}','{"full_name":"Kuda Example"}');
    commit;`);
  await deliver();
  assert.equal(attempts.length,0,'An unconfirmed address was welcomed');
  sql(`update auth.users set email_confirmed_at=now() where id='${owner}'`);
  await Promise.all([deliver(),deliver()]);
  await deliver();
  assert.deepEqual(attempts,[['notifications@mushavobudget.com',email,'Welcome to Mushavo Budget','html']]);
  const found=(await mailbox('messages')).messages.filter(m=>m.To.some(to=>to.Address===email));
  assert.equal(found.length,1);
  const item=await mailbox('message/'+found[0].ID);
  assert.match(item.HTML,/Welcome, Kuda!/);
  assert.equal(sql(`select state from mushavo_internal.notice_mail where recipient='${owner}'`),'sent');
}finally{
  sql(`begin;
    update mushavo_internal.notice_mail_config set enabled_at=null,last_wake_tx=null;
    delete from mushavo_internal.notice_mail where recipient='${owner}';
    delete from public.workspaces where owner_id='${owner}';
    delete from auth.users where id='${owner}';
    commit;`);
}
console.log('Disposable inbox received one personalised welcome after verification, including simultaneous sender runs.');

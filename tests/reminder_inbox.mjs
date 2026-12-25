import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomBytes,randomUUID} from 'node:crypto';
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
const credentials={email:'reminder-'+randomUUID()+'@example.invalid',password:randomBytes(24).toString('base64url')};
function sql(statement) {
  return execFileSync('docker',['exec','-i','supabase_db_'+project,'sh','-c',
    'export PGPASSWORD="$POSTGRES_PASSWORD"; exec psql -XqAt -v ON_ERROR_STOP=1 -h 127.0.0.1 -U supabase_admin -d postgres'],
    {input:statement,encoding:'utf8'}).trim();
}
// The disposable cron must never have a real delivery endpoint.
assert.equal(sql("select count(*) from vault.secrets where name='mushavo_reminder_endpoint'"),'0');
const jobToken=sql("select decrypted_secret from vault.decrypted_secrets where name='mushavo_reminder_cron_token'");
assert.ok(jobToken.length>=32);
const env={SUPABASE_URL:db,SUPABASE_SERVICE_ROLE_KEY:status.SERVICE_ROLE_KEY,
  ZOHO_CLIENT_ID:'fixture',ZOHO_CLIENT_SECRET:'fixture',ZOHO_REFRESH_TOKEN:'fixture',ZOHO_MAIL_ACCOUNT_ID:'1'};

async function checked(url,options={}) {
  const r=await fetch(url,{...options,redirect:'error'});
  assert.ok(r.ok,options.method+' '+new URL(url).pathname+' returned '+r.status);
  const raw=await r.text();
  return raw ? JSON.parse(raw) : null;
}
async function api(path,token,body) {
  const headers={apikey:token===status.SERVICE_ROLE_KEY?token:status.ANON_KEY,'Content-Type':'application/json'};
  if(token)headers.Authorization='Bearer '+token;
  return checked(db+path,{method:body?'POST':'GET',headers,body:body && JSON.stringify(body)});
}
const rpc=(name,token,body={})=>api('/rest/v1/rpc/'+name,token,body);

// Use the site's sender and the real local PostgREST queue. Replace only Zoho's
// OAuth and send endpoints with a loopback inbox that stores the outgoing email.
async function localDelivery(input,options) {
  const url=new URL(input);
  if(url.origin===db && url.pathname.startsWith('/rest/v1/rpc/'))return fetch(url,{...options,redirect:'error'});
  if(url.href==='https://accounts.zoho.com/oauth/v2/token')return Response.json({access_token:'fixture'});
  assert.equal(url.href,'https://mail.zoho.com/api/accounts/1/messages');
  const mail=JSON.parse(options.body);
  assert.equal(mail.toAddress,credentials.email);
  await checked(inbox+'/api/v1/send',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({
    From:{Email:mail.fromAddress},To:[{Email:mail.toAddress}],Subject:mail.subject,Text:mail.content
  })});
  return Response.json({status:{code:200},data:{messageId:randomUUID()}});
}
async function deliver() {
  const req=new Request(db+'/functions/v1/bill-reminders',{method:'POST',headers:{'X-Mushavo-Job':jobToken}});
  const result=await runReminderJob(req,key=>env[key],localDelivery);
  assert.equal(result.status,200);
}
async function mailbox(subject) {
  const messages=await checked(inbox+'/api/v1/messages');
  const matches=messages.messages.filter(m=>m.Subject===subject && m.To.some(to=>to.Address===credentials.email));
  assert.equal(matches.length,1,'Expected exactly one '+subject+' email in the isolated inbox');
  const item=await checked(inbox+'/api/v1/message/'+matches[0].ID);
  const link=item.Text.split(/\s+/).find(word=>word.startsWith('https://mushavobudget.com/workspace?'));
  assert.ok(link,'Missing workspace link in the delivered email');
  return {params:new URL(link).searchParams,text:item.Text};
}
const signIn=async()=>(await api('/auth/v1/token?grant_type=password',null,credentials)).access_token;

await deliver();
await api('/auth/v1/admin/users',status.SERVICE_ROLE_KEY,{...credentials,email_confirm:true});
const token=await signIn();
const [workspace]=await api('/rest/v1/workspaces?select=id&kind=eq.Personal',token);
const due=sql("select (timezone('UTC',now())::date+1)::text");
await api('/rest/v1/bills',token,{name:'Inbox rehearsal',workspace_id:workspace.id,category:'Other',amount:24.50,
  currency:'USD',due_date:due,recurrence:'Once-off'});
const [bill]=await api('/rest/v1/bills?select=id&workspace_id=eq.'+workspace.id,token);
const setting=(action,extra={})=>({p_workspace:workspace.id,p_action:action,p_zone:null,p_time:null,p_code:null,...extra});
const reminderStatus=()=>rpc('reminder_status',token,{p_workspace:workspace.id});
assert.deepEqual(await reminderStatus(),{status:'disabled',active:true,timezone:null,local_time:null,retry_seconds:0});
assert.equal(await rpc('reminder_status',token,{p_workspace:randomUUID()}),null);
assert.equal(sql("select has_function_privilege('anon','public.reminder_status(uuid)','execute')"),'f');
const request=()=>rpc('reminder_settings',token,setting('request',{p_zone:'UTC',p_time:'00:00'}));
assert.equal(await request(),'pending');
assert.equal(await rpc('reminder_settings',token,setting('off')),'disabled');
assert.deepEqual(await reminderStatus(),{status:'disabled',active:true,timezone:'UTC',local_time:'00:00:00',retry_seconds:0});
assert.equal(await request(),'pending');
assert.equal(await request(),'pending');
const pending=await reminderStatus();
assert.ok(pending.retry_seconds>0&&pending.retry_seconds<=120);
assert.deepEqual(pending,{status:'pending',active:true,timezone:'UTC',local_time:'00:00:00',retry_seconds:pending.retry_seconds});
await deliver();
const verification=await mailbox('Verify your Mushavo bill reminders');
assert.equal(verification.params.get('workspace'),workspace.id);
assert.equal(verification.params.get('reminders'),'verify');
const code=verification.text.match(/\b[0-9]{6}\b/)?.[0];
assert.ok(code,'Verification email needs a six-digit code');
assert.equal(await rpc('reminder_settings',await signIn(),setting('confirm',{p_code:code})),'enabled');
assert.deepEqual(await reminderStatus(),{status:'enabled',active:true,timezone:'UTC',local_time:'00:00:00',retry_seconds:0});
console.log('Reminder status verified cancellation, retry window, verification, access and private fields.');
sql('select mushavo_internal.reminder_tick()');
await deliver();
await deliver();
const reminder=await mailbox('Mushavo bill reminder');
assert.equal(reminder.params.get('workspace'),workspace.id);
assert.equal(reminder.params.get('tab'),'Payments');
assert.equal(reminder.params.get('bill'),bill.id);
assert.equal(reminder.params.get('installment'),due);
const [linked]=await api('/rest/v1/bills?select=id,workspace_id,due_date&id=eq.'+reminder.params.get('bill'),await signIn());
assert.deepEqual(linked,{id:bill.id,workspace_id:workspace.id,due_date:due});
// Leave this fictional preference enabled so the separate restore can prove
// it keeps the delivery time but requires a fresh opt-in.
console.log('Verified one six-digit email and one scheduled installment email in the isolated inbox, with fresh customer sign-in.');

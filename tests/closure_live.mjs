// End-to-end rehearsal on the disposable restore stack only. No outbound provider,
// production user, modified production clock, code, credentials or receipt in logs.
import {strict as assert} from 'node:assert';
import {execFileSync} from 'node:child_process';
import {randomUUID,randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {processClosures} from '../supabase/functions/bill-reminders/closure-worker.mjs';

const [statusFile,project]=process.argv.slice(2);
assert.match(project,/^mb-audit-restore-[a-z0-9]+$/);
assert.ok(statusFile.endsWith('/'+project+'.json'));
const status=JSON.parse(readFileSync(statusFile,'utf8'));
const origin=new URL(status.API_URL);
assert.ok(origin.protocol==='http:'&&['127.0.0.1','localhost'].includes(origin.hostname));
const db=origin.origin,service=status.SERVICE_ROLE_KEY,publish=status.PUBLISHABLE_KEY||status.ANON_KEY;
assert.ok(service&&publish);
const uuid=value=>{assert.ok(/^[a-f0-9-]{36}$/.test(value));return value;};
function sql(statement) {
  return execFileSync('docker',['exec','-i','supabase_db_'+project,'sh','-c',
    'export PGPASSWORD="$POSTGRES_PASSWORD"; exec psql -XqAt -v ON_ERROR_STOP=1 -h 127.0.0.1 -U supabase_admin -d postgres'],
    {input:statement,encoding:'utf8'}).trim();
}
async function local(url,options={}) {
  const u=new URL(url);
  assert.ok(u.origin===db&&/^\/(?:auth|storage|rest)\/v1\//.test(u.pathname),'Invalid fixture route');
  return fetch(u,{...options,redirect:'error'});
}
function send(path,body,token,admin=false) {
  const binary=Buffer.isBuffer(body);
  return local(db+path,{method:body?'POST':'GET',
    headers:{apikey:admin?service:publish,...(token?{Authorization:'Bearer '+token}:{}),
      'Content-Type':binary?'application/pdf':'application/json'},
    body:binary?body:body?JSON.stringify(body):undefined});
}
async function request(path,body,token,admin=false) {
  const res=await send(path,body,token,admin);
  if(!res.ok) {
    const detail=await res.json().catch(()=>({}));
    const code=String(detail.code||detail.error_code||'').replace(/[^A-Za-z0-9_]/g,'').slice(0,20);
    throw Error('Local '+path.split('?')[0]+' returned '+res.status+' '+code);
  }
  const raw=await res.text();
  return raw?JSON.parse(raw):null;
}
assert.equal(sql("select count(*) from vault.secrets where name='mushavo_reminder_endpoint'"),'0');
assert.equal(sql("select count(*) from mushavo_internal.closures where status in ('Scheduled','Processing')"),'0');
assert.equal(sql("select enabled_at is null from mushavo_internal.notice_mail_config where singleton"),'t');
const credentials={email:'fixture-close-'+randomUUID()+'@example.com',password:randomBytes(24).toString('base64url')};
const login='/auth/v1/token?grant_type=password',centre='/rest/v1/rpc/closure_centre',action='/rest/v1/rpc/closure_command';
await request('/auth/v1/admin/users',{...credentials,email_confirm:true},service,true);
const user=await request(login,credentials),id=uuid(user.user.id),token=user.access_token;
assert.ok(token);
const home=(await request(centre,{},token)).workspaces.filter(w=>w.kind==='Personal'&&w.owned);
assert.equal(home.length,1);
const personal=uuid(home[0].id),spaces='/rest/v1/workspaces?select=id&id=eq.'+personal;
assert.equal((await request(spaces,null,token)).length,1);
try {
  sql("update mushavo_internal.notice_mail_config set enabled_at=now()-interval '1 second' where singleton");
  const snapshot=await request(centre,{},token);
  assert.deepEqual(snapshot.account.blockers,[]);
  const proof=await request(login,credentials);
  const pending=await request(action,{p_action:'account',p_signature:snapshot.account.signature},proof.access_token);
  await request('/auth/v1/logout?scope=local',{},proof.access_token);
  assert.equal(pending.status,'Pending verification');
  const req=uuid(pending.id);
  const code=sql(`select closure_code from mushavo_internal.notice_mail where recipient='${id}' and
    closure_request='${req}' and closure_event='verification' and state='waiting'`);
  assert.ok(/^\d{8}$/.test(code),'Missing isolated verification message');
  const confirm={p_action:'confirm',p_id:req,p_code:code};
  assert.equal((await request(action,confirm,token)).status,'Scheduled');
  assert.equal((await request(action,confirm,token)).status,'Scheduled');
  const state=()=>sql(`select status from mushavo_internal.closures where id='${req}'`);
  assert.equal(sql(`select due_at-confirmed_at=interval '720 hours' from mushavo_internal.closures where id='${req}'`),'t');
  await processClosures(db,service,local);
  assert.equal(state(),'Scheduled','Early deletion');
  assert.equal((await request(spaces,null,token)).length,1);
  sql(`update mushavo_internal.closures set created_at=created_at-interval '31 days',
    confirmed_at=confirmed_at-interval '31 days',due_at=due_at-interval '31 days'
    where id='${req}' and user_id='${id}' and status='Scheduled'`);
  await processClosures(db,service,local);
  assert.equal(state(),'Completed','Worker did not finish verified fictional closure');
  assert.equal(sql(`select deleted_at is not null from auth.users where id='${id}'`),'t');
  assert.equal(sql(`select count(*) from public.users where user_id='${id}'`),'0');
  const old=await send(spaces,null,token);
  if(old.ok)assert.deepEqual(await old.json(),[],'Old token retained workspace access');
  else assert.ok([401,403].includes(old.status),'Unexpected old-token failure');
  const denied=await send(centre,{},token);
  assert.ok([401,403].includes(denied.status),'Deleted user retained access to requests');
  const relogin=await send(login,credentials);
  assert.ok([400,401,403,422].includes(relogin.status),'Deleted account could sign in again');
  await processClosures(db,service,local);
  assert.equal(sql(`select count(*) from mushavo_internal.closure_events where request_id='${req}' and action='Completed'`),'1');
  console.log('Isolated account deletion passed with password proof, email code, 30-day delay, Auth removal, denied prior token and idempotent retry.');
} finally {
  sql('update mushavo_internal.notice_mail_config set enabled_at=null,last_wake_tx=null where singleton');
}

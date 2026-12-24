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
const marker='Closure fixture '+randomUUID();
await request('/auth/v1/admin/users',{...credentials,email_confirm:true,user_metadata:{full_name:marker}},service,true);
const user=await request(login,credentials),id=uuid(user.user.id),token=user.access_token;
assert.ok(token);
const home=(await request(centre,{},token)).workspaces.filter(w=>w.kind==='Personal'&&w.owned);
assert.equal(home.length,1);
const personal=uuid(home[0].id),spaces='/rest/v1/workspaces?select=id&id=eq.'+personal;
assert.equal((await request(spaces,null,token)).length,1);
// Establish positive controls before checking deletion. Use two distinct real
// objects on one purchase. Only one is linked as evidence.
assert.equal(sql(`select lower(email)='${credentials.email}' and raw_user_meta_data->>'full_name'='${marker}'
  from auth.users where id='${id}'`),'t','Missing Auth profile fixture');
const payment=randomUUID(),linked=payment+'/fixture.pdf',unused=payment+'/second.pdf';
const receipt=readFileSync(new URL('./fixtures/receipt.pdf',import.meta.url));
const discarded=Buffer.from(receipt.toString('latin1').replace('Fixture purchase','Staged copy only'),'latin1');
assert.ok(receipt.length===discarded.length&&!receipt.equals(discarded),'Distinct fixture receipts required');
await request('/rest/v1/rpc/record_purchase',{p_id:payment,p_workspace:personal,p_name:'Fixture purchase',
  p_amount:12.34,p_currency:'USD',p_category:'Other',p_date:'2024-02-29',p_method:'Cash',
  p_ref:'',p_notes:'',p_payer:null},token);
await request('/storage/v1/object/payment-proofs/'+linked,receipt,token);
await request('/storage/v1/object/payment-proofs/'+unused,discarded,token);
await request('/rest/v1/rpc/attach_proof',{p_id:payment,p_path:linked},token);
const signPath=name=>'/storage/v1/object/sign/payment-proofs/'+name;
async function checkBytes(path,bytes,asAdmin=false) {
  const signed=await request(signPath(path),{expiresIn:60},asAdmin?service:token,asAdmin);
  assert.ok(signed?.signedURL?.startsWith('/object/sign/payment-proofs/'),'Missing private receipt link');
  const response=await local(db+'/storage/v1'+signed.signedURL,{headers:{apikey:publish}});
  assert.ok(response.ok&&Buffer.from(await response.arrayBuffer()).equals(bytes),'Unexpected private receipt content');
}
await checkBytes(linked,receipt);
await checkBytes(unused,discarded);
assert.equal(sql(`select count(*) from storage.objects where bucket_id='payment-proofs' and owner_id='${id}'
  and name in ('${linked}','${unused}')`),'2');
// Same customer owns three workspaces and also belongs to another person's
// company. Only the owned workspaces should close.
const other=randomUUID(),family=randomUUID(),company=randomUUID(),outside=randomUUID();
sql(`insert into auth.users(id,email,created_at,email_confirmed_at)
      values('${other}','fixture-other-${other}@example.invalid',now(),now());
    insert into public.workspaces(id,owner_id,kind,plan,name,currency,paid_through,seats,business_setup_complete) values
      ('${family}','${id}','Family','Family','Example household','USD',now()+interval '1 year',5,true),
      ('${company}','${id}','Business','Business','Example business','USD',now()+interval '1 year',5,true),
      ('${outside}','${other}','Business','Business','Separate business','USD',now()+interval '1 year',5,true);
    insert into public.members(workspace_id,user_id,role,relationship_role) values
      ('${family}','${other}','Member','Adult'),('${company}','${other}','Member','Adult'),
      ('${outside}','${id}','Member','Adult');`);
try {
  sql("update mushavo_internal.notice_mail_config set enabled_at=now()-interval '1 second' where singleton");
  const snapshot=await request(centre,{},token);
  assert.deepEqual(snapshot.account.blockers,[]);
  assert.equal(snapshot.workspaces.filter(w=>w.owned).length,3);
  assert.ok(snapshot.workspaces.some(w=>w.id===outside&&!w.owned));
  const proof=await request(login,credentials);
  const pending=await request(action,{p_action:'account',p_signature:snapshot.account.signature},proof.access_token);
  await request('/auth/v1/logout?scope=local',{},proof.access_token);
  assert.equal(pending.status,'Pending verification');
  const req=uuid(pending.id);
  for(const [path,body] of [[centre,{}],['/rest/v1/rpc/closure_export',{}],[action,{p_action:'cancel',p_id:req}]]) {
    const revoked=await send(path,body,proof.access_token);
    assert.ok([401,403].includes(revoked.status),'Logged-out verification session retained access');
  }
  const code=sql(`select closure_code from mushavo_internal.notice_mail where recipient='${id}' and
    closure_request='${req}' and closure_event='verification' and state='waiting'`);
  assert.ok(/^\d{8}$/.test(code),'Missing isolated verification message');
  const confirm={p_action:'confirm',p_id:req,p_code:code};
  assert.equal((await request(action,confirm,token)).status,'Scheduled');
  assert.equal((await request(action,confirm,token)).status,'Scheduled');
  const state=()=>sql(`select status from mushavo_internal.closures where id='${req}'`);
  assert.equal(sql(`select due_at-confirmed_at=interval '360 hours' from mushavo_internal.closures where id='${req}'`),'t');
  await processClosures(db,service,local);
  assert.equal(state(),'Scheduled','Early deletion');
  assert.equal((await request(spaces,null,token)).length,1);
  await checkBytes(linked,receipt);
  await checkBytes(unused,discarded);
  sql(`update mushavo_internal.closures set created_at=created_at-interval '360 hours',
    confirmed_at=confirmed_at-interval '360 hours',due_at=due_at-interval '360 hours'
    where id='${req}' and user_id='${id}' and status='Scheduled'`);
  await processClosures(db,service,local);
  assert.equal(state(),'Completed','Worker did not finish verified fictional closure');
  assert.equal(sql(`select deleted_at is not null from auth.users where id='${id}'`),'t');
  assert.equal(sql(`select count(*) from public.users where user_id='${id}'`),'0');
  assert.equal(sql(`select count(*) from public.workspaces where id in ('${personal}','${family}','${company}')
    and owner_id is null and suspended and name='Closed workspace'`),'3','Owner scope incomplete');
  assert.equal(sql(`select count(*) from public.members where user_id='${id}' or workspace_id in ('${family}','${company}')`),'0');
  assert.equal(sql(`select count(*) from public.workspaces where id='${outside}' and owner_id='${other}' and not suspended`),'1');
  assert.equal(sql(`select count(*) from mushavo_internal.closure_notices where request_id='${req}'
    and recipient='${other}' and event in ('scheduled','completed')`),'2','Shared member notice missing');
  assert.equal(sql(`select count(*) from mushavo_internal.notice_mail where recipient='${id}' and kind='deletion_completed'
    and closure_request='${req}' and closure_event='completed' and state='waiting' and next_attempt<=now()`),'1',
    'Completion did not release exactly one customer receipt');
  // Auth may pseudonymise the identity in different ways. Check only that the
  // original customer values disappeared, without outputting profile data.
  assert.equal(sql(`select position('${credentials.email}' in lower(coalesce(u.email,'')||coalesce(u.raw_user_meta_data::text,'')))=0
      and position('${marker}' in coalesce(u.raw_user_meta_data::text,''))=0
      and not exists(select from auth.identities i where i.user_id=u.id and (
        position('${credentials.email}' in lower(coalesce(i.identity_data::text,'')))>0
        or position('${marker}' in coalesce(i.identity_data::text,''))>0))
    from auth.users u where u.id='${id}'`),'t','Original Auth profile or address survived deletion');
  const kept=()=>sql(`select count(*) from public.payments p join storage.objects s
    on s.name=p.proof_path and s.bucket_id='payment-proofs'
    where p.id='${payment}' and p.amount=12.34 and p.proof_path='${linked}'`);
  assert.equal(kept(),'1','Linked financial evidence was lost');
  await checkBytes(linked,receipt,true);
  assert.equal(sql(`select count(*) from storage.objects where bucket_id='payment-proofs'
    and name='${unused}'`),'0','Discarded upload survived deletion');
  const gone=await send(signPath(unused),{expiresIn:60},service,true);
  assert.ok([400,404].includes(gone.status),'Storage still signed the unlinked upload');
  const forbidden=await send(signPath(linked),{expiresIn:60},token);
  assert.ok([400,401,403,404].includes(forbidden.status),'Old session could mint fresh proof access');
  const old=await send(spaces,null,token);
  if(old.ok)assert.deepEqual(await old.json(),[],'Old token retained workspace access');
  else assert.ok([401,403].includes(old.status),'Unexpected old-token failure');
  const denied=await send(centre,{},token);
  assert.ok([401,403].includes(denied.status),'Deleted user retained access to requests');
  const relogin=await send(login,credentials);
  assert.ok([400,401,403,422].includes(relogin.status),'Deleted account could sign in again');
  await processClosures(db,service,local);
  assert.equal(sql(`select count(*) from mushavo_internal.closure_events where request_id='${req}' and action='Completed'`),'1');
  assert.equal(kept(),'1','Retry lost the linked proof');
  console.log('Isolated account deletion passed with password proof, email code, 15-day delay, Auth profile removal, denied prior token, protected evidence, discarded upload cleanup and idempotent retry.');
} finally {
  sql('update mushavo_internal.notice_mail_config set enabled_at=null,last_wake_tx=null where singleton');
}

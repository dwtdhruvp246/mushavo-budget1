// No real services. The deletion worker runs only under the existing private
// scheduler and explicit rollout switch. Exercise partial failures before retries.
import {strict as assert} from 'node:assert';
import {randomUUID} from 'node:crypto';
import {runReminderJob} from '../supabase/functions/bill-reminders/delivery.mjs';
import {processClosures} from '../supabase/functions/bill-reminders/closure-worker.mjs';
const db='https://fixture.invalid',service='local-service',job=randomUUID();
const example={status:'Processing',subject:randomUUID(),id:randomUUID(),lease:randomUUID(),removed:false,
  files:[{bucket:'payment-proofs',path:'unused/example.pdf'}]};
let payload=example,authorised=true,simulate='',calls=[];
async function fake(url,options) {
  const path=new URL(url).pathname;
  calls.push(path.split('/').at(-1));
  assert.equal(options.redirect,'error');
  if(path==='/oauth/v2/token')return Response.json({access_token:'fixture-token'});
  assert.equal(new URL(url).origin,db);
  assert.equal(options.headers.Authorization,'Bearer '+service);
  if(path.endsWith('reminder_job_authorized'))return Response.json(authorised);
  if(path.endsWith('/closure_work')) {
    assert.deepEqual(JSON.parse(options.body),{});
    return Response.json(payload);
  }
  if(path.startsWith('/storage/')) {
    assert.equal(path,'/storage/v1/object/payment-proofs');
    assert.deepEqual(JSON.parse(options.body),{prefixes:['unused/example.pdf']});
    return new Response('[]',{status:simulate==='storage'?503:200});
  }
  if(path.startsWith('/auth/')) {
    assert.equal(path,'/auth/v1/admin/users/'+example.subject);
    assert.equal(options.method,'DELETE');
    assert.deepEqual(JSON.parse(options.body),{should_soft_delete:true});
    return new Response('{}',{status:simulate==='identity'?503:200});
  }
  if(path.endsWith('closure_finish')){
    assert.deepEqual(JSON.parse(options.body),{p_id:example.id,p_lease:example.lease});
    return Response.json(simulate!=='ack');
  }
  assert.match(path,/\/(reminder_sender_online|claim_bill_reminder|claim_subscription_mail|claim_notice_mail)$/);
  return Response.json(null);
}
const scheduled=async enabled=>{
  const config={SUPABASE_URL:db,SUPABASE_SERVICE_ROLE_KEY:service,ZOHO_CLIENT_ID:'fixture',ZOHO_CLIENT_SECRET:'fixture',
    ZOHO_REFRESH_TOKEN:'fixture',ZOHO_MAIL_ACCOUNT_ID:'1',MUSHAVO_ENABLE_CLOSURES:enabled};
  calls=[];
  return runReminderJob(new Request(db,{method:'POST',headers:{'X-Mushavo-Job':job},
    body:JSON.stringify({subject:randomUUID(),MUSHAVO_ENABLE_CLOSURES:true})}),k=>config[k],fake);
};
assert.equal((await scheduled(undefined)).status,200);
assert.ok(!calls.includes('closure_work'));
authorised=false;
assert.equal((await scheduled('true')).status,403);
assert.ok(!calls.includes('closure_work'));
authorised=true;
for(simulate of ['storage','identity','ack']) {
  const result=await scheduled('true');
  assert.equal(result.status,503);
  assert.ok((await result.json()).closureUnavailable);
  assert.ok(calls.includes('claim_notice_mail'));
  if(simulate==='storage')assert.ok(!calls.includes(example.subject));
  if(simulate!=='ack')assert.ok(!calls.includes('closure_finish'));
}
simulate='';payload={...example,removed:true,files:[]};
assert.equal((await scheduled('true')).status,200);
assert.ok(!calls.includes(example.subject)&&calls.includes('closure_finish'));
payload={status:'Retry'};
assert.equal((await scheduled('true')).status,503);
assert.ok(calls.includes('claim_notice_mail')&&!calls.includes('closure_finish'));
payload={...example,lease:'bad'};calls=[];
await assert.rejects(processClosures(db,service,fake),/Invalid closure lease/);
assert.deepEqual(calls,['closure_work']);
console.log('Closure worker checked opt-in, private scheduler, fixed targets, storage failures and interrupted completion.');

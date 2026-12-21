// Isolated FCM receiver and PostgREST fixtures. No sockets, deployed projects,
// real staff, app credentials, existing keys or customer tokens are used.
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {runAndroidPush} from '../supabase/functions/android-push/sender.mjs';
if (!globalThis.crypto) globalThis.crypto = webcrypto;
const pair = await crypto.subtle.generateKey({
  name:'RSASSA-PKCS1-v1_5',hash:'SHA-256',modulusLength:2048,publicExponent:new Uint8Array([1,0,1])
},true,['sign','verify']);
const der = await crypto.subtle.exportKey('pkcs8',pair.privateKey);
const account = {
  project_id:'mushavo-fixture',
  client_email:'worker@mushavo-fixture.iam.gserviceaccount.com',
  private_key:'-----BEGIN PRIVATE KEY-----\n'+Buffer.from(der).toString('base64')+'\n-----END PRIVATE KEY-----\n',
  private_key_id:'fixture-key-id',
  token_uri:'https://fixture.invalid/never-use-a-configurable-token-endpoint'
};
const bearer = 'x'.repeat(48);
const env = {
  SUPABASE_URL:'https://fixture.invalid',SUPABASE_SERVICE_ROLE_KEY:'legacy-test',
  SUPABASE_SECRET_KEYS:JSON.stringify({default:'sb_secret_fixture'})
};
const firebase = 'https://fcm.googleapis.com/v1/projects/mushavo-fixture/messages:send';
const oauth = 'https://oauth2.googleapis.com/token';
const rpc = 'https://fixture.invalid/rest/v1/rpc/';
function row(changes={}) {
  return {id:crypto.randomUUID(),lease:crypto.randomUUID(),device:crypto.randomUUID(),
    token:'test-only-registration:'+crypto.randomUUID(),kind:'admin',route:'staff_review',
    reference:crypto.randomUUID(),title:'Review',body:'A payment is awaiting review.',ttl:765,
    recipient:'private-user',customer:'private-customer',email:'private-address',...changes};
}
async function job(options={}) {
  const {body={},auth='Bearer '+bearer,method='POST',rows=[]} = options;
  const request = new Request('https://fixture.invalid/job',{method,headers:{authorization:auth},
    body:method==='POST' ? (typeof body==='string' ? body : JSON.stringify(body)) : undefined});
  const audit={calls:[],claims:[],assertions:[],sends:[],finished:[],failures:[]};
  const environment={...env,...options.env};
  const result = await runAndroidPush(request,k=>environment[k],async (url,opts)=>{
    audit.calls.push(url);
    try {
      assert.equal(opts.method,'POST');
      assert.equal(opts.redirect,'error');
      assert.ok(opts.signal);
      if (url===oauth) {
        assert.equal(opts.body.get('grant_type'),'urn:ietf:params:oauth:grant-type:jwt-bearer');
        audit.assertions.push(opts.body.get('assertion'));
        return options.oauth?.() || Response.json({access_token:'test-access'});
      }
      if (url===firebase) {
        assert.equal(opts.headers.authorization,'Bearer test-access');
        audit.sends.push(JSON.parse(opts.body));
        return options.fcm?.(audit.sends.at(-1),audit.sends.length-1) || Response.json({name:'projects/test/messages/123'});
      }
      const args=JSON.parse(opts.body);
      if (environment.SUPABASE_SECRET_KEYS) {
        assert.equal(opts.headers.apikey,'sb_secret_fixture');
        assert.ok(!opts.headers.authorization);
      } else {
        assert.equal(opts.headers.authorization,'Bearer legacy-test');
        assert.equal(opts.headers.apikey,'legacy-test');
      }
      if (url===rpc+'android_push_credentials') {
        if (args.p_bearer!==bearer) return Response.json(null);
        return Response.json(options.credentials || account);
      }
      if (url===rpc+'claim_android_push') {
        audit.claims.push(args);
        return Response.json(rows);
      }
      if (url===rpc+'finish_android_push') {
        audit.finished.push(args);
        return options.ack?.() || Response.json(true);
      }
      assert.fail('unexpected outbound request');
    } catch(e) {
      if (e instanceof assert.AssertionError) audit.failures.push(e);
      throw e;
    }
  });
  if (audit.failures.length) throw audit.failures[0];
  assert.equal(result.headers.get('cache-control'),'no-store');
  audit.status=result.status;
  const json=await result.text();
  assert.doesNotMatch(json,/test-access|private-|firebase-message|fixture|@|BEGIN PRIVATE|sb_secret|x{32}|test-only-registration|rpc|assertion/i);
  audit.receipt=JSON.parse(json);
  return audit;
}

for(const invalid of [{method:'GET'},{auth:''},{auth:'Bearer short'},{auth:'Basic '+bearer},
  {body:'{'},{body:'[]'},{body:'null'},{body:{validate_only:'true'}},{body:{validate_only:false}},
  {body:{typo:true}},{body:{token:'arbitrary recipient'}},{body:' '.repeat(500)+'{}'}]) {
  const res=await job(invalid);
  assert.equal(res.calls.length,0);
  assert.ok([400,401,405].includes(res.status));
}
const denied=await job({auth:'Bearer '+'a'.repeat(45),rows:[row()]});
assert.equal(denied.status,401);
assert.deepEqual(denied.calls,[rpc+'android_push_credentials']);
const empty=await job({env:{SUPABASE_SECRET_KEYS:undefined}});
assert.equal(empty.status,200);
assert.deepEqual(empty.claims,[{p_limit:20}]);
assert.deepEqual(empty.calls,[rpc+'android_push_credentials',rpc+'claim_android_push']);

const validate={validate_only:true};
const dry=await job({body:validate,rows:[row()]});
assert.equal(dry.status,200);
assert.deepEqual(dry.receipt,{validated:true});
assert.deepEqual(dry.calls,[rpc+'android_push_credentials',oauth,firebase]);
assert.equal(dry.sends[0].validate_only,true);
assert.equal(dry.sends[0].message.topic,'mushavo-validation-only');
assert.ok(!dry.sends[0].message.token);
const [header,claims,signature]=dry.assertions[0].split('.');
const decode=part=>JSON.parse(Buffer.from(part,'base64url'));
assert.deepEqual(decode(header),{alg:'RS256',typ:'JWT',kid:'fixture-key-id'});
const jwt=decode(claims);
assert.equal(jwt.iss,account.client_email);
assert.equal(jwt.scope,'https://www.googleapis.com/auth/firebase.messaging');
assert.equal(jwt.aud,oauth);
assert.ok(jwt.exp>Math.floor(Date.now()/1000) && jwt.exp-jwt.iat===600);
assert.equal(await crypto.subtle.verify('RSASSA-PKCS1-v1_5',pair.publicKey,
  Buffer.from(signature,'base64url'),Buffer.from(header+'.'+claims)),true);
for(const credentials of [{},{...account,project_id:'../bad/path'},{...account,private_key:'invalid'}]) {
  const res=await job({body:validate,credentials});
  assert.equal(res.receipt.stage,'credentials');
  assert.equal(res.calls.length,1);
}
const dryFail=await job({body:validate,fcm:()=>Response.json({error:{status:'PERMISSION_DENIED',
  message:'private-token',details:[{'@type':'type.googleapis.com/google.rpc.ErrorInfo',reason:'SERVICE_DISABLED'}]}},{status:403})});
assert.equal(dryFail.status,502);
assert.deepEqual(dryFail.receipt,{stage:'fcm',code:'SERVICE_DISABLED',status:403});
assert.equal(dryFail.finished.length,0);
const falseSuccess=await job({body:validate,fcm:()=>new Response('<html>private-proxy</html>')});
assert.equal(falseSuccess.status,502);
assert.equal(falseSuccess.receipt.stage,'fcm');
const invalidGrant=()=>Response.json({error:'invalid_grant',error_description:'private-details'},{status:400});
const oauthFail=await job({body:validate,oauth:invalidGrant});
assert.deepEqual(oauthFail.receipt,{stage:'oauth',status:400,code:'invalid_grant'});
const failedAuth=await job({rows:[row()],oauth:invalidGrant});
assert.equal(failedAuth.sends.length,0);
assert.equal(failedAuth.finished[0].p_result,'retry');

const item=row();
const direct=await job({rows:[item]});
assert.deepEqual(direct.sends,[{validate_only:false,message:{
  token:item.token,android:{priority:'HIGH',restricted_package_name:'com.mushavobudget.app',ttl:'765s'},
  data:{device:item.device,id:item.id,kind:item.kind,route:item.route,
    reference:item.reference,title:item.title,body:item.body}
}}]);
assert.deepEqual(direct.finished,[{p_id:item.id,p_lease:item.lease,p_result:'accepted',p_retry_after:0}]);
assert.equal(direct.receipt.accepted,1);
const announcement=row({kind:'announcements',route:'announcement',reference:'',title:'🔔'.repeat(60),body:'🙂'.repeat(200),ttl:99999});
const valid=await job({rows:[announcement]});
assert.equal(valid.sends[0].message.android.ttl,'3600s');
assert.equal(valid.sends[0].message.data.body,announcement.body);
assert.equal(valid.receipt.accepted,1);
const bad=await job({rows:[row({device:null}),row({route:'https://fixture.invalid'}),row({body:'control\n'}),
  row({kind:'unexpected'}),row({title:'billing\u202eabc'}),row({route:undefined}),row({body:'   '})]});
assert.equal(bad.sends.length,0);
assert.equal(bad.receipt.failed,7);
const receiptLoss=await job({rows:[item],ack:()=>Response.json(false)});
assert.equal(receiptLoss.receipt.unconfirmed,1);
assert.equal(receiptLoss.status,503);
assert.equal(receiptLoss.sends.length,1);
const absentAck=await job({rows:[item],ack:()=>Response.json(null)});
assert.equal(absentAck.receipt.unconfirmed,1);

const cases=[
  [400,'INVALID_ARGUMENT','failed',0],
  [403,'SENDER_ID_MISMATCH','failed',0],
  [404,'UNREGISTERED','invalid',0],
  [404,'NOT_FOUND','failed',0],
  [429,'QUOTA_EXCEEDED','retry',130],
  [500,'INTERNAL','retry',60],
  [503,'UNAVAILABLE','retry',60]
];
const errors=await job({rows:cases.map(()=>row()),fcm:(message,n)=>{
  const [status,errorCode]=cases[n];
  return Response.json({error:{message:'private-server-details',status:errorCode,details:[{
    '@type':'type.googleapis.com/google.firebase.fcm.v1.FcmError',errorCode
  }]}},{status,headers:{'retry-after':status===429?'130':'1'}});
}});
assert.equal(errors.assertions.length,1);
assert.equal(errors.finished.length,cases.length);
for(const [index,{message}] of errors.sends.entries()) {
  const ack=errors.finished.find(x=>x.p_id===message.data.id);
  assert.deepEqual([ack.p_result,ack.p_retry_after],cases[index].slice(2));
}
const outage=await job({rows:[row()],fcm:()=>{throw Error('private-service-error');}});
assert.equal(outage.finished[0].p_result,'retry');
console.log('Android sender authorization, dry run, data-only routing, lease receipts, redaction, retries and token retirement passed.');

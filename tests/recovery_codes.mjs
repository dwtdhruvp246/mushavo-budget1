// Controls 10–24, 58–59, 79–80, 119. No network, timers, real credentials or email.
import assert from 'node:assert/strict';
import {recoveryHandler} from '../supabase/functions/password-recovery/recovery.mjs';
const url='https://recovery.invalid',customer='employee@example.invalid',second='home@example.invalid';
const origin='https://mushavobudget.com',id='b1000000-1111-4222-8333-000000000001';
const secret='fixture only, no production credential here';
function fixture(){
  const setting={SUPABASE_URL:url,SUPABASE_SERVICE_ROLE_KEY:'fixture-service',PASSWORD_RECOVERY_SECRET:secret};
  const users=new Map([[customer,id],[second,id.slice(0,-1)+'2']]);
  let now=123450000,passwordFailure=false;
  const pending=[],mail=[],rpc=[],writes=[],records=new Map();
  const send=async message=>{mail.push(message);return true;};
  const fetcher=async(path,opts)=>{
    assert.equal(opts.headers.apikey,setting.SUPABASE_SERVICE_ROLE_KEY);
    assert.equal(opts.headers.Authorization,'Bearer fixture-service');
    assert.equal(opts.redirect,'error');
    const body=JSON.parse(opts.body);
    if(opts.method==='PUT'){
      assert.equal(path,url+'/auth/v1/admin/users/'+id);
      assert.deepEqual(Object.keys(body),['password']);
      writes.push(body);
      if(passwordFailure)return Response.json({error_code:'weak_password'},{status:422});
      return Response.json({id,email:customer,role:'authenticated'});
    }
    assert.equal(path,url+'/rest/v1/rpc/password_challenge');
    assert.equal(opts.method,'POST');
    const {p_action:op,p_email:email,p_mac:hash,p_grant_mac:grant}=body;
    assert.match(hash,/^[0-9a-f]{64}$/);
    assert.equal(JSON.stringify(body).includes(secret),false);
    rpc.push(body);
    const record=records.get(email);
    if(!users.has(email))return Response.json(null);
    if(op==='request'){
      if(record && now-record.sent<60000)return Response.json(null);
      records.set(email,{code:hash,sent:now,expiry:now+600000,failures:0});
      return Response.json({email});
    }
    if(!record || now>=record.expiry)return Response.json(null);
    if(op==='verify'){
      assert.match(grant,/^[0-9a-f]{64}$/);
      if(record.failures>=5 || record.code!==hash){record.failures++;return Response.json(null);}
      record.code=null;
      record.grant=grant;
      return Response.json({verified:true});
    }
    assert.equal(op,'consume');
    if(record.grant!==hash)return Response.json(null);
    record.grant=null;
    return Response.json({id:users.get(email),email});
  };
  const handler=recoveryHandler({env:k=>setting[k],fetcher,send,defer:p=>pending.push(p)});
  const req=(body,options={})=>handler(new Request(url+'/functions/v1/password-recovery',{
    method:'POST',headers:{origin,'Content-Type':'application/json'},body:JSON.stringify(body),...options
  }));
  async function post(body,status=200){
    const r=await req(body);
    assert.equal(r.status,status);
    assert.equal(r.headers.get('Cache-Control'),'no-store');
    assert.equal(r.headers.get('Access-Control-Allow-Origin'),origin);
    const result=await r.json();
    assert.doesNotMatch(JSON.stringify(result),/access_token|refresh_token|encrypted_password|@example|fixture-service/);
    return result;
  }
  const flush=()=>Promise.all(pending.splice(0));
  const issue=async(email=customer)=>{
    const count=mail.length;
    const response=await post({action:'request',email},202);
    await flush();
    assert.deepEqual(response,{accepted:true});
    if(mail.length===count)return null;
    assert.equal(mail.at(-1).to,email.trim().toLowerCase());
    assert.match(mail.at(-1).text,/10 minutes/);
    return mail.at(-1).text.match(/\b[0-9]{6}\b/)[0];
  };
  return {mail,pending,rpc,writes,post,req,issue,flush,tick:ms=>now+=ms,
    weak:()=>passwordFailure=true, verify:(code,email=customer)=>post({action:'verify',email,code}),
    reset:(grant,email=customer)=>post({action:'reset',email,grant,password:'only-for-this-test'})};
}
{
  const t=fixture();
  const phone=await t.req({}, {method:'POST',headers:{origin:'https://localhost','Content-Type':'application/json'}});
  assert.equal(phone.headers.get('Access-Control-Allow-Origin'),'https://localhost');
  assert.equal((await t.req({}, {headers:{origin:'https://wrong.invalid'}})).status,403);
  assert.equal((await t.req({}, {headers:{origin}})).status,415);
  await t.post({action:'request',email:customer,user_id:id},400);
  await t.post({action:'request',email:'user@domain.invalid,other@example.invalid'},400);
  await t.post({action:'verify',email:customer,code:'12345'},400);
  await t.post({action:'verify',email:customer,code:123456},400);
  await t.post({action:'reset',email:customer,grant:'x'.repeat(64),password:'fixture'},400);
  await t.post({action:'reset',email:customer,grant:'b'.repeat(64),password:'short'},400);
  await t.post({action:'reset',email:customer,grant:'b'.repeat(64),password:'x'.repeat(4200)},400);
  assert.equal(t.writes.length+t.rpc.length,0);
  for(const address of ['new@example.invalid','staff@example.invalid','unverified@example.invalid']){
    assert.equal(await t.issue(address),null);
    assert.deepEqual(await t.verify('000000',address),{invalid:true});
  }
  assert.equal(t.mail.length,0);
}
{
  const t=fixture(),code=await t.issue(' EMPLOYEE@example.INVALID ');
  const bad=code==='000000'?'000001':'000000';
  for(let i=0;i<5;i++)assert.deepEqual(await t.verify(bad),{invalid:true});
  assert.deepEqual(await t.verify(code),{invalid:true});
  t.tick(59999);assert.equal(await t.issue(),null);
  t.tick(1);const replacement=await t.issue();
  if(replacement!==code)assert.deepEqual(await t.verify(code),{invalid:true});
  const {grant}=await t.verify(replacement);
  assert.match(grant,/^[a-f0-9]{64}$/);
  assert.ok(!JSON.stringify(t.rpc).includes(grant));
  assert.deepEqual(await t.verify(replacement),{invalid:true});
  assert.deepEqual(await t.reset(grant,second),{invalid:true});
  assert.equal(t.writes.length,0);
  t.tick(60000);
  const fresh=await t.issue();
  assert.deepEqual(await t.reset(grant),{invalid:true});
  t.tick(600000);
  assert.deepEqual(await t.verify(fresh),{invalid:true});
}
{
  const t=fixture();
  const {grant}=await t.verify(await t.issue());
  const results=await Promise.all([t.reset(grant),t.reset(grant)]);
  assert.equal(results.filter(r=>r.updated&&r.notified).length,1);
  assert.equal(results.filter(r=>r.invalid).length,1);
  assert.deepEqual(t.writes,[{password:'only-for-this-test'}]);
  assert.equal(t.mail.length,2);
  assert.match(t.mail[1].subject,/password changed/i);
  assert.doesNotMatch(t.mail[1].text,/only-for-this-test|\d{6}/);
  assert.ok(!JSON.stringify(t.mail).includes(grant));
}
{
  const t=fixture();t.weak();
  const {grant}=await t.verify(await t.issue());
  assert.deepEqual(await t.reset(grant),{passwordRejected:true});
  assert.deepEqual(await t.reset(grant),{invalid:true});
  assert.equal(t.mail.length,1);
}
console.log('Isolated password service passed account privacy, delivery, retry, expiry, one-time grants, concurrent reset, notification and Auth request checks.');

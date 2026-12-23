'use strict';

// Auth controls 10–24, 58–59, 79–80 and 119. Only the temporary local Auth
// service and its Mailpit inbox are used. Never follow a URL from an email.
const fs=require('node:fs');
const {createHash,randomBytes}=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const status=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
function local(value) {
  const u=new URL(value);
  if (u.protocol!=='http:' || !['127.0.0.1','localhost'].includes(u.hostname) || u.username || u.password)
    throw Error('A local Auth fixture is required');
  return u.origin;
}
const origin=local(status.API_URL);
const inbox=local(status.MAILPIT_URL || status.INBUCKET_URL || 'http://127.0.0.1:54324');
const key=status.PUBLISHABLE_KEY || status.ANON_KEY;
const aged='fixture-email-aged@example.com';
const pwd=()=>randomBytes(24).toString('base64url')+'aZ3!';
const callback=path=>'?redirect_to='+encodeURIComponent('http://127.0.0.1:3000/'+path+'/');
let stage='initialization', detail='';
const templateModes=new Set();
function check(ok){if(!ok)throw Error('Unexpected local Auth result');}
async function request(path,body,access,expectError=false) {
  detail='Auth request';
  const res=await fetch(origin+'/auth/v1/'+path,{
    method:access?'PUT':'POST',redirect:'error',signal:AbortSignal.timeout(12000),
    headers:{apikey:key,'Content-Type':'application/json',...(access && {Authorization:'Bearer '+access})},
    body:JSON.stringify(body)
  });
  detail='Auth response HTTP '+res.status;
  const payload=await res.json();
  if(res.ok===expectError) {
    const reason=String(payload?.error_code||'');
    stage+=' (HTTP '+res.status+(/^[a-z_]{1,30}$/.test(reason)?' '+reason:'')+')';
  }
  if(expectError) {
    check([400,401,403,422].includes(res.status) && !payload?.access_token);
    return payload;
  }
  check(res.ok);
  return payload;
}
async function mail(path) {
  const res=await fetch(inbox+'/api/v1/'+path,{redirect:'error',signal:AbortSignal.timeout(5000)});
  detail='Mailpit HTTP '+res.status;
  check(res.ok);
  return res.json();
}
function extractHash(source,kind) {
  const prefix='http://127.0.0.1:3000/email/'+kind+'/#token_hash=';
  const urls=Array.from(source.matchAll(/href\s*=\s*["']([^"']+)["']/ig),m=>
    m[1].replaceAll('&amp;','&').replace(/&#(?:61|x3d);/gi,'='));
  let link=urls.find(url=>url.startsWith(prefix));
  if(link) {
    templateModes.add(kind+' template rendered by Auth');
  } else {
    // A local CLI may deliver its bundled GoTrue template. Its "token" is
    // the exact same TokenHash. Exercise the custom route with that real
    // one-time value, explicitly reporting that Auth used its default HTML.
    detail='unexpected Mailpit link destination';
    check(!urls.some(url=>url.includes('/email/')));
    const original=urls.find(url=>/^http:\/\/(?:127\.0\.0\.1|localhost):[0-9]+\/auth\/v1\/verify\?/.test(url));
    if(!original)return null;
    const url=new URL(original);
    check(url.port===new URL(origin).port && url.searchParams.getAll('token').length===1);
    check((kind==='reset'?['recovery']:kind==='magiclink'?['magiclink']:['signup','email']).includes(url.searchParams.get('type')));
    if(kind==='magiclink')check(url.searchParams.get('redirect_to')==='http://127.0.0.1:3000/confirm-email/');
    link=prefix+url.searchParams.get('token');
    templateModes.add(kind+' default local Auth email, test rendered fragment');
  }
  detail='invalid token hash format';
  const hash=link.slice(prefix.length);
  check(/^[A-Za-z0-9_-]{32,160}$/.test(hash));
  return hash;
}
async function readLink(email,kind,skip) {
  let matched=false;
  for(let attempt=0;attempt<30;attempt++) {
    const list=await mail('messages');
    for(const entry of list.messages || []) {
      if(entry.ID===skip || !entry.To.some(t=>t.Address===email))continue;
      matched=true;
      const details=await mail('message/'+encodeURIComponent(entry.ID));
      const hash=extractHash(details.HTML || '',kind);
      if(hash) {
        detail=kind+' link received';
        return {id:entry.ID,hash};
      }
    }
    await delay(250);
  }
  detail=matched?'message received, no matching '+kind+' link':'no matching Mailpit message';
  throw Error('Local email template check failed');
}
const verify=(type,link,reject=false)=>request('verify',{type,token_hash:link.hash},null,reject);
const login=(credentials,reject=false)=>request('token?grant_type=password',credentials,null,reject);

async function register(email,pkce=false) {
  const credentials={email,password:pwd()};
  const challenge=pkce?{
    code_challenge:createHash('sha256').update(randomBytes(32).toString('base64url')).digest('base64url'),
    code_challenge_method:'s256'
  }:{};
  const user=await request('signup'+callback('confirm-email'),{
    ...credentials,...challenge,data:{full_name:'Local test',currency:'ZAR',currencies:['ZAR']}
  });
  check(user.id && !user.access_token && !user.email_confirmed_at);
  const link=await readLink(email,'confirm');
  return {credentials,link,id:user.id};
}

async function run() {
  check(key && ['verify','expired'].includes(process.argv[3]));
  if(process.argv[3]==='expired') {
    stage='expired confirmation';
    const expired=await verify('signup',await readLink(aged,'confirm'),true);
    check(expired.error_code==='otp_expired');
    console.log('Expired confirmation rejected by disposable Auth.');
    return;
  }
  for(const pkce of [false,true]){
    const mode=pkce?'web':'phone';
    stage=mode+' signup';
    const {credentials,id,link}=await register('fixture-email-'+mode+'@example.com',pkce);
    stage=mode+' wrong purpose';
    await verify('recovery',link,true);
    stage=mode+' confirmation';
    const verified=await verify('signup',link);
    check(verified.user?.id===id && verified.user?.email_confirmed_at && verified.access_token);
    stage=mode+' replay';
    await verify('signup',link,true);
    check((await login(credentials)).user.id===id);
    if(pkce){
      // Match the signed email hook. The deletion-review template uses the
      // confirmation request URL and returns via the existing mailbox route.
      // All network requests stay in the disposable loopback stack.
      stage='deletion review email request';
      const verifier=randomBytes(32).toString('base64url');
      await request('otp'+callback('confirm-email'),{
        email:credentials.email,create_user:false,code_challenge_method:'s256',
        code_challenge:createHash('sha256').update(verifier).digest('base64url')
      });
      const review=await readLink(credentials.email,'magiclink',link.id);
      stage='deletion review callback';
      const result=await fetch(origin+'/auth/v1/verify'+callback('account-link')+
        '&type=magiclink&token='+encodeURIComponent(review.hash),{
          redirect:'manual',signal:AbortSignal.timeout(12000)
        });
      check([302,303].includes(result.status));
      const target=new URL(result.headers.get('location'));
      check(target.origin+target.pathname==='http://127.0.0.1:3000/account-link/' &&
        target.searchParams.get('code') && !target.hash);
      stage='deletion review PKCE exchange';
      const proof=await request('token?grant_type=pkce',{
        auth_code:target.searchParams.get('code'),code_verifier:verifier
      });
      check(proof.user?.id===id && proof.user?.email===credentials.email && proof.access_token);
      console.log('Verified account deletion review email, mailbox callback and PKCE exchange in disposable Auth.');
      continue;
    }
    stage='recovery email';
    await request('recover'+callback('account-link'),{email:credentials.email});
    const recovery=await readLink(credentials.email,'reset',link.id);
    stage='recovery purpose';
    await verify('signup',recovery,true);
    stage='recovery exchange';
    const session=await verify('recovery',recovery);
    check(session.access_token && session.user?.id===id && session.user.email===credentials.email);
    stage='recovery replay';
    await verify('recovery',recovery,true);
    stage='password change';
    const password=pwd();
    const saved=await request('user',{password},session.access_token);
    check(saved.id===id);
    stage='old and new password';
    const oldLogin=await login(credentials,true);
    check(oldLogin.error_code==='invalid_credentials');
    check((await login({...credentials,password})).user.id===id);
  }
  stage='resend signup';
  const {credentials,id,link}=await register('fixture-email-retry@example.com');
  await delay(1200);
  stage='confirmation resend';
  await request('resend'+callback('confirm-email'),{email:credentials.email,type:'signup'});
  const resent=await readLink(credentials.email,'confirm',link.id);
  check((await verify('signup',resent)).user?.id===id);
  stage='prepare expiry';
  await register(aged);
  console.log('Mailpit checks: '+[...templateModes].join(', ')+'.');
  console.log('Local account email routes, app and website confirmation, resend, password recovery, prior password rejection, purpose and replay checks passed.');
}
// Even when a check fails, no response, password, header, URL or link enters CI logs.
run().catch(()=>{console.error('Local account email fixture failed at '+stage+' ('+detail+').');process.exitCode=1;});

// Controls 10–24, 58–59, 79–80, 119. Only a temporary loopback Auth and
// Data API. The production formatter sends only to the local Mailpit SMTP inbox.
import {readFileSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
import {setTimeout as wait} from 'node:timers/promises';
import {isolatedMailbox} from './loopback_mail.mjs';
import {transactionalSender} from '../supabase/functions/_shared/transactional.mjs';
import {recoveryHandler} from '../supabase/functions/password-recovery/recovery.mjs';

let stage='loopback fixture',last='';
const check=value=>{if(!value)throw Error();};
async function main(){
  const settings=JSON.parse(readFileSync(process.argv[2],'utf8'));
  const endpoint=new URL(settings.API_URL);
  check(endpoint.protocol==='http:' && ['127.0.0.1','localhost'].includes(endpoint.hostname) &&
    !endpoint.username && !endpoint.password && endpoint.pathname==='/' && !endpoint.search && !endpoint.hash);
  const base=endpoint.origin,anon=settings.ANON_KEY,service=settings.SERVICE_ROLE_KEY;
  check(anon && service);
  const email='fixture-recovery-'+randomBytes(8).toString('hex')+'@example.com';
  const password=()=>randomBytes(24).toString('base64url')+'aB1!';
  const original=password(),replacement=password();
  const localFetch=async(url,options)=>{
    check(new URL(url).origin===base);
    const res=await fetch(url,{signal:AbortSignal.timeout(12000),...options,redirect:'error'});
    last=' HTTP '+res.status;
    if(!res.ok){
      const result=await res.clone().json().catch(()=>null);
      const code=result?.error_code||result?.code;
      if(typeof code==='string'&&/^[A-Za-z_0-9]{1,35}$/.test(code))last+=' '+code;
    }
    return res;
  };
  async function api(path,body,key=anon,token=key,expectedSuccess=true){
    const response=await localFetch(base+path,{
      method:'POST',headers:{apikey:key,Authorization:'Bearer '+token,'Content-Type':'application/json'},
      body:JSON.stringify(body)
    });
    check(response.ok===expectedSuccess);
    return response.json();
  }
  const grantPath='/auth/v1/token?grant_type=password';
  const access=(token,ok=true)=>api('/rest/v1/rpc/app_access',{},anon,token,ok);
  stage='signup';
  const signup=await api('/auth/v1/admin/generate_link',{type:'signup',email,password:original},service);
  check(signup.hashed_token);
  stage='verify signup';
  const first=await api('/auth/v1/verify',{type:'signup',token_hash:signup.hashed_token});
  check(first.access_token && first.refresh_token && first.user?.email===email);
  stage='pre-reset access';
  check((await access(first.access_token)).customer);
  const other=await api(grantPath,{email,password:original});
  check(other.access_token && other.refresh_token && other.user?.id===first.user.id);
  const pending=[];
  const box=isolatedMailbox(settings,[email]);
  const mail=box.deliveries;
  const send=transactionalSender(k=>box.env[k],box.transport);
  const env={SUPABASE_URL:base,SUPABASE_SERVICE_ROLE_KEY:service};
  const handle=recoveryHandler({env:k=>env[k],fetcher:localFetch,defer:job=>pending.push(job),
    send});
  async function recover(action,values={}){
    const res=await handle(new Request(base+'/functions/v1/password-recovery',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,email,...values})
    }));
    check(res.ok);
    const result=await res.json();
    check(!result.access_token && !result.refresh_token);
    return result;
  }
  stage='request';
  check((await recover('request')).accepted);
  await Promise.all(pending);
  check(mail.length===1);
  stage='SMTP code receipt';
  const notice=await box.receive(email,m=>m.Subject==='Your Mushavo Budget password reset code');
  check(notice.From.Address==='notifications@mushavobudget.com' && notice.Text.includes('10 minutes'));
  const code=notice.Text.match(/reset code is ([0-9]{6})\./)?.[1];
  check(code);
  stage='cooldown';
  check((await recover('request')).accepted);
  await Promise.all(pending);
  check(mail.length===1);
  stage='verify';
  check((await recover('verify',{code:code==='999999'?'000000':'999999'})).invalid);
  const {grant}=await recover('verify',{code});
  check(grant && (await recover('verify',{code})).invalid);
  stage='one-use reset';
  const reset=await recover('reset',{grant,password:replacement});
  check(reset.updated && reset.notified && mail.length===2);
  check((await recover('reset',{grant,password:original})).invalid);
  stage='SMTP password notification';
  const changed=await box.receive(email,m=>m.Subject==='Your Mushavo Budget password changed');
  check(changed.From.Address==='notifications@mushavobudget.com' && changed.Text.includes('password has changed') &&
    ![code,replacement,grant].some(value=>changed.Text.includes(value)));
  stage='session revocation';
  for(const login of [first,other]){
    check((await access(login.access_token,false)).code==='PT401');
    const reused=await api('/auth/v1/token?grant_type=refresh_token',{refresh_token:login.refresh_token},anon,anon,false);
    check(!reused.access_token);
  }
  stage='old password rejected';
  const rejected=await api(grantPath,{email,password:original},anon,anon,false);
  check(rejected.error_code==='invalid_credentials');
  stage='sign in again';
  // Keep this login distinct from the previous password attempt in the fixture.
  await wait(150);
  const signed=await api(grantPath,{email,password:replacement});
  check(signed.user?.id===first.user.id && (await access(signed.access_token)).customer);
  console.log('Disposable Auth signup, Mailpit SMTP recovery code, cooldown, single-use recovery, notification, two revoked sessions and fresh login passed.');
}
main().catch(()=>{console.error('Local password recovery failed during '+stage+last);process.exitCode=1;});

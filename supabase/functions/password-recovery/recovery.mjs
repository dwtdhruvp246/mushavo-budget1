// Controls 10–24, 58–59, 79–80, 119. Recovery is independent of the
// confirmation, magic-link, legacy reset-link and invitation credentials.
import {isMailbox} from '../_shared/transactional.mjs';

const hex=bytes=>Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
const encode=s=>new TextEncoder().encode(s);
const grantPattern=/^[0-9a-f]{64}$/;
const allowedOrigins=new Set(['https://localhost','https://mushavobudget.com','https://mushavo-budget1.pages.dev']);
function sixDigits() {
  // Rejection sampling avoids favouring the first codes by rounding.
  let n;
  do { n=crypto.getRandomValues(new Uint32Array(1))[0]; }
  while(n>=Math.floor(2**32/1000000)*1000000);
  return String(n%1000000).padStart(6,'0');
}

async function read(req) {
  const reader=req.body?.getReader();
  if(!reader || Number(req.headers.get('content-length'))>4096)return;
  const decoder=new TextDecoder('utf-8',{fatal:true});
  let size=0,input='';
  for(;;){
    const {value,done}=await reader.read();
    if(done)return JSON.parse(input+decoder.decode());
    size+=value.length;
    if(size>4096){await reader.cancel();return;}
    input+=decoder.decode(value,{stream:true});
  }
}

export function recoveryHandler({env,send,defer,fetcher=fetch}) {
  const base=env('SUPABASE_URL')?.replace(/\/$/,''), service=env('SUPABASE_SERVICE_ROLE_KEY');
  const secret=env('PASSWORD_RECOVERY_SECRET');
  const configured=base && service && (secret==null || encode(secret).length>=32);
  const originOverride=env('PASSWORD_RECOVERY_SITE_ORIGIN');
  let signingKey;

  async function mac(purpose,email,value) {
    if(!signingKey){
      const key=secret??await call('/rest/v1/rpc/password_recovery_key','POST',{});
      if(typeof key!=='string'||encode(key).length<32)throw Error();
      signingKey=await crypto.subtle.importKey('raw',encode(key),{name:'HMAC',hash:'SHA-256'},false,['sign']);
    }
    const signed=await crypto.subtle.sign('HMAC',await signingKey,encode(JSON.stringify(['recovery-v1',purpose,email,value])));
    return hex(new Uint8Array(signed));
  }
  async function call(path,method,body) {
    const response=await fetcher(base+path,{
      method,body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(9500),
      headers:{apikey:service,Authorization:'Bearer '+service,'Content-Type':'application/json'}
    });
    if(!response.ok) {
      if(method==='PUT' && [400,422].includes(response.status)) {
        const code=(await response.json().catch(()=>null))?.error_code;
        if(code==='same_password'||code==='weak_password')return {passwordRejected:true};
      }
      throw Error();
    }
    return response.json();
  }
  const challenge=(action,email,digest,next=null)=>call('/rest/v1/rpc/password_challenge','POST',{
    p_action:action,p_email:email,p_mac:digest,p_grant_mac:next
  });
  async function issue(email){
    const code=sixDigits();
    const target=await challenge('request',email,await mac('code',email,code));
    if(target?.email!==email)return;
    await send({to:target.email,subject:'Your Mushavo Budget password reset code',
      text:'Your Mushavo Budget password reset code is '+code+'.\n\nEnter it in the app or website within 10 minutes. '+
        'Never share this code with anyone, including support. If you didn’t request a password reset, ignore this email.'});
  }
  return async req=>{
    const origin=req.headers.get('origin');
    const headers={'Cache-Control':'no-store','Content-Type':'application/json','X-Content-Type-Options':'nosniff','Vary':'Origin'};
    const reply=(status,body)=>new Response(JSON.stringify(body),{status,headers});
    if(origin && !allowedOrigins.has(origin) && (origin!==originOverride || origin==='null'))return reply(403,{});
    if(origin)headers['Access-Control-Allow-Origin']=origin;
    if(req.method==='OPTIONS')return new Response(null,{status:204,headers:{...headers,
      'Access-Control-Allow-Methods':'POST, OPTIONS','Access-Control-Allow-Headers':'apikey, authorization, content-type, x-client-info'}});
    if(req.method!=='POST')return reply(405,{});
    if(req.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json')return reply(415,{});
    const body=await read(req).catch(()=>null);
    const email=typeof body?.email==='string'?body.email.trim().toLowerCase():'';
    const keys={request:['action','email'],verify:['action','email','code'],reset:['action','email','grant','password']};
    if(!isMailbox(email)||typeof body.action!=='string'||!Object.hasOwn(keys,body.action)||
       Object.keys(body).some(key=>!keys[body.action].includes(key)))return reply(400,{});
    if(!configured)return reply(503,{});
    try{
      if(body.action==='request'){
        // Always reply before the account lookup and mail provider finish.
        // The database atomically enforces cooldown, hourly and retry limits.
        defer(issue(email).catch(()=>console.warn('Password code delivery unavailable.')));
        return reply(202,{accepted:true});
      }
      if(body.action==='verify'){
        if(typeof body.code!=='string'||!/^\d{6}$/.test(body.code))return reply(400,{});
        const grant=hex(crypto.getRandomValues(new Uint8Array(32)));
        const result=await challenge('verify',email,await mac('code',email,body.code),await mac('reset',email,grant));
        return reply(200,result?.verified===true?{grant}:{invalid:true});
      }
      if(typeof body.grant!=='string'||!grantPattern.test(body.grant)||typeof body.password!=='string'||
          [...body.password].length<8||[...body.password].length>128||!body.password.trim())return reply(400,{});
      const target=await challenge('consume',email,await mac('reset',email,body.grant));
      if(target?.email!==email||typeof target.id!=='string'||
         !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(target.id))return reply(200,{invalid:true});
      // GoTrue validates strength, changes only this password and logs out
      // every refresh session. Never use caller-supplied IDs or metadata.
      const user=await call('/auth/v1/admin/users/'+target.id,'PUT',{password:body.password});
      if(user?.passwordRejected)return reply(200,{passwordRejected:true});
      if(user?.id!==target.id||user.email?.toLowerCase()!==email)throw Error();
      let notified=true;
      try{
        await send({to:email,subject:'Your Mushavo Budget password changed',
          text:'Your Mushavo Budget password has changed. Sign in again with your new password. '+
            'If this wasn’t you, secure your email account and contact Mushavo Budget support immediately.'});
      }catch{notified=false;console.warn('Password change notification unavailable.');}
      return reply(200,{updated:true,notified});
    }catch{return reply(503,{});}
  };
}

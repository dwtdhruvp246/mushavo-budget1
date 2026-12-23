// Controls 10–24, 34–35, 48–49, 79–82, 96, 106–119.
// The provider gets one mailbox and a purpose-specific link. No arbitrary
// subject, metadata, HTML, callback or recipient list comes from the client.
const sender='notifications@mushavobudget.com';
const brand='https://mushavobudget.com';
const service='https://bjmtgskdsuvkkseiarrk.supabase.co';
const legacy='https://mushavo-budget1.pages.dev';
const mailboxRoutes=new Set([
  brand+'/account-link/',legacy+'/account-link/',legacy+'/account-link/?intent=invitation'
]);
// Only the combination of magiclink and an exact approved confirmation URL
// requests deletion review. Keep its verifier on the mailbox callback. Never
// infer the action from user metadata or allow a caller-selected destination.
const deletionCallbacks=new Map([
  [brand+'/confirm-email/',brand+'/account-link/'],
  [legacy+'/confirm-email/',legacy+'/account-link/']
]);
const regions={
  US:['accounts.zoho.com','mail.zoho.com'], EU:['accounts.zoho.eu','mail.zoho.eu'],
  IN:['accounts.zoho.in','mail.zoho.in'], AU:['accounts.zoho.com.au','mail.zoho.com.au'],
  CA:['accounts.zohocloud.ca','mail.zohocloud.ca'], JP:['accounts.zoho.jp','mail.zoho.jp'],
  SA:['accounts.zoho.sa','mail.zoho.sa']
};
function mailFor(event) {
  const toAddress=event?.user?.email, data=event?.email_data, hash=data?.token_hash;
  if(typeof toAddress!=='string'||toAddress.length>254||
     !/^[^\s\x00-\x1F\x7F,;<>@"\\:]+@[^\s\x00-\x1F\x7F,;<>@"\\:]+$/.test(toAddress)||
     typeof hash!=='string'||!/^[A-Za-z0-9_-]{32,160}$/.test(hash))return;
  let title,intro,button,destination;
  switch(data.email_action_type) {
    // Supabase sends the signup action for a confirmation resend too.
    case 'signup':
      title='Confirm your Mushavo Budget email';
      intro='Confirm your email address to finish creating your account.';
      button='Confirm email';
      destination=brand+'/email/confirm/#token_hash='+hash;
      break;
    case 'recovery':
      title='Reset your Mushavo Budget password';
      intro='Use this link to choose a new password for your account.';
      button='Reset password';
      destination=brand+'/email/reset/#token_hash='+hash;
      break;
    case 'magiclink': {
      const deletionCallback=deletionCallbacks.get(data.redirect_to);
      if(!deletionCallback && !mailboxRoutes.has(data.redirect_to))return;
      if(deletionCallback){
        title='Verify your email to review account deletion in Mushavo Budget';
        intro='Open this link in the browser where you requested it to review the workspaces affected by account deletion. Verifying your email does not submit a request or delete your account.';
        button='Verify email to continue';
      }else{
        title='Verify your email for Mushavo Budget invitations';
        intro='Open this link in the browser where you requested it to review invitations to shared workspaces.';
        button='Verify email';
      }
      destination=service+'/auth/v1/verify?'+new URLSearchParams({
        token:hash,type:'magiclink',redirect_to:deletionCallback||data.redirect_to
      }).toString();
      break;
    }
    default:return;
  }
  const href=destination.replaceAll('&','&amp;');
  const content='<div style="font:16px/1.55 Arial,sans-serif;color:#102f36;max-width:520px;margin:16px auto;padding:20px">'+
    '<strong style="color:#006b58">Mushavo Budget</strong>'+
    '<h1 style="font-size:22px;line-height:1.3">'+title+'</h1><p>'+intro+'</p>'+
    '<p style="margin:24px 0"><a style="display:inline-block;background:#006b58;color:#fff;text-decoration:none;padding:12px 20px;border-radius:8px;font-weight:bold" href="'+href+'">'+button+'</a></p>'+
    '<p>This link is private and can only be used once. If you didn’t request it, you can ignore this email.</p></div>';
  return {fromAddress:sender,toAddress,subject:title,mailFormat:'html',content};
}

const reply=status=>Response.json(status===200?{}:{
  error:{http_code:status,message:'Could not send the account email. Please try again.'}
},{status,headers:{'Cache-Control':'no-store'}});

async function readBody(req) {
  const limit=128*1024;
  if(!req.body || Number(req.headers.get('content-length'))>limit)throw Error();
  const reader=req.body.getReader(), decoder=new TextDecoder('utf-8',{fatal:true});
  let bytes=0,body='';
  for(;;){
    const {value,done}=await reader.read();
    if(done)return body+decoder.decode();
    bytes+=value.length;
    if(bytes>limit){await reader.cancel();throw Error();}
    body+=decoder.decode(value,{stream:true});
  }
}

export function accountHandler(Webhook,env,fetcher=fetch) {
  // Supabase gives HTTP hooks five seconds. Share an in-flight OAuth refresh
  // and reuse the short-lived access token within this Edge isolate only.
  const recent=new Map();
  let cached,refreshing;
  async function authorize(host,signal) {
    const client=env('ZOHO_CLIENT_ID'),secret=env('ZOHO_CLIENT_SECRET'),refresh=env('ZOHO_REFRESH_TOKEN');
    if(!client||!secret||!refresh)throw Error();
    const result=await fetcher('https://'+host+'/oauth/v2/token',{
      method:'POST',signal,redirect:'error',
      body:new URLSearchParams({refresh_token:refresh,client_id:client,client_secret:secret,grant_type:'refresh_token'})
    });
    if(!result.ok)throw Error();
    const token=await result.json();
    if(typeof token.access_token!=='string'||!token.access_token)throw Error();
    const valid=Math.min(1800,Math.max(0,(Number(token.expires_in)||0)-60));
    cached={host,value:token.access_token,until:Date.now()+valid*1000};
    return cached;
  }
  async function deliver(message) {
    const region=env('ZOHO_REGION')||'US',account=env('ZOHO_MAIL_ACCOUNT_ID');
    if(!Object.hasOwn(regions,region)||!/^\d+$/.test(account||''))return 500;
    const [auth,mail]=regions[region];
    const signal=AbortSignal.timeout(4100);
    const token=cached?.host===auth && cached.until>Date.now()?cached:
      await (refreshing??=authorize(auth,signal).finally(()=>{refreshing=undefined;}));
    if(token.host!==auth)return 500;
    // Never retry a message on an ambiguous response or echo provider errors.
    const res=await fetcher('https://'+mail+'/api/accounts/'+account+'/messages',{
      method:'POST',signal,redirect:'error',
      headers:{Authorization:'Zoho-oauthtoken '+token.value,'Content-Type':'application/json'},
      body:JSON.stringify(message)
    });
    const result=await res.json().catch(()=>null);
    const code=Number(result?.status?.code);
    if([401,403].includes(res.status)||[401,403].includes(code)){
      if(cached===token)cached=undefined;
    }
    return res.ok&&code>=200&&code<300?200:502;
  }

  return async req=>{
    if(req.method!=='POST')return reply(405);
    const id=req.headers.get('webhook-id');
    if(!id || id.length>256 || !req.headers.has('webhook-signature') ||
       !req.headers.has('webhook-timestamp'))return reply(401);
    const key=env('ACCOUNT_EMAIL_HOOK_SECRET')?.trim().replace(/^(?:v1,)?whsec_/,'');
    if(!key || !/^[a-zA-Z0-9+/]{32,128}={0,2}$/.test(key) || env('SUPABASE_URL')!==service)return reply(500);
    let event;
    try {
      // Verify the original signed bytes and timestamp before using any fields.
      const payload=await readBody(req);
      event=new Webhook(key).verify(payload,Object.fromEntries(req.headers));
    } catch {return reply(401);}
    const message=mailFor(event);
    if(!message)return reply(400);
    // Bound duplicate suppression to recent signed IDs, keeping no account
    // details or tokens in this cache. Delivery is not globally exactly once.
    const now=Date.now();
    for(const [key,entry] of recent)if(entry.until<now)recent.delete(key);
    if(recent.has(id))return reply(await recent.get(id).status);
    if(recent.size>=1024)recent.delete(recent.keys().next().value);
    const status=deliver(message).catch(()=>502);
    recent.set(id,{until:now+600000,status});
    return reply(await status);
  };
}

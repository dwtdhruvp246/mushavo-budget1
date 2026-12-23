// Controls 6–28, 34–35, 48–49, 79–82, 96, 106–119. No remote inboxes,
// real credentials, customer records or connections to mail providers.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {createHmac,randomBytes,randomUUID,timingSafeEqual} from 'node:crypto';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {accountHandler} from '../supabase/functions/account-emails/delivery.mjs';

const brand='https://mushavobudget.com',legacy='https://mushavo-budget1.pages.dev';
const project='https://bjmtgskdsuvkkseiarrk.supabase.co',key=randomBytes(32).toString('base64');
const env={ACCOUNT_EMAIL_HOOK_SECRET:'v1,whsec_'+key,SUPABASE_URL:project,
  ZOHO_CLIENT_ID:'fixture-client',ZOHO_CLIENT_SECRET:'fixture-secret',ZOHO_MAIL_ACCOUNT_ID:'71',
  ZOHO_REFRESH_TOKEN:'fixture-refresh',ZOHO_REGION:'EU'};
const access='fixture-authorized';
const signature=(id,stamp,body)=>'v1,'+createHmac('sha256',Buffer.from(key,'base64'))
  .update(id+'.'+stamp+'.'+body).digest('base64');
const now=()=>Math.floor(Date.now()/1000);
// The local fixture checks sender behaviour offline. Hosted checks repeat
// everything with the exact Standard Webhooks package used by the function.
class Fixture {
  constructor(secret){assert.equal(secret,key);}
  verify(body,h){
    const stamp=h['webhook-timestamp'];
    if(Math.abs(now()-Number(stamp))>300)throw Error();
    const expected=signature(h['webhook-id'],stamp,body);
    if(!timingSafeEqual(Buffer.from(h['webhook-signature']),Buffer.from(expected)))throw Error();
    return JSON.parse(body);
  }
}
function request(action='signup',opts={}){
  const id=opts.id||randomUUID(),stamp=String(opts.stamp??now());
  const payload=JSON.stringify({
    user:{email:'fictional@example.invalid',user_metadata:{name:'<b>untrusted</b>'},...opts.user},
    email_data:{token_hash:'pkce_'+'e'.repeat(56),token:'334455',email_action_type:action,
      redirect_to:brand+'/account-link/',site_url:'https://untrusted.invalid/',...opts.data}
  });
  const headers={'Content-Type':'application/json','webhook-id':id,'webhook-timestamp':stamp,
    'webhook-signature':signature(id,stamp,payload),...opts.headers};
  return new Request('https://fixture.invalid/',{method:'POST',headers,body:opts.body??payload});
}

async function exercise(Webhook) {
  const sent=[],oauth=[];
  let fault='';
  const config={...env};
  const handle=accountHandler(Webhook,name=>config[name],async(url,opt)=>{
    assert.equal(opt.redirect,'error');
    assert.equal(opt.method,'POST');
    assert(opt.signal instanceof AbortSignal);
    if(url==='https://accounts.zoho.eu/oauth/v2/token'){
      assert.equal(opt.body.get('refresh_token'),env.ZOHO_REFRESH_TOKEN);
      oauth.push(1);
      return fault==='auth'?Response.json({error:'fixture-secret'}):
        Response.json({access_token:access,expires_in:3600});
    }
    assert.equal(url,'https://mail.zoho.eu/api/accounts/71/messages');
    assert.equal(opt.headers.Authorization,'Zoho-oauthtoken '+access);
    const message=JSON.parse(opt.body);
    sent.push(message);
    assert.deepEqual(Object.keys(message).sort(),['content','fromAddress','mailFormat','subject','toAddress']);
    assert.equal(message.fromAddress,'notifications@mushavobudget.com');
    assert.equal(message.toAddress,'fictional@example.invalid');
    assert.equal(message.mailFormat,'html');
    assert.doesNotMatch(message.content,/untrusted|334455|fixture-secret|example\.invalid/);
    assert.equal(message.content.match(/href=/g)?.length,1);
    if(fault==='timeout')throw Error('fixture-secret');
    return Response.json({status:{code:fault==='deny'?403:fault==='refused'?400:200},data:{messageId:'fixture-secret'}});
  });
  async function run(req,status){
    const result=await handle(req);
    assert.equal(result.status,status);
    assert.equal(result.headers.get('Cache-Control'),'no-store');
    assert.deepEqual(await result.json(),status===200?{}:{error:{http_code:status,message:'Could not send the account email. Please try again.'}});
  }
  const link=()=>sent.at(-1).content.match(/href="([^"]+)"/)[1].replaceAll('&amp;','&');
  await run(new Request('https://fixture.invalid'),405);
  await run(new Request('https://fixture.invalid',{method:'POST',body:'{}'}),401);
  await run(request('signup',{body:'{}'}),401);
  await run(request('signup',{stamp:now()-700}),401);
  await run(request('signup',{stamp:now()+700}),401);
  await run(request('signup',{headers:{'webhook-id':'changed'}}),401);
  await run(request('signup',{headers:{'webhook-signature':'v1,invalid'}}),401);
  await run(request('signup',{headers:{'content-length':'150000'}}),401);
  for(const bad of ['hidden@example.invalid,extra@example.invalid','x@x;bad','bad@x\nBcc:other','<u@x>']){
    await run(request('signup',{user:{email:bad}}),400);
  }
  for(const bad of ['a','x'.repeat(161),'"'+'x'.repeat(56),'x'.repeat(50)+'&type=signup',null]){
    await run(request('recovery',{data:{token_hash:bad}}),400);
  }
  for(const bad of ['https://example.invalid/account-link/',brand+'/account-link/?next=elsewhere',brand+'/','https://mushavobudget.com@untrusted.invalid/account-link/']){
    await run(request('magiclink',{data:{redirect_to:bad}}),400);
  }
  for(const bad of [brand+'/confirm-email/?next=elsewhere',brand+'/confirm-email/#deletion',
      'https://untrusted.invalid/confirm-email/',brand+'/account-link/?intent=deletion']){
    await run(request('magiclink',{data:{redirect_to:bad}}),400);
  }
  await run(request('other'),400);
  config.ACCOUNT_EMAIL_HOOK_SECRET='';
  await run(request(),500);
  config.ACCOUNT_EMAIL_HOOK_SECRET=key;
  config.SUPABASE_URL='https://other.invalid';
  await run(request(),500);
  config.SUPABASE_URL=project;
  config.ZOHO_REGION='constructor';
  await run(request(),500);
  config.ZOHO_REGION='EU';
  assert.equal(sent.length+oauth.length,0);
  const id=randomUUID();
  const signup={id,data:{redirect_to:brand+'/confirm-email/'}};
  await Promise.all([run(request('signup',signup),200),run(request('signup',signup),200)]);
  assert.equal(sent.length,1);
  assert.equal(link(),brand+'/email/confirm/#token_hash=pkce_'+'e'.repeat(56));
  assert.equal(sent.at(-1).subject,'Confirm your Mushavo Budget email');
  assert.doesNotMatch(sent.at(-1).content,/deletion/i);
  config.ACCOUNT_EMAIL_HOOK_SECRET='whsec_'+key;
  await run(request('recovery',{data:{token_hash:'a'.repeat(56),redirect_to:'https://untrusted.invalid/'}}),200);
  assert.equal(link(),brand+'/email/reset/#token_hash='+'a'.repeat(56));
  config.ACCOUNT_EMAIL_HOOK_SECRET=env.ACCOUNT_EMAIL_HOOK_SECRET;
  for(const route of [brand+'/account-link/',legacy+'/account-link/',legacy+'/account-link/?intent=invitation']){
    await run(request('magiclink',{user:{user_metadata:{proof:'deletion'}},data:{redirect_to:route}}),200);
    assert.equal(sent.at(-1).subject,'Verify your email for Mushavo Budget invitations');
    assert.doesNotMatch(sent.at(-1).content,/deletion/i);
    const url=new URL(link());
    assert.equal(url.origin+url.pathname,project+'/auth/v1/verify');
    assert.deepEqual(Object.fromEntries(url.searchParams),{token:'pkce_'+'e'.repeat(56),type:'magiclink',redirect_to:route});
  }
  for(const origin of [brand,legacy]){
    await run(request('magiclink',{data:{redirect_to:origin+'/confirm-email/'}}),200);
    const message=sent.at(-1),url=new URL(link());
    assert.equal(message.subject,'Verify your email to review account deletion in Mushavo Budget');
    assert.match(message.content,/does not submit a request or delete your account/);
    assert.match(message.content,/browser where you requested it/);
    assert.doesNotMatch(message.content,/invitation|request_account_deletion/i);
    assert.equal(url.origin+url.pathname,project+'/auth/v1/verify');
    assert.deepEqual(Object.fromEntries(url.searchParams),{token:'pkce_'+'e'.repeat(56),type:'magiclink',
      redirect_to:origin+'/account-link/'});
  }
  assert.equal(oauth.length,1);
  const uncertain=randomUUID();
  for(const problem of ['timeout','timeout','refused','deny','auth']){
    fault=problem;
    await run(request('signup',problem==='timeout'?{id:uncertain}:{}),502);
  }
  assert.equal(sent.length,10);
  assert.equal(oauth.length,2);
  fault='';
  await run(request(),200);
  assert.equal(oauth.length,3);
}

await exercise(Fixture);
const entry=readFileSync(new URL('../supabase/functions/account-emails/index.ts',import.meta.url),'utf8');
assert(entry.includes("import { Webhook } from 'npm:standardwebhooks@1.0.0';"));
assert(entry.includes('Deno.serve(accountHandler(Webhook,'));
if(process.env.GITHUB_ACTIONS==='true'){
  const temp=mkdtempSync(join(tmpdir(),'mb-hook-'));
  try{
    execFileSync('npm',['install','--no-audit','--no-fund','--ignore-scripts','--prefix',temp,'standardwebhooks@1.0.0'],
      {cwd:temp,timeout:60000,stdio:'pipe'});
    const {Webhook}=createRequire(join(temp,'fixture.cjs'))('standardwebhooks');
    await exercise(Webhook);
    console.log('Signed account email events verified with the deployed Standard Webhooks dependency.');
  } finally {rmSync(temp,{recursive:true,force:true});}
}
console.log('Account email verification, reset, invitations, deletion review, duplicate delivery, provider failure and private responses passed.');

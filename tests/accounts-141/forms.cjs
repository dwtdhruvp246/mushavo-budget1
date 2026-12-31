'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {chromium}=require('playwright');
const asset=file=>{
  const candidate=path.resolve(process.env.ANDROID_ASSETS,file);
  return fs.readFileSync(fs.existsSync(candidate)?candidate:path.resolve(process.env.ANDROID_ASSETS,file));
};
async function run(){
 const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||'/usr/bin/chromium',args:['--disable-dev-shm-usage','--disable-background-networking','--disable-sync','--no-first-run']});
 try{
 const page=await browser.newPage({viewport:{width:320,height:680},serviceWorkers:'block'});
 const issues=[];
 page.on('pageerror',e=>issues.push(e.message));
 await page.route('**/*',route=>{
   const uri=new URL(route.request().url());
   if(uri.origin!=='https://fixture.invalid'){issues.push('Network');return route.abort();}
   if(uri.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><html><meta name="viewport" content="width=device-width, initial-scale=1"><body data-surface="auth" class="android-pilot"><div id="app"></div><dialog id="dialog"></dialog>'});
   if(uri.pathname.startsWith('/assets/'))return route.fulfill({body:asset(uri.pathname.slice(1))});
   return route.abort();
 });
 await page.goto('https://fixture.invalid/');
 for(const name of ['style','mobile','mushavo','theme','account-forms'])await page.addStyleTag({content:asset(name+'.css').toString()});
 await page.evaluate(()=>{
  const query=s=>document.querySelector(s);
  Object.assign(window,{root:query('#app'),safe:value=>String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;'),
   appVersion:()=> '1.3.41',pageForms:new Map(),session:null,leaving:false,queue:[],saves:[],locked:false,
   MUSHAVO_CONFIG:{dualAccounts:true,businessOnboarding:true,nativeAccounts:true},
   showPhoneLogin:()=>{root.innerHTML='<h1 id="welcome">Sign in</h1><form id="mobile-login"></form>'},
   q:key=>'/rest/v1/'+key,phoneLock:{blocked:()=>locked},phonePasswords:{noDialog:()=>!query('dialog[open]'),async offer(user,email,pass,valid){if(valid())saves.push(email);}},
   who:{id:'target',email:'owner@example.invalid',email_confirmed_at:'date'},free:true,available:true,annual:true,
   async api(route,opts,retry){
    if(retry!==false || opts.token!==(route==='/auth/v1/user'?'ephemeral':null))throw Error('Unexpected session request');
    queue.push({route,email:opts.body.email,metadata:opts.body.data,type:opts.body.type});
    if(route==='/rest/v1/rpc/public_plan_comparison')return {plans:[{plan:'Free',available:free},{plan:'Business',available}],prices:[
      {id:'10000000-0000-0000-0000-000000000050',plan:'Business',cycle:annual?'Annual':'Monthly',decimal_value:'30',currency:'USD',active:true}]};
    if(route.startsWith('/auth/v1/signup?'))return {id:'pending'};
    if(route==='/auth/v1/verify')return {user:who,access_token:'ephemeral'};
    if(route==='/auth/v1/user')return window.mismatch?{...who,email:'different@example.invalid'}:who;
    if(route.startsWith('/auth/v1/recover?')||route.startsWith('/auth/v1/resend?'))return {};
    throw Error('Unexpected route');
   },
   click:s=>query(s).click(),tick:()=>new Promise(resolve=>setTimeout(resolve,0)),
   send:async()=>{const f=query('form[data-form]');const mode=f.dataset.form; f.elements.email.value='Owner@example.invalid';
    if(f.elements.name){f.elements.name.value='Fixture only';f.elements.password.value=f.elements.confirm.value=crypto.randomUUID();}
    return pageForms.get(mode)(mode,Object.fromEntries(new FormData(f)),f);}
  });
 });
 for(const name of ['currency-data','currency-core','currencies','account-forms','account-links'])await page.addScriptTag({content:asset(name+'.js').toString()});
 await page.evaluate(()=>{phoneEmail.start({addListener(name,fn){if(name==='appUrlOpen')window.receive=fn;}});phoneEmail.ready();});
 async function width(screen){
   const measured=await page.evaluate(()=>({width:document.documentElement.scrollWidth-outerWidth,over:document.documentElement.scrollWidth-innerWidth,
      clipped:[...document.querySelectorAll('.mobile-account button:not([hidden]),.mobile-account input:not([type=hidden])')].filter(e=>{const r=e.getBoundingClientRect();return r.height && (r.left<0||r.right>innerWidth+1)}).length}));
   assert.ok(measured.over<=1 && !measured.clipped,'Overflow '+screen+JSON.stringify(measured));
 }
 for(const w of [320,412]){
   await page.setViewportSize({width:w,height:750});
   await page.evaluate(width=>{document.documentElement.dataset.theme=width===320?'dark':'light';},w);
   await page.evaluate(()=>phoneForms.open('signup'));
   assert.equal(await page.locator('[data-pa-kind]').count(),3);
   await width('choose');
   for(const k of ['personal','create','join']){
    await page.locator('[data-pa-kind='+k+']').click();
    await page.waitForSelector('[data-form=phone-signup]');
    await width(k);
    assert.equal(await page.locator('.currency-preferences').count(),k==='personal'?1:0);
    assert.equal(await page.locator('[data-form=phone-signup] [autocomplete=new-password]').count(),2);
    await page.evaluate(()=>{queue.length=0;return send()});
    const rows=await page.evaluate(()=>queue);
    assert.equal(rows.length,k==='join'?1:2);
    assert.match(rows.at(-1).route,/^\/auth\/v1\/signup\?redirect_to=/);
    assert.equal(rows.at(-1).metadata.business_signup,k==='personal'?undefined:k);
    assert.equal(rows.at(-1).metadata.currency,'USD');
    assert.deepEqual(rows.at(-1).metadata.currencies,['USD']);
    assert.equal(rows.at(-1).metadata.signup_agreement.terms,'2026-12-24.1');
    assert.equal(rows.at(-1).metadata.signup_price,undefined);
    assert.equal(await page.evaluate(()=>session),null);
    await page.evaluate(()=>phoneForms.open('signup'));
   }
 }
 console.log('PASS chooser and three signups, 320px dark and 412px light, isolated payloads and layout');
 const check=await page.evaluate(async()=>{
  free=false;available=false;queue.length=0;
  await phoneForms.open('signup','create');
  const paused=!!document.querySelector('[data-pa-retry]');
  phoneForms.back();available=true;annual=false;
  await phoneForms.open('signup','create');
  const monthly=!!document.querySelector('[data-pa-retry]');
  annual=true;
  await phoneForms.open('signup','create');available=false;
  let expired=false;try{await send();}catch(e){expired=e.message.includes('Annual');}
  await phoneForms.open('signup','personal');
  const freeDenied=!!document.querySelector('[data-pa-retry]');
  const posted=queue.filter(q=>q.route.includes('/signup?')).length;
  queue.length=0;
  await phoneForms.open('signup','join');await send();
  const allowed=queue.length===1&&queue[0].metadata.business_signup==='join';
  await phoneForms.open('forgot');await send();
  await phoneForms.open('resend');await send();
  return [paused,monthly,expired,freeDenied,posted,allowed,queue[1].route.startsWith('/auth/v1/recover?'),queue[2].type];
 });
 assert.deepEqual(check,[true,true,true,true,0,true,true,'signup']);
 console.log('PASS paused and monthly plans, sale paused mid-form, invitation when sales disabled, forgot and resend');
 const links=await page.evaluate(async()=>{
  phoneForms.clear();queue.length=0;
  window.session={user:{id:'existing'}};
  const link=(type='reset')=>({url:'https://mushavobudget.com/email/'+type+'/#token_hash='+crypto.randomUUID()});
  receive({url:'https://invalid.invalid/email/reset/#token_hash='+crypto.randomUUID()});
  const invalid=!phoneEmail.active();
  locked=true;receive(link());
  const gated=!phoneEmail.active()&&queue.length===0;
  locked=false;phoneEmail.resume();
  const opened=phoneEmail.active()&&queue.length===0;
  click('#mb-email [type=submit]');await tick();
  const f=document.querySelector('#mb-email form');const identity=f.elements.email.value;
  f.elements.password.value=f.elements.confirm.value=crypto.randomUUID();
  f.requestSubmit();await tick();
  const title=document.querySelector('#mb-email-title').textContent;
  phoneEmail.back();
  window.mismatch=true;receive(link());click('#mb-email [type=submit]');await tick();
  const other=document.querySelector('#mb-email form');
  other.elements.password.value=other.elements.confirm.value=crypto.randomUUID();
  other.requestSubmit();await tick();
  const mismatch=document.querySelector('#mb-email-title').textContent;
  phoneEmail.back();receive(link('confirm'));click('#mb-email [type=submit]');await tick();
  const confirmed=document.querySelector('#mb-email-title').textContent;
  return [invalid,gated,opened,identity,title,mismatch,confirmed,session.user.id,saves,queue.map(r=>r.type||r.route)];
 });
 assert.deepEqual(links,[true,true,true,'owner@example.invalid','Password updated','Link unavailable','Email confirmed','existing',['owner@example.invalid'],['recovery','/auth/v1/user','recovery','/auth/v1/user','signup']]);
 assert.deepEqual(issues,[]);console.log('PASS native link lock, reset and confirmation, identity mismatch, separate current account, no outbound traffic');
 }finally{await browser.close();}
}
run().catch(err=>{console.error(err.message);process.exitCode=1;});

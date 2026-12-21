'use strict';

// Controls 6–9, 10–28, 34–35, 44–47, 51, 61–63, 72–76 and 117–119.
// All forms come from the real Android bundle. Chromium can only reach
// synthetic responses in this test. There is no email or account creation.
const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require('playwright');
const local='https://localhost';
const service=require('../config/production.json').url;
const bundle=path.join(__dirname,'www');
const brand='https://mushavobudget.com';
const email='new@example.invalid';
const password='fictional-test-only';
let browser;

before(async()=>{
  browser=await chromium.launch({executablePath:process.env.CHROME_BIN||'/usr/bin/chromium',
    args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND']});
});
after(()=>browser?.close());

async function preview(page,name) {
  if (!process.env.MOBILE_SCREENSHOTS) return;
  fs.mkdirSync(process.env.MOBILE_SCREENSHOTS,{recursive:true});
  await page.evaluate(()=>document.fonts.ready.then(()=>true));
  await page.screenshot({path:path.join(process.env.MOBILE_SCREENSHOTS,name+'.png'),
    animations:'disabled',caret:'hide',fullPage:true});
}

async function device(t,width=390) {
  const context=await browser.newContext({viewport:{width,height:800},isMobile:true,hasTouch:true,
    deviceScaleFactor:2,serviceWorkers:'block',locale:'en-ZA',timezoneId:'Africa/Johannesburg'});
  const server={free:true,checks:0,requests:[],errors:[]};
  t.after(async()=>{await context.close();assert.deepEqual(server.errors,[]);});
  await context.addInitScript(()=>{
    const state=window.testAccount={links:[],listeners:{},writes:0};
    window.Capacitor={isNativePlatform:()=>true,Plugins:{
      App:{getLaunchUrl:async()=>undefined,addListener:async(name,fn)=>{state.listeners[name]=fn;},
        minimizeApp:async()=>{state.minimized=true;}},
      Browser:{open:async({url})=>{state.links.push(url);}},
      Filesystem:{readdir:async()=>({files:[]})},
      MushavoSession:{read:async()=>({}),save:async()=>{state.writes++;},clear:async()=>{}}
    }};
  });
  await context.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    function fail(reason) {
      server.errors.push(reason+' '+url.pathname);
      return route.abort('blockedbyclient');
    }
    if(url.origin===local){
      const file=path.resolve(bundle,url.pathname==='/'?'index.html':url.pathname.slice(1));
      if(!file.startsWith(bundle+path.sep)||!fs.statSync(file,{throwIfNoEntry:false})?.isFile()) return fail('Unexpected page');
      return route.fulfill({path:file});
    }
    if(url.origin!==service) return fail('Unexpected service');
    const headers={'Access-Control-Allow-Origin':local,'Access-Control-Allow-Methods':'POST, PUT, OPTIONS',
      'Access-Control-Allow-Headers':'authorization, apikey, content-type, x-client-info',
      'Access-Control-Expose-Headers':'Retry-After'};
    if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
    const send=(data,status=200)=>route.fulfill({status,headers,contentType:'application/json',body:JSON.stringify(data)});
    if(url.pathname==='/auth/v1/user'){
      if(req.method()!=='PUT' || (await req.allHeaders()).authorization!=='Bearer fake-recovery' ||
        req.postDataJSON().password!==password)return fail('Wrong recovery session');
      server.changed=true;
      return send({id:'recipient'});
    }
    if(req.method()!=='POST'||(await req.allHeaders()).authorization)return fail('Expected signed-out POST');
    if(url.pathname==='/rest/v1/rpc/android_release_notice')return send(null);
    if(url.pathname==='/rest/v1/rpc/public_plan_comparison'){
      server.checks++;
      return send({plans:[{plan:'Free',available:server.free}],prices:[]});
    }
    if(url.pathname==='/auth/v1/verify'){
      const {token_hash,type}=req.postDataJSON();
      if(url.search || !['signup','recovery'].includes(type) || token_hash!==(type==='signup'?'a':'b').repeat(64))return fail('Wrong purpose');
      server.verified=(server.verified||0)+1;
      if(server.expired) return send({error_code:'otp_expired',message:'Private error'},403);
      return send({user:{id:'recipient',email,email_confirmed_at:'2026-12-21'},access_token:'fake-'+type,refresh_token:'fake-refresh'});
    }
    if(!['/auth/v1/signup','/auth/v1/recover','/auth/v1/resend'].includes(url.pathname))return fail('Unexpected operation');
    server.requests.push({path:url.pathname,query:[...url.searchParams],body:req.postDataJSON()});
    if(server.throttled){
      headers['Retry-After']='120';
      return send({error_code:'over_email_send_rate_limit',message:'Internal message'},429);
    }
    if(server.unknown)return send({error_code:'user_not_found',message:'Internal message'},400);
    if(server.immediate)return send({access_token:'fictional-access',refresh_token:'fictional-refresh',user:{id:'example'}});
    return send({});
  });
  const page=await context.newPage();
  page.setDefaultTimeout(10000);
  page.on('pageerror',error=>server.errors.push(error.message));
  await page.goto(local+'/');
  const login=page.locator('#mobile-login');
  await login.waitFor();
  const start=page.url();
  const links=()=>page.evaluate(()=>window.testAccount.links);
  async function open(mode) {
    await page.locator('[data-phone-account='+mode+']').click();
    const form=page.locator('form[data-form=phone-'+mode+']');
    await form.waitFor();
    assert.equal(page.url(),start);
    assert.deepEqual(await links(),[]);
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'Form overflow at '+width);
    return form;
  }
  async function signedOut() {
    assert.equal(page.url(),start);
    assert.equal(await page.evaluate(()=>window.testAccount.writes),0);
    assert(await page.evaluate(()=>!sessionStorage.getItem('mb.session')&&!localStorage.getItem('mb.session')));
  }
  return {context,page,login,server,open,links,signedOut};
}

const submit=form=>form.locator('button[type=submit]').click();
const inbox=page=>page.locator('#phone-form-title').filter({hasText:'Check your inbox'}).waitFor();
async function signup(form) {
  await form.locator('[name=name]').fill('Test Customer');
  await form.locator('[name=email]').fill('New@example.invalid');
  await form.locator('[name=password]').fill(password);
  await form.locator('[name=confirm]').fill(password);
}
function request(action,body) {
  const destination=brand+(action==='recover'?'/account-link/':'/confirm-email/');
  return {path:'/auth/v1/'+action,body,query:[['redirect_to',destination]]};
}

test('In-app signup validates both passwords, honours currencies and links to the two public notices',async t=>{
  const {page,server,open,login,links,signedOut}=await device(t);
  const form=await open('signup');
  assert.match(await form.innerText(),/30 days/);
  assert.match(await form.innerText(),/By creating an account, you agree to our Terms of use and acknowledge our Privacy policy\./);
  assert.equal(await form.locator('input[type=checkbox]').count(),0);
  await preview(page,'11-create-account');
  await form.locator('[href="/privacy"]').click();
  await form.locator('[href="/terms"]').click();
  assert.deepEqual(await links(),[brand+'/privacy',brand+'/terms']);
  await signup(form);
  await form.locator('[name=confirm]').fill('different-password');
  await submit(form);
  await form.locator('.error').filter({hasText:/passwords must match/i}).waitFor();
  assert.equal(server.requests.length,0);
  await form.locator('[name=confirm]').fill(password);
  await form.locator('[data-selected]').fill('ZAR');
  await form.locator('[role=option][data-code=ZAR]:visible').click();
  await form.locator('[data-add-currency]').fill('EUR');
  await form.locator('[role=option][data-code=EUR]:visible').click();
  await submit(form);
  await inbox(page);
  assert.equal(server.checks,2);
  assert.deepEqual(server.requests,[request('signup',{email,password,
    data:{full_name:'Test Customer',currency:'ZAR',currencies:['ZAR','EUR','USD'],
      signup_agreement:{action:'create_account',terms:'2026-12-21.2',privacy:'2026-12-21.3'}}})]);
  assert.equal(await page.locator('input[type=password]').count(),0);
  await page.locator('[data-phone-alternate=resend]').click();
  await page.locator('[data-form=phone-resend]').waitFor();
  await page.locator('[data-phone-back]').click();
  await login.waitFor();
  await signedOut();
});

test('Narrow dark recovery and confirmation stay inside the app and keep account eligibility private',async t=>{
  const {page,server,open,login,links,signedOut}=await device(t,320);
  await page.locator('select[data-theme-picker]').selectOption('dark');
  for(const [mode,action] of [['forgot','recover'],['resend','resend']]){
    const form=await open(mode);
    assert.equal(await page.locator('html').getAttribute('data-theme'),'dark');
    await preview(page,mode==='forgot'?'12-forgot-password-dark':'13-resend-dark');
    const field=form.locator('[name=email]');
    await field.fill('invalid');
    await submit(form);
    assert.equal(await field.evaluate(input=>input.validity.typeMismatch),true);
    const count=server.requests.length;
    await field.fill(email);
    server.unknown=mode==='forgot';
    await submit(form);
    await inbox(page);
    assert.equal(server.requests.length,count+1);
    assert.deepEqual(server.requests.at(-1),request(action,mode==='forgot'?{email}:{email,type:'signup'}));
    assert.doesNotMatch(await page.locator('[data-phone-screen]').innerText(),/Internal message|user_not_found/i);
    await page.evaluate(()=>window.testAccount.listeners.backButton({canGoBack:true}));
    await login.waitFor();
    assert.equal(await page.evaluate(()=>!!window.testAccount.minimized),false);
    assert.deepEqual(await links(),[]);
    await signedOut();
  }
  assert.equal(server.requests.length,2);
});

test('A plan change blocks signup before writing and immediate confirmation never signs in implicitly',async t=>{
  const {page,server,open,login,signedOut}=await device(t,320);
  const form=await open('signup');
  await signup(form);
  server.free=false;
  await submit(form);
  await form.locator('.error').filter({hasText:/unavailable/i}).waitFor();
  assert.equal(server.requests.length,0);
  server.free=true;
  server.immediate=true;
  await submit(form);
  await login.waitFor();
  assert.equal(server.requests.length,1);
  assert.equal(await login.locator('[name=password]').inputValue(),'');
  await signedOut();
});

test('Offline and throttled requests retain the form without duplicate email requests',async t=>{
  const {context,page,server,open,signedOut}=await device(t);
  const form=await open('resend');
  await form.locator('[name=email]').fill(email);
  await context.setOffline(true);
  await page.waitForFunction(()=>!navigator.onLine);
  await submit(form);
  await form.locator('.error').filter({hasText:/offline/i}).waitFor();
  assert.equal(server.requests.length,0);
  server.throttled=true;
  await context.setOffline(false);
  await page.waitForFunction(()=>navigator.onLine);
  await submit(form);
  await form.locator('.error').filter({hasText:/temporarily limited/i}).waitFor();
  await submit(form);
  assert.equal(server.requests.length,1);
  assert.equal(await form.locator('[name=email]').inputValue(),email);
  await signedOut();
});

const incoming=(page,url)=>page.evaluate(value=>window.testAccount.listeners.appUrlOpen({url:value}),url);
const verification=brand+'/email/confirm/#token_hash='+'a'.repeat(64);
const recovery=brand+'/email/reset/#token_hash='+'b'.repeat(64);
test('Only exact email intents open and the verified link never becomes the app session',async t=>{
  const {page,server,links,signedOut}=await device(t,320);
  for(const invalid of [verification.replace('https:','http:'),verification.replace('.com/','.com.invalid/'),
    verification.replace('/#','/?x=#'),verification+'#',brand+'/email/reset/#token_hash=short',brand+'/account-link/'])
    await incoming(page,invalid);
  const panel=page.locator('#mb-email[open]');
  assert.equal(await panel.count(),0);
  await incoming(page,verification);
  await panel.waitFor();
  assert.equal(server.verified,undefined);
  assert(!(await page.content()).includes('token_hash='));
  await submit(panel);
  await panel.locator('h1').filter({hasText:'Email confirmed'}).waitFor();
  assert.equal(server.verified,1);
  await panel.locator('[data-link-close]').click();
  await signedOut();
  await incoming(page,recovery);
  await submit(panel);
  await panel.locator('[name=password]').fill(password);
  assert((await panel.textContent()).includes(email));
  await panel.locator('[name=confirm]').fill(password+'x');
  await submit(panel);
  await panel.locator('[role=alert]').filter({hasText:'match'}).waitFor();
  assert(!server.changed);
  await panel.locator('[name=confirm]').fill(password);
  await submit(panel);
  await panel.locator('h1').filter({hasText:'Password updated'}).waitFor();
  assert(server.changed);
  assert.equal(server.verified,2);
  assert.deepEqual(await links(),[]);
  assert(!await page.evaluate(()=>JSON.stringify(sessionStorage).includes('fake-recovery')||document.body.innerText.includes('fake-recovery')));
  await signedOut();
});
test('Expired reset is recoverable without exposing a token or changing the stored user',async t=>{
  const {page,server,signedOut}=await device(t);
  server.expired=true;
  await incoming(page,recovery);
  const panel=page.locator('#mb-email');
  await submit(panel);
  await panel.locator('[data-retry-link]').click();
  await page.locator('[data-form=phone-forgot]').waitFor();
  assert(!(await page.content()).includes('Private error'));
  assert(!server.changed);
  await signedOut();
});

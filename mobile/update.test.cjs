'use strict';

// Load the real APK web bundle, but intercept every asset, API call and browser
// handoff. No downloads, real sessions or live release notices are needed.
const {test,before,after} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');
const config = require('../config/production.json');
const installed = require('./package.json').version;
const [major,minor,patch] = installed.split('.').map(Number);
const next = [major,minor,Math.max(10,patch+1)].join('.');
const later = [major,minor+1,0].join('.');
const bundle = path.resolve(__dirname,'www');
const local = 'https://localhost';
const rpc = '/rest/v1/rpc/android_release_notice';
const start = Date.parse('2026-12-18T10:00:00Z');
const minute = 60000;
const types = {'.html':'text/html','.js':'application/javascript','.css':'text/css',
  '.png':'image/png','.woff2':'font/woff2','.svg':'image/svg+xml'};
const apk = version=>'https://mushavobudget.com/downloads/Mushavo-Budget-'+version+'.apk';
const github = version=>'https://github.com/dwtdhruvp246/mushavo-budget1/releases/download/v'+
  version+'/Mushavo-Budget-'+version+'.apk';
function release(version=next,mode='optional',url=apk(version)) {
  return {version,mode,url,message:'This update improves the sign-in screen.'};
}

let browser;
before(async ()=>{
  browser=await chromium.launch({executablePath:process.env.CHROME_BIN||'/usr/bin/chromium',
    args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND']});
});
after(()=>browser?.close());

async function phone(t,{notice=null,status=200,staff=false}={}) {
  const context=await browser.newContext({viewport:{width:360,height:780},deviceScaleFactor:2,
    isMobile:true,hasTouch:true,locale:'en-US',timezoneId:'Africa/Johannesburg',serviceWorkers:'block'});
  const state={notice,status,calls:0,errors:[]};
  t.after(async ()=>{
    await context.close();
    assert.deepEqual(state.errors,[]);
  });
  await context.addInitScript(()=>{
    window.fixture={listeners:{},links:[],minimized:false};
    const originalFetch=window.fetch;
    window.fetch=function(input,options){
      const url=typeof input==='string'?input:input.url;
      if(url?.endsWith('/rpc/android_release_notice')) {
        const request=new Request(input,options);
        fixture.policy={credentials:request.credentials,redirect:request.redirect};
      }
      return originalFetch.call(this,input,options);
    };
    window.Capacitor={isNativePlatform:()=>true,Plugins:{
      App:{
        addListener:async (name,fn)=>{(fixture.listeners[name]??=[]).push(fn);},
        minimizeApp:async ()=>{fixture.minimized=true;}
      },
      Filesystem:{readdir:async ()=>({files:[]})},
      Browser:{open:async ({url})=>{fixture.links.push(url);}}
    }};
    if(location.pathname==='/admin.html') sessionStorage.setItem('mb.session',JSON.stringify({
      user:{id:'demo-staff',email:'operator@example.invalid',user_metadata:{full_name:'Demo Operator'}},
      appAccess:{staff_role:'Finance',customer:false},access_token:'fixture-staff',
      refresh_token:'fixture-refresh',expires_at:4102444800
    }));
  });
  await context.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url()),endpoint=url.pathname;
    if(url.origin===local) {
      const file=path.resolve(bundle,endpoint==='/'?'index.html':endpoint.slice(1));
      if(file.startsWith(bundle+path.sep)&&fs.existsSync(file)&&fs.statSync(file).isFile())
        return route.fulfill({path:file,contentType:types[path.extname(file)]||'application/octet-stream'});
    }
    function reject(reason) {
      state.errors.push(reason+' '+endpoint);
      return route.abort('blockedbyclient');
    }
    if(url.origin!==config.url)return reject('Unexpected request');
    const headers={'Access-Control-Allow-Origin':local,'Access-Control-Allow-Methods':'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers':'authorization, apikey, content-type, prefer, cache-control, pragma'};
    if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
    const send=(value,status=200)=>route.fulfill({status,headers,contentType:'application/json',body:JSON.stringify(value)});
    const sent=await req.allHeaders();
    if(endpoint===rpc) {
      if(req.method()!=='POST'||url.search||req.postData()!=='{}'||sent.apikey!==config.key||
          sent.authorization||sent.cookie)return reject('Release check must be public and anonymous');
      state.calls++;
      if(state.status===0)return route.abort('failed');
      if(state.status===204)return route.fulfill({status:204,headers});
      if(state.status===302)return route.fulfill({status:302,headers:{...headers,Location:local+'/unexpected-redirect'}});
      return send(state.notice,state.status);
    }
    if(!staff||sent.authorization!=='Bearer fixture-staff')return reject('Unexpected authenticated call');
    const base={role:'Finance',customer:false};
    if(endpoint==='/rest/v1/rpc/app_access')return send({customer:false,staff_role:base.role,staff_mfa_required:false});
    if(endpoint==='/rest/v1/rpc/staff_notifications')return send({...base,items:[],total:0,unread:0,preferences:null});
    if(endpoint==='/rest/v1/rpc/staff_navigation'&&req.postDataJSON().p_tab==='Dashboard')
      return send({...base,overview:{now:new Date(start).toISOString(),workspaces:null,
        services:[{key:'invoices',count:1,buckets:[],recent:[]}]}});
    return reject('Unexpected staff operation');
  });
  const page=await context.newPage();
  page.setDefaultTimeout(8500);
  page.on('pageerror',e=>state.errors.push(e.message));
  const at=minutes=>page.clock.setFixedTime(new Date(start+minutes*minute));
  await at(0);
  await page.goto(local+(staff?'/admin.html':'/'));
  await page.locator(staff?'[data-staff-chart]':'#mobile-login').waitFor();
  const check=()=>page.evaluate(async ()=>{await window.androidUpdates.check();});
  return {page,state,at,check,dialog:page.locator('#android-update[open]')};
}

async function capture(page,name) {
  const dir=process.env.MOBILE_SCREENSHOTS;
  if(!dir)return;
  fs.mkdirSync(dir,{recursive:true});
  await page.evaluate(()=>document.fonts.ready.then(()=>true));
  await page.screenshot({path:path.join(dir,name+'.png'),animations:'disabled',caret:'hide'});
}

test('failed startup, withdrawn, current, older and unsafe releases leave sign-in available',async t=>{
  const {page,state,check,dialog}=await phone(t,{notice:release(next,'required'),status:503});
  await check();
  assert.equal(await dialog.count(),0);
  assert.deepEqual(await page.evaluate(()=>fixture.policy),{credentials:'omit',redirect:'error'});
  state.status=302;
  await check();
  assert.equal(await dialog.count(),0);
  state.status=200;
  for(const value of [null,release(installed),release('0.99.99'),release(next,'off'),
    release('01.3.99'),release('1.3.10000'),release('2.0.0-beta'),release('2.0'),release('2.0.0\n'),
    {...release(),message:''},{...release(),message:'x'.repeat(401)},
    ...[apk(next).replace('https:','http:'),apk(next).replace('.com/','.com.invalid/'),
      apk(next).replace('.com/','.com@redirect.invalid/'),apk(next)+'?next=https://redirect.invalid',
      apk(next)+'#download',apk(later),github(next).replace('mushavo-budget1','other'),
      github(next).replace('/v'+next+'/', '/v'+later+'/')].map(url=>release(next,'required',url))]) {
    state.notice=value;
    await check();
    assert.equal(await dialog.count(),0,JSON.stringify(value));
  }
  assert.deepEqual(await page.evaluate(()=>fixture.links),[]);
  const before=state.calls;
  state.notice=release();
  await page.evaluate(()=>Promise.all(Array.from({length:5},()=>window.androidUpdates.check())));
  await dialog.waitFor();
  assert.equal(state.calls,before+1);
  assert.equal(await dialog.count(),1);
  state.notice=null;
  await check();
  assert.equal(await dialog.count(),0);
  await page.locator('#email').fill('demo@example.invalid');
});

test('optional update pauses through page changes and returns on the next app launch',async t=>{
  const notice=release();
  const {page,state,dialog,check}=await phone(t,{notice});
  await dialog.waitFor();
  assert.equal(await dialog.getAttribute('data-mode'),'optional');
  assert.equal(await dialog.locator('#android-update-title').textContent(),'Update available');
  assert.equal(await dialog.locator('#android-update-message').textContent(),notice.message);
  assert((await dialog.innerText()).includes(next));
  assert.equal(await dialog.locator('[data-update-retry]').isVisible(),false);
  await capture(page,'07-update-optional');
  await dialog.locator('[data-update-later]').click();
  await dialog.waitFor({state:'hidden'});
  await check();
  assert.equal(await dialog.count(),0);
  await page.goto(local+'/app.html');
  await check();
  assert.equal(await dialog.count(),0);
  const cold=await page.context().newPage();
  cold.setDefaultTimeout(8500);
  cold.on('pageerror',e=>state.errors.push(e.message));
  await page.close();
  await cold.goto(local);
  const prompt=cold.locator('#android-update[open]');
  await prompt.waitFor();
  assert.deepEqual(await prompt.getByRole('button').allTextContents(),['Update now','Remind me later']);
  await prompt.locator('[data-update-now]').click();
  assert.deepEqual(await cold.evaluate(()=>fixture.links),[notice.url]);
  state.notice=null;
  await cold.evaluate(()=>window.androidUpdates.check());
  assert.equal(await prompt.count(),0);
});

test('optional dismissal applies only to that version and cannot silence a required update',async t=>{
  const {page,state,dialog,check}=await phone(t,{notice:release()});
  await dialog.waitFor();
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'hidden'});
  await check();
  assert.equal(await dialog.count(),0);
  state.notice={...release(later),message:'New <b>budget</b> tools & fixes'};
  await check();
  await dialog.waitFor();
  assert.equal(await dialog.locator('#android-update-message').textContent(),state.notice.message);
  await page.evaluate(()=>fixture.listeners.backButton.forEach(fn=>fn({canGoBack:false})));
  await dialog.waitFor({state:'hidden'});
  await check();
  assert.equal(await dialog.count(),0);
  state.notice=release(later,'required');
  await check();
  await dialog.waitFor();
  assert.equal(await dialog.getAttribute('data-mode'),'required');
  assert.equal(await page.evaluate(()=>fixture.minimized),false);
});

test('staff must update until withdrawal, Back and Escape cannot dismiss or leave the dashboard',async t=>{
  const notice=release(next,'required',github(next));
  const {page,state,dialog,check}=await phone(t,{notice,staff:true});
  await dialog.waitFor();
  assert.equal(await dialog.locator('#android-update-title').textContent(),'Update required');
  assert.equal(await dialog.locator('[data-update-later]').isVisible(),false);
  assert.equal(await dialog.evaluate(el=>el.matches(':modal')),true);
  assert.deepEqual(await dialog.getByRole('button').allTextContents(),['Update now']);
  assert.equal(await dialog.locator('[data-update-retry]').count(),0);
  await capture(page,'08-update-required');
  await page.keyboard.press('Escape');
  await page.evaluate(()=>fixture.listeners.backButton.forEach(fn=>fn({canGoBack:false})));
  assert.equal(await page.evaluate(()=>fixture.minimized),false);
  assert.equal(await dialog.count(),1);
  await dialog.locator('[data-update-now]').click();
  assert.deepEqual(await page.evaluate(()=>fixture.links),[notice.url]);
  state.status=0;
  await check();
  assert.equal(await dialog.count(),1);
  state.status=204;
  state.notice=null;
  await page.evaluate(()=>{
    for(const fn of fixture.listeners.appStateChange)fn({isActive:false});
    for(const fn of fixture.listeners.appStateChange)fn({isActive:true});
  });
  await dialog.waitFor({state:'hidden'});
  assert.equal(await page.locator('.staff-role').textContent(),'Finance');
  assert.deepEqual(await page.locator('#staff-sections a span').allTextContents(),['Dashboard','Finance']);
});

test('the requirement protects unsaved drafts, survives an outage and clears after withdrawal',async t=>{
  const {page,state,check,dialog,at}=await phone(t);
  await check();
  await page.locator('#email').fill('draft@example.invalid');
  state.notice=release(next,'required');
  await check();
  assert.equal(await dialog.count(),0);
  assert.equal(await page.locator('#email').inputValue(),'draft@example.invalid');
  await page.evaluate(()=>{
    document.querySelector('#dialog').showModal();
    document.querySelector('#mobile-login').reset();
  });
  await check();
  assert.equal(await dialog.count(),0);
  await page.evaluate(()=>document.querySelector('#dialog').close());
  await dialog.waitFor();
  state.status=503;
  await at(29);
  await check();
  assert.equal(await dialog.count(),1);
  await at(24*60);
  await check();
  assert.equal(await dialog.count(),1);
  await page.reload();
  await check();
  assert.deepEqual(await dialog.getByRole('button').allTextContents(),['Update now']);
  state.status=200;
  state.notice=release(next,'required','https://untrusted.invalid/not-an-apk');
  await check();
  assert.deepEqual(await dialog.getByRole('button').allTextContents(),['Update now']);
  await dialog.locator('[data-update-now]').click();
  assert.deepEqual(await page.evaluate(()=>fixture.links),[apk(next)]);
  state.notice=null;
  await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await dialog.waitFor({state:'hidden'});
  state.status=503;
  await page.reload();
  await check();
  assert.equal(await dialog.count(),0);
});

test('a required update survives a cold start, then a change to optional restores Later',async t=>{
  const {page,state,dialog}=await phone(t,{notice:release(next,'required')});
  await dialog.waitFor();
  state.status=0;
  const cold=await page.context().newPage();
  cold.setDefaultTimeout(8500);
  cold.on('pageerror',e=>state.errors.push(e.message));
  await page.close();
  await cold.goto(local);
  const prompt=cold.locator('#android-update[open]');
  await prompt.waitFor();
  const check=()=>cold.evaluate(()=>window.androidUpdates.check());
  await check();
  assert.deepEqual(await prompt.getByRole('button').allTextContents(),['Update now']);
  state.status=200;
  state.notice=release(next,'optional');
  await check();
  assert.deepEqual(await prompt.getByRole('button').allTextContents(),['Update now','Remind me later']);
  await prompt.locator('[data-update-later]').click();
  state.status=0;
  await cold.reload();
  await check();
  assert.equal(await prompt.count(),0);
});

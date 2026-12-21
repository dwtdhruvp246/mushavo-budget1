'use strict';
// Simulate only native calls and the isolated API. The login, menu, notification
// settings and route handling all come from the packaged Android application.
const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const path=require('node:path'),fs=require('node:fs');
const bundle=path.resolve(__dirname,'www');
const origin='https://localhost',api=require('../config/production.json').url;
const person='11000000-0000-4000-8000-000000000001';
const place='11000000-0000-4000-8000-000000000002';
const device='11000000-0000-4000-8000-000000000003';
let browser;
before(async()=>{browser=await chromium.launch({executablePath:process.env.CHROME_BIN||'/usr/bin/chromium',
  args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND']});});
after(()=>browser?.close());

async function install(t,opts={}) {
  const context=await browser.newContext({viewport:{width:320,height:680},isMobile:true,hasTouch:true,
    timezoneId:'Africa/Johannesburg',serviceWorkers:'block'});
  const state={errors:[],requests:[],disabled:0,enabled:0,asked:false,role:opts.role};
  const access={customer:!opts.role,staff_role:opts.role||null,staff_mfa_required:false};
  const session={user:{id:person,email:'push@example.invalid'},appAccess:access,
    access_token:'test-bearer',refresh_token:'test-refresh',expires_at:4102444800};
  t.after(async()=>{await context.close();assert.deepEqual(state.errors,[]);});
  await context.exposeFunction('nativeChange',k=>{state[k]++;});
  await context.addInitScript(({session,device,opts})=>{
    if (location.origin!=='https://localhost') return;
    // Signing out clears all session storage and lands on /app.html. Do not
    // inject a second fictional sign-in into that clean document.
    if (location.pathname===(opts.role?'/admin.html':'/')) sessionStorage.setItem('mb.session',JSON.stringify(session));
    const listeners={};
    const n=window.handset={device,bound:!!(opts.enabled||opts.other),enabled:!!opts.enabled,
      asked:!!opts.enabled,permission:opts.enabled?'granted':'prompt',listeners,tap:opts.tap};
    window.Capacitor={isNativePlatform:()=>true,Plugins:{
      App:{addListener:async(k,fn)=>{listeners[k]=fn;}},
      Browser:{open:async()=>{}},Filesystem:{readdir:async()=>({files:[]})},
      MushavoPush:{
        addListener:async(k,fn)=>{listeners[k]=fn;},
        status:async()=>({...n}),
        decline:async()=>{n.asked=true;},
        disable:async()=>{n.bound=n.enabled=false;await window.nativeChange('disabled');return {device};},
        enable:async({userId})=>{
          if(userId!==session.user.id) throw Error();
          await window.nativeChange('enabled');
          n.asked=true;
          if(opts.deny){n.permission='denied';throw Error();}
          n.enabled=n.bound=true;
          n.permission='granted';
          return {device,token:'fictional-phone-registration-only'};
        },
        takeTap:async()=>{const event=n.tap;n.tap=null;return event||{};},
        openSettings:async()=>{n.settingsOpened=true;}
      }
    }};
  },{session,device,opts});
  await context.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url()),p=url.pathname;
    function reject(){state.errors.push(p);return route.abort('blockedbyclient');}
    if(url.origin===origin) {
      const file=path.resolve(bundle,p.includes('.')?p.slice(1):'index.html');
      if(!file.startsWith(bundle+path.sep)||!fs.statSync(file,{throwIfNoEntry:false})?.isFile())return reject();
      return route.fulfill({path:file});
    }
    if(url.origin!==api)return reject();
    const headers={'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Methods':'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers':'authorization, apikey, content-type, prefer, cache-control, pragma',
      'Access-Control-Expose-Headers':'Content-Range'};
    if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
    const send=(value,status=200)=>route.fulfill({headers,status,body:JSON.stringify(value),contentType:'application/json'});
    if(p==='/rest/v1/rpc/android_release_notice')return send(null);
    if((await req.allHeaders()).authorization!=='Bearer test-bearer')return reject();
    if(p==='/rest/v1/rpc/app_access')return send(access);
    if(p==='/auth/v1/logout')return send({});
    if(p==='/rest/v1/rpc/android_push_device'){
      const body=req.postDataJSON();
      state.requests.push(body);
      if(body.p_device!==device || !['remove','get'].includes(body.p_action) && body.p_token!=='fictional-phone-registration-only')return reject();
      if(opts.fail)return send({message:'unavailable'},503);
      if(body.p_action==='save')state.prefs=body.p_prefs;
      return send({registered:body.p_action!=='remove',prefs:state.prefs});
    }
    if(opts.role) {
      if(p==='/rest/v1/rpc/staff_navigation')return send({role:opts.role,customer:false,
        overview:{now:new Date().toISOString(),workspaces:null,services:[{key:'invoices',count:0,buckets:[],recent:[]}]}});
      if(p==='/rest/v1/rpc/staff_notifications')return send({role:opts.role,unread:0,items:[],total:0});
      if(p==='/rest/v1/rpc/staff_invoice_detail'&&opts.role==='Finance'){
        state.invoice=req.postDataJSON().p_id;
        return send({message:'Review complete'},404);
      }
      return reject();
    }
    if(p==='/rest/v1/workspaces')return send([{id:place,name:'Test home',kind:'Personal',currency:'USD',plan:'Free',owner_id:person}]);
    if(p==='/rest/v1/rpc/record_workspace_visit')return send(null);
    if(p==='/rest/v1/rpc/family_notifications'||p==='/rest/v1/rpc/free_payment_states')return send([]);
    if(p==='/rest/v1/rpc/invitation_mailbox_verified')return send(true);
    if(p==='/rest/v1/bills'||p==='/rest/v1/payments'||p==='/rest/v1/tickets') {headers['Content-Range']='*/0';return send([]);}
    return reject();
  });
  const page=await context.newPage();
  page.setDefaultTimeout(7000);
  page.on('pageerror',e=>state.errors.push(e.message));
  await page.goto(origin+(opts.role?'/admin.html':'/'));
  const panel=page.locator('#mb-push[open]');
  const menu=async()=>{
    await page.locator(opts.role?'.staff-menu-toggle':'[data-workspace-menu]').click();
    await page.locator(opts.role?'#staff-sections [data-phone-push]':'#workspace-navigation [data-phone-push]').click();
  };
  return {page,state,menu,panel,submit:panel.locator('[type=submit]')};
}

test('Phone alerts require consent, preserve opt-outs and unlink before sign-out',async t=>{
  const {page,state,panel,submit,menu}=await install(t);
  await panel.waitFor();
  assert.equal(state.enabled,0);
  assert.equal(state.requests.length,0);
  assert.equal(await panel.locator('[name=announcements]').isChecked(),false);
  assert.equal(await panel.locator('[name=admin]').count(),0);
  assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await panel.locator('[name=payments]').click();
  await submit.click();
  await panel.waitFor({state:'hidden'});
  assert.deepEqual(state.requests.map(r=>r.p_action),['save']);
  assert.equal(state.requests[0].p_zone,'Africa/Johannesburg');
  assert.equal(state.prefs.payments,false);
  assert.equal(state.prefs.announcements,false);
  assert.equal(state.prefs.enabled,true);
  assert.equal(await page.evaluate(()=>JSON.stringify(sessionStorage).includes('fictional-phone-registration-only')),false);
  await menu();
  await panel.waitFor();
  assert.equal(await panel.locator('[name=payments]').isChecked(),false);
  await panel.locator('[data-later]').click();
  await page.locator('[data-workspace-menu]').click();
  await page.locator('#workspace-navigation [data-signout]').click();
  await page.locator('#mobile-login').waitFor();
  assert.equal(state.disabled,1);
  assert.equal(state.requests.at(-1).p_action,'remove');
});
test('A different account cannot inherit another user’s opt-in, and declining does not fetch a token',async t=>{
  const {page,state,panel,menu}=await install(t,{other:true});
  await panel.locator('[data-later]').click();
  assert.equal(state.disabled,1);
  assert.equal(state.enabled,0);
  assert.equal(await page.evaluate(()=>handset.asked),true);
  await menu();
  assert.equal(await panel.locator('[name=enabled]').isChecked(),false);
  assert.equal(state.requests.length,0);
});
test('Android permission denial offers system settings and never registers a device',async t=>{
  const {page,state,panel,submit}=await install(t,{deny:true});
  await submit.click();
  await panel.locator('[data-system]').click();
  assert.equal(await page.evaluate(()=>handset.settingsOpened),true);
  assert.equal(state.requests.length,0);
});
test('Failed consent save disconnects the incomplete binding',async t=>{
  const {state,panel,submit}=await install(t,{fail:true});
  await submit.click();
  await panel.getByText(/Could not confirm/).waitFor();
  assert.equal(state.disabled,1);
  assert.equal(state.requests.at(-1).p_action,'remove');
});
test('Finance can set alerts without Super Admin settings and taps recheck invoice access',async t=>{
  const {page,state,panel,submit,menu}=await install(t,{role:'Finance'});
  assert.equal(await panel.locator('[name=admin]').isChecked(),true);
  assert.equal(await panel.locator('[name=bills]').count(),0);
  await submit.click();
  await panel.waitFor({state:'hidden'});
  await menu();
  await panel.locator('[data-later]').click();
  await page.evaluate(reference=>{handset.tap={kind:'admin',route:'staff_review',reference};handset.listeners.pushTap();},place);
  await page.getByText('Review complete').waitFor();
  assert.equal(state.invoice,place);
});
test('Cold start syncs a consenting phone and opens an invitation without storing credentials in the page',async t=>{
  const {page,state}=await install(t,{enabled:true,tap:{kind:'invitations',route:'invitation',reference:''}});
  await page.getByText('No workspace invitations').waitFor();
  assert.equal(state.requests[0]?.p_action,'sync');
});

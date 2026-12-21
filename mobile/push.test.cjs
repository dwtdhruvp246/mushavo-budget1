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
const testId='11000000-0000-4000-8000-000000000004';
const paymentId='11000000-0000-4000-8000-000000000005';
const announcementId='11000000-0000-4000-8000-000000000006';
const grantId='11000000-0000-4000-8000-000000000007';
const receiptId='11000000-0000-4000-8000-000000000008';
const choices={enabled:true,bills:true,payments:true,subscription:true,grants:false,support:true,
  invitations:true,updates:false,admin:true,announcements:false};
let browser;
before(async()=>{browser=await chromium.launch({executablePath:process.env.CHROME_BIN||'/usr/bin/chromium',
  args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND']});});
after(()=>browser?.close());

async function install(t,opts={}) {
  const context=await browser.newContext({viewport:{width:320,height:680},isMobile:true,hasTouch:true,
    timezoneId:'Africa/Johannesburg',serviceWorkers:'block'});
  const state={errors:[],requests:[],tests:[],inbox:[],disabled:0,enabled:0,asked:false,role:opts.role,
    testState:'none',prefs:opts.enabled?{...choices}:null,saved:opts.saved||null,permission:opts.permission||
      (opts.enabled||opts.saved?'granted':'prompt')};
  const access={customer:!opts.role,staff_role:opts.role||null,staff_mfa_required:false};
  const session={user:{id:person,email:'push@example.invalid'},appAccess:access,
    access_token:'test-bearer',refresh_token:'test-refresh',expires_at:4102444800};
  t.after(async()=>{await context.close();assert.deepEqual(state.errors,[]);});
  await context.exposeFunction('nativeChange',k=>{state[k]++;});
  await context.exposeFunction('readChoices',userId=>({saved:userId===person?state.saved:null,permission:state.permission}));
  await context.exposeFunction('writeChoices',prefs=>{state.saved=prefs;});
  await context.exposeFunction('grantPermission',()=>{state.permission='granted';});
  await context.addInitScript(({session,device,opts})=>{
    if (location.origin!=='https://localhost') return;
    // Signing out clears all session storage and lands on /app.html. Do not
    // inject a second fictional sign-in into that clean document.
    if (location.pathname===(opts.role?'/admin.html':'/')) sessionStorage.setItem('mb.session',JSON.stringify(session));
    const listeners={};
    const n=window.handset={device,bound:!!(opts.enabled||opts.other),enabled:!!opts.enabled,
      asked:!!(opts.enabled||opts.saved||opts.asked),permission:null,listeners,tap:opts.tap};
    window.Capacitor={isNativePlatform:()=>true,Plugins:{
      App:{addListener:async(k,fn)=>{listeners[k]=fn;}},
      Browser:{open:async()=>{}},Filesystem:{readdir:async()=>({files:[]})},
      MushavoPush:{
        addListener:async(k,fn)=>{listeners[k]=fn;},
        status:async({userId})=>{
          const saved=await window.readChoices(userId);
          return {...n,...saved,permission:n.permission||saved.permission};
        },
        remember:async({userId,device:id,prefs})=>{
          if(!n.enabled || id!==device || userId!==session.user.id) throw Error();
          await window.writeChoices(prefs);
          n.remembered=true;
        },
        decline:async()=>{n.asked=true;},
        disable:async({forget=false}={})=>{
          n.bound=n.enabled=false;
          if(forget){n.asked=true;await window.writeChoices(null);}
          await window.nativeChange('disabled');return {device};
        },
        enable:async({userId,interactive=false})=>{
          if(userId!==session.user.id) throw Error();
          await window.nativeChange('enabled');
          n.asked=true;
          if (!interactive && (await window.readChoices(userId)).permission!=='granted') throw Error();
          if(opts.deny){n.permission='denied';throw Error();}
          await window.grantPermission();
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
    if(p==='/rest/v1/rpc/policy_acceptance_status') return send({user_id:person,
      terms_version:'2026-12-21.2',privacy_version:'2026-12-21.3',accepted_at:'2026-12-21T12:00:00Z'});
    if(p==='/rest/v1/rpc/app_access')return send(access);
    if(p==='/auth/v1/logout')return send({});
    if(p==='/rest/v1/rpc/android_push_test') {
      const body=req.postDataJSON();
      if(Object.keys(body).sort().join()!=='p_device,p_send' || body.p_device!==device ||
        typeof body.p_send!=='boolean') return reject();
      state.tests.push(body);
      if (body.p_send) state.testState=opts.testResult||'waiting';
      return send({state:state.testState,id:state.testState==='none'?null:testId});
    }
    if(p==='/rest/v1/rpc/android_inbox') {
      const body=req.postDataJSON();
      state.inbox.push(body);
      const items=[
        {id:paymentId,kind:'payments',status:'Approved',amount:'10.00',currency:'USD',
          title:'Payment approved',body:'Your payment was approved.',receipt:receiptId},
        {id:announcementId,kind:'announcements',title:'A new feature',body:'Sample announcement body.'}
      ];
      return send({items:items.filter(item=>body.p_id===null || body.p_id===item.id),has_more:false});
    }
    if(p==='/rest/v1/prices' && req.method()==='GET' && url.searchParams.get('active')==='eq.true') {
      headers['Content-Range']='*/0';
      return send([]);
    }
    if(p==='/rest/v1/rpc/billing_summary') {
      if (req.postDataJSON().p_workspace!==place) return reject();
      state.planOpened=true;
      return send({role:'Owner',status:'Active',plan:'Personal',catalog:[],cycle:'Monthly',started_at:'2026-10-01',paid_through:'2099-01-01'});
    }
    if(p==='/rest/v1/rpc/android_push_device'){
      const body=req.postDataJSON();
      state.requests.push(body);
      if(body.p_device!==device || !['remove','get'].includes(body.p_action) && body.p_token!=='fictional-phone-registration-only')return reject();
      if(opts.fail)return send({message:'unavailable'},503);
      if(opts.unregistered && body.p_action==='get')return send({registered:false,prefs:{enabled:false}});
      if(body.p_action==='save')state.prefs=body.p_prefs;
      if(body.p_action==='remove')state.prefs=null;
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
  assert.equal(await panel.locator('[name=grants]').isChecked(),false);
  assert.equal(await panel.locator('[data-push-test]').count(),0);
  assert.equal(await panel.locator('[name=admin]').count(),0);
  assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await panel.locator('[name=payments]').click();
  await submit.click();
  await panel.waitFor({state:'hidden'});
  assert.deepEqual(state.requests.map(r=>r.p_action),['save']);
  assert.equal(state.requests[0].p_zone,'Africa/Johannesburg');
  assert.equal(state.prefs.payments,false);
  assert.equal(state.prefs.announcements,false);
  assert.equal(state.prefs.grants,false);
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
  assert.equal(state.prefs,null);
  assert.deepEqual(state.saved,state.requests[0].p_prefs);
  await page.goto(origin+'/');
  await menu();
  await panel.getByText('Registered on this phone').waitFor();
  assert.equal(await panel.locator('[name=payments]').isChecked(),false);
  assert.equal(await panel.locator('[name=announcements]').isChecked(),false);
  assert.deepEqual(state.requests.filter(r=>r.p_action==='save').map(r=>r.p_prefs),[state.saved,state.saved]);
  await panel.locator('[name=enabled]').click();
  await submit.click();
  await panel.waitFor({state:'hidden'});
  assert.equal(state.saved,null);
  await page.evaluate(()=>androidPush.resume());
  await menu();
  await panel.getByText('Off on this phone').waitFor();
  assert.equal(state.enabled,2,'Turning off must not restore the registration');
});
test('Upgrade backs up only confirmed choices on this installation',async t=>{
  const {state,menu,panel}=await install(t,{enabled:true});
  await menu();
  await panel.getByText('Registered on this phone').waitFor();
  assert.deepEqual(state.saved,choices);
  assert.equal(state.requests.filter(r=>r.p_action==='save').length,0);
});
test('Staff sign-in restores explicit choices but blocked or malformed choices never activate',async t=>{
  const staff=await install(t,{role:'Finance',saved:choices});
  await staff.menu();
  await staff.panel.getByText('Registered on this phone').waitFor();
  assert.deepEqual(staff.state.requests[0].p_prefs,choices);
  for (const opts of [{saved:choices,permission:'denied'},{saved:{...choices,announcements:'true'}}]) {
    const {state,menu,panel}=await install(t,opts);
    await menu();
    await panel.waitFor();
    assert.equal(state.enabled,0);
    assert.equal(state.requests.length,0);
  }
});
test('A different account cannot inherit another user’s opt-in, and declining does not fetch a token',async t=>{
  const {page,state,panel,menu}=await install(t,{other:true});
  await panel.locator('[data-later]').click();
  assert.equal(state.disabled,1);
  assert.equal(state.enabled,0);
  assert.equal(await page.evaluate(()=>handset.asked),true);
  await menu();
  assert.equal(await panel.locator('[name=enabled]').isChecked(),false);
  assert.equal(await panel.locator('[data-push-test]').count(),0);
  assert.equal(state.tests.length,0);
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
  assert.equal(await panel.locator('[name=grants]').count(),0);
  await submit.click();
  await panel.waitFor({state:'hidden'});
  await menu();
  await panel.locator('[data-later]').click();
  await page.evaluate(tap=>{handset.tap=tap;handset.listeners.pushTap();},
    {id:paymentId,kind:'admin',route:'staff_review',reference:place});
  await page.getByText('Review complete').waitFor();
  assert.equal(state.invoice,place);
});
test('Cold start syncs a consenting phone and opens an invitation without storing credentials in the page',async t=>{
  const {page,state}=await install(t,{enabled:true,tap:{id:grantId,kind:'invitations',route:'invitation',reference:''}});
  await page.getByText('No workspace invitations').waitFor();
  // Opening the invitation and the native binding refresh run independently.
  await page.waitForFunction(()=>handset.remembered===true);
  assert.equal(state.requests[0]?.p_action,'sync');
});
test('Private tests require an explicit send, and provider acceptance alone is not shown as delivery',async t=>{
  const {page,state,panel,menu}=await install(t,{enabled:true});
  await menu();
  await panel.getByText('Registered on this phone').waitFor();
  await panel.getByText('Only this phone will receive the test.').waitFor();
  assert.deepEqual(state.tests,[{p_device:device,p_send:false}]);
  assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  assert.equal(await panel.locator('[name=updates]').isChecked(),false);
  const send=panel.locator('[data-push-test]');
  await send.click();
  await panel.getByText(/Test queued/).waitFor();
  assert.equal(await send.isDisabled(),true);
  state.testState='accepted';
  await page.evaluate(id=>{handset.lastTest=id;},paymentId);
  await panel.locator('[data-check-test]').click();
  await panel.getByText(/Firebase accepted/).waitFor();
  assert.equal(await panel.locator('[data-result=shown]').count(),0,'A previous test cannot confirm this one');
  await page.evaluate(id=>{
    handset.lastTest=id;
    handset.tap={kind:'updates',route:'test',reference:'',id};
    handset.listeners.pushTap();
  },testId);
  await panel.getByText('Test notification shown on this phone.').waitFor();
  assert.equal(state.tests.filter(r=>r.p_send).length,1);
  assert.equal(state.requests.filter(r=>r.p_action==='save').length,0);
  assert.equal(await panel.locator('[name=announcements]').isChecked(),false);
  assert.equal(await page.evaluate(()=>document.body.innerText.includes(handset.device)),false);
});
test('A missing device binding or changed Android permission blocks a test',async t=>{
  const missing=await install(t,{enabled:true,unregistered:true});
  await missing.menu();
  await missing.panel.getByText('Off on this phone').waitFor();
  assert.equal(await missing.panel.locator('[data-push-test]').count(),0);
  assert.equal(missing.state.tests.length,0);
  const {page,panel,state,menu}=await install(t,{enabled:true});
  await menu();
  await panel.getByText('Only this phone will receive the test.').waitFor();
  await page.evaluate(()=>{handset.permission='denied';});
  await panel.locator('[data-push-test]').click();
  await panel.getByText('Registration needs attention').waitFor();
  assert.equal(state.tests.some(row=>row.p_send),false);
});
test('A display event confirms only the current private test without an extra network request',async t=>{
  const {page,panel,state,menu}=await install(t,{enabled:true});
  await menu();
  await panel.getByText('Only this phone will receive the test.').waitFor();
  await panel.locator('[data-push-test]').click();
  await panel.getByText(/Test queued/).waitFor();
  await page.evaluate(id=>{handset.lastTest=id;handset.listeners.pushTestShown();},testId);
  await panel.getByText('Test notification shown on this phone.').waitFor({timeout:2000});
  assert.deepEqual(state.tests.map(r=>r.p_send),[false,true]);
});
test('Subscription grants are separate from expiry reminders and open Plan and billing',async t=>{
  const {page,panel,state,menu,submit}=await install(t,{enabled:true});
  await menu();
  const grant=panel.locator('[name=grants]');
  assert.equal(await grant.isChecked(),false,'Missing older preference defaults to off');
  await grant.click();
  await panel.locator('[name=subscription]').click();
  await submit.click();
  await panel.waitFor({state:'hidden'});
  assert.equal(state.prefs.grants,true);
  assert.equal(state.prefs.subscription,false);
  await page.evaluate(tap=>{handset.tap=tap;handset.listeners.pushTap();},
    {id:grantId,kind:'subscription',route:'subscription_changed',reference:place});
  await page.getByRole('heading',{name:'Plan and billing',exact:true}).waitFor();
  assert.equal(state.planOpened,true);
});
test('Payment and announcement taps use their own inbox records, and settings link to the list',async t=>{
  const {page,panel,state,menu}=await install(t,{enabled:true});
  const inbox=page.locator('#mb-inbox[open]');
  await page.locator('[data-workspace-menu]').waitFor();
  for (const [id,kind,route,title] of [[paymentId,'payments','payment_approved','Payment approved'],
    [announcementId,'announcements','announcement','A new feature']]) {
    await page.evaluate(tap=>{handset.tap=tap;handset.listeners.pushTap();},{id,kind,route,reference:place});
    await inbox.getByRole('heading',{name:title,exact:true}).waitFor();
    assert.deepEqual(state.inbox.at(-1),{p_id:id,p_offset:0});
    await inbox.locator('[data-inbox-close]').click();
  }
  await menu();
  await panel.locator('[data-phone-inbox]').click();
  await inbox.getByText('A new feature').waitFor();
  assert.deepEqual(state.inbox.at(-1),{p_id:null,p_offset:0});
  assert.equal(await page.evaluate(()=>androidPush.back()),true);
  await inbox.waitFor({state:'hidden'});
  assert.equal(state.tests.some(row=>row.p_send),false);
});

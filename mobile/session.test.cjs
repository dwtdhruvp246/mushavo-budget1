'use strict';

// A new tab owns an empty sessionStorage just like a fresh WebView. Only the
// simulated native vault survives. All credentials are fictional and all
// requests, including unrecognised destinations, stop inside the test.
const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require('playwright');
const local='https://localhost';
const api=require('../config/production.json').url;
const bundle=path.resolve(__dirname,'www');
const user={id:'56000000-0000-4000-b000-000000000001',email:'reopen@example.invalid'};
const credential=n=>({userId:user.id,refreshToken:'fictional-refresh-for-a-remembered-session-only-token-'+n});
let browser;

before(async()=>{
  browser=await chromium.launch({executablePath:process.env.CHROME_BIN||'/usr/bin/chromium',
    args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND']});
});
after(()=>browser?.close());

async function install(t,{fresh=false,staff=false,expired=false,disabled=false,biometric=false}={}) {
  const context=await browser.newContext({viewport:{width:375,height:800},isMobile:true,hasTouch:true,serviceWorkers:'block'});
  const state={saved:fresh?{}:credential(0),reads:0,errors:[],passwords:0,refreshes:0,logouts:0,checks:0,workspaces:0};
  let serial=0,verified=false;
  const rotate=()=>({user,access_token:'fictional-access-'+(++serial),
    refresh_token:credential(serial).refreshToken,expires_at:4102444800});
  t.after(async()=>{await context.close();assert.deepEqual(state.errors,[]);});
  await context.exposeFunction('vaultRead',()=>{state.reads++;return state.saved;});
  await context.exposeFunction('vaultSave',value=>{
    // No stored password, access token, workspace details or remembered roles.
    if (value?.userId!==user.id || value?.refreshToken!==credential(serial).refreshToken ||
        Object.keys(value).length!==2) state.errors.push('Unexpected vault payload');
    state.saved=value;
  });
  await context.exposeFunction('vaultClear',()=>{
    if (state.clearFails) throw Error('Test sign-out failure');
    state.saved={};
    state.lock=false;
  });
  if (biometric) {
    state.lock=true;
    await context.exposeFunction('lockEnabled',()=>state.lock);
    await context.exposeFunction('needsUnlock',()=>state.lock && !state.unlocked);
    await context.exposeFunction('recordUnlock',()=>{state.unlocked=true;});
    await context.exposeFunction('lockChange',enabled=>{state.lock=enabled;});
  }
  await context.addInitScript(()=>{
    window.lifecycle={};
    window.openedLinks=[];
    window.firstBellUpdate=new Promise(resolve=>document.addEventListener('family-notifications-updated',()=>resolve(true),{once:true}));
    window.Capacitor={isNativePlatform:()=>true,Plugins:{
      App:{addListener:async(name,fn)=>{window.lifecycle[name]=fn;},minimizeApp:async()=>{}},
      ...(window.lockEnabled ? {MushavoBiometric:{
        screenshots:async({userId,enabled})=>{
          if(userId && enabled!==undefined)window.captureOwner=enabled?userId:null;
          window.capturing=!!userId && userId===window.captureOwner;
          return {enabled:window.capturing};
        },
        status:async()=>({enabled:await window.lockEnabled(),available:!window.noSensor}),
        access:async()=>{
          if (!await window.needsUnlock()) return;
          await new Promise(resolve=>{window.allowUnlock=async()=>{await window.recordUnlock();resolve();};});
        },
        configure:async({enabled})=>{
          if (!window.confirmChange) throw Error('Cancelled');
          await window.lockChange(enabled);
          return {enabled,available:true};
        }
      }} : {}),
      Filesystem:{readdir:async()=>({files:[]})}, Browser:{open:async({url})=>{window.openedLinks.push(url);}},
      MushavoSession:{read:()=>window.vaultRead(),save:value=>window.vaultSave(value),clear:()=>window.vaultClear()}
    }};
  });
  await context.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url()),p=url.pathname;
    function fail(reason) {
      state.errors.push(reason+' '+p);
      return route.abort('blockedbyclient');
    }
    if (url.origin===local) {
      const file=path.resolve(bundle,p.includes('.')?p.slice(1):'index.html');
      if (!file.startsWith(bundle+path.sep)||!fs.statSync(file,{throwIfNoEntry:false})?.isFile()) return fail('Unexpected asset');
      return route.fulfill({path:file});
    }
    if (url.origin!==api) return fail('Unexpected destination');
    const headers={'Access-Control-Allow-Origin':local,'Access-Control-Allow-Methods':'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers':'authorization, apikey, content-type, prefer, cache-control, pragma',
      'Access-Control-Expose-Headers':'Content-Range'};
    if (req.method()==='OPTIONS') return route.fulfill({status:204,headers});
    const send=(value,status=200)=>route.fulfill({status,headers,contentType:'application/json',body:JSON.stringify(value)});
    if (p==='/rest/v1/rpc/android_release_notice') return send(null);
    if (p==='/auth/v1/token' && req.method()==='POST') {
      const body=req.postDataJSON();
      if (url.search==='?grant_type=password') {
        if (!fresh || body.email!==user.email || body.password!=='fictional-password') return fail('Unexpected login');
        state.passwords++;
        return send(rotate());
      }
      if (url.search!=='?grant_type=refresh_token' || Object.keys(body).length!==1 ||
          body.refresh_token!==credential(serial).refreshToken) return fail('Unexpected or stale refresh');
      state.refreshes++;
      if (expired) return send({error_code:'refresh_token_not_found',message:'Invalid refresh token.'},400);
      return send(rotate());
    }
    const bearer=(await req.allHeaders()).authorization;
    if (p==='/rest/v1/rpc/app_access' && state.expiredAccess && bearer===state.expiredAccess)
      return send({message:'Test token expired'},401);
    if (!serial || bearer!=='Bearer fictional-access-'+serial) return fail('Invalid bearer');
    if (p==='/auth/v1/logout' && url.searchParams.get('scope')==='local') {state.logouts++;return send({});}
    if (p==='/rest/v1/rpc/app_access') {
      state.checks++;
      if (state.transient) return send({message:'Temporarily offline'},503);
      return send({customer:!disabled,staff_mfa_required:staff&&!verified,staff_role:staff&&verified?'Finance':null});
    }
    if (disabled) return fail('Account no longer authorised');
    if (staff) {
      if (!verified) {
        if (p==='/rest/v1/rpc/staff_navigation') return send({message:'Verify sign-in',details:'staff_mfa_required'},403);
        if (p==='/auth/v1/user') return send({factors:[{id:'test-factor',status:'verified',factor_type:'totp'}]});
        if (p==='/auth/v1/factors/test-factor/challenge') return send({id:'test-challenge'});
        if (p==='/auth/v1/factors/test-factor/verify' && req.postDataJSON().code==='123456') {
          verified=true;
          return send(rotate());
        }
        return fail('Read before staff verification');
      }
      if (p==='/rest/v1/rpc/staff_notifications') return send({role:'Finance',unread:0,items:[],total:0});
      if (p==='/rest/v1/rpc/staff_navigation') return send({role:'Finance',customer:true,
        overview:{now:new Date().toISOString(),workspaces:null,services:[{key:'invoices',count:0,buckets:[],recent:[]}]}});
      return fail('Unexpected staff operation');
    }
    if (p==='/rest/v1/workspaces') {
      state.workspaces++;
      return send([{id:'home',name:'Fictional home',kind:'Personal',currency:'USD',plan:'Free',owner_id:user.id}]);
    }
    if (p==='/rest/v1/rpc/policy_acceptance_status' || p==='/rest/v1/rpc/accept_policies') {
      const pair={user_id:user.id,terms_version:'2026-12-21.2',privacy_version:state.privacyVersion||'2026-12-21.3'};
      if(p.endsWith('/accept_policies')) {
        assert.deepEqual(req.postDataJSON(),{p_terms:pair.terms_version,p_privacy:pair.privacy_version});
        if (state.failSave) return send({message:'Temporarily unavailable'},503);
        if (state.replacement) {
          state.privacyVersion=state.replacement;
          state.replacement=null;
          return send({code:'22023',message:'Policy versions have changed'},400);
        }
        state.agreements=(state.agreements||0)+1;
        state.needsReview=false;
      }
      return send({...pair,accepted_at:state.needsReview?null:'2026-12-21T12:00:00Z'});
    }
    if (p==='/rest/v1/rpc/record_workspace_visit') return send(null);
    if (p==='/rest/v1/rpc/family_notifications' || p==='/rest/v1/rpc/free_payment_states') return send([]);
    if (p==='/rest/v1/bills' || p==='/rest/v1/payments') {headers['Content-Range']='*/0';return send([]);}
    return fail('Unexpected request');
  });
  let page;
  async function reopen(offline=false) {
    if (page) {
      assert.equal(await page.evaluate(()=>localStorage.length),0);
      await page.close();
    }
    state.unlocked=false;
    page=await context.newPage();
    page.setDefaultTimeout(9000);
    page.on('pageerror',e=>state.errors.push(e.message));
    if (offline) await context.setOffline(true);
    await page.goto(local+'/');
    return page;
  }
  return {state,reopen};
}

test('Customer stays signed in across two cold starts, rotates the token and can sign out permanently',async t=>{
  const {state,reopen}=await install(t,{fresh:true});
  let page=await reopen();
  await page.locator('#email').fill(user.email);
  await page.locator('#password').fill('fictional-password');
  await page.locator('#mobile-login [type=submit]').click();
  await page.locator('#command-center').waitFor();
  assert.deepEqual(state.saved,credential(1));
  for (let n=1;n<=2;n++) {
    const checks=state.checks;
    page=await reopen();
    await page.locator('#command-center').waitFor();
    assert(state.checks>checks);
    assert.equal(state.refreshes,n);
    assert.equal(state.passwords,1);
    assert.deepEqual(state.saved,credential(n+1));
  }
  await page.locator('[data-workspace-menu]:visible').first().click();
  await page.locator('#workspace-navigation [data-signout]').click();
  await page.locator('#mobile-login').waitFor();
  assert.equal(state.logouts,1);
  assert.deepEqual(state.saved,{});
  page=await reopen();
  await page.locator('#mobile-login').waitFor();
  assert.equal(state.refreshes,2);
  assert.equal(await page.evaluate(()=>sessionStorage.getItem('mb.session')),null);
});

test('Concurrent access expiry rotates once and the replacement survives restarting',async t=>{
  const {state,reopen}=await install(t);
  const page=await reopen();
  await page.locator('#command-center').waitFor();
  assert.deepEqual(state.saved,credential(1));
  // Wait for the independently scheduled initial bell read to finish on its
  // original credential before deliberately expiring it for the two requests.
  await page.waitForFunction(()=>window.firstBellUpdate);
  state.expiredAccess='Bearer fictional-access-1';
  await page.evaluate(async()=>{ await Promise.all([checkAccess(),checkAccess()]); });
  assert.equal(state.refreshes,2);
  await (await reopen()).locator('#command-center').waitFor();
  assert.deepEqual(state.saved,credential(3));
  assert.equal(state.passwords,0);
});

for (const reason of ['expired','disabled']) test('Saved sign-in is cleared when access is '+reason,async t=>{
  const {state,reopen}=await install(t,{[reason]:true});
  const page=await reopen();
  await page.locator('#mobile-login').waitFor();
  assert.deepEqual(state.saved,{});
  assert.equal(state.refreshes,1);
  assert.equal(state.workspaces,0);
  assert.equal(await page.evaluate(()=>sessionStorage.getItem('mb.session')),null);
  await (await reopen()).locator('#mobile-login').waitFor();
  assert.equal(state.refreshes,1);
});

test('Offline reopening preserves the credential and reconnect automatically restores the customer',async t=>{
  const {state,reopen}=await install(t);
  const page=await reopen(true);
  await page.locator('#connection:visible').waitFor();
  assert.equal(await page.locator('#command-center, #mobile-login').count(),0);
  assert.equal(state.refreshes,0);
  assert.deepEqual(state.saved,credential(0));
  await page.context().setOffline(false);
  await page.locator('#command-center').waitFor();
  assert.deepEqual(state.saved,credential(1));
  assert.equal(state.passwords,0);
  assert.equal(state.refreshes,1);
});

test('Remembered dual-role access still honours the staff challenge and persists its rotated token',async t=>{
  const {state,reopen}=await install(t,{staff:true});
  const page=await reopen();
  const gate=page.locator('[data-staff-code-gate] [data-staff-code]');
  await gate.waitFor();
  assert.equal(state.workspaces,0);
  assert.equal(await page.locator('#staff-sections, #command-center').count(),0);
  await gate.locator('input[name=code]').fill('123456');
  await gate.locator('[type=submit]').click();
  await page.locator('[data-staff-chart]').waitFor();
  assert.equal(await page.locator('.staff-role').textContent(),'Finance');
  assert.deepEqual(state.saved,credential(2));
  assert.equal(state.passwords,0);
});

test('A temporary outage during the account check keeps the new credential and retries without a password',async t=>{
  const {state,reopen}=await install(t);
  state.transient=true;
  const page=await reopen();
  await page.locator('#retry-session').waitFor();
  assert.deepEqual(state.saved,credential(1));
  assert.equal(state.workspaces,0);
  assert.equal(await page.locator('#mobile-login').count(),0);
  state.transient=false;
  await page.locator('#retry-session').click();
  await page.locator('#command-center').waitFor();
  assert.deepEqual(state.saved,credential(2));
  assert.equal(state.passwords,0);
});

test('Signing out of the offline restore screen removes the saved sign-in before reconnecting',async t=>{
  const {state,reopen}=await install(t);
  const page=await reopen(true);
  await page.locator('.mobile-restore [data-signout]').click();
  await page.locator('#mobile-login').waitFor();
  await page.context().setOffline(false);
  assert.deepEqual(state.saved,{});
  await (await reopen()).locator('#mobile-login').waitFor();
  assert.equal(state.refreshes,0);
});

// Controls 10–24, 58–59, 79–80. The OS lock is modelled by a pending native
// call. Cancelling the Android prompt does not resolve that call.
test('Biometric lock holds cold startup, settings require consent, and resume waits before handling alerts',async t=>{
  const {state,reopen}=await install(t,{biometric:true});
  const page=await reopen();
  await page.waitForFunction(()=>!!window.allowUnlock);
  assert.equal(state.reads,0);
  assert.equal(state.refreshes,0);
  assert.equal(await page.locator('#command-center,#mobile-login').count(),0);
  await page.evaluate(()=>window.allowUnlock());
  await page.locator('#command-center').waitFor();
  assert.equal(state.refreshes,1);
  await page.locator('[data-workspace-menu]:visible').first().click();
  await page.locator('#workspace-navigation [data-phone-lock]').click();
  const panel=page.locator('#mb-biometric');
  await panel.getByRole('button',{name:'Turn off'}).click();
  await panel.getByRole('alert').waitFor();
  assert.equal(state.lock,true);
  await page.evaluate(()=>{window.confirmChange=true;});
  await panel.getByRole('button',{name:'Turn off'}).click();
  await panel.getByRole('button',{name:'Turn on'}).waitFor();
  assert.equal(state.lock,false);
  await panel.getByRole('button',{name:'Turn on'}).click();
  await panel.getByRole('button',{name:'Turn off'}).waitFor();
  assert.equal(state.lock,true);
  await page.evaluate(()=>window.lifecycle.backButton({canGoBack:true}));
  await panel.waitFor({state:'hidden'});
  state.unlocked=false;
  await page.evaluate(async()=>{
    window.resumes=0;
    window.androidPush={ready(){},link:()=>'',resume(){window.resumes++;}};
    await window.lifecycle.appStateChange({isActive:false});
    window.allowUnlock=null;
    void window.lifecycle.appStateChange({isActive:true});
  });
  await page.waitForFunction(()=>!!window.allowUnlock);
  assert.deepEqual(await page.evaluate(()=>[window.phoneLock.blocked(),window.resumes]),[true,0]);
  await page.evaluate(()=>window.allowUnlock());
  await page.waitForFunction(()=>!window.phoneLock.blocked() && window.resumes===1);
  assert.equal(state.reads,1);
  assert.equal(state.passwords,0);
});

test('Biometric password fallback clears the saved account before login and retries failed removal',async t=>{
  const {state,reopen}=await install(t,{biometric:true});
  const page=await reopen();
  await page.waitForFunction(()=>!!window.allowUnlock);
  state.clearFails=true;
  await page.evaluate(()=>window.phoneLock.password());
  await page.locator('#retry-signout').waitFor();
  assert.equal(state.lock,true);
  assert.equal(state.reads,0);
  assert.equal(await page.locator('#mobile-login').count(),0);
  state.clearFails=false;
  await page.evaluate(()=>window.phoneLock.password());
  await page.locator('#mobile-login').waitFor();
  assert.deepEqual(state.saved,{});
  assert.equal(state.lock,false);
  assert.equal(state.refreshes,0);
  assert.equal(state.workspaces,0);
  assert.equal(await page.evaluate(()=>sessionStorage.getItem('mb.session')),null);
});

test('Biometric unlock still requires staff MFA and unavailable sensors cannot change the setting',async t=>{
  const {state,reopen}=await install(t,{staff:true,biometric:true});
  const page=await reopen();
  await page.waitForFunction(()=>!!window.allowUnlock);
  assert.equal(state.reads,0);
  await page.evaluate(()=>window.allowUnlock());
  // The staff document is a different page in the same unlocked Activity.
  const gate=page.locator('[data-staff-code-gate] [data-staff-code]');
  await gate.waitFor();
  assert.equal(await page.locator('[data-phone-lock],#staff-sections,#command-center').count(),0);
  await gate.locator('input[name=code]').fill('123456');
  await gate.locator('[type=submit]').click();
  await page.locator('[data-staff-chart]').waitFor();
  await page.evaluate(()=>{window.noSensor=true;});
  await page.locator('.staff-menu-toggle').click();
  await page.locator('.staff-sidebar [data-phone-lock]').click();
  await page.locator('#mb-biometric .mb-lock-warning').waitFor();
  assert.equal(await page.locator('[data-change-lock]').count(),0);
  assert.equal(state.lock,true);
  assert.equal(state.workspaces,0);
});

test('Customer Settings exposes the opt-in and sign-out closes screenshot access',async t=>{
  const {reopen}=await install(t,{biometric:true});
  const page=await reopen();
  await page.waitForFunction(()=>!!window.allowUnlock);
  await page.evaluate(()=>window.allowUnlock());
  await page.locator('#command-center').waitFor();
  await page.locator('[data-workspace-menu]:visible').first().click();
  await page.locator('#workspace-navigation [data-section="Settings"]').click();
  await page.getByRole('heading',{name:'Privacy & Security'}).waitFor();
  const toggle=page.locator('[data-phone-capture]:enabled');
  await toggle.waitFor();
  assert.equal(await toggle.isChecked(),false);
  await toggle.click();
  await page.waitForFunction(()=>window.capturing===true);
  assert.ok(await toggle.isChecked());
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  await page.locator('#workspace-content [data-signout]').click();
  await page.locator('#mobile-login').waitFor();
  assert.equal(await page.locator('[data-phone-capture]').count(),0);
  assert.equal(await page.evaluate(()=>!!window.capturing),false);
});

const review='dialog[data-policy-review]:modal';

test('Policy review opens over the workspace, keeps both documents readable and requires a decision',async t=>{
  const {state,reopen}=await install(t);
  state.needsReview=true;
  const page=await reopen();
  await page.setViewportSize({width:390,height:800});
  const panel=page.locator(review);
  await panel.waitFor();
  await page.locator('#command-center').waitFor();
  assert.equal(await page.locator('#workspace-content [data-policy-review], [data-policy-later]').count(),0);
  assert.match(await panel.innerText(),/accept.*Terms of use.*acknowledge.*Privacy policy/is);
  assert.equal(await panel.locator('[data-policy-check]').isChecked(),false);
  assert.equal(await panel.locator('[data-policy-accept]').isDisabled(),true);
  assert.equal((await panel.locator('[data-policy-accept]').innerText()).trim(),'Accept and continue');
  assert.equal(await panel.evaluate(el=>el.contains(document.activeElement)),true);
  if (process.env.MOBILE_SCREENSHOTS) {
    fs.mkdirSync(process.env.MOBILE_SCREENSHOTS,{recursive:true});
    await page.evaluate(()=>document.fonts.ready.then(()=>true));
    await page.screenshot({path:path.join(process.env.MOBILE_SCREENSHOTS,'14-policy-review.png'),
      animations:'disabled',caret:'hide'});
  }
  await page.emulateMedia({colorScheme:'dark'});
  await page.waitForFunction(()=>document.documentElement.dataset.theme==='dark');
  const color=()=>panel.locator('[data-policy-accept]').evaluate(async button=>{
    await Promise.all(button.getAnimations().map(animation=>animation.finished));
    return getComputedStyle(button).backgroundColor;
  });
  const disabledColor=await color();
  if (process.env.MOBILE_SCREENSHOTS) {
    await page.screenshot({path:path.join(process.env.MOBILE_SCREENSHOTS,'15-policy-review-dark.png'),animations:'disabled'});
  }
  await panel.locator('[data-policy-check]').check();
  assert.notEqual(await color(),disabledColor,'Dark mode must distinguish the enabled action');
  await panel.locator('[data-policy-check]').uncheck();
  await panel.locator('a[href="/terms"]').click();
  await panel.locator('a[href="/privacy"]').click();
  assert.deepEqual(await page.evaluate(()=>window.openedLinks),
    ['https://mushavobudget.com/terms','https://mushavobudget.com/privacy']);
  await page.keyboard.press('Escape');
  await page.evaluate(()=>{
    window.history.back=()=>{window.triedBack=true;};
    window.lifecycle.backButton({canGoBack:true});
  });
  assert.equal(await page.evaluate(()=>!!window.triedBack),false);
  assert.equal(await panel.count(),1);
  assert.equal(state.agreements,undefined);
  for (const viewport of [{width:320,height:480},{width:640,height:320}]) {
    await page.setViewportSize(viewport);
    assert.ok(await panel.evaluate(el=>{
      const r=el.getBoundingClientRect();
      return r.left>=-1 && r.top>=-1 && r.right<=innerWidth+1 && r.bottom<=innerHeight+1 &&
        el.scrollWidth<=el.clientWidth+1;
    }),'Modal must fit the viewport at '+viewport.width+'px');
    // Trial clicks exercise scrolling and hit testing without accepting or signing out.
    await panel.locator('[data-policy-check]').check();
    await panel.locator('[data-policy-accept]').click({trial:true});
    await panel.locator('[data-signout]').click({trial:true});
    await panel.locator('[data-policy-check]').uncheck();
    assert.equal(await panel.locator('[data-policy-accept]').isDisabled(),true);
  }
  assert.equal(state.agreements,undefined);
});

test('Sign out does not accept a policy and the next login saves the agreement only once',async t=>{
  const {state,reopen}=await install(t,{fresh:true});
  state.needsReview=true;
  let page=await reopen();
  const panel=page.locator(review);
  async function login() {
    await page.locator('#email').fill(user.email);
    await page.locator('#password').fill('fictional-password');
    await page.locator('#mobile-login [type=submit]').click();
    await panel.waitFor();
    assert.equal(await panel.locator('[data-policy-check]').isChecked(),false);
  }
  await login();
  await panel.locator('[data-policy-check]').check();
  await panel.locator('[data-signout]').click();
  await page.locator('#mobile-login').waitFor();
  assert.equal(state.logouts,1);
  assert.deepEqual(state.saved,{});
  assert.equal(state.agreements,undefined);
  await login();
  await panel.locator('[data-policy-check]').check();
  const confirm=panel.locator('[data-policy-accept]');
  assert.equal(await confirm.isEnabled(),true);
  await confirm.evaluate(button=>{button.click();button.click();});
  await panel.waitFor({state:'detached'});
  assert.equal(state.agreements,1);
  page=await reopen();
  await page.locator('#command-center').waitFor();
  await page.waitForFunction(()=>performance.getEntriesByType('resource').some(
    entry=>entry.name.endsWith('/rpc/policy_acceptance_status')));
  await page.evaluate(()=>window.firstBellUpdate);
  assert.equal(await page.locator(review).count(),0);
  assert.equal(state.agreements,1);
});

test('Failure keeps policy review open and a version replacement requires fresh consent',async t=>{
  const {state,reopen}=await install(t);
  state.needsReview=state.failSave=true;
  const page=await reopen();
  const panel=page.locator(review);
  const check=panel.locator('[data-policy-check]'),accept=panel.locator('[data-policy-accept]');
  await check.check();
  await accept.click();
  await panel.getByRole('alert').filter({hasText:/try again/i}).waitFor();
  assert.equal(state.agreements,undefined);
  state.failSave=false;
  state.replacement='2026-12-22.1';
  await check.check();
  await accept.click();
  await panel.locator('a[href="/privacy"]').filter({hasText:'2026-12-22.1'}).waitFor();
  assert.equal(await check.isChecked(),false);
  assert.equal(state.privacyVersion,'2026-12-22.1');
  assert.equal(await accept.isDisabled(),true);
  assert.equal(state.agreements,undefined);
  await check.check();
  await accept.click();
  await panel.waitFor({state:'detached'});
  assert.equal(state.agreements,1);
});

'use strict';

// Controls 10–24, 58–59, 79–80. No live APIs, account or biometric sample.
// Hold the same native access promise that remains pending after cancellation.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const tick=()=>new Promise(resolve=>setImmediate(resolve));

function fixture({fail=false,staff=false}={}) {
  const events=[], lifecycle={};
  let release;
  const element={setAttribute(){},addEventListener(){}};
  const ctx=vm.createContext({
    root:{},dlg:{open:false},session:null,pageForms:new Map(),navigator:{onLine:true},
    document:{
      body:{dataset:{},append(){}},addEventListener(){},getElementById:id=>id==='retry-signout'?null:element,
      createElement:()=>element,querySelector:()=>null
    },
    Capacitor:{isNativePlatform:()=>true,Plugins:{
      App:{addListener(name,fn){lifecycle[name]=fn;},minimizeApp(){events.push('minimize');}},
      MushavoBiometric:{access:async()=>{
        events.push('gate');
        if (fail) throw Error('Native check unavailable');
        await new Promise(resolve=>{release=resolve;});
      }},
      MushavoSession:{
        read:async()=>{events.push('vault');return {userId:'owner',refreshToken:'test'};},
        save:async()=>events.push('save'),clear:async()=>events.push('erase')
      }
    }},
    sessionStorage:{getItem:()=>null,clear(){}},addEventListener(){},clearTimeout,AbortSignal,
    history:{replaceState(){}},location:{replace:url=>events.push(url)},isWorkspaceRoute:()=>true,loc:()=>'/workspace',
    mobileTransport:{requireNativeBuild:async()=>{}},
    api:async()=>{events.push('refresh');return {user:{id:'owner'},refresh_token:'test2',access_token:'test3'};},
    checkAccess:async fresh=>{events.push('access');ctx.session=fresh;},
    workspace:()=>events.push('workspace'),unsavedWork:{hasPending:()=>false},
    androidPush:{settled:async()=>{},resume:()=>events.push('alerts')},
    setSession:value=>{ctx.session=value;vm.runInContext('savedSession.persist(null)',ctx);}
  });
  if (staff) ctx.adminPage=()=>{};
  ctx.window=ctx;
  for (const file of ['saved-session.js','biometric.js','mobile.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname,file),'utf8'),ctx,{filename:file});
  }
  return {ctx,events,lifecycle,unlock:()=>release()};
}

test('Cold unlock and repeated foreground events never resume before native access',async()=>{
  const {ctx,events,lifecycle,unlock}=fixture();
  void lifecycle.appStateChange({isActive:true});
  lifecycle.backButton({canGoBack:true});
  assert.deepEqual(events,['gate','minimize']);
  unlock();
  await tick();
  assert.deepEqual(events,['gate','minimize','vault','alerts','refresh','save','access','workspace']);
  await lifecycle.appStateChange({isActive:false});
  const resumed=lifecycle.appStateChange({isActive:true});
  await tick();
  assert.equal(ctx.phoneLock.blocked(),true);
  assert.equal(events.at(-1),'gate');
  unlock();
  await resumed;
  assert.equal(ctx.phoneLock.blocked(),false);
  assert.equal(events.at(-1),'alerts');
  assert.equal(events.filter(e=>e==='vault').length,1);
});

test('Sign out on the lock screen never reads the credential, even if an unlock response arrives late',async()=>{
  const {ctx,events,unlock}=fixture();
  ctx.phoneLock.password();
  unlock();
  await tick();
  assert.deepEqual(events,['gate','erase','/app.html']);
  assert.equal(ctx.session,null);
});

test('A failed bridge check stays closed and offers recovery',async()=>{
  const {ctx,events}=fixture({fail:true});
  await tick();
  assert.equal(ctx.phoneLock.blocked(),true);
  assert.deepEqual(events,['gate']);
  assert.match(ctx.root.innerHTML,/retry-lock/);
  assert.match(ctx.root.innerHTML,/data-signout/);
});

// Controls 10–24, 58–59, 65–73 and 79–80. Model the per-installation
// opt-in separately from the temporary foreground window flag.
test('Screenshots start off and restore only for the matching unlocked customer',async()=>{
  const {ctx,lifecycle,unlock}=fixture();
  const saved=new Set(), button={isConnected:true};
  let allowed=false;
  ctx.Capacitor.Plugins.MushavoBiometric.screenshots=async ({userId,enabled})=>{
    if (userId && enabled!==undefined) enabled?saved.add(userId):saved.delete(userId);
    allowed=saved.has(userId);
    return {enabled:allowed};
  };
  ctx.document.querySelector=selector=>selector==='[data-phone-capture]'?button:null;
  ctx.document.body.dataset.surface='workspace';
  ctx.settingsCard=(heading,icon,body)=>heading+body;
  ctx.notify=()=>{};
  unlock();
  await tick();
  const signIn=id=>{
    ctx.session={user:{id},appAccess:{customer:true}};
    ctx.data={userId:id,w:{id:'space'}};
  };
  signIn('owner');
  assert.match(ctx.phoneLock.link('settings'),/Privacy & Security.*Allow screenshots/);
  assert.doesNotMatch(ctx.phoneLock.link('panel'),/screenshots/);
  await ctx.phoneLock.capture();
  assert.equal(button.checked,false);
  assert.equal(allowed,false);
  button.checked=true;
  await button.onchange();
  assert.equal(allowed,true);
  await lifecycle.appStateChange({isActive:false});
  assert.equal(allowed,false);
  const warm=lifecycle.appStateChange({isActive:true});
  assert.equal(allowed,false);
  unlock();await warm;await tick();
  assert.equal(allowed,true);
  ctx.phoneLock.protect();
  assert.equal(allowed,false);
  signIn('guest');
  await ctx.phoneLock.capture();
  assert.equal(button.checked,false);
  signIn('owner');
  await ctx.phoneLock.capture();
  assert.equal(button.checked,true);
  ctx.session.appAccess.staff_mfa_required=true;
  await ctx.phoneLock.capture();
  assert.equal(allowed,false);
  signIn('owner');
  ctx.document.body.dataset.surface='auth';
  await ctx.phoneLock.capture();
  assert.equal(allowed,false);
  ctx.document.body.dataset.surface='workspace';
  const staff=fixture({staff:true});
  staff.ctx.Capacitor.Plugins.MushavoBiometric.screenshots=ctx.Capacitor.Plugins.MushavoBiometric.screenshots;
  staff.unlock(); await tick();
  staff.ctx.session=ctx.session;
  staff.ctx.data=ctx.data;
  staff.ctx.document.body.dataset.surface='workspace';
  await staff.ctx.phoneLock.capture();
  assert.equal(allowed,false);
  await ctx.phoneLock.capture();
  button.checked=false;
  await button.onchange();
  await ctx.phoneLock.capture();
  assert.equal(allowed,false);
  assert.equal(saved.size,0);
});

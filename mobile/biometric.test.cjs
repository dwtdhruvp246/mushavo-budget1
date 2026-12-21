'use strict';

// Controls 10–24, 58–59, 79–80. No live APIs, account or biometric sample.
// Hold the same native access promise that remains pending after cancellation.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const tick=()=>new Promise(resolve=>setImmediate(resolve));

function fixture({fail=false}={}) {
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

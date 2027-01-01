'use strict';

// Test the real customer navigation and credential checks with fictional
// identities. Each batch of outstanding requests costs one simulated round
// trip, independent of CPU speed and runner scheduling. No network is used.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const settle=()=>new Promise(resolve=>setImmediate(resolve));
function storage(){
  const items=new Map();
  return {get length(){return items.size;},key:i=>Array.from(items.keys())[i],
    getItem:key=>items.get(key)??null,setItem:(key,value)=>items.set(key,value),removeItem:key=>items.delete(key)};
}
function fixture(phone,{type='legacy',expired=false,failure=''}={}){
  const calls=[],pending=[],painted=[],redirects=[],unknown=[];
  const profile=type==='personal'?null:'personal';
  const access={customer:true,staff_role:type==='staff'?'Support':null};
  const user={id:'customer'};
  const login={user,access_token:'first',refresh_token:'original',accountType:type,appAccess:access,
    expires_at:expired?1:4102444800,...(profile?{workspaceProfile:profile,
      workspaceProfiles:['personal','business'],savedProfiles:['personal']}: {})};
  const w={id:'p',kind:'Personal',owner_id:user.id,currency:'USD',plan:'Free'};
  const old={userId:user.id,generation:0,w,spaces:[w],workspaceProfile:profile,checkedAt:0,
    bills:[{id:'old'}],payments:[],pending:new Map()};
  const config={dualAccounts:true,businessOnboarding:true,url:'https://fixture.invalid',key:'fictional'};
  const localStorage=storage();
  if(!phone)localStorage.setItem('mb.account.v2.customer',JSON.stringify(login));
  let lock=Promise.resolve(),round=0;
  const answers={
    token:{user,access_token:'second',refresh_token:'rotated',expires_at:4102444800},
    app_access:failure==='mfa'?{customer:true,staff_mfa_required:true}:access,
    account_context:{user_id:failure==='identity'?'stranger':user.id,account_type:type,
      workspace_profiles:failure==='profile'?['business']:['personal','business']},
    workspaces:failure==='membership'?[]:[w],
    bills:[{id:'new',workspace_id:w.id}],payments:[],free_payment_states:[]
  };
  const page={};
  const ctx=vm.createContext({URL,URLSearchParams,Intl,AbortSignal,old,login,localStorage,sessionStorage:storage(),
    document:{addEventListener(){},getElementById(){return null;},querySelector:key=>key==='#app'?page:null},
    navigator:{onLine:true,locks:{request:(_,fn)=>{const p=lock.then(fn);lock=p.catch(()=>{});return p;}}},
    window:{MUSHAVO_CONFIG:config,Capacitor:{isNativePlatform:()=>phone},addEventListener(){}},MUSHAVO_CONFIG:config,
    location:{origin:'https://fixture.invalid',pathname:'/workspace',search:'?workspace=p&tab=Payments',
      replace:url=>redirects.push(url)},
    savedSession:{isCurrent:id=>id===user.id,assertCurrent:id=>assert.equal(id,user.id),
      abandon:()=>redirects.push('sign-in'),persist(){},flush(){}},
    record:(tab,id)=>painted.push([tab,id]),
    fetch:(url,opts)=>{
      const name=new URL(url).pathname.split('/').pop();
      calls.push({name,round,token:opts.headers.Authorization});
      if(!Object.hasOwn(answers,name))unknown.push(name);
      // Simulate a context outage returning before a revoked access response.
      if(failure==='revoked' && name==='account_context')
        return Promise.resolve({ok:false,status:503,text:async()=>'{"message":"Unavailable"}'});
      return new Promise(resolve=>pending.push(()=>{
        if(failure==='revoked' && name==='app_access')
          return resolve({ok:false,status:403,text:async()=>JSON.stringify({message:run('accountUnavailable')})});
        const failed=name===failure;
        resolve({ok:!failed,status:failed?503:200,headers:{get:()=> '*/'+answers[name]?.length},
          text:async()=>JSON.stringify(failed?{message:'Unavailable'}:answers[name])});
      }));
    }});
  const run=code=>vm.runInContext(code,ctx);
  for(const file of ['currency-data','currency-core','runtime','currencies','workspace-frame','app','shared']){
    const source=phone&&['runtime','workspace-frame','app','shared'].includes(file)?'android-credentials/web/':'dist/';
    vm.runInContext(fs.readFileSync(source+file+'.js','utf8'),ctx,{filename:source+file+'.js'});
  }
  if(phone)run('session=login');
  // Stub only visual surfaces and incidental notifications. The real
  // credential, membership, resource and generation logic still runs.
  run(`data=old; ensureWorkspaceFeature=async name=>loadedWorkspaceFeatures.add(name);
    drawWorkspace=()=>record(tab(),data.bills?.[0]?.id); writeWorkspaceScreen=()=>{};
    setWorkspaceDrawer=()=>{}; workspaceHeader=()=>''; recordWorkspaceVisit=()=>{};
    focusWorkspaceSection=()=>{}; checkWorkspaceBadge=()=>{};
    if(typeof checkPageInvitations==='function') checkPageInvitations=async()=>{};`);
  async function finish(request){
    let done=false,err;
    request.then(()=>{done=true;},e=>{done=true;err=e;});
    await settle();
    while(pending.length){
      assert.ok(++round<25,'Navigation never settled');
      for(const respond of pending.splice(0))respond();
      await settle();
    }
    if(err)throw err;
    assert.ok(done,'Navigation stalled without a pending request');
    assert.deepEqual(unknown,[],'Unexpected request');
    return round;
  }
  return {calls,painted,redirects,run,finish,visit:()=>run('showWorkspaceSection({navigation:true})')};
}

async function suite(phone){
  const platform=phone?'Android':'Web';
  for(const type of ['personal','legacy','staff']){
    for(const expired of [false,true]){
      const f=fixture(phone,{type,expired});
      const rounds=await f.finish(f.visit());
      const calls=name=>f.calls.filter(c=>c.name===name);
      const label=platform+' '+type+(expired?' expired':' active');
      console.log(label,rounds+' simulated network rounds, '+f.calls.length+' calls');
      assert.deepEqual(f.painted,[['Payments','new']],label+' must paint the fresh result once');
      assert.equal(calls('token').length,expired?1:0,label+' should renew once, only when expired');
      for(const name of ['app_access','account_context','workspaces','payments','bills','free_payment_states']){
        assert.equal(calls(name).length,1,label+' duplicate or missing '+name);
        assert.equal(calls(name)[0].token,'Bearer '+(expired?'second':'first'),label+' used stale credentials');
      }
      assert.equal(calls('app_access')[0].round,calls('account_context')[0].round,label+' serialized access probes');
      if(type!=='personal'){
        assert.ok(calls('workspaces')[0].round>calls('account_context')[0].round,label+' must verify profile first');
        for(const name of ['bills','payments','free_payment_states'])
          assert.ok(calls(name)[0].round>calls('workspaces')[0].round,label+' must confirm membership first');
      }
      assert.ok(rounds<=(expired?4:type==='personal'?1:3),label+' extra serial round trip');
      const before=f.calls.length;
      await f.finish(f.visit());
      assert.equal(f.calls.length,before,label+' repeated requests on a warm view');
      assert.equal(f.painted.length,2);
    }
  }
  for(const failure of ['app_access','account_context','profile','identity','membership','mfa','revoked']){
    const f=fixture(phone,{type:failure==='mfa'?'staff':'legacy',failure});
    await f.finish(f.visit());
    assert.deepEqual(f.painted,[],platform+' showed a rejected '+failure+' screen');
    const expected=['app_access','account_context'];
    if(failure==='membership')expected.push('workspaces');
    assert.deepEqual(f.calls.map(c=>c.name).sort(),expected.sort(),platform+' leaked a read after '+failure);
    if(failure==='mfa')assert.ok(f.redirects.some(url=>url.startsWith('/admin')),platform+' failed to challenge staff');
    if(failure==='revoked')assert.deepEqual(f.redirects,[phone?'sign-in':'/app.html?access=unavailable'],
      platform+' let a faster context error mask revoked access');
  }
  // Two rapid visits must share their in-flight access and membership checks.
  const rapid=fixture(phone);
  await rapid.finish(Promise.all([rapid.visit(),rapid.visit()]));
  assert.deepEqual(rapid.painted,[['Payments','new']],platform+' painted stale content on double navigation');
  for(const name of ['app_access','account_context','workspaces','payments','bills'])
    assert.equal(rapid.calls.filter(c=>c.name===name).length,1,platform+' repeated '+name+' on rapid navigation');

  const stale=fixture(phone),pending=stale.visit();
  await settle();
  stale.run('++loadGeneration');
  await stale.finish(pending);
  assert.deepEqual(stale.painted,[],platform+' painted a superseded workspace');
  assert.equal(stale.calls.length,2,platform+' started private reads for a superseded generation');
}
(async()=>{
  await suite(false);
  await suite(true);
  console.log('Workspace access overlap, warm navigation, expiry, membership and stale generation checks passed.');
})().catch(error=>{console.error(error);process.exitCode=1;});

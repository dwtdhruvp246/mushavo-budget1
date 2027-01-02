'use strict';
// Isolated client checks only. All identities and API responses are fictional.
const {test}=require('node:test'), assert=require('node:assert/strict');
const vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const read=file=>fs.readFileSync(path.join(__dirname,'../dist',file+'.js'),'utf8');
const runtime=read('runtime');
const settle=()=>new Promise(resolve=>setImmediate(resolve));
const checkout='f0000000-0000-4000-8000-000000000007';
const company='f0000000-0000-4000-8000-000000000008';
function storage() {
  const rows=new Map();
  return {get length(){return rows.size;},key:i=>[...rows.keys()][i]??null,
    getItem:k=>rows.get(k)??null,setItem:(k,v)=>rows.set(k,String(v)),removeItem:k=>rows.delete(k)};
}
function device() {
  const local=storage(),events=[],roles={a:'personal',b:'business',c:'business',d:'legacy',e:'staff',f:'personal'};
  let serial=0,tail=Promise.resolve();
  const locks={request(_key,fn){const task=tail.then(fn);tail=task.catch(()=>{});return task;}};
  function credential(id) {
    const suffix=id+'-'+(++serial);
    return {user:{id,email:id+'@example.invalid'},access_token:'access-'+suffix,
      refresh_token:'refresh-'+suffix,expires_at:Math.floor(Date.now()/1000)+3600};
  }
  const settings={local,events,roles,credential};
  async function transport(url,opts) {
    assert.equal(new URL(url).origin,'https://mock.invalid');
    const path=url.slice('https://mock.invalid'.length);
    const actor=opts.headers.Authorization?.split('-')[1];
    const body=opts.body?JSON.parse(opts.body):{};
    events.push([path,actor]);
    const result=(data,status=200)=>({status,ok:status===200,text:async()=>JSON.stringify(data)});
    if(settings.mock) {
      const answer=await settings.mock({path,actor,body,result});
      if(answer)return answer;
    }
    if(path==='/auth/v1/token?grant_type=password')return result(credential(body.email.split('@')[0]));
    if(path==='/auth/v1/token?grant_type=refresh_token')return result(credential(body.refresh_token.split('-')[1]));
    assert.ok(actor,'Missing identity for '+path);
    if(path==='/auth/v1/logout?scope=local')return result({});
    if(path==='/auth/v1/user')return result({id:actor});
    if(path==='/rest/v1/rpc/app_access')return result(roles[actor]==='staff'?{staff_role:'Finance'}:{customer:true});
    if(path==='/rest/v1/rpc/account_context')return result({account_type:roles[actor],user_id:actor});
    if(path==='/rest/v1/rpc/read_browser_checkout'){
      assert.equal(body.p_id,checkout);
      return actor==='b'?result({workspace_id:company}):result({message:'Wrong owner'},403);
    }
    if(path.startsWith('/rest/v1/workspaces?'))return result([
      {kind:'Business',id:company,owner_id:'b'},{kind:'Personal',id:'private',owner_id:'a'}]);
    if(path==='/rest/v1/rpc/test')return result({actor});
    throw Error('Unexpected fixture request '+path);
  }
  function tab({enabled=true,previous=storage(),pathname='/workspace/',locking=true}={}) {
    const listeners={},clicks=[],actions=[],rendered=[];
    const root={innerHTML:'',replaceChildren(){this.innerHTML='';}};
    const dlg={open:false,close(){this.open=false;},replaceChildren(){}};
    const location={pathname,search:'',hash:'#handoff='+checkout,
      replace:p=>actions.push(p),reload:()=>actions.push('reload')};
    const document={querySelector:sel=>sel==='#app'?root:dlg,getElementById:()=>root,
      addEventListener(type,fn){if(type==='click')clicks.push(fn);}};
    const ctx=vm.createContext({document,location,localStorage:local,sessionStorage:previous,
      URL,URLSearchParams,Intl,Date,console,fetch:transport,navigator:{locks:locking?locks:null},
      setTimeout,clearTimeout,MUSHAVO_CONFIG:{key:'fixture',url:'https://mock.invalid',dualAccounts:enabled},
      addEventListener(type,fn){(listeners[type]??=[]).push(fn);},
      history:{replaceState(state){this.state=state;}},
      policyReview:{mount:(_element,_notice,done)=>done(run('session.user.id'))},
      workspaceBilling:{load:async()=>({role:'Owner'}),checkout:async current=>rendered.push(current.w.id)}});
    ctx.window=ctx;
    const run=s=>vm.runInContext(s,ctx);
    run(runtime);
    return {ctx,run,actions,previous,root,dlg,rendered,location,accounts:ctx.mushavoAccounts,
      emit:(type,event)=>{for(const fn of listeners[type]||[])fn({type,...event});},
      login:id=>{ctx.loginValue=credential(id);return run('checkAccess(loginValue)');},
      add:id=>ctx.mushavoAccounts.add({email:id+'@example.invalid',password:'fictional'}),
      reload:()=>tab({enabled,previous,pathname,locking}),
      checkoutSwitch:async()=>{const b={dataset:{},hasAttribute:n=>n==='data-checkout-switch'};
        await Promise.all(clicks.map(fn=>fn({button:0,target:{closest:s=>s==='button'?b:null}})));}};
  }
  return {...settings,tab,set mock(fn){settings.mock=fn;}};
}
const ids=t=>Array.from(t.accounts.list(),r=>r.id).sort();

test('pilot disabled leaves ordinary sign-in and original storage untouched',async()=>{
  const d=device(),t=d.tab({enabled:false});
  assert.equal(t.accounts,undefined);
  await t.login('a');
  assert.equal(JSON.parse(d.local.getItem('mb.session')).user.id,'a');
  assert.deepEqual(d.events.map(e=>e[0]),['/rest/v1/rpc/app_access']);
  assert.equal(t.reload().run('session.user.id'),'a');
});
test('existing single login is retained and checked before importing',async()=>{
  const d=device();await d.tab({enabled:false}).login('a');
  const t=d.tab();assert.equal(t.run('session.user.id'),'a');
  await t.run('checkAccess()');
  assert.equal(d.local.getItem('mb.session'),null);
  assert.equal(t.reload().run('session.accountType'),'personal');
  assert.deepEqual(ids(t),['a']);
});
test('two checked accounts stay isolated across tabs, switch clears private state and no secret is exposed by list',async()=>{
  const d=device(),t=d.tab();await t.login('a');
  const second=d.tab();await t.add('b');
  assert.equal(t.run('session.user.id'),'a');
  assert.equal(second.run('session.user.id'),'a');
  assert.deepEqual(ids(t),['a','b']);
  assert.doesNotMatch(JSON.stringify(t.accounts.list()),/access-|refresh-|fictional|example.invalid/);
  assert.equal(d.tab().run('session'),null,'a new unbound tab must not silently choose a paired account');
  t.run('data={private:1}; adminData={staff:1}; dlg.open=true; root.innerHTML="private"');
  t.previous.setItem('mb.intent','old-price');
  await t.accounts.switchTo('b');
  assert.ok(t.run('!session && !data && !adminData && !dlg.open && !root.innerHTML'));
  assert.equal(t.previous.getItem('mb.intent'),null);
  assert.deepEqual(t.actions,['/workspace/']);
  const business=t.reload();
  assert.equal((await business.run("rpc('test',{})")).actor,'b');
  assert.equal((await second.run("rpc('test',{})")).actor,'a');
  await assert.rejects(business.add('c'),/Sign out/);
  assert.deepEqual(ids(business),['a','b']);
});
test('accept separate business identities but reject duplicates, staff, legacy and two personal accounts',async()=>{
  for(const [first,other] of [['a','a'],['a','e'],['d','b'],['e','a'],['a','f']]) {
    const d=device(),t=d.tab();await t.login(first);
    await assert.rejects(t.add(other));
    assert.deepEqual(ids(t),[first]);
    assert.equal(t.run('session.user.id'),first);
  }
  const d=device(),t=d.tab();await t.login('b');await t.add('c');
  assert.deepEqual(ids(t),['b','c']);
});
test('identity or classification mismatch cannot attach an account',async()=>{
  const d=device(),t=d.tab();await t.login('a');
  d.mock=({actor,path,result})=>actor==='b' && path.endsWith('/account_context') &&
    result({user_id:'a',account_type:'business'});
  await assert.rejects(t.add('b'),{code:'account_unavailable'});
  assert.deepEqual(ids(t),['a']);
  assert.equal(t.run('session.user.id'),'a');
});
test('switch refuses drafts, device lock, pending protected operations and changed roles',async()=>{
  const d=device(),t=d.tab();await t.login('a');await t.add('b');
  t.ctx.unsavedWork={hasPending:()=>true};
  await assert.rejects(t.accounts.switchTo('b'),/Finish/);
  t.ctx.unsavedWork=null;t.ctx.phoneLock={blocked:()=>true};
  await assert.rejects(t.accounts.switchTo('b'),/unlock/);
  t.ctx.phoneLock=null;
  let resume;
  d.mock=async({path})=>{if(path.endsWith('/test'))await new Promise(ok=>resume=ok);};
  const send=t.run("rpc('test',{})");await settle();
  await assert.rejects(t.accounts.switchTo('b'),/Finish/);
  resume();await send;
  d.roles.b='staff';
  await assert.rejects(t.accounts.switchTo('b'),/separate sign-in/);
  assert.deepEqual(ids(t),['a']);
  assert.equal(t.run('session.user.id'),'a');
  assert.equal(t.actions.length,0);
});
test('two tabs share one renewal per identity without changing a second session',async()=>{
  const d=device(),t=d.tab();await t.login('a');await t.add('b');
  const original=d.local.getItem('mb.account.v2.b');
  const old=JSON.parse(d.local.getItem('mb.account.v2.a'));
  d.local.setItem('mb.account.v2.a',JSON.stringify({...old,expires_at:1}));
  const left=t.reload(),right=t.reload();
  await Promise.all([left.run("rpc('test',{})"),right.run("rpc('test',{})")]);
  assert.equal(d.events.filter(([p])=>p.includes('grant_type=refresh_token')).length,1);
  assert.equal(left.run('session.access_token'),right.run('session.access_token'));
  assert.equal(d.local.getItem('mb.account.v2.b'),original);
});
test('a rejected expired second session cannot revoke the first',async()=>{
  const d=device(),t=d.tab();await t.login('a');await t.add('b');
  const old=JSON.parse(d.local.getItem('mb.account.v2.b'));
  d.local.setItem('mb.account.v2.b',JSON.stringify({...old,expires_at:1}));
  d.mock=({path,result})=>path.includes('grant_type=refresh_token')&&result({message:'expired'},401);
  await assert.rejects(t.accounts.switchTo('b'),{code:'session_expired'});
  assert.deepEqual(ids(t),['a']);
  assert.equal(t.run('session.user.id'),'a');
});
test('sign out only the selected identity and reject another tab’s late response',async()=>{
  const d=device(),t=d.tab();await t.login('a');
  const peer=d.tab();await t.add('b');
  peer.run('data={private:1}');
  let resume;
  d.mock=async({path})=>{if(path.endsWith('/test'))await new Promise(ok=>resume=ok);};
  const pending=peer.run("rpc('test',{})");await settle();
  const result=await t.accounts.signOut();assert.equal(result.removed,1);
  peer.emit('storage',{key:'mb.account.v2.a'});
  assert.ok(peer.run('!session && !data'));
  resume();await assert.rejects(pending,{code:'session_changed'});
  assert.deepEqual(ids(t),['b']);
  assert.deepEqual(d.events.filter(([p])=>p.includes('/logout')),[['/auth/v1/logout?scope=local','a']]);
  const remaining=t.reload();
  assert.equal(remaining.run('session'),null);
  await remaining.accounts.switchTo('b');
  assert.equal(remaining.reload().run('session.user.id'),'b');
});
test('sign out all removes both even if an offline revocation cannot be confirmed',async()=>{
  const d=device(),t=d.tab();await t.login('a');await t.add('b');
  d.mock=({path})=>{if(path.includes('/logout'))throw Error('offline');};
  const result=await t.accounts.signOut({all:true});
  assert.equal(result.removed,2);assert.equal(result.revoked,false);
  assert.deepEqual(ids(t),[]);
});
test('checkout rechecks owner, retains only the handoff and reloads under the other account',async()=>{
  const d=device(),t=d.tab({pathname:'/checkout/'});await t.login('a');await t.add('b');
  t.run(read('checkout'));await settle();
  assert.equal(t.rendered.length,0);
  assert.match(t.root.innerHTML,/Checkout unavailable/);
  await t.checkoutSwitch();
  assert.deepEqual(t.actions,['reload']);assert.deepEqual(ids(t),['a','b']);
  const other=t.reload();other.run(read('checkout'));await settle();
  assert.equal(other.run('session.user.id'),'b');
  assert.deepEqual(other.rendered,[company]);
  assert.equal(d.events.filter(([p])=>p.includes('/logout')).length,0);
  assert.equal(other.ctx.history.state.checkoutId,checkout);
});
test('Business loads without Personal, and a cross-account link cannot fall back into another company',async()=>{
  const d=device(),t=d.tab();await t.login('b');
  const app=read('app');
  t.run("let openingWorkspace=null,workspaceFreshMs=2000;function prefetchSection(){}"+
    app.slice(app.indexOf('function wantedWorkspaceId('),app.indexOf('function freshWorkspace('))+
    app.slice(app.indexOf('function beginWorkspaceRead('),app.indexOf('function prefetchSection(')));
  const scope=await t.run("beginWorkspaceRead('Overview')");
  assert.deepEqual(Array.from(scope.spaces,w=>w.id),[company]);
  assert.equal(scope.w.id,company);
  t.location.search='?workspace=private';
  await assert.rejects(t.run("beginWorkspaceRead('Overview')"),/unavailable/);
});
test('two tabs racing to add a second identity cannot create a third slot',async()=>{
  const d=device(),first=d.tab();await first.login('a');
  const second=d.tab();
  const attempts=await Promise.allSettled([first.add('b'),second.add('c')]);
  assert.equal(attempts.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(attempts.filter(r=>r.status==='rejected').length,1);
  assert.deepEqual(ids(first),['a','b']);
  assert.deepEqual(ids(second),['a','b']);
  assert.equal(d.events.filter(([p])=>p.includes('grant_type=password')).length,1);
});
test('one 401 retry resumes the same user and never accepts a credential for someone else',async()=>{
  const d=device(),t=d.tab();await t.login('a');await t.add('b');
  let calls=0;
  d.mock=({path,result})=>path.endsWith('/test')&&calls++===0&&result({},401);
  assert.equal((await t.run("rpc('test',{})")).actor,'a');
  assert.equal(calls,2);
  const before=d.local.getItem('mb.account.v2.a');
  d.mock=({path,result})=>path.includes('grant_type=refresh_token')&&result(d.credential('b'));
  await assert.rejects(t.run('refreshSession()'),{code:'session_expired'});
  assert.equal(d.local.getItem('mb.account.v2.a'),before);
  assert.deepEqual(ids(t),['a','b']);
});
test('tab restore and role loss clear protected content synchronously',async()=>{
  const d=device(),t=d.tab();await t.login('a');await t.add('b');
  const peer=t.reload();peer.run('data={private:1};root.innerHTML="personal"');
  await t.accounts.switchTo('b');
  peer.emit('pageshow',{persisted:true});
  assert.ok(peer.run('!session && !data && !root.innerHTML'));
  const restored=t.reload();restored.run('data={private:1}');
  const key='mb.account.v2.b',record=JSON.parse(d.local.getItem(key));
  record.appAccess.customer=false;
  d.local.setItem(key,JSON.stringify(record));
  restored.emit('storage',{key});
  assert.ok(restored.run('!session && !data'));
  assert.deepEqual(restored.actions,['reload']);
});
test('checkout can request a second sign-in without discarding an existing Personal login',async()=>{
  const d=device(),t=d.tab({pathname:'/checkout/'});await t.login('a');
  t.run(read('checkout'));await settle();await t.checkoutSwitch();
  const signIn=t.reload();assert.equal(signIn.run('session'),null);
  await signIn.login('b');assert.deepEqual(ids(signIn),['a','b']);
  assert.equal(signIn.reload().run('session.user.id'),'b');
  assert.equal(d.events.filter(([p])=>p.includes('/logout')).length,0);
});
test('unsupported lock manager fails closed in the pilot only',async()=>{
  const d=device(),t=d.tab({locking:false});
  await assert.rejects(t.login('a'),/cannot switch/);
  assert.deepEqual(ids(t),[]);
  const ordinary=d.tab({enabled:false,locking:false});
  await ordinary.login('a');
  assert.equal(ordinary.run('session.user.id'),'a');
});
test('a new staff assignment stops a paired customer before retrying a protected request',async()=>{
  const d=device(),t=d.tab();await t.login('a');await t.add('b');
  let attempts=0;
  d.mock=({path,result})=>{
    if(path.endsWith('/test') && ++attempts===1){d.roles.a='staff';return result({},401);}
  };
  await assert.rejects(t.run("rpc('test',{})"),{code:'account_unavailable'});
  assert.equal(attempts,1);
  assert.deepEqual(ids(t),['b']);
});
test('a fresh tab cannot bypass the two-account limit via a login, callback or direct setter',async()=>{
  const d=device(),t=d.tab();await t.login('a');await t.add('b');
  const fresh=d.tab();
  await assert.rejects(fresh.login('c'),/Sign out/);
  fresh.ctx.unauthorised=d.credential('c');
  assert.throws(()=>fresh.run('setSession(unauthorised)'),{code:'session_changed'});
  assert.throws(()=>t.run('setSession({user:{id:"c"},access_token:"example"})'),{code:'session_changed'});
  assert.deepEqual(ids(t),['a','b']);
  assert.equal(fresh.run('session'),null);
  await fresh.login('b');
  assert.equal(fresh.run('session.user.id'),'b');
  assert.equal(t.run('session.user.id'),'a');
});

// Optional, offline Chromium exercise. Every request is fulfilled in memory.
// The real runtime, policy gate and checkout run with a fictional billing renderer.
if(process.env.CHROME_BIN)test('Chromium keeps tab selections separate and revokes a second tab’s open checkout',async()=>{
  const browser=await require('playwright').chromium.launch({headless:true,executablePath:process.env.CHROME_BIN,
    args:['--disable-background-networking','--disable-component-update']});
  try {
    const ctx=await browser.newContext({serviceWorkers:'block'});
    ctx.setDefaultTimeout(7000);
    const origin='https://mushavo-session-fixture.invalid',failures=[],unexpected=[],requests=[];
    ctx.on('page',page=>page.on('pageerror',error=>failures.push(error.message)));
    await ctx.route('**/*',async route=>{
      const req=route.request(),u=new URL(req.url()),p=u.pathname;
      const id=req.headers().authorization?.split('-')[1];
      if(u.origin!==origin){unexpected.push(u.origin);return route.abort();}
      if(req.resourceType()==='document')return route.fulfill({contentType:'text/html',body:
        '<!DOCTYPE html><meta name="policy-versions" content="terms privacy">'+
        '<div id="app"></div><dialog id="dialog"></dialog><div id="toast"></div>'+
        '<script>window.MUSHAVO_CONFIG={url:location.origin,key:"fictional",dualAccounts:true}</script>'+
        '<script src="/runtime.js"></script>'+
        (p!=='/checkout/'?'':'<script src="/policy-review.js"></script>'+
          '<script>function authPage(){return "<div class=auth><div class=pagehead><p></p></div></div>"}'+
          'window.workspaceBilling={load:async()=>({role:"Owner"}),checkout:async d=>{'+
          'document.getElementById("checkout-content").textContent="Owner "+d.userId+" invoice";}}</script>'+
          '<script src="/checkout.js"></script>')});
      if(['/runtime.js','/policy-review.js','/checkout.js'].includes(p))return route.fulfill({
        contentType:'application/javascript',body:read(p.slice(1,-3))});
      const json=(body,status=200)=>route.fulfill({status,json:body});
      if(p==='/auth/v1/token')return json({access_token:'access-b',refresh_token:'refresh-b',user:{id:'b',email:'b@example.invalid'}});
      if(p==='/favicon.ico')return route.fulfill({status:204});
      requests.push([p,id]);
      if(p==='/auth/v1/logout')return json({});
      if(p==='/rest/v1/rpc/app_access')return json({customer:true});
      if(p==='/rest/v1/rpc/account_context')return json({user_id:id,account_type:id==='a'?'personal':'business'});
      if(p==='/rest/v1/rpc/policy_acceptance_status')return json({user_id:id,terms_version:'terms',
        privacy_version:'privacy',accepted_at:'2026-12-30T12:00:00Z'});
      if(p==='/rest/v1/rpc/read_browser_checkout')return id==='b'?json({workspace_id:company}):json({message:'Denied'},403);
      if(p==='/rest/v1/workspaces')return json([{kind:'Business',id:company,owner_id:'b'}]);
      if(p==='/assets/mushavo-m-budget.png')return route.fulfill({status:204});
      unexpected.push(p);return route.abort();
    });
    const first=await ctx.newPage(),second=await ctx.newPage();
    await first.goto(origin+'/workspace/');
    await first.evaluate(()=>checkAccess({user:{id:'a'},access_token:'access-a',refresh_token:'refresh-a'}));
    await second.goto(origin+'/workspace/');
    await first.evaluate(()=>mushavoAccounts.add({email:'b@example.invalid',password:'fictional'}));
    await second.evaluate(()=>{void mushavoAccounts.switchTo('b');});
    await second.waitForFunction(()=>typeof session!=='undefined' && session?.user?.id==='b');
    assert.equal(await first.evaluate(()=>session.user.id),'a');
    await first.goto(origin+'/checkout/#handoff='+checkout);
    await first.getByText('Checkout unavailable',{exact:true}).waitFor();
    await first.locator('[data-checkout-switch]').click();
    await first.getByText('Owner b invoice',{exact:true}).waitFor();
    assert.equal(await first.evaluate(()=>history.state.checkoutId),checkout);
    assert.deepEqual(requests.filter(([p])=>p.endsWith('/read_browser_checkout')).map(([,id])=>id),['a','b']);
    await second.evaluate(()=>{void mushavoAccounts.signOut();});
    await first.waitForFunction(()=>typeof session!=='undefined' && !session && !document.body.innerText.includes('Owner b invoice'));
    await first.locator('.auth').waitFor();
    assert.deepEqual(await first.evaluate(()=>mushavoAccounts.list().map(row=>row.id)),['a']);
    assert.deepEqual(unexpected,[]);
    assert.deepEqual(failures,[]);
  } finally {await browser.close();}
});

// Invitation handoff uses the same cross-tab lock and two-account limit as
// normal sign-in. No browser owns a new credential until the profile is checked.
function join(t,d,id){
  t.ctx.MUSHAVO_CONFIG.businessOnboarding=true;
  t.run(read('company-session'));
  t.ctx.candidate=d.credential(id);
  return t.run('completeCompanyInvitation(candidate,"'+company+'")');
}
test('invited Personal login retains its credential and switches between both views',async()=>{
  const d=device(),t=d.tab();await t.login('a');
  const old=t.run('session.refresh_token');
  d.mock=({actor,path,result})=>actor==='a'&&path.endsWith('/account_context')?
    result({user_id:actor,account_type:'legacy',workspace_profiles:['personal','business']}):null;
  assert.equal(await join(t,d,'a'),true);
  const opened=t.reload();
  assert.equal(opened.run('session.refresh_token'),old);
  assert.equal(opened.run('session.workspaceProfile'),'business');
  assert.deepEqual(ids(opened),['business','personal']);
  assert.equal(d.tab().run('session.workspaceProfile'),'personal');
  await opened.accounts.switchTo('personal');
  assert.equal(opened.reload().run('session.workspaceProfile'),'personal');
  assert.equal(d.events.filter(([p])=>p==='/auth/v1/logout?scope=local').length,1);
});
test('a separate employee login keeps the Personal login and rejects a third slot',async()=>{
  const d=device(),t=d.tab();await t.login('a');
  assert.equal(await join(t,d,'b'),true);
  const next=t.reload();
  assert.equal(next.run('session.user.id'),'b');
  assert.deepEqual(ids(next),['a','b']);
  assert.equal(await join(next,d,'c'),false);
  assert.deepEqual(ids(next),['a','b']);
  await next.accounts.switchTo('a');
  assert.equal(next.reload().run('session.user.id'),'a');
});
test('an invitation cannot install a staff session, wrong profile or revoked account',async()=>{
  const d=device(),t=d.tab();
  assert.equal(await join(t,d,'e'),false);
  await assert.rejects(join(t,d,'a'),/Business/);
  d.mock=({path,result})=>path.endsWith('/app_access')?result({customer:false}):null;
  await assert.rejects(join(t,d,'b'));
  assert.equal(t.actions.length,0);assert.equal(d.local.length,0);
});

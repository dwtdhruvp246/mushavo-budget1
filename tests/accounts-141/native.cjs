'use strict';
// Isolated WebView simulation. The actual account controls, mobile.js, phone
// lock wrapper, routing, policy review and runtime run in Chromium. Only the
// Android plugins, native disk and remote API are simulated in this suite.
const assert=require('node:assert/strict'),{test}=require('node:test');
const fs=require('node:fs'),path=require('node:path');
const {randomUUID}=require('node:crypto');
const base=path.resolve(process.env.ANDROID_ASSETS),candidate=path.resolve(process.env.ANDROID_ASSETS);
const read=file=>fs.readFileSync(path.join(fs.existsSync(path.join(candidate,file))?candidate:base,file));
const doc=read('app.html').toString();
assert.match(doc,/application-version" content="1.3.41"/);
const terms_version='2026-12-24.1',privacy_version='2026-12-26.1';
const id=n=>'ad500000-1111-4222-8333-'+String(n).padStart(12,'0');
const people=['personal','business','personal','staff','legacy','business'].map((type,n)=>({
  id:id(n+1),type,email:['home','company','other','staff','legacy','employee'][n]+'@example.invalid'
}));
const [home,owner,other,staff,legacy,employee]=people;
const secret='Local-only-passphrase!';
const origin='https://localhost';
const company=(n,name,initials)=>({id:id(n),name,kind:'Business',plan:'Business',currency:'USD',
  paid_through:'2099-01-01',business_setup_complete:true,business_preferences:{brand:{initials,accent:n===21?'plum':'teal'}},
  owner_id:owner.id,suspended:false,seats:4,additional_currencies:[]});
const first=company(21,'Cedar Works','CW'),second=company(22,'Willow Markets','WM');
const household=who=>({id:id(30),name:'Household',kind:'Personal',owner_id:who.id,currency:'USD',plan:'Personal',
  paid_through:'2099-01-01',suspended:false,additional_currencies:[]});
const tag='mobile-login';
const mime={'.js':'application/javascript','.css':'text/css','.png':'image/png','.woff2':'font/woff2'};
const accountButton='[data-account-menu]:visible';
const savedRow=person=>'[data-account-switch="'+person.id+'"]';
const resumeRow=person=>'[data-account-resume="'+person.id+'"]';
async function make(browser,t,options={}) {

  let disk={};
  const env={events:[],requests:[],denied:new Set(),withdrawn:false,failCommit:false,...options};
  const errors=[],tokens=new Map(),used=new Set();
  const ctx=await browser.newContext({serviceWorkers:'block',hasTouch:true,viewport:{width:options.width||390,height:840}});
  ctx.setDefaultTimeout(4500);
  await ctx.routeWebSocket('**/*',ws=>{errors.push('Unexpected websocket');ws.close();});
  function loginToken(who){
    const token='fictional-'+randomUUID();
    tokens.set(token,who);
    return {user:{id:who.id,email:who.email,email_confirmed_at:'2026-11-11T00:10:00Z'},access_token:token,refresh_token:'rotate-'+token,
      expires_at:Math.floor(Date.now()/1000)+3600};
  }
  if(options.from140)disk={userId:options.from140.id,refreshToken:loginToken(options.from140).refresh_token};
  await ctx.exposeBinding('nativeTest',async(_,action,body)=>{
    env.events.push(action);
    if(action==='gate'){
      if(env.failUnlock)throw Error('locked');if(env.gateDelay)await env.gateDelay;return {};
    }
    if(action==='read')return {...disk};
    if(action==='save'){
      if(!body.userId||!body.refreshToken||typeof body.userId!=='string'||typeof body.refreshToken!=='string'||body.refreshToken.includes(secret)){
        errors.push('Bad vault payload');throw Error('Bad vault payload');
      }
      if(env.failCommit)throw Error('No storage');
      disk={userId:body.userId,refreshToken:body.refreshToken};return {};
    }
    if(action==='clear'){disk={};return {};}
    if(action==='disable')return {};if(action==='checkout'){env.checkout=body.url;return {};}
    throw Error('Unexpected bridge method');
  });
  await ctx.addInitScript(()=>{
    const listeners={};
    const listen=(event,fn)=>{(listeners[event]??=[]).push(fn);return Promise.resolve({remove(){listeners[event]=listeners[event].filter(f=>f!==fn);}});};
    window.fire=async(type,event)=>{for(const callback of listeners[type]||[])await callback(event)};
    window.Capacitor={isNativePlatform:()=>true,getPlatform:()=>'android',isPluginAvailable:key=>!!Capacitor.Plugins[key],Plugins:{
      App:{addListener:listen,minimizeApp(){},async getInfo(){return {version:'1.3.41',build:'41',id:'com.mushavobudget.app'};}},
      Browser:{open:opts=>nativeTest('checkout',opts)},MushavoPush:{addListener:listen,status:async()=>({asked:true,enabled:false,bound:false,permission:'denied'}),disable:()=>nativeTest('disable'),takeTap:async()=>({})},
      MushavoBiometric:{access:o=>nativeTest('gate',o),screenshots:async()=>({enabled:true}),status:async()=>({enabled:false,available:true})},
      MushavoSession:{read:()=>nativeTest('read'),save:o=>nativeTest('save',o),clear:o=>nativeTest('clear',o)}
    }};
  });
  await ctx.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url()),p=url.pathname;
    const deny=()=>{errors.push(req.method()+' '+p);return route.abort();};
    if(url.origin===origin){
      if(req.resourceType()==='document'){
        if(!['/app.html','/','/index.html','/workspace/','/workspace','/admin.html'].includes(p))return deny();
        return route.fulfill({contentType:'text/html;charset=utf-8',body:p==='/admin.html'?read('admin.html'):doc});
      }
      if(/^\/(?:assets\/)?[a-z0-9-]+\.(?:js|css|woff2|png)$/.test(p) && [candidate,base].some(dir=>fs.existsSync(dir+p)))
        return route.fulfill({contentType:mime[path.extname(p)],body:read(p.slice(1))});
      if(p==='/favicon.ico'||p.startsWith('/assets/'))return route.fulfill({status:204});
      return deny();
    }
    // All service requests terminate in this interceptor. Only local fixture identities exist.
    if(url.origin!=='https://bjmtgskdsuvkkseiarrk.supabase.co')return deny();
    const headers={'access-control-allow-origin':origin,'access-control-allow-headers':'*','access-control-expose-headers':'Content-Range'};
    if(req.method()==='OPTIONS')return route.fulfill({headers:{...headers,'access-control-allow-headers':req.headers()['access-control-request-headers']||'*'},status:204});
    const send=(json,status=200)=>route.fulfill({json,status,headers});
    if(p==='/rest/v1/rpc/android_release_notice')return route.fulfill({status:204,headers});
    const body=req.postDataJSON()||{};
    let who=tokens.get(req.headers().authorization?.replace('Bearer ',''));
    if(p==='/auth/v1/token'){
      const grant=url.searchParams.get('grant_type');
      if(grant==='password')who=people.find(x=>x.email===body.email && body.password===secret);
      else if(grant==='refresh_token'){
        if(used.has(body.refresh_token)){errors.push('Expired credential reused');return send({error_code:'invalid_credentials'},401);}
        who=tokens.get(body.refresh_token.replace(/^rotate-/,''));used.add(body.refresh_token);
      }
      if(!who)return deny();
      env.requests.push([grant,who.id]);
      if(env.stallLogin && who===owner)await env.stallLogin;
      return send(loginToken(who));
    }
    if(p==='/rest/v1/rpc/public_plan_comparison')return send({plans:[{plan:'Business',available:true,included_seats:5}],
       prices:[{plan:'Business',cycle:'Annual',currency:'USD',decimal_value:'50',id:id(81),included_seats:5,active:true}]});
    if(!who)return deny();
    const rpc=p.replace('/rest/v1/rpc/','');
    env.requests.push([rpc,who.id,body.p_workspace||body.p_action]);
    if(p==='/auth/v1/logout' && url.search==='?scope=local')return send({},env.revokeFailure?503:200);
    if(rpc==='app_access')return send(env.denied.has(who.id)?{customer:false}:who===staff?{staff_role:'Finance'}:{customer:true});
    if(rpc==='account_context')return send({user_id:who.id,account_type:who.type});
    if(rpc==='policy_acceptance_status')return send({user_id:who.id,terms_version,privacy_version,accepted_at:'2026-12-29T00:00:00Z'});
    if(p==='/rest/v1/workspaces'&&env.slowMembership){env.reading=true;await env.slowMembership;}
    if(p==='/rest/v1/workspaces')return send(env.blanks?[]:who===owner?(env.lostCompany?[first]:[first,second]):who===employee?
      env.withdrawn?[]:[first]:who===legacy?[household(who),{...first,owner_id:who.id}]:[household(who)]);
    if(rpc==='member_role'){
      if(who===owner && [first.id,second.id].includes(body.w))return send('Owner');
      if(who.type==='personal' && body.w===household(who).id)return send('Owner');
      return send(who===employee && !env.withdrawn && body.w===first.id?'Member':null);
    }
    if(rpc==='business_book'){
      if(!((who===owner && [first.id,second.id].includes(body.p_workspace)) ||
           (who===employee && !env.withdrawn && body.p_workspace===first.id)))return deny();
      return send({bills:[],payments:[],requests:[],income:[],budgets:[],setup:{draft:{draft_title:'Test company'}}});
    }
    if(rpc==='android_push_device'){
      if(body.p_action==='save')env.push={device:body.p_device,owner:who.id,prefs:body.p_prefs};
      if(body.p_action==='remove'){
        if(env.pushError)return send({message:'Offline'},503);
        env.push=null;
      }
      return send(env.push?.owner===who.id && env.push?.device===body.p_device?{registered:true,prefs:env.push.prefs}:{registered:false});
    }
    if(['/rest/v1/bills','/rest/v1/payments','/rest/v1/tickets'].includes(p) && who.type!=='business')
      return route.fulfill({json:[],headers:{...headers,'content-range':'*/0'}});
    if(rpc==='reports_access')return send({allowed:true,reason:'personal',server_time:new Date().toISOString(),expires_at:'2099-01-01T00:00:00Z'});
    if(rpc==='record_workspace_visit')return send(true);
    if(rpc==='business_notice_count')return send(0);
    if(rpc==='reminder_prompt')return send({show:false});
    if(rpc==='family_notifications'||rpc==='family_cleanup_paths')return send([]);
    if(rpc==='business_onboarding')return send({invitations:[],mode:env.entry||'join',email_confirmed:true,mailbox_verified:true,can_create:true});
    if(rpc==='business_orders')return send([]);
    if(rpc==='start_company_checkout' && who===owner && body.p_price===id(81) && body.p_name==='Orchard' && body.p_seats===5)return send(id(88));
    return deny();
  });

  const page=await ctx.newPage();
  page.on('pageerror',e=>{errors.push(e.message);});
  t.after(async()=>{
    if(!t.passed||errors.length) {
      console.error('fixture',t.name,env.events.slice(-22),env.requests.slice(-18).map(r=>r[0]),errors.slice(0,5));
      console.error(await page.locator('body').innerText({timeout:600}).then(s=>s.slice(0,400)).catch(()=>'(navigation)'));
    }
    await ctx.close();assert.deepEqual(errors,[]);
  });
  const start=(suffix='')=>page.goto(origin+'/app.html'+suffix);
  const menu=async()=>{
    if(await page.locator(accountButton).count())await page.locator(accountButton).first().click();
    else {await page.locator('[data-workspace-menu]').click();await page.locator('[data-manage-accounts]').click();}
    await page.locator('.identity-panel').waitFor();
  };
  const ready=async who=>{
    await page.locator(who.type==='business'?'[data-business-brand]':'#command-center').waitFor();
    assert.equal(await page.evaluate(()=>session.user.id),who.id);
    await page.waitForFunction(()=>!document.body.inert && !pendingAccountWrites);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  };
  async function submit(form,who){
    await form.locator('[name=email]').fill(who.email);
    await form.locator('[name=password]').fill(secret);
    await form.locator('[type=submit]').click();
  }
  const login=async(who=home)=>{await submit(page.locator('#'+tag),who);await ready(who);};
  const add=async(who=owner)=>{
    await menu();await page.locator('[data-account-add]').click();
    await submit(page.locator('[data-account-form]'),who);
    await page.locator(savedRow(who)).waitFor();
  };
  const change=async who=>{await page.locator(savedRow(who)).click();await ready(who);};

  const clean=async()=>{
    const checks=await page.evaluate(()=>[JSON.stringify(localStorage),JSON.stringify(sessionStorage)].map(s=>!/fictional-|rotate-|passphrase|mb\.account\.v2|mb\.session|@example\.invalid/.test(s)));
    assert.deepEqual(checks,[true,true],'session data must remain in native vault');
  };
  await start(options.initial);
  return {page,env,menu,login,add,change,ready,clean,start,submit,hasVault:()=>!!disk.refreshToken};
}
test('1.3.41 built assets, isolated Android WebView simulation',async t=>{
  const browser=await require('playwright').chromium.launch({executablePath:process.env.CHROME_BIN,headless:true,
    args:['--disable-background-networking','--disable-component-update','--host-resolver-rules=MAP * ~NOTFOUND']});
  t.after(()=>browser.close());
  await t.test('1.3.40 legacy native credential upgrades and cold restore',async sub=>{
    const {page,env,ready,start,clean,hasVault}=await make(browser,sub,{from140:home});
    await ready(home);assert.ok(hasVault());await clean();
    assert.ok(env.events.indexOf('gate')>=0 && env.events.indexOf('gate')<env.events.indexOf('read'));
    assert.ok(env.requests.some(r=>r[0]==='refresh_token'&&r[1]===home.id));
    assert.equal(env.requests.filter(r=>r[0]==='password').length,0);
    await start();await ready(home);await clean();
  });
  await t.test('Personal login, add Business, switch, cold restore, return, sign out and explicit resume',async sub=>{
    const {page,env,login,ready,menu,add,change,start,clean,hasVault}=await make(browser,sub);
    await login();await clean();await add();await clean();
    assert.equal(await page.evaluate(()=>session.user.id),home.id);
    await change(owner);await clean();
    await page.locator('[data-company-picker]').selectOption(second.id);
    await page.locator('[data-business-brand][data-accent=teal]').waitFor();
    await start();await ready(owner);await clean();
    assert.equal(await page.locator('[data-company-picker]').inputValue(),second.id);
    await menu();await change(home);await clean();
    assert.equal(await page.locator('[data-business-brand]').count(),0);
    await menu();await page.locator('[data-account-out]').click();await page.locator(resumeRow(owner)).waitFor();
    assert.equal(await page.locator('#command-center,[data-business-brand]').count(),0);
    await page.locator(resumeRow(owner)).click();await ready(owner);
    assert.deepEqual(env.requests.filter(x=>x[0]==='password').map(x=>x[1]),[home.id,owner.id]);
    await menu();await page.locator('[data-account-out]').click();await page.locator('#mobile-login').waitFor();
    assert.ok(!hasVault());await clean();await start();await page.locator('#mobile-login').waitFor();
    assert.equal(await page.locator('[data-account-resume]').count(),0);
    
  });
  await t.test('Legacy owner retains household and Business with one login',async sub=>{
    const {page,ready,clean}=await make(browser,sub,{from140:legacy});
    await ready(legacy);
    assert.equal(await page.locator('[data-account-menu],[data-manage-accounts]').count(),0);
    assert.deepEqual(await page.evaluate(()=>data.spaces.map(s=>s.kind).sort()),['Business','Personal']);
    await clean();
  });
  await t.test('Employee sees exactly their assigned company',async sub=>{
    const {page,ready,clean}=await make(browser,sub,{from140:employee,width:320});
    await ready(employee);
    assert.equal(await page.locator('[data-company-picker],[data-brand-open]').count(),0);
    assert.equal(await page.evaluate(()=>data.w.id),first.id);await clean();
  });
  await t.test('Business signup without a workspace opens invitations and a new-company checkout in the browser only',async sub=>{
    const {page,env,clean,start}=await make(browser,sub,{from140:owner,blanks:true,initial:'?business=join'});
    await page.locator('.company-entry h1').waitFor();
    assert.equal(await page.locator('.company-entry h1').innerText(),'Business invitations');
    await page.locator('.company-tabs a[href*="business=create"]').click();
    await page.locator('[name=companyName]').fill('Orchard');
    await page.locator('[data-form=company-start] [type=submit]').click();
    await page.getByText('Checkout opened.',{exact:false}).waitFor();
    assert.equal(env.checkout,'https://mushavobudget.com/checkout/#handoff='+id(88));
    await clean();
  });
  await t.test('First sign-out of both accounts clears vault and rechecks selection',async sub=>{
    const {page,env,ready,menu,add,clean,hasVault}=await make(browser,sub,{from140:home});
    await ready(home);await add();
    page.on('dialog',d=>d.accept());
    await page.locator('[data-account-all]').click();
    await page.locator('#mobile-login').waitFor();
    assert.equal(await page.locator('[data-account-resume]').count(),0);
    assert.equal(env.requests.filter(r=>r[0]==='/auth/v1/logout').length,2);
    assert.ok(!hasVault());await clean();
  });
  await t.test('Background employee loses membership and does not see old data during revalidation',async sub=>{
    const {page,ready,env,clean}=await make(browser,sub,{from140:employee});
    await ready(employee);
    await page.evaluate(()=>fire('appStateChange',{isActive:false}));
    const brand=page.locator('[data-business-brand]');
    assert.equal(await brand.isVisible(),false,'App must hide in background');
    env.withdrawn=true;
    let release;
    env.slowMembership=new Promise(r=>release=r);
    const returned=page.evaluate(()=>fire('appStateChange',{isActive:true})).catch(()=>{});
    for(let n=0;n<100&&!env.reading;n++)await new Promise(r=>setTimeout(r,30));
    let visible;
    try{visible=await brand.isVisible();}finally{release();}
    await returned;
    await page.waitForTimeout(120);
    assert.ok(env.reading,'No membership revalidation');
    assert.equal(visible,false,'Old company visible while checking membership');
    await brand.waitFor({state:'hidden'});
    await clean();
  });
  await t.test('Unlock precedes vault and account data access on the actual app.html entry',async sub=>{
    let release;
    const gateDelay=new Promise(r=>release=r);
    const {env,page,ready,clean}=await make(browser,sub,{from140:owner,gateDelay});
    try{
      assert.deepEqual(env.events,['gate']);
      assert.equal(await page.locator('[data-business-brand],#mobile-login').count(),0);
      assert.equal(env.requests.length,0);
    }finally{release();}
    await ready(owner);await clean();
  });
  await t.test('Current employee can resume after role recheck',async sub=>{
    const {page,ready,env}=await make(browser,sub,{from140:employee});
    await ready(employee);
    const count=()=>env.requests.filter(r=>r[0]==='member_role').length;
    const initial=count();
    await page.evaluate(()=>fire('appStateChange',{isActive:false}));
    await page.evaluate(()=>fire('appStateChange',{isActive:true}));
    await ready(employee);
    assert.ok(count()>initial);
  });
});

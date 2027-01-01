'use strict';
// Real sign-in, account menu, Android session controller, navigation, staff
// challenge and policy screens. Host APIs and data are strictly fictional.
const {test}=require('node:test'),assert=require('node:assert/strict');
const path=require('node:path'),fs=require('node:fs'),{randomUUID}=require('node:crypto');
const origin='https://localhost';
const id=n=>'eb600000-1111-4222-8333-'+String(n).padStart(12,'0');
const people=['personal','business','legacy','staff','staff','business','personal'].map((type,n)=>({
  id:id(n+1),type,email:['private','company','mixed','mixed.owner','console','employee','private.two'][n]+'@example.invalid'
}));
const [home,owner,mixed,admin,staff,employee,other]=people;
const pass='Example-password-76';
const ps='personal',bs='business';
const profileName=mode=>mode===ps?'Personal & Family':'Business';
function checkMissing(message,mode){
  assert.ok(message.startsWith('No '+profileName(mode)+' workspace is linked to this email.'),message);
  assert.doesNotMatch(message,/already signed in/i);
}
const primary={id:id(110),name:'Cedar Works',kind:'Business',plan:'Business',currency:'USD',paid_through:'2099-01-01',
  business_setup_complete:true,business_preferences:{brand:{initials:'CW',accent:'plum'}},suspended:false,seats:4,additional_currencies:[]};
const second={...primary,id:id(111),name:'Orchid Company',business_preferences:{brand:{initials:'OC',accent:'teal'}}};
const personal={id:id(210),name:'Household private',kind:'Personal',plan:'Personal',currency:'USD',paid_through:'2099-01-01',
  suspended:false,additional_currencies:[]};
const family={...personal,id:id(211),kind:'Family',plan:'Family',name:'Sage Family'};
const mime={'.js':'application/javascript','.css':'text/css','.woff2':'font/woff2','.png':'image/png','.svg':'image/svg+xml','.ico':'image/x-icon'};
const switches=v=>'[data-account-switch="'+v+'"]';
const credentials='input[name="workspace_profile"]';
const alert=f=>f.locator('[role=alert]:visible').first();
async function fixture(browser,t,native,options={}){
  const dir=path.resolve(native?process.env.ANDROID_ASSETS:process.env.WEB_ASSETS);
  const read=name=>fs.readFileSync(path.join(dir,name));
  const domain=new URL(read('config.js').toString().match(/"url"\s*:\s*"([^"]+)"/)[1]).origin;
  const loginId=native?'#mobile-login':'#auth-login';
  const events=[],errors=[],calls=[],tickets=new Map(),rotated=new Set(),revoked=new Set();
  const env={events,calls,missing:new Set(),failCommit:false,...options};
  const pair=who=>who===mixed||who===admin;
  function profiles(who){
    if(pair(who))return [ps,bs].filter(p=>!env.missing.has(p));
    if(who===staff)return [];
    return [who.type];
  }
  function workspaces(who){
    const list=[];
    if(profiles(who).includes(ps))list.push({...personal,owner_id:who.id},{...family,owner_id:who.id});
    if(profiles(who).includes(bs)){
      list.push({...primary,owner_id:who===employee?owner.id:who.id});
      if(who!==employee)list.push({...second,owner_id:who.id});
    }
    return list;
  }
  const ctx=await browser.newContext({serviceWorkers:'block',viewport:{width:env.width||(native?390:1300),height:832},
    reducedMotion:'reduce',isMobile:native,hasTouch:native||env.width<600});
  ctx.setDefaultTimeout(Number(process.env.PROFILE_TIMEOUT||9500));
  await ctx.routeWebSocket('**/*',ws=>{errors.push('Unexpected web socket');ws.close();});
  ctx.on('page',p=>p.on('pageerror',e=>errors.push(e.message)));
  function issue(who,verified=false){
    const token='local-'+randomUUID();
    tickets.set(token,{who,verified});
    return {access_token:token,refresh_token:'rotate-'+token,expires_at:Math.floor(Date.now()/1000)+3600,
      user:{id:who.id,email:who.email,email_confirmed_at:'2026-12-01T00:00:00Z'}};
  }
  let disk={};
  if(native){
    if(env.previous)disk={userId:mixed.id,refreshToken:'mb2:'+JSON.stringify({v:2,id:mixed.id,rows:[
      {user:{id:mixed.id,email:mixed.email},accountType:mixed.type,refresh_token:issue(mixed).refresh_token}]})};
    await ctx.exposeBinding('offlineHost',async(_,action,body)=>{
      events.push(action);
      if(action==='gate')return {};
      if(action==='read')return {...disk};
      if(action==='save'){
        if(!body?.userId || !body?.refreshToken || body.refreshToken.length>8192 || body.refreshToken.includes(pass)){
          errors.push('Unexpected native store content');throw Error('Invalid native record');
        }
        if(env.failCommit)throw Error('Fixture storage unavailable');
        disk={userId:body.userId,refreshToken:body.refreshToken};return {};
      }
      if(action==='clear'){disk={};return {};}
      if(action==='disable')return {};
      throw Error('Unexpected bridge method');
    });
    await ctx.addInitScript(()=>{
      const listeners={};
      const listen=(event,fn)=>{(listeners[event]??=[]).push(fn);return Promise.resolve({remove(){
        listeners[event]=listeners[event].filter(f=>f!==fn);
      }});};
      window.fire=async(event,payload)=>{for(const fn of listeners[event]||[])await fn(payload);};
      window.Capacitor={isNativePlatform:()=>true,getPlatform:()=>'android',isPluginAvailable:k=>!!Capacitor.Plugins[k],Plugins:{
        App:{addListener:listen,minimizeApp(){},async getInfo(){return {version:'1.3.44',build:'44',id:'com.mushavobudget.app'};}},
        MushavoPush:{addListener:listen,status:async()=>({asked:true,enabled:false,bound:false,permission:'denied'}),
          disable:()=>offlineHost('disable'),takeTap:async()=>({})},
        MushavoBiometric:{access:o=>offlineHost('gate',o),screenshots:async()=>({enabled:true}),status:async()=>({enabled:false,available:true})},
        MushavoSession:{read:()=>offlineHost('read'),save:o=>offlineHost('save',o),clear:o=>offlineHost('clear',o)}
      }};
    });
  }else if(env.previous){
    await ctx.addInitScript(s=>{
      if(location.origin==='https://localhost' && window===window.top && !sessionStorage.getItem('prior')){
        localStorage.setItem('mb.account.v2.'+s.user.id,JSON.stringify(s));
        sessionStorage.setItem('mb.active.v2',s.user.id);
        sessionStorage.setItem('prior','yes');
      }
    },{...issue(mixed),appAccess:{customer:true},accountType:'legacy'});
  }
  await ctx.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url()),p=url.pathname;
    const deny=()=>{errors.push(req.method()+' '+p);return route.abort();};
    if(url.origin===origin){
      if(req.resourceType()==='document'){
        if(!native&&p==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><a href="/sign-in/">Sign in</a>'});
        const adminPath=['/admin/','/admin','/admin.html'].includes(p);
        if(!adminPath&&!['/app.html','/','/index.html','/workspace/','/workspace','/sign-in','/sign-in/'].includes(p))return deny();
        const html=native?(adminPath?'admin.html':'app.html'):(adminPath?'admin/index.html':p.startsWith('/workspace')?'workspace/index.html':'app.html');
        const body=read(html).toString().replace(/<link rel="preconnect"[^>]*>/g,'').replace(/<script[^>]*src="\/(?:release-update|pwa-install)\.js"><\/script>/g,'');
        return route.fulfill({contentType:'text/html;charset=utf-8',body});
      }
      if(/^\/(?:assets\/)?[a-zA-Z0-9._-]+\.(?:js|css|woff2|png|svg|ico)$/.test(p) && fs.existsSync(path.join(dir,p)))
        return route.fulfill({contentType:mime[path.extname(p)],body:read(p)});
      if(p==='/favicon.ico'||p.startsWith('/assets/'))return route.fulfill({status:204});
      return deny();
    }
    if(url.origin!==domain)return deny();
    const headers={'access-control-allow-origin':origin,'access-control-allow-headers':'*','access-control-expose-headers':'Content-Range'};
    if(req.method()==='OPTIONS')return route.fulfill({headers:{...headers,'access-control-allow-headers':req.headers()['access-control-request-headers']||'*'},status:204});
    const send=(json,status=200)=>route.fulfill({json,status,headers});
    if(p==='/rest/v1/rpc/android_release_notice')return route.fulfill({status:204,headers});
    const body=req.postDataJSON()||{},token=req.headers().authorization?.replace('Bearer ','');
    if(p==='/auth/v1/token'){
      const grant=url.searchParams.get('grant_type');
      if(grant==='password'){
        const who=people.find(person=>person.email===body.email.toLowerCase());
        calls.push({rpc:'password',uid:who?.id});
        if(!who||body.password!==pass)return send({error_code:'invalid_credentials',msg:'Invalid credentials.'},400);
        return send(issue(who));
      }
      if(grant==='refresh_token'){
        const old=body.refresh_token.replace(/^rotate-/,'');
        if(rotated.has(old)||revoked.has(old))return deny();
        const ticket=tickets.get(old);if(!ticket)return deny();
        rotated.add(old);calls.push({rpc:'refresh',uid:ticket.who.id});
        return send(issue(ticket.who,ticket.verified));
      }
      return deny();
    }
    if(p==='/rest/v1/rpc/public_plan_comparison')return send({plans:[],prices:[]});
    const ticket=tickets.get(token);
    if(!ticket||revoked.has(token))return deny();
    const {who,verified}=ticket;
    const challenge=who===admin&&!verified&&!env.noMfa;
    const rpc=p.replace('/rest/v1/rpc/','');
    const request={rpc,uid:who.id,verified,role:who.type,scope:body.w||body.p_workspace,where:url.search};
    calls.push(request);
    if(p==='/auth/v1/logout' && url.search==='?scope=local'){revoked.add(token);return send({});}
    if(p==='/auth/v1/user'){
      const factors=[{id:id(901),factor_type:'totp',status:'verified'}];
      if(env.multi)factors.push({id:id(903),factor_type:'totp',status:'verified',friendly_name:'Other authenticator'},
        {id:id(904),factor_type:'totp',status:'unverified'});
      return send({id:who.id,email:who.email,factors});
    }
    const factorPath='/auth/v1/factors/'+id(env.multi?903:901);
    if(p===factorPath+'/challenge')return send({id:id(902)});
    if(p===factorPath+'/verify'){
      if(body.code!=='216730'||body.challenge_id!==id(902))return send({message:'Invalid code'},400);
      return send(issue(who,true));
    }
    if(rpc==='app_access')return send({customer:who!==staff,staff_role:challenge?null:who===staff?'Support':who===admin?'Super Admin':null,
      ...(challenge?{staff_mfa_required:true}:{})});
    if(rpc==='account_context'){
      if(env.offline)return send({message:'Unable to verify workspace.'},503);
      const scoped=who===admin&&env.noScope?undefined:challenge?[]:profiles(who);
      return send({user_id:who.id,account_type:who.type,workspace_profiles:scoped});
    }
    if(challenge)return send({message:'Verify your staff sign-in.',details:'staff_mfa_required'},403);
    if(rpc==='policy_acceptance_status')return send({user_id:who.id,terms_version:'2026-12-24.1',privacy_version:'2026-12-26.1',accepted_at:'2026-12-29T00:00:00Z'});
    if(p==='/rest/v1/workspaces')return send(workspaces(who));
    if(rpc==='member_role'){
      const selected=workspaces(who).find(w=>w.id===body.w);
      return send(!selected?null:selected.owner_id===who.id?'Owner':'Member');
    }
    if(rpc==='business_book'){
      if(!workspaces(who).some(w=>w.kind==='Business'&&w.id===body.p_workspace))return deny();
      return send({bills:[],payments:[],requests:[],income:[],budgets:[],setup:{draft:{draft_title:'Example company'}}});
    }
    if(rpc==='android_push_device')return send({registered:false});
    if(['/rest/v1/bills','/rest/v1/payments','/rest/v1/tickets'].includes(p) && who.type!==bs)
      return route.fulfill({json:[],headers:{...headers,'content-range':'*/0'}});
    if(rpc==='reports_access')return send({allowed:true,reason:'personal',server_time:new Date().toISOString(),expires_at:'2099-01-01T00:00:00Z'});
    if(rpc==='record_workspace_visit')return send(true);
    if(rpc==='business_notice_count')return send(0);
    if(rpc==='reminder_prompt')return send({show:false});
    if(rpc==='family_notifications'||rpc==='family_cleanup_paths')return send([]);
    if(rpc==='business_onboarding'||rpc==='business_orders')return deny();
    return deny();
  });
  const page=await ctx.newPage();
  t.after(async()=>{
    if(!t.passed||errors.length) {
      console.error('fixture',t.name,env.events.slice(-12),calls.slice(-16).map(r=>r.rpc),errors.slice(0,7));
      console.error(await page.locator('body').innerText({timeout:600}).then(s=>s.slice(0,420)).catch(()=>'(navigation)'));
    }
    await ctx.close();assert.deepEqual(errors,[]);
  });
  const start=(suffix='')=>page.goto(origin+(native?'/app.html':env.previous?'/workspace/':'/sign-in/')+suffix);
  const loginForm=page.locator(loginId);
  const fit=async()=>{
    const overflow=await page.evaluate(()=>[document.documentElement,...document.querySelectorAll('dialog[open],.workspace-toggle label')]
      .filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>[el.nodeName,el.clientWidth,el.scrollWidth]));
    assert.deepEqual(overflow,[]);
  };
  const shot=async name=>{
    if(!process.env.SHOTS_DIR)return;
    const filename=(native?'Android':'Web')+'-'+page.viewportSize().width+'-'+name+'.png';
    await page.screenshot({path:path.join(process.env.SHOTS_DIR,filename),animations:'disabled'});
  };
  const clean=async()=>{
    const dump=await page.evaluate(()=>[JSON.stringify(localStorage),JSON.stringify(sessionStorage)].join(' '));
    assert.ok(!dump.includes(pass),'no saved password');
    if(native)assert.ok(!/local-[0-9a-f]{8}-|rotate-|mb\.account\.v2|mb\.session|@example\.invalid/.test(dump),'native credentials only in vault');
  };
  async function saved(...expected){
    const rows=native?(disk.refreshToken?JSON.parse(disk.refreshToken.slice(4)).rows:[]):
      await page.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith('mb.account.v2.')).map(k=>JSON.parse(localStorage[k])));
    assert.deepEqual(rows.map(r=>r.user.id).sort(),expected.map(w=>w.id).sort());
    for(const row of rows){
      assert.ok(!row.pendingProfile,'no pending MFA saved as a second login');
      if(native)assert.ok(!row.appAccess&&!row.access_token,'no role or bearer token in the phone vault');
      if(row.user.id===admin.id){
        if(!env.noMfa)assert.equal(tickets.get(row.refresh_token.replace(/^rotate-/,''))?.verified,true);
        assert.deepEqual(row.savedProfiles,[bs]);
      }
    }
    await clean();
  }
  const menu=async()=>{
    const button=page.locator('[data-account-menu]:visible');
    if(await button.count())await button.first().click();
    else {await page.locator('[data-workspace-menu]').click();await page.locator('[data-manage-accounts]').click();}
    await page.locator('.identity-panel').waitFor();
  };
  async function ready(who,mode=who.type){
    await page.locator(mode===bs?'[data-business-brand]':'#command-center').first().waitFor();
    await page.waitForFunction(()=>!document.body.inert && !pendingAccountWrites);
    const actual=await page.evaluate(()=>({uid:session.user.id,raw:session.accountType,active:session.workspaceProfile||session.accountType,
      saved:session.savedProfiles,kinds:data.spaces.map(r=>r.kind),kind:data.w.kind}));
    assert.equal(actual.uid,who.id);
    assert.equal(actual.raw,who.type);
    assert.equal(actual.active,mode);
    if(pair(who))assert.ok(actual.saved.includes(mode));
    assert.ok(actual.kinds.length && actual.kinds.every(k=>(k==='Business')===(mode===bs)),'only selected workspace type is present');
    assert.equal(actual.kind==='Business',mode===bs);
    if(mode===bs){
      assert.equal(await page.locator('#command-center').count(),0);
      assert.equal(actual.kinds.length,who===employee?1:2);
    }else assert.equal(await page.locator('[data-business-brand]').count(),0);
    await clean();await fit();
  }
  async function select(form,mode){
    await form.waitFor();
    assert.deepEqual(await form.locator(credentials).evaluateAll(list=>list.map(el=>el.value)),[ps,bs]);
    const option=form.locator(credentials+'[value="'+mode+'"]');
    await option.locator('..').click();
    assert.ok(await option.isChecked());
    await fit();
  }
  async function submit(form,who,mode,password=pass){
    await select(form,mode);
    const email=form.locator('[name=email]');
    if(await email.isEditable())await email.fill(who.email);
    else assert.equal(await email.inputValue(),who.email);
    await form.locator('[name=password]').fill(password);
    await form.locator('[type=submit]').click();
  }
  const login=async(who,mode=who.type)=>{await submit(loginForm,who,mode);await ready(who,mode);};
  const openForm=async()=>{
    await menu();await page.locator('[data-account-add]').click();
    const form=page.locator('[data-account-form]');await form.waitFor();return form;
  };
  const add=async(who,mode=who.type)=>{
    const form=await openForm();
    await submit(form,who,mode);
    await page.locator(switches(pair(who)?mode:who.id)).waitFor();
    await fit();await clean();
  };
  const change=async(who,mode=who.type)=>{
    await page.locator(switches(pair(who)?mode:who.id)).click();await ready(who,mode);
  };
  async function switchLogin(who,mode=who.type){
    const target=page.locator(switches(who.id));
    await target.waitFor();
    assert.ok((await target.innerText()).includes(profileName(mode)));
    assert.equal(await page.locator('[data-account-add]').count(),0,'both slots occupied');
    const slots=await page.evaluate(()=>mushavoAccounts.list());
    assert.equal(slots.length,2);
    assert.equal(slots.filter(r=>r.active).length,1);
    assert.ok(slots.some(r=>r.id===who.id&&!r.active&&r.accountType===mode));
    await target.click();await ready(who,mode);
    assert.equal(await page.evaluate(()=>session.appAccess.staff_role||null),who===admin?'Super Admin':null);
    if(pair(who))assert.deepEqual(await page.evaluate(()=>session.savedProfiles),[mode]);
  }
  const signedOut=async()=>{
    // Do not tear down a WebView that is still signing out. Confirm the app
    // has returned to sign-in before simulating the next cold start.
    if(native)await loginForm.waitFor();
    else await page.waitForURL(url=>!url.pathname.startsWith('/workspace'));
    await start();await loginForm.waitFor();
    assert.equal(await page.locator('[data-account-resume],#command-center,[data-business-brand]').count(),0);
    if(native)assert.ok(!disk.refreshToken);
    await clean();
  };
  await start(env.initial);
  return {page,ctx,env,calls,loginForm,login,openForm,add,change,switchLogin,saved,menu,submit,start,signedOut,ready,select,shot,fit,clean,hasVault:()=>!!disk.refreshToken};
}
for(const native of [false,true]){
 const build=native?'Android':'Web';
 if(process.env.BUILD && build!==process.env.BUILD)continue;
 test(build+' simulated sign-in and account switching',async t=>{
  const browser=await require('playwright').chromium.launch({executablePath:process.env.CHROME_BIN,headless:true,
    args:['--disable-background-networking','--disable-component-update','--host-resolver-rules=MAP * ~NOTFOUND']});
  t.after(()=>browser.close());
  const run=async(label,options,fn)=>{
    if(process.env.CASE&&!new RegExp(process.env.CASE,'i').test(label))return;
    await t.test(label,async sub=>fn(await fixture(browser,sub,native,options)));
  };
  await run('shared flow at 320px, add Business, restore, switch back, sign out',{width:320},async f=>{
    const {page,calls,select,loginForm,shot,login,openForm,submit,change,ready,menu,signedOut}=f;
    await select(loginForm,ps);await shot('sign-in');await login(mixed,ps);
    assert.equal(calls.filter(r=>r.rpc==='business_book').length,0);
    const form=await openForm();
    assert.equal(await form.locator(credentials+':checked').inputValue(),bs);await shot('add');
    assert.equal(await form.locator('[name=email]').inputValue(),mixed.email);
    assert.ok(await form.locator('[name=email]').isEditable());
    await submit(form,mixed,bs);
    await page.locator(switches(bs)).waitFor();
    assert.equal(await page.locator('[data-account-add]').count(),0);
    assert.equal(await page.evaluate(()=>session.workspaceProfile),ps);
    await change(mixed,bs);
    await page.locator('[data-company-picker]').selectOption(second.id);
    await page.locator('[data-business-brand][data-accent=teal]').waitFor();
    await page.reload();await ready(mixed,bs);
    assert.equal(await page.locator('[data-company-picker]').inputValue(),second.id);
    await menu();await change(mixed,ps);
    assert.deepEqual(calls.filter(r=>r.rpc==='password').map(r=>r.uid),[mixed.id,mixed.id]);
    await menu();await page.locator('[data-account-out]').click();await signedOut();
  });
  await run('Business first, duplicate selection and failed password keep session intact',{},async f=>{
    const {page,calls,login,openForm,submit,change,menu,shot,select,loginForm,clean}=f;
    await select(loginForm,bs);await shot('sign-in');await login(mixed,bs);
    assert.equal(calls.filter(r=>r.rpc==='/rest/v1/bills').length,0);
    const form=await openForm();
    assert.equal(await form.locator(credentials+':checked').inputValue(),ps);
    await shot('add');
    await submit(form,mixed,bs);
    await alert(form).waitFor();assert.match(await alert(form).innerText(),/other|already/i);
    assert.equal(calls.filter(r=>r.rpc==='password').length,1,'already active type is not a second login');
    await submit(form,mixed,ps,'incorrect-password');
    await alert(form).filter({hasText:/password|incorrect|invalid/i}).waitFor();
    assert.equal(await form.locator('[name=password]').inputValue(),'');
    assert.deepEqual(await page.evaluate(()=>session.savedProfiles),[bs]);await clean();
    await submit(form,mixed,ps);await page.locator(switches(ps)).waitFor();
    await change(mixed,ps);await menu();await change(mixed,bs);
    assert.equal(calls.filter(r=>r.rpc==='password').length,3);
  });
  for(const [current,alternate] of [[home,owner],[owner,home]]){
    await run(current.type+' same email distinguishes missing workspace and duplicate at 320px',{width:320},async f=>{
      const {page,calls,login,openForm,select,submit,change,fit,clean}=f;
      await login(current);
      const form=await openForm();
      const same={email:'  '+current.email.toUpperCase()+'  '};
      for(const mode of [alternate.type,current.type,alternate.type]){
        await select(form,mode);
        assert.equal(await alert(form).count(),0,'changing the toggle clears the previous error');
        await submit(form,same,mode);
        await alert(form).waitFor();
        await page.waitForFunction(()=>!document.querySelector('[data-account-form][aria-busy]'));
        const message=await alert(form).innerText();
        if(mode===current.type){
          assert.match(message,/already signed in/i);
          assert.ok(message.includes(profileName(mode)),message);
        }else checkMissing(message,mode);
        assert.equal(await form.locator('[name=password]').inputValue(),'');
        assert.equal(await page.locator('[data-account-switch]').count(),0);
        assert.deepEqual(await page.evaluate(()=>[session.user.id,session.workspaceProfile||session.accountType]),[current.id,current.type]);
        assert.deepEqual(calls.filter(r=>r.rpc==='password').map(r=>r.uid),[current.id]);
        assert.equal(calls.filter(r=>r.rpc==='/auth/v1/logout').length,0);
        await clean();await fit();
      }
      await form.locator('[name=email]').fill(alternate.email);
      assert.equal(await alert(form).count(),0,'editing the email clears the previous error');
      await submit(form,alternate,alternate.type);
      await page.locator(switches(alternate.id)).waitFor();
      assert.equal(await page.evaluate(()=>session.user.id),current.id);
      await change(alternate);
      assert.deepEqual(calls.filter(r=>r.rpc==='password').map(r=>r.uid),[current.id,alternate.id]);
      assert.equal(calls.filter(r=>r.rpc==='/auth/v1/logout').length,0);
    });
    await run(current.type+' single-purpose login rejects wrong type and allows correction',{width:390},async f=>{
      const {calls,loginForm,login,submit,select}=f;
      await submit(loginForm,current,alternate.type,'incorrect-password');
      await alert(loginForm).waitFor();
      assert.doesNotMatch(await alert(loginForm).innerText(),/Business|Personal|workspace|linked to this email/i);
      await submit(loginForm,current,alternate.type);
      await alert(loginForm).filter({hasText:/workspace is linked/}).waitFor();
      const message=await alert(loginForm).innerText();
      checkMissing(message,alternate.type);
      await select(loginForm,current.type);
      assert.equal(await alert(loginForm).count(),0,'correcting the workspace clears the sign-in error');
      assert.ok(message.includes(profileName(current.type)),message);
      assert.ok(!calls.some(c=>c.rpc==='/rest/v1/workspaces'));
      assert.equal(calls.filter(r=>r.rpc==='/auth/v1/logout').length,1);
      await login(current);
    });
  }
  await run('separate emails still add, switch, reload, return and sign out independently',{},async f=>{
    const {page,calls,login,add,ready,menu,change,signedOut}=f;
    await login(home);await add(owner);
    assert.equal(await page.evaluate(()=>session.user.id),home.id);
    await change(owner);await page.reload();await ready(owner);
    await menu();await change(home);
    await menu();await page.locator('[data-account-out]').click();
    await page.locator('[data-account-resume="'+owner.id+'"]').click();await ready(owner);
    assert.deepEqual(calls.filter(r=>r.rpc==='password').map(r=>r.uid),[home.id,owner.id]);
    await menu();await page.locator('[data-account-out]').click();await signedOut();
  });
  await run('different email adds admin Business only after MFA, switches and signs out independently',{width:320},async f=>{
    const {page,login,openForm,submit,switchLogin,saved,menu,calls,ready,signedOut,shot,fit}=f;
    await login(home);
    const form=await openForm();
    const password=form.locator('[name=password]'),code=form.locator('[name=code]');
    const settled=()=>page.waitForFunction(()=>!document.querySelector('[data-account-form][aria-busy]'));
    async function verify(value){
      await code.fill(value);await form.locator('[type=submit]').click();
      await settled();
    }
    async function pending(){
      await settled();await saved(home);
      assert.equal(await page.evaluate(()=>session.user.id),home.id);
      assert.equal(await password.inputValue(),'');
      assert.ok(await password.isHidden());
      assert.equal(await password.evaluate(el=>el.required),false);
      assert.equal(await page.locator('[data-account-switch]').count(),0);
      assert.deepEqual(await page.evaluate(()=>mushavoAccounts.list().map(r=>r.id)),[home.id]);
      assert.ok(!calls.some(r=>r.uid===admin.id && r.rpc==='/rest/v1/workspaces'));
      assert.ok(!calls.some(r=>r.rpc==='/auth/v1/logout'));
      assert.ok(await code.isVisible(),await form.innerText());
      assert.equal(await code.inputValue(),'');
    }
    await submit(form,admin,bs);
    await pending();await fit();await shot('add-business-verification');
    assert.equal(await page.evaluate(async id=>{
      try{await mushavoAccounts.switchTo(id);return true;}catch{return false;}
    },admin.id),false,'a pending login cannot be opened');
    await verify('000000');
    await pending();await alert(form).waitFor();
    assert.doesNotMatch(await alert(form).innerText(),/password/i);
    assert.ok(calls.some(r=>r.uid===admin.id && r.rpc.endsWith('/verify')));
    await verify('216730');
    await page.locator(switches(admin.id)).waitFor();
    assert.deepEqual(calls.filter(r=>r.rpc==='password').map(r=>r.uid),[home.id,admin.id]);
    assert.ok(calls.filter(r=>r.rpc.endsWith('/challenge')||r.rpc.endsWith('/verify')).every(r=>r.uid===admin.id));
    assert.equal(await page.evaluate(()=>session.user.id),home.id);
    assert.equal(await page.evaluate(()=>session.appAccess.staff_role||null),null);
    await saved(home,admin);
    await switchLogin(admin,bs);await page.reload();await ready(admin,bs);
    await menu();await switchLogin(home);
    await menu();await page.locator('[data-account-out]').click();
    await page.locator('[data-account-resume="'+admin.id+'"]').click();await ready(admin,bs);await saved(admin);
    const dataCalls=calls.filter(r=>r.uid===admin.id && ['/rest/v1/workspaces','business_book','/rest/v1/bills'].includes(r.rpc));
    assert.ok(dataCalls.some(r=>r.rpc==='business_book'));
    assert.ok(dataCalls.every(r=>r.verified && r.rpc!=='/rest/v1/bills'));
    await menu();await page.locator('[data-account-out]').click();await signedOut();
  });
  await run('different email cancels pending MFA on Back to accounts and revokes only the candidate',{},async f=>{
    const {page,login,openForm,submit,saved,calls,ready}=f;
    await login(home);
    const form=await openForm();
    await submit(form,admin,bs);await form.locator('[name=code]').waitFor();
    assert.ok(!calls.some(r=>r.rpc==='/auth/v1/logout'));
    await Promise.all([
      page.waitForResponse(r=>new URL(r.url()).pathname==='/auth/v1/logout' && r.request().method()==='POST'),
      form.locator('[data-account-back]').click()
    ]);
    await page.locator('[data-account-add]').waitFor();
    assert.deepEqual(calls.filter(r=>r.rpc==='/auth/v1/logout').map(r=>r.uid),[admin.id]);
    assert.equal(await page.locator('[data-account-switch],[data-account-form]').count(),0);
    await saved(home);await ready(home);
  });
  await run('unverified admin sign-in times out without losing Personal',{},async f=>{
    const {page,login,openForm,submit,saved,calls}=f;
    await login(home);
    const form=await openForm();
    await page.clock.install();
    await submit(form,admin,bs);
    await form.locator('[name=code]').waitFor();
    await Promise.all([
      page.waitForResponse(r=>new URL(r.url()).pathname==='/auth/v1/logout' && r.request().method()==='POST'),
      page.clock.fastForward(121000)
    ]);
    await alert(form).filter({hasText:/expired/i}).waitFor();
    assert.ok(await form.locator('[name=code]').isHidden());
    assert.ok(await form.locator('[name=password]').isVisible());
    assert.equal(await page.evaluate(()=>session.user.id),home.id);
    assert.deepEqual(calls.filter(r=>r.rpc==='/auth/v1/logout').map(r=>r.uid),[admin.id]);
    await saved(home);
  });
  await run('different email resets pending MFA only when the address changes and allows ordinary retry',{},async f=>{
    const {page,login,openForm,submit,switchLogin,saved,calls}=f;
    await login(home);
    const form=await openForm(),email=form.locator('[name=email]'),code=form.locator('[name=code]');
    await submit(form,admin,bs);await code.waitFor();await code.fill('216730');
    await email.fill(admin.email);
    assert.equal(await code.inputValue(),'216730');
    assert.ok(!calls.some(r=>r.rpc==='/auth/v1/logout'));
    await Promise.all([
      page.waitForResponse(r=>new URL(r.url()).pathname==='/auth/v1/logout' && r.request().method()==='POST'),
      email.fill(owner.email)
    ]);
    assert.ok(await code.isHidden());
    const password=form.locator('[name=password]');
    assert.ok(await password.isVisible());assert.equal(await password.inputValue(),'');
    assert.ok(await password.evaluate(el=>el.required));
    await saved(home);await submit(form,owner,bs);await switchLogin(owner);await saved(home,owner);
    assert.ok(!calls.some(r=>r.rpc.endsWith('/verify')));
    assert.deepEqual(calls.filter(r=>r.rpc==='/auth/v1/logout').map(r=>r.uid),[admin.id]);
  });
  for(const noMfa of [false,true]){
    await run('different email with Business-only admin and '+(noMfa?'no enrolled factor':'an enrolled factor'),
      {noMfa,multi:!noMfa,missing:new Set([ps])},async f=>{
        const {page,calls,login,openForm,submit,switchLogin,saved,menu}=f;
        await login(home);
        const form=await openForm();
        await submit(form,admin,bs);
        if(!noMfa){
          await form.locator('[name=code]').waitFor();await saved(home);
          const choices=form.locator('select[name=factor]');
          assert.equal(await choices.locator('option').count(),2,'only verified factors');
          await choices.selectOption(id(903));
          await form.locator('[name=code]').fill('216730');
          await form.locator('[type=submit]').click();
        }
        await switchLogin(admin,bs);await saved(home,admin);
        assert.equal(calls.filter(r=>r.rpc==='password'&&r.uid===admin.id).length,1);
        assert.equal(calls.filter(r=>r.rpc.endsWith('/verify')).length,noMfa?0:1);
        await menu();await switchLogin(home);
      });
  }
  await run('different email requires positive workspace confirmation even for admin',{noMfa:true,noScope:true},async f=>{
    const {page,calls,login,openForm,submit,saved}=f;
    await login(home);
    const form=await openForm();
    await submit(form,admin,bs);await alert(form).waitFor();await saved(home);
    assert.equal(await page.evaluate(()=>session.user.id),home.id);
    assert.equal(await page.locator('[data-account-switch]').count(),0);
    assert.ok(!calls.some(r=>r.uid===admin.id && r.rpc==='/rest/v1/workspaces'));
  });
  await run('different email opens mixed Business first and adds Personal',{},async f=>{
    const {page,login,openForm,submit,switchLogin,menu,saved,calls,signedOut}=f;
    await login(mixed,bs);
    const form=await openForm();
    assert.equal(await form.locator('[name=email]').inputValue(),mixed.email);
    await submit(form,home,ps);
    await switchLogin(home);await saved(mixed,home);
    await menu();await switchLogin(mixed,bs);
    await menu();
    page.once('dialog',dlg=>dlg.accept());
    await page.locator('[data-account-all]').click();await signedOut();
    assert.deepEqual(calls.filter(r=>r.rpc==='/auth/v1/logout').map(r=>r.uid).sort(),[home.id,mixed.id].sort());
  });
  await run('different email adds mixed Business, rechecks membership and keeps Personal on revocation',{},async f=>{
    const {page,env,calls,login,openForm,submit,switchLogin,menu,saved}=f;
    await login(home);
    await submit(await openForm(),mixed,bs);
    await switchLogin(mixed,bs);await menu();await switchLogin(home);
    await menu();await saved(home,mixed);env.missing.add(bs);
    const count=calls.filter(r=>r.uid===mixed.id && r.rpc==='/rest/v1/workspaces').length;
    await page.locator(switches(mixed.id)).click();
    await alert(page.locator('.identity-panel')).waitFor();
    assert.equal(await page.evaluate(()=>session.user.id),home.id);
    assert.equal(calls.filter(r=>r.uid===mixed.id && r.rpc==='/rest/v1/workspaces').length,count);
    assert.equal(await page.locator(switches(mixed.id)).count(),0);
    await saved(home);
  });
  await run('staff-only logins, duplicate and second Personal views still rejected',{},async f=>{
    const {page,login,openForm,submit}=f;
    await login(home);
    const form=await openForm();
    for(const who of [staff,mixed,home,other]) {
      await submit(form,who,who===staff?bs:ps);await alert(form).waitFor();
      await page.waitForFunction(()=>!document.querySelector('[data-account-form][aria-busy]'));
      assert.equal(await page.evaluate(()=>session.user.id),home.id);
      assert.equal(await form.locator('[name=password]').inputValue(),'');
      assert.equal(await page.locator('[data-account-switch]').count(),0);
      await f.saved(home);
    }
    await submit(form,owner,ps);await alert(form).filter({hasText:/Business/i}).waitFor();
    await submit(form,owner,bs);await page.locator(switches(owner.id)).waitFor();
  });
  await run('employee can only open assigned Business',{},async f=>{
    const {page,login,submit,loginForm}=f;
    await submit(loginForm,employee,ps);await alert(loginForm).waitFor();
    await login(employee,bs);
    assert.equal(await page.locator('[data-company-picker]').count(),0);
    assert.deepEqual(await page.evaluate(()=>data.spaces.map(w=>w.id)),[primary.id]);
  });
  await run('pre-update saved login obtains scoped Personal view and can add Business',{previous:true},async f=>{
    const {calls,ready,add,change}=f;
    await ready(mixed,ps);
    assert.equal(calls.filter(r=>r.rpc==='password').length,0);
    await add(mixed,bs);await change(mixed,bs);
  });
  await run('confirmed staff customer must complete TOTP before opening Business',{},async f=>{
    const {page,submit,loginForm,ready,calls,add,change}=f;
    await submit(loginForm,admin,bs);
    const challenge=page.locator('[data-staff-code]');
    await challenge.waitFor();
    async function code(value) {
      await challenge.locator('[name=code]').fill(value);
      await challenge.locator('[type=submit]').click();
    }
    await code('000000');await alert(challenge).waitFor();
    assert.equal(calls.filter(c=>c.rpc==='/rest/v1/workspaces').length,0);
    await code('216730');await ready(admin,bs);
    assert.equal(await page.evaluate(()=>session.appAccess.staff_role),'Super Admin');
    await add(admin,ps);await change(admin,ps);
    assert.equal(await page.evaluate(()=>session.appAccess.staff_role),'Super Admin');
    assert.ok(calls.filter(c=>['/rest/v1/workspaces','business_book','/rest/v1/bills'].includes(c.rpc)).every(c=>c.verified));
  });
  await run('verification failure and recovery at Add, switch and reload',{},async f=>{
    const {env,page,submit,login,ready,openForm,change,calls}=f;
    await login(mixed,ps);const form=await openForm();env.offline=true;
    await submit(form,mixed,bs);await alert(form).waitFor();
    assert.deepEqual(await page.evaluate(()=>session.savedProfiles),[ps]);env.offline=false;
    await submit(form,mixed,bs);await page.locator(switches(bs)).waitFor();
    env.offline=true;await page.locator(switches(bs)).click();await alert(page.locator('.identity-panel')).waitFor();
    assert.equal(await page.evaluate(()=>session.workspaceProfile),ps);
    assert.equal(calls.filter(r=>r.rpc==='business_book').length,0);
    env.offline=false;await change(mixed,bs);await page.reload();await ready(mixed,bs);
  });
  await run('revoked Business membership cannot be reopened by switching',{},async f=>{
    const {page,env,calls,login,add}=f;
    await login(mixed,ps);await add(mixed,bs);
    env.missing.add(bs);await page.locator(switches(bs)).click();
    const notice=alert(page.locator('.identity-panel'));
    await notice.waitFor();
    assert.match(await notice.textContent(),/no longer available/);
    assert.equal(await page.locator(switches(bs)).count(),0);
    assert.deepEqual(await page.evaluate(()=>session.savedProfiles),[ps]);
    assert.equal(calls.filter(r=>r.rpc==='business_book').length,0);
    assert.equal(await page.evaluate(()=>session?.workspaceProfile),ps);
    await page.getByRole('button',{name:'Continue'}).click();
    await f.menu();
    assert.equal(await page.locator(switches(bs)).count(),0);
    await page.locator('[data-account-add]').click();
    await f.submit(page.locator('[data-account-form]'),owner,bs);
    await f.switchLogin(owner);
  });
  await run('offline restore blocks customer data, reconnect resumes last profile',{},async f=>{
    const {env,page,login,add,change,ready,calls,menu}=f;
    await login(mixed,ps);await add(mixed,bs);await change(mixed,bs);
    env.offline=true;
    const count=calls.filter(r=>r.rpc==='/rest/v1/workspaces').length;
    await page.reload();
    const retry=page.locator(native?'#retry-session':'[data-retry]');
    await retry.waitFor();
    assert.equal(calls.filter(r=>r.rpc==='/rest/v1/workspaces').length,count);
    assert.equal(await page.locator('[data-business-brand],#command-center').count(),0);
    env.offline=false;await retry.click();await ready(mixed,bs);
    await menu();await change(mixed,ps);
    assert.equal(calls.filter(r=>r.rpc==='password').length,2);
  });
  if(!native)await run('web tabs keep separate views but share one credential and sign-out',{},async f=>{
    const {page,ctx,login,add,change,ready,menu,calls}=f;
    await login(mixed,ps);await add(mixed,bs);
    const peer=await ctx.newPage();await peer.goto(origin+'/workspace/');await peer.locator('#command-center').waitFor();
    await change(mixed,bs);await peer.reload();await peer.locator('#command-center').waitFor();
    assert.equal(await peer.evaluate(()=>session.workspaceProfile),ps);
    await page.reload();await ready(mixed,bs);
    assert.equal(await page.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith('mb.account.v2.')).length),1);
    await menu();await page.locator('[data-account-out]').click();
    await peer.locator('#auth-login').waitFor();
    assert.equal(await peer.locator('#command-center,[data-business-brand]').count(),0);
    assert.equal(calls.filter(r=>r.rpc==='password').length,2);
    assert.equal(calls.filter(r=>r.rpc==='/auth/v1/logout').length,2);
  });
  if(!native)await run('cross-profile deep link cannot read opposite workspace records',{},async f=>{
    const {page,calls,login}=f;await login(mixed,bs);
    await page.goto(origin+'/workspace/?workspace='+personal.id);
    await page.getByText(/workspace is unavailable/i).first().waitFor();
    assert.equal(calls.filter(r=>r.rpc==='/rest/v1/bills'||r.rpc==='/rest/v1/payments').length,0);
    assert.ok(calls.filter(r=>r.rpc==='/rest/v1/workspaces').every(r=>new URLSearchParams(r.where).get('kind')==='eq.Business'));
    assert.equal(await page.evaluate(()=>session.workspaceProfile),bs);
  });
 });
}

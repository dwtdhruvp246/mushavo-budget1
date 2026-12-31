'use strict';
// Offline UI coverage. The workspace shell, login, account controls, policy and
// unsaved-work tracking run in Chromium. All credentials and records are fictional.
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const origin='https://account-menu.invalid';
const id=n=>'a4100000-1111-4222-8333-'+String(n).padStart(12,'0');
const accounts=['personal','business','business','personal','staff','legacy'].map((type,n)=>({
  id:id(n+1),type,email:['home','work','second.company','other.home','finance','original'][n]+'@example.invalid'
}));
const [home,work,second,other,staff,legacy]=accounts;
const secret='Fictional-passphrase-99';
const file=p=>path.join(__dirname,'../dist',p);
const read=p=>fs.readFileSync(file(p),'utf8');
const switchButton=who=>'[data-account-switch="'+who.id+'"]';
const resumeButton=who=>'[data-account-resume="'+who.id+'"]';
const saved=page=>page.evaluate(()=>mushavoAccounts.list().map(row=>row.id).sort());
const active=page=>page.evaluate(()=>session?.user?.id);

async function shot(page,name) {
  if(process.env.PHASE4_SHOTS)await page.screenshot({
    path:path.join(process.env.PHASE4_SHOTS,name+'.png'),fullPage:name.endsWith('resume')
  });
}

async function fixture(browser,t,{width=1366,pilot=true,logoutFailure=false}={}) {
  const ctx=await browser.newContext({serviceWorkers:'block',viewport:{width,height:800},
    reducedMotion:'reduce',hasTouch:width<500});
  ctx.setDefaultTimeout(5500);
  const errors=[],calls=[],tokens=new Map(),revoked=new Set(),expired=new Set(),assignedStaff=new Set();
  t.after(async()=>{await ctx.close();assert.deepEqual(errors,[]);});
  ctx.on('page',p=>p.on('pageerror',error=>errors.push(error.message)));
  function credential(who) {
    const token='fictional-'+String(tokens.size+1);
    tokens.set(token,who);
    return {access_token:token,refresh_token:'refresh-'+token,expires_at:Math.floor(Date.now()/1000)+3600,
      user:{id:who.id,email:who.email,email_confirmed_at:'2026-12-01T00:00:00Z'}};
  }
  const config={url:origin,key:'fixture',dualAccounts:pilot,businessOnboarding:pilot};
  const html=entry=>read(entry)
    .replace(/<link rel="preconnect"[^>]*>/g,'')
    .replace(/<script[^>]*src="\/(?:release-update|pwa-install)\.js"><\/script>/g,'');
  const workspace=html('workspace/index.html'),signin=html('app.html');
  const versions=workspace.match(/name="policy-versions" content="([^"]+)"/)[1].split(' ');
  await ctx.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url()),p=url.pathname;
    const deny=()=>{errors.push(req.method()+' '+url.href);return route.abort();};
    const body=(contentType,body)=>route.fulfill({contentType,body});
    const send=(value,status=200)=>route.fulfill({status,json:value});
    if(url.origin!==origin)return deny();
    if(req.resourceType()==='document') {
      if(['/workspace/','/workspace'].includes(p))return body('text/html',workspace);
      if(['/sign-in/','/app.html','/sign-in'].includes(p))return body('text/html',signin);
      if(p==='/')return body('text/html','<!doctype html><a href="/sign-in/">Sign in</a>');
      return deny();
    }
    if(p==='/config.js')return body('application/javascript','window.MUSHAVO_CONFIG='+JSON.stringify(config));
    // Notification polling and feature-specific styles are outside the menu tests.
    if(p==='/family-hub.js')return body('application/javascript','function checkFamilyNotices(){}');
    if(/^\/[a-z-]+\.(js|css)$/.test(p) && fs.existsSync(file(p)))
      return body(p.endsWith('.js')?'application/javascript':'text/css',read(p));
    if(['/command-center.css','/family-hub.css'].includes(p))return body('text/css','');
    if(p==='/favicon.ico'||p.startsWith('/assets/')) {
      if(/^\/assets\/[a-z0-9-]+\.(woff2|png)$/.test(p) && fs.existsSync(file(p)))
        return body(p.endsWith('.woff2')?'font/woff2':'image/png',fs.readFileSync(file(p)));
      return route.fulfill({status:204});
    }
    let who=tokens.get(req.headers().authorization?.replace(/^Bearer /,''));
    if(p==='/auth/v1/token') {
      const values=req.postDataJSON(),grant=url.searchParams.get('grant_type');
      if(grant==='password')who=accounts.find(a=>a.email===values.email && values.password===secret);
      else if(grant==='refresh_token')who=tokens.get(values.refresh_token.replace(/^refresh-/,''));
      if(!who)return deny();
      calls.push({action:grant,id:who.id});
      return expired.has(who.id)?send({message:'Expired sign-in'},401):send(credential(who));
    }
    if(!who)return deny();
    const rpc=p.replace(/^\/rest\/v1\/rpc\//,'');
    calls.push({action:rpc,id:who.id});
    if(p==='/auth/v1/logout' && url.search==='?scope=local')return send({},logoutFailure?503:200);
    const isStaff=who===staff || assignedStaff.has(who.id);
    if(rpc==='app_access')return send(revoked.has(who.id)?{customer:false}:
      isStaff?{staff_role:'Finance'}:{customer:true});
    if(rpc==='account_context')return send({user_id:who.id,account_type:isStaff?'staff':who.type});
    if(rpc==='policy_acceptance_status')return send({user_id:who.id,terms_version:versions[0],
      privacy_version:versions[1],accepted_at:'2026-12-20T00:00:00Z'});
    if(p==='/rest/v1/workspaces')return send(who.type==='business'?[]:[
      {id:id(50),owner_id:who.id,kind:'Personal',name:'Household',currency:'USD',plan:'Personal',
        additional_currencies:[],paid_through:'2099-01-01T00:00:00Z'}]);
    if(['business_onboarding','business_orders'].includes(rpc) && who.type==='business')
      return send(rpc==='business_orders'?[]:{mode:'join',can_create:false,email_confirmed:true,mailbox_verified:true,invitations:[]});
    if(who.type!=='business' && ['/rest/v1/bills','/rest/v1/payments','/rest/v1/tickets'].includes(p))
      return route.fulfill({json:[],headers:{'content-range':'*/0'}});
    if(rpc==='reports_access')return send({allowed:true,reason:'personal',server_time:new Date().toISOString(),
      expires_at:'2099-01-01T00:00:00Z'});
    if(rpc==='record_workspace_visit')return send(true);
    if(rpc==='business_notice_count')return send(0);
    if(rpc==='reminder_prompt')return send({show:false});
    return deny();
  });
  const page=await ctx.newPage();
  async function login(who=home) {
    await page.goto(origin+'/sign-in/');
    await credentials(page.locator('#auth-login'),who);
    await ready(page,who);
  }
  return {page,ctx,login,revoked,expired,assignedStaff,requests:name=>calls.filter(c=>c.action===name).map(c=>c.id)};
}
async function credentials(form,who) {
  if(who.type==='business')await form.locator('[name=workspace_profile][value=business]').check();
  await form.locator('[name=email]').fill(who.email);
  await form.locator('[name=password]').fill(secret);
  await form.locator('[type=submit]').click();
}
async function ready(page,who) {
  // A switch between two Business accounts opens the same entry route, so
  // wait for its new identity before matching controls shared by both pages.
  if(who.type==='business')await page.locator('.company-entry .company-title').getByText(who.email,{exact:true}).waitFor();
  else await page.locator('#command-center').waitFor();
  assert.equal(await active(page),who.id);
}
async function menu(page) {
  const trigger=page.locator('[data-account-menu]:visible');
  assert.equal(await trigger.count(),1);
  await trigger.click();
}
async function openForm(page) {
  await menu(page);
  await page.locator('[data-account-add]').click();
  const form=page.locator('[data-account-form]');
  await form.waitFor();
  return form;
}
async function add(page,who) {
  await credentials(await openForm(page),who);
  await page.locator(switchButton(who)).waitFor();
}
async function fit(page) {
  const overflow=await page.evaluate(()=>[document.documentElement,...document.querySelectorAll('dialog[open]')]
    .filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>[el.nodeName,el.clientWidth,el.scrollWidth]));
  assert.deepEqual(overflow,[]);
}
async function switchTo(page,who) {
  // Inspect the outgoing page before the browser discards it. No customer
  // data, dialog inputs or prior pending selection should cross the switch.
  await page.evaluate(()=>{
    sessionStorage.setItem('mb.intent','old-price');
    window.addEventListener('pagehide',()=>{
      sessionStorage.setItem('fixture-clean',JSON.stringify(!session && !data && !adminData &&
        !dlg.open && !dlg.childElementCount && !root.childElementCount && !sessionStorage.getItem('mb.intent')));
    },{once:true});
  });
  await page.locator(switchButton(who)).click();
  await ready(page,who);
  assert.equal(await page.evaluate(()=>sessionStorage.getItem('fixture-clean')),'true');
}

test('Two customer sign-ins in isolated Chromium',{skip:!process.env.CHROME_BIN},async t=>{
  const browser=await require('playwright').chromium.launch({executablePath:process.env.CHROME_BIN,headless:true,
    args:['--disable-background-networking','--disable-component-update','--host-resolver-rules=MAP * ~NOTFOUND']});
  t.after(()=>browser.close());
  await t.test('ordinary login and Personal Dashboard remain available with the pilot off',async sub=>{
    const {page,login}=await fixture(browser,sub,{pilot:false});
    await login();
    assert.equal(await page.locator('[data-account-menu]').count(),0);
    assert.equal(await page.evaluate(()=>typeof globalThis.mushavoAccounts),'undefined');
  });
  await t.test('a native bridge at startup keeps the browser account store off even with both flags',async sub=>{
    const {page}=await fixture(browser,sub);
    await page.addInitScript(()=>{window.Capacitor={isNativePlatform:()=>true};});
    await page.goto(origin+'/sign-in/');
    await page.locator('#auth-login').waitFor();
    assert.equal(await page.evaluate(()=>MUSHAVO_CONFIG.dualAccounts && MUSHAVO_CONFIG.businessOnboarding),true);
    assert.equal(await page.evaluate(()=>typeof window.mushavoAccounts),'undefined');
    assert.equal(await page.evaluate(()=>sessionStorage.getItem('mb.active.v2')),null);
    assert.equal(await page.locator('[data-account-menu],.identity-resume').count(),0);
  });
  await t.test('refresh in a second tab keeps a partly entered sign-in open',async sub=>{
    const {page,login,ctx}=await fixture(browser,sub);
    await login();
    const peer=await ctx.newPage();
    await peer.goto(origin+'/workspace/');
    await ready(peer,home);
    const form=await openForm(page);
    await form.locator('[name=email]').fill(work.email);
    await page.evaluate(()=>window.addEventListener('storage',e=>{
      if(e.key?.startsWith('mb.account.v2.'))window.refreshed=true;
    }));
    await peer.evaluate(()=>{
      const key='mb.account.v2.'+session.user.id;
      const saved=JSON.parse(localStorage.getItem(key));
      saved.expires_at+=60;
      localStorage.setItem(key,JSON.stringify(saved));
    });
    await page.waitForFunction(()=>window.refreshed===true);
    assert.equal(await form.locator('[name=email]').inputValue(),work.email);
    assert.equal(await active(page),home.id);
    assert.deepEqual(await saved(page),[home.id]);
  });
  await t.test('add and switch both ways, preserving a different tab and clearing the old page',async sub=>{
    const {page,login,ctx,requests}=await fixture(browser,sub);
    await login();
    const peer=await ctx.newPage();
    await peer.goto(origin+'/workspace/');
    await ready(peer,home);
    await add(page,work);
    await shot(page,'desktop-accounts');
    assert.equal(await active(page),home.id);
    assert.deepEqual(await saved(page),[home.id,work.id]);
    assert.ok((await page.locator('dialog').innerText()).includes(home.email));
    assert.ok(!(await page.locator(switchButton(work)).innerText()).includes(work.email));
    assert.equal(await page.locator('[data-account-add]:enabled').count(),0);
    assert.equal(await page.locator('input[type=password]').count(),0);
    await assert.rejects(page.evaluate(args=>mushavoAccounts.add(args),{email:second.email,password:secret}),/Sign out/);
    assert.deepEqual(requests('password'),[home.id,work.id]);
    await switchTo(page,work);
    assert.equal(await page.locator('#command-center').count(),0);
    assert.equal(await active(peer),home.id);
    assert.equal(await peer.locator('#command-center').count(),1);
    await menu(page);
    await switchTo(page,home);
    assert.equal(await page.locator('.company-entry').count(),0);
    assert.equal(await active(peer),home.id);
    assert.deepEqual(requests('/auth/v1/logout'),[]);
    assert.deepEqual(requests('password'),[home.id,work.id]);
    assert.deepEqual(await saved(page),[home.id,work.id]);
    assert.equal(await page.evaluate(()=>JSON.stringify(localStorage).includes('Fictional-passphrase')),false);
  });
  await t.test('duplicate, second Personal, staff and legacy attempts keep the original account',async sub=>{
    const {page,login,requests}=await fixture(browser,sub);
    await login();
    const form=await openForm(page);
    for(const candidate of [home,other,staff,legacy]) {
      await credentials(form,candidate);
      await form.locator('[role=alert]').waitFor();
      await page.waitForFunction(()=>document.querySelector('[data-account-form] [name=password]').value==='');
      assert.deepEqual(await saved(page),[home.id]);
      assert.equal(await active(page),home.id);
      assert.equal(await page.locator('#command-center').count(),1);
    }
    assert.deepEqual(requests('password'),[home.id,other.id,staff.id,legacy.id]);
    assert.deepEqual(requests('/auth/v1/logout'),[other.id,staff.id,legacy.id]);
  });
  await t.test('legacy users cannot attach a second account',async sub=>{
    const {page,login}=await fixture(browser,sub);
    await login(legacy);
    assert.equal(await page.locator('[data-account-menu]').count(),0);
    assert.deepEqual(await saved(page),[legacy.id]);
  });
  await t.test('Settings opens the same menu and the phone lock prevents it opening',async sub=>{
    const {page,login}=await fixture(browser,sub,{width:320});
    await login();
    await page.goto(origin+'/workspace/?tab=Settings');
    const manage=page.locator('main [data-manage-accounts]');
    await manage.waitFor();
    await page.evaluate(()=>{window.phoneLock={blocked:()=>true};});
    await menu(page);
    assert.equal(await page.locator('dialog[open]').count(),0);
    await page.evaluate(()=>{window.phoneLock=null;});
    await manage.click();
    await page.locator('[data-account-add]').waitFor();
    await fit(page);
    await page.keyboard.press('Escape');
    await page.locator('dialog[open]').waitFor({state:'hidden'});
    await menu(page);
    await page.locator('[data-account-add]').waitFor();
    await fit(page);
  });
  await t.test('keep a real Support draft in place and refuse changes while work is pending',async sub=>{
    const {page,login,requests}=await fixture(browser,sub);
    await login();
    await page.goto(origin+'/workspace/?tab=Support');
    const subject=page.locator('[data-form=ticket] [name=subject]');
    await subject.fill('Unsaved ticket');
    assert.equal(await page.evaluate(()=>unsavedWork.hasPending()),true);
    await menu(page);
    await page.locator('[data-account-add]').click();
    await page.locator('dialog [role=alert]').waitFor();
    assert.equal(await subject.inputValue(),'Unsaved ticket');
    assert.equal(await page.locator('[data-account-form]').count(),0);
    assert.equal(await active(page),home.id);
    assert.deepEqual(requests('password'),[home.id]);
    await page.keyboard.press('Escape');
    await page.evaluate(()=>{document.querySelector('[data-form=ticket]').reset();});
    await page.waitForFunction(()=>!unsavedWork.hasPending());
    await add(page,work);
    await page.evaluate(()=>{window.endWrite=unsavedWork.begin();});
    await page.locator(switchButton(work)).click();
    await page.locator('dialog [role=alert]').waitFor();
    assert.equal(await active(page),home.id);
    assert.equal(await subject.count(),1);
    assert.deepEqual(requests('/auth/v1/logout'),[]);
    await page.evaluate(()=>window.endWrite());
  });
  await t.test('one-account sign-out preserves the other and resume verifies it without a password',async sub=>{
    const {page,login,requests}=await fixture(browser,sub);
    await login();
    await add(page,work);
    await page.locator('[data-account-out]').click();
    await page.waitForURL(origin+'/app.html');
    await page.locator(resumeButton(work)).waitFor();
    await shot(page,'desktop-resume');
    assert.ok(!(await page.locator(resumeButton(work)).innerText()).includes(work.email));
    assert.equal(await page.locator(resumeButton(home)).count(),0);
    assert.deepEqual(await saved(page),[work.id]);
    const checks=requests('account_context').length;
    await page.locator(resumeButton(work)).click();
    await ready(page,work);
    assert.ok(requests('account_context').slice(checks).includes(work.id));
    assert.deepEqual(requests('password'),[home.id,work.id]);
    assert.deepEqual(requests('/auth/v1/logout'),[home.id]);
  });
  await t.test('server sign-out failure leaves no local session and gives an honest warning',async sub=>{
    const {page,login,requests}=await fixture(browser,sub,{logoutFailure:true});
    await login();
    await menu(page);
    await page.locator('[data-account-out]').click();
    await page.waitForURL(origin+'/app.html?signout=local');
    await page.getByText(/Server sign-out could not be confirmed/).waitFor();
    assert.deepEqual(await saved(page),[]);
    assert.deepEqual(requests('/auth/v1/logout'),[home.id]);
  });
  await t.test('signing out all requires confirmation and clears the second tab',async sub=>{
    const {page,login,ctx,requests}=await fixture(browser,sub);
    await login();
    await add(page,work);
    const peer=await ctx.newPage();
    await peer.goto(origin+'/app.html');
    await peer.locator(resumeButton(work)).click();
    await ready(peer,work);
    const all=page.locator('[data-account-all]');
    page.once('dialog',d=>d.dismiss());
    await all.click();
    assert.deepEqual(await saved(page),[home.id,work.id]);
    assert.deepEqual(requests('/auth/v1/logout'),[]);
    page.once('dialog',d=>d.accept());
    await all.click();
    await page.waitForURL(url=>!url.pathname.startsWith('/workspace'));
    await peer.locator('#auth-login').waitFor();
    assert.equal(await peer.locator('.company-entry').count(),0);
    assert.deepEqual(await saved(peer),[]);
    assert.deepEqual(requests('/auth/v1/logout').sort(),[home.id,work.id]);
  });
  for(const kind of ['expired','revoked','reassigned to staff']) {
    await t.test(kind+' saved Business sign-in leaves the Personal Dashboard open',async sub=>{
      const {page,login,expired,revoked,assignedStaff,requests}=await fixture(browser,sub);
      await login();
      await add(page,work);
      if(kind==='expired') {
        expired.add(work.id);
        await page.evaluate(id=>{
          const key='mb.account.v2.'+id, row=JSON.parse(localStorage.getItem(key));
          row.expires_at=1;
          localStorage.setItem(key,JSON.stringify(row));
        },work.id);
      } else if(kind==='revoked')revoked.add(work.id);
      else assignedStaff.add(work.id);
      await page.locator(switchButton(work)).click();
      await page.waitForFunction(()=>mushavoAccounts.list().length===1);
      await page.locator('dialog [role=alert]').waitFor();
      assert.equal(await page.locator(switchButton(work)).count(),0);
      assert.equal(await active(page),home.id);
      assert.deepEqual(await saved(page),[home.id]);
      assert.equal(await page.locator('#command-center').count(),1);
      assert.equal(await page.locator('.company-entry').count(),0);
      assert.deepEqual(requests('refresh_token'),kind==='expired'?[work.id]:[]);
      assert.deepEqual(requests('/auth/v1/logout'),[]);
    });
  }
  await t.test('paired Personal and Business accounts on a mobile browser',async sub=>{
    const {page,login}=await fixture(browser,sub,{width:360});
    await login();
    const form=await openForm(page);
    await fit(page);await shot(page,'mobile-add');
    await credentials(form,work);
    await page.locator(switchButton(work)).waitFor();
    await fit(page);await shot(page,'mobile-accounts');
    await switchTo(page,work);
    await fit(page);await shot(page,'mobile-business');
    await menu(page);
    await page.locator('[data-account-out]').click();
    await page.locator(resumeButton(home)).waitFor();
    await fit(page);await shot(page,'mobile-resume');
    await page.locator(resumeButton(home)).click();
    await ready(page,home);
  });
  await t.test('account controls fit a 320px screen and support two Business logins',async sub=>{
    const {page,login,requests}=await fixture(browser,sub,{width:320});
    await login(work);
    await fit(page);
    const form=await openForm(page);
    await fit(page);
    await credentials(form,second);
    await page.locator(switchButton(second)).waitFor();
    await fit(page);
    await switchTo(page,second);
    await fit(page);
    assert.deepEqual(await saved(page),[work.id,second.id]);
    assert.deepEqual(requests('/auth/v1/logout'),[]);
  });
});

'use strict';
const fs=require('fs'),path=require('path'),assert=require('node:assert/strict');
const root=path.resolve(process.env.ANDROID_ASSETS),origin='https://android-workspace.invalid';
const script=name=>fs.readFileSync(path.join(root,name),'utf8');
const actor='b1000000-1111-4222-8333-000000000001';
const price='b1000000-1111-4222-8333-000000000011';
const ticket='b1000000-1111-4222-8333-000000000032';
const company=(n,name,badge)=>({id:'b1000000-1111-4222-8333-00000000000'+n,name,owner_id:actor,kind:'Business',plan:'Business',currency:'USD',paid_through:'2099-12-31T00:00:00Z',business_setup_complete:true,business_preferences:{brand:{initials:badge,accent:'plum'}},additional_currencies:[],seats:5});
const a=company(2,'Cedar & Co','CC'),b=company(3,'Willow Trading','WT');
const init=()=>{
  const actor='b1000000-1111-4222-8333-000000000001';
  window.MUSHAVO_CONFIG={url:location.origin,key:'fixture',dualAccounts:true,businessOnboarding:true};
  window.userAccounts={customer:()=>true,button:()=>'<button type="button" data-account-menu>RB</button>'};
  window.mushavoAccounts={isCurrent:id=>session.user.id===id};
  window.phonePolicy={mount(){}};
  window.policyReview={mount:(main,t,r)=>r(actor)};
  window.phoneLock={blocked:()=>window.locked,link:()=>''};
  window.androidPush={link:()=>'',ready:()=>{}};
  window.links=[];
  window.Capacitor={isNativePlatform:()=>true,Plugins:{Browser:{open:async({url})=>links.push(url)}}};
  window.phoneBar=()=>'';window.updatePhoneBar=()=>{};
  window.scenario={spaces:[],orders:[],calls:[],price:'b1000000-1111-4222-8333-000000000011',ticket:'b1000000-1111-4222-8333-000000000032'};
};
const boot=()=>{
  const actor='b1000000-1111-4222-8333-000000000001';
  session={user:{id:actor,email:'robin@example.invalid'},accountType:'business',access_token:'fixture',appAccess:{customer:true}};
  checkAccess=async()=>session.appAccess;
  api=async (path,opts)=>{
    const name=path.split('/').at(-1).split('?')[0],args=opts?.body;
    scenario.calls.push([name,args]);
    if(name==='workspaces')return scenario.spaces;
    if(name==='business_onboarding')return {invitations:[],mode:'create',can_create:true,email_confirmed:true,mailbox_verified:true};
    if(name==='business_orders')return scenario.orders;
    if(name==='public_plan_comparison')return {plans:[{plan:'Business',available:true,included_seats:5}],prices:[{plan:'Business',cycle:'Annual',amount:'120.00',id:scenario.price,currency:'USD',active:true}]};
    if(name==='start_company_checkout'){
      if(scenario.changeUser)session.user.id='changed';
      return scenario.ticket;
    }
    if(name==='business_notice_count')return 0;
    if(name==='record_workspace_visit')return true;
    if(name==='member_role')return 'Member';
    if(name==='business_book')return {bills:[],payments:[],requests:[],income:[],budgets:[],setup:{draft:{draft_title:'Fictional draft'}}};
    if(name==='save_company_brand'){scenario.spaces.find(w=>w.id===args.p_workspace).business_preferences.brand=args.p_brand;return args.p_brand;}
    console.error('Unsupported '+name);throw Error('Unexpected '+name);
  };
  document.body.dataset.surface='workspace';
  void workspace();
};
const html=script('app.html').replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/,'')
.replace('<script src="/config.js"></script>',`<script>(${init.toString()})();</script>`)
.replace(/<script src="\/transport.js">[\s\S]+<\/body>/,`<script>(${boot.toString()})();</script></body>`);
(async()=>{
 const browser=await require('playwright').chromium.launch({executablePath:process.env.CHROME_BIN,args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND']});
 const issues=[];let page;
 try{
 const c=await browser.newContext({serviceWorkers:'block',viewport:{width:320,height:690},hasTouch:true,isMobile:true});
 c.setDefaultTimeout(3200);
 await c.route('**/*',async r=>{
   const u=new URL(r.request().url());
   if(u.origin!==origin)return r.abort();
   if(r.request().resourceType()==='document')return r.fulfill({contentType:'text/html',body:html});
   const p=path.join(root,u.pathname);
   if(fs.existsSync(p)&&fs.statSync(p).isFile())return r.fulfill({path:p});
   return r.fulfill({status:204});
 });
 page=await c.newPage();
 page.on('pageerror',e=>{issues.push(e.message);console.log(e.message)});
 page.on('console',m=>{if(m.type()==='error')console.log(m.text().slice(0,138));});
 await page.goto(origin+'/workspace/?business=create');
 await page.locator('[data-form=company-start]').waitFor();
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
 await page.locator('input[name=companyName]').fill('Cedar & Co');
 await page.locator('select[name=country]').selectOption('ZW');
 await page.getByText('Continue in browser').click();
 await page.getByText('Check orders').click();
 await page.locator('h1').getByText('Company orders').waitFor();
 assert.deepEqual(await page.evaluate(()=>window.links),['https://mushavobudget.com/checkout/#handoff='+ticket]);
 assert.deepEqual(await page.evaluate(()=>scenario.calls.find(c=>c[0]==='start_company_checkout')[1]),{p_price:price,p_seats:5,p_name:'Cedar & Co',p_country:'ZW'});
 assert.ok(await page.locator('[data-phone-push]').count());
 await page.locator('.company-tabs').getByText('Invitations').click();
 await page.getByText('No pending invitations',{exact:false}).waitFor();
 await page.evaluate(([a,b])=>{scenario.spaces=[a,b]},[a,b]);
 await page.getByText('Refresh',{exact:true}).click();
 await page.getByText('Open Cedar',{exact:false}).click();
 const picker=page.locator('[data-company-picker]');
 await picker.waitFor();
 assert.equal(await picker.inputValue(),a.id);
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'owner dashboard width');
 await picker.selectOption(b.id);
 await page.waitForFunction(id=>data?.w.id===id&&document.querySelector('[data-company-picker]')?.value===id,b.id);
 await page.locator('main .biz-screen').waitFor();
 assert.equal(await page.locator('.company-monogram').first().textContent(),'WT');
 await page.evaluate(()=>switchToWorkspaceScreen(data.w.id,'Settings',{refresh:true}));
 await page.locator('[data-brand-open]').click();
 await page.locator('[data-brand-form] input[name=initials]').fill('W');
 await page.locator('[data-brand-form] input[value=teal]').check();
 await page.locator('[data-brand-form] button[type=submit]').click();
 await page.waitForFunction(()=>document.querySelector('.workspace-topbar .company-monogram')?.textContent==='W');
 assert.ok(await page.evaluate(()=>scenario.spaces[0].business_preferences.brand.initials==='CC'));
 await page.evaluate(async()=>{scenario.spaces=[{...scenario.spaces[1],owner_id:'alternate'}];await workspace();});
 assert.equal(await picker.count(),0);
 assert.equal(await page.locator('[data-brand-open]').count(),0);
 assert.equal(await page.locator('[href*="business=create"]').count(),0);
 await page.evaluate(()=>{scenario.spaces=[];history.pushState(null,'','/workspace/?business=create');return workspace();});
 await page.locator('input[name=companyName]').fill('Orchid');
 await page.evaluate(()=>{scenario.changeUser=true});
 await page.getByText('Continue in browser').click();
 await page.locator('[data-form=company-start] .error:visible').waitFor();
 assert.equal(await page.evaluate(()=>links.length),1);
 assert.deepEqual(issues,[]);
 console.log('PASS 320px Business setup and browser handoff, alerts access, invitation and order tabs, owner switching, branding, employee isolation, rejected stale handoff.');
 }catch(e){console.log(await page?.evaluate(()=>document.body.innerText.slice(0,390)));throw e;}finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});

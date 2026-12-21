'use strict';

// Exercise the packaged UI against an isolated role-aware fixture. No route
// falls through to the network, including unexpected requests and redirects.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');
const root = path.resolve(__dirname,'www');
const origin = 'https://localhost';
const service = require('../config/production.json').url;
const types = {'.html':'text/html','.js':'application/javascript','.css':'text/css',
  '.png':'image/png','.woff2':'font/woff2','.svg':'image/svg+xml'};
const roles = {
  'Super Admin':['Dashboard','Analytics','Workspaces','Users','Plans','Finance','Enquiries','Support','Payment Methods','Settings'],
  Finance:['Dashboard','Finance'],
  Support:['Dashboard','Enquiries','Support']
};
const invoice = {id:'demo-invoice',account:{id:'demo-owner',email:'buyer@example.invalid',profile_available:true},
  workspace_id:'demo-space',workspace_name:'Demo household',status:'In review',plan:'Family',
  amount:'125.50',currency:'ZAR',reference:'DEMO-123',payer_name:'Test owner'};
const rows = {
  Workspaces:[{wid:'demo-space',workspace:'Demo household',kind:'Family',plan:'Family'}],
  Users:[{user_id:'demo-owner',email:'buyer@example.invalid',confirmed:true}],
  Enquiries:[{id:'demo-enquiry',name:'Demo contact',topic:'Support',status:'New',message:'Fixture question'}],
  Support:[{id:'demo-ticket',subject:'Fixture ticket',status:'Open',message:'Fixture reply needed'}],
  Finance:[invoice]
};
const {financeFixture}=require('../tests/staff_finance_browser.cjs');
const {report}=financeFixture({invoice:invoice.id});
const helpers = {enquiries:'Enquiries',tickets:'Support',invoices:'Finance'};

async function staffPhone(t, role, {mfa=false,customer=false,width=390,directory=rows.Workspaces}={}) {
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||'/usr/bin/chromium',
    args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND']});
  t.after(()=>browser.close());
  const context=await browser.newContext({viewport:{width,height:820},deviceScaleFactor:2,
    locale:'en-US',timezoneId:'Africa/Johannesburg',isMobile:true,hasTouch:true,serviceWorkers:'block'});
  const state={role,customer,mfa,token:'demo-access',reads:[],errors:[],logouts:0,checks:0,verified:0};
  const user={id:'demo-staff',email:'operator@example.invalid',user_metadata:{full_name:'Demo Operator'}};
  await context.addInitScript(()=>{
    window.staffFixture={files:[],shared:[]};
    window.Capacitor={isNativePlatform:()=>true,Plugins:{
      App:{addListener:async (name,fn)=>{window.staffFixture[name]=fn;},minimizeApp:async()=>{}},
      Filesystem:{readdir:async()=>({files:[]}),writeFile:async file=>{
        window.staffFixture.files.push(file);
        return {uri:'file:///cache/'+file.path};
      },deleteFile:async()=>{}},
      Share:{share:async options=>window.staffFixture.shared.push(options)},Browser:{open:async()=>{}}
    }};
  });
  await context.route('**/*',async route=>{
    const req=route.request(), url=new URL(req.url()), endpoint=url.pathname;
    if(url.origin===origin){
      const file=path.resolve(root,endpoint.includes('.')?endpoint.slice(1):'index.html');
      if(file.startsWith(root+path.sep)&&fs.existsSync(file)&&fs.statSync(file).isFile())
        return route.fulfill({path:file,contentType:types[path.extname(file)]||'application/octet-stream'});
    }
    const reject=message=>{
      state.errors.push(message+' '+endpoint);
      return route.abort('blockedbyclient');
    };
    if(url.origin!==service)return reject('Unexpected route');
    const headers={'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Methods':'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers':'authorization, apikey, content-type, prefer'};
    if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
    const send=(value,status=200)=>route.fulfill({status,headers,contentType:'application/json',body:JSON.stringify(value)});
    if(endpoint==='/rest/v1/rpc/android_release_notice' && req.method()==='POST')return send(null);
    const session=()=>({user,access_token:state.token,refresh_token:state.token+'-refresh',expires_at:4102444800});
    if(endpoint==='/auth/v1/token'&&url.search==='?grant_type=password')return send(session());
    if((await req.allHeaders()).authorization!=='Bearer '+state.token)return reject('Incorrect test session');
    if(endpoint==='/auth/v1/logout'){
      if(url.searchParams.get('scope')!=='local')return reject('Wrong logout scope');
      state.logouts++;return send({});
    }
    if(endpoint==='/rest/v1/rpc/app_access'){
      state.checks++;
      return send({customer:state.customer,staff_role:state.mfa?null:state.role,staff_mfa_required:state.mfa});
    }
    if(state.mfa){
      if(endpoint==='/auth/v1/user')return send({factors:[
        {id:'pending',status:'unverified',factor_type:'totp'},
        {id:'test-factor',status:'verified',factor_type:'totp'}
      ]});
      if(endpoint==='/auth/v1/factors/test-factor/challenge')return send({id:'test-challenge'});
      if(endpoint==='/auth/v1/factors/test-factor/verify'){
        const params=req.postDataJSON();
        if(params.challenge_id!=='test-challenge')return reject('Missing challenge');
        if(params.code!=='123456')return send({message:'Invalid test code'},400);
        state.mfa=false;state.verified++;state.token='demo-verified';
        return send(session());
      }
      if(endpoint==='/rest/v1/rpc/staff_navigation')
        return send({message:'Verification required.',details:'staff_mfa_required'},403);
      return reject('Unexpected operation before verification');
    }
    const base={role:state.role,customer:state.customer};
    const allowed=roles[state.role]||[];
    if(endpoint==='/rest/v1/rpc/android_release_settings' && req.method()==='POST' && state.role==='Super Admin'){
      return send({revision:0,mode:'off',version:'',message:'',url:''});
    }
    if(endpoint==='/rest/v1/rpc/staff_notifications' && req.method()==='POST' && allowed.length){
      const {p_filter,p_offset}=req.postDataJSON();
      if(!['Count','All'].includes(p_filter)||p_offset!==0)return reject('Unexpected alert query');
      const kind=state.role==='Support'?'ticket':'invoice';
      const item={kind,state:'action',source:kind==='ticket'?'demo-ticket':invoice.id,
        version:'sample-1',at:new Date().toISOString(),read:false};
      const preferences=state.role==='Super Admin'?{changes:true,delivery:true,daily:false}:null;
      return send({...base,preferences,unread:1,total:1,items:p_filter==='Count'?[]:[item]});
    }
    if(endpoint==='/rest/v1/rpc/staff_finance_report' && state.role==='Super Admin' && req.method()==='POST')
      return send(report(state.role,req.postDataJSON()));
    if(endpoint==='/rest/v1/tickets' && req.method()==='GET' && allowed.includes('Support') &&
        url.searchParams.get('id')==='eq.demo-ticket')return send([{status:'Open'}]);
    if(endpoint==='/rest/v1/rpc/staff_navigation'){
      const request=req.postDataJSON(),tab=request.p_tab;
      if(!state.role)return send(base);
      if(!allowed.includes(tab))return reject('Unexpected restricted read of '+tab);
      state.reads.push(tab);
      if(request.p_query)state.search=request;
      if(tab==='Plans')return send({...base,rows:[],total:0,
        plans:['Free','Personal','Family','Business'].map(plan=>({plan,available:true,priced:true}))});
      if(request.p_finance && tab==='Analytics')return send({...base,finance:report(state.role,{p_detail:true})});
      if(request.p_finance && tab==='Finance')return send({...base,rows:rows.Finance,total:1,finance:report(state.role,{p_detail:false})});
      if(tab==='Dashboard'||tab==='Analytics'){
        const services=Object.keys(helpers).filter(key=>allowed.includes(helpers[key]))
          .map(key=>({key,count:1,buckets:[],recent:[]}));
        const workspaces=tab==='Analytics'?{total:directory.length,customers:directory.length,prices:0,
          directory:directory.map(({wid,workspace,kind,plan})=>({wid,workspace,kind,plan})),
          mix:['Family','Personal','Business'].map(kind=>({kind,count:directory.filter(w=>w.kind===kind).length}))}:null;
        return send({...base,overview:{now:new Date().toISOString(),services,workspaces}});
      }
      const list=tab==='Workspaces'?directory:rows[tab]||[];
      return send({...base,rows:list,total:list.length});
    }
    if(endpoint==='/rest/v1/rpc/staff_invoice_detail'&&allowed.includes('Finance')&&
       req.postDataJSON().p_id===invoice.id)return send({...base,...invoice});
    if(endpoint==='/rest/v1/ticket_messages'&&req.method()==='GET'&&
       allowed.includes('Support')&&url.searchParams.get('ticket_id')==='eq.demo-ticket')return send([]);
    return reject('Unexpected staff request');
  });
  const page=await context.newPage();
  page.on('pageerror',error=>state.errors.push(error.message));
  page.setDefaultTimeout(9000);
  await page.goto(origin+'/');
  await page.locator('#mobile-login input[name=email]').fill(user.email);
  await page.locator('#mobile-login input[name=password]').fill('fictional-staff-password');
  await page.locator('#mobile-login [type=submit]').click();
  return {page,state};
}

async function dashboard({page,state}) {
  await page.locator('[data-staff-chart]').waitFor();
  assert.equal(await page.locator('body').getAttribute('data-surface'),'staff');
  assert.match(new URL(page.url()).pathname,/^\/admin(?:\.html|\/)?$/);
  assert.equal(await page.locator('.staff-role').textContent(),state.role);
  assert.deepEqual(await page.locator('#staff-sections a span').allTextContents(),roles[state.role]);
  const targets=await page.locator('.staff-app a[href*="tab="]').evaluateAll(links=>
    links.map(link=>new URL(link.href).searchParams.get('tab')));
  assert(targets.every(tab=>roles[state.role].includes(tab)));
  assert.equal(await page.locator('#workspace-content').count(),0);
  assert.equal(await page.evaluate(()=>localStorage.getItem('mb.session')),null);
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Staff dashboard overflows');
  await page.locator('[data-staff-bell] .staff-bell-count').filter({hasText:'1'}).waitFor();
  await page.locator('[data-staff-bell]').click();
  const inbox=page.locator('[data-staff-notifications][open]');
  const kind=state.role==='Support'?'ticket':'invoice';
  await inbox.locator('[data-alert-kind="'+kind+'"]').waitFor();
  assert.equal(await inbox.locator('[data-alert-settings]').isVisible(),state.role==='Super Admin');
  await inbox.locator('[data-alert-close]').click();
  assert.deepEqual(state.errors,[]);
}
async function openTab(page,tab) {
  const menu=page.locator('.staff-menu-toggle');
  if(await menu.getAttribute('aria-expanded')!=='true')await menu.click();
  await page.locator('#staff-sections a').filter({hasText:tab}).click();
  await page.locator('#staff-content:not([aria-busy=true]) h1').filter({hasText:tab}).waitFor();
  assert.equal(await page.locator('#staff-content [role=alert]:visible').count(),0);
}
async function signOut({page,state}){
  await page.locator('.staff-header [data-signout]').click();
  await page.locator('#mobile-login').waitFor();
  assert.equal(state.logouts,1);
  assert(await page.evaluate(()=>!sessionStorage.getItem('mb.session')&&!localStorage.getItem('mb.session')));
  const before=state.reads.length;
  await page.goto(origin+'/admin');
  await page.locator('#mobile-login').waitFor();
  assert.equal(await page.locator('.staff-layout').count(),0);
  assert.equal(state.reads.length,before);
  assert.deepEqual(state.errors,[]);
}

test('Staff • directory columns line up in Analytics and Workspaces on narrow screens',async t=>{
  const directory=[
    {...rows.Workspaces[0],email:'family@example.invalid'},
    {wid:'demo-personal',workspace:'Sam’s budget',kind:'Personal',plan:'Free',email:'sam@example.invalid'},
    {wid:'demo-business',workspace:'Chiedza & Partners CommunityBookkeepingCollective',kind:'Business',
      plan:'Business',email:'communitybookkeepingcollectivereports@accounts.example.invalid'}
  ];
  const {page,state}=await staffPhone(t,'Super Admin',{directory});
  await page.locator('[data-staff-chart]').waitFor();
  for (const tab of ['Analytics','Workspaces']) {
    await openTab(page,tab);
    const table=page.locator('#staff-content table.staff-table');
    await table.waitFor();
    await page.evaluate(()=>document.fonts.ready.then(()=>true));
    for (const width of [320,375,390,470,520,768]) {
      await page.setViewportSize({width,height:820});
      const failures=await table.evaluate((table,{tab,directory})=>{
        const issues=[];
        const content=document.getElementById('staff-content');
        const bounds=content.getBoundingClientRect();
        const rect=el=>el.getBoundingClientRect();
        const fits=el=>rect(el).width>0 && rect(el).height>0 &&
          rect(el).left>=bounds.left-1 && rect(el).right<=bounds.right+1;
        if (document.documentElement.scrollWidth>innerWidth+1 || content.scrollWidth>content.clientWidth+1 ||
            !fits(table) || table.scrollWidth>table.clientWidth+1) issues.push('horizontal overflow');
        const labels=['Workspace','Type','Plan'];
        const headers=Array.from(table.querySelectorAll('thead th'));
        if (labels.some((label,i)=>headers[i]?.textContent.trim()!==label)) issues.push('column headers');
        const names=table.querySelectorAll('tbody [data-label="Workspace"]');
        if (names.length!==directory.length) issues.push('missing records');
        for (const [index,name] of names.entries()) {
          const item=directory[index],row=name.closest('tr'),link=name.querySelector('a[data-staff-record]');
          if (!item || !link || !fits(link) || link.textContent.trim()!==item.workspace ||
              new URL(link.href).searchParams.get('record')!==item.wid ||
              new URL(link.href).searchParams.get('tab')!=='Workspaces') issues.push('record link '+index);
          for (const [i,label] of labels.entries()) {
            const cell=row.querySelector('[data-label="'+label+'"]'),head=headers[i];
            if (!head || !cell || !fits(head) || !fits(cell) || Math.abs(rect(cell).left-rect(head).left)>1 ||
                cell.scrollWidth>cell.clientWidth+1) issues.push(label+' misaligned or clipped at record '+index);
            if (cell && getComputedStyle(cell).borderBottomWidth!=='0px') issues.push('uneven divider '+index);
            if (i && cell?.textContent.trim()!==(i===1?item?.kind:item?.plan)) issues.push(label+' value '+index);
          }
          if (tab==='Workspaces') {
            const email=row.querySelector('[data-label="Email"]');
            if (!email || !fits(email) || !email.textContent.includes(item?.email) ||
                email.scrollWidth>email.clientWidth+1) issues.push('email '+index);
            else if (innerWidth<=390 && (rect(email).width<rect(row).width*.9 ||
                rect(email).top<rect(name).bottom-1)) issues.push('email must span its own line '+index);
          }
        }
        const controls=tab==='Workspaces'
          ? ['[data-subscription-activity]','[data-grant]','[data-staff-search] input','[name=filter]','[name=plan]',
            '[data-staff-search] [type=submit]','[data-staff-clear]']
          : ['a[href="/admin?tab=Workspaces"].staff-panel-link'];
        for (const selector of controls) {
          const node=content.querySelector(selector);
          if (!node || !fits(node)) issues.push('control '+selector);
        }
        return issues;
      },{tab,directory});
      assert.deepEqual(failures,[],tab+' at '+width+'px: '+failures.join(', '));
      if (width===390 && process.env.MOBILE_SCREENSHOTS) {
        const panel=page.locator('#staff-content :is(.staff-panel,.panel):has(table.staff-table)');
        await panel.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
        fs.mkdirSync(process.env.MOBILE_SCREENSHOTS,{recursive:true});
        const file=tab==='Analytics'?'16-directory-preview.png':'17-workspace-directory.png';
        await panel.screenshot({path:path.join(process.env.MOBILE_SCREENSHOTS,file),animations:'disabled'});
      }
    }
  }
  assert.deepEqual(state.errors,[]);
});

test('Staff • Super Admin has the complete website menu and can open management controls',async t=>{
  const app=await staffPhone(t,'Super Admin');
  const {page,state}=app;
  await dashboard(app);
  await page.locator('.staff-menu-toggle').click();
  await page.evaluate(()=>window.staffFixture.backButton({canGoBack:true}));
  assert.equal(await page.locator('.staff-menu-toggle').getAttribute('aria-expanded'),'false');
  if(process.env.MOBILE_SCREENSHOTS){
    fs.mkdirSync(process.env.MOBILE_SCREENSHOTS,{recursive:true});
    await page.evaluate(()=>document.fonts.ready.then(()=>true));
    await page.screenshot({path:path.join(process.env.MOBILE_SCREENSHOTS,'05-staff.png'),animations:'disabled'});
    await page.locator('.staff-menu-toggle').click();
    await page.locator('#staff-sections').waitFor();
    await page.screenshot({path:path.join(process.env.MOBILE_SCREENSHOTS,'06-staff-menu.png'),animations:'disabled'});
  }
  await openTab(page,'Analytics');
  await page.locator('.staff-table').waitFor({state:'attached'});
  await page.locator('[data-finance-link]').click();
  const audit=page.locator('[data-finance-audit]');
  await audit.waitFor();
  await audit.locator('[data-finance-export]').click();
  await page.waitForFunction(()=>window.staffFixture.shared.length===1);
  const exported=await page.evaluate(()=>({files:window.staffFixture.files,shared:window.staffFixture.shared}));
  assert.equal(exported.files.length,1);
  assert.equal(exported.files[0].directory,'CACHE');
  assert.match(exported.files[0].data,/"'=1\+2"/);
  assert.match(exported.files[0].data,/10\.005/);
  assert.equal(exported.shared[0].files[0],'file:///cache/'+exported.files[0].path);
  await openTab(page,'Workspaces');
  const search=page.locator('[data-staff-search="Workspaces"]');
  await search.locator('input[name=query]').fill('household');
  await search.locator('button[type=submit]').click();
  await page.locator('.staff-match-count').filter({hasText:'1 match'}).waitFor();
  assert.deepEqual(state.search,{p_tab:'Workspaces',p_offset:0,p_query:'household',p_filter:'',p_plan:''});
  assert(!page.url().includes('household'));
  await page.locator('[data-grant]').click();
  await page.locator('dialog[open] [data-form=grant]').waitFor();
  await page.locator('dialog [data-close]').click();
  await openTab(page,'Users');
  await page.locator('[data-family-allowance]').waitFor();
  await openTab(page,'Plans');
  await page.locator('[data-price]').click();
  await page.locator('dialog[open] [data-form=price]').waitFor();
  await page.locator('dialog [data-close]').click();
  await openTab(page,'Settings');
  assert.match(await page.locator('#staff-content').innerText(),/Platform settings/);
  await page.locator('[data-alert-preferences] [data-alert-save]:enabled').waitFor();
  await page.locator('[data-android-manage]').click();
  const editor=page.locator('#dialog[open] [data-android-editor]');
  await editor.waitFor();
  assert.equal(await editor.locator('[name=noticeEnabled]').isChecked(),false);
  assert.equal(await editor.locator('[name=allowLater]').isChecked(),true);
  assert(await editor.locator('button[type=submit]').isDisabled());
  await page.locator('#dialog [data-close]').click();
  assert(state.reads.includes('Plans'));
  await signOut(app);
});

test('Staff • Finance takes priority over a customer membership and preserves invoice review permissions',async t=>{
  const app=await staffPhone(t,'Finance',{customer:true,width:360});
  const {page}=app;
  await dashboard(app);
  await openTab(page,'Finance');
  await page.locator('[data-finance-totals]').waitFor();
  assert.equal(await page.locator('[data-finance-link], [data-finance-export]').count(),0);
  await page.locator('[data-staff-invoice]').click();
  await page.locator('[data-staff-detail]').waitFor();
  assert.equal(await page.locator('[data-staff-detail] a[href*="tab=Users"],[data-staff-detail] a[href*="tab=Workspaces"]').count(),0);
  await page.locator('[data-staff-start-payment-review]').click();
  const review=page.locator('dialog[open] [data-staff-payment-review]');
  await review.locator('button[value=decline]').click();
  await review.locator('[role=alert]:visible').waitFor();
  assert.match(await review.innerText(),/reason for declining/);
  await page.locator('dialog [data-close]').click();
  await signOut(app);
});

test('Staff • Support can open enquiries and tickets without accessing financial records',async t=>{
  const app=await staffPhone(t,'Support',{width:375});
  const {page,state}=app;
  await dashboard(app);
  await openTab(page,'Enquiries');
  await page.locator('[data-close-enquiry]').waitFor();
  await openTab(page,'Support');
  await page.locator('[data-thread]').click();
  await page.locator('dialog[open] [data-form=reply] select[name=status]').waitFor();
  await page.locator('dialog [data-close]').click();
  assert(!state.reads.includes('Finance'));
  await signOut(app);
});

test('Staff • a removed staff-only role cannot reopen a cached dashboard',async t=>{
  const app=await staffPhone(t,'Support');
  const {page,state}=app;
  await dashboard(app);
  await openTab(page,'Support');
  const before=state.reads.length;
  state.role=null;
  await page.locator('.staff-menu-toggle').click();
  await page.locator('#staff-sections a').filter({hasText:'Dashboard'}).click();
  await page.locator('#mobile-login').waitFor();
  assert.equal(state.reads.length,before);
  assert.equal(await page.locator('.staff-app').count(),0);
  assert.equal(await page.evaluate(()=>sessionStorage.getItem('mb.session')),null);
  assert.deepEqual(state.errors,[]);
});

for(const role of Object.keys(roles))test('Staff • '+role+' MFA blocks records until the correct test code rotates the session',async t=>{
  const app=await staffPhone(t,role,{mfa:true,customer:role==='Super Admin'});
  const {page,state}=app;
  const gate=page.locator('[data-staff-code-gate] [data-staff-code]');
  await gate.locator('input[name=code]').fill('000000');
  await gate.locator('[type=submit]').click();
  await gate.locator('[role=alert]').filter({hasText:'Invalid test code'}).waitFor();
  assert.deepEqual(state.reads,[]);
  assert.equal(await page.locator('#staff-sections').count(),0);
  await gate.locator('input[name=code]').fill('123456');
  await gate.locator('[type=submit]').click();
  await dashboard(app);
  assert.equal(state.verified,1);
  assert.equal(await page.evaluate(()=>JSON.parse(sessionStorage.getItem('mb.session')).access_token),state.token);
  await signOut(app);
});

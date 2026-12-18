'use strict';

// Exercise the actual packaged pages on a phone viewport. Requests never leave
// Chromium. No web server, network fallback, service workers or real credentials.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');
const bundle = path.resolve(__dirname, 'www');
const local = 'https://localhost';
const apiOrigin = require('../config/production.json').url;
const types = {'.html':'text/html', '.js':'application/javascript', '.css':'text/css',
  '.png':'image/png', '.woff2':'font/woff2', '.svg':'image/svg+xml'};

// Screenshots are opt-in and come only from the intercepted fictional journey.
async function capture(page,name) {
  const dir=process.env.MOBILE_SCREENSHOTS;
  if (!dir) return;
  fs.mkdirSync(dir,{recursive:true});
  await page.evaluate(()=>document.fonts.ready.then(()=>true));
  await page.waitForFunction(()=>!document.querySelector('#toast')?.textContent);
  await page.screenshot({path:path.join(dir,name+'.png'),animations:'disabled',caret:'hide'});
}

async function phone(t, role, width, {offline=false}={}) {
  const browser = await chromium.launch({
    executablePath:process.env.CHROME_BIN || '/usr/bin/chromium',
    args:['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND']
  });
  t.after(() => browser.close());
  const context = await browser.newContext({
    viewport:{width,height:800}, isMobile:true, hasTouch:true, deviceScaleFactor:2,
    locale:'en-US', timezoneId:'Africa/Johannesburg', serviceWorkers:'block'
  });
  const user = {id:'u1',email:'pilot@example.invalid',user_metadata:{full_name:'Test Customer'}};
  const spaces = [
    {id:'home',owner_id:user.id,name:'Test home',kind:'Personal',currency:'USD',plan:'Free'},
    {id:'group',owner_id:user.id,name:'Test household',kind:'Family',currency:'USD',plan:'Family',paid_through:'2099-01-01'}
  ];
  const charges = spaces.map((space,i)=>({
    id:'bill-'+i,workspace_id:space.id,name:i?'Family water':'Home power',category:'Utilities',
    currency:'USD',decimal_value:i?'50.00':'120.00',due_date:'2026-12-15',recurrence:'Once-off'
  }));
  const errors=[], paths=[], payments=[];
  await context.addInitScript(()=>{
    window.testBridge = {listeners:{},links:[]};
    window.Capacitor = {isNativePlatform:()=>true,Plugins:{
      App:{
        addListener:async (name,callback)=>{window.testBridge.listeners[name]=callback;},
        minimizeApp:async ()=>{window.testBridge.minimized=true;}
      },
      Filesystem:{readdir:async ()=>({files:[]})},
      Browser:{open:async ({url})=>{window.testBridge.links.push(url);}}
    }};
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror',e=>errors.push(e.message));
  await page.clock.setFixedTime(new Date('2026-12-12T12:00:00Z'));
  await context.route('**/*',async route=>{
    const req=route.request(), url = new URL(req.url());
    if(url.origin === local) {
      const resource = ['/','/workspace','/workspace/','/v1'].includes(url.pathname)
        ? 'index.html' : url.pathname.slice(1);
      const file = path.resolve(bundle,resource);
      if (file.startsWith(bundle+path.sep) && fs.existsSync(file) && fs.statSync(file).isFile()) {
        return route.fulfill({path:file,contentType:types[path.extname(file)]||'application/octet-stream'});
      }
    }
    if(url.origin !== apiOrigin) {
      errors.push('Unrecognised network destination or missing asset: '+url.pathname);
      return route.abort('blockedbyclient');
    }
    const headers = {'Access-Control-Allow-Origin':local, 'Access-Control-Expose-Headers':'Content-Range',
      'Access-Control-Allow-Headers':'authorization, apikey, content-type, prefer',
      'Access-Control-Allow-Methods':'GET, POST, OPTIONS'};
    if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
    const send = value=>route.fulfill({status:200,headers,body:JSON.stringify(value),contentType:'application/json'});
    const endpoint=url.pathname;
    if (endpoint==='/rest/v1/rpc/android_release_notice' && req.method()==='POST') return send(null);
    paths.push(endpoint);
    if (endpoint==='/auth/v1/token' && url.search==='?grant_type=password') {
      return send({user,access_token:'fixture-access',refresh_token:'fixture-refresh',expires_at:4102444800});
    }
    if ((await req.allHeaders()).authorization !== 'Bearer fixture-access') errors.push('Missing test session on '+endpoint);
    if (endpoint==='/auth/v1/logout') {
      if (url.searchParams.get('scope')!=='local') errors.push('Logout would also affect website sessions');
      return send({});
    }
    if (endpoint==='/rest/v1/rpc/app_access') return send(role);
    if (endpoint==='/rest/v1/workspaces') return send(spaces);
    if (endpoint==='/rest/v1/rpc/record_workspace_visit') return send(null);
    if (endpoint==='/rest/v1/rpc/family_notifications') return send([]);
    if (endpoint==='/rest/v1/rpc/member_role') return send('Owner');
    if (endpoint==='/rest/v1/rpc/command_roster') return send([{id:user.id,role:'Owner',name:'Test Customer'}]);
    if (endpoint==='/rest/v1/rpc/free_payment_states') return send([{id:'bill-0',active:true}]);
    if (endpoint==='/rest/v1/rpc/billing_summary') {
      const w=spaces.find(space=>space.id===req.postDataJSON().p_workspace);
      return send({role:'Owner',status:'Active',plan:w.plan,active_items:1,catalog:[{plan:'Free',item_limit:5}]});
    }
    if (endpoint==='/rest/v1/rpc/record_payment') {
      const p=req.postDataJSON();
      payments.push({id:p.p_id,bill_id:p.p_bill,due_date:p.p_due,paid_date:p.p_date,decimal_value:p.p_amount,method:p.p_method});
      return send(p.p_id);
    }
    if (endpoint==='/rest/v1/rpc/personal_payment_edit_info' || endpoint==='/rest/v1/rpc/edit_personal_payment') {
      const p=req.postDataJSON();
      const row=payments.find(item=>item.id===p.p_payment && item.bill_id==='bill-0');
      if (!row || req.method()!=='POST') return route.abort('blockedbyclient');
      const revision=row.edit_revision??0;
      if (endpoint.endsWith('_info')) return send({revision,locked:false});
      if (p.p_revision!==revision || !p.p_request) return route.abort('blockedbyclient');
      Object.assign(row,{decimal_value:p.p_amount,paid_date:p.p_date,method:p.p_method,edit_revision:revision+1});
      return send(row.id);
    }
    if (endpoint==='/rest/v1/bills' || endpoint==='/rest/v1/payments') {
      const bills = endpoint.endsWith('/bills');
      const id = url.searchParams.get(bills?'workspace_id':'bills.workspace_id');
      const rows = charges.filter(charge=>'eq.'+charge.workspace_id===id);
      const values = bills ? rows : payments.filter(p=>rows.some(b=>b.id===p.bill_id));
      headers['Content-Range']=values.length?'0-'+(values.length-1)+'/'+values.length:'*/0';
      return send(values);
    }
    errors.push('Unexpected API operation: '+endpoint);
    return route.abort('blockedbyclient');
  });
  await page.goto(local+'/');
  await page.locator('#mobile-login').waitFor();
  assert.equal(await page.locator('body').getAttribute('data-surface'),'auth');
  await page.evaluate(()=>document.fonts.ready.then(()=>true));
  assert(await page.evaluate(()=>getComputedStyle(document.body).fontFamily.startsWith('Inter') &&
    document.fonts.check('700 24px Inter')),'Missing packaged Inter font');
  assert(await page.locator('#mobile-login :is(input,button,a)').evaluateAll(items=>
    items.every(item=>item.getBoundingClientRect().height>=44)),'Sign-in controls must be touch-friendly');
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Sign-in overflows a phone');
  if (role.customer && !offline) await capture(page,'01-sign-in');
  await page.locator('[href="/forgot-password"]').click();
  assert.deepEqual(await page.evaluate(()=>window.testBridge.links),['https://mushavobudget.com/forgot-password']);
  await page.locator('input[name=email]').fill(user.email);
  await page.locator('input[name=password]').fill('fixture-only-password');
  if(offline) await context.setOffline(true);
  await page.locator('#mobile-login button[type=submit]').click();
  return {page,paths,payments,errors};
}

test('Phone • sign in, save and correct one installment, verify plan, switch workspace and sign out',async t=>{
  const {page,paths,payments,errors}=await phone(t,{customer:true},390);
  const menu=()=>page.locator('[data-workspace-menu]:visible').first().click();
  await page.locator('#cc-next-title').waitFor();
  assert.equal(await page.locator('body').getAttribute('data-surface'),'workspace');
  assert(await page.locator('.phone-bar a').evaluateAll(links=>links.length===4 && links.every(a=>{
    const r=a.getBoundingClientRect();
    return r.left>=0 && r.right<=innerWidth && r.bottom<=innerHeight && r.height>=44;
  })),'Quick actions must fit within the phone screen');
  assert.equal(await page.locator('#cc-next-title').innerText(),'Home power');
  assert.match(await page.locator('.cc-spotlight').innerText(),/120\.00/);
  assert(!await page.evaluate(()=>localStorage.getItem('mb.session')));
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Dashboard overflows a phone');
  await capture(page,'02-dashboard');
  await page.locator('.cc-spotlight [data-cc-record]').click();
  const form=page.locator('[data-form=cc-record]');
  await form.locator('[value=partial]').check();
  await form.locator('[name=amount]').fill('35.25');
  await capture(page,'03-payment');
  await form.locator('button[type=submit]').click();
  await page.locator('.cc-spotlight').filter({hasText:'84.75'}).waitFor();
  assert.equal(payments.length,1);
  assert.equal(payments[0].bill_id,'bill-0');
  assert.equal(payments[0].decimal_value,'35.25');
  assert.equal(payments[0].due_date,'2026-12-15');
  await page.locator('[data-shortcut=Payments]').click();
  await page.locator('.payment-history-row[data-payment-history]').filter({hasText:'35.25'}).waitFor();
  await page.locator('[data-shortcut=Payments][aria-current=page]').waitFor();
  await page.locator('.payment-history-row[data-payment-history]').click();
  await page.locator('[data-edit-payment]').click();
  const editor=page.locator('dialog[open] [data-form=edit-payment]');
  await editor.locator('[name=amount]').fill('36.25');
  await editor.locator('button[type=submit]').click();
  await page.locator('[data-payment-history-detail]').filter({hasText:'Edited'}).filter({hasText:'36.25'}).waitFor();
  assert.equal(payments.length,1);
  assert.equal(payments[0].edit_revision,1);
  assert.equal(payments[0].decimal_value,'36.25');
  await menu();
  await page.evaluate(()=>window.testBridge.listeners.backButton({canGoBack:true}));
  assert.equal(await page.locator('.drawer-open').count(),0);
  assert.equal(new URL(page.url()).searchParams.get('tab'),'Payments');
  await menu();
  await page.locator('#workspace-navigation [data-section=Subscription]').click();
  await page.getByRole('heading',{name:'Plan status'}).waitFor();
  assert.match(await page.locator('.bl-workspace').innerText(),/Free/);
  assert.equal(await page.locator('[data-billing-purchase], [href*="/pricing"]').count(),0);
  await capture(page,'04-plan');
  await menu();
  await page.locator('[data-space]').selectOption('group');
  await page.locator('.bl-workspace h2').filter({hasText:'Test household'}).waitFor();
  await menu();
  await page.locator('#workspace-navigation [data-section=Dashboard]').click();
  await page.locator('.cc-item-name').filter({hasText:'Family water'}).first().waitFor();
  await menu();
  await page.locator('#workspace-navigation [data-signout]').click();
  await page.locator('#mobile-login').waitFor();
  assert(paths.includes('/auth/v1/logout'));
  assert(await page.evaluate(()=>!sessionStorage.getItem('mb.session') && !localStorage.getItem('mb.session')));
  await page.goto(local+'/workspace');
  await page.locator('#mobile-login').waitFor();
  assert.equal(await page.locator('#command-center').count(),0);
  assert.deepEqual(errors,[]);
});

test('Phone • unassigned accounts cannot enter the staff console or customer workspace',async t=>{
  const {page,paths,errors}=await phone(t,{customer:false,staff_role:null,staff_mfa_required:false},320);
  await page.locator('#mobile-login [role=alert]:visible').waitFor();
  assert.match(await page.locator('#mobile-login [role=alert]').textContent(),/unavailable/);
  assert(paths.includes('/rest/v1/rpc/app_access'));
  assert(!paths.includes('/rest/v1/workspaces'));
  assert(!paths.includes('/rest/v1/rpc/staff_navigation'));
  assert(await page.evaluate(()=>!sessionStorage.getItem('mb.session') && !localStorage.getItem('mb.session')));
  assert.deepEqual(errors,[]);
});

test('Phone • offline entry makes no request and a reconnect permits one login', async t=>{
  const {page,paths,errors}=await phone(t,{customer:true},360,{offline:true});
  await page.locator('#connection:visible').waitFor();
  await page.locator('#mobile-login [role=alert]:visible').waitFor();
  assert.equal(paths.length,0);
  assert.equal(await page.evaluate(()=>sessionStorage.getItem('mb.session')),null);
  await page.locator('#reveal').click();
  assert.equal(await page.locator('#password').getAttribute('type'),'text');
  await page.locator('#reveal').click();
  assert.equal(await page.locator('#password').getAttribute('type'),'password');
  await page.context().setOffline(false);
  await page.locator('#connection').waitFor({state:'hidden'});
  await page.locator('#mobile-login button[type=submit]').click();
  await page.locator('#cc-next-title').waitFor();
  assert.equal(paths.filter(s=>s==='/auth/v1/token').length,1);
  assert.deepEqual(errors,[]);
});

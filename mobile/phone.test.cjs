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

async function phone(t, role, width, {offline=false,live=false}={}) {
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
  const catalog=['Free','Personal','Family','Business'].map(plan=>({
    plan,title:plan,available:true,item_limit:plan==='Free'?5:null,
    included_seats:['Free','Personal'].includes(plan)?1:5,description:'Fictional offer',features:['Finance analytics']
  }));
  const prices=[['Personal','Monthly','2.50'],['Personal','Annual','25.00'],['Family','Monthly','5.00'],
    ['Family','Annual','50.00'],['Business','Annual','100.00']].map(([plan,cycle,amount])=>({
      id:plan+'-'+cycle,plan,cycle,currency:'USD',amount,active:true,decimal_value:amount,
      included_seats:plan==='Personal'?1:5
    }));
  const server={spaces,charges,catalog,prices,quotes:[],uploads:[],submissions:[]};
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
  const time = new Date('2026-12-12T12:00:00Z');
  if (live) await page.clock.install({time});
  else await page.clock.setFixedTime(time);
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
      'Access-Control-Allow-Headers':'authorization, apikey, content-type, prefer, x-client-info',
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
    if(endpoint==='/rest/v1/rpc/policy_acceptance_status') return send({user_id:user.id,
      terms_version:'2026-12-21.2',privacy_version:'2026-12-21.3',accepted_at:'2026-12-21T12:00:00Z'});
    if (endpoint==='/rest/v1/rpc/app_access') return send(role);
    if (endpoint==='/rest/v1/workspaces') {
      const rows=structuredClone(spaces);
      const hold=server.holdNextRead;
      if (hold) {
        delete server.holdNextRead;
        await hold;
      }
      return send(rows);
    }
    if (endpoint==='/rest/v1/rpc/record_workspace_visit') return send(null);
    if (server.savings && req.method()==='POST' &&
        ['/rest/v1/rpc/savings_goals','/rest/v1/rpc/save_savings_goal'].includes(endpoint)) {
      const p=req.postDataJSON(), state=server.savings, goal=state.goals[0];
      if (p.p_workspace!==state.workspace) return route.abort('blockedbyclient');
      if (endpoint.endsWith('/savings_goals')) return send(state);
      if (p.p_action==='create' && !goal && p.p_revision===0 && p.p_request && p.p_goal===p.p_request) {
        state.goals.push({...p.p_values,id:p.p_goal,revision:1,archived:false,saved:'0.00',mine:'0.00',recent:[]});
      } else if (p.p_action==='add' && goal && p.p_goal===goal.id && p.p_revision===1 &&
          goal.revision===1 && p.p_request!==goal.id && p.p_values.currency===goal.currency) {
        goal.revision++;
        goal.mine=goal.saved=p.p_values.amount;
        goal.recent.push({by_me:true,at:'2026-12-12T12:00:00Z',amount:goal.mine});
      } else {
        errors.push('Unexpected savings action or revision');
        return route.abort('blockedbyclient');
      }
      return send(state);
    }
    if (endpoint==='/rest/v1/rpc/family_notifications') return send([]);
    if (endpoint==='/rest/v1/rpc/member_role') return send('Owner');
    if (endpoint==='/rest/v1/rpc/command_roster') return send([{id:user.id,role:'Owner',name:'Test Customer'}]);
    if (endpoint==='/rest/v1/rpc/cashbook_access' && req.postDataJSON().p_workspace==='home')
      return send({allowed:true,reason:'family',days_left:0});
    if (req.method()==='GET' && url.searchParams.get('workspace_id')==='eq.home') {
      if (endpoint==='/rest/v1/accounts'||endpoint==='/rest/v1/movements') {
        headers['Content-Range']='0-0/1';
        return send(endpoint.endsWith('accounts')
          ? [{id:'wallet',name:'Wallet',currency:'USD',kind:'Cash',balance_date:'2026-12-01',decimal_value:'50.00'}]
          : [{id:'income',label:'Income',category:'Salary',currency:'USD',value_date:'2026-12-07',account_id:'wallet',decimal_value:'40.00'}]);
      }
      if (endpoint==='/rest/v1/tickets') {
        if (url.searchParams.get('id')==='eq.closed-1')return send([{status:'Closed'}]);
        return send([{id:'closed-1',subject:'Test ticket',status:'Open',message:'Help with reports'}]);
      }
    }
    if (endpoint==='/rest/v1/ticket_messages' && req.method()==='GET' && url.searchParams.get('ticket_id')==='eq.closed-1')
      return send([{created_at:'2026-12-10T10:00:00Z',body:'Your report is available.'}]);
    if (endpoint==='/rest/v1/rpc/free_payment_states') return send([{id:'bill-0',active:true}]);
    if (endpoint==='/rest/v1/prices' && req.method()==='GET' && url.searchParams.get('active')==='eq.true') {
      headers['Content-Range']='0-'+(prices.length-1)+'/'+prices.length;
      return send(prices);
    }
    if (endpoint==='/rest/v1/invoices' && req.method()==='GET' && server.submitted &&
        url.searchParams.get('user_id')==='eq.'+user.id && url.searchParams.get('or')?.includes('workspace_id.eq.home')) {
      const payment=server.submitted;
      headers['Content-Range']='0-0/1';
      return send([{id:payment.p_id,status:'In review',user_id:user.id,workspace_id:'home',
        plan:payment.p_quote.plan,cycle:payment.p_quote.cycle,amount:payment.p_quote.amount,currency:payment.p_quote.currency,
        method:payment.p_method,proof_path:payment.p_proof,reference:payment.p_ref}]);
    }
    if (endpoint==='/rest/v1/rpc/billing_summary') {
      const w=spaces.find(space=>space.id===req.postDataJSON().p_workspace);
      return send({role:w.owner_id===user.id?'Owner':'Member',status:'Active',plan:w.plan,paid_through:w.paid_through,
        active_items:1,catalog,currency:w.currency,used:1,seats:w.kind==='Personal'?1:5,active:1,pending:0,
        pending_plans:server.submitted?[server.submitted.p_quote.plan]:[]});
    }
    if (endpoint==='/rest/v1/rpc/billing_quote' && req.method()==='POST') {
      const p=req.postDataJSON();
      server.quotes.push(p);
      const price=prices.find(row=>row.id===p.p_price),space=spaces.find(row=>row.id===p.p_workspace);
      if(!price || space?.owner_id!==user.id || !catalog.find(row=>row.plan===price.plan)?.available) {
        errors.push('Quote for an unavailable plan or someone else’s workspace');
        return route.abort('blockedbyclient');
      }
      return send({workspace_id:space.id,name:p.p_name||space.name,price_id:price.id,plan:price.plan,cycle:price.cycle,
        currency:price.currency,purchase_type:p.p_purchase,amount:price.amount,base_amount:price.amount,
        seats:p.p_seats,included_seats:price.included_seats,term_start:'2026-12-12',term_end:'2027-12-12',
        expires_at:'2026-12-12T12:15:00Z',payment_country:p.p_country,
        payment_methods:p.p_country==='ZW'?[{key:'ecocash',country:'ZW',label:'EcoCash',
          details:{name:'Fictional wallet',number:'0000000000'}}]:[]});
    }
    if (endpoint.startsWith('/storage/v1/object/billing-proofs/'+user.id+'/') && req.method()==='POST') {
      server.uploads.push({key:endpoint.slice('/storage/v1/object/billing-proofs/'.length),
        body:req.postDataBuffer()?.toString(),type:req.headers()['content-type']});
      return send({});
    }
    if (endpoint==='/rest/v1/rpc/billing_submit' && req.method()==='POST') {
      const p=req.postDataJSON();
      server.submissions.push(p);
      if(server.loseReply) {
        server.loseReply=false;
        return route.fulfill({status:503,headers,json:{message:'Reply interrupted'}});
      }
      server.submitted=p;
      return send(p.p_id);
    }
    if (endpoint==='/rest/v1/rpc/edit_installment' && server.estimated) {
      const payload=req.postDataJSON(),row=charges[0];
      if (payload.p_revision!==row.plan_revision || payload.p_bill!==row.id ||
          payload.p_due!==row.due_date || payload.p_values.date!==row.due_date ||
          payload.p_action!=='edit'||payload.p_values.estimated!==false) {
        errors.push('Unexpected installment confirmation');
        return route.abort('failed');
      }
      Object.assign(row.installment_plan.slots[0],{estimated:false,amount:payload.p_values.amount});
      row.plan_revision++;
      return send(null);
    }
    if (endpoint==='/rest/v1/rpc/record_payment') {
      if ((await req.allHeaders())['x-client-info']!=='mushavo-budget/1 tz=Africa/Johannesburg')
        errors.push('Payment omitted the phone time zone');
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
  if (role.customer && !offline && !live) await capture(page,'01-sign-in');
  await page.locator('[data-phone-account=forgot]').click();
  await page.locator('[data-form=phone-forgot]').waitFor();
  assert.deepEqual(await page.evaluate(()=>window.testBridge.links),[]);
  await page.locator('[data-phone-back]').click();
  await page.locator('#mobile-login').waitFor();
  await page.locator('input[name=email]').fill(user.email);
  await page.locator('input[name=password]').fill('fixture-only-password');
  if(offline) await context.setOffline(true);
  await page.locator('#mobile-login button[type=submit]').click();
  return {page,paths,payments,errors,server};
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
  await page.getByRole('heading',{name:'Plan and billing'}).waitFor();
  assert.match(await page.locator('.bl-workspace').innerText(),/Free/);
  assert.equal(await page.locator('.bl-catalog .bl-plan').count(),4);
  assert.equal(await page.locator('[data-phone-web], [href*="/pricing"]').count(),0);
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

test('Phone • savings progress, monthly spending and paid payment history',async t=>{
  const {page,paths,payments,errors,server}=await phone(t,{customer:true},390,{live:true});
  await page.locator('#cc-next-title').waitFor();
  server.savings={workspace:'home',role:'Owner',goals:[]};
  await page.locator('[data-savings-goals]').click();
  const dialog=page.locator('#dialog[open]');
  const form=dialog.locator('[data-form=savings-goal]');
  await dialog.locator('[data-savings=create]').click();
  await form.locator('[name=name]').fill('Emergency fund');
  await form.locator('[name=target]').fill('400.00');
  await form.locator('[name=due_on]').fill('2027-04-30');
  await form.locator('[type=submit]').click();
  await dialog.locator('[data-savings=add]').click();
  await form.locator('[name=amount]').fill('100.00');
  await form.locator('[type=submit]').click();
  await dialog.locator('.sg-card progress[aria-valuetext="25%"]').waitFor();
  assert.match(await dialog.locator('.sg-card').innerText(),/300\.00 remaining/);
  assert.equal(paths.filter(p=>p.endsWith('/save_savings_goal')).length,2);
  assert.equal(payments.length,0,'Saving progress must not record a payment');
  assert(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'Savings overflow the screen');
  await capture(page,'09-goals');
  await dialog.locator('[data-close]').click();
  await page.locator('[data-shortcut=Reports]').click();
  await page.locator('.spending-trends').waitFor();
  assert.equal(await page.locator('[data-payment-export]').count(),0,'Paid payment export leaked into Free');

  Object.assign(server.spaces[0],{plan:'Personal',paid_through:'2099-01-01T00:00:00Z',suspended:false});
  Object.assign(server.charges[0],{due_date:'2026-11-15',recurrence:'Monthly'});
  const row={bill_id:'bill-0',method:'Cash',payer_name:'Test Customer',due_date:'2026-12-15'};
  payments.push({...row,id:'p1',paid_date:'2026-12-11',decimal_value:'20.00'},
    {...row,id:'p2',paid_date:'2026-12-10',decimal_value:'30.00',voided_at:'2026-12-11T10:00:00Z'},
    {...row,id:'p3',due_date:'2026-11-15',paid_date:'2026-11-11',decimal_value:'10.00'});
  await page.evaluate(()=>switchToWorkspaceScreen('home','Reports',{refresh:true}));
  const trends=page.locator('.spending-trends');
  await trends.locator('[data-trend-month="2026-12"]').waitFor();
  assert.equal(await trends.locator('[data-trend-month]').count(),6);
  assert.match(await trends.locator('.trend-comparison').innerText(),/10\.00 more \(100%\)/);
  assert.match(await trends.locator('[data-trend-month="2026-12"]').innerText(),/20\.00/);
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Reports overflow the phone');
  await trends.evaluate(el=>el.scrollIntoView({block:'center'}));
  await capture(page,'10-reports');

  const report=page.locator('[data-payment-export]');
  const preview=report.locator('[data-pe-preview]');
  await preview.filter({hasText:'2 records · 1 reversed'}).waitFor();
  assert.match(await preview.innerText(),/20\.00/);
  await report.locator('[data-pe=status]').selectOption('Reversed');
  assert.match(await preview.innerText(),/1 record · 1 reversed · Net paid USD\s*0\.00/);
  await report.locator('[data-pe=status]').selectOption('Paid');
  assert.match(await preview.innerText(),/1 record · Net paid USD\s*20\.00/);
  const share=report.getByRole('button',{name:'Share payments CSV'});
  assert(await share.isEnabled());
  await report.locator('[data-pe=start]').fill('2026-12-12');
  await report.locator('[data-pe=start]').blur();
  await preview.filter({hasText:'No payments match these filters.'}).waitFor();
  assert(await share.isDisabled());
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

// Model a change made on a different device, keeping the original phone page
// open with its real navigation, plan cache, drafts and refresh timers.
async function livePhone(t) {
  const fixture=await phone(t,{customer:true},360,{live:true});
  const {page,server,paths,errors}=fixture;
  await page.locator('#cc-next-title').waitFor();
  await page.evaluate(()=>{window.testBridge.firstDocument=true;});
  const menu=()=>page.locator('[data-workspace-menu]:visible').first().click();
  const plan=page.locator('.bl-plan-tag strong');
  const access=page.locator('#workspace-navigation [data-access]');
  const openPlan=async()=>{
    await menu();
    await page.locator('#workspace-navigation [data-section=Subscription]').click();
    await plan.waitFor();
    // Finish any check triggered by entering the plan tab before simulating
    // a separate change on the server.
    await page.evaluate(()=>window.liveWorkspace.check());
  };
  const updatePlan=(value,until)=>Object.assign(server.spaces[0],{plan:value,paid_through:until});
  const resume=()=>page.evaluate(()=>{
    const change=window.testBridge.listeners.appStateChange;
    change({isActive:false});
    change({isActive:true});
  });
  const verify=async()=>{
    assert.equal(await page.evaluate(()=>window.testBridge.firstDocument),true,'must not reload the document');
    assert.equal(paths.filter(p=>p==='/auth/v1/token').length,1,'must not require another login');
    assert.deepEqual(errors,[]);
  };
  return {...fixture,menu,plan,access,openPlan,updatePlan,resume,verify};
}

test('Phone • a grant replaces Free on the open plan screen and drawer, then brief resume and reconnect refresh it',async t=>{
  const {page,plan,access,openPlan,updatePlan,resume,verify}=await livePhone(t);
  await openPlan();
  assert.equal(await plan.innerText(),'Free');
  updatePlan('Personal','2028-01-01');
  await page.clock.fastForward(16000);
  await plan.filter({hasText:'Personal'}).waitFor();
  await page.evaluate(()=>window.liveWorkspace.check());
  assert.match(await access.textContent(),/Personal - Active/);
  assert.match(await page.locator('.bl-facts').innerText(),/2028/);
  // A renewal can change the end date without changing the plan name.
  updatePlan('Personal','2029-01-01');
  await resume();
  await page.locator('.bl-facts').filter({hasText:'2029'}).waitFor();
  await page.context().setOffline(true);
  await page.locator('#connection:visible').waitFor();
  updatePlan('Free',null);
  await page.context().setOffline(false);
  await plan.filter({hasText:'Free'}).waitFor();
  assert.match(await access.textContent(),/Free - Active/);
  assert.doesNotMatch(await page.locator('.bl-facts').innerText(),/2029/);
  await verify();
});

test('Phone • an external bill change appears without a restart, and a plan change cannot discard or submit a payment draft',async t=>{
  const {page,server,access,updatePlan,payments,resume,verify}=await livePhone(t);
  server.charges[0].name='Updated home power';
  await resume();
  await page.locator('#cc-next-title').filter({hasText:'Updated home power'}).waitFor();
  await page.locator('.cc-spotlight [data-cc-record]').click();
  const form=page.locator('dialog[open] [data-form=cc-record]');
  await form.locator('[value=partial]').check();
  await form.locator('[name=amount]').fill('31.25');
  updatePlan('Personal','2028-01-01');
  await page.clock.fastForward(16000);
  await resume();
  await page.evaluate(()=>window.liveWorkspace.check());
  assert.equal(await form.locator('[name=amount]').inputValue(),'31.25');
  assert.equal(payments.length,0);
  await form.locator('button[type=submit]').click();
  await page.locator('.cc-spotlight').filter({hasText:'88.75'}).waitFor();
  assert.equal(payments.length,1);
  assert.equal(payments[0].decimal_value,'31.25');
  assert.match(await access.textContent(),/Personal - Active/);
  await verify();
});

test('Phone • a delayed Personal refresh cannot replace the Family workspace after switching',async t=>{
  const {page,server,menu,plan,openPlan,updatePlan,verify}=await livePhone(t);
  await openPlan();
  updatePlan('Personal','2028-01-01');
  let release;
  server.holdNextRead=new Promise(resolve=>{release=resolve;});
  const requested=page.waitForRequest(req=>req.method()==='GET' && new URL(req.url()).pathname==='/rest/v1/workspaces');
  await page.evaluate(()=>{window.testBridge.pendingRefresh=window.liveWorkspace.check();});
  try {
    await requested;
    await menu();
    await page.locator('[data-space]').selectOption('group');
    await page.locator('.bl-workspace h2').filter({hasText:'Test household'}).waitFor();
  } finally { release(); }
  await page.evaluate(()=>window.testBridge.pendingRefresh);
  assert.equal(await plan.innerText(),'Family');
  assert.equal(new URL(page.url()).searchParams.get('workspace'),'group');
  await verify();
});

test('Phone • a subscription grant updates the open menu without closing it',async t=>{
  const {page,access,menu,updatePlan,verify}=await livePhone(t);
  await menu();
  const drawer=page.locator('.drawer-open #workspace-navigation');
  await drawer.waitFor();
  assert.match(await access.textContent(),/Free - Active/);
  updatePlan('Personal','2028-01-01');
  await page.clock.fastForward(16000);
  await drawer.locator('[data-access]').filter({hasText:'Personal - Active'}).waitFor();
  assert.match(await drawer.locator('.workspace-profile small').innerText(),/Personal$/);
  await drawer.locator('[data-section=Subscription]').click();
  await page.locator('.bl-plan-tag strong').filter({hasText:'Personal'}).waitFor();
  await verify();
});


test('Phone • Cashbook actions stay in entry details and closed customer tickets are read-only',async t=>{
  const {page,errors}=await phone(t,{customer:true},375,{live:true});
  await page.locator('#cc-next-title').waitFor();
  await page.locator('[data-shortcut=Cashbook]').click();
  await page.locator('#cashbook-ledger [data-cb-details=income]').click();
  const dialog=page.locator('#dialog[open]');
  assert.equal(await page.locator('#cashbook-ledger [data-reverse]').count(),0);
  assert(await dialog.locator('[data-reverse=income]').isEnabled());
  assert(await dialog.locator('[data-cb-edit=income]').isEnabled());
  await dialog.locator('[data-close]').click();
  await page.locator('[data-workspace-menu]:visible').first().click();
  await page.locator('#workspace-navigation footer a').click();
  await page.locator('[data-thread=closed-1]').click();
  await dialog.getByText('This ticket is closed.').waitFor();
  assert.match(await dialog.innerText(),/Your report is available/);
  assert.equal(await dialog.locator('[data-form=reply]').count(),0);
  assert.deepEqual(errors,[]);
});

test('Phone • Close, Escape and Back protect the same payment and unsaved proof', async t=>{
  const {page,payments,verify}=await livePhone(t);
  await page.locator('.cc-spotlight [data-cc-record]').click();
  const panel=page.locator('#dialog[open]');
  const form=panel.locator('form[data-form=cc-record]');
  await form.locator('[value=partial]').check();
  await form.locator('[name=amount]').fill('31.25');
  await form.locator('[name=notes]').fill('Fictional installment');
  await form.locator('[name=file]').setInputFiles({
    name:'fixture.pdf',mimeType:'application/pdf',buffer:Buffer.from('Fictional proof')
  });
  await page.evaluate(()=>{
    window.testBridge.confirmations=[];
    window.confirm=prompt=>{
      window.testBridge.confirmations.push(prompt);
      return !!window.testBridge.discard;
    };
  });
  const back=()=>page.evaluate(()=>window.testBridge.listeners.backButton({canGoBack:true}));
  const close=()=>panel.locator('[data-close]').click();
  let count=0;
  for(const exit of [close,()=>page.keyboard.press('Escape'),back]){
    await exit();
    await page.waitForFunction(n=>window.testBridge.confirmations.length>=n,++count);
    assert.equal(await form.locator('[name=amount]').inputValue(),'31.25');
    assert.equal(await form.locator('[name=notes]').inputValue(),'Fictional installment');
    assert.equal(await form.locator('[name=file]').evaluate(input=>input.files[0]?.name),'fixture.pdf');
    assert.equal(await page.evaluate(()=>unsavedWork.hasPending()),true);
  }
  await page.evaluate(()=>{window.testBridge.discard=true;});
  await back();
  await panel.waitFor({state:'hidden'});
  assert.deepEqual(await page.evaluate(()=>window.testBridge.confirmations),Array(4).fill('Close without saving?'));
  assert.equal(await page.evaluate(()=>unsavedWork.hasPending()),false);
  assert.equal(payments.length,0);
  await verify();
});

test('Phone • confirm an estimate and review the final figure before payment', async t=>{
  const {page,server,payments,verify}=await livePhone(t);
  const row=server.charges[0];
  server.estimated=true;
  row.plan_revision=1;
  row.installment_plan={versions:[{starts:row.due_date,first_due:row.due_date,cadence:'Once-off',amount:'120'}],
    slots:[{nominal_due:row.due_date,effective_due:row.due_date,estimated:true,amount:'120'}]};
  await page.evaluate(()=>window.liveWorkspace.check());
  await page.locator('.cc-spotlight [data-cc-confirm]').click();
  const editor=page.locator('dialog[open] form[data-form=confirm-amount]');
  assert.equal(await editor.locator('input[type=file]').count(),0);
  await editor.locator('[name=amount]').fill('87.25');
  await page.evaluate(()=>{window.confirm=()=>false;});
  await page.locator('dialog[open] [data-close]').click();
  assert.equal(await editor.locator('[name=amount]').inputValue(),'87.25');
  await editor.locator('[type=submit]').click();
  const payment=page.locator('dialog[open] [data-form=cc-record]');
  await payment.waitFor({timeout:7500});
  assert.equal(await payment.locator('[name=amount]').inputValue(),'87.25');
  assert.equal(await payment.locator('[name=revision]').inputValue(),'2');
  assert.equal(payments.length,0);
  await verify();
});

// Audit controls 10–24, 29–32, 36, 44–47, 51–52, 79–80, 83–84 and 90–92.
// Use the packaged app's real menu, checkout and receipt upload. Every request
// above is intercepted, including failures and the private proof object.
test('Phone • compare annual and monthly, request a quote and retry the same payment with its proof',async t=>{
  const {page,server,openPlan,verify}=await livePhone(t);
  await openPlan();
  const choose=plan=>page.locator('.bl-catalog [data-billing-action=choose][data-plan='+plan+']');
  const business=page.locator('.bl-plan:has([data-billing-action=choose][data-plan=Business])');
  assert.equal(await page.locator('.bl-catalog select[data-billing-currency]').inputValue(),'USD');
  assert.match(await business.innerText(),/Annual only/);
  assert.ok(await choose('Business').isHidden());
  assert.ok(await choose('Personal').isEnabled());
  assert.ok(await choose('Family').isEnabled());
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  await business.locator('[data-billing-action=view-annual]').click();
  await page.locator('[data-cycle=Annual][aria-pressed=true]').waitFor();
  assert.match(await business.innerText(),/100\.00/);
  assert.ok(await choose('Business').isVisible());
  assert.equal(server.quotes.length,0,'Toggling pricing should not request a payment');
  await choose('Personal').click();
  const form=page.locator('dialog[open] [data-billing-purchase]');
  const field=name=>form.locator('[name='+name+']');
  const submit=form.locator('button[type=submit]');
  await field('paymentCountry').waitFor();
  assert.equal(await field('cycle').inputValue(),'Annual');
  assert.equal(server.quotes.at(-1).p_price,'Personal-Annual');
  assert.equal(server.quotes.at(-1).p_country,null);
  assert.equal(await field('method').count(),0);
  assert.equal(await field('reference').count(),0);
  assert.ok(await submit.isHidden());
  await field('paymentCountry').selectOption('ZW');
  await field('method').selectOption('EcoCash');
  assert.match(await form.locator('[data-payment-destination]').innerText(),/Fictional wallet/);
  assert.equal(server.quotes.at(-1).p_country,'ZW');
  await field('payerName').fill('Fixture customer');
  await field('reference').fill('REF-TEST-1');
  await field('proof').setInputFiles({name:'fixture.pdf',mimeType:'application/pdf',buffer:Buffer.from('Test payment proof')});
  server.loseReply=true;
  await submit.click();
  await form.locator('[data-billing-error]').filter({hasText:'Reply interrupted'}).waitFor();
  assert.equal(server.submissions.length,1);
  await submit.click();
  await form.waitFor({state:'detached'});
  await choose('Personal').filter({hasText:'Awaiting approval'}).waitFor();
  assert.ok(await choose('Personal').isDisabled());
  assert.equal(server.submissions.length,2);
  assert.deepEqual(server.submissions[1],server.submissions[0],'Retry must reuse the complete payload');
  const request=server.submissions[0];
  assert.equal(request.p_workspace,'home');
  assert.equal(request.p_price,'Personal-Annual');
  assert.equal(request.p_purchase,'renew');
  assert.equal(request.p_method,'EcoCash');
  assert.equal(request.p_ref,'REF-TEST-1');
  assert.equal(request.p_payer_name,'Fixture customer');
  assert.equal(request.p_quote.amount,'25.00');
  assert.ok(request.p_id && request.p_proof.startsWith('u1/'+request.p_id+'/'));
  assert.deepEqual(server.uploads,[{key:request.p_proof,type:'application/pdf',body:'Test payment proof'}]);
  const history=page.locator('[data-billing-history]');
  await history.locator('summary').click();
  const row=history.locator('.bl-invoice').filter({hasText:'REF-TEST-1'});
  await row.waitFor();
  assert.match(await row.innerText(),/In review/);
  assert.ok(await row.locator('[data-billing-action=proof]').isVisible());
  // A background update must not snap the user back to the top of billing
  // merely because the current view has populated its invoice list.
  await page.evaluate(()=>window.liveWorkspace.check());
  assert.ok(await row.isVisible());
  assert.equal(server.submissions.length,2);
  assert.deepEqual(await page.evaluate(()=>window.testBridge.links),[]);
  await verify();
});

test('Phone • unpublished plans and another owner’s Family subscription cannot be bought or renewed',async t=>{
  const {page,server,menu,openPlan,verify}=await livePhone(t);
  server.catalog.find(p=>p.plan==='Personal').available=false;
  server.spaces[1].owner_id='other';
  await openPlan();
  const closed=page.locator('.bl-catalog [data-billing-action=choose][data-plan=Personal]');
  assert.ok(await closed.isHidden());
  assert.ok(await closed.isDisabled());
  assert.match(await page.evaluate(async()=>{
    try {await openWorkspaceBilling('choose','home','Personal','Personal-Monthly');}
    catch(e){return e.message;}
    return '';
  }),/unavailable/i);
  await menu();
  await page.locator('[data-space]').selectOption('group');
  const group=page.locator('[data-billing-root=group]');
  await group.waitFor();
  assert.match(await group.innerText(),/managed and paid for by the family owner/i);
  assert.equal(await group.locator('[data-billing-action=pay],[data-billing-history],[data-invoice-list]').count(),0);
  await page.evaluate(async()=>{await openWorkspaceBilling('renew','group');await openWorkspaceBilling('seats','group');});
  assert.equal(await page.locator('[data-billing-purchase]').count(),0);
  assert.deepEqual(server.quotes,[]);
  assert.deepEqual(server.submissions,[]);
  assert.deepEqual(await page.evaluate(()=>window.testBridge.links),[]);
  await verify();
});

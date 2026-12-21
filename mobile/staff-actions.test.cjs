'use strict';

// Exercise the packaged staff controls. Every page, API response and write is
// intercepted in memory, with DNS disabled even if a fixture misses a request.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const bundle = path.resolve(__dirname, 'www');
const origin = 'https://localhost';
const api = require('../config/production.json').url;
let browser;
const grantOwner='14000000-0000-4000-8000-000000000001';
const grantSpace='14000000-0000-4000-8000-000000000002';
const grantTickets=['14000000-0000-4000-8000-000000000003','14000000-0000-4000-8000-000000000005'];
const grantEmail='owner@example.invalid';
before(async () => {
  browser = await chromium.launch({
    executablePath: process.env.CHROME_BIN || '/usr/bin/chromium',
    args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND']
  });
});
after(async () => browser?.close());

async function panel(t,role,tab) {
  const context = await browser.newContext({viewport:{width:390,height:840},isMobile:true,hasTouch:true,serviceWorkers:'block'});
  t.after(async () => context.close());
  const errors=[], writes=[], previews=[], searches=[];
  let grantPreview;
  const user = {id:'fixture-operator',email:'operator@example.invalid'};
  const appAccess = {staff_role:role,customer:false,staff_mfa_required:false};
  await context.addInitScript(session => {
    if(location.origin!=='https://localhost') return;
    sessionStorage.setItem('mb.session',JSON.stringify(session));
    window.Capacitor={isNativePlatform:()=>true,Plugins:{
      App:{addListener:async()=>{},minimizeApp:async()=>{}},
      Filesystem:{readdir:async()=>({files:[]})}
    }};
  },{user,appAccess,access_token:'test-operator',refresh_token:'test-refresh',expires_at:4102444800});
  const invoice = {id:'inv-1',plan:'Family',cycle:'Monthly',status:'In review',amount:'17.50',currency:'USD',reference:'TEST'};
  const price = {id:'rate-1',plan:'Personal',cycle:'Monthly',amount:'22.00',currency:'ZAR'};
  const rows={
    Workspaces:[], Plans:[price], Finance:[invoice],
    Support:[{id:'case-1',subject:'Sample question',status:'Open',message:'How do I open a report?'}],
    Enquiries:[{id:'query-1',name:'Test visitor',topic:'Account',email:'visitor@example.invalid',message:'Sample message',status:'New'}]
  };
  await context.route('**/*',async route=>{
    const req=route.request(), url=new URL(req.url());
    const fail=()=>{errors.push(req.method()+' '+url.pathname);return route.abort('blockedbyclient');};
    if(url.origin===origin) {
      const file=path.resolve(bundle,url.pathname==='/admin'?'admin.html':url.pathname.slice(1));
      if(!file.startsWith(bundle+path.sep) || !fs.statSync(file,{throwIfNoEntry:false})?.isFile())return fail();
      return route.fulfill({path:file});
    }
    if(url.origin!==api)return fail();
    const headers={'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Methods':'GET, POST, PATCH, OPTIONS',
      'Access-Control-Allow-Headers':'apikey, authorization, content-type, prefer'};
    if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
    const send=json=>route.fulfill({headers,status:200,json});
    if(url.pathname==='/rest/v1/rpc/android_release_notice' && req.method()==='POST')return send(null);
    if((await req.allHeaders()).authorization!=='Bearer test-operator')return fail();
    const endpoint=url.pathname.slice('/rest/v1/'.length);
    if(!url.pathname.startsWith('/rest/v1/'))return fail();
    if(endpoint==='rpc/app_access')return send(appAccess);
    if (endpoint==='tickets' && req.method()==='GET' && url.searchParams.get('id')==='eq.case-1' && role==='Support')return send([{status:rows.Support[0].status}]);
    const body=req.postDataJSON();
    if(endpoint==='rpc/staff_notifications' && body?.p_filter==='Count')return send({role,unread:0});
    if (role==='Super Admin' && tab==='Workspaces' && req.method()==='POST') {
      if(endpoint==='rpc/staff_subscription_activity') {
        if(writes.length!==1 || !grantPreview || body.p_offset!==0 || typeof body.p_query!=='string')return fail();
        searches.push(body);
        const grant={id:'grant:1',kind:'grant',occurred_at:'2029-01-01T12:00:00Z',owner_email:grantEmail,
          owner_id:grantOwner,workspace_id:'14000000-0000-4000-8000-000000000004',workspace_name:grantPreview.name,
          operator_id:user.id,operator_email:'<i>operator</i>@example.invalid',reason:grantPreview.reason,
          before:null,after:grantPreview.after,invoice_id:null,receipt:null};
        const rows=grant.workspace_name.includes(body.p_query)?[grant]:[];
        return send({role,total:rows.length,offset:0,rows});
      }
      if(endpoint==='rpc/staff_grant_options') {
        if (body.p_email!==grantEmail) return fail();
        return send({owner:grantOwner,email:grantEmail,can_create:true,workspaces:[
          {id:grantSpace,name:'Existing household',kind:'Family',plan:'Family',paid_through:'2030-01-01T00:00:00Z',seats:3,
            eligible:true,blocked_reason:null,currency:'USD'}
        ]});
      }
      if(endpoint==='rpc/staff_grant_preview') {
        previews.push(body);
        grantPreview={request:grantTickets[previews.length-1],owner:grantOwner,email:grantEmail,workspace:null,
          kind:body.p_kind,name:body.p_name,reason:body.p_reason,before:null,create:true,until:body.p_until,
          after:{plan:body.p_kind,paid_through:'2032-01-01T00:00:00Z',seats:body.p_seats,currency:'USD'},
          expires_at:new Date(Date.now()+600000).toISOString()};
        return send(grantPreview);
      }
      if(endpoint==='rpc/staff_grant_apply') {
        if(!grantPreview || body.p_request!==grantPreview.request)return fail();
        writes.push(['POST '+endpoint,body]);
        return send({...grantPreview,workspace:'14000000-0000-4000-8000-000000000004',applied_at:new Date().toISOString()});
      }
    }
    const methods=country=>(country==='ZW'?['bank_transfer','ecocash','innbucks','cash','other']:['bank_transfer','cash','other'])
      .map(key=>({key,country,enabled:false,revision:1,details:{},label:key}));
    if (role==='Super Admin' && endpoint==='rpc/staff_payment_methods')return send(methods(body.p_country));
    if(endpoint==='rpc/staff_navigation' && body?.p_tab===tab) {
      const result={role,customer:false,rows:rows[tab]||[],total:rows[tab]?.length||0};
      if(tab==='Payment Methods' && role==='Super Admin'){
        result.country=body.p_country;
        result.methods=methods(result.country);
      }
      if(tab==='Plans' && role==='Super Admin')
        result.plans=['Free','Personal','Family','Business'].map(plan=>({plan,available:true,priced:true}));
      if(tab==='Finance' && body.p_finance && role==='Finance')
        result.finance={role,start:'2026-08-01',end:'2026-08-31',totals:[]};
      return send(result);
    }
    if(endpoint==='rpc/staff_invoice_detail' && body?.p_id===invoice.id && role==='Finance') {
      return send({...invoice,role,customer:false});
    }
    if(endpoint==='ticket_messages' && req.method()==='GET' && url.searchParams.get('ticket_id')==='eq.case-1')return send([]);
    const op=req.method()+' '+endpoint+url.search;
    const allowed={
      'Super Admin':['PATCH prices?id=eq.rate-1&select=id','POST rpc/save_payment_method',
        'PATCH billing_catalog?plan=eq.Personal&available=eq.true&select=plan,available'],
      Finance:['POST rpc/billing_review'],
      Support:['POST rpc/staff_ticket_reply','PATCH enquiries?id=eq.query-1']
    };
    if(!allowed[role].includes(op))return fail();
    writes.push([op,body]);
    if(endpoint==='rpc/save_payment_method')return send({country:body.p_country,key:body.p_key,label:'Cash',enabled:body.p_enabled});
    if(endpoint==='billing_catalog')return send([{plan:'Personal',available:body.available}]);
    if(endpoint==='rpc/billing_review')invoice.status=body.p_approve?'Approved':'Declined';
    if(endpoint==='enquiries')rows.Enquiries[0].status=body.status;
    if(endpoint==='rpc/staff_ticket_reply')rows.Support[0].status=body.p_status;
    if(endpoint==='prices')Object.assign(price,body);
    return send(endpoint==='prices'?[{id:price.id}]:{});
  });
  const page=await context.newPage();
  page.on('pageerror',error=>errors.push(error.message));
  page.setDefaultTimeout(8000);
  await page.goto(origin+'/admin.html?tab='+encodeURIComponent(tab));
  await page.locator('#staff-content h1').filter({hasText:tab}).waitFor();
  assert.equal(new URL(page.url()).pathname,'/admin');
  const button=key=>page.locator('#staff-content [data-'+key+']');
  const form=page.locator('#dialog[open] form');
  async function save(){
    await form.locator('button[type=submit]').click();
    await page.locator('#dialog[open]').waitFor({state:'hidden'});
  }
  return {page,button,form,save,writes,errors,previews,searches};
}

test('Super Admin confirms one household grant and checks its private history',async t=>{
  const {page,button,writes,errors,previews,searches}=await panel(t,'Super Admin','Workspaces');
  const dialog=page.locator('#dialog[open]');
  const field=name=>dialog.locator('[name="'+name+'"]');
  const action=name=>dialog.getByRole('button',{name,exact:true});
  await button('grant').click();
  await field('email').fill(grantEmail);
  await field('kind').selectOption('Family');
  await action('Find workspaces').click();
  await field('workspace').locator('option[value="'+grantSpace+'"]').waitFor({state:'attached'});
  await field('workspace').selectOption('new');
  await field('name').fill('Test household');
  await field('until').fill('2031-12-31');
  await field('seats').fill('4');
  await field('reason').fill('Approved household support');
  await action('Preview grant').click();
  await action('Confirm grant').waitFor();
  const proposed={p_email:grantEmail,p_owner:grantOwner,p_workspace:null,p_create:true,p_kind:'Family',
    p_name:'Test household',p_until:'2031-12-31',p_seats:4,p_reason:'Approved household support'};
  assert.deepEqual(previews,[proposed]);
  for(const detail of [grantEmail,'Test household','Current access','Proposed access','Approved household support'])
    assert.ok((await dialog.innerText()).includes(detail),'Missing grant detail '+detail);
  assert.deepEqual(writes,[]);
  await action('Edit details').click();
  const reason='Revised <i>household</i> support';
  await field('reason').fill(reason);
  await action('Preview grant').click();
  await action('Confirm grant').waitFor();
  assert.deepEqual(previews,[proposed,{...proposed,p_reason:reason}]);
  assert.deepEqual(writes,[]);
  const previous=await button('subscription-activity').elementHandle();
  await action('Confirm grant').click();
  await dialog.waitFor({state:'hidden'});
  assert.deepEqual(writes,[['POST rpc/staff_grant_apply',{p_request:grantTickets[1]}]]);
  await page.waitForFunction(el=>!el.isConnected,previous);
  await page.setViewportSize({width:320,height:760});
  const url=page.url();
  assert.deepEqual(searches,[]);
  await button('subscription-activity').click();
  const log=dialog.locator('[data-subscription-log]');
  const entry=log.locator('details');
  await entry.locator('summary').waitFor();
  await field('query').fill('No match');
  await action('Search').click();
  await log.getByText('No matching changes.',{exact:true}).waitFor();
  assert.equal(await entry.count(),0);
  await field('query').fill(' Test household ');
  await action('Search').click();
  await entry.locator('summary').click();
  for(const text of ['Manual grant','By <i>operator</i>@example.invalid',reason,grantEmail,'Test household',
      'Before','No earlier record','After','Family','4 places']) {
    assert.ok((await entry.textContent()).includes(text),'Missing subscription history detail '+text);
  }
  assert.equal(await entry.locator('i').count(),0);
  assert.equal(await entry.locator('section time').getAttribute('datetime'),'2031-12-31');
  assert.ok(await dialog.evaluate(el=>innerWidth===320 && document.documentElement.scrollWidth<=320 &&
    [el,el.querySelector('[data-subscription-log]'),el.querySelector('details')].every(x=>x.scrollWidth<=x.clientWidth+1)));
  await action('Close').click();
  await page.locator('[data-subscription-log]').waitFor({state:'detached'});
  assert.equal(page.url(),url);
  assert.deepEqual(searches,['','No match','Test household'].map(p_query=>({p_query,p_offset:0})));
  assert.deepEqual(writes,[['POST rpc/staff_grant_apply',{p_request:grantTickets[1]}]]);
  assert.deepEqual(errors,[]);
});

for(const role of ['Finance','Support'])test(role+' cannot launch private subscription history',async t=>{
  const {page,button,writes,errors}=await panel(t,role,role);
  assert.equal(await button('subscription-activity').count(),0);
  await page.evaluate(()=>{
    const trigger=document.createElement('button');
    trigger.dataset.subscriptionActivity='';
    document.body.append(trigger);
    trigger.click();
    trigger.remove();
  });
  assert.equal(await page.locator('[data-subscription-log]').count(),0);
  assert.deepEqual(writes,[]);
  assert.deepEqual(errors,[]);
});

test('Super Admin edits an existing price without changing its billing currency',async t=>{
  const {button,form,save,writes,errors}=await panel(t,'Super Admin','Plans');
  await button('price').filter({hasText:'Edit price'}).click();
  await form.locator('[name=amount]').fill('34.55');
  assert.equal(await form.locator('[name=payment_instructions]').count(),0);
  await save();
  assert.deepEqual(writes,[['PATCH prices?id=eq.rate-1&select=id',{amount:'34.55',included_seats:1,
    monthly_seat_price:null,term_seat_price:null}]]);
  assert.deepEqual(errors,[]);
});

test('Super Admin can change plan availability for the selected plan only',async t=>{
  const {page,writes,errors}=await panel(t,'Super Admin','Plans');
  await page.locator('[data-staff-plan=Personal]').click();
  await page.locator('[data-staff-plan=Personal][aria-checked=false]').waitFor();
  assert.deepEqual(writes,[['PATCH billing_catalog?plan=eq.Personal&available=eq.true&select=plan,available',{available:false}]]);
  assert.deepEqual(errors,[]);
});

test('Super Admin edits a country payment method after the website rechecks permissions',async t=>{
  const {page,form,save,writes,errors}=await panel(t,'Super Admin','Payment Methods');
  await page.locator('[data-staff-method=ecocash]').waitFor();
  await page.locator('[data-staff-method-country]').selectOption('ZA');
  await page.locator('.staff-method-count').filter({hasText:'0 of 3'}).waitFor();
  assert.equal(await page.locator('[data-staff-method=ecocash]').count(),0);
  await page.locator('[data-staff-method=cash]').click();
  await form.locator('[name=instructions]').fill('Example instructions');
  await form.locator('[name=enabled]').check();
  await save();
  await page.locator('.staff-method-count').filter({hasText:'1 of 3'}).waitFor();
  assert.deepEqual(writes,[['POST rpc/save_payment_method',{p_country:'ZA',p_key:'cash',
    p_details:{instructions:'Example instructions'},p_enabled:true,p_revision:1}]]);
  assert.deepEqual(errors,[]);
});

for(const approve of [false,true])test('Finance can '+(approve?'approve':'decline')+' a submitted payment once',async t=>{
  const {page,button,form,writes,errors}=await panel(t,'Finance','Finance');
  await button('staff-invoice').click();
  await button('staff-start-payment-review').click();
  const submit=form.locator(approve?'button[value=approve]':'button[value=decline]');
  if(!approve){
    await submit.click();
    await form.locator('[role=alert]').filter({hasText:'reason'}).waitFor();
    assert.equal(writes.length,0);
    await form.locator('[name=reason]').fill('Test reference missing');
  }
  await submit.click();
  await page.locator('#dialog[open]').waitFor({state:'hidden'});
  await page.locator('[data-staff-detail]').filter({hasText:approve?'Approved':'Declined'}).waitFor();
  assert.equal(await button('staff-start-payment-review').count(),0);
  assert.deepEqual(writes,[['POST rpc/billing_review',{p_id:'inv-1',p_approve:approve,p_reason:approve?null:'Test reference missing'}]]);
  assert.deepEqual(errors,[]);
});

test('Support replies and changes ticket status without triggering customer filters',async t=>{
  const {button,form,save,writes,errors}=await panel(t,'Support','Support');
  await button('thread').click();
  await form.locator('[name=body]').fill('Open Reports in the menu.');
  await form.locator('[name=status]').selectOption('Waiting for customer');
  await save();
  assert.deepEqual(writes,[
    ['POST rpc/staff_ticket_reply',{p_id:'case-1',p_body:'Open Reports in the menu.',p_expected_status:'Open',p_status:'Waiting for customer'}]
  ]);
  assert.deepEqual(errors,[]);
});

test('Support closes just the selected enquiry',async t=>{
  const {page,button,writes,errors}=await panel(t,'Support','Enquiries');
  await button('close-enquiry').click();
  await page.locator('.staff-dashboard-body').filter({hasText:'Closed'}).waitFor();
  assert.deepEqual(writes,[['PATCH enquiries?id=eq.query-1',{status:'Closed'}]]);
  assert.deepEqual(errors,[]);
});

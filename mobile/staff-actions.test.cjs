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
  const errors=[], writes=[];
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
    if((await req.allHeaders()).authorization!=='Bearer test-operator')return fail();
    const send=json=>route.fulfill({headers,status:200,json});
    const endpoint=url.pathname.slice('/rest/v1/'.length);
    if(!url.pathname.startsWith('/rest/v1/'))return fail();
    if(endpoint==='rpc/app_access')return send(appAccess);
    const body=req.postDataJSON();
    if(endpoint==='rpc/staff_navigation' && body?.p_tab===tab) {
      return send({role,customer:false,rows:rows[tab],total:rows[tab].length});
    }
    if(endpoint==='rpc/staff_invoice_detail' && body?.p_id===invoice.id && role==='Finance') {
      return send({...invoice,role,customer:false});
    }
    if(endpoint==='ticket_messages' && req.method()==='GET' && url.searchParams.get('ticket_id')==='eq.case-1')return send([]);
    const op=req.method()+' '+endpoint+url.search;
    const allowed={
      'Super Admin':['POST rpc/staff_grant','PATCH prices?id=eq.rate-1&select=id'],
      Finance:['POST rpc/billing_review'],
      Support:['POST ticket_messages','PATCH tickets?id=eq.case-1','PATCH enquiries?id=eq.query-1']
    };
    if(!allowed[role].includes(op))return fail();
    writes.push([op,body]);
    if(endpoint==='rpc/billing_review')invoice.status=body.p_approve?'Approved':'Declined';
    if(endpoint==='enquiries')rows.Enquiries[0].status=body.status;
    if(endpoint==='tickets')rows.Support[0].status=body.status;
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
  return {page,button,form,save,writes,errors};
}

test('Super Admin can grant a workspace plan from the directory',async t=>{
  const {button,form,save,writes,errors}=await panel(t,'Super Admin','Workspaces');
  await button('grant').click();
  await form.locator('[name=email]').fill('owner@example.invalid');
  await form.locator('[name=kind]').selectOption('Family');
  await form.locator('[name=name]').fill('Test household');
  await form.locator('[name=until]').fill('2031-12-31');
  await form.locator('[name=seats]').fill('4');
  await save();
  assert.deepEqual(writes,[['POST rpc/staff_grant',{p_email:'owner@example.invalid',p_kind:'Family',
    p_name:'Test household',p_until:'2031-12-31',p_seats:'4'}]]);
  assert.deepEqual(errors,[]);
});

test('Super Admin edits an existing price without changing its billing currency',async t=>{
  const {button,form,save,writes,errors}=await panel(t,'Super Admin','Plans');
  await button('price').filter({hasText:'Edit price'}).click();
  await form.locator('[name=amount]').fill('34.55');
  await form.locator('[name=payment_instructions]').fill('Fixture instructions');
  await save();
  assert.deepEqual(writes,[['PATCH prices?id=eq.rate-1&select=id',{amount:'34.55',included_seats:1,
    monthly_seat_price:null,term_seat_price:null,payment_instructions:'Fixture instructions'}]]);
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
    ['POST ticket_messages',{ticket_id:'case-1',body:'Open Reports in the menu.'}],
    ['PATCH tickets?id=eq.case-1',{status:'Waiting for customer'}]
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

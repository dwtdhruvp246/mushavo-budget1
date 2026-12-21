'use strict';

// Audit controls 10–24, 44–47, 51–52, 61–63 and 83–84. Run against the
// candidate JS bundle and fictional in-memory accounts, never the live API.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const companion = require('./companion.cjs');
const dist = path.resolve(__dirname, '../dist');
const assets = ['workspace-frame','app','shared','family-hub','business-ledger','workspace-billing','cashbook'];

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(process.cwd(),'.companion-test-'));
  t.after(() => fs.rmSync(dir, {recursive:true,force:true}));
  for (const name of assets) fs.copyFileSync(path.join(dist,name+'.js'),path.join(dir,name+'.js'));
  return dir;
}
function browser(t) {
  const dir = fixture(t);
  companion(dir);
  const safe = value => String(value).replaceAll('<','&lt;').replaceAll('>','&gt;');
  const user = {id:'customer-1'};
  const w = {id:'home',owner_id:user.id,name:'Alex <Home>',kind:'Personal',currency:'ZAR'};
  const summary = {
    role:'Owner',status:'Expired',plan:'Personal',paid_through:'2025-02-01T00:00:00Z',
    catalog:[{plan:'Free', item_limit:2}],instructions:'private billing text',
    free_items:['Water','Electricity','<Gas>'].map((name,i)=>({id:'bill'+i,name,active:i<2}))
  };
  const calls = [], clicks=[];
  const ctx = vm.createContext({
    safe,displayText:safe,pageForms:new Map(),URLSearchParams,
    session:{user},data:{w,userId:user.id},summary,calls,clicks,localStorage:{getItem:()=>null},
    document:{addEventListener(name,fn){if(name==='click')clicks.push(fn);},getElementById(){return null;},querySelector(){return null;}},
    window:{},dlg:{open:false},today:()=> '2026-03-01',defaultBudgetingCurrency:'ZAR',
    location:new URL('https://localhost/workspace'),
    FormData: class {constructor(f){this.rows=f;} getAll(){return this.rows;}},
    notify(){},form:(name)=>name,
    rpc:async (name,args)=>{calls.push([name,structuredClone(args)]); if(name==='billing_summary')return summary;}
  });
  for(const name of assets) vm.runInContext(fs.readFileSync(path.join(dir,name+'.js'),'utf8'),ctx,{filename:name+'.js'});
  return ctx;
}

test('a changed purchase path stops the build before writing any asset', t => {
  const dir=fixture(t), app=path.join(dir,'app.js');
  const original=fs.readFileSync(app,'utf8');
  fs.appendFileSync(path.join(dir,'shared.js'),"\nrpc('billing_submit',{});");
  assert.throws(()=>companion(dir),/contains a web purchase path/);
  assert.equal(fs.readFileSync(app,'utf8'),original);
  assert.throws(()=>companion(dist),/separate copy/);
});

test('the bundle removes sales while retaining expense entry, payment proofs, invitations and company requests', t=>{
  const dir=fixture(t);
  companion(dir);
  const output=assets.map(name=>fs.readFileSync(path.join(dir,name+'.js'),'utf8')).join('\n');
  assert.doesNotMatch(output,/billing_quote|billing_submit|submit_invoice|data-invoice|billing-proofs|openWorkspaceBilling|planComparison|p_price:|payment instructions|Purchase Family subscription|Renew Business workspace/i);
  for (const text of ['record_purchase','record_payment','pay_installment','payment-proofs','review_request','accept_invite','free_payment_states','data-purchase','/business-receipts.js']) {
    assert.ok(output.includes(text),'missing '+text);
  }
});

test('Cashbook trial and read-only notices both open the public plan comparison',t=>{
  const c=browser(t);
  for(const allowed of [true,false]) {
    c.data.cashAccess={allowed,reason:allowed?'trial':'expired',checkedAt:Date.now(),
      server_time:'2026-12-01T00:00:00Z',expires_at:'2026-12-12T00:00:00Z'};
    const markup=c.cashNotice();
    assert.match(markup,allowed?/trial · 11 days left/:/trial ended/);
    assert.match(markup,/data-phone-web="plans"/);
    assert.doesNotMatch(markup,/tab=Subscription|workspace=|billing_quote/);
  }
  c.data.cashAccess={allowed:true,reason:'family'};
  assert.equal(c.cashNotice(),'');
});

test('plan guidance reflects ownership and review, and a manual refresh respects drafts',async t=>{
  const c=browser(t);
  const display=async()=>{
    c.data.billing=await c.readWorkspaceBilling(c.data.w.id);
    return c.renderWorkspaceBilling(c.data);
  };
  const markup=await display();
  assert.match(markup,/data-phone-web="plans"/);
  assert.match(markup,/data-phone-web="website"/);
  assert.match(markup,/Return to the app/);
  assert.match(markup,/Alex &lt;Home&gt;/);
  assert.doesNotMatch(markup,/private billing text|data-billing-purchase|href=|<Home>/);
  c.summary.has_pending=true;
  assert.match(await display(),/Payment under review/);
  c.summary.role='Member';
  assert.doesNotMatch(await display(),/data-phone-web|under review/);
  c.summary.role='Owner';
  c.data.w.suspended=true;
  assert.doesNotMatch(await display(),/data-phone-web/);
  let reads=0, draft=true;
  c.workspace=async()=>{reads++;};
  c.unsavedWork={hasPending:()=>draft};
  c.navigator={onLine:true};
  const button={isConnected:true};
  const handler=c.clicks.find(fn=>String(fn).includes('[data-phone-refresh-plan]'));
  const refresh=()=>handler({target:{closest:()=>button}});
  await refresh();
  draft=false;
  c.navigator.onLine=false;
  await refresh();
  assert.equal(reads,0);
  c.navigator.onLine=true;
  await refresh();
  assert.equal(reads,1);
  assert.equal(button.disabled,false);
  assert.ok(c.calls.every(([operation])=>operation==='billing_summary'));
});

test('free-plan choice follows the configured limit and permits only eligible owner actions',async t=>{
  const c=browser(t);
  c.workspace=async()=>{};
  c.data.billing=await c.readWorkspaceBilling('home');
  const html=c.renderWorkspaceBilling(c.data);
  assert.match(html,/Choose 2 active payments/);
  assert.match(html,/&lt;Gas&gt;/);
  assert.doesNotMatch(html,/private billing text|<Home>|<Gas>/);
  assert.equal(c.data.billing.instructions,undefined);
  const select=(ids,workspace='home')=>c.pageForms.get('mobile-schedules')('mobile-schedules',{workspace},ids);
  const remove=bill=>c.pageForms.get('mobile-remove')('mobile-remove',{workspace:'home',bill});
  await assert.rejects(select(['bill0','bill0']),/different payments/);
  await assert.rejects(select(['bill0','other']),/different payments/);
  await assert.rejects(select(['bill0','bill1'],'company'),/Refresh/);
  await assert.rejects(remove('bill1'),/paused payment/);
  for (const patch of [{role:'Member'},{status:'Suspended'},{status:'Active',plan:'Personal'}]) {
    const previous=c.data.billing;
    c.data.billing={...previous,...patch};
    assert.doesNotMatch(c.renderWorkspaceBilling(c.data),/data-billing-free/);
    await assert.rejects(select(['bill0','bill2']),/Refresh/);
    c.data.billing=previous;
  }
  const first=select(['bill0','bill2']);
  await assert.rejects(select(['bill0','bill2']),/Refresh/);
  await first;
  await remove('bill2');
  assert.deepEqual(c.calls,[
    ['billing_summary',{p_workspace:'home'}],
    ['save_free_payments',{p_workspace:'home',p_bills:['bill0','bill2']}],
    ['remove_free_payment',{p_workspace:'home',p_bill:'bill2'}]
  ]);
  c.session.user={id:'other-customer'};
  assert.equal(c.renderWorkspaceBilling(c.data),'');
  await assert.rejects(remove('bill2'),/Refresh/);
});

test('expired Business owners still see plan status, Family access and existing invites stay available',async t=>{
  const c=browser(t);
  const w={...c.data.w,id:'company',kind:'Business'};
  Object.assign(c.summary,{plan:'Business',seats:5,used:2});
  c.data={w,userId:'customer-1',role:'Owner',billing:await c.readWorkspaceBilling(w.id)};
  assert.deepEqual(Array.from(c.workspaceSections()),['Subscription & Billing']);
  assert.match(c.renderWorkspaceBilling(c.data),/2 of 5/);
  assert.doesNotMatch(c.renderWorkspaceBilling(c.data),/data-billing-free/);
  assert.match(vm.runInContext("businessLedger.render('Overview')",c),/Records unavailable/);
  Object.assign(w,{paid_through:'2025-02-01',business_setup_complete:true});
  c.workspaceAccessLabel=()=> 'Expired';
  c.data.businessBook={read_only:true,cashbook:{},read_role:'Owner'};
  assert.ok(c.workspaceSections().includes('Accounts'));
  assert.ok(c.workspaceSections().includes('Reports'));
  assert.ok(!c.workspaceSections().includes('Settings'));
  assert.ok(!c.workspaceSections().includes('Team'));
  assert.match(vm.runInContext("businessLedger.render('Settings')",c),/Read-only access/);
  assert.match(c.renderWorkspaceBilling(c.data),/read-only/);
  const family={...w,kind:'Family',id:'family'};
  const hub={owner:true,editable:true,subscribed:true,active:3,paid:3,available:0,pending:0,owned:1,limit:1,
    people:[],invitations:[{id:'inv',status:'Pending',incoming:true,workspace_name:'Family',role:'Adult'}]};
  const html=c.familyHubScreen({w:family,familyHub:hub});
  assert.match(html,/data-family-action="accept"/);
  assert.doesNotMatch(html,/Buy|Purchase|new-family|action="seats"/i);
  c.currencies=new Map();
  assert.match(c.familyCreatePanel(family,{...hub,can_create:true}),/family-create/);
});

test('extra renewal parameters are discarded before a workspace read and bill links survive',async t=>{
  const c=browser(t);
  let destination,removed;
  c.data=null;
  c.loadGeneration=0;
  c.root={};
  c.location.search='?workspace=home&tab=Payments&bill=bill0&payment=paid&renew=1&receipt=x&review=y&price=offer&expires=2026';
  c.history={replaceState:(_state,_title,url)=>{destination=url;c.location.href=new URL(url,c.location);}};
  c.sessionStorage={removeItem:key=>{removed=key;}};
  c.beginWorkspaceRead=async()=>null;
  c.redirectSessionError=error=>{throw error;};
  await c.workspace();
  assert.equal(removed,'mb.intent');
  assert.equal(destination,'/workspace?workspace=home&tab=Payments&bill=bill0&payment=paid');
  assert.deepEqual(c.calls,[]);
});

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
  const w = {id:'home',owner_id:user.id,name:'Alex <Home>',kind:'Personal',currency:'ZAR',plan:'Free'};
  const summary = {
    role:'Owner',status:'Expired',plan:'Personal',paid_through:'2025-02-01T00:00:00Z',
    catalog:[{plan:'Free',title:'Free',available:true,features:[],item_limit:2}],instructions:'private billing text',
    free_items:['Water','Electricity','<Gas>'].map((name,i)=>({id:'bill'+i,name,active:i<2}))
  };
  const calls = [], clicks=[],submits=[],messages=[];
  const ctx = vm.createContext({
    safe,displayText:safe,pageForms:new Map(),URLSearchParams,
    session:{user},data:{w,userId:user.id,spaces:[w]},summary,calls,clicks,submits,messages,localStorage:{getItem:()=>null},
    document:{addEventListener(name,fn){if(name==='click')clicks.push(fn);if(name==='submit')submits.push(fn);},getElementById(){return null;},querySelector(){return null;}},
    window:{},dlg:{open:false,close(){this.open=false;}},today:()=> '2026-03-01',defaultBudgetingCurrency:'ZAR',
    location:new URL('https://localhost/workspace'),
    FormData: class {constructor(f){this.rows=f.rows;} getAll(){return this.rows;}},
    notify:msg=>messages.push(msg),form:(name)=>name,queueMicrotask,
    annualOnly:(plan,cycle)=>plan==='Business' && cycle==='Monthly',money:(amount,code)=>String(amount)+' '+code,
    planComparison:require('../dist/plan-comparison.js'),
    read:async(name,filter,projection,all)=>{
      assert.equal(name,'prices');assert.match(filter,/active=eq.true/);assert.equal(all,true);
      return [];
    },
    rpc:async (name,args)=>{calls.push([name,structuredClone(args)]); if(name==='billing_summary')return summary;}
  });
  for(const name of assets) vm.runInContext(fs.readFileSync(path.join(dir,name+'.js'),'utf8'),ctx,{filename:name+'.js'});
  return ctx;
}

test('a changed purchase path stops the build before writing any asset', t => {
  const dir=fixture(t), app=path.join(dir,'app.js');
  const original=fs.readFileSync(app,'utf8');
  fs.appendFileSync(path.join(dir,'shared.js'),"\nrpc('billing_submit',{});");
  assert.throws(()=>companion(dir),/unexpected billing mutation/);
  assert.equal(fs.readFileSync(app,'utf8'),original);
  assert.throws(()=>companion(dist),/separate copy/);
});

test('the bundle includes manual billing while retaining expense entry, payment proofs, invitations and company requests', t=>{
  const dir=fixture(t);
  companion(dir);
  const output=assets.map(name=>fs.readFileSync(path.join(dir,name+'.js'),'utf8')).join('\n');
  assert.doesNotMatch(output,/data-phone-web|Manage your plan on the website|window\.open\(/i);
  for (const name of ['billing_quote','billing_submit','request_payment_instructions','billing-proofs',
      'openWorkspaceBilling','planComparison','data-billing-purchase','Purchase Family subscription','Renew Business workspace']) {
    assert.ok(output.includes(name),'missing '+name);
  }
  for (const text of ['record_purchase','record_payment','pay_installment','payment-proofs','review_request','accept_invite','free_payment_states','data-purchase','/business-receipts.js']) {
    assert.ok(output.includes(text),'missing '+text);
  }
});

test('Cashbook trial and read-only notices both open the current workspace subscription',t=>{
  const c=browser(t);
  for(const allowed of [true,false]) {
    c.data.cashAccess={allowed,reason:allowed?'trial':'expired',checkedAt:Date.now(),
      server_time:'2026-12-01T00:00:00Z',expires_at:'2026-12-12T00:00:00Z'};
    const markup=c.cashNotice();
    assert.match(markup,allowed?/trial · 11 days left/:/trial ended/);
    assert.match(markup,/workspace=home&amp;tab=Subscription/);
    assert.doesNotMatch(markup,/data-phone-web|billing_quote/);
  }
  c.data.cashAccess={allowed:true,reason:'family'};
  assert.equal(c.cashNotice(),'');
});

function action(c,billingAction,details={}) {
  const handler=c.clicks.find(fn=>String(fn).includes('[data-billing-action]'));
  const button={dataset:{billingAction,...details},disabled:false,isConnected:true,closest:()=>null};
  return handler({target:{closest:()=>button}});
}

test('billing is limited to the current session and workspace, and refresh respects unsaved changes',async t=>{
  const c=browser(t);
  c.data.billing=await c.readWorkspaceBilling('home');
  const html=c.renderWorkspaceBilling(c.data);
  assert.match(html,/Plan and billing/);
  assert.match(html,/Alex &lt;Home&gt;/);
  assert.match(html,/data-billing-history/);
  assert.doesNotMatch(html,/private billing text|data-phone-web|<Home>/);
  assert.equal(c.renderWorkspaceBilling({...c.data,userId:'other'}),'');
  assert.equal(c.renderWorkspaceBilling({...c.data,w:{...c.data.w,id:'other'}}),'');
  let reads=0, draft=true;
  c.workspace=async()=>{reads++;};
  c.unsavedWork={hasPending:()=>draft};
  c.navigator={onLine:true};
  await action(c,'refresh');
  draft=false;
  c.navigator.onLine=false;
  await action(c,'refresh');
  assert.equal(reads,0);
  c.navigator.onLine=true;
  await action(c,'refresh');
  assert.equal(reads,1);
  assert.ok(c.calls.every(([operation])=>operation==='billing_summary'));
});

test('Free choices enforce the published limit, owner, account, workspace, paused state and busy guard',async t=>{
  const c=browser(t);
  c.workspace=async()=>{};
  c.data.billing=await c.readWorkspaceBilling('home');
  const html=c.renderWorkspaceBilling(c.data);
  assert.match(html,/Choose 2 active payments/);
  assert.match(html,/&lt;Gas&gt;/);
  assert.doesNotMatch(html,/private billing text|<Home>|<Gas>/);
  const handler=c.submits.find(fn=>String(fn).includes('[data-billing-free]'));
  function select(rows,workspace='home',isConnected=true) {
    const save={disabled:false};
    const target={dataset:{workspace,limit:'2'},isConnected,rows,
      matches:q=>q.includes('[data-billing-free]'),reportValidity:()=>true,
      querySelector:q=>q==='[type=submit]'?save:null};
    return handler({target,preventDefault(){}});
  }
  const remove=id=>action(c,'confirm-remove',{id,workspaceId:'home'});
  await select(['bill0','bill0']);
  await select(['bill0','other']);
  assert.equal(c.messages.filter(msg=>/different payments/.test(msg)).length,2);
  await select(['bill0','bill1'],'company');
  await select(['bill0','bill1'],'home',false);
  await remove('bill1');
  for (const patch of [{role:'Member'},{status:'Suspended'},{status:'Active',plan:'Personal'}]) {
    const previous=c.data.billing;
    c.data.billing={...previous,...patch};
    assert.doesNotMatch(c.renderWorkspaceBilling(c.data),/data-billing-free/);
    await select(['bill0','bill2']);
    await remove('bill2');
    c.data.billing=previous;
  }
  const first=select(['bill0','bill2']);
  await select(['bill0','bill2']);
  await first;
  await remove('bill2');
  c.session.user={id:'other-customer'};
  assert.equal(c.renderWorkspaceBilling(c.data),'');
  await remove('bill2');
  await select(['bill0','bill2']);
  assert.deepEqual(c.calls,[
    ['billing_summary',{p_workspace:'home'}],
    ['save_free_payments',{p_workspace:'home',p_bills:['bill0','bill2']}],
    ['remove_free_payment',{p_workspace:'home',p_bill:'bill2'}]
  ]);
});

test('expired Business owners still see plan status, Family access and existing invites stay available',async t=>{
  const c=browser(t);
  const w={...c.data.w,id:'company',kind:'Business'};
  Object.assign(c.summary,{plan:'Business',seats:5,used:2});
  c.data={w,userId:'customer-1',role:'Owner',billing:await c.readWorkspaceBilling(w.id)};
  assert.deepEqual(Array.from(c.workspaceSections()),['Subscription & Billing']);
  assert.match(c.renderWorkspaceBilling(c.data),/5 purchased · 2 used or reserved/);
  assert.match(c.renderWorkspaceBilling(c.data),/data-billing-action="renew"/);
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
  assert.match(html,/data-family-action="seats"/);
  assert.match(c.familyCreatePanel(family,{...hub,family_offer:'available'}),/data-family-action="new-family"/);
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

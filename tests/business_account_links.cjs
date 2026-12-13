'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const read=name=>fs.readFileSync(path.join(__dirname,'../dist',name+'.js'),'utf8');
const listeners=new Map(),forms=new Map(),ops=[];
const esc=x=>String(x??'').replaceAll('<','&lt;').replaceAll('"','&quot;');
const w={id:'a',kind:'Business',paid_through:'2099-01-01',owner_id:'owner',business_setup_complete:true,currency:'USD',
  additional_currencies:['ZAR'],business_preferences:{timezone:'Africa/Harare',period_start:25}};
const testDate='2026-11-28';
const account=(id,name,currency='USD',opening_date='2026-01-01',archived=false)=>({id,name,kind:'Custom type',opening_date,currency,archived,balance:'121.20'});
const entry=(id,account_id,kind,amount)=>({id,account_id,kind,amount,source_id:id,value_date:testDate,label:'Fee',reference:'T1'});
const cashbook={checks:[{account_id:'b',as_of:'2026-11-28',status:'closed'}],
  accounts:[account('a','<Workshop>'),account('b','Till'),account('c','Euro desk','ZAR'),
  account('d','Archived','USD',testDate,true),account('e','Opened late','USD','2026-12-01')],entries:[
  entry('payment','b','payment','-30.00'),entry('sale','a','income','80.20'),entry('leg1','a','transfer_out','-20.00'),
  entry('leg2','b','transfer_in','20.00'),entry('fee','a','fee','-1.50'),{...entry('void','a','fee','-12.00'),reversed_at:testDate},
  {...entry('fee2','c','fee','-20.00'),reporting_currency:'USD',reporting_amount:'-1.10'}]};
const rows={bills:[{id:'bill',name:'Test claim',amount:'100.00',currency:'USD',due_date:testDate,recurrence:'Once-off'}],
  income:[{id:'sale',title:'Income',value_date:testDate,amount:'80.20',currency:'USD'}],
  requests:[{id:'claim',record_type:'Employee claim',status:'Approved',amount:'100.00',currency:'USD',claimant_name:'Employee',bill_id:'bill',value_date:testDate}],
  payments:[{id:'payment',bill_id:'bill',paid_date:'2026-12-26',due_date:testDate,amount:'30.00',method:'Cash'}],
  budgets:[{month:'2026-11-01',amount:'140.00',currency:'USD'}],cashbook};
const scope={role:'Owner',w,businessBook:rows};
let dialog;
const ctx=vm.createContext({navigator:{},window:{},drawWorkspace:()=>{},document:{addEventListener:(k,h)=>listeners.set(k,h)},
  pageForms:forms,Intl,URLSearchParams,Date,location:{},data:scope,session:{user:{id:'owner'}},notify:message=>{
    if(!/^(Company record|Opening draft|Account tracking)/.test(message))assert.fail(message);
  },
  hidden:()=>'',safe:esc,displayText:esc,crypto:{randomUUID:()=> 'test-id'},dlg:{open:false},workspaceUrl:String,
  form:(_,body)=>body,amountInput:()=>'',modal:(_,body)=>dialog=body,workspace:async()=>{},rpc:async(_,args)=>ops.push(args)});
const run=source=>vm.runInContext(source,ctx);
const frame=read('workspace-frame'),shared=read('shared'),app=read('app');
run(frame.slice(frame.indexOf('const companyTabs'),frame.indexOf('const workspaceIcons')));
run(frame.slice(frame.indexOf('function workspaceAccessLabel'),frame.indexOf('const workspaceLogo')));
run(shared.slice(shared.indexOf('function workspaceSections'),shared.indexOf('function workspaceResources')));
for(const name of ['currency-data','currency-core','exchange','business-ledger'])run(read(name));
const click=listeners.get("click"),change=listeners.get("change");
run(app.slice(app.indexOf('function datesFor'),app.indexOf('function groupRows')));
run('const money=formattedAmount;');
const open=async(biz,value)=>{
  dialog='';
  await click({target:{closest:()=>({dataset:{biz,value}})}});
  return dialog;
};
const nav=()=>Array.from(run('workspaceSections()'));
async function test(){
  assert.equal(nav()[1],'Accounts');
  const setup=await open('acct-create');
  assert.match(setup,/name="kind" type="text"[^>]*list="biz-types"/);
  assert.match(setup,/<datalist id="biz-types"><option value="Custom type"><\/option><\/datalist>/);
  assert.doesNotMatch(setup,/branch/i);
  const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Africa/Harare'}).format(new Date());
  const locked={...account('f','Signed off','USD','2000-01-01'),opening:'121.20',kind:'<Local "label">'};
  scope.businessBook={...rows,cashbook:{accounts:[locked,account('g','Source','USD','2000-01-01'),
    account('h','Other','USD','2000-01-01')],checks:[{id:'chk',account_id:'f',as_of:today,status:'closed',expected:'121.20',actual:'121.20'}],entries:[]}};
  assert.match(await open('acct-create'),/value="&lt;Local &quot;label&quot;>"/);
  await open('acct-view','f');
  const closed=run("businessLedger.render('Accounts')");
  assert.match(closed,/Reconciled through today/);
  assert.doesNotMatch(closed,/data-biz="acct-(transfer|funds|check)"/);
  assert.match(closed,/data-biz="acct-reopen"/);
  const transfer=await open('acct-transfer','g');
  assert.match(transfer,/Other/);
  assert.doesNotMatch(transfer,/Signed off/);
  await open('acct-list');
  scope.businessBook=rows;
  const controls=[{disabled:false},{disabled:false}];
  let cancel,fail,prevented=false;
  const popup={querySelectorAll:()=>controls,addEventListener:(_,fn)=>cancel=fn,removeEventListener:()=>cancel=undefined};
  const original=ctx.rpc;
  ctx.rpc=()=>new Promise((_,reject)=>fail=reject);
  const saving=forms.get('biz-account')('',{workspace:'a',key:'t',operation:'create'},{closest:()=>popup});
  assert.ok(controls.every(c=>c.disabled));
  cancel({preventDefault:()=>prevented=true});
  assert.ok(prevented);
  fail(Error('Duplicate name'));
  await assert.rejects(saving,/Duplicate name/);
  assert.ok(controls.every(c=>!c.disabled));
  assert.equal(cancel,undefined);
  ctx.rpc=original;
  const model=run("businessLedger.model(data.businessBook,'2026-12-12','USD')");
  assert.equal(model.settlements.reduce((sum,row)=>sum+row.units,0n),3260n);
  assert.equal(model.income[0].account,'<Workshop>');
  assert.equal(model.budgets[0].paid,3150n);
  assert.equal(model.budgets[0].available,3850n);
  assert.equal(model.budgets[0].committed,7000n);
  assert.equal(model.activity.find(r=>r.key==='payment/payment').date,'2026-12-26');
  assert.equal(model.activity.find(r=>r.key==='payment/payment').account,'Till');
  const form=await open('new','Income received');
  assert.match(form,/Received into/);assert.match(form,/&lt;Workshop>/);
  assert.doesNotMatch(form,/<Workshop>|Archived|Euro desk/);
  const block={dataset:{bizAccount:'USD'}},fields={date:{value:testDate},currency:{value:'USD'},account:{value:'a'}};
  const record={dataset:{form:'biz-record'},elements:{namedItem:n=>fields[n]},
    querySelector:q=>q==='[data-biz-account]'?block:null};
  change({target:{name:'date',form:record}});
  assert.match(block.innerHTML,/value="a" selected/);
  assert.doesNotMatch(block.innerHTML,/Till|Opened late|Archived/);
  fields.currency.value='ZAR';
  change({target:{name:'currency',value:'ZAR',form:record}});
  assert.match(block.innerHTML,/Euro desk/);
  assert.doesNotMatch(block.innerHTML,/Till|Workshop/);
  const payment=await open('settle','due/bill/'+testDate);
  assert.match(payment,/Paid from/);assert.match(payment,/Employee/);
  assert.match(payment,/name="account"/);assert.doesNotMatch(payment,/Archived|Euro desk/);
  assert.doesNotMatch(await open('new','Employee claim'),/name="account"/);
  const fee=await open('view','fee/fee');
  assert.match(fee,/&lt;Workshop>/);assert.doesNotMatch(fee,/data-biz="reverse_settlement"/);
  assert.match(await open('view','payment/payment'),/Paid from.*Till/);
  assert.match(run("businessLedger.render('Reports')"),/Transfer fee/);
  await forms.get('biz-record')('',{key:'r1',kind:'Income received',date:testDate,currency:'USD',account:'a'});
  await forms.get('biz-command')('',{key:'r2',operation:'settle',date:testDate,account:'b'});
  assert.deepEqual(ops.map(o=>[o.p_action,o.p_values.account,o.p_values.date]),
    [['Income received','a',testDate],['settle','b',testDate]]);
  scope.w={...w,owner_id:'other',paid_through:'2021-01-01'};scope.role='Viewer';
  scope.businessBook={...rows,read_only:true,read_role:'Reviewer'};
  assert.ok(nav().includes('Accounts'));
  for(const role of ['Viewer','Member']) {
    scope.businessBook={...rows,read_only:true,read_role:role};
    assert.ok(!nav().includes('Accounts'));
    assert.doesNotMatch(run("businessLedger.render('Reports')"),/Till|Workshop|Transfer fee/);
    assert.doesNotMatch(run("businessLedger.render('Accounts')"),/Till|Workshop|account_id/);
  }
  scope.w=w;scope.role='Owner';scope.businessBook={...rows,cashbook:{accounts:[],entries:[],checks:[]}};
  assert.match(await open('new','Income received'),/Accounts/);
  const first=await open('acct-create');
  assert.match(first,/Company start date/);assert.match(first,/unknown/);
  const submit=values=>forms.get('biz-opening')('',{workspace:'a',key:'command',version:'',...values});
  await submit({operation:'acct-create',item:'main',date:testDate,name:'Main',kind:'Trading pool',currency:'USD',
    opening:'0',reference:'Count',department:'',verified:'yes'});
  const draft=ops.at(-1).p_values;
  assert.equal(ops.at(-1).p_action,'save');
  assert.equal(draft.accounts[0].verified,true);assert.equal(draft.accounts[0].opening,'0.00');
  assert.equal(draft.assignments.length,0);
  draft.version='v1';
  scope.businessBook.cashbook.opening_draft=draft;
  const screen=()=>run("businessLedger.render('Accounts')");
  assert.match(screen(),/0 of 2 assigned/);
  assert.doesNotMatch(screen(),/acct-activate/);
  const assign=await open('acct-assign');
  assert.match(assign,/Claimant · Employee/);assert.doesNotMatch(assign,/ selected/);
  assert.match(assign,/name="income\/sale"/);assert.match(assign,/name="payment\/payment"/);
  await submit({operation:'acct-assign',version:'v1','income/sale':'main','payment/payment':'main'});
  const ready=ops.at(-1).p_values;
  ready.version='v2';
  scope.businessBook.cashbook.opening_draft=ready;
  assert.match(screen(),/2 of 2 assigned/);
  assert.match(screen(),/acct-activate/);
  assert.match(await open('acct-activate'),/50[.,]20/);
  await assert.rejects(submit({operation:'acct-activate',version:'v1',confirmed:'yes'}),/latest draft/);
  await submit({operation:'acct-activate',version:'v2',confirmed:'yes'});
  assert.equal(ops.at(-1).p_action,'activate');
  assert.deepEqual({...ops.at(-1).p_values},{version:'v2',confirmed:true});
  await submit({operation:'acct-date',version:'v2',date:'2026-11-01'});
  assert.equal(ops.at(-1).p_values.assignments.length,0);
  assert.equal(ops.at(-1).p_values.accounts[0].verified,false);
  ready.accounts[0].opening='';ready.accounts[0].verified=false;
  assert.match(screen(),/Unknown/);assert.doesNotMatch(screen(),/acct-activate/);
  scope.role='Reviewer';scope.w={...w,owner_id:'other'};
  assert.doesNotMatch(screen(),/Trading pool|acct-edit|acct-activate/);
  assert.equal(await open('acct-create'),'');
  scope.w=w;scope.role='Owner';
  scope.businessBook={...rows,cashbook:undefined};
  assert.doesNotMatch(await open('new','Income received'),/name="account"/);
  console.log('Business income, account selections, fee budgets, privacy and expiry passed.');
}
test().catch(e=>{console.error(e);process.exitCode=1;});

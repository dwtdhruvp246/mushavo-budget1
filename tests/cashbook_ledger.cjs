'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const modal={innerHTML:'',showModal(){},close(){}};
const doc={querySelector:s=>s==='#dialog'?modal:{},getElementById:()=>null,addEventListener(){}};
const values=new Map(),storage={getItem:key=>values.get(key),setItem:(k,v)=>values.set(k,v)};
const ctx=vm.createContext({document:doc,window:{MUSHAVO_CONFIG:{}},location:{pathname:'/workspace',search:'?tab=Cashbook'},
  URLSearchParams,navigator:{language:'en-US'},localStorage:storage,sessionStorage:storage,crypto:require('node:crypto').webcrypto});
const run=s=>vm.runInContext(s,ctx);
for(const file of ['currency-data','currency-core','currencies','runtime','app','shared','exchange','cashbook']) {
  run(fs.readFileSync(path.join(__dirname,'../dist',file+'.js'),'utf8'));
}
const accounts=[
  {id:'wallet',currency:'USD',kind:'Cash',name:'Wallet',opening:'500',balance_date:'2026-10-01'},
  {id:'bank',currency:'USD',kind:'Bank',name:'Bank',opening:'0',balance_date:'2026-11-01'},
  {id:'old',currency:'USD',kind:'Other',name:'Archived balance',opening:'-12',balance_date:'2026-11-01',archived:true}
];
const bill={id:'bill',name:'Water',currency:'USD',category:'Utilities'};
const pay=(id,date,amount='40')=>({id,bill_id:'bill',currency:'USD',revision:0,can_link:true,paid_date:date,due_date:'2026-11-01',amount});
const [first,second]=[pay('installment-1','2026-11-03'),pay('installment-2','2026-11-04','10')];
const fixture={w:{id:'personal',kind:'Personal',name:'My home',currency:'USD'},cashAccess:{allowed:true,reason:'personal'},spaces:[],accounts,bills:[bill],payments:[first,second],movements:[]};
ctx.fixture=fixture;
run("data=fixture;session={user:{id:'owner'}}");
const balance=(id='wallet')=>run(`accountBalance(data.accounts.find(a=>a.id===${JSON.stringify(id)}),data.movements,'2026-11-30')`);
const movement=(id,label,amount,date,extra={})=>({id,label,currency:'USD',account_id:'wallet',amount,value_date:date,...extra});
assert.equal(balance(),'500.00');
const incoming=movement('in','Cash deposit','50','2026-11-02',{category:'Salary',notes:'Weekend shift'});
fixture.movements=[incoming];
assert.equal(balance(),'550.00');
const outgoing=movement('out','Water','-40','2026-11-03',{payment_id:first.id,source_name:'Water',source_due_date:first.due_date});
fixture.movements=[incoming,outgoing];
assert.equal(balance(),'510.00');
assert.equal(run("cashAvailableRows({paid:data.payments,unpaid:[]},data.accounts[0],data).paid.map(o=>o.id).join(',')"),second.id);
assert.match(run('cashbook()'),/data-cb-history="installment-1"/);
const reversed={...outgoing,reversal:'Wrong ledger'};
fixture.movements=[incoming,reversed];
assert.equal(balance(),'550.00');
assert.equal(run("cashAvailableRows({paid:data.payments,unpaid:[]},data.accounts[0],data).paid.map(o=>o.id).join(',')"),[first.id,second.id].join(','));
const transfer=movement('sent','Account transfer','-100','2026-11-06',{transfer_id:'pair'});
fixture.movements=[incoming,reversed,transfer,{...transfer,id:'received',amount:'100',account_id:'bank'}];
assert.equal(balance(),'450.00');
assert.equal(balance('bank'),'100.00');
const report=run("cashSummary(data.accounts[0],data.movements.filter(r=>r.account_id==='wallet'),'2026-11-01','2026-11-30')");
assert.deepEqual({...report},{opening:50000n,starting:0n,in:5000n,out:0n,transferIn:0n,transferOut:10000n,closing:45000n});
const before=run("cashSummary(data.accounts[2],[],'2026-10-01','2026-10-31')");
assert.equal(before.starting,0n);
assert.equal(run("cashSummary(data.accounts[2],[],'2026-11-01','2026-11-01').starting"),-1200n);
assert.equal(run("cashRange('Weekly','2026-11-01').from"),'2026-10-26');
assert.equal(run("cashRange('Weekly','2026-11-01',1).from"),'2026-11-02');
assert.equal(run("cashRange('Monthly','2024-01-31',1).to"),'2024-02-29');
assert.equal(run("cashRange('Yearly','2026-12-31',1).to"),'2027-12-31');
assert.equal(run("cashRange('Daily','2026-11-01',-1).to"),'2026-10-31');
run("cashState().search='SHIFT'");
let html=run('cashbook()');
assert.match(html,/1 entry/);
assert.ok(html.includes('Cash deposit')&&!html.includes('Wrong ledger'));
assert.ok(html.includes(run("money('450','USD')")));
assert.match(html,/Totals include all movements for this account/);
run("Object.assign(cashState(),{search:'',filter:'Reversed'})");
html=run('cashEntries(cashAccount()).html');
assert.match(html,/Wrong ledger/);
assert.match(html,/Totals include all movements for this account/,'Movement filters also disclose which totals are shown');
assert.match(html,/class="cb-in"><span class="cb-amount-label">Cash In<\/span>—<\/div>/);
assert.match(html,/class="cb-out"><span class="cb-amount-label">Cash Out<\/span>—<small>Balance/);
// A starting balance dated within the selected month must reconcile with the
// displayed totals, including when a search hides every movement.
const periodAccount={...accounts[0],balance_date:'2026-11-01'};
fixture.accounts=[periodAccount];fixture.movements=[incoming,outgoing];
run("Object.assign(cashState(),{period:'Monthly',anchor:'2026-11-02',filter:'All movements',search:'no match'})");
const emptySearch=run('cashEntries(cashAccount())');
assert.equal(emptySearch.count,'0 entries');
assert.match(emptySearch.html,/Totals include all movements for this period/);
for (const [label,value] of [['Previous balance','0'],['Starting balance added','500'],['Cash In','50'],['Cash Out','40'],['Balance','510']]) {
  assert.ok(emptySearch.html.includes(label+(label.includes('balance')?' ':'')+'<b>'+run("money('"+value+"','USD')")+'</b>'),label+' must reconcile even on a filtered ledger');
}
run("Object.assign(cashState(),{period:'All',search:''})");
const allDates=run('cashEntries(cashAccount()).html');
assert.doesNotMatch(allDates,/Starting balance added|cb-total-note/,'All dates show the starting amount once and no filter notice');
assert.ok(allDates.includes('Starting balance <b>'+run("money('500','USD')")+'</b>'));
fixture.accounts=accounts;
run("cashState().period='Monthly'");
const priorMonth=run('cashEntries(cashAccount()).html');
assert.doesNotMatch(priorMonth,/Starting balance added/);
assert.ok(priorMonth.includes('Previous balance <b>'+run("money('500','USD')")+'</b>'));
run("cashState().period='All'");
fixture.movements=[{...outgoing,payment_id:null}];
run("cashState().filter='All movements'");
assert.match(run('cashbook()'),/Payment history unavailable/);
const manual=movement('manual','Historic Water','-40','2026-11-03');
fixture.movements=[manual];
assert.match(run("cashDuplicate(data.accounts[0],data.payments[0].amount,data.payments[0].paid_date)"),/name="convert" value="manual"/);
const secondManual={...manual,id:'manual-2'};
fixture.movements=[manual,secondManual];
assert.match(run("cashDuplicate(data.accounts[0],data.payments[0].amount,data.payments[0].paid_date)"),/select required name="convert"/);
run("selectCashAccount('old');cashView=null");
assert.equal(run('cashAccount().id'),'old');
fixture.accounts=[];
assert.match(run('cashbook()'),/No Cashbook account/);
assert.match(run('cashReports()'),/Choose a report period/);
// Delayed refreshes must not replace newer money or render over another workspace.
async function checkDelayedNavigation() {
  fixture.accounts=accounts;
  fixture.pending=new Map();
  fixture.userId='owner';
  ctx.pendingReads=[];
  ctx.rendered=[];
  ctx.targetSpace='personal';
  run("wantedWorkspaceId=()=>targetSpace;freshWorkspace=()=>true;notify=()=>{};cashShow=()=>rendered.push(data.w.id);readWorkspaceResource=()=>new Promise(resolve=>pendingReads.push(resolve))");
  const save=()=>run("cashSaved(data,{},'movements','Saved')");
  const slow=save();
  await Promise.resolve();
  await new Promise(resolve=>setImmediate(resolve));
  const recent=save();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(ctx.pendingReads.length,2);
  const expected=[{id:'latest'}];
  ctx.pendingReads[1](expected);
  await recent;
  ctx.pendingReads[0]([{id:'earlier'}]);
  await slow;
  assert.equal(fixture.movements,expected);
  assert.deepEqual(ctx.rendered,['personal']);

  const background=save();
  await new Promise(resolve=>setImmediate(resolve));
  // The router changes the URL before it replaces data with the new authorized workspace.
  ctx.targetSpace='family';
  ctx.pendingReads[2]([{id:'personal-only'}]);
  await background;
  assert.deepEqual(ctx.rendered,['personal']);
  const acknowledgedWhileLeaving=save();
  await new Promise(resolve=>setImmediate(resolve));
  ctx.pendingReads[3]([{id:'last-personal'}]);
  await acknowledgedWhileLeaving;
  assert.equal(fixture.movements[0].id,'last-personal');
  assert.deepEqual(ctx.rendered,['personal']);
  const active={w:{id:'family'},userId:'owner',movements:[{id:'untouched'}]};
  ctx.next=active;
  run('data=next');
  await run("cashSaved(fixture,{},'movements','Saved')");
  assert.equal(ctx.pendingReads.length,4);
  assert.equal(active.movements[0].id,'untouched');
  ctx.targetSpace='personal';
  run('data=fixture');
}
// Exercise the actual dialog submit handler through the transport, including a lost response.
async function checkSubmission() {
  fixture.accounts=accounts;
  fixture.movements=[manual];
  const calls=[];
  ctx.fetch=async(url,opts)=>{
    const body=JSON.parse(opts.body);
    calls.push({url,body});
    if(calls.length===1)throw Error('Interrupted acknowledgement');
    return {ok:true,status:200,text:async()=>''};
  };
  run("config.url='https://fixture.invalid';config.key='fixture';cashSaved=async()=>{}");
  const values={kind:'Cash Out',key:'stable-request',account:'wallet',payment:first.id,convert:manual.id,notes:'Matched'};
  ctx.submission={...values,workspace:'personal',cash_notes:values.notes};
  const submit=()=>run("postCashPayment(submission,data.payments[0])");
  await assert.rejects(submit(),/Confirm conversion/);
  assert.equal(calls.length,0);
  ctx.submission.conversion='on';
  await assert.rejects(submit(),/Interrupted acknowledgement/);
  await submit();
  assert.equal(calls[0].url,'https://fixture.invalid/rest/v1/rpc/post_cashbook_payment');
  assert.deepEqual(calls[0],calls[1]);
  assert.deepEqual(calls[0].body,{p_request:'stable-request',p_account:'wallet',p_workspace:'personal',p_bill:'bill',
    p_due:first.due_date,p_revision:0,p_payment:first.id,p_amount:first.amount,p_date:first.paid_date,
    p_method:null,p_reference:null,p_notes:null,p_cash_notes:'Matched',p_convert:manual.id,p_remaining:null});
  await assert.rejects(run("postCashPayment(submission,{...data.payments[0],can_link:false})"),/Only your own/);
  assert.equal(calls.length,2);
  const incomingValues={kind:'Cash In',key:'deposit-request',account:'wallet',amount:'50.00',date:'2026-11-03',label:'Deposit'};
  ctx.incomingValues=incomingValues;
  await run("pageForms.get('cash-movement')('cash-movement',incomingValues,{})");
  assert.equal(calls[2].url,'https://fixture.invalid/rest/v1/rpc/save_cashbook_entry');
  assert.equal(calls[2].body.p_amount,'50.00');
}
checkDelayedNavigation().then(checkSubmission).then(()=>console.log('Cashbook balances, filters, reports, installments, delayed navigation and retry transport passed.'))
  .catch(err=>{console.error(err);process.exitCode=1;});

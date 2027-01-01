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
// Regression: balances used to appear inside Cash Out, transfers looked like
// ordinary activity, and the only cash actions followed the entire history.
const plain=markup=>markup.replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').trim();
const rows=()=>run("cashIndex(cashAccount()).entries");
const ledger=()=>run('cashEntries(cashAccount()).html');
const state=fields=>run('Object.assign(cashState(),'+JSON.stringify(fields)+')');
const totals=html=>{
  const at=html.indexOf('id="cb-totals"');
  assert.ok(at>=0,'Expected a full-period summary');
  return plain(html.slice(html.indexOf('>',at)+1));
};
const page=run('cashbook()');
assert.match(page,/Balance today/);
assert.match(page,/Balance after/);
assert.match(page,/Closing balance/);
assert.doesNotMatch(page,/data-cb-step=/,'All dates should hide the date arrows');
for (const action of ['Cash In','Cash Out','Transfer']) {
  const position=page.indexOf('data-cash="'+action+'"');
  assert.ok(position>=0 && position<page.indexOf('data-cb-details='),action+' must precede the first transaction');
}
const sent=rows().find(e=>e.row.id==='sent');
assert.match(sent.html,/cb-transfer cb-value/);
assert.doesNotMatch(sent.html,/cb-(in|out) cb-value/,'Transfers must not count as regular cash');
assert.doesNotMatch(rows().find(e=>e.row.reversal).html,/cb-value/,'Reversed rows leave all movement columns empty');
assert.match(sent.html,/cb-running/);
state({search:'SHIFT'});
let html=run('cashbook()');
assert.match(plain(html),/1 of 3/);
assert.ok(html.includes('Cash deposit')&&!html.includes('data-cb-details="out"'));
assert.match(totals(html),/450\.00/);
assert.match(plain(html),/hidden entries/i);
state({search:'',filter:'Reversed'});
html=ledger();
assert.match(html,/Reversed/);
assert.match(html,/data-cb-details="out"/);
assert.doesNotMatch(html,/data-cb-details="(sent|in)"/);
assert.match(plain(html),/hidden entries/i);
assert.doesNotMatch(plain(rows().find(e=>e.row.reversal).html),/40\.00/,'A reversal must not show another expense');

// The starting amount counts exactly once even when search hides every row.
fixture.accounts=[{...accounts[0],balance_date:'2026-11-01'}];
fixture.movements=[incoming,outgoing];
state({period:'Monthly',anchor:'2026-11-02',filter:'All movements',search:'no match'});
const emptySearch=run('cashbook()');
assert.match(plain(emptySearch),/0 of 2/);
assert.match(emptySearch,/data-cb-clear/);
assert.match(plain(emptySearch),/hidden entries/i);
const emptyTotals=totals(emptySearch);
assert.match(emptyTotals,/Opening balance USD 0\.00/);
assert.match(emptyTotals,/Starting balance added .*USD 500\.00/);
assert.match(emptyTotals,/Cash In \+ USD 50\.00/);
assert.match(emptyTotals,/Cash Out − USD 40\.00/);
assert.match(emptyTotals,/Closing balance .*USD 510\.00/);
state({period:'All',search:''});
const allDates=totals(ledger());
assert.doesNotMatch(allDates,/Starting balance added/);
assert.match(allDates,/Starting balance/);
assert.equal(allDates.match(/500\.00/g)?.length,1);
fixture.accounts=accounts;
state({period:'Monthly'});
const priorMonth=totals(ledger());
assert.doesNotMatch(priorMonth,/Starting balance/);
assert.match(priorMonth,/Opening balance/);
assert.match(priorMonth,/500\.00/);

// Check the worked example against independent expected amounts and Reports.
// Intentionally supply out-of-order rows, both sides of a transfer, and a later debit.
fixture.movements=[
  movement('salary','Salary','1000','2026-12-02'),
  movement('food','Groceries','-180','2026-12-06'),
  movement('back','From bank','50','2026-12-14',{transfer_id:'t2'}),
  movement('sent','To savings','-200','2026-12-10',{transfer_id:'t1'}),
  movement('received','Transfer received','200','2026-12-10',{transfer_id:'t1',account_id:'bank'}),
  movement('bus','Transport','-70','2026-12-20'),
  movement('next','Next period','-40','2027-01-01')
];
const month={from:'2026-12-01',to:'2026-12-31'};
state({anchor:month.from,report:month});
const december=ledger();
assert.doesNotMatch(december,/data-cb-details="(next|received)"/);
const expected=[['bus','1,100.00'],['back','1,170.00'],['sent','1,120.00'],['food','1,320.00'],['salary','1,500.00']];
let last=-1;
for(const [id,amount] of expected){
  const index=december.indexOf('data-cb-details="'+id+'"');
  assert.ok(index>last,'Newest first at '+id);
  last=index;
  const row=rows().find(e=>e.row.id===id);
  assert.ok(plain(row.html.slice(row.html.indexOf('cb-running'))).includes(amount),'Balance after '+id);
}
const reportMonth=run("cashSummary(cashAccount(),cashIndex(cashAccount()).rows,'2026-12-01','2026-12-31')");
assert.deepEqual({...reportMonth},{opening:50000n,starting:0n,in:100000n,out:25000n,transferIn:5000n,transferOut:20000n,closing:110000n});
assert.equal(run("accountBalance(cashAccount(),data.movements,'2027-01-01')"),'1060.00');
const walletReport=plain(run('cashReports()').split('</article>')[0]);
const monthTotals=totals(december);
for(const [label,amount] of [['Opening','500.00'],['Cash In','1,000.00'],['Cash Out','250.00'],
  ['Transfers In','50.00'],['Transfers Out','200.00'],['Closing','1,100.00']]){
  assert.ok(walletReport.includes(label+' USD '+amount),'Report amount for '+label);
}
assert.match(monthTotals,/Opening balance USD 500\.00/);
assert.match(monthTotals,/Cash In \+ USD 1,000\.00/);
assert.match(monthTotals,/Cash Out − USD 250\.00/);
assert.match(monthTotals,/Closing balance .*USD 1,100\.00/);
state({filter:'Cash Out'});
const filtered=run('cashbook()');
assert.match(plain(filtered),/2 of 5/);
assert.doesNotMatch(filtered,/data-cb-details="(salary|sent|back)"/);
for(const amount of ['1,320.00','1,100.00'])assert.ok(filtered.includes(amount),'Keep unfiltered balance '+amount);
assert.equal(totals(filtered).slice(totals(filtered).indexOf('Opening balance')),monthTotals.slice(monthTotals.indexOf('Opening balance')),
  'Filtered entries must keep full-period totals');
assert.match(totals(filtered),/Net transfers [-−]USD 150\.00/);
assert.match(totals(filtered),/Transfers in \+USD 50\.00/);
assert.match(totals(filtered),/Transfers out −USD 200\.00/);
state({filter:'All movements',anchor:'2027-02-01',report:null});
const noActivity=totals(ledger());
assert.ok(noActivity.match(/1,060\.00/g)?.length>=2,'Empty month keeps opening and closing balances');

// A mid-month opening must not be retroactive. For entries on the same day,
// creation time determines which negative balance follows each one.
fixture.accounts=[{...accounts[0],opening:'10',balance_date:'2027-02-08'}];
fixture.movements=[
  movement('a','Later','-1.25','2027-02-08',{created_at:'2027-02-08T14:00:00Z'}),
  movement('b','Earlier','1','2027-02-08',{created_at:'2027-02-08T11:00:00Z'}),
  movement('c','Before start','-20','2027-02-04')
];
assert.deepEqual(Array.from(rows(),e=>e.row.id),['c','b','a']);
for(const [i,amount] of ['20.00','9.00','10.25'].entries()){
  const markup=rows()[i].html;
  const running=plain(markup.slice(markup.indexOf('cb-running')));
  assert.ok(/[-−]/.test(running)&&running.includes(amount),'Negative balance '+amount);
}
assert.match(totals(ledger()),/10\.25/);

// Preserve currency precision and account boundaries. A zero-decimal account
// must never be combined with three-decimal entries or their converted value.
fixture.accounts=[{...accounts[0],currency:'KWD',opening:'9007199254740.991'},
  {...accounts[1],currency:'JPY',opening:'100'}];
fixture.movements=[
  movement('kwd','Dinar debit','-0.001','2027-02-07',{currency:'KWD'}),
  movement('jpy','Yen credit','100','2027-02-07',{currency:'JPY',account_id:'bank'})
];
const dinars=ledger();
assert.ok(dinars.includes(run("money('9007199254740.990','KWD')")));
assert.doesNotMatch(dinars,/data-cb-details="jpy"/);
run("selectCashAccount('bank')");
const yen=ledger();
assert.ok(yen.includes(run("money('200','JPY')")));
assert.doesNotMatch(yen,/data-cb-details="kwd"/);
run("selectCashAccount('wallet')");
fixture.accounts=accounts;
state({period:'All'});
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
const archived=run('cashbook()');
assert.match(archived,/Archived account/);
assert.ok(archived.includes(run("money('-12','USD')")),'Keep archived history readable');
assert.doesNotMatch(archived,/data-cash=/,'Do not offer to record into a different account when viewing an archive');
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
checkDelayedNavigation().then(checkSubmission).then(()=>console.log('Cashbook balances, transfers, period totals, filters, reports, installments, delayed navigation and retry transport passed.'))
  .catch(err=>{console.error(err);process.exitCode=1;});

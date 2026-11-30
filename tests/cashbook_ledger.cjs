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
const pay=(id,date,amount='40')=>({id,bill_id:'bill',paid_date:date,due_date:'2026-11-01',amount});
const [first,second]=[pay('installment-1','2026-11-03'),pay('installment-2','2026-11-04','10')];
const fixture={w:{id:'personal',kind:'Personal',name:'My home',currency:'USD'},spaces:[],accounts,bills:[bill],payments:[first,second],movements:[]};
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
assert.equal(run("paymentChoices(unlinkedPayments(),'USD').map(o=>o[0]).join(',')"),second.id);
assert.match(run('cashbook()'),/data-cb-history="installment-1"/);
const reversed={...outgoing,reversal:'Wrong ledger'};
fixture.movements=[incoming,reversed];
assert.equal(balance(),'550.00');
assert.equal(run("paymentChoices(unlinkedPayments(),'USD').map(o=>o[0]).join(',')"),[second.id,first.id].join(','));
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
run("Object.assign(cashState(),{search:'',filter:'Reversed'})");
html=run('cashEntries(cashAccount()).html');
assert.match(html,/Wrong ledger/);
assert.match(html,/class="cb-in">—<\/div>/);
assert.match(html,/class="cb-out">—<small>Balance/);
fixture.movements=[{...outgoing,payment_id:null}];
run("cashState().filter='All movements'");
assert.match(run('cashbook()'),/Payment history unavailable/);
const manual=movement('manual','Historic Water','-40','2026-11-03');
fixture.movements=[manual];
assert.match(run("cashFormPayment(data.accounts[0],'installment-1')"),/name="convert" value="manual"/);
const secondManual={...manual,id:'manual-2'};
fixture.movements=[manual,secondManual];
assert.match(run("cashFormPayment(data.accounts[0],'installment-1')"),/select required name="convert"/);
run("selectCashAccount('old');cashView=null");
assert.equal(run('cashAccount().id'),'old');
fixture.accounts=[];
assert.match(run('cashbook()'),/No Cashbook account/);
assert.match(run('cashReports()'),/Choose a report period/);
console.log('Cashbook ledger balances, date boundaries, filters, reports, account persistence and installment history passed.');

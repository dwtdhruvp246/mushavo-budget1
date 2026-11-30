'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const listeners=new Map(), forms=new Map();
const document={addEventListener:(name,fn)=>listeners.set(name,fn),querySelector:()=>({})};
const ctx=vm.createContext({document,window:{},navigator:{},location:{},Intl,URLSearchParams,Date,pageForms:forms,
  safe:s=>String(s??'').replaceAll('<','&lt;'),workspaceUrl:t=>'/workspace?company=c&tab='+encodeURIComponent(t),
  localStorage:{getItem:()=>null},today:()=>'2026-11-30'});
ctx.displayText=ctx.safe;
const run=s=>vm.runInContext(s,ctx);
for(const file of ['currency-data.js','currency-core.js','exchange.js','business-ledger.js'])run(fs.readFileSync(path.join(__dirname,'../dist',file),'utf8'));
const app=fs.readFileSync(path.join(__dirname,'../dist/app.js'),'utf8');
run(app.slice(app.indexOf('function datesFor'),app.indexOf('function groupRows')));
run("const money=formattedAmount; const session={user:{id:'owner'}}; let data;");
const bill={id:'b',name:'Employee materials',amount:'3.00',currency:'USD',reporting_amount:'1.00',reporting_currency:'ZAR',
  category:'Materials',due_date:'2026-11-10',recurrence:'Once-off'};
const income={id:'i',title:'Consultancy',currency:'ZAR',amount:'120.90',value_date:'2026-11-16',party:'Customer',source:'Bank transfer'};
const rows={bills:[bill],income:[income,{...income,id:'void',voided_at:'2026-11-20'}],requests:[
  {id:'r',bill_id:'b',record_type:'Employee claim',amount:'3.00',currency:'USD',status:'Approved',creator:'member',value_date:'2026-11-10'}],
  budgets:[{amount:'2.50',currency:'USD',month:'2026-11-01'}],payments:[],setup:null};
const pay=(id,amount,date)=>({id,amount,paid_date:date,due_date:'2026-11-10',bill_id:'b',method:'Card',created_at:date});
ctx.rows=rows;
const model=()=>run("businessLedger.model(rows,'2026-11-30','ZAR')");
let result=model();
assert.equal(result.liabilities.length,1);
assert.equal(result.liabilities[0].units,100n);
assert.equal(result.income.length,1);
assert.equal(result.income[0].units,12090n);
assert(result.budgets[0].warn);
rows.payments=[pay('p1','1.00','2026-11-22'),pay('p2','1.00','2026-11-23')];
result=model();
assert.equal(result.liabilities[0].units,33n);
assert.equal(result.settlements.reduce((n,p)=>n+p.units,0n),67n);
assert.equal(result.settlements[0].type,'Company reimbursement');
assert.equal(result.budgets[0].committed,100n);
rows.payments.push(pay('p3','1.00','2026-12-02'));
result=model();
assert.equal(result.liabilities.length,0);
assert.equal(result.activity.find(r=>r.key==='request/r').status,'Paid');
assert.equal(result.settlements.reduce((n,p)=>n+p.units,0n),100n);
assert.equal(result.budgets[0].paid,300n);
assert.equal(result.budgets[0].available,-50n);
rows.bills.push({...bill,id:'far',name:'Insurance',currency:'ZAR',amount:'80.00',due_date:'2026-12-31'},
  {...bill,id:'recurring',name:'Payroll',currency:'ZAR',amount:'10.00',due_date:'2026-10-31',recurrence:'Monthly'});
result=model();
assert.equal(result.due.length,2);
assert.deepEqual(Array.from(result.due,r=>r.date),['2026-10-31','2026-11-30']);
assert.equal(result.liabilities.length,3);
const company={id:'c',kind:'Business',owner_id:'owner',name:'Company',business_setup_complete:true,currency:'ZAR',paid_through:'2035-01-01'};
ctx.demo={w:company,role:'Owner',businessBook:rows};run('data=demo');
let html=run("businessLedger.render('Overview')");
assert.match(html,/Company activity/);
assert.match(html,/Consultancy/);
assert.match(html,/Open requests &amp; approvals|Open requests & approvals/);
assert.match(html,/Paid expenses/);
ctx.demo.w={...company,owner_id:'another'};ctx.demo.role='Member';
html=run("businessLedger.render('Overview')");
assert.equal((html.split('biz-overview-grid')[0].match(/<strong>Private<\/strong>/g)||[]).length,3);
assert.match(html,/<strong>—<\/strong>/);
assert.equal(run("businessLedger.configuring({business_setup_complete:false,owner_id:'owner'},'Owner')"),true);
ctx.demo.w={...company,paid_through:'2020-01-01'};ctx.demo.role='Owner';
assert.match(run("businessLedger.render('Overview')"),/Renew Business workspace/);
assert.deepEqual(Array.from(run("businessLedger.resources('Activity & Transactions')")),['role','businessBook']);
console.log('Business overview, approvals, settlement allocation, privacy, forecasts, budgets, and expiry checks passed.');

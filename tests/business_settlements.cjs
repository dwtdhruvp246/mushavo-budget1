'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const listeners=new Map(),forms=new Map(),dialogs=[];
const safe=s=>String(s??'').replaceAll('<','&lt;');
const ctx=vm.createContext({
  document:{addEventListener:(event,fn)=>listeners.set(event,fn)},window:{},navigator:{},location:{},Intl,URLSearchParams,Date,pageForms:forms,
  notify:assert.fail,safe,displayText:safe,workspaceUrl:t=>'/workspace?tab='+t,localStorage:{getItem:()=>null},dlg:{open:false},
  modal:(title,body)=>dialogs.push(body),form:(id,body,submit)=>body+submit,hidden:(name,value)=>name+'='+value,
  crypto:{randomUUID:()=>'command'},session:{user:{id:'owner'}},
  data:{w:{id:'w',kind:'Business',owner_id:'owner',currency:'ZAR',paid_through:'2099-01-01',business_setup_complete:true},role:'Owner'}
});
const run=s=>vm.runInContext(s,ctx);
for(const file of ['currency-data.js','currency-core.js','exchange.js','business-ledger.js'])run(fs.readFileSync(path.join(__dirname,'../dist',file),'utf8'));
const click=listeners.get('click');
const app=fs.readFileSync(path.join(__dirname,'../dist/app.js'),'utf8');
run(app.slice(app.indexOf('function datesFor'),app.indexOf('function groupRows')));
run('const money=formattedAmount');
const due='2020-02-01';
const pay=id=>({id,bill_id:'b',amount:'1.00',paid_date:due,due_date:due,created_at:due,method:'Bank transfer',recorder_name:'Original clerk'});
ctx.data.businessBook={
  bills:[{id:'b',name:'Fixture order',amount:'3.00',currency:'USD',reporting_amount:'1.00',reporting_currency:'ZAR',due_date:due,recurrence:'Once-off'}],
  budgets:[{amount:'4.00',currency:'USD',month:due}],requests:[],income:[],
  payments:[pay('a'),pay('c')],reversed_payments:[{...pay('b'),voided_at:'2020-02-02T01:00:00Z',voided_by_name:'Finance reviewer',void_reason:'Incorrect bill'}]
};
const model=run("businessLedger.model(data.businessBook,'2020-02-03','ZAR')");
assert.equal(model.activity.find(r=>r.key==='payment/b').status,'Reversed');
assert.equal(model.settlements.length,2);
assert.equal(model.settlements.reduce((sum,r)=>sum+r.units,0n),67n);
assert.equal(model.liabilities[0].units,33n);
assert.equal(model.budgets[0].paid,200n);
assert.equal(model.budgets[0].committed,100n);
const open=(value,biz='view')=>{
  click({target:{closest:()=>({dataset:{value,biz}})}});
  return dialogs.pop();
};
assert.match(open('bill/b'),/Reversed/);
assert.match(open('payment/a'),/Reverse payment record/);
assert.match(open('payment/a','reverse_settlement'),/operation=reverse_settlement[\s\S]*Reason for reversal/);
const reversed=open('payment/b');
assert.match(reversed,/Incorrect bill/);
assert.match(reversed,/Finance reviewer/);
assert.doesNotMatch(reversed,/Reverse payment record/);
ctx.data.role='Member';ctx.data.w.owner_id='another';
assert.doesNotMatch(open('payment/a'),/Reverse payment record/);
console.log('Business payment history, reversal permissions, rounding and balances passed.');

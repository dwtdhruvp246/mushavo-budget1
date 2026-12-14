'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const events=new Map();
const b={id:'payable',name:'Paper',amount:'100.00',category:'Stationery',currency:'USD',due_date:'2026-01-02',recurrence:'Once-off'};
const req={id:'req',bill_id:b.id,title:'Paper',record_type:'Spending request',status:'Approved',reference:'PO-123',amount:b.amount,currency:b.currency};
const book={requests:[req,{...req,id:'claim',record_type:'Employee claim',bill_id:'claim-bill'},{...req,id:'pending',status:'Pending'}],
  bills:[b,{...b,id:'claim-bill'}],payments:[],income:[],budgets:[]};
let dialog='',next=0;
const data={role:'Owner',w:{id:'test',owner_id:'owner',kind:'Business',business_setup_complete:true,currency:'USD',paid_through:'2099-01-01'},businessBook:book};
const ctx=vm.createContext({document:{addEventListener:(name,fn)=>events.set(name,fn)},pageForms:new Map(),session:{user:{id:'owner'}},
  safe:s=>String(s??''),displayText:s=>s,dlg:{open:false},modal:(title,html)=>{dialog=html;},crypto:{randomUUID:()=>String(++next)},
  hidden:(key,value)=>'<input name="'+key+'" value="'+value+'">',form:(_,s)=>s,currencyStep:()=>'.01',money:(a,cc)=>cc+' '+a,amountInput:()=>'',data,book,Event,
  minorUnits:a=>BigInt(Math.round(Number(a)*100)),decimalAmount:a=>String(Number(a)/100)});
const run=s=>vm.runInContext(s,ctx);
run(fs.readFileSync(path.join(__dirname,'../dist/business-ledger.js'),'utf8'));
const open=()=>events.get('click')({target:{closest:()=>({dataset:{biz:'new',value:'Supplier bill'}})}});
open();
assert.match(dialog,/name="approved_request"/);
assert.match(dialog,/value="req">PO-123/);
assert.doesNotMatch(dialog,/value="claim"|value="pending"/);
const fields={};
for(const name of ['category','tag','recurrence','title','amount','currency','date','reference'])
  fields[name]={closest:()=>({}),dispatchEvent:()=>{}};
const form={dataset:{form:'biz-record'},elements:{namedItem:k=>fields[k]},querySelector:()=>({})};
events.get('change')({target:{name:'approved_request',form,value:'req'}});
assert.equal(fields.amount.value,'100.00');
assert.equal(fields.date.value,b.due_date);
assert.equal(fields.reference.placeholder,req.reference);
assert.equal(fields.recurrence.disabled,true);
b.supplier='Stationery';b.supplier_matched_at='2026-01-02T08:00:00Z';b.business_reference='INV-123';
book.requests=[req];book.bills=[b];
open();
assert.doesNotMatch(dialog,/name="approved_request"/);
const m=run("businessLedger.model(book,'2026-01-02','USD')");
assert.equal(m.activity.filter(row=>row.type==='Supplier bill').length,1);
assert.equal(m.liabilities.length,1);
assert.equal(m.liabilities[0].units,10000n);
// An ordinary new purchase has its own key. A setup draft keeps its saved ID.
const key=()=>dialog.match(/name="key" value="([^"]+)"/)[1];
const first=key();
open();
assert.notEqual(key(),first);
const reopen=()=>events.get('click')({target:{closest:()=>({dataset:{biz:'draft'}})}});
for(const draft_type of ['Income received','Company expense','Supplier bill']){
  book.setup={draft_version:'saved-'+draft_type,draft:{draft_type,draft_title:'Supplies',draft_amount:'75'}};
  for(let pass=0;pass<2;pass++){
    reopen();
    assert.equal(key(),book.setup.draft_version);
    assert.match(dialog,/name="setup_draft" value="yes"/);
  }
}
console.log('Approved supplier purchase selection and single commitment checks passed.');

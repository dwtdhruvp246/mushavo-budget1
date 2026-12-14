'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const listeners=new Map(), forms=new Map();
let dialog='';
const ctx=vm.createContext({
  document:{addEventListener:(name,fn)=>listeners.set(name,fn)},window:{},navigator:{},location:{},Intl,URLSearchParams,Date,
  pageForms:forms,safe:s=>String(s??'').replaceAll('<','&lt;'),workspaceUrl:t=>'/workspace?tab='+encodeURIComponent(t),
  localStorage:{getItem:()=>null},today:()=>'2026-11-30',crypto:require('node:crypto'),
  drawWorkspace:()=>{},dlg:{open:false},hidden:()=>'',amountInput:()=>'',form:(_,body)=>body,
  modal:(title,body)=>{dialog=title+body;},notify:message=>assert.fail(message)
});
ctx.displayText=ctx.safe;
const run=s=>vm.runInContext(s,ctx);
for(const file of ['currency-data.js','currency-core.js','exchange.js'])run(fs.readFileSync(path.join(__dirname,'../dist',file),'utf8'));
const app=fs.readFileSync(path.join(__dirname,'../dist/app.js'),'utf8');
run(app.slice(app.indexOf('function datesFor'),app.indexOf('function groupRows')));
run(fs.readFileSync(path.join(__dirname,'../dist/business-ledger.js'),'utf8'));
run("const money=formattedAmount; const session={user:{id:'owner'}}; let data;");
const claim={id:'claim',creator:'employee',claimant_name:'Fictional <Employee>',record_type:'Employee claim',title:'Travel',
  currency:'USD',amount:'17.50',value_date:'2026-11-21',status:'Approved',bill_id:'bill',reviewed_by:'reviewer',
  reviewer_name:'Company Manager',reviewed_at:'2026-11-22T10:00:00Z'};
const pending={...claim,id:'other',creator:'colleague',claimant_name:'Another Employee',status:'Pending',bill_id:null,
  reviewed_at:null,reviewed_by:null,reviewer_name:null};
const bill={id:'bill',name:'Travel',currency:'USD',amount:'17.50',due_date:'2026-11-21',recurrence:'Once-off'};
const payment={id:'first',amount:'8.50',bill_id:'bill',method:'Card',due_date:bill.due_date,paid_date:'2026-11-22',
  recorder_name:'Company Cashier',payer_name:'Company Cashier'};
const rows={bills:[bill],requests:[claim,pending],payments:[payment],income:[],budgets:[]};
ctx.demo={w:{id:'c',kind:'Business',currency:'USD',owner_id:'owner',paid_through:'2099-01-01'},role:'Owner',businessBook:rows};
run('data=demo');
const model=()=>run("businessLedger.model(data.businessBook,'2026-11-30','USD')");
async function open(biz,value) {
  dialog='';
  await listeners.get('click')({target:{closest:()=>({dataset:{biz,value}})}});
  return dialog;
}
async function test(){
  const partial=model();
  assert.equal(partial.settlements[0].party,claim.claimant_name);
  assert.equal(partial.liabilities[0].party,claim.claimant_name);
  assert.match(run("businessLedger.render('Requests & Approvals')"),/Another Employee/);
  for(const op of ['view','decision','decline'])assert.match(await open(op,'request/other'),/Another Employee/);
  const first=await open('view','payment/first');
  assert.match(first,/Claimant.*Fictional &lt;Employee>/);
  assert.match(first,/Approved by.*Company Manager/);
  assert.match(first,/Recorded by.*Company Cashier/);
  assert.doesNotMatch(first,/<Employee>|Party<\/dt><dd>Company Cashier/);
  const settle=await open('settle','due/bill/'+bill.due_date);
  assert.match(settle,/Record reimbursement.*Fictional &lt;Employee>/);
  assert.match(settle,/Approved by.*Company Manager/);
  // Claim ownership follows the creator ID, even in older history without a saved name.
  const due='due/bill/'+bill.due_date;
  for(const role of ['Owner','Reviewer']) {
    ctx.demo.role=role;
    const creator=role==='Owner'?'owner':'employee';
    ctx.current=creator;
    run('session.user.id=current');
    ctx.demo.businessBook={...rows,requests:[{...claim,creator,claimant_name:null},{...pending,creator}]};
    for(const key of ['request/claim',due,'payment/first']) {
      const detail=await open('view',key);
      assert.doesNotMatch(detail,/data-biz="(settle|reverse_settlement)"/);
      assert.match(detail,/Owner or Reviewer.*your reimbursement/);
    }
    assert.match(await open('view','request/claim'),/Payment history/);
    assert.equal(await open('settle',due),'');
    assert.equal(await open('reverse_settlement','payment/first'),'');
    assert.equal(await open('decision','request/other'),'');
    assert.equal(await open('decline','request/other'),'');
  }
  // Colleagues can approve and record. An Owner can also pay a company expense they entered.
  run("session.user.id='reviewer'");
  ctx.demo.businessBook=rows;
  assert.match(await open('settle',due),/Record reimbursement/);
  assert.match(await open('reverse_settlement','payment/first'),/Reason for reversal/);
  run("session.user.id='owner'");
  ctx.demo.role='Owner';
  ctx.demo.businessBook={...rows,requests:[{...claim,creator:'owner',record_type:'Company expense'}]};
  assert.match(await open('view','request/claim'),/data-biz="settle"/);
  assert.match(await open('view','payment/first'),/data-biz="reverse_settlement"/);
  assert.match(await open('settle',due),/Record payment/);
  ctx.demo.businessBook={...rows,payments:[payment,{...payment,id:'second',amount:'9.00'}]};
  assert.equal(model().liabilities.length,0);
  await forms.get('biz-filter')(null,{screen:'Reports',search:'fictional'});
  const reports=run("businessLedger.render('Reports')");
  assert.match(reports,/2 records/);
  assert.equal((reports.match(/Fictional &lt;Employee>/g)||[]).length,2);
  assert.doesNotMatch(reports,/Another Employee/);
  ctx.demo.businessBook={...rows,requests:[{...claim,claimant_name:null}]};
  assert.notEqual(model().settlements[0].party,payment.recorder_name);
  // Two otherwise identical submissions must be distinguishable before selecting Approve.
  ctx.demo.w.business_preferences={timezone:'Africa/Harare'};
  for(const kind of ['Company expense','Spending request']) {
    const request={...pending,record_type:kind,claimant_name:null,submitter_name:'Staff <One>'};
    const another={...request,id:'second',creator:'staff-two',submitter_name:'Staff Two'};
    ctx.demo.businessBook={...rows,requests:[request,another]};
    const queue=run("businessLedger.render('Requests & Approvals')");
    assert.match(queue,/Submitted by Staff &lt;One>/);
    assert.match(queue,/Submitted by Staff Two/);
    assert.doesNotMatch(queue,/<One>|Approved by|Declined by|Claimant/);
    for(const op of ['view','decision','decline']){
      const detail=await open(op,'request/other');
      assert.match(detail,/Submitted by.*Staff &lt;One>/);
      assert.doesNotMatch(detail,/Staff Two|Claimant|<One>/);
    }
    ctx.demo.businessBook={...rows,requests:[{...request,id:'request-01234567'},
      {...another,id:'request-76543210',submitter_name:request.submitter_name}]};
    const matching=run("businessLedger.render('Requests & Approvals')");
    assert.match(matching,/Request #01234567/);
    assert.match(matching,/Request #76543210/);
    for(const op of ['view','decision','decline']){
      const detail=await open(op,'request/request-01234567');
      assert.match(detail,/Request #01234567/);
      assert.doesNotMatch(detail,/Request #76543210/);
    }
    const decision={reviewed_at:'2026-11-21T23:00:00Z',reviewer_name:'Reviewer <A>',reviewed_by:'reviewer'};
    ctx.demo.businessBook={...rows,requests:[{...request,...decision,status:'Approved',bill_id:bill.id},
      {...another,...decision,status:'Declined',review_reason:'Use existing stock'}]};
    for(const key of ['request/other','payment/first',due]){
      const detail=await open('view',key);
      assert.match(detail,/Submitted by.*Staff &lt;One>.*Approved by.*Reviewer &lt;A>.*Reviewed on.*22 Nov 2026/);
      assert.doesNotMatch(detail,/Claimant|<A>/);
    }
    assert.match(await open('view','request/second'),/Staff Two.*Declined by.*Reviewer &lt;A>.*22 Nov 2026.*Use existing stock/);
    ctx.demo.businessBook={...rows,requests:[{...request,submitter_name:null,creator:'staff-12345678'}]};
    assert.match(await open('decision','request/other'),/Submitted by.*12345678/);
  }
  console.log('Business claimants, reviews, payment entry and report search passed.');
}
test().catch(error=>{console.error(error);process.exitCode=1;});

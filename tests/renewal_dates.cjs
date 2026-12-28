'use strict';
// Use actual UI models and the compatibility data sent to installed clients.
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const ctx=vm.createContext({navigator:{language:'en-GB'},Intl,Date,URL,URLSearchParams,
  document:{querySelector:()=>({addEventListener(){}}),addEventListener(){}},
  window:{MUSHAVO_CONFIG:{}},location:{pathname:'/workspace',search:'?tab=Payments'},
  sessionStorage:{getItem:()=>null},localStorage:{getItem:()=>null},crypto:{randomUUID:()=>'fixture-key'}});
const run=src=>vm.runInContext(src,ctx);
for(const name of ['currency-data','currency-core','runtime','currencies','workspace-frame','app','shared','exchange','command-center','business-ledger'])
  run(fs.readFileSync('dist/'+name+'.js','utf8'));
const bill={id:'bundle',name:'Phone',amount:'20',currency:'USD',category:'Other',workspace_id:'one',
  recurrence:'Every N days',interval_count:30,due_date:'2025-01-02',due_basis:'payment',plan_revision:0};
const version={starts:bill.due_date,first_due:'2025-02-04',renewal_due:'2025-02-04',amount:'20',due_basis:'payment',
  cadence:'Once-off',renewal_cadence:bill.recurrence,interval_count:30,anchor_day:4};
const paid={id:'first',bill_id:bill.id,due_date:bill.due_date,paid_date:'2025-01-05',amount:'20',method:'Cash'};
const slot={amount:'20',nominal_due:bill.due_date,effective_due:bill.due_date,estimated:false,skipped:false};
bill.installment_plan={versions:[version],slots:[slot]};
ctx.phone=bill;
ctx.rent={...bill,id:'rent',name:'Rent',recurrence:'Monthly',due_basis:'scheduled',installment_plan:null};
const w={id:'one',kind:'Personal',currency:'USD',owner_id:'me',plan:'Personal',paid_through:'2099-01-01'};
ctx.fixture={w,spaces:[w],role:'Owner',userId:'me',bills:[bill],payments:[paid],roster:[{id:'me',name:'Test'}]};
run("data=fixture;session={user:{id:'me'}};currency='USD';month='2025-03';");
const dates=(b,period)=>Array.from(run('monthDates('+b+',"'+period+'")'));
assert.deepEqual(dates('phone','2025-01'),['2025-01-02']);
assert.deepEqual(dates('phone','2025-02'),['2025-02-04']);
assert.deepEqual(dates('phone','2025-03'),[]);
assert.deepEqual(dates('rent','2025-02'),['2025-02-02']);
assert.deepEqual(dates('rent','2025-03'),['2025-03-02']);
assert.match(run('paymentList(occurrenceLookup())'),/Expired[\s\S]*Renew/);
for(const kind of ['Personal','Family']) {
  w.kind=kind;
  const view=run("commandData(data,'me','2025-03','All statuses','2025-03-10')");
  assert.equal(view.previous.length,1);
  assert.equal(view.previous[0].status,'Expired');
  assert.equal(view.previous[0].overdue,false);
  assert.equal(view.next,null);
  assert.equal(Number(run("monthlyTotals(monthOccurrences('2025-02','USD'),'USD').remaining")),0);
  assert.equal(Number(run("monthlyTotals(monthOccurrences('2025-01','USD'),'USD').paid")),20);
  const soon=run("commandData(data,'me','2025-02','All statuses','2025-02-03')");
  assert.equal(soon.next.d,'2025-02-04');
  assert.equal(soon.next.status,'Due soon');
}
w.kind='Business';
ctx.bookFixture={bills:[{...bill,supplier:'Fictional',installment_plan:{versions:[version],slots:[]}}],
  requests:[],payments:[paid],income:[],budgets:[{month:'2025-02-01',currency:'USD',amount:'50.00'}]};
const ledger=day=>run('businessLedger.model(bookFixture,"'+day+'","USD")');
const active=ledger('2025-02-03'),expired=ledger('2025-02-07');
assert.equal(active.liabilities.length,1);
assert.equal(active.liabilities[0].date,'2025-02-04');
assert.equal(active.budgets[0].committed,2000n);
assert.equal(expired.budgets[0].committed,0n);
assert.equal(expired.liabilities.length,0);
assert.equal(expired.expired.length,1);
assert.equal(expired.settlements.length,1);
assert.equal(expired.reminders.length,0);
console.log('Renewals passed for Personal, Family and Business with one expiry, no phantom arrears and preserved paid history.');

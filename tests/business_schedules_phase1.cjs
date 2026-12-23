'use strict';
// Run against the actual ledger, dates and rendered forms without network access.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const read=n=>fs.readFileSync(path.join(__dirname,'../dist',n+'.js'),'utf8');
class Clock extends Date {
  constructor(...args){super(...(args.length?args:[Clock.now()]));}
  static now(){return Date.parse('2026-12-22T22:30:00Z');}
}
const w={id:'demo',kind:'Business',name:'Test company',currency:'USD',business_setup_complete:true,
  paid_through:'2099-01-01',owner_id:'owner',business_preferences:{timezone:'Africa/Johannesburg',period_start:25}};
const empty={income:[],requests:[],payments:[],budgets:[],bills:[]};
const supplier={id:'rent',name:'Rent',supplier:'Demo property',category:'Premises',amount:'100.00',currency:'USD',
  due_date:'2026-10-31',recurrence:'Monthly',reminder:3};
const payment=(id,due_date,amount)=>({id,bill_id:'rent',amount,due_date,paid_date:'2026-12-20',method:'Cash'});
const history=[payment('full','2026-10-31','100.00'),payment('part','2026-11-30','40.00')];
const budgets=['10','11','12'].map(m=>({month:'2026-'+m+'-01',currency:'USD',amount:'200.00'}));
const ended={...supplier,business_repeat_through:'2026-12-23',business_stop_reason:'Lease terminated',
  business_stopped_name:'Fixture Reviewer',business_stopped_at:'2026-12-22T22:30:00Z'};
const rows={...empty,bills:[ended],payments:history,budgets};
const data={role:'Owner',w,businessBook:rows},session={user:{id:'owner'}},forms=new Map(),events=new Map(),calls=[];
let html='';
const encode=s=>String(s??'').replaceAll('<','&lt;');
const ctx=vm.createContext({Date:Clock,Intl,URLSearchParams,location:{search:''},data,session,pageForms:forms,
  document:{addEventListener:(event,fn)=>events.set(event,fn)},navigator:{language:'en-GB'},window:{},safe:encode,displayText:encode,
  hidden:(k,v)=>'<input name="'+k+'" value="'+v+'">',form:(k,body,submit)=>body+'<button>'+submit+'</button>',
  dlg:{open:false},modal:(_,message)=>{html=message;},workspaceUrl:String,workspace:async()=>{},
  rpc:async(name,args)=>calls.push([name,{...args}]),notify:()=>{},crypto:{randomUUID:()=>'test'},
  currencyStep:()=>'.01',amountInput:()=>''});
const run=s=>vm.runInContext(s,ctx);
for(const n of ['currency-data','currency-core','exchange'])run(read(n));
run('const money=formattedAmount;');
const app=read('app');
run(app.slice(app.indexOf('function datesFor'),app.indexOf('function groupRows')));
run(read('business-ledger').replace('return {resources,read,render,','return {resources,read,render,reportData,reportCSV,reportPrint,'));
const ledger=run('businessLedger');
const model=(b=rows,day='2026-12-23')=>ledger.model(b,day,'USD');
const click=async(biz,value)=>{html='';await events.get('click')({target:{closest:()=>({dataset:{biz,value}})}});return html;};
async function test(){
  // Last paid date, first scheduled date and residual debt all survive the stop.
  const m=model(),d=ledger.reportData(m);
  assert.deepEqual(Array.from(m.liabilities,r=>[r.date,r.units,r.status,r.overdue]),[['2026-11-30',6000n,'Partial',true]]);
  assert.deepEqual(Array.from(m.budgets,r=>[r.paid,r.committed]),[[10000n,0n],[4000n,6000n],[0n,0n]]);
  assert.equal(d.totals[0].unpaid,6000n);assert.equal(d.totals[0].paid,14000n);
  for(const s of [ledger.reportPrint(d),ledger.reportCSV(d)]){assert.match(s,/60\.00/);assert.match(s,/140\.00/);}
  assert.equal(m.reminders.length,1);
  assert.equal(m.activity.find(r=>r.key==='bill/rent').status,'Schedule ended');
  const endedDialog=await click('view','bill/rent');
  assert.match(endedDialog,/23 Dec 2026/);assert.match(endedDialog,/31 Oct 2026/);
  assert.match(endedDialog,/Fixture Reviewer/);assert.match(endedDialog,/Lease terminated/);
  assert.match(endedDialog,/Record payment/);assert.doesNotMatch(endedDialog,/data-biz="end-schedule"/);
  assert.equal(model({...rows,payments:[...history,payment('balance','2026-11-30','60.00')]}).liabilities.length,0);
  assert.equal(model({...rows,bills:[{...ended,business_repeat_through:'2026-12-31'}]}).liabilities.length,2);
  assert.equal(model({...rows,bills:[{...ended,business_repeat_through:'2026-12-30'}]}).liabilities.length,1);
  const before=model({...rows,bills:[supplier]});
  assert.equal(before.liabilities.length,2);assert.equal(before.budgets[2].committed,10000n);
  // Future scheduled cutoff includes its final occurrence, even on a short month.
  for(const [recurrence,start,last,after] of [['Monthly','2028-01-31','2028-02-29','2028-03-31'],
    ['Quarterly','2027-11-30','2028-02-29','2028-05-30'],['Yearly','2028-02-29','2029-02-28','2030-02-28']]) {
    const b={...supplier,due_date:start,recurrence,business_repeat_through:last};
    assert.deepEqual(Array.from(model({...empty,bills:[b]},after).liabilities,r=>r.date),[start,last]);
    assert.equal(model({...empty,bills:[{...b,business_repeat_through:'2026-12-23'}]},after).liabilities.length,0);
  }
  const future={...supplier,due_date:'2026-12-30'};
  for(const reminder of [0,3,30]){
    const fixture={...empty,bills:[{...future,reminder,recurrence:"Once-off"}]};
    const result=model(fixture);
    assert.equal(result.due.length,1);assert.equal(result.reminders.length,reminder===30?1:0);
    assert.equal(Boolean(result.activity[0].dueSoon),reminder===30);
    assert.equal(model(fixture,'2026-12-27').reminders.length,reminder===0?0:1);
    assert.equal(model(fixture,'2026-12-30').reminders.length,1);
    assert.equal(model(fixture,'2026-12-31').reminders.length,1);
    assert.equal(model({...fixture,payments:[payment('settled','2026-12-30','100.00')]}).reminders.length,0);
  }
  data.businessBook={...empty,bills:[future]};
  assert.match(ledger.render('Overview'),/Bills due soon or overdue<\/span><strong>0/);
  ctx.location.search='?focus=due';
  assert.match(ledger.render('Bills & Recurring'),/No bills need attention/);
  ctx.location.search='';
  assert.match(ledger.render('Bills & Recurring'),/notification bell.*email and Android alerts/);
  assert.match(await click('new','Supplier bill'),/Reminder \(days before due\).*Notifications → Preferences/s);
  assert.match(await click('view','bill/rent'),/End recurring schedule/);
  assert.match(await click('end-schedule','rent'),/min="2026-12-23"/);
  const submit=values=>forms.get('biz-end-schedule')('',{workspace:'demo',bill:'rent',through:'2026-12-23',reason:'Move supplier',...values});
  await assert.rejects(submit({workspace:'another'}),/workspace/);
  await assert.rejects(submit({reason:' '}),/reason/);
  await assert.rejects(submit({through:'2026-12-22'}),/Keep today/);
  data.businessBook={...empty,bills:[future],reversed_payments:[{...payment('reversal','2026-12-30','5.00'),voided_at:'2026-12-21'}]};
  assert.match(await click('end-schedule','rent'),/min="2026-12-30"/);
  await assert.rejects(submit({}),/Keep today/);
  data.businessBook={...empty,bills:[future]};
  for(const role of ['Viewer','Member']){
    session.user.id='other';data.role=role;
    assert.equal(await click('end-schedule','rent'),'');
    await assert.rejects(submit({}),/workspace/);
  }
  data.role='Reviewer';data.businessBook.read_only=true;
  assert.equal(await click('end-schedule','rent'),'');await assert.rejects(submit({}),/read-only/);
  data.businessBook.read_only=false;
  assert.equal(calls.length,0);await submit({});
  assert.deepEqual(calls,[['end_business_schedule',{p_workspace:'demo',p_bill:'rent',p_through:'2026-12-23',p_reason:'Move supplier'}]]);
  console.log('Business schedule cutoff, prior balances, payment history, forecasts, in-app leads, roles and submission checks passed.');
}
test().catch(e=>{console.error(e);process.exitCode=1;});

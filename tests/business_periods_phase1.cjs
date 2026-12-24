'use strict';
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const read=name=>fs.readFileSync(__dirname+'/../dist/'+name+'.js','utf8');
const fixed='2026-12-23',zone='Africa/Harare',same=v=>String(v??'');
class Clock extends Date {constructor(...args){super(...(args.length?args:[Clock.now()]))}static now(){return Date.parse(fixed+'T10:00:00Z')}}
const scope={w:{id:'company',name:'Example Business',kind:'Business',plan:'Business',owner_id:'director',business_setup_complete:true,currency:'USD',additional_currencies:['ZAR'],paid_through:'2099-01-01',business_preferences:{period_start:1,timezone:zone}},role:'Owner'};
const map=new Map(),handlers=new Map();
const ctx=vm.createContext({data:scope,session:{user:{id:'director'}},pageForms:map,Date:Clock,navigator:{language:'en-GB'},Intl,URLSearchParams,location:{search:''},safe:same,displayText:same,hidden:()=>'',workspaceUrl:same,drawWorkspace:()=>{},document:{addEventListener:(name,cb)=>handlers.set(name,cb)},window:{}});
const execute=src=>vm.runInContext(src,ctx);
for(const name of ['currency-data','currency-core','exchange','spending-trends'])execute(read(name));
const app=read('app');execute(app.slice(app.indexOf('function datesFor'),app.indexOf('function groupRows')));
execute('const money=formattedAmount;');execute(read('business-ledger').replace('return {resources,read,render,','return {resources,read,render,reportData,reportCSV,reportPrint,'));
const api=execute('businessLedger'),empty=()=>({bills:[],payments:[],budgets:[],requests:[],income:[]});
const bill=(id,dt,amount,attrs={})=>({id,name:id,amount,currency:'USD',due_date:dt,recurrence:'Once-off',supplier:'Paper Shop',...attrs});
const pay=(id,b,amt,dt,attrs={})=>({id,bill_id:b.id,amount:amt,paid_date:dt,due_date:b.due_date,method:'Cash',reference:id,created_at:dt,...attrs});
const budget=(month='2026-11',amount='100.00')=>({month:month+'-01',currency:'USD',amount,business_period_start:month+'-01',business_period_end:new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5,7)),0)).toISOString().slice(0,10)});
const model=(r,asOf=fixed,cc=scope.w.currency,rates=null)=>{scope.businessBook=r;return api.model(r,asOf,cc,rates)};
const report=(m,f={})=>api.reportData(m,f);
const log=label=>console.log('Checked',label);
const date11='2026-11-10', date12='2026-12-01';
{
const b=bill('Materials',date11,'90.00');const rows={...empty(),bills:[b],payments:[pay('T1',b,'90.00',date11)],budgets:[budget()]};
const before=model(rows).budgets[0];assert.equal(before.available,1000n);assert.equal(before.warn,true);
assert.equal(api.render('Overview').match(/Budget warnings<\/span><strong>([^<]*)/)[1],'0',
  'Historical warnings stay in budget history only');
log('Prior budget history is separate from active warnings');
scope.w.business_preferences.period_start=25;const after=model(rows).budgets[0];assert.equal(after.available,1000n);assert.equal(after.warn,true);log('Same saved budget, only company period changed',[before,after]);scope.w.business_preferences.period_start=1;
}
{
const stamp='2026-12-01T22:30:00Z', b=bill('Printer paper','2026-12-07','100.00',{business_reference:'INV-700',supplier_matched_at:stamp});
const r={id:'r',record_type:'Spending request',creator:'alice',submitter_name:'Alice',title:'Printer paper',bill_id:b.id,status:'Approved',reference:'PO-600',amount:'100.00',currency:'USD',value_date:'2026-11-30'};
const rows={...empty(),bills:[b],requests:[r],payments:[pay('PAY-300',b,'40.00','2026-12-10')]};
const m=model(rows);const inv=report(m,{search:'INV-700'}),po=report(m,{search:'PO-600'}),payOnly=report(m,{search:'PAY-300'});
assert.equal(inv.totals[0].paid,4000n);assert.equal(inv.totals[0].unpaid,6000n);assert.equal(po.rows.length,2);assert.equal(po.totals[0].paid,4000n);assert.equal(po.totals[0].unpaid,6000n);assert.equal(m.liabilities.length,1);
const row=m.activity.find(x=>x.key==='bill/Printer paper'),local=new Intl.DateTimeFormat('en-CA',{timeZone:zone}).format(new Date(stamp));
assert.equal(row.date,local);assert.equal(local,'2026-12-02');
log('Approved spend matched to invoice. Activity and report search',{billDate:row.date,local,poInActivity:api.filtered(m.activity,{search:'PO-600'}).length,PO:po.rows.length,INV:inv.rows.length,PAY:payOnly.rows.length,total:inv.totals[0],approvalRow:api.filtered(m.activity.filter(x=>x.key.startsWith('request/')),{status:'Partial'}).length});
log('Payment source displayed on linked rows',inv.rows.map(x=>({k:x.key,type:x.type,party:x.party,status:x.status})));
const csv=api.reportCSV(inv);assert(csv.includes('INV-700')&&csv.includes('PAY-300')&&csv.includes('PO-600'));assert(api.reportPrint(inv).includes('PO-600'));
log('Invoice represented in output',{csvHasPO:csv.includes('PO-600'),csvHasINV:csv.includes('INV-700'),csvHasPAY:csv.includes('PAY-300')});
}
{
let r={...empty(),bills:[bill('Monthly','2027-01-25','80.00',{recurrence:'Monthly'}),bill('Single','2027-01-25','20.00')],budgets:[budget('2027-01','200.00')]};
let m=model(r),t=report(m,{from:'2027-01-01',to:'2027-01-31'});
assert.equal(report(m,{period:'all'}).totals[0].unpaid,2000n,'Unbounded view keeps the rolling forecast');
assert.equal(m.budgets[0].committed,10000n);
assert.equal(t.totals[0].unpaid,m.budgets[0].committed,'Bounded report includes the full selected period');
log('Forecast scope, as of Dec 23',{janBudget:m.budgets[0].committed,janReport:t.totals[0].unpaid,jan23Report:report(model(r,'2026-12-26')).totals[0].unpaid});
}
{
const b=bill('Delivery',date11,'100.00'),r={...empty(),bills:[b],payments:[pay('TX1',b,'100.00',date12)],budgets:[budget()]};
const m=model(r),past=report(m,{from:'2026-11-01',to:'2026-11-30'});
assert.equal(m.budgets[0].paid,10000n);assert.equal(past.rows.length,0);log('Previous month paid in next month',{novBudgetPaid:m.budgets[0].paid,novReportRows:past.rows.length,decPaid:report(m,{from:date12}).totals[0].paid});
}
{
const b=bill('Rent',date12,'100.00',{currency:'USD',reporting_currency:'USD',reporting_amount:'100.00'});
scope.w.currency='ZAR';const rows={...empty(),bills:[b],payments:[pay('RentPaid',b,'100.00',date12)]};
let view=rate=>report(model(rows,fixed,'ZAR',{ZAR:rate}));const a=view('17'),d=view('18');
assert.equal(a.reporting.paid,170000n);assert.equal(d.reporting.paid,180000n);
log('Currency changed to ZAR, rate snapshots simulated',{converted:[a.reporting.paid,d.reporting.paid],original:a.totals[0].paid,rateShown:/as.of.rate|estimated|exchange rate|estimate/i.test(api.reportPrint(d)),onCSV:api.reportCSV(d).includes('Reporting currency equivalent')});
scope.w.currency='USD';
}
{
const first=bill('Office goods','2026-12-09','100.00',{supplier:'ABC Supplies'});
const rows={...empty(),bills:[first],payments:[pay('A',first,'40.00','2026-12-10')],income:[{id:'sale',title:'Sale',value_date:'2026-12-01',currency:'USD',amount:'150.00'}],budgets:[budget('2026-12','200.00')],cashbook:{checks:[],accounts:[{id:'bank',name:'Bank',currency:'USD',opening:'100.00',opening_date:date12,balance:'158.00'},{id:'cash',name:'Cash',currency:'USD',opening:'0',opening_date:date12,balance:'50'}],entries:[['income','150','sale'],['payment','-40','A'],['transfer','-50','T'],['transfer','50','Tin','cash'],['fee','-2','fee']].map(([kind,amount,id,account_id='bank'])=>({id,kind,account_id,amount,value_date:date12,source_id:id}))}};
const m=model(rows),d=report(m);let t=d.totals[0];assert.equal(t.income,15000n);assert.equal(t.paid,4200n);assert.equal(t.net,10800n);assert.equal(t.unpaid,6000n);assert.equal(m.budgets[0].available,9800n);assert.equal(d.statements.reduce((s,v)=>s+v.closing,0n),20800n);
log('Money bridge',{totals:t,available:m.budgets[0].available,closing:d.statements.map(x=>x.closing)});
}
{
let n=0;
for(const [cc,digits] of [['USD',2],['ZAR',2],['JPY',0],['KWD',3]])for(let i=1;i<=100;i++){
let mult=10**digits,amount=3*i+1,rate=2*i+17,dec=v=>(v/mult).toFixed(digits);
const b=bill('bill',date12,dec(amount),{currency:cc,reporting_currency:'USD',reporting_amount:(rate/100).toFixed(2)});
const entries=[i,2*i,1].map((v,j)=>pay('payment'+j,b,dec(v),'2026-12-0'+(j+2)));
for(let active=0;active<=3;active++) {
let r={...empty(),bills:[b],payments:entries.slice(0,active),reversed_payments:entries.slice(active).map(p=>({...p,voided_at:fixed}))};
const m=model(r),total=report(m).totals[0],sum=m.settlements.reduce((n,s)=>n+s.units,0n)+m.liabilities.reduce((n,s)=>n+s.units,0n);
assert.equal(total.paid+total.unpaid,BigInt(amount));
assert.equal(sum,BigInt(cc==='USD'?amount:rate));n++;
}}
console.log('Passed synthetic invoice-conservation cases:',n);
}
{
const rows={...empty(),income:[{id:'i',title:'Sales',party:'Buyer',currency:'USD',amount:'35.00',value_date:date12,creator:'owner',voided_by:'reviewer',created_at:'2026-12-01T09:00:00Z',voided_at:'2026-12-03T10:00:00Z',void_reason:'Duplicate'}]};
const m=model(rows);assert.equal(m.income.length,0);let details;
Object.assign(ctx,{dlg:{open:false},modal:(_,msg)=>details=msg,notify:assert.fail});
handlers.get('click')({target:{closest:()=>({dataset:{biz:'view',value:'income/i'}})}});
assert.match(details,/Duplicate.*Voided on/);assert.match(details,/Recorded by[\s\S]*owner[\s\S]*Voided by[\s\S]*reviewer/);
assert.doesNotMatch(details,/Reversed by|Reversed on/);log('Voided income detail',details.replace(/<[^>]+>/g,' ').replace(/ +/g,' ').trim());
}

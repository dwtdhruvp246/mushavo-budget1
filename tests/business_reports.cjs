'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const read=name=>fs.readFileSync(path.join(__dirname,'../dist',name+'.js'),'utf8');
const today='2026-12-31',period={from:'2026-12-01',to:today};
class Clock extends Date {
  constructor(...args){super(...(args.length?args:[Clock.now()]));}
  static now(){return Date.parse(today+'T10:00:00Z');}
}
const bill=(id,due_date,amount,extra={})=>({id,name:id,due_date,amount,currency:'USD',recurrence:'Once-off',...extra});
const sale=(id,value_date,amount,extra={})=>({id,title:id,value_date,amount,currency:'USD',source:'Cash',party:'Buyer',...extra});
const account=(id,name,opening,balance,extra={})=>({id,name,opening,balance,opening_date:'2026-01-01',currency:'USD',...extra});
const entry=(id,account_id,value_date,kind,amount,extra={})=>({id,account_id,value_date,kind,amount,source_id:id,label:id,currency:'USD',...extra});
const rows={
  bills:[bill('Taxi','2026-11-28','100.00',{category:'Travel',business_tag:'Deliveries'}),
    bill('Paper','2026-12-01','100.00',{category:'Supplies',supplier:'Stationery'}),
    bill('Ink','2026-10-31','6.03',{supplier:'Stationery'}),bill('Stamps','2026-10-01','8.09',{supplier:'Stationery'}),
    bill('Labels',today,'4.07',{supplier:'Stationery'})],
  requests:[{id:'fare',record_type:'Employee claim',status:'Approved',creator:'employee',claimant_name:'Mercy',bill_id:'Taxi',
    amount:'100.00',currency:'USD',value_date:'2026-11-28',title:'Fare'}],
  payments:[{id:'refund',bill_id:'Taxi',paid_date:'2026-12-26',due_date:'2026-11-28',amount:'30.00',method:'Cash'},
    {id:'part',bill_id:'Paper',paid_date:'2026-12-20',due_date:'2026-12-01',amount:'10.00',method:'Card'}],
  reversed_payments:[{id:'reversed',bill_id:'Paper',paid_date:'2026-12-18',due_date:'2026-12-01',amount:'9.00',method:'Card',voided_at:today}],
  income:[sale('Earlier sale','2026-11-28','80.20'),sale('Desk sale','2026-12-06','24.05',{title:'=SUM(2,3) "counter" <mock>',category:'Sales'}),
    sale('Foreign sale','2026-12-05','3.123',{currency:'KWD',reporting_currency:'USD',reporting_amount:'12.34'}),
    sale('Cancelled receipt','2026-12-01','700.00',{voided_at:today})],
  budgets:[{currency:'USD',month:'2026-11-01',amount:'250.00'}],
  cashbook:{checks:[],accounts:[account('bank','Reserve','350.00','452.75',{department:'Office'}),
    account('till','Till','100.00','90.00',{department:'Front desk'}),
    account('wallet','Wallet','9.002','12.125',{currency:'KWD'}),account('old','Till','0.00','0.00',{archived:true})],
    entries:[entry('Earlier sale','bank','2026-11-28','income','80.20'),entry('Capital','bank','2026-11-29','contribution','40.00'),
      entry('Draw','bank','2026-11-30','drawing','-10.00'),
      entry('Desk sale','bank','2026-12-06','income','24.05'),entry('Foreign sale','wallet','2026-12-05','income','3.123',{currency:'KWD'}),
      entry('to-till','bank','2026-12-09','transfer','-20.00',{transfer_id:'move'}),entry('from-bank','till','2026-12-09','transfer','20.00',{transfer_id:'move'}),
      entry('fee','bank','2026-12-09','fee','-1.50',{transfer_id:'move'}),entry('void-fee','bank','2026-12-10','fee','-90.00',{reversed_at:today}),
      entry('Cancelled receipt','bank','2026-12-01','income','700.00',{reversed_at:today}),
      entry('part','bank','2026-12-20','payment','-10.00'),entry('refund','till','2026-12-26','payment','-30.00'),
      entry('reversed','bank','2026-12-18','payment','-9.00',{reversed_at:today})]}
};
const w={id:'w',kind:'Business',name:'<Fictional shop>',owner_id:'owner',paid_through:'2099-01-01',business_setup_complete:true,
  currency:'USD',additional_currencies:['KWD'],business_preferences:{timezone:'Africa/Harare',period_start:25}};
const scope={w,role:'Owner',businessBook:rows};
const listeners=new Map(),forms=new Map(),messages=[],calls=[],printed=[],downloads=[];
const escape=value=>String(value??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
let currentRole='Owner',blob,section;
const ctx=vm.createContext({
  data:scope,session:{user:{id:'owner'}},navigator:{language:'en-GB'},Intl,Date:Clock,URLSearchParams,location:{search:'?tab=Reports'},
  safe:escape,displayText:escape,hidden:()=>'',workspaceUrl:String,pageForms:forms,drawWorkspace:()=>{},
  Blob,URL:{createObjectURL:b=>{blob=b;return 'blob:test';},revokeObjectURL:()=>{}},setTimeout:f=>f(),
  document:{addEventListener:(k,h)=>listeners.set(k,h),body:{appendChild:el=>{section=el;}},
    createElement:()=>({click:()=>downloads.push(blob),remove:()=>{section=null;}})},
  window:{print:()=>printed.push(section?.innerHTML)},notify:message=>messages.push(message),
  rpc:async(name,args)=>{calls.push({name,args});return currentRole;}
});
const run=source=>vm.runInContext(source,ctx);
for(const n of ['currency-data','currency-core','exchange'])run(read(n));
run('const money=formattedAmount;');
const app=read('app');
run(app.slice(app.indexOf('function datesFor'),app.indexOf('function groupRows')));
run(read('business-ledger').replace('return {resources,read,render,','return {resources,read,render,reportData,reportCSV,reportPrint,'));
const ledger=run('businessLedger');
const click=biz=>listeners.get('click')({target:{closest:()=>({dataset:{biz,value:'Reports'}})}});
const render=async selection=>{
  await forms.get('biz-filter')('',{screen:'Reports',...selection});
  return ledger.render('Reports');
};
async function test(){
  const single={from:'2026-12-26',to:'2026-12-26'};
  const html=await render(single);
  assert.match(html,/Taxi/);
  assert.doesNotMatch(html,/41\.50|116\.59/,'A one-day list must not retain all-time report totals');
  assert.match(html,/name="account"/);
  assert.match(html,/name="department"/);
  const model=ledger.model(rows,today,w.currency);
  const report=selection=>ledger.reportData(model,selection);
  const totals=(view,code='USD')=>{
    const {income,paid,net,unpaid,count}=view.totals.find(r=>r.currency===code);
    return [income,paid,net,unpaid,count];
  };
  assert.deepEqual(totals(report(single)),[0n,3000n,-3000n,0n,1]);
  // The December cash payment is still in the budget that began on 25 November.
  assert.equal(model.budgets[0].paid,4150n);
  assert.equal(model.budgets[0].committed,16000n);
  assert.equal(model.budgets[0].available,4850n);
  // The transfer changes both statements, only the fee affects operating cash flow.
  const december=report(period);
  assert.deepEqual(totals(december),[2405n,4150n,-1745n,9407n,3]);
  assert.deepEqual(totals(december,'KWD'),[3123n,0n,3123n,0n,0]);
  const statement=id=>{
    const {opening,incoming,outgoing,closing}=december.statements.find(r=>r.id===id);
    assert.equal(opening+incoming-outgoing,closing);
    return [opening,incoming,outgoing,closing];
  };
  assert.deepEqual(statement('bank'),[46020n,2405n,3150n,45275n]);
  assert.deepEqual(statement('till'),[10000n,2000n,3000n,9000n]);
  assert.deepEqual(statement('wallet'),[9002n,3123n,0n,12125n]);
  // The archived Till and active Till have the same display name.
  assert.equal(report({...period,account:'old'}).rows.length,0);
  assert.deepEqual(totals(report({...period,account:'till'})),[0n,3000n,-3000n,0n,1]);
  assert.deepEqual(totals(report({...period,department:'Office'})),[2405n,1150n,1255n,0n,2]);
  for(const filter of [{category:'Travel'},{tag:'Deliveries'},{search:'mercy'}]){
    const subset=report({...period,...filter});
    assert.deepEqual(totals(subset),[0n,3000n,-3000n,0n,1]);
    assert.equal(subset.statements.length,0,'A category or search subset is not a complete account statement');
  }
  const aging=report({}).aging;
  const buckets=party=>{
    const {current,days1_30,days31_60,days61_90,days91,total}=aging.find(r=>r.party===party);
    return [current,days1_30,days31_60,days61_90,days91,total];
  };
  assert.deepEqual(buckets('Stationery'),[407n,9000n,0n,603n,809n,10819n]);
  assert.deepEqual(buckets('Mercy'),[0n,0n,7000n,0n,0n,7000n]);
  // Age and settlement are separate facts. The payment date and the timestamp
  // of the invoice entry must not decide whether its remaining amount is late.
  const due='2026-12-20';
  const payment=(reference,bill_id,amount,paid_date=due,due_date=due)=>
    ({id:reference,reference,bill_id,amount,paid_date,due_date,method:'Cash'});
  const example={
    bills:[bill('Toner',due,'400.00',{supplier:'Ink Shop',created_at:today}),
      bill('Fare','2026-12-24','60.00'),bill('Printer paper',due,'1200.00',{supplier:'Paper Shop',business_reference:'INV-921'}),
      bill('Not late',today,'100.00',{supplier:'Other supplier',business_reference:'=FORMULA()'})],
    payments:[payment('Ink-1','Toner','125.00',today),payment('P1','Printer paper','500.00'),
      payment('P2','Printer paper','700.00',today),payment('Other','Not late','15.00',today,today)],
    requests:[{id:'travel',title:'Travel',record_type:'Employee claim',creator:'employee',claimant_name:'Mercy',status:'Approved',bill_id:'Fare',value_date:'2026-12-24',amount:'60.00',currency:'USD'}],
    income:[],budgets:[]
  };
  scope.businessBook=example;
  const current=ledger.model(example,today,w.currency);
  const selection=f=>ledger.reportData(current,f);
  const overdue=selection({status:'Overdue'});
  assert.deepEqual(totals(overdue),[0n,0n,0n,33500n,0]);
  assert.deepEqual(Object.fromEntries(overdue.aging.map(g=>[g.party,g.days1_30])),{'Ink Shop':27500n,Mercy:6000n});
  assert.deepEqual(totals(selection({status:'Partial'})),[0n,0n,0n,36000n,0]);
  assert.deepEqual(totals(selection({})),[0n,134000n,-134000n,42000n,4]);
  for(const output of [await render({status:'Overdue'}),ledger.reportPrint(overdue),ledger.reportCSV(overdue)]) {
    assert.match(output,/335\.00/);assert.match(output,/275\.00/);assert.match(output,/60\.00/);
    assert.doesNotMatch(output,/Not late/);
  }
  for(const screen of ['Bills & Recurring','Activity & Transactions','Requests & Approvals']) {
    await forms.get('biz-filter')('',{screen,businessStatus:'Overdue'});
    const result=ledger.render(screen);
    assert.match(result,/<option selected>Overdue<\/option>/);
    assert.match(result,screen==='Activity & Transactions'?/2 records<\/p>/:/1 record<\/p>/);
    if(screen!=='Requests & Approvals')assert.match(result,/Toner/);
    if(screen!=='Bills & Recurring')assert.match(result,/Travel[\s\S]*Approved[\s\S]*Overdue/);
  }
  const byInvoice=selection({search:' inv-921 '});
  assert.deepEqual(totals(byInvoice),[0n,120000n,-120000n,0n,2]);
  assert.deepEqual(totals(selection({search:'P2'})),[0n,70000n,-70000n,0n,1]);
  assert.deepEqual(totals(selection({search:'INV-921',from:today})),[0n,70000n,-70000n,0n,1]);
  for(const output of [await render({search:'inv-921'}),ledger.reportPrint(byInvoice),ledger.reportCSV(byInvoice)]) {
    for(const ref of ['INV-921','P1','P2'])assert.ok(output.includes(ref));
    assert.doesNotMatch(output,/Toner|Not late/);
  }
  assert.match(ledger.reportCSV(selection({})),/"'=FORMULA\(\)"/,'Invoice references are user-entered CSV fields');
  const rent={income:[],requests:[],budgets:[],bills:[bill('Rent','2026-11-20','40.00',{recurrence:'Monthly'})],
    payments:[payment('Rent-1','Rent','25.00')]};
  scope.businessBook=rent;
  const recurring=ledger.model(rent,today,w.currency);
  assert.deepEqual(totals(ledger.reportData(recurring,{status:'Overdue'})),[0n,0n,0n,5500n,0]);
  assert.deepEqual(totals(ledger.reportData(recurring,{status:'Partial'})),[0n,0n,0n,1500n,0]);
  assert.match(ledger.render('Activity & Transactions'),/1 record<\/p>[\s\S]*Rent[\s\S]*Recurring[\s\S]*Partial[\s\S]*Overdue/);
  scope.businessBook=rows;
  await forms.get('biz-filter')('',{screen:'Requests & Approvals',businessStatus:'Partial'});
  assert.match(ledger.render('Requests & Approvals'),/1 record<\/p>[\s\S]*Fare[\s\S]*Approved[\s\S]*Partial[\s\S]*Overdue/);
  const selected={...period,currency:'USD',account:'bank'};
  const view=report(selected),csv=ledger.reportCSV(view),print=ledger.reportPrint(view);
  for(const out of [csv,print]){
    assert.match(out,/24\.05/);
    assert.match(out,/452\.75/);
    assert.doesNotMatch(out,/Cancelled receipt|Earlier sale|Foreign sale|Taxi|KWD|Mercy/);
  }
  assert.match(csv,/"'=SUM\(2,3\) ""counter""/);
  assert.doesNotMatch(print,/<mock>|<Fictional shop>/);
  assert.match(print,/&lt;mock&gt;/);
  await render(selected);
  await click('report-csv');await click('report-print');
  assert.equal(downloads.length,1,messages.join(' '));
  assert.equal((await downloads[0].text()).trim(),csv.trim());
  assert.deepEqual(printed,[print]);
  assert.deepEqual(calls.map(r=>[r.name,r.args.w]),[['member_role','w'],['member_role','w']]);
  // Roles can change while a report is open. Recheck before exporting.
  currentRole='Member';
  await click('report-csv');await click('report-print');
  assert.equal(downloads.length,1);assert.equal(printed.length,1);
  scope.w={...w,owner_id:'other'};
  for(const role of ['Member','Viewer']) {
    scope.role=role;
    scope.businessBook={...rows,read_role:role,cashbook:null};
    const privateView=await render({});
    assert.doesNotMatch(privateView,/data-biz="report-(print|csv)"|Reserve|Wallet|Front desk|name="account"/);
    await click('report-csv');await click('report-print');
    assert.equal(downloads.length,1);assert.equal(printed.length,1);
  }
  console.log('Business report filters, balances, ageing, export parity and privacy passed.');
}
test().catch(error=>{console.error(error);process.exitCode=1;});

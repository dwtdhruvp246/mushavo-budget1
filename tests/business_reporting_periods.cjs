// Audit 10–24, 36, 38–40, 51–52, 58–60, 79–80, 83–84, 90–92, 97, 113, 119.
// Offline fictional companies. Test the shipped screen handlers and the actual
// exported bytes, with no server, external exchange rates or writes.
'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const source=name=>fs.readFileSync(__dirname+'/../dist/'+name+'.js','utf8');
const sale=(id,value_date,amount,extra={})=>({id,title:id,value_date,amount,currency:'USD',source:'Cash',...extra});
const bill=(id,due_date,amount,extra={})=>({id,name:id,due_date,amount,currency:'USD',supplier:'Supplier',recurrence:'Once-off',...extra});
const payment=(id,b,paid_date,amount,extra={})=>({id,bill_id:b.id,due_date:b.due_date,paid_date,created_at:paid_date,
  amount,reference:id,method:'Cash',...extra});
const budget=(month,business_period_start,business_period_end,amount='100.00',currency='USD')=>({
  id:month+currency,month:month+'-01',currency,amount,business_period_start,business_period_end
});
const escape=v=>String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
function fixture(rows,preferences={},date='2026-12-23T10:00:00Z') {
  let instant=Date.parse(date),blob,sheet,csv,print;
  class Clock extends Date {
    constructor(...args){super(...(args.length?args:[instant]));}
    static now(){return instant;}
  }
  const w={id:'first',name:'Fictional company',kind:'Business',owner_id:'owner',currency:'USD',additional_currencies:['KWD','JPY'],
    paid_through:'2099-12-31',business_setup_complete:true,business_preferences:{timezone:'Africa/Harare',year_start:1,period_start:1,...preferences}};
  const book={bills:[],payments:[],income:[],requests:[],budgets:[],...rows};
  const data={w,role:'Owner',businessBook:book};
  const pageForms=new Map(),events=new Map(),errors=[];
  const context=vm.createContext({data,session:{user:{id:'owner'}},Date:Clock,Intl,URLSearchParams,
    navigator:{language:'en-GB'},location:{search:''},hidden:()=>'',safe:escape,displayText:escape,workspaceUrl:String,
    pageForms,drawWorkspace(){},Blob,setTimeout:f=>f(),notify:text=>errors.push(text),
    URL:{createObjectURL:x=>{blob=x;return 'blob:local';},revokeObjectURL(){}},
    document:{addEventListener:(k,fn)=>events.set(k,fn),body:{appendChild:x=>{sheet=x;}},
      createElement:()=>({click:()=>{csv=blob;},remove:()=>{sheet=null;}})},
    mobileTransport:{shareReport:async(day,body)=>{csv=new Blob([body]);},printReport:async()=>{print=sheet.innerHTML;}},
    window:{print:()=>{print=sheet.innerHTML;}},
    rpc:async(name,args)=>{assert.equal(name,'member_role');assert.equal(args.w,data.w.id);return data.role;}});
  const run=text=>vm.runInContext(text,context);
  for(const script of ['currency-data','currency-core','exchange'])run(source(script));
  run('const money=formattedAmount;');
  const app=source('app');
  run(app.slice(app.indexOf('function datesFor'),app.indexOf('function groupRows')));
  run(source('business-ledger').replace('return {resources,read,render,',
    'return {resources,read,render,snapshot,reportData,'));
  const api=run('businessLedger');
  const click=(biz,value='Reports')=>events.get('click')({target:{closest:()=>({dataset:{biz,value}})}});
  const screen=(name,focus='')=>{
    context.location.search='?tab='+encodeURIComponent(name)+'&focus='+focus;
    return api.render(name);
  };
  async function exportView() {
    csv=print=undefined;
    await click('report-csv');
    await click('report-print');
    assert.deepEqual(errors,[],'Unexpected error from the export handler');
    assert.ok(csv && print,'Both exports must be available to an authorised finance user');
    return [await csv.text(),print];
  }
  return {data,w,clock:stamp=>{instant=Date.parse(stamp);},api,pageForms,context,screen,click,exportView};
}
const income=[sale('Old receipt','2025-12-31','125'),sale('Last day','2026-06-30','75'),
  sale('First day','2026-07-01','200'),sale('Current receipt','2026-12-22','150'),
  sale('Cancelled sale','2026-12-01','999',{voided_at:'2026-12-02'})];
const report=(f,selection={})=>f.api.reportData(f.api.snapshot(),selection);
const totals=(d,cc='USD')=>d.totals.find(r=>r.currency===cc);
const select=(f,screen,period,values={})=>f.pageForms.get('biz-filter')('',{screen,period,...values});
function checkRange(d,from,to) {
  assert.deepEqual([d.filters.from,d.filters.to],[from,to],'Selected period is inclusive and company-local');
}
function checkCsvTiming(csv,due,forecast) {
  // The synthetic descriptions contain no quotes or line breaks.
  const lines=csv.split(/\r?\n/).map(line=>line.slice(1,-1).split('","'));
  const company=lines.find(row=>row[0]==='Company totals'&&row[12]==='USD');
  assert.ok(company,'Missing USD totals in the exported file');
  assert.equal(company[lines[0].indexOf('Due through today')],due);
  assert.equal(company[lines[0].indexOf('Forecast unpaid')],forecast);
}
async function years() {
  for(const [year_start,from,previousStart,previousEnd,ytd,prior] of [
    [1,'2026-01-01','2025-01-01','2025-12-31',42500n,12500n],
    ['7','2026-07-01','2025-07-01','2026-06-30',35000n,20000n]
  ]) {
    const f=fixture({income},{year_start,period_start:25});
    const view=report(f,{period:'ytd'});
    checkRange(view,from,'2026-12-23');
    assert.equal(totals(view).income,ytd);
    const priorYear=report(f,{period:'prior'});
    checkRange(priorYear,previousStart,previousEnd);
    assert.equal(totals(priorYear).income,prior);
    const fullYear=report(f,{period:'year'});
    checkRange(fullYear,from,year_start===1?'2026-12-31':'2027-06-30');
    assert.equal(totals(fullYear).income,ytd);
    assert.equal(totals(report(f,{period:'all'})).income,55000n);
    await select(f,'Overview','ytd');
    const overview=f.screen('Overview');
    assert.ok(overview.includes((Number(ytd)/100).toFixed(2)),'Overview ignored the configured financial year');
    const screen=f.screen('Reports');
    for(const output of [screen,...await f.exportView()]) {
      assert.ok(output.includes((Number(ytd)/100).toFixed(2)),'Report and both exports must use the Overview period');
      assert.ok(output.includes(from)&&output.includes('2026-12-23'),'Include both period dates in each report');
      assert.match(output,/First day/);assert.match(output,/Current receipt/);
      assert.doesNotMatch(output,/Old receipt|Cancelled sale/);
      if(year_start==='7')assert.doesNotMatch(output,/Last day/);
      else assert.match(output,/Last day/);
    }
    await select(f,'Reports','prior');
    assert.ok(f.screen('Overview').includes((Number(prior)/100).toFixed(2)),'Reports must also update Overview');
    for(const output of await f.exportView()) {
      assert.match(output,/Old receipt/);
      assert.doesNotMatch(output,/Current receipt|First day/);
    }
    await select(f,'Reports','custom',{from:'2026-06-30',to:'2026-07-01'});
    for(const output of await f.exportView()) {
      assert.match(output,/275\.00/);assert.match(output,/Last day/);assert.match(output,/First day/);
      assert.doesNotMatch(output,/Old receipt|Current receipt/);
    }
    for(const invalid of [{},{from:'2026-12-02',to:'2026-12-01'},{from:'2026-02-29'}])
      await assert.rejects(select(f,'Reports','custom',invalid));
    assert.match(f.screen('Overview'),/275\.00/,'Invalid dates must leave the applied period intact');
    await f.click('reset','Reports');
    assert.match(f.screen('Overview'),/550\.00/,'Reset should restore the default period across both screens');
  }
  // One UTC instant spans two local financial years.
  const f=fixture({income:income.slice(0,3)},{year_start:7,period_start:25},'2026-06-30T21:59:59Z');
  checkRange(report(f,{period:'ytd'}),'2025-07-01','2026-06-30');
  f.clock('2026-06-30T22:00:00Z');
  checkRange(report(f,{period:'ytd'}),'2026-07-01','2026-07-01');
  assert.equal(totals(report(f,{period:'ytd'})).income,20000n);
  f.w.business_preferences.timezone='America/Los_Angeles';
  checkRange(report(f,{period:'ytd'}),'2025-07-01','2026-06-30');
}
async function isolation() {
  const f=fixture({income},{year_start:7});
  await select(f,'Overview','ytd');
  // The same user can have different selections in two companies.
  f.w.id='second';
  assert.match(f.screen('Reports'),/550\.00/);
  await select(f,'Reports','prior');
  assert.match(f.screen('Overview'),/200\.00/);
  f.w.id='first';
  assert.match(f.screen('Overview'),/350\.00/);
  // A new finance user starts with their own period. A member cannot export totals.
  f.context.session.user.id='reviewer';
  f.data.role='Reviewer';
  assert.match(f.screen('Overview'),/550\.00/);
  await select(f,'Reports','ytd');
  for(const output of await f.exportView())assert.match(output,/350\.00/);
  f.data.role='Member';
  assert.doesNotMatch(f.screen('Reports'),/350\.00|data-biz="report-(csv|print)"/);
}
function pinned() {
  // The company switched from day 1 to day 25 after November was saved.
  const budgets=[budget('2026-11','2026-11-01','2026-11-30'),budget('2026-12','2026-12-01','2027-01-24'),
    budget('2027-01','2027-01-25','2027-02-24')];
  const invoices=[bill('November','2026-11-30','90'),bill('December','2026-12-01','45'),bill('January','2027-01-25','95')];
  const f=fixture({budgets,bills:invoices},{period_start:25});
  const active=report(f,{period:'current'});
  checkRange(active,'2026-12-01','2027-01-24');
  checkRange(report(f,{period:'previous'}),'2026-11-01','2026-11-30');
  assert.equal(totals(active).unpaid,4500n);
  assert.deepEqual(Array.from(f.api.snapshot().budgets,b=>[b.current,b.warn]),[[false,true],[true,false],[false,true]]);
  const count=()=>f.screen('Overview').match(/Budget warnings<\/span><strong>([^<]*)/)[1];
  assert.equal(count(),'0','Overview must match the bell, excluding old and future warnings');
  assert.doesNotMatch(f.screen('Budgets','warnings'),/class="biz-row"/);
  f.clock('2027-01-24T21:59:59Z');
  checkRange(report(f,{period:'current'}),'2026-12-01','2027-01-24');
  f.clock('2027-01-24T22:00:00Z');
  checkRange(report(f,{period:'current'}),'2027-01-25','2027-02-24');
  checkRange(report(f,{period:'previous'}),'2026-12-01','2027-01-24');
  assert.equal(count(),'1');
  assert.match(f.screen('Budgets','warnings'),/5\.00 available/);
  const noBudget=fixture({}, {period_start:25},'2028-02-29T09:00:00Z');
  checkRange(report(noBudget,{period:'current'}),'2028-02-25','2028-03-24');
  checkRange(report(noBudget,{period:'previous'}),'2028-01-25','2028-02-24');
}
async function forecast() {
  // As of 23 December, 25 January falls outside a rolling 30-day window.
  const bills=[bill('Cleaning','2027-01-25','80.00',{recurrence:'Monthly',business_repeat_through:'2027-02-25'}),
    bill('Stationery','2027-01-25','20.00'),bill('Stopped','2026-12-10','9.00',{recurrence:'Monthly',business_repeat_through:'2026-12-10'}),
    bill('Paused','2027-01-03','8.00',{recurrence:'Monthly',paused:true})];
  const f=fixture({bills,budgets:[budget('2027-01','2027-01-01','2027-01-31','200')]},{year_start:7});
  const january={from:'2027-01-01',to:'2027-01-31'};
  const jan=report(f,january),t=totals(jan);
  assert.deepEqual([t.unpaid,t.forecast,t.outstanding,t.paid,t.net],[10000n,10000n,0n,0n,0n]);
  assert.equal(t.unpaid,f.api.snapshot().budgets[0].committed);
  assert.equal(jan.rows.length,2);
  assert.ok(jan.rows.every(row=>row.projected===true));
  assert.deepEqual(Array.from(jan.rows,r=>r.date),['2027-01-25','2027-01-25']);
  assert.equal(totals(report(f,{...january,search:'Cleaning'})).unpaid,8000n);
  assert.equal(report(f,{...january,to:'2027-01-24'}).rows.length,0);
  const throughMarch=report(f,{...january,to:'2027-03-31'});
  assert.equal(totals(throughMarch).forecast,18000n,'End dates include the last scheduled occurrence only');
  assert.equal(totals(report(f,{to:january.to})).forecast,10000n,'An end date alone must extend recurring forecasts');
  assert.equal(totals(report(f,{period:'ytd'})).forecast,0n);
  assert.equal(totals(report(f,{period:'year'})).forecast,18000n);
  const all=totals(report(f,{period:'all'}));
  assert.deepEqual([all.outstanding,all.forecast,all.unpaid],[900n,2000n,2900n],'A period forecast leaked into the rolling list');
  await select(f,'Reports','custom',january);
  const [csv,print]=await f.exportView();
  checkCsvTiming(csv,'0.00','100.00');
  assert.match(csv,/"Budget comparison".*"200.00","0.00","100.00","100.00"/);
  assert.match(print,/Budget comparison/);
  for(const output of [f.screen('Reports'),csv,print]) {
    assert.match(output,/100\.00/);assert.match(output,/Cleaning/);assert.match(output,/Stationery/);
    assert.match(output,/forecast|projected/i);assert.doesNotMatch(output,/Paused|Stopped/);
  }
  let detail;
  Object.assign(f.context,{dlg:{open:false},modal:(_,html)=>{detail=html;}});
  await f.click('view',jan.rows.find(row=>row.title==='Cleaning').key);
  assert.match(detail,/25 Jan 2027/,'A recurring forecast beyond 30 days must still open its details');
  assert.match(detail,/80\.00/);
}
async function preservedForecast() {
  const f=fixture({income,bills:[bill('Delivery','2027-01-25','80.00',{recurrence:'Monthly'})]});
  await select(f,'Reports','custom',{from:'2027-01-01',to:'2027-01-31',businessStatus:'Forecast'});
  assert.match(f.screen('Reports'),/80\.00/);
  await select(f,'Overview','ytd');
  const html=f.screen('Reports');
  assert.match(html,/name="businessStatus"[^<]*(?:<option[^>]*>[^<]*<\/option>)*<option selected>Forecast/);
  assert.match(html,/No matching income/);
  await assert.rejects(select(f,'Reports','custom',{to:'9999-12-31'}),/shorter period/);
  assert.match(f.screen('Overview'),/425\.00/);
  const remote=report(f,{from:'3027-01-01',to:'3027-01-31'});
  assert.equal(remote.rows.length,1);
  assert.equal(remote.choices.filter(row=>row.projected).length,1,'Avoid building every intermediate year');
}
async function settlements() {
  const expense=bill('Delivery','2026-11-30','100.00');
  const f=fixture({bills:[expense,bill('Today','2026-12-23','20.00'),bill('Tomorrow','2026-12-24','30.00')],
    payments:[payment('ReceiptA',expense,'2026-12-01','40.00')],
    reversed_payments:[payment('ReceiptB',expense,'2026-12-10','60.00',{voided_at:'2026-12-11'})],
    budgets:[budget('2026-11','2026-11-01','2026-11-30'),budget('2026-12','2026-12-01','2026-12-31')],
    cashbook:{checks:[],accounts:[{id:'bank',name:'Bank',opening:'200.00',balance:'160.00',currency:'USD',opening_date:'2026-11-01'}],
      entries:[{id:'one',kind:'payment',source_id:'ReceiptA',account_id:'bank',amount:'-40.00',value_date:'2026-12-01'},
        {id:'two',kind:'payment',source_id:'ReceiptB',account_id:'bank',amount:'-60.00',value_date:'2026-12-10',reversed_at:'2026-12-11'}]}});
  const [nov,dec]=f.api.snapshot().budgets;
  assert.deepEqual([nov.paid,nov.committed,nov.available,dec.paid,dec.committed],[4000n,6000n,0n,0n,5000n]);
  const previous=report(f,{period:'previous'});
  assert.equal(previous.budgetComparison[0].duePaid,4000n);
  assert.equal(report(f,{period:'previous',category:'Other'}).budgetComparison.length,0);
  assert.equal(report(f,{period:'previous',account:'bank'}).budgetComparison.length,0);
  assert.equal(report(f,{from:'2026-11-02',to:'2026-11-30'}).budgetComparison.length,0);
  const prior=totals(previous);
  assert.deepEqual([prior.paid,prior.outstanding,prior.forecast],[0n,6000n,0n]);
  const period=report(f,{period:'current'}),t=totals(period);
  assert.deepEqual([t.paid,t.net,t.unpaid,t.outstanding,t.forecast],[4000n,-4000n,5000n,2000n,3000n]);
  const [bank]=period.statements;
  assert.deepEqual([bank.opening,bank.outgoing,bank.closing],[20000n,4000n,16000n]);
  await select(f,'Reports','current');
  const [csv,print]=await f.exportView();
  checkCsvTiming(csv,'20.00','30.00');
  for(const output of [csv,print]) {
    assert.match(output,/160\.00/);assert.match(output,/ReceiptA/);assert.doesNotMatch(output,/ReceiptB/);
  }
}
async function currencies() {
  const f=fixture({income:[sale('Foreign receipt','2026-12-01','3.123',{currency:'KWD',reporting_currency:'USD',reporting_amount:'12.00'}),
    sale('Domestic receipt','2026-12-02','13.45')],bills:[bill('Foreign invoice','2026-12-31','501',
      {currency:'JPY',reporting_currency:'USD',reporting_amount:'4.00'})]});
  const d=report(f,{period:'current'});
  assert.equal(totals(d,'KWD').income,3123n);
  assert.equal(totals(d,'JPY').forecast,501n);
  assert.equal(totals(d).income,1345n);
  assert.equal(d.reporting.income,2545n);
  assert.equal(d.reporting.forecast,400n);
  await select(f,'Reports','current',{currency:'KWD'});
  assert.match(f.screen('Overview'),/25\.45/,'Currency filters must remain local to Reports');
  for(const output of [f.screen('Reports').split('</details>').at(-1),...await f.exportView()]) {
    assert.match(output,/KWD/);assert.match(output,/3\.123/);assert.doesNotMatch(output,/Domestic receipt|Foreign invoice/);
  }
}
(async()=>{
  await years();
  await isolation();
  pinned();
  await forecast();
  await preservedForecast();
  await settlements();
  await currencies();
  console.log('Business financial years, local dates, pinned periods, current warnings, forecast, cash statements and original-currency exports passed.');
})().catch(error=>{console.error(error);process.exitCode=1;});

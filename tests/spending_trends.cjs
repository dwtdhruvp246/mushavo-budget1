'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const read=name=>fs.readFileSync(path.join(__dirname,'../dist',name+'.js'),'utf8');
const escape=value=>String(value??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
class Clock extends Date {
  constructor(...args){super(...(args.length?args:[Clock.now()]));}
  static now(){return Date.parse('2026-12-21T10:00:00Z');}
}
const forms=new Map();
const ctx=vm.createContext({Intl,Date:Clock,navigator:{language:'en-GB'},safe:escape,displayText:escape,
  session:{user:{id:'staff'}},pageForms:forms,document:{addEventListener(){}},drawWorkspace(){},
  location:{search:'?tab=Reports'},URLSearchParams,hidden:()=>''});
const run=code=>vm.runInContext(code,ctx);
for(const file of ['currency-data','currency-core','exchange','spending-trends'])run(read(file));
run('const money=formattedAmount;');
const trends=run('spendingTrends');
const plain=html=>html.replaceAll('\u00a0',' ');
const bars=html=>[...html.matchAll(/data-trend-month="([^"]+)"[^>]*>.*?<b>([^<]+)<\/b>/g)].map(m=>[m[1],m[2]]);
const payment=(bill_id,paid_date,amount,extra={})=>({bill_id,paid_date,amount,due_date:'2025-01-01',...extra});
const scope={w:{id:'home',kind:'Personal'},bills:[
  {id:'subscription',currency:'USD',paused:true},{id:'food',currency:'USD',purchase:true},
  {id:'rent',currency:'KWD'},{id:'tickets',currency:'JPY'},
  {id:'other',currency:'USD',workspace_id:'another'}
],payments:[
  payment('subscription','2025-06-30','600.00'),payment('subscription','2025-07-01','1.00'),
  payment('subscription','2025-11-21','20.00'),payment('food','2025-11-22','10.00'),
  payment('food','2025-12-02','0.10'),payment('food','2025-12-03','0.20'),
  payment('subscription','2025-12-21','9.70'),payment('food','2025-12-22','90.00'),
  payment('food','2025-12-21','66.00',{voided_at:'2025-12-21'}),
  payment('food','2025-12-21','77.00',{reversed_at:'2025-12-21'}),
  payment('other','2025-12-21','88.00'),payment('missing','2025-12-21','99.00'),
  payment('food','2025-12-20','111.00',{bills:{workspace_id:'another'}}),
  payment('rent','2025-12-10','0.123'),payment('rent','2025-12-11','0.003'),
  payment('tickets','2025-12-11','1200')
],movements:[{value_date:'2025-12-01',amount:'-17.00',currency:'USD'}]};
const render=(month='2025-12',code='USD',day='2025-12-21')=>plain(trends.customer(scope,month,code,day));
const report=render();
assert.deepEqual(bars(report),[['2025-07','USD 1.00'],['2025-08','USD 0.00'],['2025-09','USD 0.00'],
  ['2025-10','USD 0.00'],['2025-11','USD 30.00'],['2025-12','USD 10.00']]);
assert.match(report,/1–21 Nov 2025<\/dt><dd>USD 20.00/);
assert.match(report,/USD 10.00 less \(50%\)/);
assert.match(report,/<figcaption>Monthly totals in USD<\/figcaption><ol role="list">/);
assert.doesNotMatch(report,/KWD|JPY|2025-06|NaN|Infinity/);
assert.match(render(undefined,'KWD'),/KWD 0.126 more<\/dd>/,'Do not invent percentage increases against zero');
assert.match(render(undefined,'JPY'),/<b>JPY 1,200<\/b>/);
assert.match(render('2026-01'),/Choose this month or an earlier month/);
assert.match(render('2025-12','USD','2026-01-03'),/USD 70.00 more \(233.3%\)/);
assert.match(render('2026-01','USD','2026-02-01'),/USD 100.00 less \(100%\)/);
// Corrections replace a payment in place, including a move across months.
Object.assign(scope.payments[6],{paid_date:'2025-11-20',amount:'8.00'});
assert.deepEqual(bars(render()).slice(-2),[['2025-11','USD 38.00'],['2025-12','USD 0.30']]);
scope.w.kind='Family';
assert.equal(render(),'','Do not render a revoked family membership');
scope.role='Viewer';
scope.commandPersonal={payments:[payment('food','2025-12-21','900.00')]};
assert.match(render(),/family payments/);
assert.equal(bars(render()).at(-1)[1],'USD 0.30');
scope.payments=[payment('food','2024-02-29','10.00'),payment('food','2024-03-02','10.00'),
  payment('food','2024-03-30','3.00')];
const leap=render('2024-03','USD','2024-03-30');
assert.match(leap,/1–29 Mar 2024<\/dt><dd>USD 10.00/);
assert.match(leap,/No change/);
assert.equal(bars(leap).at(-1)[1],'USD 13.00','The chart includes the full month to date');
scope.payments=[payment('food','2025-12-01','0.00')];
assert.match(render(),/No payments in USD/);
scope.payments=[payment('food','2025-12-01','90071992547409.93'),payment('food','2025-12-02','0.01')];
assert.equal(bars(render()).at(-1)[1],'USD 90,071,992,547,409.94','Keep cents beyond Number.MAX_SAFE_INTEGER');

// Render through the finance gate and real Business filters. Reversals,
// unpaid bills, income and transfer principal must stay out of spending.
const app=read('app');
run(app.slice(app.indexOf('function datesFor'),app.indexOf('function groupRows')));
run(read('business-ledger'));
const ledger=run('businessLedger');
ctx.data={role:'Reviewer',w:{kind:'Business',id:'shop',owner_id:'owner',currency:'USD',paid_through:'2099-01-01'},
  businessBook:{requests:[],budgets:[],income:[{id:'sale',title:'Sale',amount:'99.00',currency:'USD',value_date:'2026-12-10'}],
    bills:[{id:'paper',name:'Paper',amount:'60.00',currency:'USD',recurrence:'Once-off',due_date:'2026-11-30',category:'Office'}],
    payments:[payment('paper','2026-12-10','4.50',{id:'p',due_date:'2026-11-30'})],
    reversed_payments:[payment('paper','2026-12-02','60.00',{id:'r',due_date:'2026-11-30',voided_at:'2026-12-03'})],
    cashbook:{accounts:[{id:'bank',name:'Bank',currency:'USD'},{id:'wallet',name:'Wallet',currency:'KWD'}],
      entries:[{id:'transfer',kind:'transfer',account_id:'bank',amount:'-80.00',value_date:'2026-12-12'},
        {id:'fee',kind:'fee',account_id:'bank',amount:'-0.50',value_date:'2026-12-12'},
        {id:'foreign',kind:'fee',account_id:'wallet',amount:'-0.200',value_date:'2026-12-12'},
        {id:'void',kind:'fee',account_id:'bank',amount:'-5.00',value_date:'2026-12-15',reversed_at:'2026-12-16'}]}}};
async function business() {
  const view=()=>plain(ledger.render('Reports'));
  assert.match(view(),/data-chart-total>USD 5.00/);
  const first=bars(view());
  assert.equal(first.length,12);
  assert.deepEqual(first.filter(([m])=>m==='2026-12'),[['2026-12','KWD 0.200'],['2026-12','USD 5.00']]);
  await forms.get('biz-filter')('',{screen:'Reports',category:'Office',from:'2026-12-10',to:'2026-12-10'});
  assert.deepEqual(bars(view()),[['2026-12','USD 4.50']]);
  assert.match(view(),/data-chart-total>USD 4.50/);
  assert.match(view(),/Include the full previous month/);
  await forms.get('biz-filter')('',{screen:'Reports',currency:'USD',from:'2026-11-01',to:'2026-12-11'});
  assert.deepEqual(bars(view()),[['2026-11','USD 0.00'],['2026-12','USD 4.50']]);
  assert.match(view(),/1–11 Nov 2026/);
  for(const role of ['Member','Viewer']) {
    ctx.data.role=role;
    assert.doesNotMatch(view(),/Spending trends|data-trend-month|data-report-charts/);
  }
  ctx.session.user.id='owner';
  assert.match(view(),/Spending trends/);
  ctx.data.w.suspended=true;
  assert.doesNotMatch(view(),/Spending trends|data-report-charts/);
  console.log('Paid-date spending trends, matched periods, corrections, currencies, filters and report visibility passed.');
}
business().catch(error=>{console.error(error);process.exitCode=1;});

'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const root = { innerHTML: '' };
const dialog = { innerHTML: '', showModal() {} };
let nextId = 0;
const listeners = [];
let download;
let printed;
const storage = { getItem: () => null };
class DownloadURL extends URL {
  static createObjectURL(blob) { download = blob; return 'blob:fixture'; }
  static revokeObjectURL() {}
}
const location = { pathname: '/app.html', search: '', hash: '', origin: 'https://fixture.invalid' };
const document = {
  querySelector: selector => selector === '#app' ? root : selector === '#dialog' ? dialog : {},
  getElementById: () => null,
  addEventListener(type, handler) { if (type === 'click') listeners.push(handler); },
  createElement: () => ({ click() {} })
};
const ctx = vm.createContext({
  URL: DownloadURL, URLSearchParams, Intl, Date, Blob, performance, navigator: {}, location, document,
  crypto: { randomUUID: () => 'fixture-intent-' + (++nextId) },
  localStorage: storage, sessionStorage: storage, setTimeout: () => 0, clearTimeout() {},
  window: { MUSHAVO_CONFIG: {}, print() { printed = root.innerHTML; } }
});
const run = code => vm.runInContext(code, ctx);
for (const file of ['currency-data.js','currency-core.js','currencies.js','public-content.js', 'runtime.js','auth.js','workspace-frame.js','app.js','command-center.js','business-ledger.js', 'public-ui.js', 'cashbook.js', 'exchange.js','payment-history.js','staff.js','shared.js','boot.js']) {
  run(fs.readFileSync('dist/' + file, 'utf8'));
}
const workspace = { id: 'fixture', kind: 'Personal', plan: 'Free', currency: 'USD', owner_id:'owner',
  reports_trial_ends_at:new Date(Date.now()+30*86400000).toISOString() };
const bill = { id: 'interval', workspace_id:'fixture', name: 'Equipment', amount: 10, currency: 'USD', category: 'Other',
  due_date: '2026-06-05', recurrence: 'Every N days', interval_count: 10 };
const fixture = {
  w: workspace, userId:'owner', cashAccess:{allowed:true,reason:'personal'}, spaces: [workspace], bills: [bill], payments: [], tickets: [],
  budgets: [{ month: '2026-06-01', currency: 'USD', amount: 100 }], role: 'Owner'
};
ctx.fixture = fixture;
run("data=fixture; session={user:{id:'owner'},access_token:'fixture-customer',appAccess:{customer:true}}; currency='USD'; month='2026-06'");
function page(tab) {
  location.search = '?tab=' + tab;
  run('drawWorkspace()');
  return root.innerHTML;
}
const format = (amount, currency) => new Intl.NumberFormat('en-ZA', { style: 'currency', currency, currencyDisplay:'code', minimumFractionDigits: currency==='KWD'?3:currency==='JPY'?0:2, maximumFractionDigits:currency==='KWD'?3:currency==='JPY'?0:2 }).format(amount);
function checkBudget(month, currency, limit, paid, committed, available) {
  ctx.companyRows={bills:fixture.bills,requests:[],income:[],budgets:fixture.budgets,
    payments:fixture.payments.map((p,index)=>({id:'payment-'+index,paid_date:p.due_date,...p}))};
  const asOf=month+'-01';
  const result=run("businessLedger.model(companyRows,"+JSON.stringify(asOf)+","+JSON.stringify(currency)+").budgets")
    .find(b=>b.month.slice(0,7)===month && b.currency===currency);
  assert.ok(result, 'The selected budget must exist');
  const actual=[run('minorUnits('+JSON.stringify(result.amount)+','+JSON.stringify(currency)+')'),result.paid,result.committed,result.available];
  assert.deepEqual(actual,[limit,paid,committed,available].map(value=>run('minorUnits('+JSON.stringify(value)+','+JSON.stringify(currency)+')')),
    'Monthly budget includes every dated occurrence and installment in its due period');
}
function checkSummary(tab, currency, values) {
  const html = page(tab);
  for (const [i, label] of ['Due this month', 'Recorded', 'Remaining'].entries()) {
    assert.ok(html.includes(`${label}</div><div class="big">${format(values[i], currency)}</div>`), `${tab} ${label}`);
  }
}
async function click(action, value = '') {
  const button = { dataset: { [action]: value }, hasAttribute: name => name === 'data-' + action };
  for (const listener of listeners) await listener({ target: { closest: selector => selector==='button'?button:null } });
}

function checkLedgerLookups() {
  const saved = {bills:fixture.bills, payments:fixture.payments, accounts:fixture.accounts, movements:fixture.movements};
  let paymentReads = 0, movementReads = 0;
  const ids = Array.from({length:30}, (_,i) => String(i));
  fixture.bills = ids.map(id => ({...bill,id}));
  fixture.payments = ids.map(id => ({get bill_id() { paymentReads++; return id; }, due_date:'2026-06-05', amount:'1'}));
  fixture.accounts = ids.map(id => ({id,name:'Account '+id,kind:'Bank',opening:'0',balance_date:'2024-01-01',currency:'USD'}));
  fixture.movements = ids.map(id => ({get account_id() { movementReads++; return id; }, value_date:'2024-01-01',amount:'2'}));
  try {
    assert.equal(run("monthlyTotals(monthOccurrences('2026-06','USD'),'USD').paid"), '30.00');
    assert.ok(paymentReads <= ids.length * 2, 'Monthly totals should scan payments once across all due dates');
    assert.equal((run('cashBalances()').match(/Account /g) || []).length, ids.length);
    assert.ok(movementReads <= ids.length * 2, 'Balances should inspect movements linearly across accounts');
  } finally {
    Object.assign(fixture,saved);
  }
}

function checkPreviousUnpaidDisclosure() {
  const savedBills = fixture.bills, savedPayments = fixture.payments;
  const old = {...bill,due_date:'2025-03-05',recurrence:'Once-off'};
  try {
    fixture.bills = [{...old,id:'unpaid',name:'Earlier unpaid bill'}, {...old,id:'paid',name:'Earlier paid bill'}];
    fixture.payments = [{bill_id:'paid',due_date:old.due_date,amount:old.amount}];
    const dashboard = page('Dashboard');
    assert.match(dashboard,/Previous unpaid/);
    assert.match(dashboard,/Earlier unpaid bill/);
    assert.doesNotMatch(dashboard,/Earlier paid bill/);
    assert.equal((dashboard.match(/data-cc-future=/g)||[]).length,6,'Six future months render closed');
    assert.match(dashboard,/<div class="cc-item-body" data-cc-body="unpaid\/2025-03-05"><\/div>/,
      'The visible previous due keeps its details deferred until expanded');
  } finally {
    fixture.bills = savedBills;
    fixture.payments = savedPayments;
  }
}

async function checkRetiredReportHistory() {
  const saved = {bills:fixture.bills, payments:fixture.payments};
  const nominal = '2026-05-31', effective = '2026-06-02';
  const legacy = {...bill,id:'legacy',name:'Legacy',due_date:'2026-06-05',amount:100,recurrence:'Monthly'};
  const moved = {...bill,id:'moved',name:'Moved',due_date:nominal,amount:90,recurrence:'Once-off',installment_plan:{
    versions:[{starts:nominal,first_due:nominal,anchor_day:31,cadence:'Once-off',amount:90}],
    slots:[{nominal_due:nominal,effective_due:effective,amount:'82.50'}]
  }};
  try {
    fixture.bills = [legacy,moved];
    fixture.payments = [
      {id:'original',bill_id:'legacy',due_date:legacy.due_date,paid_date:'2026-06-04',amount:100},
      {bill_id:'legacy',due_date:'2026-07-05',paid_date:'2026-07-08',amount:100,voided_at:'2026-07-09'},
      {id:'first',bill_id:'moved',due_date:nominal,effective_due:effective,paid_date:'2026-06-01',amount:20},
      {id:'second',bill_id:'moved',due_date:nominal,effective_due:effective,paid_date:'2026-07-03',amount:15},
      {bill_id:'moved',due_date:nominal,effective_due:effective,paid_date:'2026-06-30',amount:45,voided_at:'2026-07-02'}
    ];
    location.search='?tab=Payments&bill=legacy&installment=2026-06-05';
    const olderInstallment=run("paymentHistoryDetail('legacy',null)");
    assert.match(olderInstallment,/data-history-due="2026-06-05" open/);
    assert.doesNotMatch(olderInstallment,/data-history-due="2026-07-05" open/);
    location.search='?tab=Payments&bill=moved&installment='+effective;
    const wrongNominal=run("paymentHistoryDetail('moved',null)");
    assert.match(wrongNominal,/no longer on the active schedule/);
    assert.doesNotMatch(wrongNominal,/data-planner="installment"|data-history-due="[^"]+" open/);
    checkSummary('Reports','USD',[182.50,135,47.50]);
    fixture.bills = fixture.bills.map(b=>({...b,plan_paused:true}));
    checkSummary('Reports','USD',[182.50,135,47.50]);
    assert.match(root.innerHTML,/data-payment-history="first"/);
    await click('export');
    const cappedReport = await download.text();
    run("month='2026-07'");
    checkSummary('Reports','USD',[0,0,0]);
    await click('export');
    assert.equal((await download.text()).split('\r\n').length,1);
    run("month='2026-06'");
    fixture.bills = fixture.bills.map(b=>({...b,plan_paused:false,paused:true}));
    checkSummary('Reports','USD',[182.50,135,47.50]);
    await click('print');
    assert.match(printed,/Moved/);
    assert.ok(printed.includes(format(47.50,'USD')));
    await click('export');
    assert.equal(await download.text(),cappedReport,'Removing a capped schedule preserves its recorded installments');
    assert.deepEqual((await download.text()).split('\r\n').slice(1),[
      '"Moved","2026-06-02","USD","82.50","35.00","47.50","2026-05-31","2026-06-01, 2026-07-03"',
      '"Legacy","2026-06-05","USD","100.00","100.00","0.00","2026-06-05","2026-06-04"'
    ]);
    const historyLink = /data-payment-history="first" href="([^"]+)"/.exec(root.innerHTML);
    assert.ok(historyLink, 'The retired installment links to its specific payment history');
    location.search = new URL(historyLink[1].replaceAll('&amp;','&'),location.origin).search;
    run('drawWorkspace()');
    assert.match(root.innerHTML,/data-history-due="2026-05-31" open/);
    assert.match(root.innerHTML,/data-history-installment="first"[^>]+aria-current="true"/);
    for (const amount of [35,47.50]) assert.ok(root.innerHTML.includes(format(amount,'USD')));
    assert.doesNotMatch(root.innerHTML,/data-form="record"|data-planner="installment"/);
    assert.equal(run("exchangeMonthRows('2026-06',['USD'])[0].totals.paid"),'135.00');
    for (const period of ['2026-05','2026-07','2026-08']) {
      run('month='+JSON.stringify(period));
      checkSummary('Reports','USD',[0,0,0]);
      await click('export');
      assert.equal((await download.text()).split('\r\n').length,1);
    }
    // Some older payment records carry their effective date without a plan snapshot.
    fixture.payments.push(
      {id:'corrected',bill_id:'legacy',due_date:'2026-09-05',effective_due:'2026-09-06',
        paid_date:'2026-08-01',amount:25,voided_at:'2026-08-02'},
      {id:'prepaid',bill_id:'legacy',due_date:'2026-09-05',effective_due:'2026-10-01',paid_date:'2026-08-01',amount:25}
    );
    run("month='2026-10'");
    checkSummary('Reports','USD',[100,25,75]);
    await click('export');
    assert.match(await download.text(),/"2026-10-01","USD","100.00","25.00","75.00","2026-09-05","2026-08-01"/);
    const history = run("paymentHistoryDetail('legacy','prepaid')");
    assert.ok(history.includes('Due '+run("historyDate('2026-10-01')")+' · originally '));
  } finally {
    Object.assign(fixture,saved);
    run("month='2026-06'");
  }
}

async function test() {
  ctx.window.MUSHAVO_CONFIG.url = 'https://fixture.invalid';
  ctx.window.MUSHAVO_CONFIG.key = 'fixture';
  let reportChecks=0;
  ctx.fetch = async (url, opts) => {
    assert.equal(url,'https://fixture.invalid/rest/v1/rpc/reports_access');
    assert.equal(opts.headers.Authorization,'Bearer fixture-customer');
    assert.deepEqual(JSON.parse(opts.body),{p_workspace:workspace.id});
    reportChecks++;
    return {ok:true,status:200,text:async()=>JSON.stringify({allowed:true,reason:'trial',days_left:30,
      server_time:new Date().toISOString(),expires_at:workspace.reports_trial_ends_at})};
  };
  await run('globalThis.reportsTrial.refresh(data)');
  assert.equal(reportChecks,1,'Free Reports checks the signed-in workspace before rendering');
  checkLedgerLookups();
  checkPreviousUnpaidDisclosure();
  await checkRetiredReportHistory();
  checkBudget('2026-06', 'USD', 100, 0, 30, 70);
  fixture.bills.push({ ...bill, id: 'paused', name: 'Paused', amount: 88, paused: true });
  fixture.bills.push({ ...bill, id: 'other', name: 'Transport', currency: 'ZAR', amount: 12.50 });
  fixture.budgets.push({ month: '2026-06-01', currency: 'ZAR', amount: 80 });
  fixture.payments.push({ bill_id: 'interval', due_date: '2026-06-25', paid_date: '2026-07-01', amount: 3.55 });
  checkBudget('2026-06', 'USD', 100, 3.55, 26.45, 70);
  checkBudget('2026-06', 'ZAR', 80, 0, 37.50, 42.50);
  const dashboard=page('Dashboard');
  for(const value of [format(30,'USD'),format(37.50,'ZAR'),format(26.45,'USD')]) assert.ok(dashboard.includes(value));
  assert.match(dashboard,/Original currencies/);
  checkSummary('Reports','USD',[30,3.55,26.45]);
  const checksBeforePrint=reportChecks;
  await click('print');
  assert.equal(reportChecks,checksBeforePrint+1,'Print checks current Reports access');
  assert.equal(printed, root.innerHTML, 'Print uses the rendered report');
  await click('export');
  assert.equal(reportChecks,checksBeforePrint+2,'CSV checks current Reports access');
  const rows = (await download.text()).split('\r\n');
  assert.deepEqual(rows.slice(1), [
    '"Equipment","2026-06-05","USD","10.00","0.00","10.00"',
    '"Equipment","2026-06-15","USD","10.00","0.00","10.00"',
    '"Equipment","2026-06-25","USD","10.00","3.55","6.45"'
  ]);

  run("month='2026-07'");
  checkSummary('Reports', 'USD', [30, 0, 30]);
  run("currency='ZAR'; month='2026-06'");
  checkSummary('Reports', 'ZAR', [37.50, 0, 37.50]);

  fixture.bills = [{ ...bill, id: 'monthly', due_date: '2024-01-31', recurrence: 'Monthly', amount: 0.30 }];
  fixture.payments = [0.10, 0.20].map(amount => ({bill_id:'monthly', due_date:'2024-02-29', amount}));
  fixture.budgets = [{ month: '2024-02-01', currency: 'USD', amount: 1 }];
  run("currency='USD'; month='2024-02'");
  checkBudget('2024-02', 'USD', 1, 0.30, 0, 0.70);
  checkSummary('Reports', 'USD', [0.30, 0.30, 0]);
  await click('export');
  assert.ok((await download.text()).includes('"2024-02-29","USD","0.30","0.30","0.00"'));
  fixture.bills[0].name = '  +Office, "North"';
  await click('export');
  const guardedName = `"'  +Office, ""North"""`;
  assert.ok((await download.text()).includes(guardedName), 'CSV preserves the label as a text cell');

  fixture.bills = [{...bill,id:'dinar',currency:'KWD',amount:'10.005',recurrence:'Once-off'}];
  fixture.payments = ['3.002','7.003'].map(amount=>({bill_id:'dinar',due_date:bill.due_date,amount}));
  fixture.budgets = [{month:'2026-06-01',currency:'KWD',amount:'12.010'}];
  run("currency='KWD'; month='2026-06'");
  checkBudget('2026-06','KWD',12.010,10.005,0,2.005);
  checkSummary('Reports','KWD',[10.005,10.005,0]);
  await click('export');
  assert.ok((await download.text()).includes('"KWD","10.005","10.005","0.000"'));
  fixture.bills[0].amount='99999999999999.999';
  fixture.payments=[{bill_id:'dinar',due_date:bill.due_date,amount:'99999999999999.998'}];
  assert.equal(run("occurrence(data.bills[0],data.bills[0].due_date).left"),'0.001');
  assert.ok(page('Reports').includes('999') && !page('Reports').includes('100 000 000 000 000'));
  await click('export');
  assert.ok((await download.text()).includes('"99999999999999.999","99999999999999.998","0.001"'));
  // The server can end access while an apparently active trial is still open.
  const expiry=workspace.reports_trial_ends_at;
  ctx.fetch=async()=>new Response(JSON.stringify({allowed:false,reason:'expired',days_left:0,
    expires_at:expiry,server_time:expiry}));
  download=printed=undefined;
  await click('export');
  await click('print');
  assert.equal(download,undefined,'Expiry blocks an export from an open report');
  assert.equal(printed,undefined,'Expiry blocks a stale print action');
  assert.match(root.innerHTML,/data-reports-locked/);
  assert.doesNotMatch(root.innerHTML,/data-export|data-print|99999999999999/);
  assert.equal(run("accountBalance({currency:'KWD',balance_date:'2024-01-01',opening:'99999999999999.999',id:'x'},[{account_id:'x',amount:'-0.001',value_date:'2024-01-01'}])"),'99999999999999.998');
  fixture.w = {...workspace, kind:'Personal'};
  fixture.accounts = [{id:'wallet',name:'Wallet',currency:'USD'}];
  fixture.movements = [];
  await click('cash', 'Cash In');
  const readKey = () => /name="key" value="([^"]+)"/.exec(dialog.innerHTML)[1];
  const firstKey = readKey();
  const calls = [];
  ctx.fetch = async (url, opts) => {
    calls.push([url, JSON.parse(opts.body).p_request_id]);
    throw Error('Fixture interrupted acknowledgement');
  };
  ctx.cashForm = {key:firstKey,account:'wallet',kind:'Cash In',amount:'5',date:'2024-02-29',label:'Deposit'};
  await assert.rejects(run("handleExtra('cash',cashForm,{})"), /interrupted acknowledgement/);
  await assert.rejects(run("handleExtra('cash',cashForm,{})"), /interrupted acknowledgement/);
  assert.deepEqual(calls, Array(2).fill(['https://fixture.invalid/rest/v1/rpc/cash_entry_once', firstKey]));
  assert.equal(readKey(), firstKey);
  await click('cash', 'Cash In');
  assert.notEqual(readKey(), firstKey, 'A newly opened entry starts a new request');
  fixture.accounts=[{id:'a',name:'Dinars',currency:'KWD'},{id:'b',name:'Yen',currency:'JPY'}];
  fixture.bills=[{id:'kw',currency:'KWD',name:'Fuel'},{id:'jp',currency:'JPY',name:'Ticket'}];
  fixture.payments=[{id:'p1',bill_id:'kw',currency:'KWD',amount:'1.005',paid_date:'2026-06-01'},{id:'p2',bill_id:'jp',currency:'JPY',amount:'50',paid_date:'2026-06-01'}];
  fixture.movements=[];
  assert.equal(run("cashAvailableRows({paid:data.payments,unpaid:[]},data.accounts[0],data).paid.map(k=>k.id).join(',')"),'p1');
  await click('cash','Transfer');
  assert.match(dialog.innerHTML,/name="amount"[^>]+step="0\.001"/);
  assert.match(dialog.innerHTML,/name="received"[^>]+step="1"/);
  fixture.accounts=[{id:'wallet',name:'Dinar wallet',currency:'KWD',kind:'Bank',balance_date:'2024-01-01',opening:'12.345'}];
  fixture.bills=[];
  fixture.payments=[];
  fixture.movements=[{id:'debit',label:'Debit',currency:'KWD',account_id:'wallet',amount:'-2.345',value_date:'2024-01-01'}];
  fixture.rateSnapshot={base:'USD',as_of:'2026-01-01T00:00:00Z',rates:{KWD:'0.25'}};
  assert.ok(page('Cashbook').includes(format(10,'KWD')+' · Estimated '+format(40,'USD')), 'Cash balances show the dated equivalent beside the exact original');
  fixture.rateSnapshot=null;
  assert.ok(page('Cashbook').includes(format(10,'KWD')+' · USD estimate unavailable'));
  const ledgerRows=[1,2,3].map(id=>({id,amount:10,decimal_value:'99999999999999.999'}));
  const loadLedger=()=>run("read('bills','&order=due_date','',true)");
  let changeDuringRead=false;
  ctx.fetch=async(url,options)=>{
    const params=new URL(url).searchParams;
    assert.equal(params.get('order'),'due_date,id');
    const offset=Number(params.get('offset')||0);
    if(!offset)assert.equal(options.headers.Prefer,'count=exact');
    const page=offset && changeDuringRead ? [ledgerRows[1]] : ledgerRows.slice(offset,offset+2);
    return new Response(JSON.stringify(page),{headers:{'Content-Range':offset+'-'+(offset+page.length-1)+'/3'}});
  };
  assert.deepEqual(Array.from(await loadLedger(),r=>r.amount),Array(3).fill('99999999999999.999'));
  changeDuringRead=true;
  await assert.rejects(loadLedger(),/records changed/);
  console.log('Dashboard, Budgets, Reports, print and CSV agree on USD, ZAR and KWD installments and exact large balances.');
}
test().catch(error => { console.error(error); process.exitCode = 1; });

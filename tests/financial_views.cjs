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
  URL: DownloadURL, URLSearchParams, Intl, Date, Blob, navigator: {}, location, document,
  crypto: { randomUUID: () => 'fixture-intent-' + (++nextId) },
  localStorage: storage, sessionStorage: storage, setTimeout: () => 0, clearTimeout() {},
  window: { MUSHAVO_CONFIG: {}, print() { printed = root.innerHTML; } }
});
const run = code => vm.runInContext(code, ctx);
for (const file of ['public-content.js', 'app.js', 'public-ui.js', 'cashbook.js', 'shared.js']) {
  run(fs.readFileSync('dist/' + file, 'utf8'));
}
const workspace = { id: 'fixture', kind: 'Business', plan: 'Business', currency: 'USD' };
const bill = { id: 'interval', name: 'Equipment', amount: 10, currency: 'USD', category: 'Other',
  due_date: '2026-06-05', recurrence: 'Every N days', interval_count: 10 };
const fixture = {
  w: workspace, spaces: [workspace], bills: [bill], payments: [], tickets: [],
  budgets: [{ month: '2026-06-01', currency: 'USD', amount: 100 }], role: 'Owner'
};
ctx.fixture = fixture;
run("data=fixture; session={user:{id:'owner'}}; currency='USD'; month='2026-06'");
function page(tab) {
  location.search = '?tab=' + tab;
  run('drawWorkspace()');
  return root.innerHTML;
}
const format = (amount, currency) => new Intl.NumberFormat('en-ZA', { style: 'currency', currency }).format(amount);
function checkBudget(month, currency, limit, paid, committed, available) {
  const text = page('Budgets');
  assert.ok(text.includes(`${month} · ${format(limit, currency)}</b><div class="muted">Paid ${format(paid, currency)} · Committed ${format(committed, currency)} · Available ${format(available, currency)}`),
    `Budget ${month} ${currency} must show ${paid} paid, ${committed} committed and ${available} available`);
}
function checkSummary(tab, currency, values) {
  const html = page(tab);
  for (const [i, label] of ['Due this month', 'Recorded', 'Remaining'].entries()) {
    assert.ok(html.includes(`${label}</div><div class="big">${format(values[i], currency)}</div>`), `${tab} ${label}`);
  }
}
async function click(action, value = '') {
  const button = { dataset: { [action]: value }, hasAttribute: name => name === 'data-' + action };
  for (const listener of listeners) await listener({ target: { closest: () => button } });
}

async function test() {
  checkBudget('2026-06', 'USD', 100, 0, 30, 70);
  fixture.bills.push({ ...bill, id: 'paused', name: 'Paused', amount: 88, paused: true });
  fixture.bills.push({ ...bill, id: 'other', name: 'Transport', currency: 'ZAR', amount: 12.50 });
  fixture.budgets.push({ month: '2026-06-01', currency: 'ZAR', amount: 80 });
  fixture.payments.push({ bill_id: 'interval', due_date: '2026-06-25', paid_date: '2026-07-01', amount: 3.55 });
  checkBudget('2026-06', 'USD', 100, 3.55, 26.45, 70);
  checkBudget('2026-06', 'ZAR', 80, 0, 37.50, 42.50);
  for (const tab of ['Dashboard', 'Reports']) checkSummary(tab, 'USD', [30, 3.55, 26.45]);
  await click('print');
  assert.equal(printed, root.innerHTML, 'Print uses the rendered report');
  await click('export');
  const rows = (await download.text()).split('\r\n');
  assert.deepEqual(rows.slice(1), [
    '"Equipment","2026-06-05","USD","10","0","10"',
    '"Equipment","2026-06-15","USD","10","0","10"',
    '"Equipment","2026-06-25","USD","10","3.55","6.45"'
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
  assert.ok((await download.text()).includes('"2024-02-29","USD","0.3","0.3","0"'));
  fixture.bills[0].name = '  +Office, "North"';
  await click('export');
  const guardedName = `"'  +Office, ""North"""`;
  assert.ok((await download.text()).includes(guardedName), 'CSV preserves the label as a text cell');

  fixture.w = {...workspace, kind:'Personal'};
  fixture.accounts = [{id:'wallet',name:'Wallet',currency:'USD'}];
  fixture.movements = [];
  await click('cash', 'Cash In');
  const readKey = () => /name="key" value="([^"]+)"/.exec(dialog.innerHTML)[1];
  const firstKey = readKey();
  const calls = [];
  ctx.window.MUSHAVO_CONFIG.url = 'https://fixture.invalid';
  ctx.window.MUSHAVO_CONFIG.key = 'fixture';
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
  console.log('Dashboard, Budgets, Reports, print and CSV agree on monthly installments in USD and ZAR.');
}
test().catch(error => { console.error(error.message); process.exitCode = 1; });

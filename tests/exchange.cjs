'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

class FixtureDate extends Date {
  static now() { return Date.parse('2026-11-30T12:00:00Z'); }
  constructor(...args) { super(...(args.length ? args : [FixtureDate.now()])); }
}
const listeners = new Map();
const document = {
  querySelector() { return {}; },
  addEventListener(type, handler) {
    if (!listeners.has(type)) listeners.set(type, []);
    listeners.get(type).push(handler);
  }
};
const ctx = vm.createContext({Intl, Date:FixtureDate, navigator:{language:'en-ZA'}, document,
  window:{MUSHAVO_CONFIG:{}}, localStorage:{getItem() { return null; }}});
for (const file of ['currency-data.js','currency-core.js', 'currencies.js', 'runtime.js','auth.js','app.js', 'exchange.js']) {
  vm.runInContext(fs.readFileSync('dist/' + file, 'utf8'), ctx, {filename:file});
}

const snapshot = {as_of:'2026-11-30T00:00:00+00:00', base:'USD', rates:{KWD:'0.250', JPY:'100', ZAR:'20.00'}};
const oneOff = (id, currency, amount, due_date = '2026-11-01') => ({id, currency, amount, due_date, recurrence:'Once-off'});
const payment = (bill_id, amount, due_date = '2026-11-01') => ({bill_id, amount, due_date, paid_date:'2026-12-03'});
const fixture = {
  w:{id:'fixture-a'},
  bills:[
    oneOff('dollar', 'USD', '10.00'),
    {...oneOff('yen', 'JPY', '300', '2026-10-31'), recurrence:'Monthly'},
    oneOff('dinar', 'KWD', '2.500'),
    oneOff('rand', 'ZAR', '40'),
    {...oneOff('paused', 'CHF', '44.00'), paused:true},
    oneOff('future', 'AUD', '55', '2026-12-01')
  ],
  payments:[payment('dollar', '2'), payment('yen', '100', '2026-11-30'), payment('dinar', '0.250'), payment('rand', '20')]
};
ctx.fixture = fixture;
vm.runInContext("data = fixture; session = {user:{id:'fixture-user'}}; currency = 'USD';", ctx);
const selected = ['JPY', 'KWD', 'USD', 'EUR', 'JPY'];
const panel = (rates = snapshot, options) => ctx.exchangeMonthPanel('2026-11', selected, 'KWD', rates, options);
const money = (amount, code) => ctx.formattedAmount(amount, code);
const metric = (label, value) => '<dt>' + label + '</dt><dd>' + value + '</dd>';

assert.equal(ctx.exchangeValue('9007199254740993', 'JPY', 'USD', snapshot), '90071992547409.93');
assert.equal(ctx.exchangeValue('99999999999999.999', 'KWD', 'JPY', snapshot), '40000000000000000');
assert.equal(ctx.exchangeValue('1', 'JPY', 'KWD', snapshot), '0.003', 'a half minor unit rounds up');
assert.equal(ctx.exchangeValue('-1', 'JPY', 'KWD', snapshot), '-0.003', 'negative ties round away from zero');
assert.equal(ctx.exchangeValue('-0.001', 'KWD', 'JPY', snapshot), '0');
assert.equal(ctx.exchangeValue('10', 'ZAR', 'KWD', snapshot), '0.125');
assert.equal(ctx.exchangeValue('1', 'USD', 'KWD', snapshot), '0.250', 'the snapshot base needs no separate quote');
assert.equal(ctx.exchangeValue('1.020', 'KWD', 'KWD', null), '1.020');
assert.throws(() => ctx.exchangeValue('1.5', 'JPY', 'USD', snapshot), /valid JPY amount/);
for (const value of [null, {...snapshot, base:'EUR'},
  {...snapshot, as_of:'2026-02-30'}, {...snapshot, as_of:'2026-12-01'}, {...snapshot, as_of:'x'}, {...snapshot, rates:[]}]) {
  assert.equal(ctx.exchangeValue('1', 'USD', 'KWD', value), null, 'unusable snapshots return no foreign estimate');
}
for (const rate of [null, '', '0', '-0.1', '1e2', 'NaN', 2]) {
  assert.equal(ctx.exchangeValue('1', 'USD', 'JPY', {...snapshot, rates:{JPY:rate}}), null);
}
assert.equal(ctx.exchangeValue('1', 'JPY', 'KWD', {...snapshot, rates:{JPY:'100'}}), null, 'missing target rate');
assert.equal(ctx.exchangeValue('1', 'JPY', 'KWD', {...snapshot, rates:{KWD:'0.25'}}), null, 'missing source rate');

// Each currency contributes 0.004 USD. Rounding before summing would lose the cent.
const tinyRows = ['JPY', 'KRW'].map(code => ({code, totals:{due:'1', paid:'0', remaining:'1'}}));
const rounded = ctx.exchangeTotals(tinyRows, 'USD', {JPY:'250', KRW:'250'}).totals;
assert.equal(rounded.due, '0.01');
assert.equal(rounded.paid, '0.00');
assert.equal(rounded.remaining, '0.01');

const recordsBefore = JSON.stringify(fixture);
let html = panel();
assert.ok(html.includes('Monthly estimate in KWD') && html.includes('November 2026'));
assert.match(html, /<time datetime="2026-11-30T00:00:00\+00:00">30 Nov 2026,? 00:00 UTC<\/time>/);
assert.doesNotMatch(html, /Stale rates|Unavailable/);
for (const [label, amount] of [['Due','6.250'], ['Recorded','1.250'], ['Remaining','5.000']]) {
  assert.ok(html.includes(metric(label, money(amount, 'KWD'))), label);
}
assert.ok(html.includes('From workspace bills') && html.includes(money('40.00', 'ZAR')), 'retained activity outside the selected currencies');
assert.ok(html.includes(money('0.00', 'EUR')), 'selected empty currency with no quote does not obscure the total');
assert.doesNotMatch(html, /CHF|AUD/);
assert.equal((html.match(/value="JPY"/g) || []).length, 1);
assert.doesNotMatch(html, /<option value="ZAR"/);
assert.doesNotMatch(panel(snapshot, {converter:false}), /data-exchange-calculator/);
vm.runInContext("currency = 'ZAR';", ctx);
assert.equal(panel(), html, 'the transaction filter does not change the estimate');
assert.equal(JSON.stringify(fixture), recordsBefore, 'no changes to any financial record');

html = panel({...snapshot, as_of:'2026-11-28T11:59:59Z'});
assert.match(html, /28 Nov 2026,? \d{2}:\d{2} UTC/);
assert.match(html, /Stale rates/);
assert.ok(html.includes(metric('Due', money('6.250','KWD'))), 'keep the dated, last available estimate');
assert.doesNotMatch(panel({...snapshot, as_of:'2026-11-28T12:00:00Z'}), /Stale rates/);

html = panel({...snapshot, rates:{JPY:'100', KWD:'0.25'}});
assert.ok(html.includes('Missing exchange rates for ZAR'));
for (const label of ['Due','Recorded','Remaining']) assert.ok(html.includes(metric(label, 'Unavailable')));
assert.ok(html.includes(money('40', 'ZAR')), 'missing rates preserve original values');
fixture.payments.pop();
html = panel({...snapshot, rates:{JPY:'100', KWD:'0.25'}});
assert.ok(html.includes(metric('Due', 'Unavailable')));
assert.ok(html.includes(metric('Recorded', money('1.000','KWD'))), 'a currency with zero recorded leaves its column complete');
html = panel({...snapshot, rates:{JPY:'100', ZAR:'20'}});
assert.ok(html.includes('Missing exchange rates for KWD'), 'identify the absent target quote');
assert.doesNotMatch(html, /Missing exchange rates for JPY/);
html = panel(null);
assert.match(html, /Exchange rates are unavailable/);
assert.match(html, /Missing exchange rates for JPY, KWD, ZAR/);
assert.ok(html.includes(metric('Remaining', 'Unavailable')));

html = ctx.exchangeMonthPanel('2026-12', selected, 'KWD', snapshot);
assert.match(html, /December 2026/);
assert.match(html, /Missing exchange rates for AUD/);
assert.doesNotMatch(html, /ZAR/);
assert.ok(html.includes(metric('Recorded', money('0','KWD'))), 'payment dates do not move recorded amounts to another due month');

// Send the same input/change events used by a keyboard edit or a native currency selection.
panel();
const result = {};
const amount = {value:'-', setAttribute(key, value) { this[key] = value; }};
const source = {value:'JPY'};
const calculator = {querySelector:selector => ({'[data-exchange-source]':source, '[data-exchange-amount]':amount, output:result})[selector]};
for (const field of [amount, source]) {
  field.hasAttribute = () => false;
  field.matches = selector => selector.includes('[data-exchange-amount]');
  field.closest = () => calculator;
}
const send = (type, target) => { for (const handler of listeners.get(type)) handler({target}); };
send('input', amount);
assert.equal(result.textContent, 'Enter an amount.');
amount.value = '-1';
send('input', amount);
assert.equal(result.textContent, money('-0.003','KWD'));
amount.value = '9.5';
send('input', amount);
assert.equal(amount['aria-invalid'], 'true');
assert.match(result.textContent, /valid JPY amount/);
source.value = 'USD';
send('change', source);
assert.equal(amount['aria-invalid'], 'false');
assert.equal(result.textContent, money('2.375', 'KWD'));
amount.value = '.5';
send('input', amount);
assert.equal(result.textContent, money('0.125','KWD'));
const separator = new Intl.NumberFormat('en-ZA').formatToParts(1.1).find(part => part.type === 'decimal').value;
amount.value = '0' + separator + '5';
send('input', amount);
assert.equal(result.textContent, money('0.125','KWD'));
source.value = 'EUR';
send('change', source);
assert.equal(result.textContent, 'No rate available for EUR to KWD.');
assert.ok(panel().includes('value="' + amount.value + '"'), 'keep the calculator input when refreshing rates or changing the report month');
fixture.w.id = 'fixture-b';
assert.ok(panel().includes('maxlength="80" value="1"'), 'new workspaces start with their own calculator');

fixture.bills = [];
fixture.payments = [];
html = panel(null);
for (const label of ['Due','Recorded','Remaining']) assert.ok(html.includes(metric(label, money('0','KWD'))));
assert.doesNotMatch(html, /Missing exchange rates/);
assert.match(fs.readFileSync('dist/exchange.css', 'utf8'), /@media print\s*\{\s*\.exchange-panel, #workspace-exchange\s*\{\s*display:\s*none/);
console.log('Exact cross rates, mixed-currency month totals, cached and missing rates, original amounts and converter interactions passed.');

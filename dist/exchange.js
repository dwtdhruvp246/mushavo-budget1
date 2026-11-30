'use strict';

const exchangeColumns = [['due', 'Due'], ['paid', 'Recorded'], ['remaining', 'Remaining']];
const exchangeMonthFormat = new Intl.DateTimeFormat('en', {month:'long', year:'numeric', timeZone:'UTC'});
const exchangeDateFormat = new Intl.DateTimeFormat('en-GB', {day:'numeric', month:'short', year:'numeric', hour:'2-digit', minute:'2-digit', hourCycle:'h23', timeZone:'UTC'});
const exchangeDecimal = new Intl.NumberFormat(currencyLocale).formatToParts(1.1).find(part => part.type === 'decimal').value;

// A dated USD snapshot quotes units of each currency for one USD. Its base is exactly one.
function exchangeDate(snapshot) {
  if (snapshot?.base !== 'USD' || !snapshot.rates || typeof snapshot.rates !== 'object' || Array.isArray(snapshot.rates)) return null;
  const stamp = snapshot.as_of;
  if (typeof stamp !== 'string' || !/^\d{4}-\d\d-\d\d(?:T\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d))?$/.test(stamp)) return null;
  const date = new Date(stamp);
  const calendarDay = new Date(stamp.slice(0, 10) + 'T00:00:00Z');
  if (!Number.isFinite(date.getTime()) || !Number.isFinite(calendarDay.getTime()) ||
      calendarDay.toISOString().slice(0, 10) !== stamp.slice(0, 10) || date.getTime() > Date.now()) return null;
  return date;
}

function exchangeRate(code, rates) {
  if (code === 'USD') return {numerator:1n, denominator:1n};
  const value = rates?.[code];
  if (typeof value !== 'string' || !/^\d+(?:\.\d+)?$/.test(value)) return null;
  const [whole, fraction = ''] = value.split('.');
  const numerator = BigInt(whole + fraction);
  return numerator > 0n ? {numerator, denominator:10n ** BigInt(fraction.length)} : null;
}

function exchangeGcd(a, b) {
  while (b) [a, b] = [b, a % b];
  return a;
}

function exchangeMinorRatio(from, to, rates) {
  if (from === to) return {numerator:1n, denominator:1n};
  if (!rates) return null;
  const source = exchangeRate(from, rates);
  const target = exchangeRate(to, rates);
  if (!source || !target) return null;
  const numerator = target.numerator * source.denominator * 10n ** BigInt(currencies.get(to).digits);
  const denominator = source.numerator * target.denominator * 10n ** BigInt(currencies.get(from).digits);
  const divisor = exchangeGcd(numerator, denominator);
  return {numerator:numerator / divisor, denominator:denominator / divisor};
}

function exchangeRound(numerator, denominator) {
  const magnitude = numerator < 0n ? -numerator : numerator;
  const rounded = (magnitude + denominator / 2n) / denominator;
  return numerator < 0n ? -rounded : rounded;
}

// The caller supplies an original decimal amount. Null indicates a missing conversion rate.
function exchangeValue(amount, from, to, snapshot) {
  if (!currencies.has(from) || !currencies.has(to)) return null;
  const units = minorUnits(amount, from);
  const ratio = exchangeMinorRatio(from, to, exchangeDate(snapshot) ? snapshot.rates : null);
  return ratio ? decimalAmount(exchangeRound(units * ratio.numerator, ratio.denominator), to) : null;
}

function exchangeMonthRows(selectedMonth, selected, lookup = occurrenceLookup()) {
  const billCodes = new Set(data.bills.map(bill => bill.currency));
  const other = [...billCodes].filter(code => !selected.includes(code)).sort();
  const rows = [];
  for (const code of [...selected, ...other]) {
    const preferred = selected.includes(code);
    const occurrences = billCodes.has(code) ? monthOccurrences(selectedMonth, code, lookup) : [];
    if (preferred || occurrences.length) rows.push({code, selected:preferred, totals:monthlyTotals(occurrences, code)});
  }
  return rows;
}

function exchangeTotals(rows, to, rates) {
  // Keep a common denominator and round once per column, after adding all currencies.
  let denominator = 1n;
  const sums = {due:0n, paid:0n, remaining:0n};
  const incomplete = new Set();
  const missing = new Set();
  for (const {code, totals} of rows) {
    const units = exchangeColumns.map(([key]) => minorUnits(totals[key], code));
    if (units.every(amount => amount === 0n)) continue;
    const ratio = exchangeMinorRatio(code, to, rates);
    if (!ratio) {
      for (const currency of [code, to]) if (!exchangeRate(currency, rates)) missing.add(currency);
      exchangeColumns.forEach(([key], index) => { if (units[index] !== 0n) incomplete.add(key); });
      continue;
    }
    const common = exchangeGcd(denominator, ratio.denominator);
    const scale = ratio.denominator / common;
    const weight = (denominator / common) * ratio.numerator;
    exchangeColumns.forEach(([key], index) => { sums[key] = sums[key] * scale + units[index] * weight; });
    denominator *= scale;
  }
  const totals = {};
  for (const [key] of exchangeColumns) {
    totals[key] = incomplete.has(key) ? null : decimalAmount(exchangeRound(sums[key], denominator), to);
  }
  return {totals, missing:[...missing].sort()};
}

function exchangeRateNote(snapshot, date) {
  if (!date) return '<p class="exchange-rate-note">Exchange rates are unavailable.</p>';
  const stamp = `<time datetime="${safe(snapshot.as_of)}">${safe(exchangeDateFormat.format(date))} UTC</time>`;
  const stale = Date.now() - date.getTime() > 48 * 60 * 60 * 1000;
  return `<p class="exchange-rate-note">Rates as of ${stamp}.${stale ? ' <span class="chip caution">Stale rates (over 48 hours old)</span>' : ''}</p>`;
}

function exchangeBreakdown(rows) {
  const head = exchangeColumns.map(([, label]) => `<th scope="col">${label}</th>`).join('');
  const body = rows.map(({code, selected, totals}) => {
    const cells = exchangeColumns.map(([key, label]) =>
      `<td><span class="exchange-cell-label" aria-hidden="true">${label}</span>${safe(formattedAmount(totals[key], code))}</td>`).join('');
    return `<tr><th scope="row">${safe(code)}<small>${safe(currencies.get(code).name)}</small>${selected ? '' : '<small>From workspace bills</small>'}</th>${cells}</tr>`;
  }).join('');
  return `<details class="exchange-breakdown"${rows.length<=5?' open':''}><summary>Amounts by original currency (${rows.length})</summary>
    <table aria-label="Amounts by original currency"><thead><tr><th scope="col">Currency</th>${head}</tr></thead><tbody>${body}</tbody></table></details>`;
}

let exchangeCalculatorState;

function exchangeCalculatorResult(value, from, to, snapshot) {
  let decimal = value.trim();
  if (exchangeDecimal !== '.') decimal = decimal.replace(exchangeDecimal, '.');
  if (['', '-', '.', '-.'].includes(decimal)) return {text:'Enter an amount.'};
  decimal = decimal.replace(/^(-?)\.(?=\d+$)/, (_, sign) => sign + '0.').replace(/^(-?\d+)\.$/, '$1');
  try {
    const estimate = exchangeValue(decimal, from, to, snapshot);
    return {text:estimate === null ? `No rate available for ${from} to ${to}.` : formattedAmount(estimate, to)};
  } catch (error) {
    return {text:error.message, invalid:true};
  }
}

function exchangeCalculator(selected, to, snapshot) {
  const owner = data.w.id + '/' + session?.user?.id;
  const previous = exchangeCalculatorState?.owner === owner ? exchangeCalculatorState : null;
  const from = selected.includes(previous?.from) ? previous.from : selected.find(code => code !== to) || to;
  const value = previous?.value ?? '1';
  exchangeCalculatorState = {owner, from, to, value, snapshot};
  const result = exchangeCalculatorResult(value, from, to, snapshot);
  const options = selected.map(code =>
    `<option value="${code}"${code === from ? ' selected' : ''}>${safe(currencyLabel(code))}</option>`).join('');
  return `<div class="exchange-calculator" data-exchange-calculator><h3>Currency converter</h3>
    ${selected.length === 1 ? '<p><a href="/workspace?tab=Settings">Choose more currencies in Settings</a> to compare amounts.</p>' : ''}
    <div class="exchange-inputs">
      <label>From currency<select id="exchange-source" data-exchange-source>${options}</select></label>
      <label>Amount<input id="exchange-amount" data-exchange-amount type="text" inputmode="decimal" autocomplete="off" maxlength="80" value="${safe(value)}" aria-invalid="${Boolean(result.invalid)}" aria-describedby="exchange-result"></label>
      <div class="exchange-output"><span id="exchange-result-label">Estimated amount in ${safe(to)}</span>
        <output id="exchange-result" for="exchange-source exchange-amount" aria-labelledby="exchange-result-label" aria-live="polite" aria-atomic="true">${safe(result.text)}</output></div>
    </div></div>`;
}

function updateExchangeCalculator(event) {
  const target = event.target;
  if (!target.matches?.('[data-exchange-amount], [data-exchange-source]')) return;
  const panel = target.closest('[data-exchange-calculator]');
  if (!panel || !exchangeCalculatorState) return;
  const amount = panel.querySelector('[data-exchange-amount]');
  const from = panel.querySelector('[data-exchange-source]').value;
  const {to, snapshot} = exchangeCalculatorState;
  exchangeCalculatorState.from = from;
  exchangeCalculatorState.value = amount.value;
  const result = exchangeCalculatorResult(amount.value, from, to, snapshot);
  amount.setAttribute('aria-invalid', String(Boolean(result.invalid)));
  panel.querySelector('output').textContent = result.text;
}
document.addEventListener('input', updateExchangeCalculator);
document.addEventListener('change', updateExchangeCalculator);

// Use the user's target and saved currencies; the original-currency report filter is independent.
function exchangeMonthPanel(selectedMonth, selectedCodes, defaultCode, snapshot, {converter = true, lookup} = {}) {
  const selected = [...new Set([defaultCode, ...(selectedCodes || [])].filter(code => currencies.has(code)))];
  const rows = exchangeMonthRows(selectedMonth, selected, lookup);
  const date = exchangeDate(snapshot);
  const {totals, missing} = exchangeTotals(rows, defaultCode, date ? snapshot.rates : null);
  const monthLabel = exchangeMonthFormat.format(new Date(selectedMonth + '-01T00:00:00Z'));
  const metrics = exchangeColumns.map(([key, label]) => {
    const value = totals[key] === null ? 'Unavailable' : safe(formattedAmount(totals[key], defaultCode));
    return `<div><dt>${label}</dt><dd>${value}</dd></div>`;
  }).join('');
  const warning = missing.length
    ? `<p class="exchange-missing">Missing exchange rates for ${safe(missing.join(', '))}. Affected totals are unavailable.</p>` : '';
  return `<section class="panel section exchange-panel" aria-labelledby="exchange-month-title">
    <h2 id="exchange-month-title">Monthly estimate in ${safe(defaultCode)}</h2>
    <p>All workspace bills due in ${safe(monthLabel)}. Each total is rounded separately.</p>${exchangeRateNote(snapshot, date)}
    <dl class="exchange-totals">${metrics}</dl>${warning}
    ${converter ? exchangeCalculator(selected, defaultCode, snapshot) : ''}
    ${exchangeBreakdown(rows)}
    </section>`;
}

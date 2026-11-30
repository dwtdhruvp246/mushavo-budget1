'use strict';

const currencies = new Map(currencyCatalogue.map(([code, digits, name, regions]) =>
  [code, {code, digits, name, regions:regions.split(' ')}]));
const defaultBudgetingCurrency = 'USD';
const currencyLocale = navigator.language || 'en-ZA';
const currencyLabel = code => `${code} · ${currencies.get(code).name}`;
const currencyStep = code => {
  const digits = currencies.get(code).digits;
  return digits ? '0.' + '0'.repeat(digits - 1) + '1' : '1';
};

// Monetary values arrive from PostgREST as text. Do all ledger arithmetic in integer minor units.
function minorUnits(value, code) {
  const digits = currencies.get(code).digits;
  const parts = /^(-?)(\d+)(?:\.(\d+))?$/.exec(String(value));
  if (!parts || /[1-9]/.test((parts[3] || '').slice(digits))) throw Error(`Enter a valid ${code} amount with up to ${digits} decimal places.`);
  const units = BigInt(parts[2] + (parts[3] || '').slice(0,digits).padEnd(digits,'0'));
  return parts[1] ? -units : units;
}
function decimalAmount(units, code) {
  const digits = currencies.get(code).digits;
  const abs = (units < 0n ? -units : units).toString().padStart(digits+1,'0');
  return (units < 0n ? '-' : '') + (digits ? abs.slice(0,-digits)+'.'+abs.slice(-digits) : abs);
}
const amountFormats = new Map();
function formattedAmount(value, code, display='code', concise=false, locale=currencyLocale) {
  const decimal = decimalAmount(minorUnits(value,code),code);
  const [whole, fraction=''] = decimal.split('.');
  const digits = concise && !/[1-9]/.test(fraction) ? 0 : fraction.length;
  const key = [locale,code,display,digits].join('|');
  if (!amountFormats.has(key)) amountFormats.set(key,{
    currency:new Intl.NumberFormat(locale,{
      style:'currency',currency:code,currencyDisplay:display,minimumFractionDigits:digits,maximumFractionDigits:digits
    }),
    fraction:digits ? new Intl.NumberFormat(locale,{useGrouping:false,minimumIntegerDigits:digits}) : null
  });
  const formats = amountFormats.get(key);
  const integer = whole === '-0' ? -0 : BigInt(whole);
  return formats.currency.formatToParts(integer).map(part => part.type === 'fraction'
    ? formats.fraction.format(Number(fraction)) : part.value).join('');
}

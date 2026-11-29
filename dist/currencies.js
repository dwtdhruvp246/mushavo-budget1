'use strict';

const currencies = new Map(currencyCatalogue.map(([code, digits, name, regions]) =>
  [code, {code, digits, name, regions:regions.split(' ')}]));
const currencyLocale = navigator.language || 'en-ZA';
const regionNames = new Intl.DisplayNames('en', {type:'region'});
const searchKey = value => value.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim();
const currencySearch = [...currencies.values()].map(item => ({
  ...item, search:searchKey([item.code, item.name, ...item.regions.flatMap(r => [r, regionNames.of(r)])].join(' '))
}));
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
  if (!amountFormats.has(key)) amountFormats.set(key,new Intl.NumberFormat(locale,{
    style:'currency',currency:code,currencyDisplay:display,minimumFractionDigits:digits,maximumFractionDigits:digits
  }));
  const integer = whole === '-0' ? -0 : BigInt(whole);
  return amountFormats.get(key).formatToParts(integer).map(part => part.type === 'fraction'
    ? Number(fraction).toLocaleString(locale,{useGrouping:false,minimumIntegerDigits:digits}) : part.value).join('');
}

let currencyControlId = 0;
function currencyPicker(label, name, selected) {
  const id = 'currency-choice-' + (++currencyControlId);
  const code = currencies.has(selected) ? selected : 'USD';
  return `<div class="currency-picker"><label for="${id}">${safe(label)}</label>
    <small class="currency-hint" id="${id}-hint">Search by country, currency name or code.</small>
    <input id="${id}" aria-describedby="${id}-hint" data-selected="${code}" type="text" class="currency-query" value="${safe(currencyLabel(code))}" required
     role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="${id}-list"
     autocomplete="off" spellcheck="false" placeholder="Search by country, name or code">
    <input type="hidden" name="${safe(name)}" value="${code}">
    <div class="currency-options" role="listbox" aria-label="${safe(label)}" id="${id}-list" hidden></div>
    <small class="currency-feedback" role="status"></small></div>`;
}
function matchingCurrencies(query) {
  const term = searchKey(query);
  const matches = currencySearch.filter(item=>item.search.includes(term));
  if (currencies.has(term.toUpperCase())) matches.sort((a,b)=>Number(b.code===term.toUpperCase())-Number(a.code===term.toUpperCase()));
  return matches;
}
function showCurrencies(input, query) {
  const picker = input.parentElement;
  const list = picker.querySelector('[role=listbox]');
  const matches = matchingCurrencies(query);
  list.innerHTML = matches.map(item => `<div role="option" aria-selected="false" id="${input.id}-${item.code}" data-code="${item.code}"><b>${item.code}</b><span>${safe(item.name)}</span></div>`).join('');
  picker.querySelector('[role=status]').textContent = matches.length ? '' : 'No matching currency. Try a country, currency name or code.';
  input.removeAttribute('aria-activedescendant');
  input.setAttribute('aria-expanded','true');
  list.hidden = false;
}
function closeCurrencies(input) {
  input.setAttribute('aria-expanded','false');
  input.removeAttribute('aria-activedescendant');
  input.parentElement.querySelector('[role=listbox]').hidden = true;
}
function chooseCurrency(input, code) {
  const picker = input.parentElement;
  const value = picker.querySelector('input[type=hidden]');
  value.value = code;
  input.dataset.selected = code;
  input.value = currencyLabel(code);
  input.setCustomValidity('');
  picker.querySelector('[role=status]').textContent = '';
  closeCurrencies(input);
  value.dispatchEvent(new Event('change',{bubbles:true}));
}
document.addEventListener('focusin', e=>{
  const input=e.target;
  if (input.matches?.('.currency-query')) { showCurrencies(input,''); input.select(); }
});
document.addEventListener('input', e=>{
  const input=e.target;
  if (!input.matches?.('.currency-query')) return;
  input.parentElement.querySelector('input[type=hidden]').value='';
  input.setCustomValidity('Select a currency from the list.');
  showCurrencies(input,input.value);
});
document.addEventListener('pointerdown', e=>{
  if (e.target.closest('[data-code][role=option]')) e.preventDefault();
});
document.addEventListener('click', e=>{
  const option=e.target.closest('[data-code][role=option]');
  if (option?.dataset.code) chooseCurrency(option.closest('.currency-picker').querySelector('.currency-query'),option.dataset.code);
  else if(e.target.matches?.('.currency-query') && e.target.getAttribute('aria-expanded') === 'false') showCurrencies(e.target,'');
});
document.addEventListener('focusout', e=>{
  const input=e.target;
  if (!input.matches?.('.currency-query')) return;
  const picker=input.parentElement;
  if (!picker.querySelector('input[type=hidden]').value) {
    const matches=matchingCurrencies(input.value);
    const exact=currencies.get(input.value.trim().toUpperCase());
    if (input.value.trim() && (exact || matches.length===1)) chooseCurrency(input,(exact||matches[0]).code);
  }
  closeCurrencies(input);
});
document.addEventListener('keydown', e=>{
  const input=e.target;
  if (!input.matches?.('.currency-query')) return;
  if(e.key==='Escape' && input.getAttribute('aria-expanded')==='true'){
    e.preventDefault();
    chooseCurrency(input,input.dataset.selected);
    return;
  }
  if(!['ArrowDown','ArrowUp','Enter'].includes(e.key))return;
  if(input.getAttribute('aria-expanded')==='false'){
    if(e.key==='Enter')return;
    showCurrencies(input,input.parentElement.querySelector('input[type=hidden]').value?'':input.value);
  }
  e.preventDefault();
  const options=[...input.parentElement.querySelectorAll('[role=option]')];
  if(!options.length)return;
  const old=options.findIndex(o=>o.getAttribute('aria-selected')==='true');
  if(e.key==='Enter'){chooseCurrency(input,options[Math.max(old,0)].dataset.code);return;}
  const index=e.key==='ArrowDown'?Math.min(old+1,options.length-1):old<0?options.length-1:Math.max(old-1,0);
  options.forEach((o,i)=>o.setAttribute('aria-selected',String(i===index)));
  input.setAttribute('aria-activedescendant',options[index].id);
  options[index].scrollIntoView({block:'nearest'});
});

function amountInput(label,name,code,{value='',positive=true,max}={}) {
  const step=currencyStep(code);
  return field(label,name,'number',`data-money="${safe(code)}" inputmode="decimal" step="${step}" ${positive?'data-positive min="'+step+'"':''} ${max===undefined?'':'max="'+safe(max)+'"'} value="${safe(value)}"`);
}
function setInputCurrency(input, code) {
  if(!input || !currencies.has(code)) return;
  input.dataset.money=code;
  input.step=currencyStep(code);
  if(input.hasAttribute('data-positive')) input.min=input.step;
}
document.addEventListener('change', e=>{
  const field=e.target, form=field.form;
  if(!form)return;
  if(field.name==='currency') setInputCurrency(form.querySelector('[data-money]'),field.value);
  if(form.dataset.form==='cash' && ['account','target'].includes(field.name)){
    const account=data?.accounts?.find(a=>a.id===field.value);
    if(account)setInputCurrency(form.elements[field.name==='target'?'received':'amount'],account.currency);
  }
});

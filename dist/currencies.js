'use strict';

const currencies = new Map(currencyCatalogue.map(([code, digits, name, regions]) =>
  [code, {code, digits, name, regions:regions.split(' ')}]));
const defaultBudgetingCurrency = 'USD';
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
function supportedCurrencyCodes(value) {
  const items = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [];
  const codes = items.map(item => typeof item === 'string' ? item.trim().toUpperCase() : '');
  return [...new Set(codes.filter(code => currencies.has(code)))];
}
function budgetingCurrencyCodes(defaultCode, selectedCodes) {
  const [primary = defaultBudgetingCurrency] = supportedCurrencyCodes([defaultCode]);
  return [primary, ...supportedCurrencyCodes(selectedCodes).filter(code => code !== primary).sort()];
}
function currencySearchField(label, attributes, valueField, hint) {
  const id = 'currency-choice-' + (++currencyControlId);
  return `<div class="currency-picker"><label for="${id}">${safe(label)}</label>
    <small class="currency-hint" id="${id}-hint">${hint}</small>
    <input id="${id}" aria-describedby="${id}-hint" type="text" class="currency-query" ${attributes}
     role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="${id}-list"
     autocomplete="off" spellcheck="false" placeholder="Search by country, name or code">
    ${valueField}
    <div class="currency-options" role="listbox" aria-label="${safe(label)}" id="${id}-list" hidden></div>
    <small class="currency-feedback" role="status"></small></div>`;
}
function currencyPicker(label, name, selected, preferredCodes) {
  const [code = defaultBudgetingCurrency] = supportedCurrencyCodes([selected]);
  const preferred = supportedCurrencyCodes(preferredCodes).join(',');
  return currencySearchField(label,
    `data-initial="${code}" data-selected="${code}" data-preferred="${preferred}" value="${safe(currencyLabel(code))}" required`,
    `<input type="hidden" name="${safe(name)}" value="${code}">`, 'Search by country, currency name or code.');
}
function currencyChips(codes) {
  return codes.map((code, index) => `<li><span><b>${code}</b> · ${safe(currencies.get(code).name)}</span>
    ${index === 0 ? '<small>Default</small>' : `<button type="button" data-remove-currency="${code}" aria-label="Remove ${safe(currencyLabel(code))}">×</button>`}</li>`).join('');
}
function currencyPreferencesFields(defaultCode, selectedCodes) {
  const codes = budgetingCurrencyCodes(defaultCode, selectedCodes);
  const value = codes.join(',');
  return `<div class="currency-preferences">
    ${currencyPicker('Default budgeting currency', 'currency', codes[0], codes)}
    ${currencySearchField('Add currency', 'data-add-currency', '', 'Optional. Choose a search result to add a currency.')}
    <input type="hidden" name="selected_currencies" value="${value}" data-initial="${value}">
    <div class="currency-selection"><span>Selected currencies (<span class="currency-count">${codes.length}</span>)</span>
      <ul class="currency-chips" aria-label="Selected currencies">${currencyChips(codes)}</ul></div>
    <span class="currency-announcement" role="status"></span></div>`;
}
function updateCurrencySelection(group, selectedCodes) {
  const primary = group.querySelector('[data-selected]').dataset.selected;
  const codes = budgetingCurrencyCodes(primary, selectedCodes);
  const field = group.querySelector('[name=selected_currencies]');
  const value = codes.join(',');
  if (field.value !== value) {
    field.value = value;
    group.querySelector('.currency-chips').innerHTML = currencyChips(codes);
    group.querySelector('.currency-count').textContent = codes.length;
  }
  group.querySelector('[data-selected]').dataset.preferred = value;
}
function matchingCurrencies(query, preferredCodes = []) {
  const term = searchKey(query);
  const matches = currencySearch.filter(item => item.search.includes(term));
  const exact = term.toUpperCase();
  if (preferredCodes.length || currencies.has(exact)) {
    const ranks = new Map(preferredCodes.map((code, index) => [code, index]));
    const rank = code => code === exact ? -1 : ranks.get(code) ?? ranks.size;
    matches.sort((a, b) => rank(a.code) - rank(b.code));
  }
  return matches;
}
function showCurrencies(input, query) {
  const picker = input.parentElement;
  const list = picker.querySelector('[role=listbox]');
  let matches = matchingCurrencies(query, supportedCurrencyCodes(input.dataset.preferred));
  let feedback = 'No matching currency. Try a country, currency name or code.';
  if (input.hasAttribute('data-add-currency')) {
    const field = input.closest('.currency-preferences').querySelector('[name=selected_currencies]');
    const alreadySelected = new Set(field.value.split(','));
    const exact = query.trim().toUpperCase();
    if (alreadySelected.has(exact)) {
      matches = [];
      feedback = `${exact} is already selected.`;
    } else if (matches.length) {
      matches = matches.filter(item => !alreadySelected.has(item.code));
      feedback = alreadySelected.size === currencies.size ? 'All currencies are selected.' : 'Matching currencies are already selected.';
    }
  }
  list.innerHTML = matches.map(item => `<div role="option" aria-selected="false" id="${input.id}-${item.code}" data-code="${item.code}"><b>${item.code}</b><span>${safe(item.name)}</span></div>`).join('');
  picker.querySelector('[role=status]').textContent = matches.length ? '' : feedback;
  input.removeAttribute('aria-activedescendant');
  input.setAttribute('aria-expanded', String(matches.length > 0));
  list.hidden = matches.length === 0;
}
function closeCurrencies(input) {
  input.setAttribute('aria-expanded','false');
  input.removeAttribute('aria-activedescendant');
  input.parentElement.querySelector('[role=listbox]').hidden = true;
}
function chooseCurrency(input, code) {
  if (!currencies.has(code)) return;
  const picker = input.parentElement;
  input.setCustomValidity('');
  picker.querySelector('[role=status]').textContent = '';
  closeCurrencies(input);
  const group = input.closest('.currency-preferences');
  if (input.hasAttribute('data-add-currency')) {
    input.value = '';
    const selected = group.querySelector('[name=selected_currencies]').value.split(',');
    if (!selected.includes(code)) {
      updateCurrencySelection(group, [...selected, code]);
      group.querySelector('.currency-announcement').textContent = `${code} added.`;
    }
    return;
  }
  const value = picker.querySelector('input[type=hidden]');
  value.value = code;
  input.dataset.selected = code;
  input.value = currencyLabel(code);
  if (group) updateCurrencySelection(group, group.querySelector('[name=selected_currencies]').value);
  value.dispatchEvent(new Event('change',{bubbles:true}));
}
document.addEventListener('focusin', e=>{
  const input=e.target;
  if (input.matches?.('.currency-query')) {
    const committed = input.parentElement.querySelector('input[type=hidden]')?.value;
    showCurrencies(input, committed ? '' : input.value);
    input.select();
  }
});
document.addEventListener('input', e=>{
  const input=e.target;
  if (!input.matches?.('.currency-query')) return;
  const value = input.parentElement.querySelector('input[type=hidden]');
  if (value) {
    value.value = '';
    input.setCustomValidity('Select a currency from the list.');
  }
  showCurrencies(input,input.value);
});
document.addEventListener('pointerdown', e=>{
  if (e.target.closest('.currency-options [data-code][role=option]')) e.preventDefault();
});
document.addEventListener('click', e=>{
  const remove = e.target.closest('[data-remove-currency]');
  if (remove) {
    const group = remove.closest('.currency-preferences');
    const selected = group.querySelector('[name=selected_currencies]').value.split(',');
    const position = [...group.querySelectorAll('[data-remove-currency]')].indexOf(remove);
    const code = remove.dataset.removeCurrency;
    updateCurrencySelection(group, selected.filter(item => item !== code));
    const remaining = group.querySelectorAll('[data-remove-currency]');
    (remaining[Math.min(position, remaining.length - 1)] || group.querySelector('[data-add-currency]')).focus();
    group.querySelector('.currency-announcement').textContent = `${code} removed.`;
    return;
  }
  const option=e.target.closest('.currency-options [data-code][role=option]');
  if (option?.dataset.code) chooseCurrency(option.closest('.currency-picker').querySelector('.currency-query'),option.dataset.code);
  else if(e.target.matches?.('.currency-query') && e.target.getAttribute('aria-expanded') === 'false') {
    const committed = e.target.parentElement.querySelector('input[type=hidden]')?.value;
    showCurrencies(e.target, committed ? '' : e.target.value);
  }
});
document.addEventListener('focusout', e=>{
  const input=e.target;
  if (!input.matches?.('.currency-query')) return;
  const picker=input.parentElement;
  if (input.hasAttribute('data-add-currency')) {
    input.value = '';
    picker.querySelector('[role=status]').textContent = '';
  } else if (!picker.querySelector('input[type=hidden]').value) {
    const matches=matchingCurrencies(input.value);
    const exact=currencies.get(input.value.trim().toUpperCase());
    if (input.value.trim() && (exact || matches.length===1)) chooseCurrency(input,(exact||matches[0]).code);
  }
  closeCurrencies(input);
});
document.addEventListener('keydown', e=>{
  const input=e.target;
  if (!input.matches?.('.currency-query') || e.isComposing) return;
  const committed = input.parentElement.querySelector('input[type=hidden]')?.value;
  const expanded = input.getAttribute('aria-expanded') === 'true';
  const adding = input.hasAttribute('data-add-currency');
  if(e.key==='Escape' && (expanded || (adding ? input.value : !committed))){
    e.preventDefault();
    if (adding) {
      input.value = '';
      input.parentElement.querySelector('[role=status]').textContent = '';
      closeCurrencies(input);
    } else chooseCurrency(input,input.dataset.selected);
    return;
  }
  if(!['ArrowDown','ArrowUp','Enter'].includes(e.key))return;
  if(!expanded){
    if(e.key==='Enter') {
      if (!committed && input.value.trim()) e.preventDefault();
      return;
    }
    showCurrencies(input, committed ? '' : input.value);
  }
  e.preventDefault();
  const options=[...input.parentElement.querySelectorAll('[role=option]')];
  if(!options.length)return;
  const old=options.findIndex(o=>o.getAttribute('aria-selected')==='true');
  if(e.key==='Enter'){
    if (old < 0 && (committed || !input.value.trim())) closeCurrencies(input);
    else chooseCurrency(input, options[Math.max(old,0)].dataset.code);
    return;
  }
  const index=e.key==='ArrowDown'?Math.min(old+1,options.length-1):old<0?options.length-1:Math.max(old-1,0);
  options.forEach((o,i)=>o.setAttribute('aria-selected',String(i===index)));
  input.setAttribute('aria-activedescendant',options[index].id);
  options[index].scrollIntoView({block:'nearest'});
});
document.addEventListener('reset', e => {
  if (e.defaultPrevented) return;
  for (const input of e.target.querySelectorAll('.currency-query')) {
    closeCurrencies(input);
    input.setCustomValidity('');
    input.parentElement.querySelector('[role=status]').textContent = '';
    const code = input.dataset.initial;
    if (code) {
      input.dataset.selected = code;
      const value = input.parentElement.querySelector('input[type=hidden]');
      value.value = code;
      if (value.name === 'currency') setInputCurrency(value.form.querySelector('[data-money]'), code);
    }
  }
  for (const group of e.target.querySelectorAll('.currency-preferences')) {
    const field = group.querySelector('[name=selected_currencies]');
    updateCurrencySelection(group, field.dataset.initial);
    group.querySelector('.currency-announcement').textContent = '';
  }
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

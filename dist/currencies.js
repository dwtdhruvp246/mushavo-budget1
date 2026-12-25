'use strict';

const searchKey = value => value.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim();
let currencySearch;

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
function currencySearchField(label, attributes, valueField, hint, placeholder='Search by country, name or code') {
  const id = 'currency-choice-' + (++currencyControlId);
  return `<div class="currency-picker"><label for="${id}">${safe(label)}</label>
    <small class="currency-hint" id="${id}-hint">${hint}</small>
    <input id="${id}" aria-describedby="${id}-hint" type="text" class="currency-query" ${attributes}
     role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="${id}-list"
     autocomplete="off" spellcheck="false" placeholder="${safe(placeholder)}">
    ${valueField}
    <div class="currency-options" role="listbox" aria-label="${safe(label)}" id="${id}-list" hidden></div>
    <small class="currency-feedback" role="status"></small></div>`;
}
function currencyPicker(label, name, selected, preferredCodes, {budgetOnly=false}={}) {
  const [code = defaultBudgetingCurrency] = supportedCurrencyCodes([selected]);
  const preferred = supportedCurrencyCodes(preferredCodes).join(',');
  const hint = budgetOnly ? 'Change your budgeting currencies in Settings.' : 'Search by country, currency name or code.';
  return currencySearchField(label,
    `data-initial="${code}" data-selected="${code}" data-preferred="${preferred}" ${budgetOnly?'data-budget-only ':''}value="${safe(currencyLabel(code))}" required`,
    `<input type="hidden" name="${safe(name)}" value="${code}">`, hint);
}
function currencyChips(codes) {
  return codes.map((code, index) => `<li><span><b>${code}</b> · ${safe(currencies.get(code).name)}</span>
    ${index === 0 ? '<small>Default</small>' : `<button type="button" data-remove-currency="${code}" aria-label="Remove ${safe(currencyLabel(code))}">×</button>`}</li>`).join('');
}
function currencyPreferencesFields(defaultCode, selectedCodes, addPlaceholder) {
  const codes = budgetingCurrencyCodes(defaultCode, selectedCodes);
  const value = codes.join(',');
  return `<div class="currency-preferences">
    ${currencyPicker('Default budgeting currency', 'currency', codes[0], codes)}
    ${currencySearchField('Add currency', 'data-add-currency', '', 'Optional. Choose a search result to add a currency.',addPlaceholder)}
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
    // Chip buttons and direct list selections do not emit native input events.
    field.dispatchEvent(new Event('change',{bubbles:true}));
  }
  group.querySelector('[data-selected]').dataset.preferred = value;
}
function matchingCurrencies(query, preferredCodes = []) {
  if (!currencySearch) {
    const regionNames = new Intl.DisplayNames('en', {type:'region'});
    currencySearch = [...currencies.values()].map(item => ({
      ...item, search:searchKey([item.code, item.name, ...item.regions.flatMap(r => [r, regionNames.of(r)])].join(' '))
    }));
  }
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
function currencyOptions(input, query) {
  const preferred = supportedCurrencyCodes(input.dataset.preferred);
  const matches = matchingCurrencies(query, preferred);
  return input.hasAttribute('data-budget-only') ? matches.filter(item=>preferred.includes(item.code)) : matches;
}
function showCurrencies(input, query) {
  const picker = input.parentElement;
  const list = picker.querySelector('[role=listbox]');
  let matches = currencyOptions(input, query);
  let feedback = input.hasAttribute('data-budget-only') ? 'No matching budgeting currency.' : 'No matching currency. Try a country, currency name or code.';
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
function chooseCurrency(input, code, restore=false) {
  if (!currencies.has(code)) return;
  // Escape can restore the original value on a bill written in a former budgeting currency.
  if (input.hasAttribute('data-budget-only') && !supportedCurrencyCodes(input.dataset.preferred).includes(code)
    && !(restore && code===input.dataset.initial)) return;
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
    const matches=currencyOptions(input,input.value);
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
    } else chooseCurrency(input,input.dataset.selected,true);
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

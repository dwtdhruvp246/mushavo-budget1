'use strict';

const accountChoices=accounts=>accounts.map(a=>[a.id,a.name+' · '+a.currency]);

function accountBalance(account, movements, asOf = today()) {
  const opening = account.balance_date<=asOf ? minorUnits(account.opening,account.currency) : 0n;
  const total = movements.filter(m=>m.account_id===account.id && !m.reversal && m.value_date<=asOf)
    .reduce((sum,m)=>sum+minorUnits(m.amount,account.currency),opening);
  return decimalAmount(total,account.currency);
}
function cashBalances() {
  const {accounts,movements,rateSnapshot,ratesLoading}=data;
  if(!accounts.length)return workspaceEmpty('Add your first cash, bank or mobile money account.');
  const target=myBudgetingCurrencies()[0];
  const byAccount = groupRows(movements, movement => movement.account_id);
  const asOf = today();
  const rows=accounts.map(account=>{
    const balance=accountBalance(account,byAccount.get(account.id) || [],asOf);
    let detail=money(balance,account.currency);
    if(account.currency!==target && !ratesLoading) {
      const estimate=exchangeValue(balance,account.currency,target,rateSnapshot);
      detail+=' · '+(estimate===null?target+' estimate unavailable':'Estimated '+money(estimate,target));
    }
    return line(account.name+' · '+account.kind,detail);
  });
  if(accounts.some(a=>a.currency!==target))rows.push(ratesLoading
    ? '<p role="status">Loading exchange rates…</p>' : exchangeRateNote(rateSnapshot,exchangeDate(rateSnapshot)));
  return rows.join('');
}

const cashPeriods=['All','Daily','Weekly','Monthly','Yearly'];
const cashFilters=['All movements','Cash In','Cash Out','Transfers','Reversed'];
let cashView;
function cashState() {
  const key='mb.cashbook.'+(session?.user?.id||'')+'.'+data.w.id;
  if(cashView?.key!==key)cashView={key,account:localStorage.getItem(key),section:'Ledger',period:'All',
    anchor:today(),search:'',filter:'All movements',from:today().slice(0,7)+'-01',to:today(),report:null};
  return cashView;
}
function selectCashAccount(id) {
  const state=cashState();
  state.account=id;
  localStorage.setItem(state.key,id);
}
function cashAccount() {
  const accounts=data.accounts;
  return accounts.find(a=>a.id===cashState().account)||accounts.find(a=>!a.archived)||accounts[0];
}
const cashDate=(iso)=>new Date(iso+'T00:00:00Z');
const cashISO=date=>date.toISOString().slice(0,10);
function cashShift(iso,days) {
  const date=cashDate(iso);
  date.setUTCDate(date.getUTCDate()+days);
  return cashISO(date);
}
const cashDayFormat=new Intl.DateTimeFormat(undefined,{weekday:'short',day:'numeric',month:'short',year:'numeric',timeZone:'UTC'});
const cashMonthFormat=new Intl.DateTimeFormat(undefined,{month:'long',year:'numeric',timeZone:'UTC'});
const cashTimeFormat=new Intl.DateTimeFormat(undefined,{hour:'numeric',minute:'2-digit'});
function cashRange(period,anchor,step=0) {
  if(period==='All')return {from:'',to:'',label:'All entries'};
  const d=cashDate(anchor);
  if(period==='Monthly'||period==='Yearly') {
    d.setUTCDate(1);
    if(period==='Yearly')d.setUTCMonth(0);
    const months=period==='Yearly'?12:1;
    d.setUTCMonth(d.getUTCMonth()+months*step);
    const from=cashISO(d),label=period==='Yearly'?String(d.getUTCFullYear()):cashMonthFormat.format(d);
    d.setUTCMonth(d.getUTCMonth()+months);
    return {from,to:cashShift(cashISO(d),-1),label};
  }
  const weekly=period==='Weekly';
  const from=cashShift(anchor,(weekly?7:1)*step-(weekly?(d.getUTCDay()+6)%7:0));
  const to=weekly?cashShift(from,6):from;
  return {from,to,label:cashDayFormat.format(cashDate(from))+(weekly?' – '+cashDayFormat.format(cashDate(to)):'')};
}
function cashSummary(account,rows,from='',to='') {
  const s={opening:0n,starting:0n,in:0n,out:0n,transferIn:0n,transferOut:0n,closing:0n};
  if(!to||account.balance_date<=to) {
    s[from && account.balance_date<from?'opening':'starting']=minorUnits(account.opening,account.currency);
  }
  for(const row of rows) {
    if(row.reversal || (to && row.value_date>to))continue;
    const amount=minorUnits(row.amount,account.currency);
    if(from && row.value_date<from)s.opening+=amount;
    else if(row.transfer_id)s[amount<0n?'transferOut':'transferIn']+=amount<0n?-amount:amount;
    else s[amount<0n?'out':'in']+=amount<0n?-amount:amount;
  }
  s.closing=s.opening+s.starting+s.in-s.out+s.transferIn-s.transferOut;
  return s;
}
const cashFmt=(units,code)=>money(decimalAmount(units,code),code);
const cashEmpty=(title,message)=>`<div class="cb-empty"><h3>${safe(title)}</h3><p>${safe(message)}</p></div>`;
function cashButton(label,attr,value='',extra='') {
  const locked=data.w.suspended && ['account','cash','cb-archive','reverse'].includes(attr);
  return `<button type="button" ${locked?'disabled title="Workspace is read-only" ':''}data-${attr}="${safe(value)}" ${extra}>${attr==='cb-step'?'<span aria-hidden="true">'+safe(label)+'</span>':safe(label)}</button>`;
}
function cashOptions(items,selected) {
  return items.map(([value,label])=>`<option value="${safe(value)}"${value===selected?' selected':''}>${safe(label)}</option>`).join('');
}
function cashbook() {
  const state=cashState();
  return `<section class="cb-shell" id="cashbook-ledger"><header class="cb-bar"><div>
    <span class="cb-kicker">Personal money ledger</span><h1>Cashbook</h1><p>Personal · ${displayText(data.w.name?.trim()||'Personal budget')}</p>
    </div><div class="cb-actions">${installmentButton('Import statement','imports')}${installmentButton('Payday forecast','forecast')}${cashButton('Transfer','cash','Transfer')}${cashButton('Add account','account')}</div></header>
    <div class="cb-inner"><aside class="cb-notice"><b>Tracked balances</b><span>Balances update from Cash In, paid Payments, and transfers recorded in this Cashbook.</span></aside>
    <div class="cb-tabs" role="group" aria-label="Cashbook sections">${['Ledger','Accounts','Reports'].map(t=>cashButton(t,'cb-section',t,`aria-pressed="${state.section===t}"`)).join('')}</div>
    ${state.section==='Accounts'?cashAccounts():state.section==='Reports'?cashReports():cashLedger()}</div></section>`;
}
function cashLedger() {
  const account=cashAccount(),state=cashState();
  const balance=account?accountBalance(account,data.movements):null;
  const entries=cashEntries(account);
  const options=data.accounts.map(a=>[a.id,a.name+' · '+a.currency+(a.archived?' · Archived':'')]);
  return `<div class="cb-selection"><div class="cb-card cb-picker"><label>Cashbook account<select data-cb-account ${account?'':'disabled'}>${account?cashOptions(options,account.id):'<option>No accounts yet</option>'}</select></label>
    ${account && data.accounts.some(a=>a.currency!==myBudgetingCurrencies()[0])?`<details><summary>Currency estimates</summary><div id="workspace-exchange">${cashBalances()}</div></details>`:''}</div>
    <div class="cb-balance"><span>Tracked balance</span><strong ${balance?.startsWith('-')?'class="cb-negative"':''}>${account?money(balance,account.currency):'—'}</strong>
    <small>${account?safe(account.kind)+' · '+safe(account.currency):'Add your first account'}</small></div></div>
    <div class="cb-panel"><div class="cb-periods" role="group" aria-label="Ledger period">${cashPeriods.map(p=>cashButton(p,'cb-period',p,`aria-pressed="${p===state.period}"`)).join('')}</div>
    <div class="cb-periodbar">${cashButton('‹','cb-step','-1','aria-label="Previous period" '+(state.period==='All'?'disabled':''))}<b>${cashRange(state.period,state.anchor).label}</b>${cashButton('›','cb-step','1','aria-label="Next period" '+(state.period==='All'?'disabled':''))}</div>
    <div class="cb-filters"><label>Search entries<input type="search" data-cb-search value="${safe(state.search)}"></label>
    <label>Movement type<select data-cb-filter>${cashOptions(cashFilters.map(f=>[f,f]),state.filter)}</select></label><span id="cash-entry-count" class="cb-count" aria-live="polite">${entries.count}</span></div>
    ${entries.html}</div>`;
}
// The workspace loader replaces these snapshots after writes. Reuse their rendered rows
// while the user types or moves between periods, including each original running balance.
const cashIndexes=new WeakMap();
function cashIndex(account) {
  const previous=cashIndexes.get(data.movements);
  if(previous?.account===account && previous?.paymentSource===data.payments && previous?.billSource===data.bills)return previous;
  const rows=account?data.movements.filter(row=>row.account_id===account.id):[];
  rows.sort((a,b)=>a.value_date.localeCompare(b.value_date)||String(a.created_at||'').localeCompare(String(b.created_at||''))||String(a.id).localeCompare(String(b.id)));
  const payments=new Map(data.payments.map(p=>[p.id,p])),bills=new Map(data.bills.map(b=>[b.id,b]));
  let running=0n;
  const opening=account?minorUnits(account.opening,account.currency):0n;
  const entries=rows.map(row=>{
    const value=minorUnits(row.amount,account.currency),kind=row.transfer_id?'Transfers':value<0n?'Cash Out':'Cash In';
    if(!row.reversal)running+=value;
    const balance=running+(account.balance_date<=row.value_date?opening:0n);
    const payment=payments.get(row.payment_id),bill=payment&&bills.get(payment.bill_id);
    const note=(row.payment_id||row.source_name)?`<small>${displayText(bill?.name||row.source_name||'Payment')} · Due ${safe(payment?.due_date||row.source_due_date||'—')}</small>`:'';
    const badge=row.reversal?'Reversed':row.transfer_id?(value<0n?'Transfer Out':'Transfer In'):kind;
    const html=`<div class="cb-row ${row.reversal?'cb-reversed':''}"><div class="cb-details"><b>${displayText(row.label)}</b>
      <span class="cb-badge">${badge}</span> ${row.created_at?`<time datetime="${safe(row.created_at)}">${cashTimeFormat.format(new Date(row.created_at))}</time>`:''}
      ${row.category?`<small>${displayText(row.category)}</small>`:''}${row.notes?`<small>${displayText(row.notes)}</small>`:''}${note}
      ${note&&!bill?'<small>Payment history unavailable</small>':''}${row.reversal?`<small>Reason · ${displayText(row.reversal)}</small>`:''}
      <div class="cb-row-actions">${bill?cashButton('Payment history','cb-history',payment.id):''}${row.reversal?'':cashButton('Reverse','reverse',row.id)}</div></div>
      <div class="cb-in"><span class="cb-amount-label">Cash In</span>${!row.reversal&&value>0n?cashFmt(value,account.currency):'—'}</div>
      <div class="cb-out"><span class="cb-amount-label">Cash Out</span>${!row.reversal&&value<0n?cashFmt(-value,account.currency):'—'}<small>Balance ${cashFmt(balance,account.currency)}</small></div></div>`;
    return {row,kind,html,search:[row.label,row.category,row.notes].filter(Boolean).join(' ').toLocaleLowerCase()};
  });
  const index={rows,entries,account,paymentSource:data.payments,billSource:data.bills};
  cashIndexes.set(data.movements,index);
  return index;
}
function cashEntries(account) {
  const state=cashState(),range=cashRange(state.period,state.anchor);
  const index=cashIndex(account),groups=new Map();
  let count=0;
  const needle=state.search.toLocaleLowerCase().trim();
  for(const {row,kind,html,search} of index.entries) {
    if((range.from && row.value_date<range.from)||(range.to && row.value_date>range.to))continue;
    if(state.filter!=='All movements' && (state.filter==='Reversed'?!row.reversal:row.reversal||kind!==state.filter))continue;
    if(needle && !search.includes(needle))continue;
    if(!groups.has(row.value_date))groups.set(row.value_date,[]);
    groups.get(row.value_date).push(html);
    count++;
  }
  const countText=n=>n+(n===1?' entry':' entries');
  const groupsHTML=[...groups.entries()].reverse().map(([date,g])=>`<div class="cb-day"><b>${cashDayFormat.format(cashDate(date))}</b><span>${countText(g.length)}</span></div>${g.reverse().join('')}`).join('');
  const periodKey=range.from+'/'+range.to;
  if(index.period!==periodKey) {
    index.summary=account?cashSummary(account,index.rows,range.from,range.to):null;
    index.period=periodKey;
  }
  const summary=index.summary;
  return {count:countText(count),html:`<div id="cash-entries"><div class="cb-table-head"><b>Date and details</b><b class="cb-in">Cash In</b><b class="cb-out">Cash Out</b></div>
    ${groupsHTML|| (account?cashEmpty('No matching entries','Change the period or add a Cashbook movement.'):cashEmpty('No Cashbook account','Add an account to start your ledger.'))}
    <div class="cb-entry-actions">${cashButton('+ Cash In','cash','Cash In')}${cashButton('− Cash Out','cash','Cash Out')}</div>
    ${summary?`<div class="cb-totals">${[['Cash In','in'],['Cash Out','out'],['Balance','closing']].map(([label,key])=>`<div>${label}<b>${cashFmt(summary[key],account.currency)}</b></div>`).join('')}</div>
    <div class="cb-subtotal">${range.from?'Previous balance':'Starting balance'} <b>${cashFmt(range.from?summary.opening:summary.starting,account.currency)}</b></div>
    ${summary.transferIn||summary.transferOut?`<div class="cb-subtotal">Transfers in / out <b>${cashFmt(summary.transferIn,account.currency)} / ${cashFmt(summary.transferOut,account.currency)}</b></div>`:''}`:''}</div>`};
}
function cashAccounts() {
  const byAccount=groupRows(data.movements,m=>m.account_id||null);
  const legacy=byAccount.get(null)||[];
  const earlier=legacy.length?`<details class="cb-legacy"><summary>Earlier entries without an account (${legacy.length})</summary>
    ${legacy.map(m=>line(m.label,m.value_date+' · '+money(m.amount,m.currency)+(m.reversal?' · Reversed · '+m.reversal:''),m.reversal?'':cashButton('Reverse','reverse',m.id))).join('')}</details>`:'';
  return `<section class="cb-panel"><div class="cb-section-head"><div><span class="cb-kicker">Money locations</span><h2>Cashbook accounts</h2><p>Track the money you hold in each account manually.</p></div>${cashButton('Add account','account')}</div>
    <div class="cb-grid">${data.accounts.map(a=>`<article class="cb-card cb-account ${a.archived?'cb-archived':''}"><div><span class="cb-badge">${a.archived?'Archived':'Active'}</span><h3>${displayText(a.name)}</h3><p>${safe(a.kind)} · ${safe(a.currency)}</p><small>Starting ${money(a.opening,a.currency)} on ${safe(a.balance_date)}</small></div><div><small>Tracked balance</small><strong>${money(accountBalance(a,byAccount.get(a.id)||[]),a.currency)}</strong>${a.archived?'':cashButton('Archive','cb-archive',a.id)}</div></article>`).join('')||cashEmpty('No accounts created','Add an account to start tracking your money.')}</div>${earlier}</section>`;
}
function cashReports() {
  const state=cashState(),period=state.report;
  const byAccount=groupRows(data.movements,m=>m.account_id);
  return `<section class="cb-panel"><span class="cb-kicker">Period report</span><h2>Cash flow by account</h2><p>Each account is shown in its own currency. Transfers are listed separately.</p>
    ${form('cash-report',field('From','from','date',`value="${safe(state.from)}"`)+field('To','to','date',`value="${safe(state.to)}"`),'Run report',true)}
    ${!period?cashEmpty('Choose a report period','Select your dates and run the report.'):`<div class="cb-grid">${data.accounts.map(a=>{
      const s=cashSummary(a,byAccount.get(a.id)||[],period.from,period.to);
      const labels=[['Opening','opening'],...(s.starting?[['Starting balance added','starting']]:[]),['Cash In','in'],['Cash Out','out'],['Transfers In','transferIn'],['Transfers Out','transferOut'],['Closing','closing']];
      return `<article class="cb-card cb-report"><header><div><span class="cb-kicker">${safe(a.currency)}</span><h3>${displayText(a.name)}</h3></div><strong>${cashFmt(s.closing,a.currency)}</strong></header><dl>${labels.map(([label,key])=>`<div><dt>${label}</dt><dd>${cashFmt(s[key],a.currency)}</dd></div>`).join('')}</dl></article>`;
    }).join('')||cashEmpty('No accounts created','Add an account to start tracking your money.')}</div>`}</section>`;
}

function unlinkedPayments() {
  const linked=new Set(data.movements.filter(m=>!m.reversal&&m.payment_id).map(m=>m.payment_id));
  const bills=new Map(data.bills.map(b=>[b.id,b]));
  return data.payments.filter(p=>!p.voided_at&&!linked.has(p.id)&&bills.has(p.bill_id))
    .sort((a,b)=>b.paid_date.localeCompare(a.paid_date)||String(b.created_at||'').localeCompare(String(a.created_at||'')))
    .map(payment=>({payment,bill:bills.get(payment.bill_id)}));
}
function paymentChoices(items,code) {
  return items.filter(({bill})=>bill.currency===code).map(({bill,payment})=>[payment.id,
    bill.name+' · '+payment.paid_date+' · '+money(payment.amount,code)+' · Due '+(payment.due_date||'—')]);
}
function cashDialog(eyebrow,title,body) {
  modal(`<span class="cb-kicker">${safe(eyebrow)}</span>${safe(title)}`,`<div class="cb-dialog">${body}</div>`);
  const close=dlg.querySelector?.('[data-close]');
  if(close)close.textContent='Close';
}
function cashShow() {
  const shell=document.getElementById('cashbook-ledger');
  if(!shell)return;
  const active=document.activeElement;
  const attribute=active && shell.contains(active) && [...active.attributes].find(a=>a.name.startsWith('data-cb-'));
  shell.outerHTML=cashbook();
  if(attribute)document.getElementById('cashbook-ledger')?.querySelector('['+attribute.name+'="'+CSS.escape(attribute.value)+'"]')?.focus({preventScroll:true});
}
function cashOpenAccount() {
  const codes=myBudgetingCurrencies();
  cashDialog('Cashbook account','Add an account',form('cash-account',hidden('key',crypto.randomUUID())+field('Account name','name','text','maxlength="80"')
    +select('Account type','kind',['Cash','Bank','Mobile money','Other'])+select('Currency','currency',codes)
    +amountInput('Starting balance','opening',codes[0],{value:'0',positive:false})
    +field('Balance date','balance_date','date',`value="${today()}"`),'Save account'));
}
const cashNotes='<label>Notes <textarea name="notes" maxlength="1000" rows="3"></textarea></label>';
const cashSelect=(label,name,items,selected)=>`<label>${label}<select required name="${name}">${cashOptions(items,selected)}</select></label>`;
function cashPaymentPreview(account,pair) {
  if(!pair)return cashEmpty('No eligible paid payments','Record a payment in this currency or choose another account.');
  const {bill,payment}=pair;
  const debit=-minorUnits(payment.amount,account.currency);
  const duplicates=data.movements.filter(m=>m.account_id===account.id && !m.payment_id && !m.source_name && !m.transfer_id && !m.reversal &&
    m.currency===account.currency && m.value_date===payment.paid_date && minorUnits(m.amount,m.currency)===debit);
  return `<aside class="cb-preview"><b>${displayText(bill.name)}</b><strong>${money(payment.amount,account.currency)}</strong>
    <span>Paid ${safe(payment.paid_date)} · Due ${safe(payment.due_date)}</span><span>From ${displayText(account.name)}</span></aside>
    ${duplicates.length?`<div class="cb-warning"><b>Matching manual Cash Out</b><p>A debit with this date, amount and currency already exists. Link it to this payment to avoid recording the expense twice.</p>
    ${duplicates.length===1?hidden('convert',duplicates[0].id):cashSelect('Existing debit','convert',duplicates.map(m=>[m.id,m.label+' · '+m.value_date+' · '+money(m.amount,m.currency)]))}
    <label><input type="checkbox" required name="conversion">Convert the existing Cash Out to a linked payment.</label></div>`:''}`;
}
function cashFormPayment(account,selected) {
  const payments=unlinkedPayments(),choices=paymentChoices(payments,account.currency);
  const id=choices.some(([key])=>key===selected)?selected:choices[0]?.[0];
  const pair=id&&payments.find(item=>item.payment.id===id);
  return cashSelect('Paid payment','payment',choices.length?choices:[['','No paid payments in '+account.currency]],id)+`<div data-cb-preview>${cashPaymentPreview(account,pair)}</div>`;
}
function openCashForm(kind,selectedId) {
  const accounts=data.accounts.filter(a=>!a.archived),previous=cashAccount();
  const account=accounts.find(a=>a.id===(selectedId||previous?.id))||accounts[0];
  if(!account) {
    cashState().section='Accounts';
    cashShow();
    return cashOpenAccount();
  }
  const transfer=kind==='Transfer';
  if(transfer&&accounts.length<2)return cashDialog('Internal movement','Transfer between accounts','<p>Add a second active account to record a transfer.</p>'+cashButton('Add account','account'));
  const others=accounts.filter(a=>a.id!==account.id);
  const key=hidden('key',crypto.randomUUID())+hidden('kind',kind);
  let body=key+cashSelect(transfer?'From account':'Account','account',accountChoices(accounts),account.id);
  if(transfer) {
    const dest=others[0];
    body+=cashSelect('To account','target',accountChoices(others),dest.id)
      +amountInput('Amount sent','amount',account.currency)+amountInput('Amount received','received',dest.currency)
      +field('Date','date','date',`value="${today()}"`)
      +field('Description','label','text','maxlength="160" value="Account transfer"')+cashNotes;
    cashDialog('Internal movement','Transfer between accounts',form('cash-movement',body,'Save transfer'));
    const f=dlg.querySelector?.('form');
    if(f)cashSyncTransfer(f);
    return;
  }
  const tabs=`<div class="cb-modes" role="group" aria-label="Movement kind">${['Cash In','Cash Out'].map(t=>cashButton(t,'cb-mode',t,`aria-pressed="${t===kind}"`)).join('')}</div>`;
  if(kind==='Cash Out')body+=`<div data-cb-paid>${cashFormPayment(account)}</div>`;
  else body+=amountInput('Amount','amount',account.currency)+field('Date','date','date',`value="${today()}"`)
    +field('Description','label','text','maxlength="160"')+'<label>Category <input name="category" maxlength="80"></label>';
  cashDialog('Cashbook movement','Add '+kind,tabs+form('cash-movement',body+cashNotes,'Save '+kind));
  const f=dlg.querySelector?.('form');
  if(f&&kind==='Cash In')cashSetInPrecision(f.elements.amount,account.currency);
}
function cashSetInPrecision(input,currency) {
  setInputCurrency(input,currency);
  input.min=currencies.get(currency).digits===0?'1':'0.01';
}
function cashSyncTransfer(f) {
  const els=f.elements,source=data.accounts.find(a=>a.id===els.account.value),dest=data.accounts.find(a=>a.id===els.target.value);
  if(!source||!dest)return;
  setInputCurrency(els.amount,source.currency);
  setInputCurrency(els.received,dest.currency);
  const same=source.currency===dest.currency;
  if(els.received.readOnly&&!same)els.received.value='';
  els.received.readOnly=same;
  if(same)els.received.value=els.amount.value;
}
document.addEventListener('change',e=>{
  const el=e.target,attr=el.dataset||{};
  if('cbAccount' in attr){selectCashAccount(el.value);return cashShow();}
  if('cbFilter' in attr){cashState().filter=el.value;return cashShow();}
  const f=el.form;
  if(f?.dataset.form!=='cash-movement')return;
  const account=data.accounts.find(a=>a.id===f.elements.account.value);
  if(!account)return;
  const kind=f.elements.kind.value;
  if(kind==='Cash Out'&&el.name==='account')f.querySelector('[data-cb-paid]').innerHTML=cashFormPayment(account);
  if(kind==='Cash Out'&&el.name==='payment')f.querySelector('[data-cb-preview]').innerHTML=cashPaymentPreview(account,unlinkedPayments().find(p=>p.payment.id===el.value));
  if(kind==='Cash In'&&el.name==='account')cashSetInPrecision(f.elements.amount,account.currency);
  if(kind==='Transfer'&&['account','target'].includes(el.name)) {
    if(el.name==='account') {
      const target=f.elements.target;
      target.innerHTML=cashOptions(accountChoices(data.accounts.filter(a=>!a.archived&&a.id!==account.id)),target.value);
    }
    cashSyncTransfer(f);
  }
});
document.addEventListener('input',e=>{
  const el=e.target;
  if('cbSearch' in (el.dataset||{})) {
    cashState().search=el.value;
    const entries=document.getElementById('cash-entries');
    if(entries) {
      const result=cashEntries(cashAccount());
      entries.outerHTML=result.html;
      document.getElementById('cash-entry-count').textContent=result.count;
    }
  }
  if(el.name==='amount'&&el.form?.dataset.form==='cash-movement'&&el.form.elements.kind.value==='Transfer')cashSyncTransfer(el.form);
});
document.addEventListener('click',async e=>{
  const button=e.target.closest('button');
  if(!button)return;
  const a=button.dataset;
  if('account' in a)return cashOpenAccount();
  if('cash' in a)return openCashForm(a.cash);
  if('cbMode' in a)return openCashForm(a.cbMode,dlg.querySelector('form').elements.account.value);
  if('cbSection' in a){cashState().section=a.cbSection;return cashShow();}
  if('cbPeriod' in a){Object.assign(cashState(),{period:a.cbPeriod,anchor:today()});return cashShow();}
  if('cbStep' in a){const s=cashState();s.anchor=cashRange(s.period,s.anchor,Number(a.cbStep)).from;return cashShow();}
  if('cbArchive' in a) {
    const account=data.accounts.find(x=>x.id===a.cbArchive);
    if(account)cashDialog('Cashbook account','Archive Cashbook account?',form('cash-archive',hidden('account',account.id)+`<p>Archive <b>${displayText(account.name)}</b>? Its entries and balances will remain available in your ledger and reports.</p>`,'Archive account'));
  }
  if('reverse' in a) {
    const m=data.movements.find(row=>row.id===a.reverse);
    if(m)cashDialog('Preserve history','Reverse Cashbook entry',form('cash-reverse',hidden('id',m.id)+`<p><b>${displayText(m.label)}</b><br>${minorUnits(m.amount,m.currency)>0n?'+':''}${money(m.amount,m.currency)} · ${safe(m.value_date)}</p>${m.transfer_id?'<p>Both sides of this transfer will be reversed.</p>':''}`
      +'<label>Reason <textarea name="reason" required minlength="3" maxlength="500"></textarea></label>','Reverse entry'));
  }
  if('cbHistory' in a) {
    const payment=data.payments.find(p=>p.id===a.cbHistory);
    if(!payment)return notify('Payment history unavailable.');
    const id=data.w.id;
    history.pushState(null,'',workspaceUrl('Payments'));
    await showWorkspaceSection({navigation:true,scrollTop:true});
    if(data?.w.id!==id||tab()!=='Payments')return;
    if(data.bills?.some(b=>b.id===payment.bill_id)&&data.payments?.some(p=>p.id===payment.id))showDetail(payment.bill_id,payment.due_date);
    else notify('Payment history unavailable.');
  }
});
pageForms.set('cash-report',async(type,v)=>{
  if(!v.from||!v.to||v.from>v.to)throw Error('Choose an end date on or after the start date.');
  Object.assign(cashState(),{from:v.from,to:v.to,report:{from:v.from,to:v.to}});
  cashShow();
});
const cashRefreshes=new WeakMap();
async function cashSaved(scope,currentForm,resource,message,selectedAccount,openLedger=false) {
  const current=data;
  if(!current || current.w.id!==scope.w.id || current.userId!==scope.userId)return;
  const isSelected=()=>current===data && (!wantedWorkspaceId() || wantedWorkspaceId()===scope.w.id);
  if(isSelected()) {
    if(selectedAccount)selectCashAccount(selectedAccount);
    if(openLedger)cashState().section='Ledger';
    if(dlg.open && dlg.contains(currentForm))dlg.close();
    notify(message);
  }
  // Only the changed table needs a fresh read. An older response cannot replace
  // a newer write's snapshot or render over another workspace during navigation.
  if(!cashRefreshes.has(current))cashRefreshes.set(current,new Map());
  const revisions=cashRefreshes.get(current),revision=Symbol(resource);
  revisions.set(resource,revision);
  try {
    if(isSelected() && !freshWorkspace())return await showWorkspaceSection({refresh:true});
    await current.pending.get(resource)?.catch(()=>{});
    const rows=await readWorkspaceResource(resource,current);
    if(revisions.get(resource)!==revision)return;
    current[resource]=rows;
    if(isSelected() && tab()==='Cashbook')cashShow();
  } catch(error) {
    if(revisions.get(resource)!==revision || current!==data)return;
    delete current[resource];
    if(isSelected() && !redirectSessionError(error))await showWorkspaceSection();
  }
}
pageForms.set('cash-account',async(type,v,f)=>{
  const name=v.name.trim(),scope=data;
  if(!name)throw Error('Enter an account name.');
  if(!myBudgetingCurrencies().includes(v.currency))throw Error('Choose an enabled workspace currency.');
  const id=await rpc('create_cashbook_account',{p_request_id:v.key,p_workspace:scope.w.id,p_name:name,p_kind:v.kind,
    p_currency:v.currency,p_opening:v.opening,p_balance_date:v.balance_date});
  await cashSaved(scope,f,'accounts','Cashbook account created.',id,true);
});
pageForms.set('cash-movement',async(type,v,f)=>{
  const scope=data;
  if(v.convert&&!v.conversion)throw Error('Confirm conversion of the existing Cash Out.');
  await rpc('save_cashbook_entry',{p_request_id:v.key,p_account:v.account,p_kind:v.kind,p_amount:v.amount||null,p_date:v.date||null,
    p_label:v.label?.trim()||null,p_payment:v.payment||null,p_target:v.target||null,p_received:v.received||null,
    p_notes:v.notes?.trim()||null,p_category:v.category?.trim()||null,p_convert:v.convert||null});
  await cashSaved(scope,f,'movements',v.kind+' saved.',v.account);
});
pageForms.set('cash-archive',async(type,v,f)=>{
  const scope=data;
  await rpc('archive_cashbook_account',{p_account:v.account});
  await cashSaved(scope,f,'accounts','Cashbook account archived.');
});
pageForms.set('cash-reverse',async(type,v,f)=>{
  const scope=data;
  await rpc('reverse_cash',{p_id:v.id,p_reason:v.reason.trim()});
  await cashSaved(scope,f,'movements','Cashbook entry reversed.');
});

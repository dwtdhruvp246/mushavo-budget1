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
const cashEntryDate=new Intl.DateTimeFormat(undefined,{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'});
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
// Use the server's clock for the trial, including on a phone with an incorrect date.
function cashTrialMs(access) {
  const elapsed=Math.max(0,Date.now()-(access.checkedAt??Date.now()));
  return Date.parse(access.expires_at)-Date.parse(access.server_time)-elapsed;
}
function cashEnabled() {
  const access=data?.cashAccess;
  return access?.allowed===true && !data.w.suspended && (access.reason!=='trial' || cashTrialMs(access)>0);
}
function requireCashAccess() {
  if(!cashEnabled())throw Error('Cashbook is read-only. Check your plan or Family membership.');
}
let cashDeadline;
function cashNotice() {
  const access=data.cashAccess,scope=data;
  if(cashDeadline)clearTimeout(cashDeadline);
  if(!cashEnabled()) {
    cashState().report=null;
    const message=data.w.suspended?'Workspace suspended':access?.reason==='expired'||access?.reason==='trial'?'Cashbook trial ended':'Cashbook is read-only';
    return '<aside class="cb-notice cb-trial"><b>'+message+'</b><span>You can still view entries and balances. A paid Personal plan or active Family membership unlocks Cashbook.</span>'+
      '<a href="/workspace?workspace='+encodeURIComponent(data.w.id)+'&amp;tab=Subscription">View plans</a></aside>';
  }
  if(access.reason!=='trial')return '';
  const ms=cashTrialMs(access),day=86400000,days=Math.max(1,Math.ceil(ms/day));
  if(typeof setTimeout==='function')cashDeadline=setTimeout(()=>{
    if(data===scope && tab()==='Cashbook' && data.cashAccess===access)cashShow();
  },Math.max(25,ms-(days-1)*day+5));
  return '<aside class="cb-notice cb-trial"><b>Cashbook trial · '+days+(days===1?' day':' days')+' left</b>'+
    '<span>After 30 days you can still view your history and balances. Keep full access with Personal or an active Family membership.</span>'+
    '<a href="/workspace?workspace='+encodeURIComponent(data.w.id)+'&amp;tab=Subscription">View plans</a></aside>';
}
async function checkCashAccess(scope) {
  const next=await readWorkspaceResource('cashAccess',scope);
  if(scope!==data || scope.userId!==session?.user?.id || tab()!=='Cashbook')return false;
  scope.cashAccess=next;
  return true;
}
// A user can accept a Family invitation or renew a plan in another tab.
document.addEventListener('visibilitychange',async()=>{
  if(document.hidden || !data?.cashAccess || !document.getElementById('cashbook-ledger'))return;
  try { if(await checkCashAccess(data))cashShow(); }
  catch(error) { if(!redirectSessionError(error))notify('Could not check Cashbook access. Refresh to try again.'); }
});
const cashEmpty=(title,message)=>`<div class="cb-empty"><h3>${safe(title)}</h3><p>${safe(message)}</p></div>`;
function cashButton(label,attr,value='',extra='') {
  const locked=['account','cash','cb-archive','reverse','cb-edit'].includes(attr) && !cashEnabled();
  return `<button type="button" ${locked?'disabled title="Workspace is read-only" ':''}data-${attr}="${safe(value)}" ${extra}>${attr==='cb-step'?'<span aria-hidden="true">'+safe(label)+'</span>':safe(label)}</button>`;
}
function cashOptions(items,selected) {
  return items.map(([value,label])=>`<option value="${safe(value)}"${value===selected?' selected':''}>${safe(label)}</option>`).join('');
}
function cashbook() {
  const state=cashState();
  const planner=(label,action)=>cashEnabled()?installmentButton(label,action):'<button type="button" disabled>'+label+'</button>';
  return `<section class="cb-shell" id="cashbook-ledger">
    <header class="cb-bar"><h1>Cashbook</h1>
      <details class="cb-more"><summary>More</summary>
        <div class="cb-actions">${planner('Import statement','imports')}${planner('Payday forecast','forecast')}${cashButton('Add account','account')}
          ${state.section==='Ledger'?'':cashButton('Transfer','cash','Transfer')}</div>
        <details class="cb-help"><summary>Cashbook help</summary>
          <p>Select an entry to see details. Use Cash Out for Personal payments and Family bills assigned to you.</p>
          <p>Balance today tracks this account through today. Balance after includes every active movement up to that entry. Closing balance covers the selected dates. Transfers change the balance and are listed separately.</p>
        </details>
      </details>
    </header>
    <div class="cb-inner">${cashNotice()}
      <div class="cb-tabs" role="group" aria-label="Cashbook sections">${['Ledger','Accounts','Reports'].map(t=>cashButton(t,'cb-section',t,`aria-pressed="${state.section===t}"`)).join('')}</div>
      ${state.section==='Accounts'?cashAccounts():state.section==='Reports'?cashReports():cashLedger()}</div></section>`;
}
function cashLedger() {
  const account=cashAccount(),state=cashState();
  const balance=account?accountBalance(account,data.movements):null;
  const entries=cashEntries(account),range=cashRange(state.period,state.anchor);
  const options=data.accounts.map(a=>[a.id,a.name+' · '+a.currency+(a.archived?' · Archived':'')]);
  const toggle=(name,title,open)=>cashButton(title,'cb-toggle',name,
    `class="cb-${name}-toggle" aria-controls="cb-${name}" aria-expanded="${!!open}"`);
  return `<div class="cb-ledger-head">
      <div class="cb-selection">
        <label>Account<select data-cb-account aria-label="Cashbook account" ${account?'':'disabled'}>${account?cashOptions(options,account.id):'<option>No accounts yet</option>'}</select></label>
        <div class="cb-balance"><span>Balance today</span><strong ${balance?.startsWith('-')?'class="cb-negative"':''}>${account?money(balance,account.currency):'—'}</strong></div>
      </div>
      ${account?.archived?'<p class="cb-unavailable">Archived account · Select an active account to record a movement.</p>':account?`<div class="cb-tools"><div class="cb-entry-actions">${cashButton('+ Cash In','cash','Cash In')}${cashButton('− Cash Out','cash','Cash Out')}</div>
        ${cashButton('Transfer','cash','Transfer')}</div>`:cashButton('Add your first account','account')}
    </div>
    ${account && data.accounts.some(a=>a.currency!==myBudgetingCurrencies()[0])?`<details class="cb-estimates"><summary>Currency estimates</summary><div id="workspace-exchange">${cashBalances()}</div></details>`:''}
    <div class="cb-panel cb-ledger">
      <div class="cb-controls">
        <select data-cb-range aria-label="Ledger period">${cashOptions(cashPeriods.map(p=>[p,p==='All'?'All dates':p]),state.period)}</select>
        ${toggle('search','Search',state.searchOpen)}${toggle('filter','Filters',state.filterOpen)}
        ${range.from?`<div class="cb-periodbar">${cashButton('‹','cb-step','-1','aria-label="Previous period"')}<b>${safe(range.label)}</b>${cashButton('›','cb-step','1','aria-label="Next period"')}</div>`:''}
      </div>
      <div class="cb-filters">
        <label id="cb-search" ${state.searchOpen?'':'hidden'}>Search entries<input type="search" data-cb-search value="${safe(state.search)}"></label>
        <label id="cb-filter" ${state.filterOpen?'':'hidden'}>Movement type<select data-cb-filter>${cashOptions(cashFilters.map(f=>[f,f]),state.filter)}</select></label>
      </div>
      ${entries.html}
    </div>`;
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
    const transfer=!!row.transfer_id,incoming=value>0n;
    const amount=cashFmt(incoming?value:-value,account.currency);
    const amountCell=(column,title,active,sign)=>`<div role="cell" class="cb-${column}${active?' cb-value':''}">${active?
      `<span class="cb-amount-label">${title}</span> <bdi>${sign}${amount}</bdi>`:'—'}</div>`;
    const sign=incoming?'+':'−';
    const html=`<div role="row" class="cb-row${row.reversal?' cb-reversed':''}">
      <div role="cell" class="cb-date"><time datetime="${safe(row.value_date)}">${cashEntryDate.format(cashDate(row.value_date))}</time></div>
      <div role="cell" class="cb-details">
        <button type="button" data-cb-details="${safe(row.id)}" aria-haspopup="dialog" aria-label="View details for ${safe(row.label)}">${displayText(row.label)}</button>
        ${row.reversal?'<span class="cb-badge">Reversed</span>':''}${row.edit_revision>0?'<small>Edited</small>':''}
        ${bill?cashButton('Payment history','cb-history',payment.id):row.payment_id?'<small>Linked payment</small>':row.source_name?'<small>Payment history unavailable</small>':''}
      </div>
      ${amountCell('in','Cash In',!row.reversal&&!transfer&&incoming,'<span class="cb-sign">+</span>')}
      ${amountCell('out','Cash Out',!row.reversal&&!transfer&&!incoming,'<span class="cb-sign">−</span>')}
      ${amountCell('transfer',incoming?'Transfer in':'Transfer out',!row.reversal&&transfer,sign)}
      <div role="cell" class="cb-running"><span class="cb-amount-label">Balance after</span> <bdi>${cashFmt(balance,account.currency)}</bdi></div>
    </div>`;
    return {row,kind,html,search:[row.label,row.category,row.notes].filter(Boolean).join(' ').toLocaleLowerCase()};
  });
  const index={rows,entries,account,paymentSource:data.payments,billSource:data.bills};
  cashIndexes.set(data.movements,index);
  return index;
}
// Totals are based on the unfiltered period. Transfers change the balance
// once, separately from ordinary cash movements, as in Cashbook Reports.
function cashTotals(account,s,range,filtered) {
  const fmt=n=>cashFmt(n,account.currency);
  const net=s.transferIn-s.transferOut;
  const line=(label,value)=>`<div class="cb-subtotal"><span>${label}</span><bdi>${fmt(value)}</bdi></div>`;
  const moved=s.transferIn!==0n||s.transferOut!==0n;
  return `<section class="cb-totals" id="cb-totals" tabindex="-1" aria-label="Ledger totals">
    <div class="cb-overview"><b>${range.from?safe(range.label):'All dates'} · ${filtered?'Full totals':'Totals'} · ${safe(account.currency)}</b>
      ${cashButton('Back to entries ↑','cb-jump','entries')}</div>
    ${filtered?'<p class="cb-total-note">Totals include hidden entries.</p>':''}
    ${range.from?line('Opening balance',s.opening):line('Starting balance',s.starting)}
    ${range.from && s.starting!==0n?line('Starting balance added · '+cashEntryDate.format(cashDate(account.balance_date)),s.starting):''}
    <div class="cb-sums">
      <b class="cb-sum-title">Period totals</b>
      <div class="cb-in"><span>Cash In</span> <bdi><span class="cb-sign">${s.in?'+':''}</span>${fmt(s.in)}</bdi></div>
      <div class="cb-out"><span>Cash Out</span> <bdi><span class="cb-sign">${s.out?'−':''}</span>${fmt(s.out)}</bdi></div>
      ${moved?`<div class="cb-transfer"><span>Net transfers</span> <bdi>${net>0n?'+':''}${fmt(net)}</bdi></div>`:''}
    </div>
    ${moved?`<div class="cb-transfer-split"><span>Transfers in <bdi>${s.transferIn?'+':''}${fmt(s.transferIn)}</bdi></span>
      <span>Transfers out <bdi>${s.transferOut?'−':''}${fmt(s.transferOut)}</bdi></span></div>`:''}
    <div class="cb-closing"><span>Closing balance${range.to?' · '+cashEntryDate.format(cashDate(range.to)):''}</span><bdi>${fmt(s.closing)}</bdi></div>
  </section>`;
}
function cashEntries(account) {
  const state=cashState(),range=cashRange(state.period,state.anchor);
  const index=cashIndex(account),visible=[];
  const needle=state.search.toLocaleLowerCase().trim(),byKind=state.filter!=='All movements';
  let total=0;
  for(const {row,kind,html,search} of index.entries) {
    if((range.from && row.value_date<range.from)||(range.to && row.value_date>range.to))continue;
    total++;
    if(byKind && (state.filter==='Reversed'?!row.reversal:row.reversal||kind!==state.filter))continue;
    if(needle && !search.includes(needle))continue;
    visible.push(html);
  }
  const periodKey=range.from+'/'+range.to;
  if(index.period!==periodKey) {
    index.summary=account?cashSummary(account,index.rows,range.from,range.to):null;
    index.period=periodKey;
  }
  const filtered=!!needle||byKind;
  const count=(filtered?visible.length+' of ':'')+total+(total===1?' entry':' entries');
  const heads=['Date','Description','Cash In','Cash Out','Transfer ±','Balance after'];
  return {count,html:`<div id="cash-entries">
    <div id="cb-entries-top" tabindex="-1" class="cb-overview">
      <span><span id="cash-entry-count" aria-live="polite">${count}</span>${total?' · Newest first':''}</span>
      ${account?cashButton('Totals ↓','cb-jump','totals'):''}</div>
    ${filtered?`<div class="cb-scope"><span>${byKind?safe(state.filter)+' · ':''}${needle?'Search “'+safe(state.search.trim())+'” · ':''}Balances and totals include hidden entries.</span>
      ${cashButton('Clear','cb-clear')}</div>`:''}
    ${visible.length?`<div role="table" aria-label="Ledger in ${safe(account.currency)}, newest first">
      <div role="row" class="cb-table-head">${heads.map(h=>'<b role="columnheader">'+h+'</b>').join('')}</div>
      ${visible.reverse().join('')}</div>`:!account?cashEmpty('No Cashbook account','Add an account to start your ledger.'):
      filtered?cashEmpty('No matching entries','Clear your filters or change the period.'):
      cashEmpty('No entries for these dates','Choose another period to view other entries.')}
    ${index.summary?cashTotals(account,index.summary,range,filtered):''}
  </div>`};
}
function cashAccounts() {
  const byAccount=groupRows(data.movements,m=>m.account_id||null);
  const legacy=byAccount.get(null)||[];
  const earlier=legacy.length?`<details class="cb-legacy"><summary>Earlier entries without an account (${legacy.length})</summary>
    ${legacy.map(m=>line(m.label,m.value_date+' · '+money(m.amount,m.currency)+(m.reversal?' · Reversed · '+m.reversal:''),cashButton('View details','cb-details',m.id,'aria-haspopup="dialog"'))).join('')}</details>`:'';
  return `<section class="cb-panel"><div class="cb-section-head"><div><span class="cb-kicker">Money locations</span><h2>Cashbook accounts</h2><p>Track the money you hold in each account manually.</p></div>${cashButton('Add account','account')}</div>
    <div class="cb-grid">${data.accounts.map(a=>`<article class="cb-card cb-account ${a.archived?'cb-archived':''}"><div><span class="cb-badge">${a.archived?'Archived':'Active'}</span><h3>${displayText(a.name)}</h3><p>${safe(a.kind)} · ${safe(a.currency)}</p><small>Starting ${money(a.opening,a.currency)} on ${safe(a.balance_date)}</small></div><div><small>Tracked balance</small><strong>${money(accountBalance(a,byAccount.get(a.id)||[]),a.currency)}</strong>${a.archived?'':cashButton('Archive','cb-archive',a.id)}</div></article>`).join('')||cashEmpty('No accounts created','Add an account to start tracking your money.')}</div>${earlier}</section>`;
}
function cashReports() {
  const state=cashState(),period=state.report;
  if(!cashEnabled())return '<section class="cb-panel"><h2>Cash flow by account</h2><p>Report generation requires Cashbook access.</p><button type="button" disabled>Run report</button></section>';
  const byAccount=groupRows(data.movements,m=>m.account_id);
  return `<section class="cb-panel"><span class="cb-kicker">Period report</span><h2>Cash flow by account</h2><p>Each account is shown in its own currency. Transfers are listed separately.</p>
    ${form('cash-report',field('From','from','date',`value="${safe(state.from)}"`)+field('To','to','date',`value="${safe(state.to)}"`),'Run report',true)}
    ${!period?cashEmpty('Choose a report period','Select your dates and run the report.'):`<div class="cb-grid">${data.accounts.map(a=>{
      const s=cashSummary(a,byAccount.get(a.id)||[],period.from,period.to);
      const labels=[['Opening','opening'],...(s.starting?[['Starting balance added','starting']]:[]),['Cash In','in'],['Cash Out','out'],['Transfers In','transferIn'],['Transfers Out','transferOut'],['Closing','closing']];
      return `<article class="cb-card cb-report"><header><div><span class="cb-kicker">${safe(a.currency)}</span><h3>${displayText(a.name)}</h3></div><strong>${cashFmt(s.closing,a.currency)}</strong></header><dl>${labels.map(([label,key])=>`<div><dt>${label}</dt><dd>${cashFmt(s[key],a.currency)}</dd></div>`).join('')}</dl></article>`;
    }).join('')||cashEmpty('No accounts created','Add an account to start tracking your money.')}</div>`}</section>`;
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
// Cash Out reads authorized payment choices only for the selected source.
// Keep this short-lived snapshot with its dialog, outside the Personal workspace cache.
const cashPickers=new WeakMap();
function cashPaymentKey(item) {
  return item.id || item.bill_id+'/'+item.due_date;
}
function cashDuplicate(account,amount,date) {
  if(!amount || !date)return '';
  let debit;
  try {debit=-minorUnits(amount,account.currency);}catch{return '';}
  const matches=data.movements.filter(m=>m.account_id===account.id && !m.payment_id && !m.source_name && !m.transfer_id &&
    !m.reversal && m.currency===account.currency && m.value_date===date && minorUnits(m.amount,m.currency)===debit);
  if(!matches.length)return '';
  return '<aside class="cb-warning"><b>Matching manual Cash Out</b><p>This amount and date already appear in this account. Link the existing entry to avoid a second debit.</p>'+
    (matches.length===1?hidden('convert',matches[0].id):cashSelect('Existing debit','convert',matches.map(m=>[m.id,m.label+' · '+m.value_date+' · '+money(m.amount,m.currency)])))+
    '<label><input type="checkbox" required name="conversion">Convert the existing Cash Out to a linked payment.</label></aside>';
}
function cashPaymentDetails(row,space) {
  const text=(title,value)=>value?'<div><dt>'+title+'</dt><dd>'+displayText(value)+'</dd></div>':'';
  const title='<aside class="cb-preview"><b>'+displayText(row.name)+'</b><span>'+displayText(row.category)+' · Due '+safe(row.effective_due||row.due_date)+'</span>'+
    (row.responsible_name?'<span>Responsible · '+displayText(row.responsible_name)+'</span>':'');
  if(row.id)return title+'<strong>'+money(row.amount,row.currency)+'</strong></aside>'+
    '<dl class="cb-facts">'+text('Paid by',row.payer_name||'Unknown')+text('Recorded by',row.recorder_name)+text('Payment date',row.paid_date)+
    text('Method',row.method)+text('Reference',row.reference||'None')+text('Payment details',row.notes||'None')+
    text('Receipt',row.has_receipt?'Attached':'None')+'</dl>'+
    (row.can_link?'<p>Link this payment without recording it again.</p>':
      '<p class="cb-warning">For reference only. Someone else paid this bill, so your balance will stay the same.</p>');
  return title+'<span>Bill '+money(row.total,row.currency)+' · Paid '+money(row.paid_amount,row.currency)+'</span>'+
    '<strong>'+money(row.amount,row.currency)+' remaining</strong></aside>'+
    '<fieldset class="cb-pay-mode"><legend>Payment amount</legend><label><input type="radio" name="mode" value="full" checked>Pay in full</label>'+
    '<label><input type="radio" name="mode" value="partial">Partial payment</label></fieldset>'+
    amountInput('Amount paid','amount',row.currency,{value:row.amount,max:row.amount}).replace('data-money','readonly data-money')+
    field('Currency','currency','text','readonly value="'+safe(row.currency)+'"')+
    field('Paid by','payer_name','text','readonly value="'+safe(accountDisplayName(session.user))+'"')+
    field('Payment date','date','date','value="'+today()+'" max="'+today()+'"')+
    select('Method','method',['EFT','Cash','Card','Bank deposit','Other'])+
    '<label>Reference<input name="reference" maxlength="160"></label>'+
    '<label>Payment details'+(space.kind==='Family'?' · visible to the family':'')+'<textarea name="notes" maxlength="1000" rows="2"></textarea></label>'+
    '<label>Receipt or proof (optional)<input type="file" name="file" accept="image/jpeg,image/png,image/webp,application/pdf" aria-describedby="cash-proof"></label>'+
    '<small id="cash-proof">JPG, PNG, WebP or PDF up to 10 MiB. '+receiptAudience(space)+'</small>';
}
function cashSelection(f) {
  const picker=cashPickers.get(f);
  if(!picker?.choices || !cashCurrent(picker.scope) || !f.isConnected || !dlg.open ||
    picker.workspace.id!==f.elements.workspace.value || picker.account.id!==f.elements.account.value ||
    picker.month!==f.elements.month.value)return;
  return picker.choices[f.elements.status.value]?.find(row=>cashPaymentKey(row)===f.elements.payment?.value);
}
function cashMatchInput(f) {
  const row=cashSelection(f),panel=f.querySelector('[data-cb-match]');
  if(!row || !panel)return;
  panel.innerHTML=cashDuplicate(cashPickers.get(f).account,row.id?row.amount:f.elements.amount.value,
    row.id?row.paid_date:f.elements.date.value);
}
function cashPickRecord(f) {
  const picker=cashPickers.get(f),row=cashSelection(f);
  const canPost=row && (!row.id || row.can_link===true);
  const submit=f.querySelector('button[type=submit]');
  submit.disabled=!canPost;
  submit.textContent=row?.id?'Link payment':'Record payment and Cash Out';
  f.querySelector('.error').hidden=true;
  const details=f.querySelector('[data-cb-preview]');
  details.innerHTML=row?cashPaymentDetails(row,picker.workspace):'';
  if(!canPost)return;
  details.insertAdjacentHTML('beforeend','<div data-cb-match></div><label>Private Cashbook notes<textarea name="cash_notes" maxlength="1000" rows="2"></textarea></label>');
  cashMatchInput(f);
}
function cashPickStatus(f) {
  const picker=cashPickers.get(f),paid=f.elements.status.value==='paid';
  f.elements.month.closest('label').hidden=paid;
  f.elements.month.disabled=paid;
  if(!picker?.choices)return;
  const rows=paid?picker.choices.paid:picker.choices.unpaid;
  const summary=paid?'Paid payment':'Unpaid or partly paid bill';
  const items=rows.map(row=>[cashPaymentKey(row),row.name+' · '+money(row.amount,row.currency)+
    (paid?' · Paid '+row.paid_date+(row.can_link?'':' · Reference only'):' · Due '+row.effective_due)]);
  const message=paid?'All eligible payments are already linked or there are no payments in '+picker.account.currency+'.':
    'No outstanding bills in '+picker.account.currency+' for this month. Choose another due month or account.';
  f.querySelector('[data-cb-options]').innerHTML=items.length?cashSelect(summary,'payment',items):
    cashEmpty(paid?'No unlinked payments':'No outstanding bills',message);
  cashPickRecord(f);
}
function cashAvailableRows(result,account,scope) {
  const linked=new Set(scope.movements.filter(m=>!m.reversal && m.payment_id).map(m=>m.payment_id));
  return {paid:result.paid.filter(r=>r.currency===account.currency && !r.voided_at && !linked.has(r.id)),
    unpaid:result.unpaid.filter(r=>r.currency===account.currency)};
}
async function cashLoadPayments(f) {
  const scope=data,account=scope.accounts.find(a=>a.id===f.elements.account.value && !a.archived);
  const workspace=[scope.w,...scope.spaces].find(w=>w.id===f.elements.workspace.value);
  const month=f.elements.month.value;
  const picker={scope,account,workspace,month};
  cashPickers.set(f,picker);
  f.querySelector('button[type=submit]').disabled=true;
  f.querySelector('.error').hidden=true;
  f.querySelector('[data-cb-preview]').replaceChildren();
  const target=f.querySelector('[data-cb-options]');
  const current=()=>cashPickers.get(f)===picker && dlg.open && f.isConnected && cashCurrent(scope);
  if(!account || !workspace || !/^\d{4}-\d\d$/.test(month)) {
    target.innerHTML='<p role="alert">Choose an active account, workspace and due month.</p>';
    return;
  }
  target.innerHTML='<p role="status">Checking '+displayText(workspace.name)+' payments…</p>';
  try {
    const result=await rpc('cashbook_payments',{p_account:account.id,p_workspace:workspace.id,p_month:month+'-01'});
    if(!current())return;
    picker.choices=cashAvailableRows(result,account,scope);
    cashPickStatus(f);
  } catch(error) {
    if(!current() || redirectSessionError(error))return;
    target.innerHTML='<p role="alert">'+safe(error.message||'Could not load these payments.')+'</p>'+cashButton('Try again','cb-retry-payments');
  }
}
function cashOutDialog(tabs,account,accounts) {
  const spaces=[[data.w.id,'Personal · '+data.w.name],...data.spaces.filter(w=>w.kind==='Family' && workspaceAccessLabel(w)==='Active').map(w=>[w.id,'Family · '+w.name])];
  const fields=hidden('key',crypto.randomUUID())+
    cashSelect('From account','account',accountChoices(accounts),account.id)+
    cashSelect('Payment workspace','workspace',spaces,data.w.id)+
    cashSelect('Payment status','status',[['paid','Already paid'],['unpaid','Unpaid or partly paid']],'paid')+
    '<label hidden>Due month<input type="month" name="month" required disabled value="'+today().slice(0,7)+'"></label>'+
    '<div data-cb-options></div><div data-cb-preview></div>';
  cashDialog('Cashbook movement','Add Cash Out',tabs+form('cash-payment',fields,'Link payment'));
  void cashLoadPayments(dlg.querySelector('form'));
}
document.addEventListener('change',e=>{
  const el=e.target,f=el.form;
  if(f?.dataset.form!=='cash-payment')return;
  if(['account','workspace','month'].includes(el.name))return void cashLoadPayments(f);
  if(el.name==='status') {
    if(el.value==='paid' && !f.elements.month.value) {
      f.elements.month.value=today().slice(0,7);
      cashPickStatus(f);
      return void cashLoadPayments(f);
    }
    return cashPickStatus(f);
  }
  if(el.name==='payment')return cashPickRecord(f);
  if(el.name==='mode') {
    const amount=f.elements.amount,row=cashSelection(f);
    if(!row)return;
    amount.readOnly=el.value==='full';
    amount.value=amount.readOnly?row.amount:'';
    if(!amount.readOnly)amount.focus();
    cashMatchInput(f);
  }
});
document.addEventListener('input',e=>{
  if(e.target.form?.dataset.form==='cash-payment' && ['amount','date'].includes(e.target.name))cashMatchInput(e.target.form);
});
async function postCashPayment(v,row) {
  if(v.convert&&!v.conversion)throw Error('Confirm conversion of the existing Cash Out.');
  const paid=Boolean(row.id);
  if(paid && !row.can_link)throw Error('Only your own payments can reduce your balance.');
  const amount=paid||v.mode==='full'?row.amount:v.amount;
  if(!paid) {
    const units=minorUnits(amount.replace(/^\./,'0.'),row.currency);
    if(units<=0n || units>minorUnits(row.amount,row.currency))throw Error('Enter an amount up to the remaining balance.');
  }
  return rpc('post_cashbook_payment',{p_request:v.key,p_account:v.account,p_workspace:v.workspace,p_bill:row.bill_id,
    p_due:row.due_date,p_revision:row.revision,p_payment:row.id||null,p_amount:amount,p_date:paid?row.paid_date:v.date,
    p_method:paid?null:v.method,p_reference:paid?null:v.reference.trim()||null,p_notes:paid?null:v.notes.trim()||null,
    p_cash_notes:v.cash_notes?.trim()||null,p_convert:v.convert||null,p_remaining:paid?null:row.amount});
}
pageForms.set('cash-payment',async(_,v,f)=>{
  const picker=cashPickers.get(f);
  if(!picker || !cashCurrent(picker.scope))throw Error('Reopen Cash Out in your Personal workspace.');
  const {scope}=picker;
  if(!picker.saved) {
    requireCashAccess();
    const row=cashSelection(f);
    if(!row)throw Error('Choose an available payment or bill.');
    const file=f.elements.file?.files[0];
    if(file)validateReceipt(file);
    const inputs=[...f.querySelectorAll('input,select,textarea'),...dlg.querySelectorAll('[data-cb-mode]')].filter(el=>!el.disabled);
    for(const el of inputs)el.disabled=true;
    try {
      const id=await postCashPayment(v,row);
      picker.saved={id,file};
    } catch(error) {
      for(const el of inputs)el.disabled=false;
      throw error;
    }
  }
  const {id,file}=picker.saved;
  let message='Cash Out saved.';
  if(file && session?.user?.id===scope.userId) {
    try {await attachPaymentReceipt(f,id,file);}
    catch(error) {
      if(error.code==='MB409')message='Payment saved with its existing receipt.';
      else if(dlg.open && f.isConnected && cashCurrent(scope)) {
        f.querySelector('button[type=submit]').textContent='Retry receipt';
        if(!picker.onClose) {
          picker.onClose=()=>{
            // A queued close from an earlier dialog cannot dismiss a receipt retry.
            if(dlg.open && f.isConnected)return;
            dlg.removeEventListener('close',picker.onClose);
            if(!dlg.open && !picker.complete && cashCurrent(scope))void workspace();
          };
          dlg.addEventListener('close',picker.onClose);
        }
        throw Error('Payment and Cash Out saved. Retry to attach the receipt.');
      } else message='Payment saved. Open the payment to attach its receipt.';
    }
  }
  picker.complete=true;
  if(data!==scope || scope.userId!==session?.user?.id)return;
  if(dlg.open && dlg.contains(f))dlg.close();
  if(tab()==='Cashbook')selectCashAccount(picker.account.id);
  await workspace({savedScope:scope,change:'payments'});
  notify(message);
});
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
  if(kind==='Cash Out')return cashOutDialog(tabs,account,accounts);
  body+=amountInput('Amount','amount',account.currency)+field('Date','date','date',`value="${today()}"`)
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
  if('cbRange' in attr){Object.assign(cashState(),{period:el.value,anchor:today()});return cashShow();}
  if('cbFilter' in attr){cashState().filter=el.value;return cashShow();}
  const f=el.form;
  if(f?.dataset.form!=='cash-movement')return;
  const account=data.accounts.find(a=>a.id===f.elements.account.value);
  if(!account)return;
  const kind=f.elements.kind.value;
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
    }
  }
  if(el.name==='amount'&&el.form?.dataset.form==='cash-movement'&&el.form.elements.kind.value==='Transfer')cashSyncTransfer(el.form);
});
document.addEventListener('click',async e=>{
  const button=e.target.closest('button');
  if(!button)return;
  const a=button.dataset;
  if(['account','cash','cbMode','cbArchive','reverse'].some(key=>key in a) && !cashEnabled())return notify('Cashbook is read-only.');
  if('account' in a)return cashOpenAccount();
  if('cash' in a)return openCashForm(a.cash);
  if('cbRetryPayments' in a)return cashLoadPayments(button.form);
  if('cbMode' in a)return openCashForm(a.cbMode,dlg.querySelector('form').elements.account.value);
  if('cbSection' in a){cashState().section=a.cbSection;return cashShow();}
  if('cbToggle' in a) {
    const panel=document.getElementById(button.getAttribute('aria-controls'));
    if(!panel)return;
    panel.hidden=!panel.hidden;
    cashState()[a.cbToggle+'Open']=!panel.hidden;
    button.setAttribute('aria-expanded',String(!panel.hidden));
    if(!panel.hidden)panel.querySelector('input,select').focus({preventScroll:true});
    return;
  }
  if('cbClear' in a) {
    Object.assign(cashState(),{filter:'All movements',search:'',searchOpen:false,filterOpen:false});
    cashShow();
    return document.getElementById('cb-entries-top')?.focus({preventScroll:true});
  }
  if('cbJump' in a) {
    const target=document.getElementById(a.cbJump==='totals'?'cb-totals':'cb-entries-top');
    target?.focus({preventScroll:true});
    target?.scrollIntoView({block:'start'});
    return;
  }
  if('cbStep' in a){const s=cashState();s.anchor=cashRange(s.period,s.anchor,Number(a.cbStep)).from;return cashShow();}
  if('cbArchive' in a) {
    const account=data.accounts.find(x=>x.id===a.cbArchive);
    if(account)cashDialog('Cashbook account','Archive Cashbook account?',form('cash-archive',hidden('account',account.id)+`<p>Archive <b>${displayText(account.name)}</b>? Its entries and balances will remain available in your ledger and reports.</p>`,'Archive account'));
  }
  if('reverse' in a) {
    if(!cashCurrent(data) || !dlg.open || !dlg.contains(button))return;
    const m=data.movements.find(row=>row.id===a.reverse && !row.reversal);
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
  requireCashAccess();
  if(!v.from||!v.to||v.from>v.to)throw Error('Choose an end date on or after the start date.');
  if(!await checkCashAccess(data))return;
  if(!cashEnabled())return cashShow();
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
  requireCashAccess();
  const name=v.name.trim(),scope=data;
  if(!name)throw Error('Enter an account name.');
  if(!myBudgetingCurrencies().includes(v.currency))throw Error('Choose an enabled workspace currency.');
  const id=await rpc('create_cashbook_account',{p_request_id:v.key,p_workspace:scope.w.id,p_name:name,p_kind:v.kind,
    p_currency:v.currency,p_opening:v.opening,p_balance_date:v.balance_date});
  await cashSaved(scope,f,'accounts','Cashbook account created.',id,true);
});
pageForms.set('cash-movement',async(type,v,f)=>{
  requireCashAccess();
  const scope=data;
  if(!['Cash In','Transfer'].includes(v.kind))throw Error('Select a payment in Cash Out.');
  await rpc('save_cashbook_entry',{p_request_id:v.key,p_account:v.account,p_kind:v.kind,p_amount:v.amount||null,p_date:v.date||null,
    p_label:v.label?.trim()||null,p_payment:v.payment||null,p_target:v.target||null,p_received:v.received||null,
    p_notes:v.notes?.trim()||null,p_category:v.category?.trim()||null,p_convert:v.convert||null});
  await cashSaved(scope,f,'movements',v.kind+' saved.',v.account);
});
pageForms.set('cash-archive',async(type,v,f)=>{
  requireCashAccess();
  const scope=data;
  await rpc('archive_cashbook_account',{p_account:v.account});
  await cashSaved(scope,f,'accounts','Cashbook account archived.');
});
pageForms.set('cash-reverse',async(type,v,f)=>{
  requireCashAccess();
  const scope=data;
  await rpc('reverse_cash',{p_id:v.id,p_reason:v.reason.trim()});
  await cashSaved(scope,f,'movements','Cashbook entry reversed.');
});

// The ledger owns the movement. Only a payment already visible in this
// Personal workspace can supply additional detail beyond the saved snapshot.
function cashEntryKind(row) {
  const incoming=minorUnits(row.amount,row.currency)>0n;
  return row.transfer_id?(incoming?'Transfer In':'Transfer Out'):(incoming?'Cash In':'Cash Out');
}
function cashCanEdit(row) {
  return !row.reversal && !row.transfer_id && !!row.account_id && cashEnabled();
}
function cashEntryDetails(row) {
  const account=data.accounts.find(a=>a.id===row.account_id);
  if(row.account_id && !account)return;
  const payment=row.payment_id && data.payments.find(p=>p.id===row.payment_id);
  const bill=payment && data.bills.find(b=>b.id===payment.bill_id && b.workspace_id===data.w.id);
  const fact=(key,value)=>value?'<div><dt>'+key+'</dt><dd>'+displayText(value)+'</dd></div>':'';
  const facts=fact('Account',account?.name||'No account assigned')+fact('Date',row.value_date)+fact('Category',row.category)+
    fact('Private notes',row.notes)+fact('Recorded',row.created_at && new Date(row.created_at).toLocaleString())+
    fact('Status',row.reversal?'Reversed':row.edit_revision>0?'Edited':'Recorded')+fact('Reversal reason',row.reversal);
  const source=fact('Payment',bill?.name||row.source_name)+fact('Due',bill?payment.effective_due||payment.due_date:row.source_due_date)+
    (bill?fact('Paid by',payment.payer_name)+fact('Payment date',payment.paid_date)+fact('Method',payment.method)+
      fact('Reference',payment.reference)+fact('Payment details',payment.notes)+fact('Receipt',payment.proof_path?'Attached':''):'');
  const edit=cashCanEdit(row)?cashButton('Edit','cb-edit',row.id,'class="dark"'):'';
  const reverse=!row.reversal && cashEnabled()?cashButton('Reverse','reverse',row.id):'';
  cashDialog(cashEntryKind(row),'Entry details',
    '<div class="cb-preview"><strong>'+displayText(row.label)+'</strong><b>'+money(row.amount,row.currency)+'</b></div>'+
    '<dl class="cb-facts">'+facts+'</dl>'+(source?'<h3>Linked payment</h3><dl class="cb-facts">'+source+'</dl>':'')+
    (edit?'<p role="status" data-cb-edit-status></p>':'')+
    (edit||reverse?'<div class="cb-detail-actions">'+edit+reverse+'</div>':''));
}

// Capture both the revision and request key outside the submitted values.
// A receipt, shared payment or other protected source has its own correction flow.
const cashEditors=new WeakMap();
function cashEditDialog(row,info) {
  const units=minorUnits(row.amount,row.currency);
  const amount=decimalAmount(units<0n?-units:units,row.currency);
  const choices=data.accounts.filter(a=>a.id===row.account_id ||
    (!info.account_locked && !a.archived && a.currency===row.currency));
  const fields=cashSelect('Account','account',accountChoices(choices),row.account_id)+
    field('Description','label','text','maxlength="160" value="'+safe(row.label)+'"')+
    amountInput('Amount ('+safe(row.currency)+')','amount',row.currency,{value:amount})+
    field('Date','date','date','value="'+safe(row.value_date)+'"')+
    '<label>Category<input name="category" maxlength="80" value="'+safe(row.category)+'"></label>'+
    '<label>Private Cashbook notes<textarea name="notes" maxlength="1000" rows="3">'+safe(row.notes)+'</textarea></label>';
  cashDialog('Cashbook entry','Edit '+cashEntryKind(row),
    (info.reason?'<p class="cb-warning">'+displayText(info.reason)+'</p>':'')+form('cash-edit',fields,'Save changes'));
  const editor=dlg.querySelector('form');
  editor.elements.account.disabled=info.account_locked;
  editor.elements.amount.readOnly=editor.elements.date.readOnly=info.locked;
  cashEditors.set(editor,{scope:data,row,info,request:crypto.randomUUID()});
  editor.elements.label.focus();
}
function cashCurrent(scope) {
  if(!scope || data!==scope || scope.w.kind!=='Personal' || !session || session.user.id!==scope.userId || tab()!=='Cashbook')return false;
  const selected=wantedWorkspaceId();
  return !selected || selected===scope.w.id;
}
document.addEventListener('click',async event=>{
  const action=event.target.closest('button');
  const button=action || event.target.closest('#cash-entries .cb-row')?.querySelector('[data-cb-details]');
  if(!button?.isConnected || button.disabled)return;
  const {cbDetails,cbEdit}=button.dataset;
  if(!cbDetails && !cbEdit)return;
  const scope=data;
  if(!cashCurrent(scope))return;
  const row=scope.movements.find(item=>item.id===(cbDetails||cbEdit));
  if(!row)return;
  if(cbDetails) {
    if(!action)button.focus({preventScroll:true});
    return cashEntryDetails(row);
  }
  if(!cashCanEdit(row))return notify('This entry is read-only.');
  const current=()=>dlg.open && button.isConnected && dlg.contains(button) && cashCurrent(scope);
  const message=dlg.querySelector('[data-cb-edit-status]');
  button.disabled=true;
  message.textContent='Checking entry…';
  try {
    const info=await rpc('cashbook_edit_info',{p_id:row.id});
    if(!current())return;
    if(!scope.movements.includes(row) || info.revision!==(row.edit_revision??0)) {
      return await cashSaved(scope,button,'movements','This entry changed. Review the latest details and try again.');
    }
    requireCashAccess();
    cashEditDialog(row,info);
  } catch(error) {
    if(current() && !redirectSessionError(error))message.textContent=error.message||'Could not load the entry. Try again.';
  } finally {
    button.disabled=false;
  }
});
pageForms.set('cash-edit',async(_,v,f)=>{
  const editor=cashEditors.get(f);
  if(!editor || !cashCurrent(editor.scope))throw Error('Reopen the entry in your Personal workspace.');
  requireCashAccess();
  const {scope,row,info,request}=editor;
  if(!scope.movements.includes(row) || !cashCanEdit(row))throw Error('This entry changed. Refresh your Cashbook.');
  const label=v.label.trim();
  if(!label)throw Error('Enter a description.');
  const units=minorUnits(v.amount.replace(/^\./,'0.'),row.currency);
  if(units<=0n)throw Error('Enter an amount greater than zero.');
  const account=info.account_locked?row.account_id:v.account;
  await rpc('edit_cashbook_entry',{p_id:row.id,p_revision:info.revision,p_request:request,
    p_account:account,p_amount:decimalAmount(units,row.currency),p_date:v.date,p_label:label,
    p_category:v.category.trim()||null,p_notes:v.notes.trim()||null});
  await cashSaved(scope,f,'movements','Cashbook entry updated.',account);
});

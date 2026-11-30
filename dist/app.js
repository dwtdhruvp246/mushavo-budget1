
'use strict';
const root=document.querySelector('#app'),dlg=document.querySelector('#dialog'),config=window.MUSHAVO_CONFIG;
const safe=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money = (value, code) => formattedAmount(value,code);
const today=()=>new Date().toLocaleDateString('en-CA');
const btn=(title,url,cls='')=>`<a class="btn ${cls}" href="${url}">${title}</a>`;
const loc=()=>{const p=location.pathname.replace(/\/$/,'')||'/';return ({'/app':'/app.html','/signup':'/signup.html'})[p]||p};
const nav = () => publicSite.header(loc(), Boolean(session), Boolean(session?.appAccess?.staff_role));
const foot = () => publicSite.footer();
const names = ['Personal', 'Family', 'Business'];
let session = JSON.parse(localStorage.getItem('mb.session') || 'null'), data, loadGeneration = 0;
const field=(label,name,type='text',extra='')=>`<label>${label}<input type="${type}" name="${name}" required ${extra}></label>`;
const select=(label,name,opts,val='')=>`<label>${label}<select name="${name}">${opts.map(o=>`<option ${o===val?'selected':''}>${safe(o)}</option>`).join('')}</select></label>`;
const area=(label,name,min=1)=>`<label>${label}<textarea name="${name}" required minlength="${min}" maxlength="5000"></textarea></label>`;
const form=(id,inner,action)=>`<form class="fields" data-form="${id}">${inner}<p role="alert" class="error" hidden></p><button type="submit" class="dark">${action}</button></form>`;
const pagehead=(title,sub='')=>`<div class="pagehead"><h1>${title}</h1>${sub?`<p>${sub}</p>`:''}</div>`;
function authPage(mode) {
  const titles = {
    signup: 'Create account', login: 'Sign in', forgot: 'Reset your password',
    resend: 'Resend confirmation', reset: 'Choose a new password'
  };
  const title = titles[mode];
  const email = field('Email', 'email', 'email', 'autocomplete="email"');
  const newPassword = field('Password', 'password', 'password', 'minlength="8" autocomplete="new-password"');
  const confirm = field('Confirm password', 'confirm', 'password', 'autocomplete="new-password"');
  let fields = email;
  let action = 'Send email';
  if (mode === 'signup') {
    const currency = new URLSearchParams(location.search).get('currency');
    const name = field('Full name', 'name', 'text', 'maxlength="120" autocomplete="name"');
    fields = `<div class="auth-pair">${name}${email}</div><div class="auth-pair">${newPassword}${confirm}</div>`
      + currencyPreferencesFields(currency, []);
    action = title;
  } else if (mode === 'login') {
    fields += field('Password', 'password', 'password', 'autocomplete="current-password"');
    action = title;
  } else if (mode === 'reset') {
    fields = newPassword + confirm;
    action = 'Save password';
  }
  const accessMessage = mode === 'login' && new URLSearchParams(location.search).get('access') === 'unavailable'
    ? '<p role="status">' + accountUnavailable + '</p>' : '';
  const entry = mode === 'login'
    ? '<div class="auth-help"><a href="/forgot-password">Forgot password?</a><a href="/resend">Resend confirmation</a></div>'
      + '<p>New here? <a href="/signup.html">Create account</a></p>'
    : '<a href="/app.html">Back to sign in</a>';
  document.title = title + ' | Mushavo Budget';
  return `<section class="auth" data-auth-mode="${mode}">${pagehead(title)}<div class="panel">${accessMessage}
    ${form(mode, fields, action)}<div class="entry">${entry}</div></div></section>`;
}
function notify(msg){let t=document.querySelector('#toast');t.textContent=msg;clearTimeout(notify.timer);notify.timer=setTimeout(()=>t.textContent='',4000)}
function modal(title,body){dlg.innerHTML=`<div class="dialog-heading"><h2 id="dialog-title">${title}</h2><button aria-label="Close" data-close>×</button></div>${body}`;dlg.showModal()}
function setSession(next) {
  if (!next || next.user?.id !== session?.user?.id) {
    loadGeneration++;
    data = null;
    adminData = null;
  }
  session = next;
  if (next) localStorage.setItem('mb.session', JSON.stringify(next));
  else localStorage.removeItem('mb.session');
}
const accountUnavailable = 'Access to this account is unavailable.';
const emailVerifierKey = 'mb.email-verifier';
const emailRetryWindows = new WeakMap();
function emailRetryTime(header, message) {
  const seconds = /^\d+$/.test(header || '') ? Number(header) : NaN;
  if (Number.isSafeInteger(seconds)) return Date.now() + seconds * 1000;
  const date = /[A-Za-z]/.test(header || '') ? Date.parse(header) : NaN;
  if (Number.isFinite(date)) return date;
  const wait = /\bafter (\d+) seconds?\b/i.exec(message);
  return wait && Number.isSafeInteger(Number(wait[1])) ? Date.now() + Number(wait[1]) * 1000 : 0;
}
function emailLimitMessage(retryAt) {
  const seconds = Math.ceil((retryAt - Date.now()) / 1000);
  let advice = 'Try again later.';
  if (seconds > 0 && Number.isFinite(seconds)) {
    const count = seconds < 60 ? seconds : Math.ceil(seconds / 60);
    const unit = seconds < 60 ? 'second' : 'minute';
    advice = 'Try again in ' + count + ' ' + unit + (count === 1 ? '' : 's') + '.';
  }
  return 'Email requests are temporarily limited. Check your inbox and spam folder for an earlier email. ' + advice;
}
function emailRedirect(endpoint, path) {
  const destination = new URL(path, config.siteOrigin || location.origin);
  return '/auth/v1/' + endpoint + '?redirect_to=' + encodeURIComponent(destination.href);
}
function base64Url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
}
async function submitSignup(fields) {
  const settings = await api('/auth/v1/settings', {token:null});
  if (settings.mailer_autoconfirm) {
    return api(emailRedirect('signup','/confirm-email/'), {method:'POST', token:null, body:fields});
  }
  return sendConfirmationEmail('signup', fields);
}
async function sendConfirmationEmail(endpoint, fields) {
  const verifier = base64Url(crypto.getRandomValues(new Uint8Array(32)));
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  const result=await api(emailRedirect(endpoint,'/confirm-email/'), {method:'POST', token:null,
    body:{...fields,code_challenge:base64Url(new Uint8Array(digest)),code_challenge_method:'s256'}});
  if (!result?.access_token) localStorage.setItem(emailVerifierKey,verifier);
  return result;
}
function sessionError(message, code) {
  return Object.assign(new Error(message), {code});
}
function redirectSessionError(error) {
  if (!['account_unavailable', 'session_expired'].includes(error.code)) return false;
  setSession(null);
  location.replace(error.code === 'account_unavailable' ? '/app.html?access=unavailable' : '/app.html');
  return true;
}
function backendUrl(path) {
  if (!config?.url || !config.key) throw Error('This preview has no connected test workspace. Account and data features are unavailable.');
  return config.url + path;
}
let refreshRequest;
async function refreshSession() {
  if (refreshRequest) return refreshRequest;
  const previous = session;
  refreshRequest = (async () => {
    let refreshed;
    try {
      refreshed = await api('/auth/v1/token?grant_type=refresh_token',
        {method:'POST', token:null, body:{refresh_token:previous.refresh_token}}, false);
    } catch (error) {
      if ([400,401,403].includes(error.status) && error.code !== 'account_unavailable') {
        throw sessionError('Please sign in again.', 'session_expired');
      }
      throw error;
    }
    if (session?.refresh_token !== previous.refresh_token) throw sessionError('Please sign in again.', 'session_expired');
    setSession({...refreshed, appAccess:previous.appAccess});
  })();
  try { return await refreshRequest; } finally { refreshRequest = null; }
}
async function api(path, opts = {}, retry = true) {
  const usesSession = !Object.hasOwn(opts, 'token');
  const token = usesSession ? session?.access_token : opts.token;
  const res = await fetch(backendUrl(path), {
    method:opts.method || 'GET',
    headers:{apikey:config.key, ...(token && {Authorization:'Bearer ' + token}), 'Content-Type':'application/json', ...opts.headers},
    ...(opts.body && {body:JSON.stringify(opts.body)})
  });
  const raw = await res.text();
  let value;
  try { value = JSON.parse(raw); } catch { value = raw; }
  if (res.status === 401 && usesSession && session && retry && !path.startsWith('/auth/')) {
    await refreshSession();
    return api(path, opts, false);
  }
  if (!res.ok) {
    const message = value?.message || value?.msg || value?.error_description || 'The request failed. Please retry.';
    const code = message.includes(accountUnavailable) ? 'account_unavailable' : value?.error_code || value?.code;
    if (/^\/auth\/v1\/(signup|resend|recover)\?/.test(path) && (res.status === 429 || code === 'over_email_send_rate_limit')) {
      const retryAt = emailRetryTime(res.headers?.get('Retry-After'), message);
      throw Object.assign(new Error(emailLimitMessage(retryAt)), {code, status:res.status, retryAt});
    }
    throw Object.assign(new Error(message), {status:res.status, code});
  }
  if (opts.withTotal) {
    const count = /\/(\d+)$/.exec(res.headers.get('Content-Range') || '');
    if (!count) throw Error('The record count could not be loaded. Please refresh.');
    return {rows:value, total:Number(count[1])};
  }
  return value;
}
async function checkAccess(candidate) {
  const current = candidate || session;
  if (!current?.access_token) throw sessionError('Please sign in again.', 'session_expired');
  const opts = {method:'POST', body:{}};
  if (candidate) opts.token = candidate.access_token;
  const access = await api('/rest/v1/rpc/app_access', opts, !candidate);
  if (access?.customer !== true && !['Super Admin','Finance','Support'].includes(access?.staff_role)) {
    throw sessionError(accountUnavailable, 'account_unavailable');
  }
  if (!candidate && current.user?.id !== session?.user?.id) throw sessionError('Please sign in again.', 'session_expired');
  setSession({...(candidate || session), appAccess:access});
  return access;
}
function landingPath(access, next) {
  if (access.staff_role) return '/admin';
  return next === 'support' ? '/workspace?tab=Support' : '/workspace';
}
const post=(p,b)=>api(p,{method:'POST',body:b});
const q=p=>'/rest/v1/'+p;
const sections=['Dashboard','Payments','Cashbook','Family & Members','Reports','Subscription','Settings','Support'];
const tab=()=>new URLSearchParams(location.search).get('tab')||'Dashboard';
let month=today().slice(0,7),filter='All statuses',search='',currency=defaultBudgetingCurrency;
function datesFor(b,m){let start=b.due_date.slice(0,7),d=Number(b.due_date.slice(8)),n=(+m.slice(0,4)- +start.slice(0,4))*12+(+m.slice(5)- +start.slice(5)),k={'Once-off':0,Monthly:1,Quarterly:3,Yearly:12,'Every N months':Number(b.interval_count)}[b.recurrence];if(n<0||(!k&&n)||(k&&n%k))return null;return m+'-'+String(Math.min(d,new Date(+m.slice(0,4),+m.slice(5),0).getDate())).padStart(2,'0')}
function monthDates(b,m){if(b.paused)return [];if(b.recurrence!=='Every N days'){let d=datesFor(b,m);return d?[d]:[]}let start=Date.parse(b.due_date),lo=Date.parse(m+'-01'),end=new Date(lo);end.setUTCMonth(end.getUTCMonth()+1);let inc=b.interval_count*86400000,first=start+Math.max(0,Math.ceil((lo-start)/inc))*inc,ds=[];for(let x=first;x<end.getTime();x+=inc)ds.push(new Date(x).toISOString().slice(0,10));return ds}
function monthOccurrences(m,c){return data.bills.filter(b=>b.currency===c).flatMap(b=>monthDates(b,m).map(d=>occurrence(b,d))).sort((a,b)=>a.d.localeCompare(b.d))}
function monthlyTotals(occurrences, code=currency) {
  let due = 0n, paid = 0n, remaining = 0n;
  for (const item of occurrences) {
    due += minorUnits(item.b.amount,code);
    paid += minorUnits(item.paid,code);
    remaining += minorUnits(item.left,code);
  }
  return {due:decimalAmount(due,code), paid:decimalAmount(paid,code), remaining:decimalAmount(remaining,code)};
}
function occurrence(b,d) {
  const rows = data.payments.filter(p => p.bill_id === b.id && p.due_date === d);
  const paidUnits = rows.reduce((sum,p) => sum + minorUnits(p.amount,b.currency),0n);
  const outstanding = minorUnits(b.amount,b.currency) - paidUnits;
  const leftUnits = outstanding > 0n ? outstanding : 0n;
  const days = (Date.parse(d) - Date.parse(today())) / 86400000;
  return {b,d,rows,paid:decimalAmount(paidUnits,b.currency),left:decimalAmount(leftUnits,b.currency),
    status:!leftUnits ? 'Paid' : paidUnits ? 'Partial' : days < 0 ? 'Overdue' : days <= 3 ? 'Due soon' : 'Upcoming'};
}
function personalCurrencyWorkspace() {
  return data.spaces?.find(w=>w.kind==='Personal' && w.owner_id===session.user.id);
}
function myBudgetingCurrencies() {
  const home=personalCurrencyWorkspace() || data.w;
  return budgetingCurrencyCodes(home.currency, home.additional_currencies);
}
function workspaceCurrencies() {
  const codes = new Set([data.w.currency, ...myBudgetingCurrencies()]);
  for (const group of ['bills','accounts','movements','budgets','requests']) {
    for (const row of data[group] || []) if (currencies.has(row.currency)) codes.add(row.currency);
  }
  return [data.w.currency,...[...codes].filter(c=>c!==data.w.currency).sort()];
}
function accountCurrencySettings() {
  const home=personalCurrencyWorkspace();
  if(!home)return '';
  return box('<h2>My budgeting currencies</h2><p>Your default is used for estimates across your workspaces. Add or remove the currencies you use.</p>'+
    form('account-currencies',currencyPreferencesFields(home.currency,home.additional_currencies),'Save currencies'));
}
function exchangeContents() {
  const selected=myBudgetingCurrencies();
  if(data.ratesLoading) return '<p class="panel" role="status">Loading exchange rates…</p>';
  return exchangeMonthPanel(month,selected,selected[0],data.rateSnapshot,{converter:true});
}
async function loadWorkspaceRates(generation) {
  let snapshot=null;
  try {
    const params=new URLSearchParams({currencies:workspaceCurrencies().join(',')});
    const response=await fetch('/api/exchange-rates?'+params,{
      headers:{Authorization:'Bearer '+session.access_token},credentials:'omit',redirect:'error',signal:AbortSignal.timeout(6500)
    });
    if(response.ok) snapshot=await response.json();
  } catch { /* The original-currency workspace stays available when estimates cannot load. */ }
  if(generation!==loadGeneration || !data)return;
  data.rateSnapshot=snapshot;
  data.ratesLoading=false;
  const panel=document.getElementById('workspace-exchange');
  if(panel)panel.innerHTML=tab()==='Cashbook'?cashBalances():exchangeContents();
}
function monthOverview(occurrences, totals) {
  const count = occurrences.length;
  const metrics = [
    ['Due this month', totals.due, 'due', 'plans'],
    ['Recorded', totals.paid, 'recorded', 'finance'],
    ['Remaining', totals.remaining, 'remaining', 'clock']
  ];
  const cards = metrics.map(([label, amount, tone, icon]) =>
    `<article class="month-metric month-metric-${tone}"><div class="muted">${staffIcon(icon)}${label}</div><div class="big">${money(amount,currency)}</div></article>`).join('');
  const paidCount = occurrences.filter(item => item.status === 'Paid').length;
  const progress = count ? `<div class="month-progress"><span>Due dates paid in full</span>
    <progress aria-label="Due dates paid in full" value="${paidCount}" max="${count}"></progress><strong>${paidCount} of ${count}</strong></div>` : '';
  return `<section class="month-overview" aria-labelledby="month-overview-title">
    <div class="month-toolbar"><div><h2 id="month-overview-title">Monthly overview</h2>
    <p>${count} scheduled due ${count === 1 ? 'date' : 'dates'} in ${safe(currency)}</p></div>
    <div class="month-filters"><label>Month<input type="month" data-month value="${safe(month)}"></label>
    ${select('Original currency','viewCurrency',workspaceCurrencies(),currency)}</div></div>
    <div class="month-metrics">${cards}</div>${progress}</section>`;
}

function workspaceEmpty(message) {
  return `<p class="workspace-empty">${safe(message)}</p>`;
}

const billDateFormat = new Intl.DateTimeFormat(undefined, {month:'short', timeZone:'UTC'});
function billrow(o) {
  const date = new Date(o.d + 'T12:00:00Z');
  return `<div class="entry bill-row"><time datetime="${safe(o.d)}" aria-label="${safe(o.d)}" title="${safe(o.d)}">
    <span>${safe(billDateFormat.format(date))}</span><strong>${safe(o.d.slice(-2))}</strong></time>
    <div class="bill-description"><h3>${safe(o.b.name)}</h3><small>${safe(o.b.category)} · ${safe(o.d.slice(0,4))}</small></div>
    <div class="bill-balance"><b>${money(o.left,o.b.currency)}</b><span class="chip ${o.status==='Overdue'?'alert':o.status==='Partial'?'caution':''}">${o.status}</span></div>
    <button data-detail="${safe(o.b.id)}" data-date="${safe(o.d)}">View bill</button></div>`;
}
const workspaceUrl=n=>'/workspace?tab='+encodeURIComponent(n);
const workspaceNavIcons = {
  Dashboard:'dashboard', Payments:'finance', Cashbook:'plans', 'Family & Members':'users',
  Reports:'analytics', Subscription:'plans', Settings:'settings', Support:'support',
  'Requests & Approvals':'enquiries', Budgets:'workspaces', Team:'users'
};

function accountDisplayName(user) {
  const names = [user?.user_metadata?.full_name, user?.user_metadata?.name, user?.email];
  return names.find(value => typeof value === 'string' && value.trim())?.trim() || 'Account';
}

function accountInitials(name) {
  const words = name.split('@')[0].trim().split(/\s+/u);
  return [words[0], ...(words.length > 1 ? words.slice(-1) : [])]
    .map(word => Array.from(word)[0] || '').join('').toLocaleUpperCase();
}

function workspaceHeader() {
  const date = new Intl.DateTimeFormat(undefined, {weekday:'short', day:'numeric', month:'long', year:'numeric'}).format(new Date());
  return `<a class="pub-skip" href="#workspace-content">Skip to content</a>
    <header class="workspace-topbar"><div class="workspace-topbar-inner">
      <a class="workspace-brand" href="/workspace" aria-label="Mushavo Budget workspace">
        <img class="compact-logo" src="/assets/mushavo-m-budget.png" alt="">
        <span>Mushavo <b>Budget</b></span>
      </a>
      <div class="workspace-header-actions">
        <time datetime="${safe(today())}">${safe(date)}</time>
        <button type="button" class="workspace-signout" data-signout>Sign out</button>
      </div>
    </div></header>`;
}

function workspaceSidebar(w, current) {
  const userName = accountDisplayName(session?.user);
  const workspaceName = w.name || w.kind + ' workspace';
  const plan = w.plan || w.kind;
  const account = workspaceName === plan ? workspaceName : workspaceName + ' · ' + plan;
  const options = data.spaces.map(space => `<option value="${safe(space.id)}"${space.id === w.id ? ' selected' : ''}>${safe(space.name)}</option>`).join('');
  const links = workspaceSections().map(name =>
    `<a href="${workspaceUrl(name)}"${name === current ? ' aria-current="page"' : ''}>
      ${staffIcon(workspaceNavIcons[name])}<span>${safe(name)}</span></a>`).join('');
  return `<aside class="sidebar workspace-sidebar" aria-label="Workspace navigation">
    <button type="button" class="workspace-menu" data-workspace-menu aria-expanded="false" aria-controls="workspace-navigation">
      <span class="workspace-menu-label"><i aria-hidden="true"></i>Menu</span>
      <span class="workspace-menu-context">${safe(w.name || w.kind)}</span>
    </button>
    <div id="workspace-navigation">
      <label class="workspace-switcher">Workspace<select data-space>${options}</select></label>
      <nav aria-label="Workspace sections">${links}</nav>
      <div class="workspace-profile">
        <span class="workspace-avatar" aria-hidden="true">${safe(accountInitials(userName))}</span>
        <div><strong>${safe(userName)}</strong><small>${safe(account)}</small></div>
      </div>
    </div>
  </aside>`;
}

document.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  const menu = document.querySelector('[data-workspace-menu][aria-expanded="true"]');
  if (menu && !dlg.open) {
    menu.setAttribute('aria-expanded', 'false');
    menu.focus();
  }
});
window.matchMedia?.('(max-width: 900px)')?.addEventListener('change', event => {
  const menu = document.querySelector('[data-workspace-menu]');
  if (!menu) return;
  const nav = document.getElementById('workspace-navigation');
  if (event.matches && nav?.contains(document.activeElement)) menu.focus();
  menu.setAttribute('aria-expanded', 'false');
});

async function workspace(){const g=++loadGeneration;if(!session){location.replace('/app.html');return}root.innerHTML=nav()+'<main class="wrap"><p role="status">Loading workspace…</p></main>';try{const access=await checkAccess();if(!access.customer){location.replace('/admin');return}const spaces=await api(q('workspaces?select=*&order=kind.desc'));const w=spaces.find(x=>x.id===localStorage.getItem('mb.workspace.'+session.user.id))||spaces.find(x=>x.kind==='Personal'&&x.owner_id===session.user.id);if(!w)throw Error('Your Personal workspace could not be loaded.');let [bills,payments,movements,tickets]=await Promise.all(['bills','payments','movements','tickets'].map(n=>read(n,(n==='payments'?'&bills.workspace_id=eq.':'&workspace_id=eq.')+w.id+'&order='+({bills:'due_date',payments:'paid_date.desc',movements:'value_date.desc',tickets:'created_at.desc'})[n],n==='payments'?',bills!inner(workspace_id)':'',['bills','payments','movements'].includes(n))));if(g!==loadGeneration)return;const priceIntent=sessionStorage.getItem('mb.intent');if(priceIntent&&!location.search){history.replaceState(null,'','/workspace?tab=Subscription&price='+encodeURIComponent(priceIntent));sessionStorage.removeItem('mb.intent')}const extra=await extraData(w);if(g!==loadGeneration)return;data={w,spaces,bills,payments,movements,tickets,...extra};const savedCurrency=localStorage.getItem('mb.currency.'+w.id);currency=workspaceCurrencies().includes(savedCurrency)?savedCurrency:w.currency;data.ratesLoading=['Dashboard','Reports'].includes(tab())||(tab()==='Cashbook'&&data.accounts.some(a=>a.currency!==myBudgetingCurrencies()[0]));drawWorkspace();if(data.ratesLoading)loadWorkspaceRates(g)}catch(e){if(g!==loadGeneration||redirectSessionError(e))return;root.innerHTML=nav()+`<main class="wrap panel section"><p role="alert">${safe(e.message)}</p><button data-retry>Retry</button> <button data-signout>Sign out</button></main>`}}
function drawWorkspace(){const w=data.w,t=tab();let body='';const os=monthOccurrences(month,currency);const totals=monthlyTotals(os);
if(t==='Dashboard'||t==='Reports') {
  const isReport = t === 'Reports';
  const list = os.filter(o => isReport || filter === 'All statuses' || o.status === filter);
  const listAction = isReport ? '<div class="row report-actions"><button data-export>Export CSV</button><button data-print>Print / Save PDF</button></div>'
    : select('Filter','status',['All statuses','Upcoming','Due soon','Overdue','Partial','Paid'],filter);
  body = monthOverview(os,totals) + `<section class="panel month-bills">
    <div class="between"><h2>${isReport ? 'Monthly breakdown' : 'Due this month'}</h2>${listAction}</div>
    ${list.map(billrow).join('') || workspaceEmpty('No matching bills this month.')}</section>
    <div id="workspace-exchange">${exchangeContents()}</div>`;
}
if(t==='Payments')body=`<section class="panel"><label>Search bills<input data-search type="search" value="${safe(search)}" placeholder="Name, category or currency"></label><div id="bill-list">${paymentList()}</div></section><section class="section panel"><h2>Payment history</h2>${data.payments.map(p=>{let b=data.bills.find(b=>b.id===p.bill_id);return b?`<div class="entry between"><span>${safe(b.name)} · ${p.paid_date}</span><b>${money(p.amount,b.currency)}</b></div>`:''}).join('')||workspaceEmpty('Your recorded payments will appear here.')}</section>`;
if(t==='Support') {
  const tickets = data.tickets.map(ticket => line(ticket.subject,ticket.status,action('Open thread','thread',ticket.id)));
  body = box(heading('Open a support ticket') + form('ticket',
    field('Subject','subject','text','maxlength="140"') +
    select('Category','category',['Account','Subscription/payment','Notifications','Technical','Other']) +
    select('Priority','priority',['Low','Normal','High','Urgent'],'Normal') +
    '<label>Description<textarea name="message" required maxlength="4000"></textarea></label>','Submit ticket')) +
    box(heading('Your tickets') + (tickets.join('') || workspaceEmpty('No tickets yet.')));
}
if(t==='Settings')body=`<div class="panel"><h2>Account settings</h2><p>${safe(session.user?.email||'')}</p><a class="btn" href="/forgot-password">Request password reset</a> <button data-signout>Sign out</button></div>`+accountCurrencySettings();
if(t==='Settings'&&w.kind!=='Personal')body+=box(heading('Shared workspace currency')+(data.role==='Owner'?form('workspace-currency',currencyPicker('Workspace default','currency',w.currency,myBudgetingCurrencies()),'Save workspace default'):'<p>Workspace default · '+safe(w.currency)+'</p>'));
if(t==='Family & Members'||t==='Subscription')body=`<div class="panel"><span class="chip">Personal Free</span><h2>${t==='Subscription'?'Your subscription':'Family workspace access'}</h2><p>${t==='Subscription'?'Your account includes a Personal workspace.':'Family invitations and shared bills require an active Family entitlement.'}</p>${btn('View plans','/pricing')}</div>`;
body=extraBody(t,body);
root.innerHTML=`<div class="workspace-screen">${workspaceHeader()}
  <div class="shell workspace-shell">${workspaceSidebar(w,t)}
    <main class="workspace-content" id="workspace-content" data-workspace-page="${safe(t)}" tabindex="-1">
      <div class="workspace-heading workspace-page-head between"><h1>${safe(t)}</h1>${['Dashboard','Payments'].includes(t)?'<div class="row"><button data-purchase>Record a purchase</button><button class="primary" data-add>Schedule a bill</button></div>':''}</div>
      ${body}
    </main></div></div>`;
}
function paymentList(){return data.bills.filter(b=>[b.name,b.currency,b.category].join(' ').toLowerCase().includes(search.toLowerCase())).map(b=>billrow(occurrence(b,monthDates(b,month)[0]||b.due_date))).join('')||workspaceEmpty('No matching bills.')}


const cats=['Housing','Utilities','School','Insurance','Loan','Subscription','Family contribution','Other'];
function showDetail(id,d){let b=data.bills.find(b=>b.id===id),o=occurrence(b,d);modal(safe(b.name),`<p>${d} · ${safe(b.category)} · ${o.status}</p><p>Due <b>${money(b.amount,b.currency)}</b> · Recorded <b>${money(o.paid,b.currency)}</b></p><div class="big">${money(o.left,b.currency)}</div><small>Remaining balance</small><h3>History</h3>${o.rows.map(p=>`<p>${p.paid_date} · ${money(p.amount,b.currency)} · ${safe(p.method)} · Paid by ${safe(p.payer_name)} · Recorded by ${safe(p.recorder_name)} · ${safe(p.reference)} ${proofButton(p)}</p>`).join('')||'<p>No payments recorded for this due date.</p>'}${o.status!=='Paid'?form('record',`<input type="hidden" name="id" value="${id}"><input type="hidden" name="due" value="${d}"><input type="hidden" name="key" value="${crypto.randomUUID()}">`+amountInput('Amount paid ('+b.currency+')','amount',b.currency,{max:o.left,value:o.left})+field('Actual paid date','paid','date',`max="${today()}" value="${today()}"`)+select('Payment method','method',['EFT','Cash','Card','Bank deposit','Other'])+payerSelect()+'<label>Reference (optional)<input name="reference" maxlength="160"></label>','Record payment'):''}`)}
document.addEventListener('click',async e=>{let b=e.target.closest('button');if(!b)return;let a=b.dataset;
if ('workspaceMenu' in a) {
  b.setAttribute('aria-expanded', String(b.getAttribute('aria-expanded') !== 'true'));
  return;
}
if('close'in a)dlg.close();
if('signout'in a){try{await post('/auth/v1/logout',{})}catch{}setSession(null);location.assign('/')}
if('retry'in a)workspace();
if('add'in a)modal('Schedule a bill',form('bill',field('Bill name','name','text','maxlength="160"')+currencyPicker('Bill currency','currency',data.w.currency,myBudgetingCurrencies())+amountInput('Amount due','amount',data.w.currency)+select('Category','category',cats)+field('First due date','due_date','date',`value="${today()}"`)+select('Recurrence','recurrence',['Once-off','Monthly','Quarterly','Yearly','Every N months','Every N days'])+field('Interval for custom schedules','interval_count','number','min="1" max="3650" value="1"')+field('Reminder days before due date','reminder','number','min="0" max="30" value="3"')+(data.w.kind==='Family'?choice('Responsible member','responsible',data.roster.map(m=>[m.id,m.name])):'')+'<label>Notes (optional)<textarea name="notes" maxlength="1000"></textarea></label>','Save bill'));
if('detail'in a)showDetail(a.detail,a.date);
if('movement'in a)modal('Cashbook movement',form('movement',field('Description','label')+select('Direction','direction',['Cash In','Cash Out'])+currencyPicker('Currency','currency',data.w.currency,myBudgetingCurrencies())+amountInput('Amount','amount',data.w.currency)+field('Value date','date','date',`value="${today()}"`),'Save movement'));
if ('export' in a) {
  const rows = [['Name', 'Due date', 'Currency', 'Due', 'Recorded', 'Remaining']];
  for (const item of monthOccurrences(month, currency)) {
    rows.push([item.b.name, item.d, currency, decimalAmount(minorUnits(item.b.amount,currency),currency), item.paid, item.left]);
  }
  const cell = value => {
    const text = String(value);
    const guarded = /^[\t\r\n]|^\s*[=+@＝＋－＠-]/u.test(text) ? "'" + text : text;
    return '"' + guarded.replaceAll('"', '""') + '"';
  };
  const csv = rows.map(row => row.map(cell).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob([csv], {type: 'text/csv'}));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'mushavo-' + month + '.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
});
document.addEventListener('input',e=>{if(e.target.name==='message'&&document.querySelector('#count'))document.querySelector('#count').textContent=e.target.value.length+' / 5,000';if(e.target.hasAttribute('data-search')){search=e.target.value;document.querySelector('#bill-list').innerHTML=paymentList()}});
document.addEventListener('change',e=>{let el=e.target;if(el.name==='viewCurrency'){currency=el.value;localStorage.setItem('mb.currency.'+data.w.id,currency);drawWorkspace()}if(el.name==='status'){filter=el.value;drawWorkspace()}if(el.hasAttribute('data-month')&&el.value){month=el.value;drawWorkspace()}});
document.addEventListener('submit',async e=>{let f=e.target;if(!f.dataset.form)return;e.preventDefault();
const button=f.querySelector('button[type=submit]');
if(!button || button.disabled)return;
let err=f.querySelector('.error'),v=Object.fromEntries(new FormData(f)),type=f.dataset.form;
const emailKey=v.email?.trim().toLowerCase();
const previousLimit=emailRetryWindows.get(f);
if(previousLimit && previousLimit.email===emailKey && previousLimit.until>Date.now()){
  err.hidden=false;
  err.textContent=emailLimitMessage(previousLimit.until);
  return;
}
button.disabled=true;err.hidden=true;
try{if(v.confirm&&v.password!==v.confirm)throw Error('The passwords must match.');
if (type === 'signup') {
  const price = new URLSearchParams(location.search).get('price');
  if (price) sessionStorage.setItem('mb.intent', price);
  const signup = await submitSignup({email:v.email,password:v.password,data:{full_name:v.name,currency:v.currency,currencies:budgetingCurrencyCodes(v.currency,v.selected_currencies)}});
  if (signup?.access_token) {
    const access = await checkAccess(signup);
    location.assign(landingPath(access));
  } else {
    f.innerHTML = '<p>Check your inbox and open the confirmation link to finish creating your account.</p>' + btn('Back to sign in','/app.html');
  }
  return;
}
if (type === 'login') {
  const signedIn = await api('/auth/v1/token?grant_type=password', {method:'POST', token:null, body:{email:v.email,password:v.password}});
  const access = await checkAccess(signedIn);
  location.assign(landingPath(access, new URLSearchParams(location.search).get('next')));
  return;
}
if(type==='forgot'||type==='resend'){
  if(type==='forgot')await api(emailRedirect('recover','/account-link/'),{method:'POST',token:null,body:{email:v.email}});
  else await sendConfirmationEmail('resend',{email:v.email,type:'signup'});
  f.innerHTML='<p role="status">If the address is eligible, check your inbox and open the newest email.</p>';
  return;
}
if(type==='reset'){await api('/auth/v1/user',{method:'PUT',body:{password:v.password}});location.assign(landingPath(await checkAccess()));return}
if(type==='contact'){
  const enquiry = {name:v.name.trim(), email:v.email.trim(), country:v.country.trim(), topic:v.topic, message:v.message.trim()};
  if (!enquiry.name || !enquiry.country) throw Error('Enter your name and country or region.');
  if (enquiry.message.length < 10) throw Error('Please describe your question in at least 10 characters.');
  await post(q('enquiries'), enquiry);
  confirmEnquiry(f, enquiry);
  return;
}
if(await handleExtra(type,v,f))return;
if(type==='bill'){await post(q('bills'),{...v,workspace_id:data.w.id})}
if(type==='record'){await post(q('rpc/record_payment'),{p_id:v.key,p_bill:v.id,p_due:v.due,p_date:v.paid,p_amount:v.amount,p_method:v.method,p_reference:v.reference,p_payer:v.payer||null})}
if(type==='movement'){await post(q('movements'),{workspace_id:data.w.id,label:v.label,amount:v.direction==='Cash In'?v.amount:'-'+v.amount,currency:v.currency,value_date:v.date})}
if(type==='ticket'){await post(q('tickets'),{workspace_id:data.w.id,...v})}
if(dlg.open)dlg.close();await workspace();notify('Saved successfully.')
}catch(ex){
  if(type!=='login'&&type!=='signup'&&redirectSessionError(ex))return;
  if(ex.retryAt>Date.now())emailRetryWindows.set(f,{email:emailKey,until:ex.retryAt});
  err.hidden=false;
  err.textContent=ex.code==='account_unavailable'?accountUnavailable:ex.message||'Check your connection and retry.';
}finally{button.disabled=false}});
function linkMessage(title, message, actions) {
  document.title=title+' | Mushavo Budget';
  return '<section class="auth">'+pagehead(title)+'<div class="panel"><p role="status">'+message+
    '</p><div class="actions">'+actions+'</div></div></section>';
}
function confirmedEmail(access) {
  return linkMessage('Email confirmed','Your email address is verified and your account is ready.',
    btn(access.staff_role?'Continue to staff console':'Continue to workspace',landingPath(access),'primary'));
}
function otherBrowserConfirmation() {
  return linkMessage('Confirmation link received','If you followed the link from your email, your address was verified before you reached this page. Sign in with your email address and password to continue.',
    btn('Sign in','/app.html','primary')+btn('Request a new confirmation email','/resend'));
}
function unavailableAccountLink(recovery=false, unknownType=false) {
  const freshLink=recovery?btn('Request a new password reset','/forgot-password','primary'):btn('Request a new confirmation email','/resend','primary');
  return linkMessage('Account link unavailable','This link may have expired or already been used. If you already confirmed your email, sign in with your password.',
    freshLink+(unknownType?btn('Request a new password reset','/forgot-password'):'')+btn('Back to sign in','/app.html'));
}
async function accountLinkPage(path,query,fragment) {
  const signup=path==='/confirm-email', type=fragment.get('type') || query.get('type');
  const recovery=type==='recovery';
  history.replaceState(null,'',signup?'/confirm-email/':'/account-link/');
  if (fragment.has('error') || fragment.has('error_code') || fragment.has('error_description') ||
      query.has('error') || query.has('error_code') || query.has('error_description')) {
    return unavailableAccountLink(recovery,!signup && !type);
  }
  const code=query.get('code');
  const verifier=code && localStorage.getItem(emailVerifierKey);
  const signupFallback=path!=='/account-link' && (type==='signup'||type==='email'||(!type && verifier));
  if ((signup || signupFallback) && code && !recovery) {
    if (!verifier) return otherBrowserConfirmation();
    try {
      // Supabase verifies the address before issuing this single-use code.
      const candidate=await api('/auth/v1/token?grant_type=pkce',{method:'POST',token:null,
        body:{auth_code:code,code_verifier:verifier}},false);
      if (!candidate?.user?.email_confirmed_at || !candidate.access_token) return unavailableAccountLink();
      if(localStorage.getItem(emailVerifierKey)===verifier)localStorage.removeItem(emailVerifierKey);
      return confirmedEmail(await checkAccess(candidate));
    } catch(error) {
      if(redirectSessionError(error))return '';
      if(error.code==='bad_code_verifier')return otherBrowserConfirmation();
      return unavailableAccountLink();
    }
  }
  const token=fragment.get('access_token');
  if (!token) return unavailableAccountLink(recovery,!signup && !type);
  try {
    const user=await api('/auth/v1/user',{token},false);
    const emailLink=signup || type==='signup' || type==='email';
    if (emailLink && !recovery && !user?.email_confirmed_at) return unavailableAccountLink();
    try {
      const access=await checkAccess({access_token:token,refresh_token:fragment.get('refresh_token'),user});
      if(recovery)return authPage('reset');
      if(emailLink)return confirmedEmail(access);
      location.replace(landingPath(access));
      return '';
    } catch(error) {
      if(redirectSessionError(error))return '';
      throw error;
    }
  } catch {return unavailableAccountLink(recovery);}
}
async function start(){let p=loc(),body;if(p==='/admin'){await adminPage();return}if(['/workspace','/v1'].includes(p)){await workspace();return}
const query=new URLSearchParams(location.search),fragment=new URLSearchParams(location.hash.slice(1));
const callbackKeys=['access_token','error','error_code','error_description','code'];
if(p==='/account-link'||p==='/confirm-email'||(['/', '/app.html','/sign-in'].includes(p) && callbackKeys.some(key=>fragment.has(key)||query.has(key)))) {
  body=await accountLinkPage(p,query,fragment);
  if(!body)return;
}
else if(Object.hasOwn(publicSite.pages,p)){await showPublicPage(p);return}else if(['/signup.html','/create-account'].includes(p))body=authPage('signup');else if(['/sign-in','/app.html'].includes(p)){
  if(session){
    try{location.replace(landingPath(await checkAccess(),new URLSearchParams(location.search).get('next')));return}
    catch(error){if(redirectSessionError(error))return;body=pagehead('Sign-in unavailable',safe(error.message))+'<button data-signout>Sign out</button>'}
  }else body=authPage('login');
}else if(p==='/forgot-password')body=authPage('forgot');else if(p==='/resend')body=authPage('resend');else body=pagehead('Page unavailable')+btn('Return home','/');root.innerHTML=nav()+'<main class="wrap">'+body+'</main>'+foot();if(location.hash&&!location.hash.includes('='))document.getElementById(location.hash.slice(1))?.scrollIntoView()}



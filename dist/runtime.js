'use strict';
const root=document.querySelector('#app'),dlg=document.querySelector('#dialog'),config=window.MUSHAVO_CONFIG;
const safe=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
// ISO 3166-1 alpha-2 codes. Keep the selector and migration 041 in sync.
// The payment country is a choice for this quote, independent of currency.
const paymentCountries = 'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW'.split(' ');
let paymentCountryLabels;
function paymentCountryName(code) {
  if (!paymentCountries.includes(code)) return '';
  if (!paymentCountryLabels && typeof Intl.DisplayNames==='function') {
    paymentCountryLabels=new Intl.DisplayNames(['en'],{type:'region'});
  }
  return paymentCountryLabels?.of(code) || code;
}
function paymentCountryOptions(selected) {
  return paymentCountries.map(code=>[code,paymentCountryName(code)])
    .sort((a,b)=>a[1].localeCompare(b[1],'en'))
    .map(([code,label])=>'<option value="'+code+'"'+(code===selected?' selected':'')+'>'+safe(label)+'</option>').join('');
}
function appVersion() {
  return document.querySelector('meta[name="application-version"]')?.content || '';
}
function appVersionLabel() {
  const number = appVersion();
  return number ? '<span class="app-version">Version ' + safe(number) + '</span>' : '';
}
// Format visible HTML text only. Optional breaks add no characters to copied values.
function displayText(value) {
  const text = String(value ?? '');
  if (!/[@/_-]/u.test(text)) return safe(text);
  function breakAfter(part, separators) {
    return part.split(separators).map((piece, i) => safe(piece) + (i % 2 ? '<wbr>' : '')).join('');
  }
  return text.split(/(\s+)/u).map(token => {
    const url = /^(https?:\/\/[^/?#]+|www\.[^/?#]+)([/?#].*)$/iu.exec(token);
    if (url) return safe(url[1]) + '<wbr>' + breakAfter(url[2], /([/?#&_-]+)/u);
    const email = /^([^@/]+)@([^@/]+\.[^@/]+)$/u.exec(token);
    if (email) return breakAfter(email[1], /([._+-]+)/u) + '<wbr>@' + safe(email[2]);
    if (token.length >= 16 && /[/_-]/u.test(token) && !/^https?:\/\//iu.test(token)) {
      return breakAfter(token, /([/_-]+)/u);
    }
    return safe(token);
  }).join('');
}
const money = (value, code) => formattedAmount(value,code);
const today=()=>new Date().toLocaleDateString('en-CA');
const btn=(title,url,cls='')=>`<a class="btn ${cls}" href="${url}">${title}</a>`;
const loc=()=>{const p=location.pathname.replace(/\/$/,'')||'/';return ({'/app':'/app.html','/signup':'/signup.html'})[p]||p};
const nav = () => publicSite.header(loc(), Boolean(session), Boolean(session?.appAccess?.staff_role));
const foot = () => publicSite.footer();
document.addEventListener('click', event => {
  if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
  const link = event.target.closest?.('a.back-to-top');
  if (!link) return;
  const main = document.getElementById(link.hash.slice(1));
  if (!main) return;
  event.preventDefault();
  main.focus({preventScroll:true});
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  window.scrollTo({top:0, behavior:reduced ? 'instant' : 'smooth'});
});
const names = ['Personal', 'Family', 'Business'];
// Shared by public pricing, signup and new workspace offers. Existing invoices
// and Business workspace billing retain the terms on their own records.
const annualOnly = (plan,cycle) => plan==='Business' && cycle==='Monthly';
let session = JSON.parse(localStorage.getItem('mb.session') || 'null'), data, adminData, loadGeneration = 0;
const field=(label,name,type='text',extra='')=>`<label>${label}<input type="${type}" name="${name}" required ${extra}></label>`;
const select=(label,name,opts,val='')=>`<label>${label}<select name="${name}">${opts.map(o=>`<option ${o===val?'selected':''}>${safe(o)}</option>`).join('')}</select></label>`;
const area=(label,name,min=1)=>`<label>${label}<textarea name="${name}" required minlength="${min}" maxlength="5000"></textarea></label>`;
const form=(id,inner,action,filter=false)=>`<form class="fields" data-form="${id}"${filter?' data-filter-form':''}>${inner}<p role="alert" class="error" hidden></p><button type="submit" class="dark">${action}</button></form>`;
const pagehead=(title,sub='')=>`<div class="pagehead"><h1>${title}</h1>${sub?`<p>${sub}</p>`:''}</div>`;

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

function sessionError(message, code) {
  return Object.assign(new Error(message), {code});
}
function reminderReturnParams() {
  const source=new URLSearchParams(location.search);
  const workspace=source.get('workspace'), tab=source.get('tab');
  if (source.has('notices')) {
    return tab==='Overview' && source.get('notices')==='1' &&
      /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(workspace||'') &&
      [...source.keys()].every(k=>['next','notices','tab','workspace'].includes(k)&&source.getAll(k).length===1)
      ? new URLSearchParams({workspace,tab,notices:'1'}) : null;
  }
  if (source.get('invitations')==='1' && (tab==='Dashboard'||!tab) &&
      [...source.keys()].every(k=>['next','invitations','tab','workspace'].includes(k)&&source.getAll(k).length===1)) {
    return new URLSearchParams({invitations:'1'});
  }
  if (['Support','Cashbook','Family & Members'].includes(tab)) {
    if (source.getAll('tab').length!==1 || source.getAll('workspace').length>1 ||
        [...source.keys()].some(key=>!['workspace','tab','next'].includes(key))) return null;
    if (!workspace && tab==='Family & Members' && !source.has('workspace')) return new URLSearchParams({tab});
    return /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(workspace||'') ?
      new URLSearchParams({workspace,tab}) : null;
  }
  if (!workspace || !/^[a-zA-Z0-9_-]{1,64}$/.test(workspace)) return null;
  const destination=new URLSearchParams({workspace,tab});
  if (tab==='Subscription' || tab==='Subscription & Billing') {
    const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
    if (!uuid.test(workspace) || source.has('price') || ['renew','receipt','review'].filter(k=>source.has(k)).length!==1 ||
        ['workspace','tab','renew','receipt','review','expires'].some(key=>source.getAll(key).length>1)) return null;
    if (source.has('receipt') || source.has('review')) {
      const intent=source.has('receipt')?'receipt':'review';
      if (!uuid.test(source.get(intent)) || source.has('expires')) return null;
      destination.set(intent,source.get(intent));
    } else {
      const expires=source.get('expires');
      if (source.get('renew')!=='1' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/.test(expires)
          || !Number.isFinite(Date.parse(expires))) return null;
      destination.set('renew','1');
      destination.set('expires',expires);
    }
  } else if (tab==='Settings') {
    if (source.get('reminders')==='verify') destination.set('reminders','verify');
  } else if (tab==='Payments') {
    const bill=source.get('bill'), installment=source.get('installment');
    if (!bill || !/^[a-zA-Z0-9_-]{1,64}$/.test(bill) || !/^\d{4}-\d{2}-\d{2}$/.test(installment)) return null;
    destination.set('bill',bill);
    destination.set('installment',installment);
  } else return null;
  return destination;
}
function financeRecord() {
  const source=new URLSearchParams(location.search);
  const record=source.get('record');
  return source.getAll('record').length===1 && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(record) ? record : null;
}
function workspaceSignInPath() {
  const path=loc();
  const query=new URLSearchParams(location.search);
  if ((path==='/admin' && query.get('tab')==='Payment Methods') ||
      (['/app.html','/sign-in'].includes(path) && query.get('next')==='methods')) return '/app.html?next=methods';
  if ((path==='/admin' && query.get('tab')==='Finance') ||
      (['/app.html','/sign-in'].includes(path) && query.get('next')==='finance')) {
    const id=financeRecord();
    if (id) return '/app.html?next=finance&record='+id;
  }
  const reminderSignIn=['/app.html','/sign-in'].includes(path) && new URLSearchParams(location.search).get('next')==='reminder';
  if (!['/workspace','/v1'].includes(path) && !reminderSignIn) return '/app.html';
  const destination=reminderReturnParams();
  return destination ? '/app.html?next=reminder&'+destination : '/app.html';
}
function redirectSessionError(error) {
  if (!['account_unavailable', 'session_expired'].includes(error.code)) return false;
  setSession(null);
  location.replace(error.code === 'account_unavailable' ? '/app.html?access=unavailable' : workspaceSignInPath());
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
    if (session?.user?.id !== previous.user?.id) throw sessionError('The signed-in account changed.', 'session_changed');
    if (session?.refresh_token !== previous.refresh_token) return;
    if (!refreshed?.access_token || !refreshed.refresh_token || !refreshed.user?.id ||
        refreshed.user.id !== previous.user.id) {
      throw sessionError('Please sign in again.', 'session_expired');
    }
    setSession({...refreshed, appAccess:previous.appAccess});
  })();
  try { return await refreshRequest; } finally { refreshRequest = null; }
}
// A paid date is a calendar date on the device. Only dated payment writes use
// this hint. The server validates the zone and supplies the clock itself.
function paymentDateHeaders(path, opts) {
  if (opts.method !== 'POST' || !path.startsWith('/rest/v1/rpc/') ||
      !opts.body?.p_date || !Object.hasOwn(opts.body,'p_method')) return {};
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (zone && /^[A-Za-z0-9_+/-]{1,80}$/.test(zone)) {
      return {'X-Client-Info':'mushavo-budget/1 tz='+zone};
    }
  } catch { /* Older WebViews use the server's UTC fallback. */ }
  return {};
}
async function api(path, opts = {}, retry = true) {
  const usesSession = !Object.hasOwn(opts, 'token');
  const subject = usesSession ? session?.user?.id : null;
  // On return from an idle tab, share one renewal before sending any REST
  // requests. Keep the existing 401 fallback for unknown or early expiry.
  if (usesSession && retry && path.startsWith('/rest/v1/') && session?.refresh_token &&
      session.expires_at && Date.now() >= session.expires_at * 1000) {
    await refreshSession();
    if (session?.user?.id !== subject) throw sessionError('The signed-in account changed.', 'session_changed');
    retry = false;
  }
  opts.signal?.throwIfAborted?.();
  const token = usesSession ? session?.access_token : opts.token;
  const res = await fetch(backendUrl(path), {
    method:opts.method || 'GET',
    signal:opts.signal, priority:opts.priority,
    headers:{apikey:config.key, ...(token && {Authorization:'Bearer ' + token}), 'Content-Type':'application/json',
      ...paymentDateHeaders(path,opts), ...opts.headers},
    ...(opts.body && {body:JSON.stringify(opts.body)})
  });
  const raw = await res.text();
  let value;
  try { value = JSON.parse(raw); } catch { value = raw; }
  if (usesSession && session?.user?.id !== subject) throw sessionError('The signed-in account changed.', 'session_changed');
  if (res.status === 401 && usesSession && session && retry && !path.startsWith('/auth/')) {
    if (token === session.access_token) await refreshSession();
    if (session?.user?.id !== subject) throw sessionError('The signed-in account changed.', 'session_changed');
    return api(path, opts, false);
  }
  if (!res.ok) {
    const message = value?.message || value?.msg || value?.error_description || 'The request failed. Please retry.';
    const code = res.status===403 && value?.details==='staff_mfa_required' ? 'staff_mfa_required' : message.includes(accountUnavailable) ? 'account_unavailable' : value?.error_code || value?.code;
    if (/^\/auth\/v1\/(signup|resend|recover|otp)\?/.test(path) && (res.status === 429 || code === 'over_email_send_rate_limit')) {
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
  if (access?.customer !== true && access?.staff_mfa_required !== true && !['Super Admin','Finance','Support'].includes(access?.staff_role)) {
    throw sessionError(accountUnavailable, 'account_unavailable');
  }
  if (!candidate && current.user?.id !== session?.user?.id) throw sessionError('Please sign in again.', 'session_expired');
  setSession({...(candidate || session), appAccess:access});
  return access;
}
function landingPath(access, next) {
  if (next==='policies' && !access.staff_mfa_required) return '/terms#policy-review';
  if (access.staff_role || access.staff_mfa_required) {
    if (next==='methods' && (access.staff_mfa_required || access.staff_role==='Super Admin')) return '/admin?tab=Payment+Methods';
    const id=next==='finance' && financeRecord();
    return id && (access.staff_mfa_required || ['Super Admin','Finance'].includes(access.staff_role))
      ? '/admin?tab=Finance&record='+id : '/admin';
  }
  if (access.customer && next === 'privacy') return '/privacy#requests';
  if (access.customer && next === 'reminder') {
    const destination=reminderReturnParams();
    if (destination) return '/workspace?'+destination;
  }
  return next === 'support' ? '/workspace?tab=Support' : '/workspace';
}
const post=(p,b)=>api(p,{method:'POST',body:b});
const q=p=>'/rest/v1/'+p;

const financialColumns = {accounts:'opening',bills:'amount',payments:'amount',movements:'amount',budgets:'amount',requests:'amount',prices:'amount',invoices:'amount'};
async function read(table, query='', embed='', allPages=false) {
  const column = financialColumns[table];
  const exact = column ? ',decimal_value:'+column+'::text' : '';
  const projection=table==='prices'?'id,plan,cycle,currency,amount,active,included_seats,monthly_seat_price,term_seat_price':'*';
  const path=q(table+'?select='+projection+exact+embed+query);
  let rows;
  if(allPages) {
    // Stable ordering and the exact total also handle installations with a lower PostgREST page cap.
    const ordered=path+',id&limit=500';
    const first=await api(ordered,{headers:{Prefer:'count=exact'},withTotal:true});
    rows=first.rows;
    const ids=new Set(rows.map(row=>row.id));
    while(rows.length<first.total) {
      const next=await api(ordered+'&offset='+rows.length);
      if(!next.length || rows.length+next.length>first.total || next.some(row=>ids.has(row.id))) {
        throw Error('The records changed during loading. Please retry.');
      }
      for(const row of next)ids.add(row.id);
      rows.push(...next);
    }
  } else rows=await api(path);
  if (column) for (const row of rows) {
    if (typeof row.decimal_value === 'string') row[column] = row.decimal_value;
    delete row.decimal_value;
  }
  return rows;
}
const rpc=(name,args,{signal,priority}={})=>api(q('rpc/'+name),{method:'POST',body:args,signal,priority});

function staffIcon(name) {
  return `<i class="staff-symbol" data-icon="${safe(name.toLowerCase())}" aria-hidden="true"></i>`;
}

// Cross the two application shells with a normal link. The destination checks
// access again, and the browser's unsaved-work prompt still applies.
function accountSwitchLink(toAdmin) {
  return '<a class="account-switch" href="'+(toAdmin?'/admin':'/workspace')+'">'+
    '<svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" '+
    'stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16m-4-4 4 4-4 4M20 17H4m4 4-4-4 4-4"/></svg>'+
    (toAdmin?'Admin console':'My workspace')+'</a>';
}

function accountDisplayName(user) {
  const names = [user?.user_metadata?.full_name, user?.user_metadata?.name, user?.email];
  return names.find(value => typeof value === 'string' && value.trim())?.trim() || 'Account';
}

function accountInitials(name) {
  const words = name.split('@')[0].trim().split(/\s+/u);
  return [words[0], ...(words.length > 1 ? words.slice(-1) : [])]
    .map(word => Array.from(word)[0] || '').join('').toLocaleUpperCase();
}

const pageForms = new Map();
const emailRetryWindows = new WeakMap();

document.addEventListener('click', async event => {
  const button = event.target.closest('button');
  if (!button) return;
  if ('close' in button.dataset && globalThis.unsavedWork?.canDismiss?.(dlg)!==false) dlg.close();
  if ('signout' in button.dataset) {
    try { await post('/auth/v1/logout', {}); } catch {}
    setSession(null);
    location.assign('/');
  }
});
document.addEventListener('submit', async event => {
  const currentForm = event.target;
  const type = currentForm.dataset.form;
  const save = pageForms.get(type) || pageForms.get('*');
  if (!type || !save) return;
  event.preventDefault();
  const button = currentForm.querySelector('button[type=submit]');
  if (!button || button.disabled) return;
  const error = currentForm.querySelector('.error');
  const values = Object.fromEntries(new FormData(currentForm));
  const email = values.email?.trim().toLowerCase();
  const previousLimit = emailRetryWindows.get(currentForm);
  if (previousLimit?.email === email && previousLimit?.until > Date.now()) {
    error.hidden = false;
    error.textContent = emailLimitMessage(previousLimit.until);
    return;
  }
  button.disabled = true;
  error.hidden = true;
  const finish = globalThis.unsavedWork?.begin(currentForm);
  try {
    if (values.confirm && values.password !== values.confirm) throw Error('The passwords must match.');
    const result = await save(type, values, currentForm);
    // A preview leaves the source form unsaved until its separate confirmation.
    finish?.(result?.keepDraft!==true);
    if (result?.redirectTo) location.assign(result.redirectTo);
  } catch (ex) {
    if (type !== 'login' && type !== 'signup' && redirectSessionError(ex)) return;
    if (ex.retryAt > Date.now()) emailRetryWindows.set(currentForm, {email, until:ex.retryAt});
    error.hidden = false;
    error.textContent = ex.code === 'account_unavailable' ? accountUnavailable : ex.message || 'Check your connection and retry.';
  } finally { finish?.(); button.disabled = false; }
});

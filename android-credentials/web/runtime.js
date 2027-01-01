'use strict';
const root=document.querySelector('#app'),dlg=document.querySelector('#dialog'),config=window.MUSHAVO_CONFIG;
// A profile selects a view within an already authenticated customer identity.
// Roles, membership, billing and staff MFA still come from the server.
const workspaceProfiles=(()=>{
  const valid=v=>v==='personal'||v==='business';
  const label=v=>v==='business'?'Business':'Personal & Family';
  const other=v=>v==='business'?'personal':'business';
  const sameEmail=(s,email)=>!!email && email.trim().toLowerCase()===s?.user?.email?.trim().toLowerCase();
  const view=s=>valid(s?.workspaceProfile)?s.workspaceProfile:s?.accountType;
  const scoped=s=>['staff','legacy'].includes(s?.accountType) && s.appAccess?.customer===true &&
    !s.appAccess.staff_mfa_required && !s.pendingProfile && valid(s.workspaceProfile) &&
    Array.isArray(s.workspaceProfiles) && s.workspaceProfiles.includes(s.workspaceProfile) &&
    Array.isArray(s.savedProfiles) && s.savedProfiles.includes(s.workspaceProfile);
  const mixed=s=>scoped(s) && s.workspaceProfiles.includes('personal') && s.workspaceProfiles.includes('business');
  // A saved Android row is only a hint for restoring a sign-in. Before it can
  // be opened, verify the identity, customer access and selected profile again.
  const canStore=s=>!!s?.user?.id && !s.pendingProfile && (valid(s.accountType)?
    !s.workspaceProfile && !s.savedProfiles :
    ['staff','legacy'].includes(s.accountType) && valid(s.workspaceProfile) &&
    Array.isArray(s.savedProfiles) && s.savedProfiles.length===1 && s.savedProfiles[0]===s.workspaceProfile);
  const pairable=s=>canStore(s) && s.appAccess?.customer===true && !s.appAccess.staff_mfa_required &&
    (valid(s.accountType)? !s.appAccess.staff_role : scoped(s) &&
      (s.accountType==='staff')===!!s.appAccess.staff_role);
  function validatePair(a,b){
    if(![a,b].every(s=>s?.appAccess?pairable(s):canStore(s)))
      throw Error('Only a verified customer workspace can be added. Staff access alone does not include a workspace.');
    if(a.user.id===b.user.id)throw Error('This login is already on this device. Choose its other workspace.');
    if(view(a)!=='business' && view(b)!=='business')
      throw Error('Two Personal & Family accounts cannot be signed in together. Choose a Business workspace.');
  }
  const missing=profile=>'No '+label(profile)+' workspace is linked to this email.';
  function checkAdditional(current,email,requested){
    if(mixed(current) || !valid(view(current)) || !sameEmail(current,email))return;
    if(valid(requested) && requested!==view(current))throw Error(missing(requested));
    throw Error('You’re already signed in to '+label(view(current))+' with this email.');
  }
  // An additional sign-in must never use the open account's token or
  // refresh path. No temporary credential is persisted while awaiting MFA.
  async function completeAdditional(raw,profile,verify,code,factor){
    const first=await verify(raw,null,profile);
    if(!first.appAccess?.customer)
      throw Error('This staff login has no customer workspace. Use an email with customer access.');
    if(!first.appAccess.staff_mfa_required){
      if(code || factor)throw Error('Verification changed. Reopen Add another account and try again.');
      if(!pairable(first))throw Error('No eligible customer workspace was confirmed for this login.');
      return first;
    }
    const owner=raw.user.id;
    const auth=(path,body)=>api('/auth/v1/'+path,{token:raw.access_token,signal:AbortSignal.timeout(15000),
      ...(body?{method:'POST',body}:{})},false);
    const user=await auth('user');
    if(user?.id!==owner)throw Error('The account changed. Please try again.');
    const factors=(user.factors||[]).filter(f=>f.status==='verified' && f.factor_type==='totp' && f.id)
      .map((f,i)=>({id:f.id,label:f.friendly_name||'Authenticator '+(i+1)}));
    if(!factors.length)throw Error('No verified authenticator is available. Contact your account recovery operator.');
    if(!/^[0-9]{6}$/.test(code) || !factors.some(f=>f.id===factor))
      throw Object.assign(Error('Verify this sign-in with your authenticator.'),{factors});
    const path='factors/'+encodeURIComponent(factor);
    const challenge=await auth(path+'/challenge',{});
    if(!challenge?.id)throw Error('Could not start verification. Please try again.');
    let verified;
    try{verified=await auth(path+'/verify',{challenge_id:challenge.id,code});}
    catch(e){
      if([400,401,403,422].includes(e.status))throw Object.assign(Error('Code not accepted. Try a new authenticator code.'),{retryCode:true});
      throw e;
    }
    if(!verified?.access_token || !verified.refresh_token || verified.user && verified.user.id!==owner)
      throw Error('Could not confirm the verified account. Please try again.');
    // Retain the latest candidate for local revocation if any following check fails.
    Object.assign(raw,verified,{user:verified.user||raw.user});
    const result=await verify(raw,null,profile);
    if(result.user.id!==owner || result.accountType!==first.accountType || !pairable(result) || view(result)!==profile)
      throw Error('Workspace access could not be confirmed after verification. Please sign in again.');
    return result;
  }
  // Pending MFA belongs only to this open form. Keep the candidate grant in
  // memory for at most two minutes, never in either saved account or the DOM.
  function verification(revoke){
    let pending;
    const timeout='Verification expired. Enter the password again.';
    function reset(form){
      if(!form?.elements?.code)return;
      form.querySelector('[data-account-verification]')?.remove();
      const pass=form.elements.password;
      pass.value='';pass.required=true;pass.closest('label').hidden=false;
      form.querySelector('p').textContent='Sign in to your other account. You’ll stay here until you switch.';
      form.querySelector('[type=submit]').textContent='Add account';
    }
    function clear(){
      const prior=pending;
      if(!prior)return;
      clearTimeout(prior.timer);
      pending=null;
      return prior;
    }
    function cancel(expired=false){
      const old=clear();
      if(!old)return;
      void revoke(old.raw);
      reset(old.form);
      if(expired && old.form.isConnected){
        const alert=old.form.querySelector('[role=alert]');
        alert.textContent=timeout;alert.hidden=false;
      }
    }
    function changed(form){
      if(pending?.form===form && (!sameEmail(pending.raw,form.elements.email.value) ||
          pending.profile!==form.elements.workspace_profile.value))cancel();
    }
    function take(form,owner,profile,email){
      if(!form?.elements?.code)return;
      if(!pending || pending.form!==form || pending.owner!==owner || !form.isConnected || !dlg.open ||
          pending.profile!==profile || !sameEmail(pending.raw,email) || Date.now()>=pending.until){
        cancel();reset(form);throw Error(timeout);
      }
      return clear();
    }
    function hold(error,raw,form,owner,profile,prior){
      if(!form?.isConnected || !dlg.open || !dlg.contains(form) || !raw?.access_token ||
         owner!==session?.user?.id || raw.user?.id===owner || raw.access_token===session.access_token ||
         !(error.factors || (error.retryCode && prior)))return false;
      const until=prior?.until||Date.now()+120000;
      if(until<=Date.now())return false;
      cancel();
      pending={raw,form,owner,profile,until,timer:setTimeout(()=>cancel(true),until-Date.now())};
      return true;
    }
    return {cancel,changed,take,hold,reset};
  }
  function promptForCode(form,factors){
    const verificationFields=document.createElement('div');
    verificationFields.className='fields';
    verificationFields.dataset.accountVerification='';
    const options=factors.map(f=>'<option value="'+safe(f.id)+'">'+safe(f.label)+'</option>').join('');
    verificationFields.innerHTML=(factors.length===1?'<input type="hidden" name="factor" value="'+safe(factors[0].id)+'">':
      '<label>Authenticator<select name="factor">'+options+'</select></label>')+
      '<label>Authenticator code<input type="text" name="code" autocomplete="one-time-code" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" required></label>';
    form.querySelector('[data-account-verification]')?.remove();
    form.querySelector('[role=alert]').before(verificationFields);
    const pass=form.elements.password;
    pass.value='';pass.required=false;pass.closest('label').hidden=true;
    form.querySelector('p').textContent='Enter the six-digit code from the authenticator app for this email.';
    form.querySelector('[type=submit]').textContent='Verify and add account';
    const line=form.querySelector('[role=alert]');
    line.hidden=true;line.textContent='';
  }
  const toggle=(selected='personal')=>{
    if(!valid(selected))selected='personal';
    const icons={
      personal:'<path d="M3 10 12 3l9 7v10H3zM9 20v-7h6v7"/>',
      business:'<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8 7V4h8v3M3 12q9 4 18 0M12 12v3"/>'
    };
    return '<fieldset class="workspace-toggle"><legend>Workspace</legend><div>'+
      ['personal','business'].map(type=>'<label><input type="radio" name="workspace_profile" value="'+type+'"'+
        (type===selected?' checked':'')+'><span><svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-linecap="round" stroke-width="1.8">'+
        icons[type]+'</svg>'+label(type).replace('&','&amp;')+'</span></label>').join('')+'</div></fieldset>';
  };
  function apply(next,context,previous=null,requested=''){
    if(requested && !valid(requested))throw Error('Choose a workspace.');
    const result={...next};
    for(const key of ['workspaceProfile','workspaceProfiles','pendingProfile','savedProfiles'])delete result[key];
    const prior=previous?.user?.id===next.user?.id?previous:null;
    const selected=requested||prior?.pendingProfile||prior?.workspaceProfile;
    if(next.appAccess?.staff_mfa_required){
      if(valid(selected)&&next.appAccess.customer)result.pendingProfile=selected;
      return result;
    }
    if(!next.appAccess?.customer)return result;
    // Existing single-purpose registrations keep their original type. A
    // selector cannot provision a company or turn an employee into an owner.
    if(valid(next.accountType)){
      if(requested && requested!==next.accountType)
        throw Error(missing(requested)+' Choose '+label(next.accountType)+' to sign in.');
      return result;
    }
    const available=context?.workspace_profiles;
    if(!Array.isArray(available)){
      if(prior?.workspaceProfile)throw sessionError('Workspace access changed. Sign in again.','account_unavailable');
      return result;
    }
    const profiles=[...new Set(available.filter(valid))];
    if(!profiles.length){
      if(prior?.workspaceProfile)throw sessionError('Workspace access changed. Sign in again.','account_unavailable');
      return result;
    }
    if(selected&&!profiles.includes(selected)){
      if(requested)throw Error(missing(selected)+' Choose '+label(profiles[0])+' to sign in.');
      if(prior?.workspaceProfile)throw sessionError('Workspace access changed. Sign in again.','account_unavailable');
    }
    const view=profiles.includes(selected)?selected:profiles[0];
    const saved=Array.isArray(prior?.savedProfiles)?prior.savedProfiles.filter(p=>profiles.includes(p)):[];
    return {...result,workspaceProfile:view,workspaceProfiles:profiles,savedProfiles:[...new Set([view,...saved])]};
  }
  return Object.freeze({apply,checkAdditional,mixed,label,other,toggle,view,scoped,sameEmail,
    canStore,pairable,validatePair,completeAdditional,promptForCode,verification});
})();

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
if(window.Capacitor?.isNativePlatform?.())sessionStorage.removeItem('mb.session');
let pendingAccountWrites=0;
let session = null, data, adminData, loadGeneration = 0;
const field=(label,name,type='text',extra='')=>`<label>${label}<input type="${type}" name="${name}" required ${extra}></label>`;
const select=(label,name,opts,val='')=>`<label>${label}<select name="${name}">${opts.map(o=>`<option ${o===val?'selected':''}>${safe(o)}</option>`).join('')}</select></label>`;
const area=(label,name,min=1)=>`<label>${label}<textarea name="${name}" required minlength="${min}" maxlength="5000"></textarea></label>`;
const form=(id,inner,action,filter=false)=>`<form class="fields" data-form="${id}"${filter?' data-filter-form':''}>${inner}<p role="alert" class="error" hidden></p><button type="submit" class="dark">${action}</button></form>`;
const pagehead=(title,sub='')=>`<div class="pagehead"><h1>${title}</h1>${sub?`<p>${sub}</p>`:''}</div>`;

function notify(msg){let t=document.querySelector('#toast');t.textContent=msg;clearTimeout(notify.timer);notify.timer=setTimeout(()=>t.textContent='',4000)}
function modal(title,body){dlg.innerHTML=`<div class="dialog-heading"><h2 id="dialog-title">${title}</h2><button aria-label="Close" data-close>×</button></div>${body}`;dlg.showModal()}
function setSession(next,committed=false) {
  if (!next || !savedSession.isCurrent(next.user?.id) && !committed)
    throw sessionError('The signed-in account changed.', 'session_changed');
  if (!next?.appAccess?.customer || next.appAccess.staff_mfa_required || next.user?.id!==session?.user?.id) { if (!next?.appAccess?.staff_role || next.appAccess.staff_mfa_required || next.user?.id!==session?.user?.id || next.appAccess.staff_role!==session?.appAccess?.staff_role || typeof adminPage!=='function') window.phonePolicy?.clear(); window.phoneLock?.protect?.(); }
  if (next?.appAccess?.staff_mfa_required) window.androidInbox?.clear();
  if (!next || next.user?.id !== session?.user?.id) {
    loadGeneration++;
    data = null;
    adminData = null;
  }
  const rotated=next.refresh_token!==session?.refresh_token;
  session=next;
  if(rotated && !committed)savedSession.persist(next);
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
  void savedSession.abandon();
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
    setSession({...previous,...refreshed, accountType:previous.accountType, appAccess:previous.appAccess});
    await savedSession.flush();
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
  const counted=session && !Object.hasOwn(opts,'token') && opts.method && opts.method!=='GET';
  if(counted)pendingAccountWrites++;
  try{return await requestApi(path,opts,retry);}
  finally{if(counted)pendingAccountWrites--;}
}
async function requestApi(path, opts, retry) {
  const usesSession = !Object.hasOwn(opts, 'token');
  const subject = usesSession ? session?.user?.id : null;
  if(subject)savedSession.assertCurrent(subject);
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
    cache:'no-store',credentials:'omit',redirect:'error',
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
async function checkAccess(candidate,requested='') {
  if(candidate)return savedSession.login(candidate,requested);
  const id=session?.user?.id;
  if(!id)throw sessionError('Please sign in again.','session_expired');
  savedSession.assertCurrent(id);
  const accessRequest=api('/rest/v1/rpc/app_access',{method:'POST',body:{},signal:AbortSignal.timeout(15000)});
  const contextRequest=api('/rest/v1/rpc/account_context',{method:'POST',body:{},signal:AbortSignal.timeout(15000)})
    .then(context=>({context}),error=>({error}));
  const access=await accessRequest;
  savedSession.assertCurrent(id);
  const staff=access?.staff_mfa_required===true||['Super Admin','Finance','Support'].includes(access?.staff_role);
  if(!staff && access?.customer!==true)throw sessionError(accountUnavailable,'account_unavailable');
  const result=await contextRequest;
  savedSession.assertCurrent(id);
  if('error' in result)throw result.error;
  const context=result.context;
  if(context?.user_id!==id || session.accountType!==context.account_type ||
     (context.account_type==='staff')!==staff)throw sessionError(accountUnavailable,'account_unavailable');
  const next=workspaceProfiles.apply({...session,appAccess:access},context,session);
  if(savedSession.paired && (!workspaceProfiles.pairable(next) || next.workspaceProfile!==session.workspaceProfile ||
     next.appAccess.staff_role!==session.appAccess?.staff_role))throw sessionError(accountUnavailable,'account_unavailable');
  const save=next.workspaceProfile!==session.workspaceProfile || next.pendingProfile!==session.pendingProfile ||
    JSON.stringify(next.savedProfiles)!==JSON.stringify(session.savedProfiles);
  if(save)await savedSession.persist(next);
  savedSession.assertCurrent(id);
  setSession(next,true);
  return access;
}
function landingPath(access, next) {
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
    const ids=new Set(rows.map(row=>row.id)), size=rows.length;
    const changed=()=>Error('The records changed during loading. Please retry.');
    if(ids.size!==size || size>first.total || !size && first.total>0)throw changed();
    // Respect the actual server cap. Fetch only two more pages at once and
    // merge in offset order, rejecting partial or overlapping responses.
    while(rows.length<first.total) {
      const offsets=[rows.length];
      if(rows.length+size<first.total)offsets.push(rows.length+size);
      const pages=await Promise.all(offsets.map(offset=>api(ordered+'&offset='+offset)));
      for(const page of pages) {
        if(page.length!==Math.min(size,first.total-rows.length))throw changed();
        for(const row of page) {
          if(ids.has(row.id))throw changed();
          ids.add(row.id);
          rows.push(row);
        }
      }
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
    await mobileSignOut();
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
    if (result?.redirectTo) location.replace(result.redirectTo);
  } catch (ex) {
    if (type !== 'login' && type !== 'signup' && redirectSessionError(ex)) return;
    if (ex.retryAt > Date.now()) emailRetryWindows.set(currentForm, {email, until:ex.retryAt});
    error.hidden = false;
    error.textContent = ex.code === 'account_unavailable' ? accountUnavailable : ex.message || 'Check your connection and retry.';
  } finally { finish?.(); button.disabled = false; }
});

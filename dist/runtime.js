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
// The opt-in pilot keeps each identity separate. A tab selects an ID, never a
// copy of another tab's access token. Only server responses classify accounts.
// The packaged app restores one session through its own lock, push and
// logout handlers. Never replace those handlers with browser storage.
const dualAccounts = config?.dualAccounts === true && !window.Capacitor?.isNativePlatform?.();
const accountSessions = dualAccounts ? createAccountSessions() : null;
let session = accountSessions ? accountSessions.initial() : JSON.parse(localStorage.getItem('mb.session') || 'null'),
    data, adminData, loadGeneration = 0;
if (accountSessions) globalThis.mushavoAccounts = accountSessions.controls;
const userAccounts=accountSessions?.menu;

function createAccountSessions() {
  const prefix='mb.account.v2.', selected='mb.active.v2', original='mb.session';
  const checked=new WeakSet();
  const deadline=()=>globalThis.AbortSignal?.timeout?.(15000);
  const changed=()=>sessionError('The signed-in account changed.','session_changed');
  const loginAgain=()=>sessionError('Please sign in again.','session_expired');
  const uid=value=>value?.user?.id;
  const proof=workspaceProfiles.verification(revoke);
  const {pairable,view,sameEmail}=workspaceProfiles;
  function validatePair(a,b){
    if(!pairable(a)||!pairable(b))throw Error('This login needs a separate sign-in. Choose an available customer workspace.');
    workspaceProfiles.validatePair(a,b);
  }
  const sameScope=(a,b)=>uid(a)===uid(b) && a.accountType===b.accountType && view(a)===view(b) &&
    (a.appAccess?.staff_role||null)===(b.appAccess?.staff_role||null);
  const busy=()=>pendingAccountWrites>0 || globalThis.unsavedWork?.hasPending?.() || globalThis.phoneLock?.blocked?.();
  const checkIdle=()=>{if(busy())throw Error('Finish your current work and unlock the app before switching accounts.');};
  const exclusive=fn=>{
    // Serialise slot admission, logout and refresh-token rotation across tabs.
    if (!globalThis.navigator?.locks?.request) throw Error('This browser cannot switch accounts safely.');
    return navigator.locks.request('mb.account-changes.v2',fn);
  };
  function readKey(key) {
    try {
      const saved=JSON.parse(localStorage.getItem(key));
      return typeof uid(saved)==='string' && uid(saved) && saved.access_token &&
        (key===original || key===prefix+uid(saved)) ? saved : null;
    } catch {return null;}
  }
  function entries() {
    const rows=[];
    for(let i=0;i<localStorage.length;i++) {
      const key=localStorage.key(i);
      if(!key?.startsWith(prefix))continue;
      const saved=readKey(key);
      if(saved)rows.push(saved);
    }
    // A pre-pilot login is recognised until its first successful access check.
    return rows.length?rows:[readKey(original)].filter(Boolean);
  }
  // Share one refresh credential across tabs. Each tab keeps its own view.
  const viewKey=id=>'mb.profile.v1.'+id;
  function localView(row){
    if(!workspaceProfiles.mixed(row))return row;
    const view=sessionStorage.getItem(viewKey(uid(row)));
    return row.savedProfiles?.includes(view) && row.workspaceProfiles.includes(view)?
      {...row,workspaceProfile:view}:row;
  }
  const lookup=id=>localView(entries().find(row=>uid(row)===id));
  function initial() {
    const id=sessionStorage.getItem(selected), rows=entries();
    const current=id===null && rows.length===1?rows[0]:rows.find(row=>uid(row)===id);
    sessionStorage.setItem(selected,uid(current)||'');
    const view=localView(current);
    if(view?.workspaceProfile)sessionStorage.setItem(viewKey(uid(view)),view.workspaceProfile);
    return view||null;
  }
  function isCurrent(id) {
    return !!id && sessionStorage.getItem(selected)===id && uid(session)===id && !!lookup(id);
  }
  function handles(key) {
    return key===null || key===original || key===prefix+uid(session);
  }
  function assertCurrent(id) {
    if(!isCurrent(id))throw changed();
  }
  function remove(id) {
    sessionStorage.removeItem(viewKey(id));
    localStorage.removeItem(prefix+id);
    if(uid(readKey(original))===id)localStorage.removeItem(original);
  }
  function save(value) {
    if(!uid(value) || !value.access_token)throw loginAgain();
    const others=entries().filter(row=>uid(row)!==uid(value));
    if(others.length>1)throw Error('Sign out of an account before adding another.');
    if(others.length)validatePair(value,others[0]);
    localStorage.setItem(prefix+uid(value),JSON.stringify(value));
    if(uid(readKey(original))===uid(value))localStorage.removeItem(original);
  }
  function set(next) {
    if(!next) {
      if(uid(session))remove(uid(session));
      sessionStorage.removeItem('mb.intent');
      sessionStorage.setItem(selected,'');
      return;
    }
    // Login and link callbacks pass through verify. Only the existing admin
    // console may replace a current same-user record after an MFA challenge.
    if(!checked.has(next) && (!session || loc()!=='/admin'))throw changed();
    if(session && uid(next)!==uid(session))throw changed();
    if(session)assertCurrent(uid(session));
    save(next);
    sessionStorage.setItem(selected,uid(next));
    if(next.workspaceProfile)sessionStorage.setItem(viewKey(uid(next)),next.workspaceProfile);
    else sessionStorage.removeItem(viewKey(uid(next)));
  }
  async function verify(value,previous=value,requested='') {
    const id=uid(value);
    if(!id || !value.access_token)throw loginAgain();
    const call=name=>api('/rest/v1/rpc/'+name,{method:'POST',body:{},token:value.access_token,signal:deadline()},false);
    // Independent self checks use the same token. Preserve access denial priority
    // even when context fails first or access is revoked during the request.
    const accessRequest=call('app_access');
    const contextRequest=call('account_context').then(context=>({context}),error=>({error}));
    const access=await accessRequest;
    const staff=access?.staff_mfa_required===true || ['Super Admin','Finance','Support'].includes(access?.staff_role);
    if(!staff && access?.customer!==true)throw sessionError(accountUnavailable,'account_unavailable');
    // Both calls use the same token. Migration 120 permits the context check during staff MFA.
    const result=await contextRequest;
    if('error' in result)throw result.error;
    const context=result.context;
    if(context?.user_id!==id || !['personal','business','legacy','staff'].includes(context.account_type) ||
        (context.account_type==='staff')!==staff)throw sessionError(accountUnavailable,'account_unavailable');
    const next=workspaceProfiles.apply({...value,appAccess:access,accountType:context.account_type},context,previous,requested);
    checked.add(next);
    return next;
  }
  async function renew(value) {
    if(!value?.refresh_token)throw loginAgain();
    try {
      const fresh=await api('/auth/v1/token?grant_type=refresh_token',
        {method:'POST',token:null,body:{refresh_token:value.refresh_token},signal:deadline()},false);
      if(uid(fresh)!==uid(value) || !fresh.access_token || !fresh.refresh_token)throw loginAgain();
      return {...value,...fresh,appAccess:value.appAccess,accountType:value.accountType};
    } catch(error) {
      if([400,401,403].includes(error.status)&&error.code!=='account_unavailable')throw loginAgain();
      throw error;
    }
  }
  const expired=value=>value.expires_at && Date.now()>=value.expires_at*1000;
  async function stored(id,force=false) {
    let value=lookup(id);
    if(!value)throw changed();
    if(force||expired(value)) {
      value=await renew(value);
      if(!lookup(id))throw changed();
      save(value);
    }
    return value;
  }
  async function verifiedStored(id) {
    const value=await stored(id);
    try {return await verify(value);}
    catch(error) {
      if(error.status!==401)throw error;
      try {return await verify(await stored(id,true));}
      catch(retry) {if(retry.status===401)throw loginAgain();throw retry;}
    }
  }
  function refresh() {
    const id=uid(session), previous=session?.refresh_token;
    return exclusive(async()=>{
      assertCurrent(id);
      const updated=await verify(await stored(id,lookup(id).refresh_token===previous));
      assertCurrent(id);
      if((session.accountType && updated.accountType!==session.accountType) ||
          (entries().length>1 && (!pairable(updated)||!sameScope(updated,session)))) {
        setSession(null);
        clearView();
        throw sessionError(accountUnavailable,'account_unavailable');
      }
      setSession(updated);
    });
  }
  function access(candidate,requested='') {
    const id=uid(session);
    return exclusive(async()=>{
      if(id)assertCurrent(id);
      if(candidate && id && uid(candidate)!==id)throw changed();
      let next;
      try{
        next=candidate?await verify(candidate,id?session:null,requested):await verifiedStored(id);
      }catch(e){
        if(requested && candidate?.access_token && candidate.access_token!==session?.access_token)await revoke(candidate);
        throw e;
      }
      if(uid(session)!==id)throw changed();
      if(id && entries().length>1 && (!pairable(next)||!sameScope(next,session)))throw sessionError(accountUnavailable,'account_unavailable');
      setSession(next);
      return next.appAccess;
    });
  }
  async function revoke(value) {
    try {await api('/auth/v1/logout?scope=local',{method:'POST',token:value.access_token,body:{},signal:deadline()},false);}
    catch {return false;}
    return true;
  }
  const summary=value=>({id:uid(value),accountType:view(value),active:isCurrent(uid(value))});
  const mixed=workspaceProfiles.mixed;
  function alternate(){
    if(!mixed(session)||entries().length!==1)return null;
    const profile=workspaceProfiles.other(session.workspaceProfile);
    return session.savedProfiles?.includes(profile)?{...session,workspaceProfile:profile}:null;
  }
  function checkSharedAccess(current) {
    if(!mixed(session)||mixed(current))return;
    assertCurrent(uid(current));
    checkIdle();
    const unchanged=current.workspaceProfile===session.workspaceProfile &&
      current.accountType===session.accountType && current.appAccess?.staff_role===session.appAccess?.staff_role;
    setSession(current);
    if(!unchanged){
      clearView();
      location.replace('/workspace/');
      throw changed();
    }
    // Access to the current view is still valid. Remove the revoked shortcut
    // and explain the change without redirecting or exposing another view.
    if(!pairable(current))root.querySelectorAll('[data-account-menu],[data-manage-accounts]').forEach(b=>b.remove());
    throw sessionError('The other workspace is no longer available. You’re still signed in to '+
      workspaceProfiles.label(current.workspaceProfile)+'.','profile_removed');
  }
  function add({email,password,profile='',code='',factor='',form=null}) {
    const id=uid(session);
    return exclusive(async()=>{
      assertCurrent(id);
      checkIdle();
      if(entries().length!==1 || session.savedProfiles?.length>1)throw Error('Sign out of an account before adding another.');
      workspaceProfiles.checkAdditional(session,email,profile);
      const current=await verifiedStored(id);
      checkSharedAccess(current);
      if(!sameScope(current,session))throw changed();
      const shared=mixed(current)&&mixed(session)&&sameEmail(current,email);
      if(shared){
        if(profile!==workspaceProfiles.other(current.workspaceProfile) || current.savedProfiles?.includes(profile))
          throw Error('That workspace is already signed in. Choose the other workspace.');
      } else if(!pairable(current))throw Error('This account must stay signed in separately.');
      const prior=proof.take(form,id,profile,email);
      let candidate=prior?.raw||await api('/auth/v1/token?grant_type=password',{method:'POST',token:null,body:{email,password},signal:deadline()},false);
      try {
        checkIdle();assertCurrent(id);
        if(!sameEmail(candidate,email)||shared!==(uid(candidate)===id))throw changed();
        const other=shared?await verify(candidate,null,profile):
          await workspaceProfiles.completeAdditional(candidate,profile,verify,code,factor);
        if(shared){
          if(uid(other)!==id)throw changed();
          // A password grant only proves identity. Never replace an existing
          // staff session (including its second factor) with a new grant.
          if(candidate.access_token!==current.access_token){
            const ok=await revoke(candidate);candidate=null;
            if(!ok)throw Error('Could not finish verifying the second workspace. Please retry.');
          }
          const refreshed=await verifiedStored(id);
          checkIdle();assertCurrent(id);
          checkSharedAccess(refreshed);
          if(!mixed(refreshed) || current.workspaceProfile!==refreshed.workspaceProfile ||
             !refreshed.workspaceProfiles.includes(profile) || refreshed.accountType!==current.accountType)throw changed();
          const enabled={...refreshed,savedProfiles:[refreshed.workspaceProfile,profile]};
          checked.add(enabled);
          setSession(enabled);
          return {id:profile,accountType:profile,active:false};
        }
        if(!sameEmail(other,email)||uid(other)===id)throw changed();
        validatePair(current,other);
        const confirmed=await verifiedStored(id);
        checkIdle();assertCurrent(id);
        if(!sameScope(confirmed,current))throw changed();
        validatePair(confirmed,other);
        setSession(confirmed);
        save(other);
        return summary(other);
      } catch(error) {
        if(proof.hold(error,candidate,form,id,profile,prior))throw error;
        if(candidate?.access_token && candidate.access_token!==current.access_token)await revoke(candidate);
        throw error;
      }
    });
  }
  // Render labels inside the session boundary. The public session list never
  // exposes usernames, email addresses, refresh keys or bearer tokens.
  function createMenu() {
    const customer=()=>(pairable(session)||mixed(session)) && isCurrent(uid(session));
    const kind=row=>workspaceProfiles.label(view(row));
    const glyph=row=>view(row)==='business'?
      '<path d="M3 7h18v13H3zM9 7V4h6v3M3 12q9 4 18 0M12 12v4"/>':
      '<path d="M3 11 12 3l9 8M5 9v11h14V9M10 20v-6h4v6"/>';
    function icon(row) {
      return '<span class="identity-icon" data-kind="'+safe(view(row))+'"><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round">'+glyph(row)+'</svg></span>';
    }
    function rowInfo(row,full=false) {
      const email=String(row.user.email||''),at=email.lastIndexOf('@');
      const mask=at>0?email.slice(0,Math.min(at,2))+'•••'+(at>3?email[at-1]:'')+email.slice(at):'Saved sign-in';
      return icon(row)+'<span class="identity-label"><strong>'+safe(kind(row))+'</strong><small><bdi>'+
        safe(full&&email?email:mask)+'</bdi></small></span>';
    }
    const notice='<p class="error" role="alert" hidden></p>';
    function button() {
      if(!customer())return '';
      const name=accountDisplayName(session.user);
      return '<button type="button" data-account-menu aria-haspopup="dialog" aria-label="Manage accounts, '+safe(kind(session))+'">'+
        '<span class="identity-avatar" aria-hidden="true">'+safe(accountInitials(name))+'</span>'+
        '<span class="identity-label"><strong dir="auto">'+safe(name)+'</strong><small>'+safe(kind(session))+'</small></span>'+
        '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M3 6l5 5 5-5" fill="none" stroke="currentColor" stroke-width="1.7"/></svg></button>';
    }
    function resume() {
      // Invitation, recovery and checkout pages have their own verification
      // destinations. Only offer a clean workspace here on ordinary sign-in.
      if(session || !['/sign-in','/app.html'].includes(loc()))return '';
      const params=new URLSearchParams(location.search);
      const warning=params.get('signout')==='local'?
        '<p role="status">Signed out on this device. Server sign-out could not be confirmed.</p>':'';
      if(params.has('next') && params.get('next')!=='reminder')return warning;
      const rows=entries().filter(pairable);
      if(!rows.length)return warning;
      return warning+'<section class="identity-panel identity-resume" aria-label="Saved sign-ins">'+
        '<h2>Continue with a saved account</h2>'+rows.map(row=>
          '<button type="button" class="identity-row" data-account-resume="'+safe(uid(row))+'">'+rowInfo(row)+
          '<span class="identity-action">Open</span></button>').join('')+notice+
        '<p class="identity-other">Or sign in with your email</p></section>';
    }
    function show(message='') {
      proof.cancel();
      if(!customer())return;
      const shared=entries().length===1 && mixed(session);
      const other=alternate()||entries().find(r=>uid(r)!==uid(session));
      const select=other?'<button type="button" class="identity-row" data-account-switch="'+safe(shared?other.workspaceProfile:uid(other))+'">'+
        rowInfo(other)+'<span class="identity-action">Switch</span></button>':
        '<button type="button" data-account-add><span aria-hidden="true">＋</span> Add another account</button>';
      modal('Accounts','<div class="identity-panel"><p class="identity-caption">On this device</p>'+
        '<div class="identity-row identity-current">'+rowInfo(session,true)+'<span class="identity-state">Current</span></div>'+
        select+'<p class="identity-help">'+(shared?
          (other?'One login covers both workspaces. Signing out closes both.':'You can add your other workspace or sign in with a different email.'):
          other?'Both accounts stay signed in when you switch.':
          'Keep up to two accounts signed in. Use your other email address.')+'</p>'+
        '<p role="status" class="identity-result">'+safe(message)+'</p>'+notice+
        '<div class="identity-footer"><button type="button" data-account-out>'+ (shared&&other?'Sign out of both workspaces':'Sign out of this account')+'</button>'+
        (other&&!shared?'<button type="button" data-account-all>Sign out of both accounts</button>':'')+'</div></div>');
    }
    function addForm() {
      // Credential fields are never financial drafts. The account API checks
      // unrelated unsaved forms and writes before and after authentication.
      modal('Add another account','<form class="identity-panel fields" method="post" data-account-form data-filter-form>'+
        (mixed(session)?'<p>Keep this email for your other workspace, or enter a different account’s email.</p>':
          '<p>Sign in to your other account. You’ll stay here until you switch.</p>')+
        workspaceProfiles.toggle(workspaceProfiles.other(view(session)))+
        '<label>Email<input type="email" name="email" inputmode="email" autocomplete="username" autocapitalize="none" spellcheck="false" required'+
        (mixed(session)?' value="'+safe(session.user.email)+'"':'')+'></label>'+
        '<label>Password<input type="password" name="password" autocomplete="current-password" required></label>'+
        notice+'<button type="submit" class="dark">Add account</button>'+
        '<button type="button" data-account-back>Back to accounts</button></form>');
      dlg.querySelector(mixed(session)?'input[name=password]':'input[name=email]').focus();
    }
    function problem(error) {
      if(error.code==='session_expired' || error.code==='account_unavailable' || error.code==='session_changed')
        return 'This saved sign-in is no longer available. Sign in again to continue.';
      if(error.status===429)return 'Too many attempts. Please try again later.';
      if(error.status===400||error.status===401||error.status===403)return 'Check the email and password and confirm your email before signing in.';
      if(error.status || error instanceof TypeError)return 'Unable to reach Mushavo Budget. Check your connection and try again.';
      return error.message||'Please try again.';
    }
    function report(panel,message) {
      const line=panel.querySelector('[role=alert]');
      line.hidden=false;
      line.textContent=message;
    }
    async function perform(panel,operation) {
      if(!panel?.isConnected || panel.hasAttribute('aria-busy'))return;
      const owner=uid(session);
      const controls=[...panel.querySelectorAll('button,input,select'),dlg.querySelector('[data-close]')].filter(Boolean);
      panel.setAttribute('aria-busy','true');
      controls.forEach(b=>b.disabled=true);
      try {await operation();}
      catch(error) {
        if(uid(session)!==owner || !panel.isConnected)return;
        if(panel.matches('[data-account-form]')){
          panel.elements.password.value='';
          if(panel.elements.code)panel.elements.code.value='';
          if(error.factors){
            workspaceProfiles.promptForCode(panel,error.factors);
            return;
          }
          if(!error.retryCode){proof.cancel();proof.reset(panel);}
        }
        if(error.code==='profile_removed'){
          modal('Accounts','<div class="identity-panel"><p role="alert">'+safe(error.message)+
            '</p><button type="button" class="dark" data-close>Continue</button></div>');
          return;
        }
        if(panel.querySelector('[data-account-switch]') && entries().length<2) {
          show();
          panel=dlg.querySelector('.identity-panel');
        } else if(!owner) {
          for(const b of panel.querySelectorAll('[data-account-resume]'))if(!lookup(b.dataset.accountResume))b.remove();
        }
        if(panel)report(panel,problem(error));
      } finally {
        panel?.removeAttribute('aria-busy');
        controls.forEach(b=>b.disabled=false);
        if(panel?.isConnected && panel.elements?.code)panel.elements.code.focus();
      }
    }
    document.addEventListener('cancel',event=>{
      if(event.target===dlg && dlg.querySelector('.identity-panel[aria-busy]'))event.preventDefault();
    },true);
    window.addEventListener('pagehide',()=>proof.cancel());
    document.addEventListener('close',event=>{
      if(event.target===dlg && !dlg.open)proof.cancel();
      // Drop closed forms and previews so an old company or sign-in cannot
      // remain attached to the shared dialog after navigation.
      if(event.target===dlg && !dlg.open && dlg.querySelector('.identity-panel,[data-brand-form]'))dlg.replaceChildren();
    },true);
    document.addEventListener('input',event=>{
      const {name,form}=event.target;
      if((name!=='email' && name!=='workspace_profile') || !form?.matches('[data-account-form],[data-form="login"]'))return;
      const line=form.querySelector('[role=alert]');
      if(line){line.hidden=true;line.textContent='';}
      if(form.matches('[data-account-form]'))proof.changed(form);
    },true);
    document.addEventListener('submit',event=>{
      const f=event.target;
      if(!f.matches?.('[data-account-form]'))return;
      event.preventDefault();
      if(!customer() || !dlg.open || !dlg.contains(f))return;
      proof.changed(f);
      const email=f.elements.email.value.trim().toLowerCase();
      const password=f.elements.password.value,profile=f.elements.workspace_profile?.value;
      const shared=mixed(session) && sameEmail(session,email);
      void perform(f,async()=>{
        const added=await add({email,password,profile,form:f,code:f.elements.code?.value,factor:f.elements.factor?.value});
        f.elements.password.value='';
        if(dlg.open && f.isConnected)show(kind(added)+(shared?' workspace added.':' account added.')+' Select Switch to open it.');
      });
    },true);
    document.addEventListener('click',event=>{
      const b=event.target.closest?.('button');
      if(!b||b.disabled)return;
      const a=b.dataset,panel=b.closest('.identity-panel');
      if(a.accountResume && !session && panel?.matches('.identity-resume'))
        return void perform(panel,()=>switchTo(a.accountResume));
      if(!customer())return;
      if('accountMenu' in a || 'manageAccounts' in a) {
        if(dlg.open || globalThis.phoneLock?.blocked?.())return;
        if(typeof setWorkspaceDrawer==='function')setWorkspaceDrawer(false);
        show();
        return;
      }
      if(!panel || !dlg.open || !dlg.contains(panel))return;
      if('accountBack' in a)return show();
      if('accountAdd' in a) {
        if(busy())return report(panel,'Finish your current work before adding another account.');
        return addForm();
      }
      if(a.accountSwitch)return void perform(panel,()=>switchTo(a.accountSwitch));
      if('accountOut' in a)return void perform(panel,()=>signOut());
      if('accountAll' in a && confirm('Sign out of both accounts on this device?'))
        void perform(panel,()=>signOut({all:true}));
    });
    window.addEventListener('storage',event=>{
      if(event.key && !event.key.startsWith(prefix))return;
      if(!session && document.querySelector('.identity-resume') && !busy())location.reload();
      else if(customer() && dlg.open && dlg.querySelector('.identity-panel:not([aria-busy])')) {
        // A routine refresh in another tab must not discard a partly entered email.
        if(dlg.querySelector('[data-account-form]') && entries().length===1)return;
        show();
      }
    });
    return {button,resume,customer};
  }
  function clearView() {
    proof.cancel();
    ++loadGeneration;
    session=null;
    data=adminData=null;
    if(dlg?.open)dlg.close();
    dlg?.replaceChildren?.();
    root?.replaceChildren?.();
    sessionStorage.removeItem('mb.intent');
  }
  function switchTo(target,{checkout=false}={}) {
    const id=uid(session);
    return exclusive(async()=>{
      checkIdle();
      if(id)assertCurrent(id);
      if(target==='personal'||target==='business'){
        if(!id || !mixed(session) || alternate()?.workspaceProfile!==target)throw changed();
        const current=await verifiedStored(id);
        checkIdle();assertCurrent(id);
        checkSharedAccess(current);
        if(!mixed(current) || current.accountType!==session.accountType || current.workspaceProfile!==session.workspaceProfile ||
           !current.savedProfiles?.includes(target) || !current.workspaceProfiles.includes(target))throw changed();
        const next={...current,workspaceProfile:target};
        checked.add(next);
        setSession(next);
        clearView();
        if(checkout && loc()==='/checkout')location.reload();
        else location.replace('/workspace/');
        return;
      }
      const saved=lookup(target);
      if(target===id || !saved)throw changed();
      let next;
      try {
        next=await verifiedStored(target);
      } catch(error) {
        if(['session_expired','account_unavailable'].includes(error.code))remove(target);
        throw error;
      }
      if(!pairable(next) || !sameScope(saved,next)) {
        remove(target);
        throw Error('This account now requires a separate sign-in.');
      }
      if(id){
        const current=await verifiedStored(id);
        if(!sameScope(current,session))throw changed();
        validatePair(current,next);
      }
      checkIdle();
      if(id)assertCurrent(id);
      if(uid(session)!==id || !lookup(target))throw changed();
      save(next);
      // Drop every component of the previous document before opening a new one.
      // No caller-supplied URL, workspace or company ID survives the switch.
      clearView();
      sessionStorage.setItem(selected,target);
      if(next.workspaceProfile)sessionStorage.setItem(viewKey(target),next.workspaceProfile);
      if(checkout && loc()==='/checkout')location.reload();
      else location.replace('/workspace/');
    });
  }
  function checkoutSwitch() {
    if(loc()!=='/checkout')throw changed();
    const savedView=alternate();
    if(savedView)return switchTo(savedView.workspaceProfile,{checkout:true});
    const other=entries().find(row=>uid(row)!==uid(session));
    if(other)return switchTo(uid(other),{checkout:true});
    checkIdle();
    assertCurrent(uid(session));
    clearView();
    sessionStorage.setItem(selected,'');
    location.reload();
  }
  function signOut({all=false}={}) {
    const id=uid(session);
    return exclusive(async()=>{
      if(id)assertCurrent(id);
      checkIdle();
      const rows=entries().filter(row=>all===true || uid(row)===id);
      for(const row of rows)remove(uid(row));
      sessionStorage.setItem(selected,'');
      clearView();
      const results=await Promise.all(rows.map(revoke));
      const revoked=results.every(Boolean);
      location.replace(config?.businessOnboarding===true && (!revoked||entries().length)?
        '/app.html'+(revoked?'':'?signout=local'):'/');
      return {removed:rows.length,revoked};
    });
  }
  function sync(event) {
    if(!session || (event.type==='storage' && !handles(event.key)))return;
    const id=uid(session), value=lookup(id), access=session.appAccess;
    if(!isCurrent(id) || value?.accountType!==session.accountType || value?.workspaceProfile!==session.workspaceProfile ||
        value?.appAccess?.customer!==access?.customer || value?.appAccess?.staff_role!==access?.staff_role ||
        value?.appAccess?.staff_mfa_required!==access?.staff_mfa_required) {
      clearView();
      location.reload();
    } else session=value;
  }
  window.addEventListener('storage',sync);
  window.addEventListener('pageshow',event=>{if(event.persisted)sync(event);});
  // An invitation is accepted server-side with a fresh password grant. Verify
  // the new Business view under the same lock as account additions. Keep other
  // tabs on their prior profile and never replace another customer's slot.
  function afterCompanyJoin(candidate){
    const currentId=uid(session), target=uid(candidate);
    return exclusive(async()=>{
      if(!target || !candidate?.refresh_token || uid(session)!==currentId)return false;
      checkIdle();
      if(currentId)assertCurrent(currentId);
      const prior=lookup(target), other=entries().filter(row=>uid(row)!==target);
      if(other.length>1 || prior && other.length || prior?.appAccess?.staff_role)return false;
      const fresh=await verify(candidate,null,'business');
      if(!pairable(fresh) || view(fresh)!=='business' || fresh.appAccess.staff_role)return false;
      let next=fresh;
      if(prior && mixed(fresh)){
        // The previous credential may still be in use on another Personal tab.
        // Verify that same credential again after the membership change.
        const existing=await verifiedStored(target);
        if(!mixed(existing) || existing.appAccess.staff_role || existing.accountType!=='legacy')return false;
        next={...existing,savedProfiles:['personal','business']};
        if(candidate.access_token!==next.access_token && !await revoke(candidate))return false;
      }
      if(other.length){
        const companion=await verifiedStored(uid(other[0]));
        if(!sameScope(other[0],companion))return false;
        validatePair(companion,next);
      }
      checkIdle();
      if(uid(session)!==currentId || !!lookup(target)!==!!prior)return false;
      if(currentId)assertCurrent(currentId);
      save(next);
      sessionStorage.setItem(selected,target);
      if(next.workspaceProfile)sessionStorage.setItem(viewKey(target),'business');
      else sessionStorage.removeItem(viewKey(target));
      sessionStorage.removeItem('mb.intent');
      return true;
    });
  }
  return {initial,set,refresh,access,assertCurrent,checkoutSwitch,afterCompanyJoin,
    menu:config?.businessOnboarding===true?createMenu():null,
    controls:Object.freeze({list:()=>entries().length===1 && mixed(session)?session.savedProfiles.map(v=>({id:v,accountType:v,active:v===session.workspaceProfile})):entries().map(summary),add,switchTo,signOut,isCurrent,handles})};
}

const field=(label,name,type='text',extra='')=>`<label>${label}<input type="${type}" name="${name}" required ${extra}></label>`;
const select=(label,name,opts,val='')=>`<label>${label}<select name="${name}">${opts.map(o=>`<option ${o===val?'selected':''}>${safe(o)}</option>`).join('')}</select></label>`;
const area=(label,name,min=1)=>`<label>${label}<textarea name="${name}" required minlength="${min}" maxlength="5000"></textarea></label>`;
const form=(id,inner,action,filter=false)=>`<form class="fields" data-form="${id}"${filter?' data-filter-form':''}>${inner}<p role="alert" class="error" hidden></p><button type="submit" class="dark">${action}</button></form>`;
const pagehead=(title,sub='')=>`<div class="pagehead"><h1>${title}</h1>${sub?`<p>${sub}</p>`:''}</div>`;

function notify(msg){let t=document.querySelector('#toast');t.textContent=msg;clearTimeout(notify.timer);notify.timer=setTimeout(()=>t.textContent='',4000)}
function modal(title,body){dlg.innerHTML=`<div class="dialog-heading"><h2 id="dialog-title">${title}</h2><button aria-label="Close" data-close>×</button></div>${body}`;dlg.showModal()}
function setSession(next) {
  if(accountSessions)accountSessions.set(next);
  if (!next || next.user?.id !== session?.user?.id) {
    loadGeneration++;
    data = null;
    adminData = null;
  }
  session = next;
  if(accountSessions)return;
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
  if (dualAccounts && config?.businessOnboarding===true && source.has('business')) {
    const business=source.get('business'),price=source.get('price');
    if (!['create','join','orders'].includes(business) ||
        [...source.keys()].some(k=>!['next','business','price'].includes(k)||source.getAll(k).length!==1) ||
        (price!==null && (business!=='create'||!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(price))))return null;
    return new URLSearchParams(price?{business,price}:{business});
  }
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
let refreshRequest, accountRenewal;
async function refreshSession() {
  // Simultaneous expired reads for the exact same session share one renewal.
  // A profile change, sign-out or token rotation cannot reuse this request.
  if(accountSessions) {
    const owner=session;
    if(owner && accountRenewal?.owner===owner)return accountRenewal.request;
    const pending=accountRenewal={owner,request:accountSessions.refresh()};
    try { return await pending.request; }
    finally { if(accountRenewal===pending)accountRenewal=null; }
  }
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
let pendingAccountWrites=0;
async function api(path, opts = {}, retry = true) {
  if(!accountSessions || !session || Object.hasOwn(opts,'token') || !opts.method || opts.method==='GET')
    return requestApi(path,opts,retry);
  pendingAccountWrites++;
  try {return await requestApi(path,opts,retry);}
  finally {pendingAccountWrites--;}
}
async function requestApi(path, opts, retry) {
  const usesSession = !Object.hasOwn(opts, 'token');
  const subject = usesSession ? session?.user?.id : null;
  if(accountSessions && subject)accountSessions.assertCurrent(subject);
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
  if(accountSessions && subject)accountSessions.assertCurrent(subject);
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
  if(accountSessions)return accountSessions.access(candidate,requested);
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
  if(workspaceProfiles.scoped(session) && !access.staff_mfa_required && !['methods','finance','policies','reminder'].includes(next))return '/workspace/';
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
    if(accountSessions) {
      try {await accountSessions.controls.signOut();}
      catch(error){notify(error.message);}
      return;
    }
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

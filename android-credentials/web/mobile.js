'use strict';

const nativeApp = window.Capacitor?.Plugins?.App;
const staffDocument = typeof adminPage === 'function';
const onCustomerPage = () => !staffDocument && isWorkspaceRoute();
const mobileLinks = new Set(['/privacy','/pricing?cycle=Annual#business','/resend','/contact?topic=Setup+help','/','/privacy#requests','/terms','/forgot-password','/contact?topic=Support','/sign-in/?next=invitations']);
let leaving = false;

// Only the signed Android build exposes the system credential sheet. Keep
// selection state per form, never a second copy of the selected password.
const phonePasswords = (() => {
  const plugin=window.Capacitor?.isNativePlatform?.()===true && window.Capacitor.Plugins?.MushavoPasswords;
  const selected=new WeakSet();
  const ready=()=>!leaving && !document.hidden && !window.phoneLock?.blocked();
  const noDialog=()=>!document.querySelector('dialog[open]');
  // Android can return a selection just before the WebView resumes. Wait for
  // the usual foreground/lock checks, then re-check the form before filling.
  function waitForResume() {
    return new Promise(resolve=>{
      const timer=setTimeout(finish,2500);
      function check() { if (ready()) finish(); }
      function finish() {
        clearTimeout(timer);
        document.removeEventListener('visibilitychange',check);
        document.removeEventListener('phone-access-ready',check);
        resolve();
      }
      document.addEventListener('visibilitychange',check);
      document.addEventListener('phone-access-ready',check);
    });
  }
  function connect(form) {
    if (!plugin?.choose) return;
    const button=form.querySelector('#use-saved-password');
    button.hidden=false;
    const {email,password}=form.elements;
    const reveal=form.querySelector('#reveal');
    let attempted=false, pending=false, revision=0;
    function edited() {
      ++revision;
      selected.delete(form);
    }
    for (const type of ['input','change','reset']) form.addEventListener(type,edited);
    form.addEventListener('submit',()=>{++revision;});
    async function choose(event) {
      const explicit=event.currentTarget===button;
      const start=revision;
      const current=()=>start===revision && form.isConnected && form.elements.email===email &&
        form.elements.password===password && !form.hasAttribute('aria-busy') && !session?.user &&
        ready() && noDialog() && (explicit || (!email.value && !password.value));
      if (!event.isTrusted || pending || (!explicit && attempted) || !current()) return;
      attempted=pending=true;
      button.disabled=true;
      try {
        await mobileTransport.requireNativeBuild();
        if (!current()) return;
        const result=await plugin.choose();
        if (result?.password && !ready() && !leaving) await waitForResume();
        if (!current() || typeof result?.email!=='string' || !result.email.trim() ||
            typeof result.password!=='string' || !result.password) return;
        password.type='password';
        reveal.textContent='Show';
        reveal.setAttribute('aria-label','Show password');
        email.value=result.email.trim();
        password.value=result.password;
        selected.add(form);
        form.querySelector('[role=alert]').hidden=true;
        form.querySelector('[type=submit]').focus();
      } catch {
        // Cancellation or an unavailable provider leaves manual entry intact.
      } finally {
        pending=false;
        button.disabled=false;
      }
    }
    for (const target of [email,password,button]) target.addEventListener('click',choose);
  }
  async function offer(user,expectedEmail,password,current) {
    if (!plugin?.save || !user?.id || typeof user.email!=='string' || !user.email.trim() ||
        user.email.trim().toLowerCase()!==expectedEmail || !password) return;
    try {
      await mobileTransport.requireNativeBuild();
      if (ready() && current()) await plugin.save({email:user.email.trim(),password});
    } catch { /* A cancelled or failed save cannot change the auth result. */ }
  }
  return Object.freeze({connect,offer,noDialog,wasSelected:form=>selected.has(form)});
})();

async function mobileSignOut() {
  if(leaving)return;
  try{if(window.phoneLock?.blocked?.())await savedSession.lockedExit();else await savedSession.signOut();}
  catch{notify('Unable to sign out. Reopen the app to confirm your saved accounts.');}
}

function showPhoneLogin() {
  document.body.dataset.surface='auth';
  const access = new URLSearchParams(location.search).get('access');
  const message = access==='unavailable' ? accountUnavailable : '';
  root.innerHTML = '<main class="mobile-login"><section aria-labelledby="welcome">'+
    '<div class="mobile-brand"><img src="/assets/mushavo-budget-wb2.png" width="112" height="112" alt="Mushavo Budget"></div>'+
    '<h1 id="welcome">Welcome back</h1>'+
    '<p>Sign in with your customer, staff or admin account.</p>'+
    userAccounts.resume()+
    '<form id="mobile-login" data-filter-form data-form="login" method="post">'+
    (typeof workspaceProfiles!=='undefined'?workspaceProfiles.toggle('personal'):'')+
    '<label for="email">Email address</label><input id="email" type="email" inputmode="email" enterkeyhint="next" name="email" autocomplete="username" autocapitalize="none" spellcheck="false" required placeholder="you@example.com">'+
    '<label for="password">Password</label><div class="phone-password">'+
    '<input type="password" name="password" id="password" enterkeyhint="go" autocomplete="current-password" required placeholder="Enter your password">'+
    '<button type="button" id="reveal" aria-controls="password" aria-label="Show password">Show</button></div>'+
    '<div class="phone-login-options"><button type="button" id="use-saved-password" class="phone-confirm" hidden>Use saved password</button>'+
    '<button type="button" class="phone-forgot" data-phone-account="forgot">Forgot password?</button></div>'+
    '<p role="alert" class="error" '+(message?'':'hidden')+'>'+safe(message)+'</p>'+
    '<button class="phone-continue" type="submit"><span aria-live="polite">Sign in</span>'+
    '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12h16m-7-7 7 7-7 7"/></svg></button></form>'+
    '<button class="phone-create" type="button" data-phone-account="signup">Create account</button>'+
    '<button type="button" class="phone-confirm" data-phone-account="resend">Resend confirmation email</button></section>'+
    '<footer><a href="/privacy">Privacy</a><i aria-hidden="true"></i><a href="/terms">Terms of use</a>'+
    (window.mushavoTheme?.control()||'')+'<small>Android · Version '+safe(appVersion())+'</small></footer></main>';
  const password = document.getElementById('password');
  phonePasswords.connect(document.getElementById('mobile-login'));
  document.getElementById('reveal').onclick = event => {
    const hidden = password.type==='password';
    password.type=hidden?'text':'password';
    event.currentTarget.textContent=hidden?'Hide':'Show';
    event.currentTarget.setAttribute('aria-label',(hidden?'Hide':'Show')+' password');
  };
}

pageForms.set('login',async (_type,values,form) => {
  if (!navigator.onLine) throw Error('You’re offline. Reconnect and try again.');
  form.setAttribute('aria-busy','true');
  const submit = form.querySelector('[type="submit"] span');
  submit.textContent='Signing in…';
  const selected=phonePasswords.wasSelected(form);
  const email=values.email.trim().toLowerCase();
  try {
    const signedIn = await api('/auth/v1/token?grant_type=password',{
      method:'POST',token:null,body:{email,password:values.password}
    });
    const access=await checkAccess(signedIn,values.workspace_profile);
    const destination=landingPath(access);
    form.elements.password.value='';
    if (!selected && !access.staff_mfa_required) {
      await phonePasswords.offer(signedIn.user,email,values.password,()=>
        form.isConnected && phonePasswords.noDialog() && session?.user?.id===signedIn.user.id &&
        session.access_token===signedIn.access_token && !session.appAccess?.staff_mfa_required);
    }
    if(destination==='/admin' && !profileLanding())return {redirectTo:'/admin.html'};
    if(savedSession.isCurrent(signedIn.user.id))openPhone();
    return {};
  } catch(error) {
    form.elements.password.value='';
    if (error instanceof TypeError) throw Error('Could not reach Mushavo. Check your connection and try again.');
    if (error.status===400 && error.code==='invalid_credentials') throw Error('Check your email address and password.');
    throw error;
  } finally {
    form.removeAttribute('aria-busy');
    submit.textContent='Sign in';
  }
});

function phoneBar(section) {
  const items=[
    ['Dashboard','Home','M3 10 12 3l9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1Z'],
    ['Payments','Payments','M5 3h14v18l-3.5-2-3.5 2-3.5-2L5 21ZM9 8h6M9 12h4'],
    data.w.kind==='Personal'
      ? ['Cashbook','Cashbook','M20 8V6H4a2 2 0 0 1 2-2h11M4 6v12a2 2 0 0 0 2 2h14v-5M21 11h-5v4h5Z']
      : ['Family & Members','Family','M3 20v-1a5 5 0 0 1 5-5h2a5 5 0 0 1 5 5v1M13 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0Zm4-3q6 3 0 6m0 4q5 1 4 6'],
    ['Reports','Reports',globalThis.reportsTrial?.locked() ? workspacePaths.lock : 'M4 20h16M6 16v-5m6 5V4m6 12V8']
  ];
  return '<nav class="phone-bar" aria-label="Quick access">'+items.map(([name,label,d])=>
    '<a href="'+safe(workspaceUrl(name))+'" data-shortcut="'+safe(name)+'"'+(name===section?' aria-current="page"':'')+'>'+
    '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="'+d+'"/></svg>'+
    label+'</a>').join('')+'</nav>';
}
function updatePhoneBar(section) {
  for(const a of document.querySelectorAll('[data-shortcut]')) {
    if(a.dataset.shortcut===section) a.setAttribute('aria-current','page');
    else a.removeAttribute('aria-current');
  }
}
document.addEventListener('workspace-drawer-change',()=>{
  const bar = document.querySelector('.phone-bar');
  if (bar) bar.inert=!!document.querySelector('.drawer-open');
});
document.addEventListener('click',async event=>{
  const account=event.target.closest?.('button[data-phone-account]');
  if (account) {
    event.preventDefault();
    if (!leaving && !session?.user && !document.querySelector('#mobile-login[aria-busy=true]')) {
      await window.phoneForms.open(account.dataset.phoneAccount);
    }
    return;
  }
  const link=event.target.closest?.('a[href]');
  if(!link) return;
  const href=link.getAttribute('href');
  if(href.startsWith('#') || /^\/(workspace|admin)\/?(?:\?|$)/.test(href)) return;
  // Let Android offer the operator's mail app for website payment enquiries.
  if(staffDocument && link.closest('[data-staff-requests]') &&
     ['Super Admin','Finance'].includes(adminData?.role) && link.textContent.includes('@') &&
     !/[\r\n]/.test(link.textContent) && href==='mailto:'+encodeURIComponent(link.textContent).replaceAll('%40','@')) return;
  event.preventDefault();
  if (!mobileLinks.has(href)) return;
  // Signed-in customers can request a reset in the public form without
  // replacing their app session or passing any credentials in the link.
  const recovery=href==='/forgot-password';
  const url='https://mushavobudget.com'+(recovery?'/forgot-password/':href);
  try { await window.Capacitor.Plugins.Browser.open({url}); }
  catch {
    const error=link.closest('[data-policy-review]')?.querySelector('[role=alert]');
    if (error) error.textContent='Could not open this document. Visit '+url+' in your browser.';
    else if (recovery) notify('Could not open password reset. Try again or visit mushavobudget.com/forgot-password/ in your browser.');
    else notify('Could not open this page. Use mushavobudget.com in your browser.');
  }
},true);

function phoneBack({canGoBack}) {
  if (leaving) return;
  if (window.phoneLock?.blocked()) { void nativeApp?.minimizeApp(); return; }
  if (savedSession.operating || dlg.open && dlg.querySelector('.identity-panel[aria-busy],[data-brand-form][aria-busy]'))return;
  if (window.androidUpdates?.back()) return;
  if (document.querySelector('dialog[data-policy-review][open]')) return;
  if (window.phoneEmail?.back()) return;
  if (window.phoneForms?.back()) return;
  if (window.phoneLock?.back()) return;
  if (window.androidPush?.back()) return;
  if (globalThis.planEditor?.back?.()) return;
  if (dlg.open) {
    if (unsavedWork.canDismiss(dlg,true)) dlg.close();
    return;
  }
  const closeAlerts=document.querySelector('[data-staff-notifications][open] [data-alert-close]');
  if(closeAlerts) {closeAlerts.click();return;}
  if(document.querySelector('.drawer-open')) {setWorkspaceDrawer(false);return;}
  const menu = document.querySelector('.staff-menu-toggle[aria-expanded="true"]');
  if (menu) {menu.click();menu.focus();return;}
  if (session && (staffDocument || onCustomerPage()) && canGoBack) {
    if(!unsavedWork.hasPending() || confirm('Leave without saving?')) history.back();
  } else {
    void nativeApp?.minimizeApp();
  }
}
function showNetworkState() {
  document.getElementById('connection').hidden=navigator.onLine;
}
window.addEventListener('online',showNetworkState);
window.addEventListener('offline',showNetworkState);
showNetworkState();

window.phoneEmail?.start(nativeApp);
if (nativeApp) {
  void nativeApp.addListener('backButton',phoneBack);
  let backgroundAt;
  void nativeApp.addListener('appStateChange',async ({isActive})=>{
    if (!isActive) { document.documentElement.classList.add('mb-private'); savedSession.pause(); window.androidPush?.pause?.();backgroundAt=Date.now(); window.phoneLock?.pause(); window.liveWorkspace?.pause(); return; }
    if (window.phoneLock && !await window.phoneLock.enter()) return;
    const available=await savedSession.resume();
    if(!window.phoneLock?.blocked() && !document.hidden)document.documentElement.classList.remove('mb-private');
    if(!available)return;
    window.androidUpdates?.resume();
    window.phoneEmail?.resume();
    document.dispatchEvent(new Event('phone-access-ready'));
    window.androidPush?.resume();

    window.liveWorkspace?.resume();
    if (backgroundAt && session && !dlg.open && !unsavedWork.hasPending()) {
      if (staffDocument && adminData && !document.querySelector('#mb-inbox[open]')) {
        // Revalidate on return. Do not replace an active authenticator challenge.
        void adminPage('return');
      }
    }
    backgroundAt=null;
  });
}
// A restored WebView must pass through the native gate and fresh server checks.
window.addEventListener('pageshow',event=>{
  if(event.persisted){document.documentElement.classList.add('mb-private');location.replace('/app.html');}
},true);
// The web console expects /admin in history. Capacitor serves its own local
// HTML entry for that page so staff and workspace handlers never run together.
function profileLanding(){
  return typeof workspaceProfiles!=='undefined' && workspaceProfiles.scoped(session) &&
    session?.appAccess?.customer===true && !session.appAccess.staff_mfa_required &&
    ['personal','business'].includes(session.workspaceProfile);
}
function openPhone() {
  window.phoneEmail?.ready();
  if (staffDocument) {
    document.body.dataset.surface='staff';
    history.replaceState(null,'','/admin'+location.search+location.hash);
    if (!session?.user) location.replace('/app.html');
    else void adminPage();
  } else if (!session?.user) {
    if (onCustomerPage() || loc()==='/admin') history.replaceState(null,'','/app.html');
    showPhoneLogin();
  } else if (loc()==='/admin') {
    location.replace('/admin.html'+location.search+location.hash);
  } else if (!onCustomerPage() && !profileLanding() && landingPath(session.appAccess || {})==='/admin') {
    location.replace('/admin.html');
  } else {
    document.body.dataset.surface='workspace';
    const query=new URLSearchParams(location.search);
    if(!onCustomerPage())history.replaceState(null,'','/workspace'+(query.has('business')?location.search:''));
    if(query.has('alerts'))notify('Check this phone’s notification settings.');

    void workspace();
  }
}
if (window.phoneLock) void window.phoneLock.enter();
else root.innerHTML='<main class="mobile-wait" role="alert">Please reopen the installed Mushavo Budget app to unlock your account.</main>';

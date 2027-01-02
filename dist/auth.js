'use strict';
const emailVerifierKey = 'mb.email-verifier';
const invitationVerifierKey = 'mb.invitation-verifier';
const invitationEntry = '/sign-in/?next=invitations';
const deletionProofEntry = invitationEntry+'&proof=deletion';
const invitationReview = '/workspace?invitations=1';
const invitationDomain = 'https://mushavobudget.com';
const invitationCallbackHost = 'https://mushavo-budget1.pages.dev';

const businessRegistration=()=>config?.dualAccounts===true && config?.businessOnboarding===true;
const companyInbox=()=>businessRegistration() && session?.accountType==='business'
  ? '/workspace/?business=join' : invitationReview;

function chooseAccountPage() {
  document.title='Create account | Mushavo Budget';
  const choice=(href,title,detail)=>'<a class="account-path" href="'+href+'"><span><strong>'+title+
    '</strong><small>'+detail+'</small></span><span aria-hidden="true">→</span></a>';
  return '<section class="auth account-start">'+pagehead('Create an account','How will you use Mushavo Budget?')+
    '<nav aria-label="Choose account type">'+
    choice('/signup.html?plan=Free','Personal &amp; Family','Manage your own money and share household bills.')+
    choice('/signup.html?business=create','Start a business workspace','Choose an annual plan and invite your team.')+
    choice('/signup.html?business=join','Join a business','Use the email address your employer invited.')+
    '</nav><div class="entry">Already have an account? <a href="/sign-in/">Sign in</a></div></section>';
}

// Both public sign-up routes, including old bookmarks, must use current
// availability. Check again at submit so a stale tab cannot start a sale.
async function signupSelection() {
  const params = new URLSearchParams(location.search);
  const mode=businessRegistration()?params.get('business'):null;
  if(mode!==null && (!['join','create'].includes(mode) || params.getAll('business').length!==1 ||
      params.has('plan') && params.get('plan')!=='Business' || params.getAll('price').length>1))
    throw Error('Choose how you want to use Business and try again.');
  if(mode==='join') {
    if(params.has('price') || params.has('cycle'))throw Error('Choose Join a business to use an invitation.');
    // Employees can register even when sales of new companies are paused.
    return {plan:'Business',business:'join'};
  }
  let catalog;
  try {
    catalog = await api(q('rpc/public_plan_comparison'), {method:'POST',token:null,body:{}});
    if (!Array.isArray(catalog?.plans) || !Array.isArray(catalog?.prices)) throw Error();
  } catch {
    throw Error('We could not check plan availability. Please try again.');
  }
  const id = params.get('price');
  const offer = id && catalog.prices.find(p=>p.id===id && p.active!==false && Number(p.decimal_value ?? p.amount)>0);
  const plan = mode==='create'?'Business':params.get('plan') || offer?.plan || 'Free';
  const allowed = catalog.plans.some(p=>p.plan===plan && p.available===true);
  if (allowed && (annualOnly(plan,params.get('cycle')) || annualOnly(plan,offer?.cycle))) {
    throw Error('Business is available with an annual subscription only. Choose Annual on the pricing page.');
  }
  if(businessRegistration() && plan==='Business') {
    const eligible=p=>p?.plan==='Business' && p.cycle==='Annual' && p.active!==false &&
      /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(p.id) && Number(p.decimal_value??p.amount)>0;
    if(!allowed || (params.has('price') ? !eligible(offer) : !catalog.prices.some(eligible)) ||
        params.has('cycle') && params.get('cycle')!=='Annual' ||
        offer && params.has('currency') && offer.currency!==params.get('currency'))
      throw Error('This annual Business plan is unavailable. Check the latest prices or join a company by invitation.');
    return {plan,price:offer?.id,business:'create',currency:offer?.currency};
  }
  if (!allowed || (plan==='Free' ? params.has('price') : !offer || offer.plan!==plan ||
      params.has('cycle') && offer.cycle!==params.get('cycle') ||
      params.has('currency') && offer.currency!==params.get('currency'))) {
    throw Error('This plan is unavailable for new signups. Choose an available plan on the pricing page.');
  }
  return {plan,price:offer?.id};
}

async function signupPage() {
  try {
    const params=new URLSearchParams(location.search);
    if(businessRegistration() && !['business','plan','price'].some(key=>params.has(key)))return chooseAccountPage();
    const {plan,business,price} = await signupSelection();
    if(businessRegistration() && session?.user?.id) {
      if(business && session.accountType==='business')return linkMessage('Business account',
        'You are already signed in. Continue with this account.',btn('Continue','/workspace/?business='+business+
          (price?'&amp;price='+encodeURIComponent(price):''),'primary'));
      if(business || session.accountType==='business')return linkMessage('Use a separate sign-in',
        'To join a company using your existing email, open the invitation from your employer. Sign out before registering a different account.',
        '<button type="button" data-signout>Sign out</button>'+btn('Back to my workspace','/workspace/'));
    }
    return authPage('signup',plan,business);
  } catch (error) {
    document.title='Choose a plan | Mushavo Budget';
    return '<section class="auth">'+pagehead('Choose a plan')+'<div class="panel"><p role="status">'+safe(error.message)+
      '</p>'+btn('Compare plans','/pricing')+' <a href="/app.html">Sign in</a></div></section>';
  }
}

function authPage(mode,signupPlan='Free',business=null) {
  // Existing Auth links, staff verification and older client pages remain valid.
  if(mode==='forgot' && typeof passwordRecovery!=='undefined' &&
     new URLSearchParams(location.search).get('staff')!=='1')return passwordRecovery.start();
  const titles = {
    signup: 'Create account', login: 'Sign in', forgot: 'Reset your password',
    resend: 'Resend confirmation', reset: 'Choose a new password'
  };
  const title = business ? (business==='join'?'Join a business':'Create a Business account') : titles[mode];
  const instructions = {
    login: 'Use your Mushavo Budget email and password.',
    signup: business==='join'?'Use the email your company invited. You can review the invitation after verification.':
      business==='create'?'Start with your own sign-in. Choose your company name and team size after verification.':
      'Start with a free Personal workspace.',
    forgot: 'Enter your account email to request a password reset link.',
    resend: 'Enter the email you used to create your account.',
    reset: 'Use at least eight characters for your new password.'
  };
  // The account identifier is an email address. Pair it with the password
  // in one form so the browser can offer its own saved-account chooser.
  const identifier = mode === 'login' || mode === 'signup' ? 'username' : 'email';
  const email = field('Email', 'email', 'email', `id="${mode}-email" autocomplete="${identifier}" inputmode="email" autocapitalize="none" spellcheck="false"`);
  const newPassword = field('Password', 'password', 'password', `id="${mode}-password" minlength="8" autocomplete="new-password"`);
  const confirm = field('Confirm password', 'confirm', 'password', `id="${mode}-confirm" minlength="8" autocomplete="new-password"`);
  let fields = email;
  let action = 'Send email';
  if (mode === 'signup') {
    const currency = new URLSearchParams(location.search).get('currency');
    const name = field('Full name', 'name', 'text', 'maxlength="120" autocomplete="name"');
    const selection = business ? '<p class="account-hint">'+(business==='join'?
      'Your employer manages the plan. You won’t be asked to pay.':'Your company opens after your annual payment is approved.')+
      ' Any email provider is welcome. To join with an existing Personal &amp; Family email, open the invitation from your employer. Use a separate address to register a new Business account.</p>' : signupPlan==='Free' ? '' : '<p>You chose <strong>'+safe(signupPlan)+
      '</strong>. Your account starts with a Free Personal workspace. Complete your purchase under Subscription.</p>';
    fields = selection + `<div class="auth-pair">${name}${email}</div><div class="auth-pair">${newPassword}${confirm}</div>`
      + (business?'':currencyPreferencesFields(currency, [])
      + '<p>Try Reports for 30 days from signup, including CSV and PDF exports. After that, upgrade to Personal to keep using Reports. Your Dashboard, payment history and receipts stay available on Free.</p>'
      + '<p>Personal Cashbook is free for 30 days from signup. There’s no automatic charge. After the trial, you can still view balances and history. A paid Personal plan or active Family membership lets you keep editing and running Cashbook reports.</p>')
      + '<p class="signup-agreement">By creating an account, you agree to our <a class="pub-link" href="/terms" target="_blank" rel="noopener">Terms of use<span class="pub-sr-only"> (opens in a new tab)</span></a> and acknowledge our <a class="pub-link" href="/privacy" target="_blank" rel="noopener">Privacy policy<span class="pub-sr-only"> (opens in a new tab)</span></a>.</p>';
    action = business?'Create Business account':title;
  } else if (mode === 'login') {
    if(typeof workspaceProfiles!=='undefined' && typeof userAccounts!=='undefined' && userAccounts){
      const query=new URLSearchParams(location.search);
      fields=workspaceProfiles.toggle(query.has('business')?'business':'personal')+fields;
    }
    fields += field('Password', 'password', 'password', 'id="login-password" autocomplete="current-password"');
    action = title;
  } else if (mode === 'reset') {
    // Only use the account returned by the verified recovery session.
    fields = `<span hidden><input id="reset-email" type="email" name="email" autocomplete="username" value="${safe(session?.user?.email)}" readonly hidden></span>` +
      newPassword + confirm;
    action = 'Save password';
  }
  const accessMessage = mode === 'login' && new URLSearchParams(location.search).get('access') === 'unavailable'
    ? '<p role="status">' + accountUnavailable + '</p>' : '';
  const entry = mode === 'login'
    ? '<div class="auth-help"><a href="/forgot-password">Forgot password?</a><a href="/resend">Resend confirmation</a></div>'
      + (businessRegistration()?'<p>New here? <a href="/signup.html">Create an account</a></p>':
        '<p>New here? <a href="/pricing">Choose a plan</a></p>')
    : businessRegistration() && mode==='signup'?'<a href="/signup.html">Change account type</a> · <a href="/sign-in/">Sign in</a>':
      '<a href="/app.html">Back to sign in</a>';
  document.title = title + ' | Mushavo Budget';
  return `<section class="auth" data-auth-mode="${mode}">${pagehead(title,instructions[mode])}<div class="panel">${accessMessage}
    ${mode==='login' && typeof userAccounts!=='undefined' && userAccounts?userAccounts.resume():''}
    <form class="fields" id="auth-${mode}" data-form="${mode}"${business?' data-business-signup="'+business+'"':''} method="post" autocomplete="on">
      ${fields}<p role="alert" class="error" hidden></p><button type="submit" class="dark">${action}</button>
    </form><div class="entry">${entry}</div></div></section>`;
}

function emailRedirect(endpoint, path) {
  const destination = new URL(path, config.siteOrigin || location.origin);
  return '/auth/v1/' + endpoint + '?redirect_to=' + encodeURIComponent(destination.href);
}
function deletionProofRequested() {
  const query=new URLSearchParams(location.search);
  return query.get('next')==='invitations' && query.get('proof')==='deletion';
}
async function invitationEmailPage() {
  const {id,email}=session?.user||{};
  if (!id || !email || !session?.access_token) return authPage('login');
  const deletion=deletionProofRequested();
  // The server can reuse signup confirmation for invitations. Deletion review
  // still requires the explicit email link for this browser session.
  if (!deletion) {
    const controller=new AbortController();
    const timer=setTimeout(()=>controller.abort(),10000);
    let verified;
    try {
      verified=await rpc('invitation_mailbox_verified',{},{signal:controller.signal});
    } catch (error) {
      if (error.code==='session_expired') {
        setSession(null);
        return authPage('login');
      }
      if (redirectSessionError(error)) return '';
      // A network failure is not a reason to request another email.
    } finally { clearTimeout(timer); }
    if (session?.user?.id!==id || session.user.email!==email) return authPage('login');
    if (verified===true) {
      location.replace(companyInbox());
      return '';
    }
    if (verified!==false) return linkMessage('Couldn’t check invitations',
      'Check your connection and try again.',btn('Try again',invitationEntry,'primary')+btn('Open my workspace','/workspace'));
  }
  const instructions=deletion ? 'Open the link in this browser to review account deletion. Verifying your email does not submit a request or delete your account.' :
    'Check that this is the invited account. Open the link in this same browser and review your invitations here, even if you started in the Android app.';
  return '<section class="auth">'+pagehead(deletion?'Verify your email for account deletion review':'Verify your email for shared workspaces')+
    '<div class="panel"><p>We’ll email a one-time link to '+displayText(email)+'. '+instructions+'</p>'+
    form('invitation-verification','','Send verification link')+'</div></section>';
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
async function emailChallenge() {
  const verifier = base64Url(crypto.getRandomValues(new Uint8Array(32)));
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return {verifier,fields:{code_challenge:base64Url(new Uint8Array(digest)),code_challenge_method:'s256'}};
}
async function sendConfirmationEmail(endpoint, fields) {
  const challenge = await emailChallenge();
  const result=await api(emailRedirect(endpoint,'/confirm-email/'), {method:'POST', token:null,
    body:{...fields,...challenge.fields}});
  if (!result?.access_token) localStorage.setItem(emailVerifierKey,challenge.verifier);
  return result;
}

async function completeInvitationEmail(code) {
  let deletion=false;
  const unavailable = () => linkMessage('Verification link unavailable',
    'Open a fresh verification link in the browser where you requested it.',
    deletion ? btn('Request a new link',deletionProofEntry,'primary') : btn('Check for invitations',invitationEntry,'primary'));
  try {
    const saved=JSON.parse(localStorage.getItem(invitationVerifierKey) || 'null');
    deletion=saved?.deletion===true;
    if (!saved || !saved.userId || session?.user?.id!==saved.userId ||
        session.user.email?.toLowerCase()!==saved.email) return unavailable();
    const candidate=await api('/auth/v1/token?grant_type=pkce',{method:'POST',token:null,
      body:{auth_code:code,code_verifier:saved.verifier}},false);
    if (candidate?.user?.id!==saved.userId || candidate.user.email?.toLowerCase()!==saved.email ||
        session?.user?.id!==saved.userId) return unavailable();
    await api('/rest/v1/rpc/verify_invitation_mailbox',{method:'POST',body:{},token:candidate.access_token},false);
    await checkAccess(candidate);
    localStorage.removeItem(invitationVerifierKey);
    if (deletion) return linkMessage('Email verified','You can now review the affected workspaces. No deletion request was submitted by this link.',
      btn('Return to account deletion review','/privacy#requests','primary'));
    return linkMessage('Email verified',businessRegistration() && session?.accountType==='business'?
      'Open your Business invitations to choose a company.':'Review and respond to invitations in this browser. You can also find them under the notification bell in your Personal workspace.',
      btn('Review invitations',companyInbox(),'primary')+btn('Open my workspace','/workspace'));
  } catch { return unavailable(); }
}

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
  if (path==='/account-link' && code && !recovery) {
    const bridge = location.origin===invitationCallbackHost && query.get('intent')==='invitation' &&
      [...query.keys()].every(key=>['code','intent','type'].includes(key)) &&
      query.getAll('code').length===1 && query.getAll('intent').length===1 &&
      !fragment.toString() && (!type || type==='magiclink') && /^[A-Za-z0-9_-]{8,256}$/.test(code);
    if (bridge) {
      // Return only the single-use PKCE code to the fixed origin holding the verifier.
      // Implicit tokens, ordinary recovery flows and arbitrary return URLs never enter this path.
      const destination=new URL('/account-link/',invitationDomain);
      destination.searchParams.set('code',code);
      return linkMessage('Continue email verification','Continue on mushavobudget.com in the browser where you requested the email.',
        '<a class="btn primary" rel="noreferrer" href="'+safe(destination.href)+'">Continue on mushavobudget.com</a>');
    }
    if (localStorage.getItem(invitationVerifierKey)) return completeInvitationEmail(code);
    if (location.origin===invitationDomain) return completeInvitationEmail(code);
  }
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

async function saveAuthForm(type,v,f) {
if (type === 'signup') {
  const {price,business,currency} = await signupSelection();
  if(businessRegistration() && ((f.dataset?.businessSignup || undefined)!==business ||
      (business && session?.user?.id)))throw Error('Your signup selection changed. Reload this page before continuing.');
  const primary=business?(currency||defaultBudgetingCurrency):v.currency;
  const signup = await submitSignup({email:v.email,password:v.password,data:{
    full_name:v.name,currency:primary,currencies:budgetingCurrencyCodes(primary,business?[]:v.selected_currencies),
    ...(business ? {business_signup:business} : {}),
    signup_agreement:{action:'create_account',terms:'2026-12-24.1',privacy:'2026-12-26.1'},
    ...(price ? {signup_price:price} : {})
  }});
  if (price && !business) sessionStorage.setItem('mb.intent', price);
  else sessionStorage.removeItem('mb.intent');
  if (signup?.access_token) {
    const access = await checkAccess(signup);
    if(business && session?.accountType!=='business')
      throw Error('This sign-in could not be opened as Business. Check the email address or contact Support.');
    return {redirectTo:business?'/workspace/?business='+business:landingPath(access)};
  } else {
    f.innerHTML = '<p>Check your inbox and open the confirmation link to finish creating your account.</p>' + btn('Back to sign in','/app.html');
  }
  return;
}
if (type === 'login') {
  const signedIn = await api('/auth/v1/token?grant_type=password', {method:'POST', token:null, body:{email:v.email,password:v.password}});
  const access = await checkAccess(signedIn,v.workspace_profile);
  const next=new URLSearchParams(location.search).get('next');
  if (access.customer && !access.staff_mfa_required && next==='invitations') return {redirectTo:deletionProofRequested()?deletionProofEntry:invitationEntry};
  return {redirectTo:landingPath(access,next)};
}
if (type==='invitation-verification') {
  const user=session?.user;
  if (!user?.email) throw Error('Sign in again to request a verification link.');
  const deletion=deletionProofRequested();
  const challenge=await emailChallenge(), email=user.email.toLowerCase();
  const useLegacyBridge=!deletion && location.origin===invitationDomain && config.siteOrigin===invitationCallbackHost;
  // A magic link requested with the existing confirmation URL selects the
  // deletion-review template. The mail hook always sends its PKCE code back
  // to /account-link/ on the original host, separate from signup confirmation.
  const callback=new URL(deletion?'/confirm-email/':'/account-link/',useLegacyBridge ? invitationCallbackHost : location.origin);
  if (useLegacyBridge) callback.searchParams.set('intent','invitation');
  await api('/auth/v1/otp?redirect_to='+encodeURIComponent(callback),{method:'POST',token:null,
    body:{email,create_user:false,...challenge.fields}});
  if (session?.user?.id!==user.id || session.user.email?.toLowerCase()!==email) throw Error('The signed-in account changed.');
  localStorage.setItem(invitationVerifierKey,JSON.stringify({userId:user.id,email,verifier:challenge.verifier,deletion}));
  f.innerHTML=deletion
    ? '<p role="status">Check your inbox for the account deletion review email. Open the link in this browser to continue.</p>'
    : '<p role="status">Check your inbox and open the latest link in this browser.</p>';
  return;
}
if(type==='forgot'||type==='resend'){
  if(type==='forgot')await api(emailRedirect('recover','/account-link/'),{method:'POST',token:null,body:{email:v.email}});
  else await sendConfirmationEmail('resend',{email:v.email,type:'signup'});
  f.innerHTML='<p role="status">If the address is eligible, check your inbox and open the newest email.</p>';
  return;
}
if(type==='reset'){
  if (!session?.user?.email || v.email!==session.user.email) throw Error('The signed-in account changed. Open a fresh password reset link.');
  await api('/auth/v1/user',{method:'PUT',body:{password:v.password}});
  return {redirectTo:landingPath(await checkAccess())};
}
}
for (const type of ['signup','login','forgot','resend','reset','invitation-verification']) pageForms.set(type,saveAuthForm);

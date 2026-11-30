'use strict';
const emailVerifierKey = 'mb.email-verifier';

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

async function saveAuthForm(type,v,f) {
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
}
for (const type of ['signup','login','forgot','resend','reset']) pageForms.set(type,saveAuthForm);

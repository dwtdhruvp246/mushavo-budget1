'use strict';

// Account setup is a signed-out flow. A signup response or an email action
// must never replace the app's saved account, skip staff checks or log in.
window.phoneForms = (() => {
  let current;
  const options = {
    signup:['Create account','Start with a free Personal workspace.','Create account','Creating account…'],
    forgot:['Forgot password?','Enter your account email to request a password reset link.','Send reset link','Sending…'],
    resend:['Resend confirmation','Enter the email address you used to create your account.','Resend confirmation email','Sending…'],
  };
  const offline = 'You’re offline. Reconnect and try again.';
  const freeUnavailable = 'Free signup is unavailable right now. Please try again later.';
  const unavailable = 'Could not check plan availability. Please try again.';
  const emailField = signup=>'<label for="pa-email">Email address<input id="pa-email" name="email" type="email" autocomplete="'+(signup?'username':'email')+'" '+
    'inputmode="email" autocapitalize="none" spellcheck="false" placeholder="you@example.com" required></label>';

  function passwordField(name,label,signup) {
    return '<div class="pa-password"><label for="pa-'+name+'">'+label+'</label><div>'+
      '<input id="pa-'+name+'" type="password" name="'+name+'" autocomplete="new-password" '+
      (signup && name==='password'?'placeholder="At least 8 characters" ':'')+'minlength="8" required>'+
      '<button type="button" data-pa-reveal aria-controls="pa-'+name+'" aria-label="Show '+label.toLowerCase()+'">Show</button></div></div>';
  }
  function fields(mode) {
    const signup=mode==='signup';
    if (!signup) return emailField(false);
    return '<label>Full name<input name="name" autocomplete="name" maxlength="120" required></label>'+emailField(true)+
      passwordField('password','Password',signup)+passwordField('confirm','Confirm password',signup)+
      (signup?currencyPreferencesFields(defaultBudgetingCurrency,[])+
        '<div class="pa-terms"><p>Try Reports for 30 days from signup, including CSV and PDF exports. After that, upgrade to Personal to keep using Reports. Your Dashboard, payment history and receipts stay available on Free.</p>'+
        '<p>Personal Cashbook is free for 30 days from signup. There’s no automatic charge. '+
        'After the trial, you can still view balances and history. Editing and reports require a paid Personal plan or active Family membership.</p>'+
        '<p>By creating an account, you agree to our <a href="/terms">Terms of use</a> and acknowledge our <a href="/privacy">Privacy policy</a>.</p></div>':'');
  }
  function clear() {
    const previous=current;
    current=null;
    if (!previous) return;
    previous.request?.abort();
    previous.form?.reset();
    if (previous.screen.isConnected) previous.screen.remove();
  }
  const active=()=>!!current?.screen.isConnected;
  const valid=view=>view===current && active() && !session?.user;
  function signIn(status) {
    clear();
    if (session?.user) return;
    showPhoneLogin();
    const heading=document.getElementById('welcome');
    if (status) {
      const note=document.createElement('p');
      note.className='pa-success';
      note.setAttribute('role','status');
      note.textContent=status;
      document.getElementById('mobile-login').before(note);
    }
    if (heading) {
      heading.tabIndex=-1;
      heading.focus({preventScroll:true});
    }
    window.scrollTo({top:0,behavior:'instant'});
  }
  function back() {
    if (!active()) return false;
    if (!current.busy) signIn();
    return true;
  }
  function render(mode,title,body,contents) {
    clear();
    document.body.dataset.surface='auth';
    root.innerHTML='<main class="mobile-login mobile-account" data-phone-screen="'+mode+'">'+
      '<section aria-labelledby="phone-form-title"><div class="pa-top">'+
      (mode!=='message'?'<button type="button" data-phone-back aria-label="Back to sign in">'+
        '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" '+
        'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 5-7 7 7 7M5 12h15"/></svg>Sign in</button>':'')+
      '<img src="/assets/mushavo-budget-wb2.png" width="56" height="56" alt="Mushavo Budget"></div>'+
      '<h1 id="phone-form-title" tabindex="-1">'+safe(title)+'</h1><p role="status">'+safe(body)+'</p>'+
      contents+'</section><footer>'+(window.mushavoTheme?.control()||'')+
      '<small>Android · Version '+safe(appVersion())+'</small></footer></main>';
    const screen=root.querySelector('[data-phone-screen]');
    const view=current={mode,screen,form:screen.querySelector('form')};
    screen.querySelector('[data-phone-back]').onclick=back;
    for (const button of screen.querySelectorAll('[data-phone-alternate]')) {
      button.onclick=()=>open(button.dataset.phoneAlternate);
    }
    for (const button of screen.querySelectorAll('[data-pa-reveal]')) {
      button.onclick=()=>{
        const input=button.previousElementSibling;
        const hide=input.type==='text';
        input.type=hide?'password':'text';
        button.textContent=hide?'Show':'Hide';
        button.setAttribute('aria-label',button.textContent+' '+input.labels[0].textContent.toLowerCase());
      };
    }
    screen.querySelector('h1').focus({preventScroll:true});
    window.scrollTo({top:0,behavior:'instant'});
    return view;
  }
  function message(title,body,action) {
    if (session?.user) return;
    const alternate=action==='resend'?'Resend confirmation email':action==='forgot'?'Request a new reset link':'';
    render('message',title,body,'<button type="button" class="primary" data-phone-back>Back to sign in</button>'+
      (alternate?'<button type="button" class="phone-create" data-phone-alternate="'+action+'">'+alternate+'</button>':''));
  }
  function entry(mode) {
    const [title,body,action]=options[mode];
    return render(mode,title,body,'<form data-form="phone-'+mode+'" method="post">'+fields(mode)+
      '<p class="error" role="alert" hidden></p><button type="submit" class="primary">'+action+'</button></form>');
  }
  // Anonymous requests use the app's configured service and a fixed web fallback.
  // Backing out of a screen invalidates its pending responses.
  async function request(view,path,body) {
    const controller=new AbortController();
    view.request=controller;
    const timer=setTimeout(()=>controller.abort(),20000);
    try { return await api(path,{method:'POST',token:null,body,signal:controller.signal},false); }
    finally { clearTimeout(timer); }
  }
  async function checkFree(view) {
    if (!navigator.onLine) throw Error(offline);
    const catalog=await request(view,q('rpc/public_plan_comparison'),{}).catch(()=>null);
    if (!Array.isArray(catalog?.plans) || !Array.isArray(catalog?.prices)) throw Error(unavailable);
    if (!catalog.plans.some(p=>p.plan==='Free' && p.available===true)) throw Error(freeUnavailable);
  }
  async function open(mode) {
    if (session?.user || !['signup','forgot','resend'].includes(mode)) return;
    if (mode==='signup') {
      const view=render(mode,'Create account','Checking plan availability…','');
      try { await checkFree(view); }
      catch (error) {
        if (valid(view)) render(mode,'Create account',error.message,
          '<button type="button" class="primary" data-phone-alternate="signup">Try again</button>');
        return;
      }
      if (!valid(view)) return;
    }
    entry(mode);
  }
  async function send(view,values) {
    const {mode}=view;
    const email=values.email.trim().toLowerCase();
    const payload={email};
    if (mode==='signup') {
      const name=values.name.trim();
      if (!name || name.length>120) throw Error('Enter your full name.');
      if (!currencies.has(values.currency)) throw Error('Choose a default currency from the list.');
      // Recheck availability in case it changed while the form was open.
      await checkFree(view);
      if (!valid(view)) return;
      payload.password=values.password;
      payload.data={full_name:name,currency:values.currency,currencies:budgetingCurrencyCodes(values.currency,values.selected_currencies),
        signup_agreement:{action:'create_account',terms:'2026-12-24.1',privacy:'2026-12-26.1'}};
    } else if (mode==='resend') payload.type='signup';
    const recovery=mode==='forgot';
    const callback='https://mushavobudget.com'+(recovery?'/account-link/':'/confirm-email/');
    const path='/auth/v1/'+(recovery?'recover':mode)+'?redirect_to='+encodeURIComponent(callback);
    let result;
    try { result=await request(view,path,payload); }
    catch (error) {
      if (!valid(view)) return;
      if (error.status===429 || error.code==='over_email_send_rate_limit') {
        throw Object.assign(Error(emailLimitMessage(error.retryAt)),{retryAt:error.retryAt});
      }
      if (error.code==='weak_password') throw Error('Choose a stronger password and try again.');
      if (error.code==='email_address_invalid') throw Error('Enter a valid email address.');
      if (!['user_already_exists','email_exists','user_not_found','email_not_confirmed','email_already_confirmed'].includes(error.code)) {
        throw Error(navigator.onLine?'Could not complete your request. Please try again.':offline);
      }
    }
    if (!valid(view)) return;
    if (mode==='signup' && result?.access_token) {
      // A generic signup response cannot establish that this account exists
      // or belongs to the person who just supplied the password.
      if (result.user?.email_confirmed_at && typeof phonePasswords!=='undefined') {
        await phonePasswords.offer(result.user,email,values.password,()=>valid(view) && phonePasswords.noDialog());
        if (!valid(view)) return;
      }
      signIn('Account created. Sign in with your email and password.');
      return;
    }
    message('Check your inbox',recovery?
      'If the address is eligible, open the latest email to choose a new password. Check your spam folder too.':
      'If the address is eligible, open the latest email to confirm it. If you already confirmed your address, sign in.',
      mode==='signup'?'resend':undefined);
  }
  async function submit(type,values,form) {
    const view=current;
    if (!valid(view) || view.form!==form || view.busy || type!=='phone-'+view.mode) return;
    if (!navigator.onLine) throw Error(offline);
    if (view.mode==='signup') {
      if (!values.password || values.password.length<8) throw Error('Use at least 8 characters for your password.');
      if (values.password!==values.confirm) throw Error('The passwords must match.');
    }
    view.busy=true;
    const submit=form.querySelector('[type=submit]'),backButton=view.screen.querySelector('[data-phone-back]');
    const optionsForMode=options[view.mode];
    backButton.disabled=true;
    form.setAttribute('aria-busy','true');
    submit.textContent=optionsForMode[3];
    try {
      await send(view,values);
    } finally {
      view.busy=false;
      backButton.disabled=false;
      form.removeAttribute('aria-busy');
      submit.textContent=optionsForMode[2];
    }
  }
  for (const mode of Object.keys(options)) pageForms.set('phone-'+mode,submit);
  return Object.freeze({open,active,back,message,clear});
})();

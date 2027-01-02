'use strict';

// Account setup is a signed-out flow. A signup response or an email action
// must never replace the app's saved account, skip staff checks or log in.
window.phoneForms = (() => {
  let current;
  const separated=()=>window.MUSHAVO_CONFIG?.dualAccounts===true &&
    window.MUSHAVO_CONFIG?.businessOnboarding===true;
  const options = {
    signup:['Create account','Start with a free Personal workspace.','Create account','Creating account…'],
    create:['Create a Business account','Choose your company name and team size after you verify your email.','Create Business account','Creating account…'],
    join:['Join a business','Use the email your employer invited. You can review the invitation after verification.','Create Business account','Creating account…'],
    forgot:['Forgot password?','Enter your account email to receive a six-digit code.','Send verification code','Sending…'],
    code:['Check your inbox','','Verify code','Verifying…'],
    change:['Choose a new password','','Change password','Updating…'],
    link:['Request a reset link','For staff and two-step sign-ins. Enter your account email.','Send reset link','Sending…'],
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
  function fields(mode,business) {
    if (mode!=='signup') return emailField(false);
    return '<label>Full name<input name="name" autocomplete="name" maxlength="120" required></label>'+emailField(true)+
      passwordField('password','Password',true)+passwordField('confirm','Confirm password',true)+
      (business?'<div class="pa-terms"><p>'+(business==='join'?'Your employer manages the plan. You won’t be asked to pay.':
        'Your company opens after your annual payment is approved.')+'</p>':currencyPreferencesFields(defaultBudgetingCurrency,[])+
        '<div class="pa-terms"><p>Try Reports for 30 days from signup, including CSV and PDF exports. After that, upgrade to Personal to keep using Reports. Your Dashboard, payment history and receipts stay available on Free.</p>'+
        '<p>Personal Cashbook is free for 30 days from signup. There’s no automatic charge. '+
        'After the trial, you can still view balances and history. Editing and reports require a paid Personal plan or active Family membership.</p>')+
      '<p>By creating an account, you agree to our <a href="/terms">Terms of use</a> and acknowledge our <a href="/privacy">Privacy policy</a>.</p></div>';
  }
  function clear() {
    const previous=current;
    current=null;
    if (!previous) return;
    clearTimeout(previous.timer);
    previous.email=previous.grant='';
    previous.request?.abort();
    previous.form?.reset();
    if (previous.screen.isConnected) previous.screen.remove();
  }
  const active=()=>!!current?.screen.isConnected;
  const valid=view=>view===current && active() && !session?.user && !(typeof leaving!=='undefined' && leaving);
  const locked=()=>document.hidden || window.phoneLock?.blocked() || window.phoneEmail?.active?.();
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
    if (!current.busy && !locked()) {
      if(current.mode==='signup' && separated())choose();
      else signIn();
    }
    return true;
  }
  function render(mode,title,body,contents) {
    clear();
    const change=mode==='signup' && separated();
    document.body.dataset.surface='auth';
    root.innerHTML='<main class="mobile-login mobile-account" data-phone-screen="'+mode+'">'+
      '<section aria-labelledby="phone-form-title"><div class="pa-top">'+
      (mode!=='message'?'<button type="button" data-phone-back aria-label="'+(change?'Change account type':'Back to sign in')+'">'+
        '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" '+
        'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 5-7 7 7 7M5 12h15"/></svg>'+(change?'Account type':'Sign in')+'</button>':'')+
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
    const alternate=action==='resend'?'Resend confirmation email':action==='forgot'?'Request a new code':'';
    render('message',title,body,'<button type="button" class="primary" data-phone-back>Back to sign in</button>'+
      (alternate?'<button type="button" class="phone-create" data-phone-alternate="'+action+'">'+alternate+'</button>':''));
  }
  function choose() {
    const choice=(kind,label,hint,path)=>
      '<button type="button" data-pa-kind="'+kind+'"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" '+
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="'+path+'"/></svg>'+
      '<span><strong>'+label+'</strong><small>'+hint+'</small></span><span aria-hidden="true">›</span></button>';
    const view=render('choose','Create account','How will you use Mushavo Budget?',
      '<div class="pa-choices">'+
      choice('personal','Personal &amp; Family','Manage your money and share household bills.','M3 10 12 3l9 7v11h-6v-7H9v7H3Z')+
      choice('create','Start a business workspace','Choose an annual plan and invite your team.','M4 21V3h11v18M2 21h20M15 9h5v12M8 7h3M8 11h3M8 15h3')+
      choice('join','Join a business','Open the invitation email from your employer.','M14 21a6 6 0 0 0-12 0M12 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0M15 11h7M18.5 7.5v7')+
      '</div><p class="pa-note">Any email provider is welcome. To join with an existing login, use your invitation email.</p>');
    for(const button of view.screen.querySelectorAll('[data-pa-kind]')) {
      const kind=button.dataset.paKind;
      button.onclick=()=>{if(valid(view) && separated())kind==='join'?joinGuide():void open('signup',kind);};
    }
  }
  function joinGuide(){
    const view=render('signup','Join a business','Open the latest invitation email and tap Review invitation. Your email is already filled in.',
      '<p>New to Mushavo? Enter your full name and set a password. Confirm your email, then sign in to Business and select Join company under Invitations.</p>'+
      '<p>Already registered? Use your existing password. No Personal workspace or payment is required.</p>'+
      '<p>If you already use Personal &amp; Family, use the invitation email to add Business access to your login.</p>'+
      '<button type="button" class="primary" data-business-login>Sign in to Business</button>'+
      '<button type="button" class="phone-create" data-older-offer>I have an older invitation without a link</button>');
    view.screen.querySelector('[data-business-login]').onclick=()=>{
      if(!valid(view)||locked())return;
      signIn();
      document.querySelector('#mobile-login [name=workspace_profile][value=business]')?.click();
    };
    view.screen.querySelector('[data-older-offer]').onclick=()=>{if(valid(view)&&!locked())void open('signup','join');};
  }
  function entry(mode,business) {
    const [title,body,action]=options[business||mode];
    const view=render(mode,title,body,'<form data-form="phone-'+mode+'" data-filter-form method="post"'+
      (business?' data-business-signup="'+business+'"':'')+'>'+
      (business==='create'?'<p class="pa-note">Use a different email from your Personal &amp; Family account.</p>':
        business==='join'?'<p class="pa-note">For a new invitation, open the link in your email instead.</p>':'')+fields(mode,business)+
      '<p class="error" role="alert" hidden></p><button type="submit" class="primary">'+action+'</button></form>'+
      (mode==='forgot'?'<button type="button" data-phone-alternate="link" class="phone-create">Staff or two-step login? Request a reset link</button>':''));

    view.business=business;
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
  async function checkPlan(view,business) {
    if (!navigator.onLine) throw Error(offline);
    if (business && !separated()) throw Error('Choose an account type again.');
    // Joining an existing company never requires an active sales offer.
    if (business==='join') return;
    const catalog=await request(view,q('rpc/public_plan_comparison'),{}).catch(()=>null);
    if (!Array.isArray(catalog?.plans) || !Array.isArray(catalog?.prices)) throw Error(unavailable);
    if (business==='create') {
      const available=catalog.plans.some(p=>p?.plan==='Business' && p.available===true);
      if (!available || !catalog.prices.some(p=>p?.plan==='Business' && p.cycle==='Annual' &&
          p.active!==false && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(p.id) &&
          Number(p.decimal_value??p.amount)>0))
        throw Error('Annual Business plans are unavailable right now. You can still join a company by invitation.');
    } else if (!catalog.plans.some(p=>p?.plan==='Free' && p.available===true)) throw Error(freeUnavailable);
  }
  async function open(mode,kind) {
    if (locked() || current?.busy || session?.user || !['signup','forgot','link','resend'].includes(mode)) return;
    let business;
    if (mode==='signup') {
      if (separated() && !kind) return choose();
      if (kind && (!separated() || !['personal','create','join'].includes(kind))) return;
      business=kind && kind!=='personal'?kind:undefined;
      const title=options[business||mode][0];
      const view=render(mode,title,'Checking availability…','');
      try { await checkPlan(view,business); }
      catch (error) {
        if (valid(view)) {
          const failed=render(mode,title,error.message,'<button type="button" class="primary" data-pa-retry>Try again</button>');
          failed.screen.querySelector('[data-pa-retry]').onclick=()=>{if(valid(failed))void open(mode,kind);};
        }
        return;
      }
      if (!valid(view)) return;
    }
    entry(mode,business);
  }
  // Only the current signed-out view holds the code or authorization. Never
  // persist it, switch a saved account, or trust a user ID from the form.
  function recoveryScreen(mode,email,grant=''){
    const verify=mode==='code',at=email.indexOf('@');
    const masked=email.slice(0,1)+'•••'+email.slice(at);
    const view=render(mode,options[mode][0],verify?
      'If eligible, '+masked+' will receive a six-digit code. Enter it within 10 minutes.':
      'Use at least 8 characters. If Personal and Business share this login, the new password applies to both.',
      '<form data-form="phone-'+mode+'" data-filter-form method="post">'+
      (verify?'<label>Six-digit code<input type="text" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required></label>':
       '<input type="email" name="email" autocomplete="username" value="'+safe(email)+'" readonly hidden>'+
        passwordField('password','New password',true)+passwordField('confirm','Confirm password',false))+
      '<p class="error" role="alert" hidden></p><button type="submit" class="primary">'+options[mode][2]+'</button></form>'+
      (verify?'<button type="button" class="phone-create" data-new-code disabled>Resend code</button>':'')+
      '<button type="button" class="phone-create" data-phone-alternate="forgot">Start again</button>');
    view.email=email; view.grant=grant;
    if(!verify)return;
    const button=view.screen.querySelector('[data-new-code]'),deadline=Date.now()+60000;
    function tick(){
      if(!valid(view))return;
      const seconds=Math.max(0,Math.ceil((deadline-Date.now())/1000));
      button.textContent=seconds?'Resend code in '+seconds+'s':'Resend code';
      button.disabled=seconds>0;
      if(seconds)view.timer=setTimeout(tick,1000);
    }
    tick();
    button.onclick=async()=>{
      if(!valid(view)||locked()||view.busy||Date.now()<deadline)return;
      button.disabled=view.busy=true;
      const alert=view.form.querySelector('.error');
      try{await recover(view,{resend:true});}
      catch(error){if(valid(view)){alert.hidden=false;alert.textContent=error.message;}}
      finally{view.busy=false;if(valid(view))tick();}
    };
  }
  async function recover(view,values){
    if(!navigator.onLine)throw Error(offline);
    const email=view.email||values.email.trim().toLowerCase();
    const action=view.mode==='forgot'||values.resend===true?'request':view.mode==='code'?'verify':'reset';
    const payload={action,email};
    if(action==='verify'){
      if(!/^\d{6}$/.test(values.code))throw Error('Enter the six digits from your email.');
      payload.code=values.code;
    }
    if(action==='reset'){
      if(!values.password?.trim()||[...values.password].length<8||[...values.password].length>128)
        throw Error('Use a password between 8 and 128 characters.');
      if(values.password!==values.confirm)throw Error('The passwords must match.');
      payload.grant=view.grant;
      payload.password=values.password;
    }
    let result;
    try{result=await request(view,'/functions/v1/password-recovery',payload);}
    catch{throw Error('Could not complete your request. Check your connection and try again.');}
    if(!valid(view))return;
    if(action==='request' && result?.accepted===true)return recoveryScreen('code',email);
    if(action==='verify'){
      if(!/^[0-9a-f]{64}$/.test(result?.grant))throw Error('Check the latest code or request another one.');
      return recoveryScreen('change',email,result.grant);
    }
    if(action==='reset'){
      if(result?.updated===true)return signIn('Password changed. Sign in with your new password.'+
        (result.notified===false?' The confirmation email could not be delivered.':''));
      if(result?.invalid||result?.passwordRejected)return message('Request a new code',result.passwordRejected?
        'Choose a stronger, different password after requesting another code.':'This reset has expired or was already used.','forgot');
    }
    throw Error('Unable to continue. Please try again.');
  }

  async function send(view,values) {
    const {mode}=view;
    const email=values.email.trim().toLowerCase();
    const payload={email};
    if (mode==='signup') {
      const name=values.name.trim();
      if (!name || name.length>120) throw Error('Enter your full name.');
      const {business}=view;
      const primary=business?defaultBudgetingCurrency:values.currency;
      if (!currencies.has(primary)) throw Error('Choose a default currency from the list.');
      // Recheck availability in case it changed while the form was open.
      await checkPlan(view,business);
      if (!valid(view)) return;
      if (locked() || (business && !separated()) || view.form.dataset.businessSignup!==business)
        throw Error('Check your account type and try again.');
      payload.password=values.password;
      payload.data={full_name:name,currency:primary,currencies:budgetingCurrencyCodes(primary,business?[]:values.selected_currencies),
        ...(business?{business_signup:business}:{}),
        signup_agreement:{action:'create_account',terms:'2026-12-24.1',privacy:'2026-12-26.1'}};
    } else if (mode==='resend') payload.type='signup';
    const recovery=mode==='link';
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
    if (!valid(view) || locked() || view.form!==form || view.busy || type!=='phone-'+view.mode) return;
    if (!navigator.onLine) throw Error(offline);
    if (view.mode==='signup') {
      if (!values.password || values.password.length<8) throw Error('Use at least 8 characters for your password.');
      if (values.password!==values.confirm) throw Error('The passwords must match.');
    }
    view.busy=true;
    const submit=form.querySelector('[type=submit]'),backButton=view.screen.querySelector('[data-phone-back]');
    const optionsForMode=options[view.business||view.mode];
    backButton.disabled=true;
    form.setAttribute('aria-busy','true');
    submit.textContent=optionsForMode[3];
    try {
      if(['forgot','code','change'].includes(view.mode))await recover(view,values);
      else await send(view,values);
    } finally {
      view.busy=false;
      backButton.disabled=false;
      form.removeAttribute('aria-busy');
      submit.textContent=optionsForMode[2];
    }
  }
  for (const mode of ['signup','forgot','link','code','change','resend']) pageForms.set('phone-'+mode,submit);
  window.addEventListener('pagehide',()=>{if(['forgot','code','change'].includes(current?.mode))clear();});
  return Object.freeze({open,active,back,message,clear});
})();

'use strict';

// Loaded only on the password reset page. The email code is exchanged for
// a single password change. Never store a code, reset grant or login token.
const passwordRecovery=(()=>{
  let email='',grant='',deadline=0,timer,pending=false,version=0;
  const selector='[data-recovery]';
  const page=()=>document.querySelector(selector);
  const restart='<a href="/forgot-password/">Request a new code</a>';
  const back='<a href="/sign-in/">Back to sign in</a>';
  const entry='<div class="entry">'+back+'</div>';
  const box=(type,fields,label)=>'<form class="fields" id="auth-'+type+'" data-form="'+type+'" method="post">'+fields+
    '<p role="alert" class="error" hidden></p><button type="submit" class="dark">'+label+'</button></form>';
  function clear(){
    ++version;
    clearTimeout(timer);
    pending=false;
    email=grant='';
    deadline=0;
  }
  function start(){
    clear();
    document.title='Reset your password | Mushavo Budget';
    return '<section class="auth" data-auth-mode="forgot" data-recovery>'+
      pagehead('Reset your password','Enter your account email to request a six-digit code.')+
      '<div class="panel">'+box('recovery-request',field('Email address','email','email',
        'id="forgot-email" maxlength="254" autocomplete="email" inputmode="email" autocapitalize="none" spellcheck="false"'),
        'Send verification code')+'<div class="entry">'+back+
        ' · <a href="/forgot-password/?staff=1">Staff or two-step login? Request a reset link</a></div></div></section>';
  }
  function replace(title,description,contents){
    const host=page();
    if(!host)return;
    clearTimeout(timer);
    document.title=title+' | Mushavo Budget';
    host.innerHTML=pagehead(title,description)+'<div class="panel">'+contents+entry+'</div>';
    const focus=host.querySelector('input:not([hidden]),a');
    focus?.focus();
  }
  function unavailable(message){
    clear();
    replace('Request another code',message,'<div class="entry">'+restart+'</div>');
  }
  function countdown(){
    clearTimeout(timer);
    const button=page()?.querySelector('[data-recovery-resend]');
    if(!button)return;
    const wait=Math.max(0,Math.ceil((deadline-Date.now())/1000));
    button.disabled=pending || wait>0;
    button.textContent=wait?'Resend code in '+wait+'s':'Resend code';
    if(wait)timer=setTimeout(countdown,1000);
  }
  function codePage(){
    const [name,domain]=email.split('@');
    const masked=safe(Array.from(name)[0]+'***@'+domain);
    replace('Check your email','If '+masked+' is eligible, we’ll send a code. Enter it within 10 minutes.',
      box('recovery-verify',field('Six-digit code','code','text',
        'id="recovery-code" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" autocomplete="one-time-code" autocapitalize="none" spellcheck="false"'),
        'Verify code')+
      '<p role="status" data-recovery-status></p><div class="entry"><button type="button" data-recovery-resend disabled>Resend code</button>'+
      ' · <a href="/forgot-password/">Change email address</a></div>');
    countdown();
  }
  function passwordPage(){
    replace('Set a new password','Use at least eight characters. If both workspaces use this login, this changes the password for both.',
      box('recovery-reset','<input type="email" name="email" autocomplete="username" value="'+safe(email)+'" readonly hidden>'+
        field('New password','password','password','minlength="8" maxlength="128" autocomplete="new-password"')+
        field('Confirm new password','confirm','password','minlength="8" maxlength="128" autocomplete="new-password"'),
        'Update password'));
  }
  async function send(action,values={}){
    // A different account might already be open. Never attach its access
    // token, refresh that account, or forward arbitrary form fields.
    return api('/functions/v1/password-recovery',{method:'POST',token:null,signal:AbortSignal.timeout(22000),
      body:{action,email,...values}},false);
  }
  async function submit(type,v,source){
    if(pending || !page()?.contains(source))return;
    const turn=version;
    pending=true;
    countdown();
    try{
      if(type==='recovery-request'||type==='recovery-resend'){
        if(type==='recovery-request'){email=v.email.trim().toLowerCase();grant='';}
        if(!email || Date.now()<deadline)return;
        const result=await send('request').catch(()=>null);
        if(turn!==version)return;
        if(!result?.accepted)throw Error('We couldn’t request a code. Check your connection and try again.');
        deadline=Date.now()+60000;
        if(type==='recovery-request')codePage();
        else {
          const input=page().querySelector('#recovery-code');
          input.value='';
          input.focus();
          page().querySelector('[data-recovery-status]').textContent='If eligible, check your inbox for the newest code.';
        }
      }else if(type==='recovery-verify'){
        if(!/^\d{6}$/.test(v.code))throw Error('Enter all six digits.');
        const result=await send('verify',{code:v.code}).catch(()=>null);
        if(turn!==version)return;
        if(!result)throw Error('We couldn’t verify your code. Try again or request a new one.');
        if(typeof result.grant!=='string'||!/^[a-f0-9]{64}$/.test(result.grant))
          throw Error('That code is incorrect or expired. Check your newest email or request a new code.');
        grant=result.grant;
        passwordPage();
      }else if(type==='recovery-reset'){
        if(!grant)return unavailable('This verification has ended.');
        if(v.password!==v.confirm)throw Error('The passwords must match.');
        if(!v.password.trim()||[...v.password].length<8||[...v.password].length>128)throw Error('Use 8 to 128 characters.');
        const result=await send('reset',{grant,password:v.password}).catch(()=>null);
        if(turn!==version)return;
        if(!result)return unavailable('We couldn’t confirm this change. Try signing in before requesting another code.');
        if(!result.updated)return unavailable(result.passwordRejected?
          'Choose a different, stronger password after requesting a fresh code.':'This verification has expired or already been used.');
        if(session?.user?.email?.toLowerCase()===email)setSession(null);
        clear();
        replace('Password updated','Sign in with your new password.',result.notified===false?
          '<p role="status">Your password was changed, but the confirmation email could not be delivered.</p>':'');
      }
    }finally{
      if(turn===version){pending=false;countdown();}
    }
  }
  for(const type of ['recovery-request','recovery-verify','recovery-reset'])pageForms.set(type,submit);
  document.addEventListener('click',async e=>{
    const button=e.target.closest?.('[data-recovery-resend]');
    if(!button || pending || button.disabled || Date.now()<deadline)return;
    const host=page(),error=host?.querySelector('.error');
    if(!error)return;
    error.hidden=true;
    host.querySelector('[data-recovery-status]').textContent='';
    try{await submit('recovery-resend',{},button);}
    catch(ex){error.textContent=ex.message;error.hidden=false;}
  });
  window.addEventListener('pagehide',()=>{
    clear();
    const host=page();
    if(host)host.innerHTML='';
  });
  window.addEventListener('pageshow',e=>{if(e.persisted && page())page().outerHTML=start();});
  return Object.freeze({start});
})();

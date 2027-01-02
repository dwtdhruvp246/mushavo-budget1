'use strict';

// Only the native HTTPS intent handler supplies links. Keep each one-use
// credential in memory, separate from the signed-in account and its vault.
window.phoneEmail = (() => {
  let ready=false, queued=null, current=null;
  const ttl=10*60*1000;
  const blocked=()=>document.hidden || window.phoneLock?.blocked() ||
    document.querySelector('#android-update[open],dialog[open] .identity-panel');
  function close() {
    const view=current;
    if (!view) return;
    current=null;
    view.hash=view.token='';
    clearTimeout(view.timer);
    view.controller?.abort();
    view.dialog.close();
    view.dialog.remove();
    void window.phoneLock?.capture?.();
  }
  function back() {
    if (!current) return false;
    if (!current.busy) close();
    return true;
  }
  function clear() {queued=null;close();}
  function receive({url}={}) {
    if (typeof url!=='string' || url.length>240) return;
    const match=/^https:\/\/mushavobudget\.com\/email\/(confirm|reset)\/#token_hash=([a-zA-Z0-9_-]{32,160})$/.exec(url);
    if (!match || match[0]!==url || current?.busy || current?.token ||
        current?.hash===match[2] || queued?.hash===match[2]) return;
    queued={recovery:match[1]==='reset',hash:match[2],at:Date.now()};
    resume();
  }
  function resume(){
    if(!ready || !queued || leaving || blocked())return;
    const link=queued;
    queued=null;
    close();
    const dialog=document.createElement('dialog');
    dialog.id='mb-email';
    dialog.setAttribute('aria-labelledby','mb-email-title');
    // The link has its own one-use credential. Never change the selected
    // account or apply a late response to a different signed-in view.
    const view=current={...link,dialog,busy:false,deadline:link.at+ttl,owner:session?.user?.id};
    const recovery=view.recovery;
    const live=()=>current===view && !leaving && view.owner===session?.user?.id;
    const find=s=>dialog.querySelector(s);
    const paint=(title,description,body='')=>{
      dialog.innerHTML='<img width="60" height="60" src="/assets/mushavo-budget-wb2.png" alt="Mushavo Budget">'+
        '<h1 id="mb-email-title" tabindex="-1">'+safe(title)+'</h1><p>'+safe(description)+'</p>'+
        '<p class="error" role="alert" hidden></p>'+body+
        '<button type="button" data-link-close>Close</button>';
      find('[data-link-close]').onclick=back;
      if(dialog.open)find('h1').focus();
    };
    const expired=()=>{
      if(!live())return;
      view.hash=view.token='';
      view.controller?.abort();
      clearTimeout(view.timer);
      paint('Link unavailable','Open the latest email or request a new link. This link may have expired or already been used.',
        session?.user?'':'<button type="button" class="primary" data-retry-link>Request a new link</button>');
      const retry=find('[data-retry-link]');
      if(retry)retry.onclick=()=>{close();void window.phoneForms.open(recovery?'forgot':'resend');};
    };
    function warn(text){
      const output=find('[role=alert]');
      output.textContent=text;
      output.hidden=false;
    }
    function complete(title,body){
      view.hash=view.token='';
      clearTimeout(view.timer);
      if(!session?.user && window.phoneForms.active()){
        window.phoneForms.clear();
        showPhoneLogin();
      }
      paint(title,body);
    }
    async function submit(event){
      event.preventDefault();
      if (!live()) {if (current===view)close();return;}
      if (view.busy || blocked() || event.currentTarget!==find('form')) return;
      if (Date.now()>=view.deadline) return expired();
      if (!navigator.onLine) return warn('You’re offline. Reconnect and try again.');
      const form=event.currentTarget, save=!!view.token;
      if (save && form.elements.password.value.length<8) return warn('Use at least 8 characters for your password.');
      if (save && form.elements.password.value!==form.elements.confirm.value) return warn('The passwords must match.');
      const controls=dialog.querySelectorAll('button,input');
      view.busy=true;
      for (const el of controls)el.disabled=true;
      find('[role=alert]').hidden=true;
      view.controller=new AbortController();
      const timer=setTimeout(()=>view.controller.abort(),16000);
      try {
        const result=await api('/auth/v1/'+(save?'user':'verify'),{
          token:save?view.token:null,method:save?'PUT':'POST',signal:view.controller.signal,
          body:save?{password:form.elements.password.value}:{token_hash:view.hash,type:recovery?'recovery':'signup'}
        },false);
        if (!live()) {if (current===view)close();return;}
        if (Date.now()>=view.deadline) return expired();
        view.hash='';
        if (save){
          if (result?.id!==view.account || typeof result.email!=='string' ||
              result.email.trim().toLowerCase()!==view.email) return expired();
          // A verified link can target an account other than the one signed
          // in on this phone. Never take the email from the current session.
          if (!blocked() && typeof phonePasswords!=='undefined') {
            clearTimeout(view.timer);
            view.token='';
            await phonePasswords.offer(result,view.email,form.elements.password.value,()=>
              live() && !blocked() && dialog.open && !document.querySelector('dialog[open]:not(#mb-email)'));
            if (!live()) return;
          }
          return complete('Password updated','Use your new password the next time you sign in.');
        }
        if (!result?.user?.id || !result.user.email_confirmed_at || typeof result.user.email!=='string' || !result.user.email.trim() ||
            typeof result.access_token!=='string' || !result.access_token) return expired();
        if (!recovery) return complete('Email confirmed','Your account is ready. Sign in to continue. If you registered to join a company, choose Business and select Join company under Invitations.');
        view.account=result.user.id;
        view.email=result.user.email.trim().toLowerCase();
        view.token=result.access_token;
        paint('Choose a new password','Reset the password for '+result.user.email+'. Use at least 8 characters.',
          '<form method="post" data-filter-form><input id="mb-reset-email" name="email" type="email" autocomplete="username" value="'+safe(result.user.email)+'" readonly hidden>'+
          '<label>New password<input id="mb-reset-password" type="password" autocomplete="new-password" name="password" minlength="8" required></label>'+
          '<label>Confirm password<input id="mb-reset-confirm" type="password" autocomplete="new-password" name="confirm" minlength="8" required></label>'+
          '<button type="submit" class="primary">Save password</button></form>');
        find('form').onsubmit=submit;
      }catch(error){
        if(!live())return;
        if (error.code==='weak_password' || error.code==='same_password')return warn('Choose a stronger, different password.');
        if (error.status && error.status<500 && error.status!==429) return expired();
        warn(error.status===429?'Wait a moment and try again.':'Could not confirm the request. Check your connection and try again.');
      }finally{
        clearTimeout(timer);
        if(save)form.reset();
        view.busy=false;
        for(const el of controls)el.disabled=false;
        if(current===view && !live())close();
      }
    }
    paint(recovery?'Reset your password':'Confirm your email',recovery?
      'Continue to check your link and choose a new password. If you didn’t request a reset, close this screen.':
      'Confirm your email to finish creating your Mushavo Budget account.',
      '<form method="post"><button type="submit" class="primary">'+(recovery?'Continue to reset':'Confirm email')+'</button></form>');
    find('form').onsubmit=submit;
    dialog.addEventListener('cancel',event=>{event.preventDefault();back();});
    dialog.addEventListener('close',()=>{if(current===view)close();},{once:true});
    document.body.append(dialog);
    window.phoneLock?.protect?.();
    dialog.showModal();
    view.timer=setTimeout(expired,Math.max(0,view.deadline-Date.now()));
  }
  function start(app){
    if (!app) return;
    void app.addListener('appUrlOpen',receive);
    window.addEventListener('pagehide',clear);
    document.addEventListener('close',event=>{if(event.target.id==='android-update' || event.target.id==='dialog')resume();},true);
    document.addEventListener('phone-access-ready',resume);
    document.addEventListener('visibilitychange',resume);
  }
  return Object.freeze({start,ready(){ready=true;resume();},back,clear,resume,active:()=>!!current});
})();

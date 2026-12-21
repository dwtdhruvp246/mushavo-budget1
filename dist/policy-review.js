'use strict';

// The public documents always remain readable. A signed-in workspace with
// no receipt for the displayed pair requires an explicit decision.
globalThis.policyReview = (() => {
  const [terms,privacy]=document.querySelector('meta[name="policy-versions"]').content.split(' ');
  const owner=session?.user?.id;
  const panel=document.createElement('section');
  panel.id='policy-review';
  panel.setAttribute('aria-label','Policy review');
  panel.hidden=true;
  const dialog=document.createElement('dialog');
  dialog.id='policy-dialog';
  dialog.setAttribute('data-policy-review','');
  dialog.setAttribute('aria-labelledby','policy-title');
  dialog.setAttribute('aria-describedby','policy-intro');
  let onNotice=false,started=false,generation=0,saving=false,timer;
  const signIn='<a href="/sign-in/?next=policies">Sign in to review your agreement</a>';
  const exit='<button type="button" data-signout>Sign out</button>';
  const close='<button type="button" data-policy-return>Back to document</button>';

  function current() {
    if (!owner || owner!==session?.user?.id) return false;
    try {return JSON.parse(localStorage.getItem('mb.session'))?.user?.id===owner;}
    catch {return false;}
  }
  function verified(result) {
    return result?.user_id===owner && result.terms_version===terms && result.privacy_version===privacy &&
      (result.accepted_at===null || (typeof result.accepted_at==='string' && Number.isFinite(Date.parse(result.accepted_at))));
  }
  function status(html='') {
    panel.innerHTML=html;
    panel.hidden=!html;
  }
  function dismiss() {
    clearTimeout(timer);
    if (dialog.open) dialog.close();
    dialog.remove();
    dialog.replaceChildren();
  }
  function changedAccount() {
    generation++;
    dismiss();
    if (onNotice) status('<p>Your sign-in changed. <a href="'+(loc()==='/privacy'?'/privacy':'/terms')+'">Reload to continue</a>.</p>');
  }
  function receipt(result) {
    dismiss();
    if (!onNotice) return;
    const date=new Date(result.accepted_at);
    const stamp=date.toLocaleString(undefined,{dateStyle:'medium',timeStyle:'long'});
    status('<div data-policy-receipt role="status"><strong>Agreement recorded</strong><p>Terms '+safe(terms)+
      ' accepted and Privacy '+safe(privacy)+' acknowledged on <time datetime="'+date.toISOString()+'">'+safe(stamp)+
      '</time>.</p></div>');
  }
  function policyLink(url,name,version) {
    return '<a href="'+url+'" target="_blank" rel="noopener"><span>'+name+'<small>Version '+safe(version)+'</small></span>'+
      '<svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 18 18 6M6 6h12v12"/></svg></a>';
  }
  function present(html) {
    clearTimeout(timer);
    if (!current()) return changedAccount();
    // Let a transaction in progress finish before taking focus. Never insert
    // this prompt into a page that is replaced during workspace navigation.
    if (!dialog.open && (document.hidden || document.querySelector('dialog[open], [data-staff-code-gate]') ||
        globalThis.unsavedWork?.hasPending())) {
      timer=setTimeout(()=>present(html),500);
      return;
    }
    dialog.innerHTML=html;
    if (!dialog.open) {
      document.body.append(dialog);
      dialog.showModal();
    }
    dialog.scrollTop=0;
    dialog.querySelector('h2').focus({preventScroll:true});
  }
  function review() {
    present('<h2 id="policy-title" tabindex="-1" autofocus>'+
      '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2 3.5 5.5V11c0 5.2 3.6 8.8 8.5 11 4.9-2.2 8.5-5.8 8.5-11V5.5Z"/><path d="m8.5 11.7 2.4 2.4 4.8-5"/></svg>'+
      'Review our policies</h2>'+
      '<p id="policy-intro">Please review the latest versions to continue using Mushavo Budget.</p>'+
      '<div class="mb-policy-links">'+policyLink('/terms','Terms of use',terms)+policyLink('/privacy','Privacy policy',privacy)+'</div>'+
      '<label><input type="checkbox" required data-policy-check><span>I accept the Terms of use and acknowledge the Privacy policy.</span></label>'+
      '<p role="alert"></p>'+
      '<button type="button" class="policy-primary" data-policy-accept disabled>Accept and continue</button>'+
      (onNotice?close:exit));
  }
  function outdated() {
    if (onNotice) {
      dismiss();
      status('<p>These policies have changed. <button type="button" data-policy-refresh>Refresh to review</button></p>');
      return;
    }
    present('<h2 id="policy-title" tabindex="-1" autofocus>Policies updated</h2>'+
      '<p id="policy-intro">Refresh to see the latest versions before you accept.</p>'+
      '<button type="button" class="primary" data-policy-refresh>Refresh to review</button>'+exit);
  }
  async function read() {
    const request=++generation;
    if (!owner) return status(onNotice?signIn:'');
    if (!current()) return changedAccount();
    try {
      const state=await rpc('policy_acceptance_status',{},{priority:'low',signal:AbortSignal.timeout(15000)});
      if (generation!==request) return;
      if (!current()) return changedAccount();
      if (!verified(state)) {
        if (state?.user_id===owner && typeof state.terms_version==='string' && typeof state.privacy_version==='string' &&
            (state.terms_version!==terms || state.privacy_version!==privacy)) return outdated();
        throw Error();
      }
      if (onNotice && (policyContent.versions.terms!==terms || policyContent.versions.privacy!==privacy)) return outdated();
      if (state.accepted_at) return receipt(state);
      if (onNotice) {
        status('<button type="button" class="primary" data-policy-open>Review agreement</button>');
        if (location.hash!=='#policy-review' || dialog.open) return;
      }
      if (!dialog.open) review();
    } catch {
      if (generation!==request) return;
      if (!current()) return changedAccount();
      if (dialog.open) return;
      if (onNotice) status('<p>We couldn’t check your agreement. <button type="button" data-policy-retry>Try again</button></p>');
      else notify('Could not check your agreement. Refresh to try again.');
    }
  }
  async function confirm() {
    const box=dialog.querySelector('[data-policy-check]');
    if (saving || !box?.checked || !dialog.open) return;
    if (!current()) return changedAccount();
    saving=true;
    const request=++generation;
    const controls=dialog.querySelectorAll('button,input');
    for (const el of controls) el.disabled=true;
    const button=dialog.querySelector('[data-policy-accept]');
    button.textContent='Saving…';
    const error=dialog.querySelector('[role=alert]');
    error.textContent='';
    dialog.setAttribute('aria-busy','true');
    try {
      const result=await rpc('accept_policies',{p_terms:terms,p_privacy:privacy},{signal:AbortSignal.timeout(20000)});
      if (request!==generation) return;
      if (!current()) return changedAccount();
      if (!verified(result) || !result.accepted_at) throw Error();
      receipt(result);
      if (!onNotice) notify('Agreement recorded. You can check it on either policy page.');
    } catch (e) {
      if (request!==generation) return;
      if (!current()) return changedAccount();
      if (e.code==='22023') return outdated();
      error.textContent='Could not save your agreement. Check your connection and try again.';
    } finally {
      dialog.removeAttribute('aria-busy');
      saving=false;
      button.textContent='Accept and continue';
      for (const el of controls) el.disabled=false;
      if (button.isConnected) button.focus();
    }
  }
  dialog.addEventListener('cancel',event=>{
    event.preventDefault();
    if (onNotice && !saving) dismiss();
  });
  dialog.addEventListener('keydown',event=>event.stopPropagation());
  dialog.addEventListener('change',event=>{
    if (event.target.matches('[data-policy-check]')) dialog.querySelector('[data-policy-accept]').disabled=saving || !event.target.checked;
  });
  function handle(event) {
    const button=event.target.closest('button');
    // Isolate review controls from the shell's delegated button handlers.
    if (!button?.hasAttribute('data-signout')) event.stopPropagation();
    if (!button || button.disabled || saving) return;
    if (!current()) {
      event.stopPropagation();
      return changedAccount();
    }
    if (button.hasAttribute('data-policy-open')) review();
    else if (onNotice && button.hasAttribute('data-policy-return')) dismiss();
    else if (button.hasAttribute('data-policy-refresh')) location.reload();
    else if (button.hasAttribute('data-policy-retry')) {
      button.disabled=true;
      void read();
    } else if (button.hasAttribute('data-policy-accept')) void confirm();
    else if (button.hasAttribute('data-signout')) {
      // The normal signed-in shell owns logout. Reject any concurrent save.
      saving=true;
      generation++;
      for (const el of dialog.querySelectorAll('input,button')) el.disabled=true;
    }
  }
  panel.addEventListener('click',handle);
  dialog.addEventListener('click',handle);
  window.addEventListener('storage',event=>{
    if (owner && (event.key===null || event.key==='mb.session') && !current()) changedAccount();
  });
  window.addEventListener('pageshow',event=>{
    if (event.persisted && started && !saving) {dismiss();void read();}
  });
  // A document opened in another tab can record the same pair.
  document.addEventListener('visibilitychange',()=>{
    if (!document.hidden && dialog.open && !saving) void read();
  });
  return {mount(host,notice=false) {
    if (!host) return;
    onNotice=notice;
    if (onNotice && panel.parentNode!==host) host.prepend(panel);
    if (!started) {started=true;void read();}
  }};
})();

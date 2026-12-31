'use strict';

// Android owns the lock screen and the biometric prompt. Unlock only allows
// the usual saved-session path to run. It never supplies a role or MFA proof.
window.phoneLock = (() => {
  const bridge=window.Capacitor;
  const native=bridge?.isNativePlatform?.() && bridge.Plugins?.MushavoBiometric;
  if (!native) return;
  const panel=document.createElement('dialog');
  panel.id='mb-biometric';
  panel.setAttribute('aria-labelledby','mb-lock-title');
  document.body.append(panel);
  let waiting=true, background=false, starting=true, pending, busy=false;
  let captureVersion=0, captureTimer;

  function protect() {
    ++captureVersion;
    clearTimeout(captureTimer);
    if (native.screenshots) void native.screenshots({}).catch(()=>{});
  }
  const eligible=id=>!!id && !staffDocument && !document.hidden &&
    document.body.dataset.surface==='workspace' && isWorkspaceRoute() &&
    current(id) && !panel.open && !document.querySelector('#mb-email[open]');
  async function capture(attempt=0) {
    if (!native.screenshots) return;
    const id=session?.user?.id;
    if (!eligible(id)) return protect();
    const version=++captureVersion;
    clearTimeout(captureTimer);
    try {
      // Also replace an old per-account opt-out when upgrading the app.
      const state=await native.screenshots({userId:id,enabled:true});
      if (version!==captureVersion) return;
      if (!eligible(id)) return protect();
      if (state?.enabled===true) return;
    } catch {
      if (version!==captureVersion) return;
    }
    // Android can resume the web view before its window regains focus.
    if (!eligible(id) || attempt>=3) return protect();
    captureTimer=setTimeout(()=>{
      if (version===captureVersion && eligible(id)) void capture(attempt+1);
    },[150,450,1000][attempt]);
  }
  window.addEventListener('focus',()=>void capture());
  window.addEventListener('pagehide',protect);
  document.addEventListener('visibilitychange',()=>{if (document.hidden) protect(); else void capture();});
  panel.addEventListener('close',()=>void capture());

  function pause() {
    background=waiting=true;
    protect();
  }

  function enter() {
    background=false;
    if (pending) return pending;
    waiting=true;
    pending=native.access({signedIn:true}).then(()=>{
      pending=null;
      if (background || leaving) return false;
      waiting=false;
      if (starting) {
        starting=false;
        savedSession.start();
      } else void capture();
      return true;
    },()=>{
      pending=null;
      if (leaving) return false;
      document.documentElement.classList.remove('mb-private');
      window.phonePolicy?.clear();
      // Never try the vault if the native gate cannot confirm access.
      root.innerHTML='<main class="mobile-wait"><section><p role="alert">Could not check the app lock.</p>'+
        '<button type="button" class="primary" id="retry-lock">Try again</button> '+
        '<button type="button" data-signout>Sign out</button></section></main>';
      document.getElementById('retry-lock').onclick=()=>location.reload();
      return false;
    });
    return pending;
  }

  // The native lock stays above the old document throughout sign-out. The
  // vault and push binding must be cleared before /app.html can appear.
  function password() {
    const retry=document.getElementById('retry-signout');
    if (retry) retry.click();
    else if (!leaving) void savedSession.lockedExit();
  }
  function link(place) {
    const icon='<svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.8" aria-hidden="true"><rect x="5" y="10" width="14" height="11" rx="3"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 5v2"/></svg>';
    const button='<button type="button" data-phone-lock'+(place==='menu'?' class="rail-action"':'')+'>'+icon+'Biometric unlock</button>';
    if (place==='settings') return settingsCard('App lock','settings',button);
    if (place==='panel') return '<section class="staff-panel"><h2>App lock</h2>'+button+'</section>';
    return button;
  }
  function current(id) {
    return !!id && !leaving && !waiting && session?.user?.id===id && !session.appAccess?.staff_mfa_required &&
      (staffDocument ? adminData?.userId===id && !!adminData?.role && adminData.role===session.appAccess?.staff_role
        : data?.userId===id && !!data?.w && session.appAccess?.customer===true);
  }
  function back() {
    if (!panel.open) return false;
    if (!busy) panel.close();
    return true;
  }
  panel.addEventListener('cancel',event=>{event.preventDefault();back();});
  function render(id,state) {
    const on=state.enabled, available=state.available;
    panel.innerHTML='<header><h2 id="mb-lock-title">Biometric unlock</h2><span>'+(on?'On':'Off')+'</span></header>'+
      '<p>Use your fingerprint or a supported face scan when you open Mushavo Budget or return from another app.</p>'+
      '<p>Android checks your identity. Mushavo never receives your biometric data. Anyone with a supported fingerprint or face registered on this phone can unlock the app.</p>'+
      '<p>Signing out of the last account turns the lock off. Your usual sign-in and verification checks still apply.</p>'+
      (available?'':'<p class="mb-lock-warning">Biometrics are unavailable. Check your phone’s security settings for a compatible fingerprint or face unlock method.</p>')+
      '<p role="alert"></p><footer><button type="button" data-close-lock>Close</button>'+
      (available?'<button type="button" data-change-lock class="primary">'+(on?'Turn off':'Turn on')+'</button>':'')+'</footer>';
    panel.querySelector('[data-close-lock]').onclick=back;
    const action=panel.querySelector('[data-change-lock]');
    if (!action) return;
    action.onclick=async()=>{
      if (busy || !current(id)) return;
      busy=action.disabled=true;
      try {
        if (!await savedSession.flush() || !current(id)) throw Error();
        const next=await native.configure({enabled:!on});
        if (next?.enabled!==!on) throw Error();
        if (current(id)) render(id,next);
        else panel.close();
      } catch {
        panel.querySelector('[role=alert]').textContent='Biometric unlock was not changed. Try again or close this window.';
      } finally { busy=action.disabled=false; }
    };
  }

  document.addEventListener('click',async event=>{
    const button=event.target.closest?.('[data-phone-lock]');
    const id=session?.user?.id;
    if (!button || busy || panel.open || !current(id)) return;
    busy=true;
    try {
      const state=await native.status();
      if (!current(id)) return;
      protect();
      render(id,state);
      panel.showModal();
    } catch { if (current(id)) notify('Could not check biometric unlock. Try again.'); }
    finally {busy=false;}
  });
  return Object.freeze({link,enter,pause,password,back,protect,capture,blocked:()=>waiting});
})();

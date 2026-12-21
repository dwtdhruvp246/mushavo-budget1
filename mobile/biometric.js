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
  let captureVersion=0;

  function protect() {
    ++captureVersion;
    if (native.screenshots) void native.screenshots({}).catch(()=>{});
  }
  const eligible=id=>!!id && !staffDocument && !document.hidden &&
    document.body.dataset.surface==='workspace' && isWorkspaceRoute() &&
    current(id) && !panel.open && !document.querySelector('#mb-email[open]');
  async function capture(enabled) {
    if (!native.screenshots) return;
    const id=session?.user?.id;
    if (!eligible(id)) return protect();
    const version=++captureVersion;
    const toggle=document.querySelector('[data-phone-capture]');
    if (toggle) toggle.disabled=true;
    try {
      const state=await native.screenshots(enabled===undefined?{userId:id}:{userId:id,enabled});
      if (version!==captureVersion) return;
      if (!eligible(id)) return protect();
      if (typeof state?.enabled!=='boolean' || enabled!==undefined && state.enabled!==enabled) throw Error();
      if (toggle) toggle.checked=state.enabled;
    } catch {
      if (version!==captureVersion) return;
      protect();
      if (toggle && eligible(id)) {
        toggle.checked=false;
        notify('Could not check screenshot settings. Reopen Settings to try again.');
      }
      return;
    }
    if (!toggle || !toggle.isConnected) return;
    toggle.disabled=false;
    toggle.onchange=()=>{
      if (toggle.disabled || !toggle.isConnected || !eligible(id)) return;
      return capture(toggle.checked);
    };
  }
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
    pending=native.access({signedIn:!!session?.user}).then(()=>{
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
    else if (!leaving) void mobileSignOut();
  }
  function link(place) {
    const icon='<svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.8" aria-hidden="true"><rect x="5" y="10" width="14" height="11" rx="3"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 5v2"/></svg>';
    const button='<button type="button" data-phone-lock'+(place==='menu'?' class="rail-action"':'')+'>'+icon+'Biometric unlock</button>';
    if (place==='settings') return settingsCard('App lock','settings',button)+
      (!staffDocument && native.screenshots ? settingsCard('Privacy & Security','settings',
        '<label class="mb-capture"><span>Allow screenshots</span>'+
        '<input type="checkbox" role="switch" data-phone-capture disabled aria-describedby="mb-capture-note"></label>'+
        '<p id="mb-capture-note">Only for your account on this phone. Screenshots and screen sharing can expose balances and payment details. Sign-in, app lock and staff screens stay protected.</p>'):'');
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
      '<p>Signing out turns the lock off. Your usual sign-in and verification checks still apply.</p>'+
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

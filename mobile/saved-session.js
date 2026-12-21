'use strict';

// The WebView keeps the active session only for navigation between the bundled
// pages. A cold start must exchange the encrypted refresh credential and check
// live account access before opening any workspace or staff section.
const savedSession = (() => {
  const bridge = window.Capacitor;
  const vault = bridge?.isNativePlatform?.() && bridge.Plugins?.MushavoSession;
  let queue = Promise.resolve(true);
  let retrying = false, opening = false, attempt = 0, reconnectTimer, retryDelay = 5000;
  let savedId, savedToken;

  function persist(next) {
    if (!vault) return queue;
    const userId = next?.user?.id, refreshToken = next?.refresh_token;
    if (next && userId && refreshToken && userId === savedId && refreshToken === savedToken) return queue;
    savedId = userId;
    savedToken = refreshToken;
    // Serialize even across MFA verification, simultaneous 401s and logout.
    // A failed write must never fall back to plaintext or another account.
    queue = queue.then(async () => {
      try {
        if (!next) await vault.clear();
        else {
          if (!userId || !refreshToken) throw Error();
          await vault.save({userId,refreshToken});
        }
        return true;
      } catch {
        if (next) {
          savedId = savedToken = undefined;
          // A failed rotation must not disable the app lock on the active session.
          try { await vault.clear({keepLock:true}); } catch {}
          sessionStorage.setItem('mb.signin-warning','1');
        }
        return false;
      }
    });
    return queue;
  }

  function stop() {
    ++attempt;
    retrying = false;
    clearTimeout(reconnectTimer);
  }

  function leave(path) {
    stop();
    sessionStorage.clear();
    root.innerHTML = '<main class="mobile-wait" role="status">Signing out…</main>';
    if (dlg.open) dlg.close();
    const finish = async () => {
      await window.androidPush?.settled();
      if (await queue) { location.replace(path); return; }
      root.innerHTML = '<main class="mobile-wait"><section><p role="alert">Could not remove the saved sign-in. Try again before leaving this device.</p><button class="primary" type="button" id="retry-signout">Retry sign out</button></section></main>';
      document.getElementById('retry-signout').onclick = () => { persist(null); void finish(); };
    };
    return finish();
  }

  function unavailable() {
    retrying = true;
    const message = navigator.onLine ? 'Could not restore your sign-in yet. We’ll try again.' :
      'Your sign-in is saved. Reconnect to open your account.';
    root.innerHTML = '<main class="mobile-wait"><section class="mobile-restore"><img src="/assets/pwa-icon-maskable-512.png" width="64" height="64" alt="Mushavo Budget">'+
      '<h1>Welcome back</h1><p role="status">'+message+'</p>'+
      '<button class="primary" type="button" id="retry-session">Try again</button>'+
      '<button type="button" data-signout>Sign out</button></section></main>';
    document.getElementById('retry-session').onclick = resume;
    if (navigator.onLine) {
      reconnectTimer = setTimeout(resume,retryDelay);
      retryDelay = Math.min(60000, retryDelay * 2);
    }
  }

  async function restore() {
    if (opening || leaving || window.phoneLock?.blocked()) return;
    stop();
    opening = true;
    const id = attempt;
    const current = () => id === attempt && !leaving;
    root.innerHTML = '<main class="mobile-wait" role="status">Restoring your sign-in…</main>';
    try {
      const saved = await vault.read();
      if (!current()) return;
      if (!saved?.userId || !saved.refreshToken) {
        // A cleared or invalidated vault cannot retain another user's alerts.
        window.androidPush?.unlink(null);
        await window.androidPush?.settled();
        if (current()) return openPhone();
        return;
      }
      if (!navigator.onLine) return unavailable();
      await mobileTransport.requireNativeBuild();
      if (!current()) return;
      const fresh = await api('/auth/v1/token?grant_type=refresh_token',{
        method:'POST',token:null,body:{refresh_token:saved.refreshToken},
        signal:AbortSignal.timeout(15000)
      },false);
      if (!current()) return;
      if (!fresh?.access_token || !fresh.refresh_token || fresh.user?.id !== saved.userId) {
        throw sessionError('Please sign in again.', 'session_expired');
      }
      // An interrupted account check must leave the *rotated* credential
      // available for the next attempt, never a stale refresh token.
      await persist(fresh);
      if (!current()) return;
      await checkAccess(fresh);
      if (current()) openPhone();
    } catch (error) {
      if (!current()) return;
      if (['account_unavailable','session_expired'].includes(error.code) || [400,401,403].includes(error.status)) {
        setSession(null);
        return leave(error.code==='account_unavailable' ? '/app.html?access=unavailable' : '/app.html');
      }
      unavailable();
    } finally { opening = false; }
  }

  function resume() {
    if (retrying && !opening && !document.hidden && navigator.onLine) void restore();
  }
  window.addEventListener('online',resume);
  document.addEventListener('visibilitychange',resume);
  function start() {
    if (sessionStorage.getItem('mb.signin-warning')) {
      sessionStorage.removeItem('mb.signin-warning');
      notify('Could not remember your sign-in on this phone. You may need to sign in again.');
    }
    if (!vault || session?.user) openPhone();
    else void restore();
  }
  return Object.freeze({persist,flush:()=>queue,stop,leave,resume,start});
})();

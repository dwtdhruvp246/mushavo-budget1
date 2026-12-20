'use strict';

// The Android shells share this notice before and after sign-in. It is independent
// of the session, the active workspace, and the website's page refresh prompt.
window.androidUpdates = (() => {
  const release = window.BudgetRelease;
  const installed = appVersion();
  const pollInterval = 15 * 60 * 1000;
  const reminderKey = 'mb.android.later';
  let offer, deferTimer, inFlight, loaded = false, savedGate;
  const reminders = new Set();

  // Later lasts for the current WebView, including sign-in and page switches.
  // A new launch checks again. A required update overrides any reminder.
  function postponed(version) {
    if (reminders.has(version)) return true;
    try { return sessionStorage.getItem(reminderKey) === version; }
    catch { return false; }
  }

  // Only an authenticated TLS response with a fully validated, newer required
  // notice may create this lock. No session or account data is stored here.
  // The database survives signing out, closing the app and network outages.
  function gateStore(value) {
    const write = value !== undefined;
    return new Promise(resolve => {
      const timer = setTimeout(() => resolve(false), 2000);
      const done = result => { clearTimeout(timer); resolve(result); };
      try {
        const request = indexedDB.open('mushavo-android-notices', 1);
        request.onupgradeneeded = () => request.result.createObjectStore('state');
        request.onerror = () => done(false);
        request.onsuccess = () => {
          const db = request.result;
          try {
            const tx = db.transaction('state', write ? 'readwrite' : 'readonly');
            const store = tx.objectStore('state');
            const result = !write ? store.get('required') :
              value ? store.put(value, 'required') : store.delete('required');
            tx.oncomplete = () => done(write ? true : (result.result ?? null));
            tx.onabort = () => done(false);
          } catch { done(false); }
          finally { db.close(); }
        };
      } catch { done(false); }
    });
  }

  function valid(notice) {
    return !!notice && release.validVersion(notice.version) &&
      release.validUrl(notice.url,notice.version) && ['optional','required'].includes(notice.mode) &&
      typeof notice.message === 'string' && /[^\s\u0085\u200b]/u.test(notice.message) &&
      [...notice.message].length <= 400;
  }

  async function saveGate(value) {
    if (JSON.stringify(savedGate) !== JSON.stringify(value) && await gateStore(value)) {
      savedGate = value;
    }
  }

  const dialog = document.createElement('dialog');
  dialog.id = 'android-update';
  dialog.setAttribute('aria-labelledby', 'android-update-title');
  dialog.setAttribute('aria-describedby', 'android-update-versions android-update-message android-update-help');
  dialog.innerHTML = `
    <div class="update-heading">
      <img src="/assets/pwa-icon-maskable-512.png" alt="" width="52" height="52">
      <div><strong>Mushavo Budget</strong><h2 id="android-update-title"></h2></div>
    </div>
    <div id="android-update-versions">
      <span>Installed <b></b></span>
      <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M4 12h16m-7-7 7 7-7 7"/>
      </svg>
      <span>New version <b></b></span>
    </div>
    <p id="android-update-message" dir="auto"></p>
    <p id="android-update-help"></p>
    <p id="android-update-status" role="status" aria-live="polite"></p>
    <button class="primary" type="button" data-update-now>Update now</button>
    <button type="button" id="android-update-secondary"></button>`;
  const status = dialog.querySelector('#android-update-status');
  const download = dialog.querySelector('[data-update-now]');
  const secondary = dialog.querySelector('#android-update-secondary');

  function clear() {
    clearTimeout(deferTimer);
    offer = null;
    if (dialog.open) dialog.close();
    dialog.remove();
    status.textContent = '';
  }

  function present() {
    clearTimeout(deferTimer);
    if (!offer || document.hidden) return;
    if (!dialog.open && (window.unsavedWork?.hasPending() ||
        document.querySelector('dialog[open], [data-staff-code-gate]'))) {
      // Wait for the current form, operation or staff challenge to finish.
      deferTimer = setTimeout(present, 1000);
      return;
    }
    const required = offer.mode === 'required';
    dialog.dataset.mode = offer.mode;
    dialog.querySelector('#android-update-title').textContent = required ? 'Update required' : 'Update available';
    const versions = dialog.querySelectorAll('#android-update-versions b');
    versions[0].textContent = installed;
    versions[1].textContent = offer.version;
    dialog.querySelector('#android-update-message').textContent = offer.message;
    dialog.querySelector('#android-update-help').textContent = required
      ? 'Download and install this update to continue using Mushavo Budget.'
      : 'You can keep using this version and get a reminder next time you open the app.';
    secondary.toggleAttribute('data-update-later', !required);
    secondary.hidden = required;
    secondary.textContent = 'Remind me later';
    if (required && document.activeElement === secondary) download.focus();
    if (!dialog.open) {
      document.body.append(dialog);
      dialog.showModal();
    }
  }

  function later() {
    if (offer?.mode !== 'optional') return;
    reminders.add(offer.version);
    try { sessionStorage.setItem(reminderKey,offer.version); } catch {}
    clear();
  }

  function back() {
    if (!dialog.open) return false;
    later();
    return true;
  }
  dialog.addEventListener('cancel', event => { event.preventDefault(); back(); });
  dialog.addEventListener('keydown', event => event.stopPropagation());
  download.addEventListener('click', async () => {
    const current = offer;
    if (!current || !release.validUrl(current.url, current.version)) return;
    download.disabled = true;
    try {
      await window.Capacitor.Plugins.Browser.open({url: current.url});
      if (current === offer) status.textContent = 'Open the downloaded APK and follow the Android installation steps.';
    } catch {
      if (current === offer) status.textContent = 'Could not open the download. Check your browser and try again.';
    } finally { download.disabled = false; }
  });
  secondary.addEventListener('click', later);
  dialog.addEventListener('close', () => {
    if (offer?.mode === 'required' && !dialog.open) present();
  });

  async function refresh() {
    if (!release?.validVersion(installed)) return;
    try {
      if (!loaded) {
        const cached = await gateStore();
        loaded = true;
        savedGate = cached;
        if (valid(cached) && cached.mode === 'required' && release.compare(cached.version, installed) > 0) {
          offer = cached;
          present();
        } else if (cached) await saveGate(null);
      }
      if (!navigator.onLine) throw Error();
      await mobileTransport.requireNativeBuild();
      const {url, key} = window.MUSHAVO_CONFIG;
      const response = await fetch(url + '/rest/v1/rpc/android_release_notice', {
        method: 'POST', body: '{}', headers: {apikey: key, 'Content-Type': 'application/json'},
        credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
        signal: AbortSignal.timeout(6500)
      });
      if (!response.ok) throw Error();
      const notice = response.status === 204 ? null : await response.json();
      // A failed or malformed response is not a withdrawal. The RPC returns
      // null (or HTTP 204) when a Super Admin turns the notice off.
      if (notice !== null && !valid(notice)) throw Error();
      if (!notice || release.compare(notice.version, installed) <= 0) {
        await saveGate(null);
        return clear();
      }
      const {version,mode,url:destination,message} = notice;
      const next = {version,mode,url:destination,message};
      await saveGate(mode === 'required' ? next : null);
      if (mode === 'optional' && postponed(version)) return clear();
      status.textContent = '';
      offer = next;
      present();
    } catch {
      // A first launch without a confirmed requirement can continue. A
      // confirmed requirement survives restarts and cannot time out offline.
      if (offer?.mode !== 'required') return clear();
      status.textContent = 'Could not check for updates. The app will check again when you reconnect.';
      present();
    }
  }

  function check() {
    if (!inFlight) inFlight = refresh().finally(() => { inFlight = null; });
    return inFlight;
  }
  function resume() { if (!document.hidden) void check(); }
  document.addEventListener('visibilitychange', resume);
  window.addEventListener('online', resume);
  window.addEventListener('pageshow', event => { if (event.persisted) resume(); });
  setInterval(resume, pollInterval);
  resume();
  return Object.freeze({back, check, resume});
})();

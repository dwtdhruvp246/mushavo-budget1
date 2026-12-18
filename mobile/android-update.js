'use strict';

// The Android shells share this notice before and after sign-in. It is independent
// of the session, the active workspace, and the website's page refresh prompt.
window.androidUpdates = (() => {
  const release = window.BudgetRelease;
  const installed = appVersion();
  const day = 24 * 60 * 60 * 1000;
  const maxAge = 30 * 60 * 1000;
  const reminders = new Map();
  let offer, expires, deferTimer, expiryTimer, inFlight;

  // Persist only the release number and snooze deadline. Restricted storage
  // should never stop the app from starting or prevent a required update.
  function reminder(version, deadline) {
    return new Promise(resolve => {
      const timer = setTimeout(resolve, 1000);
      const done = value => { clearTimeout(timer); resolve(value); };
      try {
        const request = indexedDB.open('mushavo-android-updates', 1);
        request.onupgradeneeded = () => request.result.createObjectStore('later');
        request.onerror = () => done();
        request.onsuccess = () => {
          const db = request.result;
          try {
            const tx = db.transaction('later', deadline ? 'readwrite' : 'readonly');
            const store = tx.objectStore('later');
            const result = deadline ? store.put(deadline, version) : store.get(version);
            tx.oncomplete = () => done(result.result);
            tx.onabort = () => done();
          } catch { done(); }
          finally { db.close(); }
        };
      } catch { done(); }
    });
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
    clearTimeout(expiryTimer);
    offer = null;
    if (dialog.open) dialog.close();
    dialog.remove();
    status.textContent = '';
  }

  function present() {
    clearTimeout(deferTimer);
    if (!offer || document.hidden) return;
    if (Date.now() >= expires) return clear();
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
      : 'Download the Android update now or get a reminder in 24 hours.';
    secondary.toggleAttribute('data-update-later', !required);
    secondary.toggleAttribute('data-update-retry', required);
    secondary.textContent = required ? 'Check again' : 'Remind me later';
    if (!dialog.open) {
      document.body.append(dialog);
      dialog.showModal();
    }
  }

  async function later() {
    if (offer?.mode !== 'optional' || secondary.disabled) return;
    const {version} = offer;
    const deadline = Date.now() + day;
    reminders.set(version, deadline);
    secondary.disabled = true;
    await reminder(version, deadline);
    secondary.disabled = false;
    if (offer?.mode === 'optional' && offer.version === version) clear();
  }

  // This pilot-only preview is detached from the release state. It can never
  // download a file, write a reminder or change a real update decision.
  let preview;
  function previewNotice() {
    if (offer || preview?.open || document.querySelector('dialog[open]') || !release.validVersion(installed)) return;
    const example = dialog.cloneNode(true);
    preview = example;
    example.dataset.preview = 'true';
    example.querySelector('.update-heading strong').textContent = 'Mushavo Budget · Preview';
    const parts = installed.split('.').map(Number);
    parts[2]++;
    const versions = example.querySelectorAll('#android-update-versions b');
    versions[0].textContent = installed;
    versions[1].textContent = parts.join('.');
    const now = example.querySelector('[data-update-now]');
    const second = example.querySelector('#android-update-secondary');
    const feedback = example.querySelector('#android-update-status');
    const footer = document.createElement('div');
    footer.className = 'update-preview-actions';
    footer.innerHTML = '<button type="button" data-switch-example></button><button type="button" data-end-example>Close preview</button>';
    example.append(footer);
    const toggle = footer.querySelector('[data-switch-example]');
    function render(required) {
      example.dataset.mode = required ? 'required' : 'optional';
      example.querySelector('#android-update-title').textContent = required ? 'Update required' : 'Update available';
      example.querySelector('#android-update-message').textContent = 'This is a sample notice. No update will be downloaded.';
      example.querySelector('#android-update-help').textContent = required
        ? 'Download and install this update to continue using Mushavo Budget.'
        : 'Download the Android update now or get a reminder in 24 hours.';
      toggle.textContent = required ? 'View optional' : 'View required';
      now.disabled = second.disabled = false;
      second.textContent = required ? 'Check again' : 'Remind me later';
      feedback.textContent = '';
      second.onclick = () => { feedback.textContent = required
        ? 'The app would check whether the update is still required.'
        : 'The app would remind you in 24 hours.'; };
    }
    render(false);
    now.onclick = () => { feedback.textContent = 'The download would open in your browser.'; };
    toggle.onclick = () => render(example.dataset.mode !== 'required');
    footer.querySelector('[data-end-example]').onclick = () => example.close();
    example.addEventListener('close', () => { example.remove(); preview = null; }, {once:true});
    document.body.append(example);
    example.showModal();
  }

  function back() {
    if (preview?.open) { preview.close(); return true; }
    if (!dialog.open) return false;
    void later();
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
  secondary.addEventListener('click', async () => {
    if (offer?.mode !== 'required') return later();
    status.textContent = 'Checking for updates…';
    secondary.disabled = true;
    await check();
    secondary.disabled = false;
    if (status.textContent === 'Checking for updates…') status.textContent = 'This update is still required.';
  });

  async function refresh() {
    if (!release?.validVersion(installed)) return;
    try {
      if (!navigator.onLine) throw Error();
      await mobileTransport.requireNativeBuild();
      const {url, key} = window.MUSHAVO_CONFIG;
      const response = await fetch(url + '/rest/v1/rpc/android_release_notice', {
        method: 'POST', body: '{}', headers: {apikey: key, 'Content-Type': 'application/json'},
        credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
        signal: AbortSignal.timeout(6500)
      });
      if (!response.ok) throw Error();
      const notice = await response.json();
      if (!notice || !release.validVersion(notice.version) || release.compare(notice.version, installed) <= 0 ||
          !release.validUrl(notice.url, notice.version) || !['optional', 'required'].includes(notice.mode) ||
          typeof notice.message !== 'string' || !/[^\s\u0085\u200b]/u.test(notice.message) ||
          [...notice.message].length > 400) {
        return clear();
      }
      if (notice.mode === 'optional') {
        const saved = await reminder(notice.version);
        const deadline = reminders.get(notice.version) ?? saved;
        if (Number.isSafeInteger(deadline) && deadline > Date.now() && deadline <= Date.now() + day) return clear();
      }
      clearTimeout(deferTimer);
      clearTimeout(expiryTimer);
      if (offer?.version !== notice.version || offer.mode !== notice.mode || offer.url !== notice.url) {
        status.textContent = '';
      }
      offer = notice;
      expires = Date.now() + maxAge;
      expiryTimer = setTimeout(clear, maxAge);
      present();
    } catch {
      // Fail open on startup. A previously confirmed gate survives a brief
      // outage but expires even if the service stays down or a timer was paused.
      if (offer?.mode !== 'required' || Date.now() >= expires) return clear();
      status.textContent = 'Could not check for updates. Reconnect and try again.';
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
  setInterval(resume, maxAge / 2);
  resume();
  return Object.freeze({back, check, resume, previewNotice});
})();

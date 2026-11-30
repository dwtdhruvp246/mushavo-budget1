'use strict';

(() => {
  if (!('serviceWorker' in navigator) || !['http:', 'https:'].includes(location.protocol)) return;
  if (window.Capacitor?.isNativePlatform?.() || window.cordova || window.ReactNativeWebView) return;

  const path = location.pathname.replace(/\/$/, '') || '/';
  if (path === '/account-link' || path === '/confirm-email') return;
  if (['/', '/sign-in', '/app', '/app.html'].includes(path)) {
    const query = new URLSearchParams(location.search);
    const fragment = new URLSearchParams(location.hash.slice(1));
    if (['access_token','error','error_code','error_description','code'].some(key => query.has(key) || fragment.has(key))) return;
  }

  const workers = navigator.serviceWorker;
  const interval = 15000;
  let lastCheck = -Infinity;
  let registration;
  let registering;
  let controller = workers.controller;
  let pendingWorker;
  let requestedWorker;
  let notice;

  function reload() {
    // Consume this click even if the browser's unsaved-work warning is cancelled.
    requestedWorker = null;
    location.reload();
  }

  function refreshPage() {
    const active = registration?.active;
    const remembered = pendingWorker?.state === 'redundant' ? null : pendingWorker;
    const worker = registration?.waiting || remembered || (active?.state === 'activating' ? active : null);
    if (!worker || worker === workers.controller) {
      reload();
      return;
    }
    // Automatic activation can move the worker out of registration.waiting
    // before clients.claim() hands this document over to it.
    if (worker.state === 'activating' || (worker.state === 'activated' && worker === active)) {
      requestedWorker = worker;
      return;
    }
    if (worker.state !== 'installed') {
      reload();
      return;
    }
    requestedWorker = worker;
    try {
      worker.postMessage({type:'SKIP_WAITING'});
    } catch {
      reload();
    }
  }

  function showNotice() {
    if (notice) return;
    for (const promotion of document.querySelectorAll('[data-install-promotion], #install-promotion, [data-install-prompt], #install-prompt')) {
      if (promotion.open && typeof promotion.close === 'function') promotion.close();
      promotion.hidden = true;
    }

    notice = document.createElement('section');
    notice.id = 'release-update-notice';
    notice.className = 'release-update-notice';
    notice.setAttribute('role','status');
    notice.setAttribute('aria-live','polite');
    notice.setAttribute('aria-atomic','true');
    if (typeof notice.showPopover === 'function') notice.setAttribute('popover','manual');

    // Keep the action in the active focus trap, including the workspace drawer.
    const dialog = document.getElementById('dialog');
    function mount() {
      const host = dialog?.open ? dialog : document.querySelector('#workspace-navigation[aria-modal="true"]') || document.body;
      if (notice.parentNode !== host) host.append(notice);
      if (notice.hasAttribute('popover') && !notice.matches(':popover-open')) notice.showPopover();
    }
    mount();
    document.addEventListener('workspace-drawer-change',mount);
    const app = document.getElementById('app');
    if (dialog || app) {
      const observer = new MutationObserver(mount);
      if (dialog) observer.observe(dialog,{attributes:true,attributeFilter:['open'],childList:true});
      if (app) observer.observe(app,{childList:true});
    }

    const copy = document.createElement('div');
    copy.className = 'release-update-copy';
    const heading = document.createElement('h2');
    heading.textContent = 'A new version is ready';
    const message = document.createElement('p');
    message.textContent = 'Refresh the page to use the latest version. This notice will remain until you refresh.';
    copy.append(heading,message);
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('data-refresh-page','');
    button.textContent = 'Refresh page';
    button.addEventListener('click',refreshPage);
    // Populate an attached live region without focusing or activating the action.
    notice.append(copy,button);
    if (typeof ResizeObserver === 'function') {
      const measure = () => {
        const height = notice.offsetHeight;
        if (height) document.documentElement.style.setProperty('--release-notice-height',height+'px');
      };
      measure();
      new ResizeObserver(measure).observe(notice);
    }
  }

  workers.addEventListener('controllerchange', () => {
    const next = workers.controller;
    if (!next || next === controller) return;
    const isUpdate = Boolean(controller || pendingWorker);
    controller = next;
    if (!isUpdate) return;
    if (next === pendingWorker || pendingWorker?.state === 'redundant') pendingWorker = null;
    showNotice();
    if (requestedWorker === next) reload();
    else if (requestedWorker?.state === 'redundant') requestedWorker = null;
  });

  function observeRegistration(reg) {
    registration = reg;
    function watchInstalling() {
      const worker = reg.installing;
      if (!worker) return;
      function stateChanged() {
        if (worker.state === 'installed' && workers.controller && worker !== workers.controller) {
          pendingWorker = worker;
          showNotice();
        }
        if (worker.state === 'redundant' && worker === pendingWorker) pendingWorker = null;
      }
      worker.addEventListener('statechange',stateChanged);
      stateChanged();
    }
    reg.addEventListener('updatefound',watchInstalling);
    watchInstalling();
    if (reg.waiting && (reg.active || workers.controller)) {
      pendingWorker = reg.waiting;
      showNotice();
    }
    return reg;
  }

  function register() {
    if (!registering) {
      registering = workers.register('/sw.js',{scope:'/', updateViaCache:'none'}).then(observeRegistration).catch(error => {
        registering = null;
        throw error;
      });
    }
    return registering;
  }

  async function check() {
    if (!navigator.onLine) return;
    lastCheck = Date.now();
    try {
      const reg = await register();
      if (navigator.onLine) await reg.update();
    } catch {
      // A later check can retry when registration or the update endpoint recovers.
    }
  }
  function start() {
    let timer;
    function scheduleChecks() {
      if (timer !== undefined) window.clearInterval(timer);
      timer = window.setInterval(() => {
        if (document.visibilityState === 'visible') void check();
      },interval);
    }
    function checkNow() {
      scheduleChecks();
      void check();
    }
    if (navigator.onLine) checkNow();
    else {
      scheduleChecks();
      register().catch(() => {});
    }
    document.addEventListener('visibilitychange',() => {
      if (document.visibilityState === 'visible' && navigator.onLine && Date.now() - lastCheck >= interval) checkNow();
    });
    window.addEventListener('online',checkNow);
  }
  if (document.readyState === 'complete') start();
  else window.addEventListener('load',start,{once:true});
})();

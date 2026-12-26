'use strict';

// scripts/build-worker.cjs stamps this line from the built frontend.
const cacheName = 'mushavo-shell-526f0119835ad6c813d8';
const publicPages = ['/', '/about/', '/pricing/', '/contact/', '/privacy/', '/terms/'];
const shellPages = new Set([...publicPages, '/app.html', '/signup.html',
  ...['sign-in','create-account','forgot-password','resend','workspace','v1','admin'].map(path => '/' + path + '/')]);
const publicAssets = ['/section-headers.js','/section-headers.css','/style.css','/mushavo.css','/public.css','/config.js','/runtime.js','/plan-comparison.js','/public-content.js','/policy-content.js','/policy-review.js','/policy-review.css','/public-ui.js','/public-motion.js',
  '/currency-data.js','/currency-core.js','/boot.js','/pwa-install.js','/release-update.js','/unsaved-work.js','/assets/inter-latin.woff2','/assets/mushavo-budget.png'];
const staticAssets = new Set([...publicAssets, '/plan-editor.js','/plan-editor.css','/privacy-requests.js','/currencies.js','/auth.js','/app.js','/cashbook.js','/android-release.js','/staff.js',
  '/workspace-frame.js', ...['budget-planner','payment-history','command-center','business-ledger','business-notices','workspace-billing','cashbook','family-hub','savings-goals','theme','payment-export','spending-trends'].flatMap(name=>['/'+name+'.js','/'+name+'.css']),
  '/exchange.js','/shared.js','/business-receipts.js','/staff.css','/staff-finance.js','/staff-finance.css','/exchange.css','/workspace-nav.css','/workspace-content.css',
  '/assets/mushavo-m-budget.png','/assets/mushavo-budget-wb2.png','/assets/mushavo-app-192.png',
  '/assets/mushavo-app-512.png','/manifest.webmanifest','/mark.svg']);

function pageKey(path) {
  const clean = path.replace(/\/index\.html$|\/$/, '');
  if (clean === '/app' || clean === '/signup') return clean + '.html';
  return clean.endsWith('.html') ? clean : clean + '/';
}

function cacheable(response, key) {
  if (!response.ok || response.type !== 'basic' || /\b(?:no-store|private)\b/i.test(response.headers.get('Cache-Control') || '')) return false;
  const url = new URL(response.url);
  return url.origin === self.location.origin && !url.search &&
    (shellPages.has(key) ? pageKey(url.pathname) : url.pathname) === key;
}

async function installShell() {
  const cache = await caches.open(cacheName);
  async function prime(key) {
    const url = new URL(key, self.location.origin);
    const response = await fetch(url, {cache:'reload', credentials:'omit'});
    if (!cacheable(response, key)) throw Error('Could not cache ' + key);
    await cache.put(key, response);
  }
  // Keep the last working offline shell if the home document itself cannot be fetched.
  // Individual fonts, scripts or secondary pages can be filled by later requests.
  await Promise.all([prime('/'), Promise.allSettled([...publicPages.slice(1), ...publicAssets].map(prime))]);
  await self.skipWaiting();
}

self.addEventListener('install', event => event.waitUntil(installShell()));
self.addEventListener('message', event => {
  if (event.data?.type === 'SKIP_WAITING') event.waitUntil(self.skipWaiting());
});
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter(key => key.startsWith('mushavo-shell-') && key !== cacheName).map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const {request} = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin || request.headers.has('Authorization')) return;
  const navigation = request.mode === 'navigate';
  const key = navigation ? pageKey(url.pathname) : url.pathname;
  if (navigation ? !shellPages.has(key) : !staticAssets.has(key)) return;

  // The allowlisted entry documents and frontend assets are public static files. Account API
  // requests bypass this worker, and URLs containing query parameters never enter CacheStorage.
  const network = fetch(request, navigation ? {credentials:'omit', cache:'no-store'} : {credentials:'omit'});
  if (!url.search) event.waitUntil(network.then(response => {
    if (!cacheable(response, key)) return;
    const copy = response.clone();
    return caches.open(cacheName).then(cache => cache.put(key, copy));
  }).catch(() => {}));
  event.respondWith(network.catch(async () => {
    const cached = await caches.match(key, {cacheName});
    if (cached) return cached;
    if (!navigation) return Response.error();
    return new Response('<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Offline | Mushavo Budget</title><link rel="stylesheet" href="/style.css"></head><body><main class="wrap panel section"><h1>You’re offline</h1><p>Reconnect to open this page.</p><a class="btn" href="/">Open Mushavo Budget home</a></main></body></html>', {
      status:503, headers:{'Content-Type':'text/html; charset=utf-8'}
    });
  }));
});

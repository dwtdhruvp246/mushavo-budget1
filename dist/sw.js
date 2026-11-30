'use strict';

const cacheName = 'mushavo-shell-v14';
const publicPages = ['/', '/about/', '/pricing/', '/contact/'];
const shellPages = new Set([...publicPages, '/app.html', '/signup.html',
  ...['sign-in','create-account','forgot-password','resend','account-link','confirm-email','workspace','v1','admin'].map(path => '/' + path + '/')]);
const publicAssets = ['/style.css','/public.css','/config.js','/runtime.js','/plan-comparison.js','/public-content.js','/public-ui.js',
  '/currency-data.js','/currency-core.js','/boot.js','/assets/dm-sans-latin.woff2','/assets/mushavo-budget.png'];
const staticAssets = new Set([...publicAssets, '/currencies.js','/auth.js','/app.js','/cashbook.js','/staff.js',
  '/workspace-frame.js', ...['command-center','business-ledger','workspace-billing','cashbook','family-hub'].flatMap(name=>['/'+name+'.js','/'+name+'.css']),
  '/exchange.js','/shared.js','/staff.css','/exchange.css','/workspace-nav.css','/workspace-content.css',
  '/assets/mushavo-m-budget.png','/assets/dm-sans-variable.woff2','/assets/mushavo-app-192.png',
  '/assets/mushavo-app-512.png','/manifest.webmanifest','/mark.svg']);

// Install after the first page is interactive. Only the public, readable site is primed.
self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll([...publicPages, ...publicAssets])));
});
self.addEventListener('activate', event => {
  event.waitUntil(Promise.all([
    caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith('mushavo-shell-') && key !== cacheName)
      .map(key => caches.delete(key)))),
    self.clients.claim()
  ]));
});
function pageKey(path) {
  const clean = path.replace(/\/$/, '');
  if (clean === '/app' || clean === '/signup') return clean + '.html';
  return path.endsWith('.html') ? path : clean + '/';
}

self.addEventListener('fetch', event => {
  const {request} = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin || request.headers.has('Authorization')) return;
  const navigation = request.mode === 'navigate';
  const key = navigation ? pageKey(url.pathname) : url.pathname;
  if (navigation ? !shellPages.has(key) : !staticAssets.has(key)) return;

  // Keep callback parameters and arbitrary query strings out of persistent storage.
  const network = fetch(request);
  if (!url.search) event.waitUntil(network.then(response => {
    if (!response.ok || response.type !== 'basic' || /\b(?:no-store|private)\b/i.test(response.headers.get('Cache-Control') || '')) return;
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

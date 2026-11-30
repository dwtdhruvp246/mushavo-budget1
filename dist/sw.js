const cacheName='mushavo-shell-v11';
self.addEventListener('install',e=>e.waitUntil(caches.open(cacheName).then(c=>c.addAll(['/','/about/','/pricing/','/contact/','/style.css','/public.css','/public-content.js','/public-ui.js','/app.js','/currency-data.js','/currencies.js','/exchange.js','/exchange.css','/workspace-nav.css','/workspace-content.css','/assets/dm-sans-variable.woff2','/shared.js','/staff.js','/cashbook.js','/config.js','/mark.svg']))));
self.addEventListener('activate',e=>e.waitUntil(Promise.all([caches.keys().then(keys=>Promise.all(keys.filter(k=>k.startsWith('mushavo-shell-')&&k!==cacheName).map(k=>caches.delete(k)))),self.clients.claim()])));
self.addEventListener('fetch',e=>{if(e.request.method!=='GET'||new URL(e.request.url).origin!==self.location.origin)return;e.respondWith(fetch(e.request).catch(async()=>{
  if(e.request.mode==='navigate'){
    const path=new URL(e.request.url).pathname.replace(/\/$/,'');
    if(['/about','/pricing','/contact'].includes(path))return await caches.match(path+'/')||await caches.match('/')||Response.error();
    return await caches.match('/')||Response.error();
  }
  return await caches.match(e.request)||Response.error();
}))});

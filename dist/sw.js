const cacheName='mushavo-shell-v1';
self.addEventListener('install',e=>e.waitUntil(caches.open(cacheName).then(c=>c.addAll(['/','/style.css','/app.js','/shared.js','/cashbook.js','/config.js','/mark.svg']))));
self.addEventListener('activate',e=>e.waitUntil(Promise.all([caches.keys().then(keys=>Promise.all(keys.filter(k=>k.startsWith('mushavo-shell-')&&k!==cacheName).map(k=>caches.delete(k)))),self.clients.claim()])));
self.addEventListener('fetch',e=>{if(e.request.method!=='GET'||new URL(e.request.url).origin!==self.location.origin)return;e.respondWith(fetch(e.request).catch(()=>caches.match(e.request.mode==='navigate'?'/':e.request).then(r=>r||Response.error())))});

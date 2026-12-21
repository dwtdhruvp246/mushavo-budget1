'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {buildWorker} = require('../scripts/build-worker.cjs');

const worker = fs.readFileSync(path.join(__dirname,'../dist/sw.js'),'utf8');
const origin = 'https://budget.example';

function checkRevision() {
  const root = fs.mkdtempSync(path.join(__dirname,'tmp-release-'));
  try {
    for (const dir of ['dist','config','scripts']) fs.mkdirSync(path.join(root,dir));
    const put = (name,content) => fs.writeFileSync(path.join(root,name),content);
    put('dist/sw.js',worker);
    put('dist/config.js','local');
    put('config/production.json','{}');
    put('scripts/pages-config.cjs','// example generator');
    put('dist/cashbook.js','v1');
    const first = buildWorker(root);
    assert.equal(buildWorker(root),first,'The generated stamp must not hash itself');
    put('dist/config.js','preview-specific');
    assert.equal(buildWorker(root),first);
    put('dist/cashbook.js','v2');
    const second = buildWorker(root);
    assert.notEqual(second,first,'A change to a single private screen must change the worker');
    assert.equal(buildWorker(root),second);
    put('dist/sw.js',worker+'\n// change to worker implementation\n');
    assert.notEqual(buildWorker(root),second);
  } finally { fs.rmSync(root,{recursive:true,force:true}); }
}

function response(url, headers = {}) {
  return {url, type:'basic', ok:true, headers:new Headers(headers), clone() { return this; }};
}

function harness() {
  const listeners = new Map(), stores = new Map(), calls = [];
  let network = async url => response(url);
  const activity = {skips:0,claims:0};
  const cacheApi = {
    async open(name) {
      if (!stores.has(name)) stores.set(name,new Map());
      return {put:async(key,value)=>stores.get(name).set(key,value)};
    },
    async match(key, {cacheName}) { return stores.get(cacheName)?.get(key); },
    async keys() { return [...stores.keys()]; },
    async delete(name) { return stores.delete(name); }
  };
  const scope = {
    self:{location:new URL(origin), addEventListener:(type,listener)=>listeners.set(type,listener),
      skipWaiting:async()=>{ activity.skips++; }, clients:{claim:async()=>{activity.claims++;}}},
    caches:cacheApi, URL, Response,
    fetch:async (request, options) => {
      const url = request.url || String(request);
      calls.push({url,options});
      return network(url);
    }
  };
  vm.runInNewContext(worker,scope);
  async function dispatch(type,properties = {}) {
    const tasks = [];
    let result;
    listeners.get(type)({...properties,waitUntil:promise=>tasks.push(promise),respondWith:promise=>{result=promise;}});
    await Promise.all(tasks);
    return result;
  }
  function request(url, options = {}) {
    return dispatch('fetch',{request:{url:new URL(url,origin).href,method:'GET',mode:'navigate',headers:new Headers(),...options}});
  }
  return {activity,calls,network:fn=>{network=fn;},stores,dispatch,request};
}

async function checkWorker() {
  const h = harness();
  h.network(async url=>{
    if (url.endsWith('.woff2')) throw Error('Optional font unavailable');
    return response(url, url.endsWith('/config.js') ? {'cache-control':'private, no-store'} : {});
  });
  h.stores.set('mushavo-shell-v14',new Map());
  h.stores.set('other-app-cache',new Map());
  await h.dispatch('install');
  assert.equal(h.activity.skips,1);
  const cache = [...h.stores.entries()].find(([name])=>/^mushavo-shell-[a-f\d]{20}$/.test(name))[1];
  assert.ok(cache.has('/') && cache.has('/pricing/') && cache.has('/release-update.js'));
  assert.ok(['/policy-review.js','/policy-review.css','/policy-content.js'].every(asset=>cache.has(asset)));
  assert.ok(cache.has('/pwa-install.js'),'The install check must work in the cached shell');
  assert.ok(!cache.has('/config.js') && !cache.has('/assets/inter-latin.woff2'));
  assert.ok(h.calls.every(c=>c.options.credentials==='omit' && c.options.cache==='reload'));
  await h.dispatch('activate');
  assert.equal(h.activity.claims,1);
  assert.ok(!h.stores.has('mushavo-shell-v14') && h.stores.has('other-app-cache'));
  await h.dispatch('message',{data:{type:'unrelated'}});
  assert.equal(h.activity.skips,1);
  await h.dispatch('message',{data:{type:'SKIP_WAITING'}});
  assert.equal(h.activity.skips,2);

  const ignored = h.calls.length;
  for (const url of ['/rest/v1/bills','/api/exchange-rates','/account-link/','/confirm-email/','/email/confirm/','/email/reset/','/.well-known/assetlinks.json','https://backend.example/receipts']) {
    assert.equal(await h.request(url),undefined);
  }
  await h.request('/runtime.js',{mode:'cors',headers:new Headers({Authorization:'Bearer fictional'})});
  await h.request('/pricing/',{method:'POST'});
  assert.equal(h.calls.length,ignored,'Private data, callbacks and writes bypass the public shell');

  h.network(async url=>response(url));
  await h.request('/workspace/?workspace=private&tab=Cashbook');
  assert.equal(h.calls.at(-1).options.cache,'no-store');
  assert.ok(!cache.has('/workspace/'));
  await h.request('/workspace/');
  assert.equal(h.calls.at(-1).options.credentials,'omit');
  assert.ok(cache.has('/workspace/'));
  h.network(async url=>response(new URL('/account-link/',url).href));
  await h.request('/about/');
  assert.equal(cache.get('/about/').url,origin+'/about/','A redirected callback should never enter the shell');
  h.network(async()=>{throw Error('offline');});
  assert.equal((await h.request('/workspace?workspace=private')).url, origin+'/workspace/');
  assert.equal((await h.request('/admin/')).status,503);
  assert.ok([...cache.keys()].every(key=>!key.includes('?')));

  const failed = harness();
  failed.network(async()=>{throw Error('Offline during install');});
  await assert.rejects(failed.dispatch('install'));
  assert.equal(failed.activity.skips,0);
}

checkRevision();
checkWorker().then(()=>{
  console.log('Release fingerprint, optional shell assets, worker activation, fresh navigation and private cache boundaries passed.');
}).catch(error=>{console.error(error);process.exitCode=1;});

'use strict';

// No app credentials, login, or network. Only the device appearance is retained.
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const read=name=>fs.readFileSync(path.join(__dirname,'../dist',name),'utf8');
const theme=read('theme.js');
function browser({dark=false,store=new Map(),restricted=false,slow=false}={}) {
  const listeners={},root={dataset:{}},meta={},picker={matches:s=>s==='select[data-theme-picker]'};
  const media={matches:dark,addEventListener:(_,fn)=>{listeners.follow=fn;}};
  const document={documentElement:root,querySelector:()=>meta,querySelectorAll:()=>[picker],
    addEventListener:(name,fn)=>{listeners[name]=fn;}};
  const session=new Map();
  const sessionStorage={getItem:k=>session.get(k),setItem:(k,v)=>session.set(k,v)};
  const db={transaction:name=>{
    assert.equal(name,'display');
    return {objectStore:()=>({
      get:key=>{
        const result={result:store.get(key)};
        if (slow) listeners.finish=()=>result.onsuccess();
        else queueMicrotask(()=>result.onsuccess());
        return result;
      },
      put:(value,key)=>store.set(key,value)
    })};
  }};
  const indexedDB={open:name=>{
    assert.equal(name,'mushavo-appearance');
    const request={result:db};
    queueMicrotask(()=>request.onsuccess());
    return request;
  }};
  const window={matchMedia:()=>media};
  vm.runInNewContext(theme,{window,document,...(restricted?{}:{indexedDB,sessionStorage})});
  return {root:root.dataset,picker,meta,store,control:()=>window.mushavoTheme.control(),
    choose:value=>{picker.value=value;listeners.change({target:picker});},
    follow:value=>{media.matches=value;listeners.follow();},finish:()=>listeners.finish()};
}
const tick=()=>new Promise(resolve=>setImmediate(resolve));
async function check() {
  for (const page of ['workspace/index.html','v1/index.html','admin/index.html','app.html',
    'sign-in/index.html','signup.html','create-account/index.html','forgot-password/index.html']) {
    const html=read(page);
    assert.ok(html.includes('<script src="/theme.js"></script>') && html.indexOf('/theme.js')<html.indexOf('/style.css'),page);
    assert.ok(html.indexOf('/theme.css')>html.indexOf('/mushavo.css'),page);
  }
  assert.doesNotMatch(read('index.html'),/\/theme\.(?:css|js)/);
  for(const file of ['workspace-frame.js','staff.js'])assert.match(read(file),/mushavoTheme\?\.control/);
  assert.match(read('theme.css'),/@media screen/);
  assert.doesNotMatch(theme,/localStorage|fetch\(|access_token|refresh_token/);
  const a=browser({dark:true});
  await tick();
  assert.equal(a.root.theme,'dark');
  assert.match(a.control(),/value="device" selected>Device default/);
  a.follow(false);
  assert.equal(a.root.theme,'light');
  a.choose('dark');
  a.follow(false);
  assert.equal(a.root.theme,'dark');
  assert.match(a.control(),/value="dark" selected>Dark/);
  await tick();
  assert.deepEqual([...a.store],[['choice','dark']]);
  const reopened=browser({store:a.store});
  await tick();
  assert.equal(reopened.root.theme,'dark');
  assert.equal(reopened.picker.value,'dark');
  const slow=browser({store:a.store,slow:true});
  await tick();
  slow.choose('light');
  slow.finish();
  slow.follow(true);
  assert.equal(slow.root.theme,'light','Slow restore or device changes overwrote an explicit choice');
  slow.choose('device');
  assert.equal(slow.root.theme,'dark');
  slow.choose('invalid');
  assert.equal(slow.root.appearance,'device');
  const restricted=browser({restricted:true});
  restricted.choose('dark');
  await tick();
  assert.equal(restricted.root.theme,'dark');
  console.log('Appearance modes, device changes, persistence, stale reads, restricted storage and application shells passed.');
}
check().catch(e=>{console.error(e);process.exitCode=1;});

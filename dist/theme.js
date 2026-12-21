'use strict';

// A display preference belongs to this browser or installation, including the
// sign-in screen. It never needs an account id, a network call or a session.
(() => {
  const root=document.documentElement;
  if (!root?.dataset) return;
  const choices={device:'Device default',light:'Light',dark:'Dark'};
  const key='mb.appearance';
  const system=window.matchMedia?.('(prefers-color-scheme: dark)');
  let selection='device', changed=false, channel;
  const valid=value=>typeof value==='string' && Object.hasOwn(choices,value);

  function apply(value) {
    if (!valid(value)) return;
    selection=value;
    const dark=value==='dark' || (value==='device' && !!system?.matches);
    root.dataset.theme=dark?'dark':'light';
    root.dataset.appearance=value;
    const meta=document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content=dark?'#0b171f':'#00806B';
    for (const picker of document.querySelectorAll('[data-theme-picker]')) picker.value=value;
    // Paint subsequent routes synchronously even while the durable store opens.
    try { sessionStorage.setItem(key,value); } catch {}
  }
  try { const last=sessionStorage.getItem(key); if (valid(last)) selection=last; } catch {}
  apply(selection);
  const follow=()=>{ if (selection==='device') apply('device'); };
  if (system?.addEventListener) system.addEventListener('change',follow);
  else system?.addListener?.(follow);

  // Keep only one enum in IndexedDB. Storage restrictions must never prevent
  // sign-in or interrupt an open form. A newer manual choice wins a slow read.
  const storage=new Promise(resolve=>{
    try {
      const request=indexedDB.open('mushavo-appearance',1);
      request.onupgradeneeded=()=>request.result.createObjectStore('display');
      request.onerror=request.onblocked=()=>resolve(null);
      request.onsuccess=()=>resolve(request.result);
    } catch { resolve(null); }
  });
  storage.then(db=>{
    if (!db) return;
    const read=db.transaction('display').objectStore('display').get('choice');
    read.onsuccess=()=>{ if (!changed && valid(read.result)) apply(read.result); };
  }).catch(()=>{});
  try {
    channel=new BroadcastChannel(key);
    channel.onmessage=event=>{
      if (valid(event.data)) {changed=true;apply(event.data);}
    };
  } catch {}
  document.addEventListener('change',event=>{
    const picker=event.target;
    if (!picker?.matches?.('select[data-theme-picker]') || !valid(picker.value)) return;
    const value=picker.value;
    changed=true;
    apply(value);
    channel?.postMessage(value);
    storage.then(db=>{
      if (db) db.transaction('display','readwrite').objectStore('display').put(value,'choice');
    }).catch(()=>{});
  });

  function control() {
    const icon='<svg viewBox="0 0 24 24" aria-hidden="true" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="9"/><path fill="currentColor" stroke="none" d="M12 3a9 9 0 0 0 0 18Z"/></svg>';
    const options=Object.entries(choices).map(([value,text])=>
      '<option value="'+value+'"'+(selection===value?' selected':'')+'>'+text+'</option>').join('');
    return '<label class="mb-appearance"><span>'+icon+'Appearance</span><select data-theme-picker>'+options+'</select></label>';
  }
  window.mushavoTheme=Object.freeze({control});
  document.addEventListener('DOMContentLoaded',()=>{
    if (document.body.dataset.surface!=='auth' || document.body.classList.contains('android-pilot')) return;
    const app=document.getElementById('app');
    if (!app) return;
    // Signup and account callbacks can finish after the shell is ready.
    const mount=()=>{
      const auth=app.querySelector('.auth');
      if (auth && !auth.querySelector('[data-theme-picker]')) auth.insertAdjacentHTML('beforeend',control());
    };
    mount();
    new MutationObserver(mount).observe(app,{childList:true});
  },{once:true});
})();

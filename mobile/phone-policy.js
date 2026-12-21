'use strict';

// A workspace refresh replaces its content. Keep an outstanding decision
// separate from that content and bound to the account that requested it.
window.phonePolicy = (() => {
  let state;
  function dismiss(s) {
    if (!s) return;
    clearTimeout(s.timer);
    if (s.panel?.open) s.panel.close();
    s.panel?.remove();
    s.panel=null;
  }
  function clear() {
    dismiss(state);
    state=null;
  }
  function current(s) {
    return state===s && s.owner===session?.user?.id && s.owner===data?.userId &&
      session.appAccess?.customer===true && !session.appAccess.staff_mfa_required;
  }
  function isPair(value) {
    return [value?.terms_version,value?.privacy_version].every(version=>
      typeof version==='string' && /^\d{4}-\d\d-\d\d\.\d+$/.test(version));
  }
  function policyLink(url,name,version) {
    return '<a href="'+url+'"><span>'+name+'<small>Version '+safe(version)+'</small></span>'+
      '<svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 18 18 6M6 6h12v12"/></svg></a>';
  }
  function show(s,record) {
    if (!current(s)) return;
    if (!s.panel && (document.hidden || window.phoneLock?.blocked() || window.unsavedWork?.hasPending() ||
        document.querySelector('dialog[open], [data-staff-code-gate]'))) {
      s.timer=setTimeout(()=>show(s,record),500);
      return;
    }
    const panel=s.panel??=document.createElement('dialog');
    panel.id='policy-dialog';
    panel.setAttribute('data-policy-review','');
    panel.setAttribute('aria-labelledby','policy-title');
    panel.setAttribute('aria-describedby','policy-intro');
    panel.oncancel=event=>event.preventDefault();
    panel.onkeydown=event=>event.stopPropagation();
    // The shell handles sign-out, but must not re-enable a pending save.
    panel.onclick=event=>{
      if (!event.target.closest('[data-signout]')) event.stopPropagation();
    };
    panel.innerHTML='<h2 id="policy-title" tabindex="-1" autofocus>'+
      '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2 3.5 5.5V11c0 5.2 3.6 8.8 8.5 11 4.9-2.2 8.5-5.8 8.5-11V5.5Z"/><path d="m8.5 11.7 2.4 2.4 4.8-5"/></svg>'+
      'Review our policies</h2>'+
      '<p id="policy-intro">Please review the latest versions to continue using Mushavo Budget.</p>'+
      '<div class="mb-policy-links">'+policyLink('/terms','Terms of use',record.terms_version)+
      policyLink('/privacy','Privacy policy',record.privacy_version)+'</div>'+
      '<label><input type="checkbox" required data-policy-check><span>I accept the Terms of use and acknowledge the Privacy policy.</span></label>'+
      '<p role="alert"></p>'+
      '<button type="button" class="policy-primary" data-policy-accept disabled>Accept and continue</button>'+
      '<button type="button" data-signout>Sign out</button>';
    const box=panel.querySelector('input'),confirm=panel.querySelector('[data-policy-accept]');
    const exit=panel.querySelector('[data-signout]'),error=panel.querySelector('[role=alert]');
    box.onchange=()=>{confirm.disabled=box.disabled || !box.checked;};
    confirm.onclick=async()=>{
      if(!current(s)||!panel.open||box.disabled||!box.checked||confirm.disabled||window.phoneLock?.blocked())return;
      box.disabled=confirm.disabled=exit.disabled=true;
      panel.setAttribute('aria-busy','true');
      confirm.textContent='Saving…';
      error.textContent='';
      try {
        const result=await rpc('accept_policies',{p_terms:record.terms_version,p_privacy:record.privacy_version},
          {signal:AbortSignal.timeout(20000)});
        if (!current(s)) return;
        if (result?.user_id!==s.owner || result.terms_version!==record.terms_version ||
            result.privacy_version!==record.privacy_version || typeof result.accepted_at!=='string' ||
            !Number.isFinite(Date.parse(result.accepted_at))) throw Error();
        dismiss(s);
        notify('Agreement recorded.');
      } catch(e) {
        if (!current(s)) return;
        if (e.code==='22023') {
          box.checked=false;
          confirm.textContent='Checking versions…';
          await read(s);
          return;
        }
        error.textContent='Could not save your agreement. Check your connection and try again.';
        confirm.textContent='Accept and continue';
        box.disabled=confirm.disabled=exit.disabled=false;
        confirm.focus();
      } finally {
        panel.removeAttribute('aria-busy');
      }
    };
    if (!panel.open) {
      document.body.append(panel);
      panel.showModal();
    }
    panel.scrollTop=0;
    panel.querySelector('h2').focus({preventScroll:true});
  }
  async function read(s) {
    try {
      const record=await rpc('policy_acceptance_status',{},{priority:'low',signal:AbortSignal.timeout(15000)});
      if (!current(s)) return;
      if (record?.user_id!==s.owner || !isPair(record)) throw Error();
      if (record.accepted_at===null) show(s,record);
      else if (typeof record.accepted_at==='string' && Number.isFinite(Date.parse(record.accepted_at))) dismiss(s);
      else throw Error();
    } catch {
      if (!current(s)) return;
      // A failed background read cannot establish that a review is required.
      // A known replacement during confirmation, however, needs a fresh pair.
      if (!s.panel) return clear();
      const panel=s.panel,retry=panel.querySelector('[data-policy-accept]');
      panel.querySelector('[role=alert]').textContent='The policies changed. Reconnect to load the latest versions.';
      panel.querySelector('[data-signout]').disabled=false;
      retry.textContent='Check again';
      retry.disabled=false;
      retry.onclick=()=>{
        if (!current(s) || retry.disabled) return;
        retry.disabled=true;
        void read(s);
      };
    }
  }
  function mount(host) {
    if(!host || !session?.user?.id || session.user.id!==data?.userId ||
        !session.appAccess?.customer || session.appAccess.staff_mfa_required) return;
    if(state?.owner!==session.user.id){
      clear();
      state={owner:session.user.id};
      void read(state);
    }
  }
  return Object.freeze({mount,clear});
})();

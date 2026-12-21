'use strict';

// The signed-in service supplies the current pair. Never treat a page view,
// a sign-in or a previous agreement as acceptance of a replacement version.
window.phonePolicy = (() => {
  let state;
  function clear() {
    state?.panel?.remove();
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
  function show(s,record) {
    const panel=s.panel=document.createElement('section');
    panel.className='mb-policy';
    panel.setAttribute('aria-label','Review your agreement');
    panel.innerHTML='<div class="mb-policy-row"><strong>Review the Terms of use and Privacy policy</strong></div>'+
      '<div class="mb-policy-links"><a href="/terms">Terms of use · '+safe(record.terms_version)+'</a>'+
      '<a href="/privacy">Privacy policy · '+safe(record.privacy_version)+'</a></div>'+
      '<label><input type="checkbox" required data-policy-check><span>I accept the Terms of use and acknowledge the Privacy policy. My notification and marketing choices stay the same.</span></label>'+
      '<div class="mb-policy-actions"><button type="button" data-policy-accept disabled>Confirm agreement</button>'+
      '<button type="button" data-policy-later>Later</button></div><p role="alert"></p>';
    const box=panel.querySelector('input'),confirm=panel.querySelector('[data-policy-accept]');
    const later=panel.querySelector('[data-policy-later]'),error=panel.querySelector('[role=alert]');
    box.onchange=()=>{confirm.disabled=!box.checked;};
    later.onclick=()=>{panel.remove();s.panel=null;};
    confirm.onclick=async()=>{
      if(!current(s)||!panel.isConnected||!box.checked||confirm.disabled)return;
      box.disabled=confirm.disabled=later.disabled=true;
      error.textContent='';
      try {
        const result=await rpc('accept_policies',{p_terms:record.terms_version,p_privacy:record.privacy_version});
        if (!current(s)) return;
        if (result?.user_id!==s.owner || result.terms_version!==record.terms_version ||
            result.privacy_version!==record.privacy_version || !Number.isFinite(Date.parse(result.accepted_at))) throw Error();
        panel.remove();s.panel=null;
        notify('Agreement recorded.');
      } catch(e) {
        if (!current(s)) return;
        if (e.code==='22023') {
          const host=panel.parentNode;
          clear();
          notify('The policies changed. Review the latest versions.');
          mount(host);
        } else {
          error.textContent='Could not confirm your agreement. Check your connection and try again.';
          box.disabled=confirm.disabled=later.disabled=false;
        }
      }
    };
    if (s.host?.isConnected) s.host.prepend(panel);
  }
  async function read(s) {
    try {
      const record=await rpc('policy_acceptance_status',{},{priority:'low'});
      if (!current(s)) return;
      if(record?.user_id!==s.owner || !isPair(record)) {clear();return;}
      if(record.accepted_at===null) show(s,record);
    } catch {
      // A failed background read must never prevent workspace access.
      if(current(s))clear();
    }
  }
  function mount(host) {
    if(!host || !session?.user?.id || session.user.id!==data?.userId ||
        !session.appAccess?.customer || session.appAccess.staff_mfa_required) return;
    if(state?.owner!==session.user.id){
      clear();
      state={owner:session.user.id,host};
      void read(state);
    } else {
      state.host=host;
      if(state.panel && state.panel.parentNode!==host)host.prepend(state.panel);
    }
  }
  return Object.freeze({mount,clear});
})();

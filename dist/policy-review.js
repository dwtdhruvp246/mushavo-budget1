'use strict';

// Shared by the two notices and the signed-in workspace and staff shells.
// Only an explicit, authenticated confirmation can create a server record.
globalThis.policyReview = (() => {
  const pair=document.querySelector('meta[name="policy-versions"]').content;
  const [terms,privacy]=pair.split(' ');
  const owner=session?.user?.id;
  const panel=document.createElement('section');
  panel.id='policy-review';
  panel.className='mb-policy';
  panel.setAttribute('aria-label','Policy review');
  panel.hidden=true;
  let onNotice=false, started=false, generation=0, saving=false;
  const links='<div class="mb-policy-links"><a href="/terms" target="_blank" rel="noopener">Terms of use · '+safe(terms)+'</a>'+
    '<a href="/privacy" target="_blank" rel="noopener">Privacy policy · '+safe(privacy)+'</a></div>';
  const later='<button type="button" data-policy-later>Later</button>';
  const signIn='<a href="/sign-in/?next=policies">Sign in to review your agreement</a>';

  function current() {
    if (!owner || owner!==session?.user?.id) return false;
    try {return JSON.parse(localStorage.getItem('mb.session'))?.user?.id===owner;}
    catch {return false;}
  }
  function show(html='') {
    panel.innerHTML=html;
    panel.hidden=!html;
    panel.toggleAttribute('data-policy-review',!!html && !panel.querySelector('[data-policy-receipt]'));
  }
  function changedAccount() {
    generation++;
    show(onNotice?'<p>Your sign-in changed. <a href="'+(loc()==='/privacy'?'/privacy':'/terms')+'">Reload to continue</a>.</p>':'');
  }
  function verified(result) {
    return result?.user_id===owner && result.terms_version===terms && result.privacy_version===privacy &&
      (result.accepted_at===null || (typeof result.accepted_at==='string' && Number.isFinite(Date.parse(result.accepted_at))));
  }
  function receipt(result) {
    if (!onNotice) return show();
    const date=new Date(result.accepted_at);
    const stamp=date.toLocaleString(undefined,{dateStyle:'medium',timeStyle:'long'});
    show('<div data-policy-receipt role="status"><strong>Agreement recorded</strong><p>Terms '+safe(terms)+
      ' accepted and Privacy '+safe(privacy)+' acknowledged on <time datetime="'+date.toISOString()+'">'+safe(stamp)+
      '</time>.</p></div>');
  }
  function prompt() {
    show('<div class="mb-policy-row"><div><strong>Review our updated Terms and Privacy policy</strong>'+
      '<p>Changes cover privacy rights, shared exports, App Lock and Zimbabwean refund rules.</p></div>'+
      '<div class="mb-policy-actions"><button type="button" data-policy-open>Review changes</button>'+(onNotice?'':later)+'</div></div>');
  }
  function expand() {
    show('<h2 tabindex="-1">Review your agreement</h2><p>Review your privacy rights, how we process data outside Zimbabwe, who can export Family payments and when you can cancel a subscription.</p>'+
      links+'<p>Both documents open in a new tab. Your notification and marketing choices stay the same.</p>'+
      '<label><input type="checkbox" required data-policy-check><span>I accept the Terms of use and acknowledge the Privacy policy shown above.</span></label>'+
      '<div class="mb-policy-actions"><button type="button" data-policy-accept disabled>Confirm agreement</button>'+later+'</div>'+
      '<p role="alert"></p>');
  }
  async function read() {
    const request=++generation;
    if (!owner) return show(onNotice?signIn:'');
    if (!current()) return changedAccount();
    try {
      const state=await rpc('policy_acceptance_status',{},{priority:'low'});
      if (generation!==request) return;
      if (!current()) return changedAccount();
      if (!verified(state) || (onNotice && (policyContent.versions.terms!==terms || policyContent.versions.privacy!==privacy))) {
        return show('<p>Refresh this page to check the latest policy versions.</p>');
      }
      if (state.accepted_at) return receipt(state);
      if (onNotice && location.hash==='#policy-review') expand();
      else prompt();
    } catch {
      if (generation!==request) return;
      if (!current()) return changedAccount();
      show('<div class="mb-policy-row"><p>We couldn’t check your agreement. Verify your sign-in and try again.</p>'+
        '<div class="mb-policy-actions"><button type="button" data-policy-retry>Try again</button>'+later+'</div></div>');
    }
  }
  async function confirm() {
    const box=panel.querySelector('[data-policy-check]');
    if (saving || !box?.checked || !panel.isConnected || panel.hidden) return;
    if (!current()) return changedAccount();
    saving=true;
    const request=++generation;
    const controls=panel.querySelectorAll('button,input');
    for (const el of controls) el.disabled=true;
    const error=panel.querySelector('[role=alert]');
    error.textContent='';
    panel.setAttribute('aria-busy','true');
    try {
      const result=await rpc('accept_policies',{p_terms:terms,p_privacy:privacy});
      if (request!==generation) return;
      if (!current()) return changedAccount();
      if (!verified(result) || !result.accepted_at) throw Error();
      receipt(result);
      if (!onNotice) notify('Agreement recorded. You can check it on either policy page.');
    } catch (e) {
      if (request!==generation) return;
      if (!current()) return changedAccount();
      if (e.code==='22023') return show('<p>These policies have changed. Refresh and review the latest versions.</p>');
      error.textContent='We couldn’t confirm your agreement. Check your connection and try again.';
    } finally {
      panel.removeAttribute('aria-busy');
      saving=false;
      for (const el of controls) el.disabled=false;
    }
  }

  panel.addEventListener('change',event=>{
    if (event.target.matches('[data-policy-check]')) panel.querySelector('[data-policy-accept]').disabled=saving || !event.target.checked;
  });
  panel.addEventListener('click',event=>{
    const button=event.target.closest('button');
    if (!button || saving || button.disabled) return;
    if (!current()) return changedAccount();
    if (button.hasAttribute('data-policy-open')) {
      expand();
      panel.querySelector('h2').focus({preventScroll:true});
    } else if (button.hasAttribute('data-policy-later')) {
      if (onNotice) prompt();
      else show();
    } else if (button.hasAttribute('data-policy-retry')) {
      button.disabled=true;
      void read();
    } else if (button.hasAttribute('data-policy-accept')) void confirm();
  });
  window.addEventListener('storage',event=>{
    if (owner && (event.key===null || event.key==='mb.session') && !current()) changedAccount();
  });
  window.addEventListener('pageshow',event=>{
    if (event.persisted && started && !saving) {show();void read();}
  });
  return {mount(host,notice=false) {
    if (!host) return;
    onNotice=notice;
    if (panel.parentNode!==host) host.prepend(panel);
    if (!started) {started=true;void read();}
  }};
})();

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
    globalThis.reminderPrompt?.reset();
  }
  function eligible(owner) {
    const access=session?.appAccess;
    if (!owner || owner!==session?.user?.id || !access || access.staff_mfa_required) return false;
    if (typeof adminPage==='function') return owner===adminData?.userId &&
      !!access.staff_role && access.staff_role===adminData.role;
    return access.customer===true && (owner===data?.userId ||
      (session.accountType==='business' && !!document.querySelector('[data-entry-body]') &&
        globalThis.mushavoAccounts?.isCurrent(owner)));
  }
  function current(s) {
    return state===s && eligible(s.owner);
  }
  function isPair(value) {
    return [value?.terms_version,value?.privacy_version].every(version=>
      typeof version==='string' && /^\d{4}-\d\d-\d\d\.\d+$/.test(version));
  }
  // This summary belongs to a specific pair. In particular, an installed
  // Android build may receive a different pair from the server in the future.
  function summary(terms,privacy) {
    if (terms!=='2026-12-24.1' || privacy!=='2026-12-26.1') return '';
    return '<section data-policy-summary aria-labelledby="policy-changes"><h3 id="policy-changes">What changed</h3><ul>'+
      '<li>After you acknowledge the Privacy policy, we keep the dates of your account’s active days for 30 calendar days, using Zimbabwe time.</li>'+
      '<li>Only Super Admins see the totals for the last 7 and 30 days to help with enquiries and understand usage.</li>'+
      '<li>These counts exclude individual actions, workspace contents and time spent. The Terms of use are unchanged.</li>'+
      '</ul></section>';
  }
  // Allow cancellation before the deadline without requiring policy acceptance
  // or opening a workspace. The server remains authoritative for each request.
  function canManage() {
    return session?.appAccess?.customer===true && !session.appAccess.staff_mfa_required;
  }
  function pendingMarkup() {
    return canManage()?'<div data-policy-deletions>'+
      '<button type="button" data-policy-requests aria-expanded="false" aria-controls="policy-pending">Manage pending deletion</button>'+
      '<div id="policy-pending" hidden><p role="status" data-policy-result tabindex="-1"></p><div data-policy-list></div></div></div>':'';
  }
  function pendingControls(panel,active) {
    const host=panel.querySelector('[data-policy-deletions]');
    if (!host) return;
    const toggle=host.querySelector('[data-policy-requests]'),body=host.querySelector('#policy-pending');
    const result=host.querySelector('[data-policy-result]'),list=host.querySelector('[data-policy-list]');
    const box=panel.querySelector('[data-policy-check]'),submit=panel.querySelector('[data-policy-accept]');
    const valid=()=>panel.open && panel.contains(host) && active() && canManage();
    const stamp=value=>safe(new Date(value).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'long'}));
    let rows=[],busy=false,selected=null;
    function message(text) {
      result.textContent=text;
      result.focus();
    }
    function render() {
      list.innerHTML=rows.map((row,i)=>{
        const title=row.kind==='account'?'Account deletion':'Workspace deletion · <bdi>'+safe(row.workspace_name||'Unnamed workspace')+'</bdi>';
        const when=row.status==='Scheduled'?'Cancel before ':'Verification expires ';
        return '<article data-policy-index="'+i+'"><strong>'+title+'</strong>'+
          '<small>'+when+stamp(row.due_at)+'</small>'+
          (row===selected?'<button type="button" data-policy-confirm-cancel>Yes, cancel request</button>'+
            '<button type="button" data-policy-keep>Keep request</button>':
            '<button type="button" data-policy-cancel>Cancel request</button>')+'</article>';
      }).join('');
    }
    host.onclick=async event=>{
      event.stopPropagation();
      const button=event.target.closest('button');
      if (!valid() || !button || button.disabled || busy || panel.hasAttribute('aria-busy')) return;
      const card=button.closest('[data-policy-index]'),row=card && rows[Number(card.dataset.policyIndex)];
      if (button===toggle && !body.hidden) {
        body.hidden=true;
        toggle.setAttribute('aria-expanded','false');
        list.replaceChildren();
        rows=[];
        selected=null;
        return;
      }
      if (box && submit && !box.disabled) {
        box.checked=false;
        submit.disabled=true;
      }
      if (row && (button.hasAttribute('data-policy-cancel') || button.hasAttribute('data-policy-keep'))) {
        selected=button.hasAttribute('data-policy-cancel')?row:null;
        render();
        message(selected?'Cancel this deletion request?':'Request unchanged.');
        return;
      }
      if (button!==toggle && (!row || selected!==row || !button.hasAttribute('data-policy-confirm-cancel'))) return;
      busy=toggle.disabled=true;
      const restore=box && !box.disabled;
      if (restore) box.disabled=true;
      body.hidden=false;
      toggle.setAttribute('aria-expanded','true');
      list.replaceChildren();
      selected=null;
      try {
        if (button===toggle) {
          message('Checking requests…');
          const info=await rpc('closure_centre',{},{signal:AbortSignal.timeout(15000)});
          if (!valid()) return;
          if (!Array.isArray(info?.requests)) throw Error();
          rows=info.requests.filter(r=>r?.can_cancel===true && !r.incoming &&
            ['account','workspace'].includes(r.kind) && ['Pending verification','Scheduled'].includes(r.status) &&
            typeof r.id==='string' && r.id && Number.isFinite(Date.parse(r.due_at)));
          render();
          message(rows.length?'You can cancel below without accepting the policies.':'No deletion requests are available to cancel.');
        } else {
          message('Cancelling request…');
          const reply=await rpc('closure_command',{p_action:'cancel',p_id:row.id},{signal:AbortSignal.timeout(20000)});
          if (!valid()) return;
          if (reply?.id!==row.id || reply.status!=='Cancelled') throw Error();
          rows=rows.filter(r=>r!==row);
          render();
          message('Deletion request cancelled.');
        }
      } catch {
        if (!valid()) return;
        rows=[];
        body.hidden=false;
        message('Could not confirm the request status. Close and reopen this list to check again before the deadline.');
      } finally {
        busy=toggle.disabled=false;
        if (restore) box.disabled=false;
      }
    };
  }
  function policyLink(url,name,version) {
    return '<a href="'+url+'"><span>'+name+'<small>Version '+safe(version)+'</small></span>'+
      '<svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 18 18 6M6 6h12v12"/></svg></a>';
  }
  function show(s,record) {
    if (!current(s)) return;
    clearTimeout(s.timer);
    if (document.hidden || window.phoneLock?.blocked() || (!s.panel &&
        (window.unsavedWork?.hasPending() || document.querySelector('dialog[open], [data-staff-code-gate]')))) {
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
    const exit='<button type="button" data-signout>Sign out</button>';
    if (!record) {
      // A failed status check supplies neither a receipt nor a verified pair.
      panel.innerHTML='<h2 id="policy-title" tabindex="-1" autofocus>Check your agreement</h2>'+
        '<p id="policy-intro">We couldn’t check your agreement. Check your connection and try again to continue.</p>'+
        '<div class="mb-policy-links"><a href="/terms">Terms of use</a><a href="/privacy">Privacy policy</a></div>'+
        pendingMarkup()+'<p role="alert"></p>'+
        '<button type="button" class="policy-primary" data-policy-retry>Try again</button>'+exit;
      const retry=panel.querySelector('[data-policy-retry]');
      retry.onclick=()=>{
        if (!current(s) || !panel.open || retry.disabled || window.phoneLock?.blocked()) return;
        retry.disabled=true;
        retry.textContent='Checking…';
        void read(s);
      };
    } else review(s,panel,record,exit);
    pendingControls(panel,()=>current(s) && !window.phoneLock?.blocked());
    if (!panel.open) {
      document.body.append(panel);
      panel.showModal();
    }
    panel.scrollTop=0;
    panel.querySelector('h2').focus({preventScroll:true});
  }
  function review(s,panel,record,signout) {
    panel.innerHTML='<h2 id="policy-title" tabindex="-1" autofocus>'+
      '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2 3.5 5.5V11c0 5.2 3.6 8.8 8.5 11 4.9-2.2 8.5-5.8 8.5-11V5.5Z"/><path d="m8.5 11.7 2.4 2.4 4.8-5"/></svg>'+
      'Review our policies</h2>'+
      '<p id="policy-intro">Please review the latest versions to continue using Mushavo Budget.</p>'+
      summary(record.terms_version,record.privacy_version)+
      '<div class="mb-policy-links">'+policyLink('/terms','Terms of use',record.terms_version)+
      policyLink('/privacy','Privacy policy',record.privacy_version)+'</div>'+
      pendingMarkup()+
      '<label><input type="checkbox" required data-policy-check><span>I accept the Terms of use and acknowledge the Privacy policy.</span></label>'+
      '<p role="alert"></p>'+
      '<button type="button" class="policy-primary" data-policy-accept disabled>Accept and continue</button>'+signout;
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
        globalThis.workspacePolicyAccepted?.(s.owner);
        globalThis.reminderPrompt?.policyReady(s.owner);
        s.accepted=true;
        for(const callback of s.callbacks.splice(0))callback(s.owner);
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
  }
  async function read(s) {
    try {
      const record=await rpc('policy_acceptance_status',{},{priority:'low',signal:AbortSignal.timeout(15000)});
      if (!current(s)) return;
      if (record?.user_id!==s.owner || !isPair(record)) throw Error();
      if (record.accepted_at===null) show(s,record);
      else if (typeof record.accepted_at==='string' && Number.isFinite(Date.parse(record.accepted_at))) {
        dismiss(s);
        globalThis.reminderPrompt?.policyReady(s.owner);
        s.accepted=true;
        for(const callback of s.callbacks.splice(0))callback(s.owner);
      }
      else throw Error();
    } catch {
      if (!current(s)) return;
      show(s,null);
    }
  }
  function mount(host,_staff,callback) {
    if(!host || !eligible(session?.user?.id)) return;
    if(state?.owner!==session.user.id){
      clear();
      state={owner:session.user.id,callbacks:[],accepted:false};
      void read(state);
    }
    if(typeof callback==='function'){
      if(state.accepted)callback(state.owner);
      else state.callbacks.push(callback);
    }
  }
  return Object.freeze({mount,clear});
})();

globalThis.policyReview=window.phonePolicy;

'use strict';

// The public documents always remain readable. A signed-in workspace with
// no receipt for the displayed pair requires an explicit decision.
globalThis.policyReview = (() => {
  const [terms,privacy]=document.querySelector('meta[name="policy-versions"]').content.split(' ');
  const owner=session?.user?.id;
  const panel=document.createElement('section');
  panel.id='policy-review';
  panel.setAttribute('aria-label','Policy review');
  panel.hidden=true;
  const dialog=document.createElement('dialog');
  dialog.id='policy-dialog';
  dialog.setAttribute('data-policy-review','');
  dialog.setAttribute('aria-labelledby','policy-title');
  dialog.setAttribute('aria-describedby','policy-intro');
  let onNotice=false,started=false,generation=0,saving=false,timer,afterReview;
  const signIn='<a href="/sign-in/?next=policies">Sign in to review your agreement</a>';
  const exit='<button type="button" data-signout>Sign out</button>';
  const close='<button type="button" data-policy-return>Back to document</button>';

  function current() {
    if (!owner || owner!==session?.user?.id) return false;
    if(globalThis.mushavoAccounts)return globalThis.mushavoAccounts.isCurrent(owner);
    try {return JSON.parse(localStorage.getItem('mb.session'))?.user?.id===owner;}
    catch {return false;}
  }
  function verified(result) {
    return result?.user_id===owner && result.terms_version===terms && result.privacy_version===privacy &&
      (result.accepted_at===null || (typeof result.accepted_at==='string' && Number.isFinite(Date.parse(result.accepted_at))));
  }
  function status(html='') {
    panel.innerHTML=html;
    panel.hidden=!html;
  }
  function dismiss() {
    clearTimeout(timer);
    if (dialog.open) dialog.close();
    dialog.remove();
    dialog.replaceChildren();
  }
  function changedAccount() {
    globalThis.reminderPrompt?.reset();
    generation++;
    dismiss();
    if (onNotice) status('<p>Your sign-in changed. <a href="'+(loc()==='/privacy'?'/privacy':'/terms')+'">Reload to continue</a>.</p>');
  }
  function receipt(result) {
    dismiss();
    if (!onNotice) {
      globalThis.reminderPrompt?.policyReady(owner);
      const ready=afterReview;
      afterReview=undefined;
      ready?.(owner);
      return;
    }
    const date=new Date(result.accepted_at);
    const stamp=date.toLocaleString(undefined,{dateStyle:'medium',timeStyle:'long'});
    status('<div data-policy-receipt role="status"><strong>Agreement recorded</strong><p>Terms '+safe(terms)+
      ' accepted and Privacy '+safe(privacy)+' acknowledged on <time datetime="'+date.toISOString()+'">'+safe(stamp)+
      '</time>.</p></div>');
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
    return '<a href="'+url+'" target="_blank" rel="noopener"><span>'+name+'<small>Version '+safe(version)+'</small></span>'+
      '<svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 18 18 6M6 6h12v12"/></svg></a>';
  }
  function present(html) {
    clearTimeout(timer);
    if (!current()) return changedAccount();
    if (!onNotice && session.appAccess?.staff_mfa_required) {
      dismiss();
      started=false;
      return;
    }
    // Let a transaction in progress finish before taking focus. Never insert
    // this prompt into a page that is replaced during workspace navigation.
    if (!dialog.open && (document.hidden || document.querySelector('dialog[open], [data-staff-code-gate]') ||
        globalThis.unsavedWork?.hasPending())) {
      timer=setTimeout(()=>present(html),500);
      return;
    }
    dialog.innerHTML=html;
    pendingControls(dialog,current);
    if (!dialog.open) {
      document.body.append(dialog);
      dialog.showModal();
    }
    dialog.scrollTop=0;
    dialog.querySelector('h2').focus({preventScroll:true});
  }
  function review() {
    present('<h2 id="policy-title" tabindex="-1" autofocus>'+
      '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2 3.5 5.5V11c0 5.2 3.6 8.8 8.5 11 4.9-2.2 8.5-5.8 8.5-11V5.5Z"/><path d="m8.5 11.7 2.4 2.4 4.8-5"/></svg>'+
      'Review our policies</h2>'+
      '<p id="policy-intro">Please review the latest versions to continue using Mushavo Budget.</p>'+
      summary(terms,privacy)+
      '<div class="mb-policy-links">'+policyLink('/terms','Terms of use',terms)+policyLink('/privacy','Privacy policy',privacy)+'</div>'+
      pendingMarkup()+
      '<label><input type="checkbox" required data-policy-check><span>I accept the Terms of use and acknowledge the Privacy policy.</span></label>'+
      '<p role="alert"></p>'+
      '<button type="button" class="policy-primary" data-policy-accept disabled>Accept and continue</button>'+
      (onNotice?close:exit));
  }
  function documentLinks() {
    return '<div class="mb-policy-links"><a href="/terms" target="_blank" rel="noopener">Terms of use</a>'+
      '<a href="/privacy" target="_blank" rel="noopener">Privacy policy</a></div>';
  }
  function unavailable() {
    // A failed read establishes neither a prior receipt nor the versions to
    // accept. Keep the public documents readable and never invent a pair.
    if (onNotice) return status('<p role="status">We couldn’t check your agreement. '+
      '<button type="button" data-policy-retry>Try again</button></p>');
    present('<h2 id="policy-title" tabindex="-1" autofocus>Check your agreement</h2>'+
      '<p id="policy-intro">We couldn’t check your agreement. Check your connection and try again to continue.</p>'+
      documentLinks()+pendingMarkup()+
      '<button type="button" class="policy-primary" data-policy-retry>Try again</button>'+exit);
  }
  function outdated() {
    if (onNotice) {
      dismiss();
      status('<p>These policies have changed. <button type="button" data-policy-refresh>Refresh to review</button></p>');
      return;
    }
    present('<h2 id="policy-title" tabindex="-1" autofocus>Policies updated</h2>'+
      '<p id="policy-intro">Refresh to see the latest versions before you accept.</p>'+
      documentLinks()+pendingMarkup()+
      '<button type="button" class="primary" data-policy-refresh>Refresh to review</button>'+exit);
  }
  async function read() {
    const request=++generation;
    clearTimeout(timer);
    if (!owner) return status(onNotice?signIn:'');
    if (!current()) return changedAccount();
    try {
      const state=await rpc('policy_acceptance_status',{},{priority:'low',signal:AbortSignal.timeout(15000)});
      if (generation!==request) return;
      if (!current()) return changedAccount();
      if (!verified(state)) {
        if (state?.user_id===owner && typeof state.terms_version==='string' && typeof state.privacy_version==='string' &&
            (state.terms_version!==terms || state.privacy_version!==privacy)) return outdated();
        throw Error();
      }
      if (onNotice && (policyContent.versions.terms!==terms || policyContent.versions.privacy!==privacy)) return outdated();
      if (state.accepted_at) return receipt(state);
      if (onNotice) {
        status('<button type="button" class="primary" data-policy-open>Review agreement</button>');
        if (location.hash!=='#policy-review' || dialog.open) return;
      }
      if (!dialog.open || dialog.querySelector('[data-policy-retry]')) review();
    } catch {
      if (generation!==request) return;
      if (!current()) return changedAccount();
      if (dialog.open && !dialog.querySelector('[data-policy-retry]')) return;
      unavailable();
    }
  }
  async function confirm() {
    const box=dialog.querySelector('[data-policy-check]');
    if (saving || !box?.checked || box.disabled || !dialog.open) return;
    if (!current()) return changedAccount();
    saving=true;
    const request=++generation;
    const controls=dialog.querySelectorAll('button,input');
    for (const el of controls) el.disabled=true;
    const button=dialog.querySelector('[data-policy-accept]');
    button.textContent='Saving…';
    const error=dialog.querySelector('[role=alert]');
    error.textContent='';
    dialog.setAttribute('aria-busy','true');
    try {
      const result=await rpc('accept_policies',{p_terms:terms,p_privacy:privacy},{signal:AbortSignal.timeout(20000)});
      if (request!==generation) return;
      if (!current()) return changedAccount();
      if (!verified(result) || !result.accepted_at) throw Error();
      receipt(result);
      if (!onNotice) {
        notify('Agreement recorded. You can check it on either policy page.');
        globalThis.workspacePolicyAccepted?.(owner);
      }
    } catch (e) {
      if (request!==generation) return;
      if (!current()) return changedAccount();
      if (e.code==='22023') return outdated();
      error.textContent='Could not save your agreement. Check your connection and try again.';
    } finally {
      dialog.removeAttribute('aria-busy');
      saving=false;
      button.textContent='Accept and continue';
      for (const el of controls) el.disabled=false;
      if (button.isConnected) button.focus();
    }
  }
  dialog.addEventListener('cancel',event=>{
    event.preventDefault();
    if (onNotice && !saving) dismiss();
  });
  dialog.addEventListener('keydown',event=>event.stopPropagation());
  dialog.addEventListener('change',event=>{
    if (event.target.matches('[data-policy-check]')) dialog.querySelector('[data-policy-accept]').disabled=saving || !event.target.checked;
  });
  function handle(event) {
    const button=event.target.closest('button');
    // Isolate review controls from the shell's delegated button handlers.
    if (!button?.hasAttribute('data-signout')) event.stopPropagation();
    if (!button || button.disabled || saving) return;
    if (!current()) {
      event.stopPropagation();
      return changedAccount();
    }
    if (button.hasAttribute('data-policy-open')) review();
    else if (onNotice && button.hasAttribute('data-policy-return')) dismiss();
    else if (button.hasAttribute('data-policy-refresh')) location.reload();
    else if (button.hasAttribute('data-policy-retry')) {
      button.disabled=true;
      button.textContent='Checking…';
      void read();
    } else if (button.hasAttribute('data-policy-accept')) void confirm();
    else if (button.hasAttribute('data-signout')) {
      // The normal signed-in shell owns logout. Reject any concurrent save.
      saving=true;
      generation++;
      for (const el of dialog.querySelectorAll('input,button')) el.disabled=true;
    }
  }
  panel.addEventListener('click',handle);
  dialog.addEventListener('click',handle);
  window.addEventListener('storage',event=>{
    if (owner && (event.key===null || event.key==='mb.session' || globalThis.mushavoAccounts?.handles(event.key)) && !current()) changedAccount();
  });
  window.addEventListener('pageshow',event=>{
    if (event.persisted && started && !saving) {dismiss();void read();}
  });
  // A document opened in another tab can record the same pair.
  document.addEventListener('visibilitychange',()=>{
    if (!document.hidden && dialog.open && !saving &&
        !dialog.querySelector('[data-policy-requests][aria-expanded="true"]')) void read();
  });
  return {mount(host,notice=false,ready) {
    if (!host) return;
    // The server declines agreement reads and writes until staff MFA is
    // complete. Leave the verification route accessible, as on Android.
    if (!notice && session?.appAccess?.staff_mfa_required) return;
    onNotice=notice;
    if (onNotice && panel.parentNode!==host) host.prepend(panel);
    if (!started) {afterReview=ready;started=true;void read();}
  }};
})();

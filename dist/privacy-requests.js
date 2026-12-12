'use strict';

(() => {
  let preview;
  let requestId;
  let generation=0;

  function clearPreview(accountChanged) {
    generation++;
    preview=null;
    requestId=null;
    const host=document.querySelector('[data-account-deletion]');
    if (host) host.innerHTML=accountChanged
      ? '<p>Your sign-in changed. <a class="pub-link" href="/privacy#requests">Reopen the privacy page</a> to continue.</p>'
      : '<button type="button" class="dark" data-privacy-action="open">Review account deletion</button><p role="status" data-privacy-feedback></p>';
  }
  window.addEventListener('pagehide',()=>clearPreview(false));
  window.addEventListener('storage',event=>{
    if (event.key===null || event.key==='mb.session') {
      let account;
      try { account=JSON.parse(event.newValue)?.user?.id; } catch {}
      if (account!==session?.user?.id) clearPreview(true);
    }
  });

  function workspaceList(workspaces, owned) {
    if (!workspaces.length) return '<p>None.</p>';
    return '<ul>'+workspaces.map(w=>{
      const counts=owned && w.kind!=='Personal'
        ? ` · ${w.members} other member${w.members===1?'':'s'} · ${w.invitations} pending invitation${w.invitations===1?'':'s'}` : '';
      return `<li><strong>${displayText(w.name)}</strong> · ${safe(w.kind)}${safe(counts)}</li>`;
    }).join('')+'</ul>';
  }

  function view(result) {
    const {scope,request}=result;
    const pending=request?.status==='Pending review';
    const explanation={
      'Pending review':'Your request is with the support team. You can keep using your account or cancel this request.',
      'Review closed':'Support closed this review. This status records the review only. Contact the team about the outcome or any remaining steps.',
      'Cancelled':'You cancelled this request. Your account and workspaces remain available.',
      'Needs confirmation':'Workspace access changed during review. Check the current list before making a fresh request.'
    };
    const status=request ? `<p><strong>Latest request · ${safe(request.status)}</strong></p>
      <p>${safe(explanation[request.status])}</p>` : '';
    const submit=form('account-deletion',`<label class="privacy-confirm"><input type="checkbox" name="impact" required> I have reviewed the affected workspaces and want to request deletion of my account.</label>
      ${field('Confirm your current password','password','password','autocomplete="current-password"')}`, 'Submit deletion request for review');
    return `<h3 tabindex="-1">Account deletion review</h3>${status}
      <h4>Workspaces you own</h4>${workspaceList(scope.owned,true)}
      <p>If the request is fulfilled, your Personal workspace and the Family or Business workspaces you own will close. Other members of those workspaces will lose access.</p>
      <h4>Other workspaces you belong to</h4>${scope.joined.length || !scope.restricted ? workspaceList(scope.joined,false) : ''}
      ${scope.restricted?'<p>Verify your email to see all shared workspaces before confirming this request.</p><p><a class="pub-link" href="/sign-in/?next=invitations">Verify email for shared workspaces</a>. Then return to account deletion review.</p>':''}
      <p>Your access to these workspaces will end. Their authorised members will keep shared account details, transactions, saved names and receipts.</p>
      ${!scope.restricted && scope.joined.some(workspace=>workspace.kind==='Family')
        ? '<p>When we verify an accepted Family invitation belongs to you, the proposed deletion process removes your email from that invitation. The owner keeps the invitation date and status. Saved names, notes or receipts may still identify you.</p>' : ''}
      <p>The team will check ownership and discuss how billing records, support history and backup copies are handled before fulfilling a request. Submitting this form starts a review.</p>
      ${pending ? `${request.stale?'<p role="status">The affected workspaces or their members changed. Cancel this request to confirm the updated list.</p>':''}
        <button type="button" data-privacy-action="cancel">Cancel this request</button>` : scope.restricted?'':submit}
      <button type="button" data-privacy-action="open">Refresh workspace list and status</button>
      <p role="status" data-privacy-feedback></p>`;
  }

  async function refresh(host) {
    const subject=session?.user?.id;
    const version=++generation;
    const result=await post(q('rpc/account_deletion_preview'),{});
    if (version!==generation || !host.isConnected || !subject || session?.user?.id!==subject) return;
    preview=result;
    requestId=crypto.randomUUID();
    host.innerHTML=view(result);
    host.querySelector('h3').focus();
  }

  document.addEventListener('click',async event=>{
    const button=event.target.closest('button[data-privacy-action]');
    if (!button || button.disabled) return;
    const host=button.closest('[data-account-deletion]');
    if (!host) return;
    const version=generation;
    const feedback=host.querySelector('[data-privacy-feedback]');
    button.disabled=true;
    const cancelling=button.dataset.privacyAction==='cancel';
    const finish=cancelling && globalThis.unsavedWork?.begin();
    try {
      feedback.textContent=cancelling?'Cancelling your request…':'Checking your workspaces…';
      if (cancelling) await post(q('rpc/cancel_account_deletion_request'),{p_id:preview.request.id});
      if (version===generation) await refresh(host);
    } catch (error) {
      feedback.textContent=error.message || 'The request could not be checked. Try again.';
    } finally {
      if (finish) finish();
      button.disabled=false;
    }
  });

  pageForms.set('account-deletion',async (_type,values,requestForm)=>{
    const subject=session?.user?.id, email=session?.user?.email;
    if (!subject || !email || !preview) throw Error('Sign in and review the affected workspaces again.');
    if (preview.scope.restricted) throw Error('Verify your email to review the full workspace list.');
    if (values.impact!=='on') throw Error('Review and confirm the affected workspaces.');
    const host=requestForm.closest('[data-account-deletion]');
    const {signature,review_session}=preview.scope, id=requestId;
    const version=generation;
    requestForm.elements.password.value='';
    let proof;
    try {
      proof=await api('/auth/v1/token?grant_type=password',{method:'POST',token:null,body:{email,password:values.password}},false);
      if (!proof.access_token || proof.user?.id!==subject || session?.user?.id!==subject || !requestForm.isConnected || version!==generation) {
        throw Error('Your account changed. Sign in and review the request again.');
      }
      await api(q('rpc/request_account_deletion'), {method:'POST',token:proof.access_token,
        body:{p_id:id,p_signature:signature,...(review_session?{p_review_session:review_session}:{})}},false);
    } finally {
      // Reauthentication uses a separate short-lived session. Keep the original
      // signed-in window and its assurance level, and revoke only the extra session.
      if (proof?.access_token) await api('/auth/v1/logout?scope=local',{method:'POST',token:proof.access_token},false).catch(()=>{});
    }
    if (version===generation) await refresh(host);
  });
})();

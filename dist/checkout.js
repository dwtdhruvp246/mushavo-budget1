'use strict';

// Keep only an opaque selection ID in this history entry. A reload (including
// after sign-in) retains it. A bare /checkout/ visit cannot pick up another tab's
// selection, and no plan, workspace, price or sign-in token comes from the link.
globalThis.browserCheckout=(()=>{
  const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
  const supplied=location.hash.match(/^#handoff=([^&]+)$/)?.[1];
  const candidate=location.hash?supplied:history.state?.checkoutId;
  const id=!location.search && typeof candidate==='string' && uuid.test(candidate)?candidate:null;
  history.replaceState(id?{checkoutId:id}:null,'','/checkout/');
  let version=0,approvedFor=null;
  const owner=session?.user?.id;
  let profile=session?.workspaceProfile||null;
  const signedIn=()=>owner && session?.user?.id===owner && (!profile || profile===session.workspaceProfile) &&
    (globalThis.mushavoAccounts?.isCurrent(owner) ??
      (JSON.parse(localStorage.getItem('mb.session')||'null')?.user?.id===owner));

  function content(markup,{switchUser=false}={}) {
    const actions=switchUser?'<button type="button" data-checkout-switch>Switch account</button>':'';
    root.innerHTML='<header class="checkout-header"><div class="wrap">'+
      '<strong><img src="/assets/mushavo-m-budget.png" width="36" height="36" alt="">Mushavo Budget</strong>'+
      '<div class="checkout-actions">'+actions+'</div></div></header>'+
      '<main class="wrap workspace-content" id="workspace-content"><div id="checkout-content">'+markup+'</div></main>';
  }
  function message(title,description,actions='',options) {
    content('<section class="panel checkout-message"><h1>'+title+'</h1><p role="status">'+description+'</p>'+
      '<div class="checkout-actions">'+actions+'</div></section>',options);
  }
  const retry='<button type="button" data-checkout-retry>Try again</button>';
  const leave='<a class="btn" href="/workspace/">Open workspace</a>';
  function unavailable() {
    message('Checkout unavailable','This link may have expired or belong to another account. Open a new checkout from Subscription or sign in with the account that started it.',leave,{switchUser:!!owner});
  }
  function finish() {
    const w=data?.w;
    if(data?.businessOrder && signedIn())return location.replace('/workspace/?business=orders');
    // Replace the history entry only on successful navigation so cancelling
    // the browser's unsaved-work prompt leaves the current form intact.
    location.replace(w&&signedIn()?'/workspace/?'+new URLSearchParams({workspace:w.id,
      tab:w.kind==='Business'?'Subscription & Billing':'Subscription'}):'/workspace/');
  }
  function login() {
    content(authPage('login'));
    root.querySelector('.auth .pagehead p').textContent='To continue checkout, sign in with the Mushavo Budget account that selected this plan.';
    root.querySelector('.auth .entry p')?.remove();
    document.title='Sign in for checkout | Mushavo Budget';
  }
  pageForms.set('login',async(type,values,form)=>{
    await saveAuthForm(type,values,form);
    // Let the normal submit handler finish and clear its draft first. A fresh
    // document binds the policy review to the newly authenticated account.
    setTimeout(()=>location.reload(),0);
  });
  async function refresh() {
    const request=++version;
    const active=()=>request===version && signedIn();
    data=null;
    if(!id)return unavailable();
    if(!owner)return login();
    message('Subscription checkout','Checking your access…');
    try {
      const access=await checkAccess();
      if(!profile)profile=session?.workspaceProfile||null;
      if(!active())return;
      if(!access.customer||access.staff_mfa_required) {
        return message('Customer sign-in required',access.staff_mfa_required?
          'Complete staff verification in the admin console, then return to checkout.':'Use the customer account that selected this plan.',
          (access.staff_mfa_required?'<a class="btn" href="/admin/" target="_blank" rel="noopener">Open admin console</a>'+retry:''),{switchUser:true});
      }
      if(approvedFor!==owner) {
        policyReview.mount(document.getElementById('workspace-content'),false,subject=>{
          if(subject!==owner||!active())return;
          approvedFor=subject;
          void load(request);
        });
        return;
      }
      await load(request);
    } catch(error) {failed(error,request);}
  }
  function failed(error,request) {
    if(request!==version)return;
    data=null;
    if(error.code==='session_expired'||error.code==='account_unavailable') {
      if(signedIn())setSession(null);
      return location.reload();
    }
    if(error.status===403 || error.code==='42501')return unavailable();
    message('Checkout unavailable','Check your connection and try again. You can also return to Subscription to check your payment status.',retry+leave,{switchUser:true});
  }
  async function load(request) {
    const active=()=>request===version&&approvedFor===owner&&signedIn();
    try {
      const handoff=await rpc('read_browser_checkout',{p_id:id});
      if(!active())return;
      if(handoff?.business_order===true) {
        if(config?.dualAccounts!==true || config?.businessOnboarding!==true ||
           session.accountType!=='business' || handoff.buyer_id!==owner || handoff.workspace_id!==null ||
           handoff.plan!=='Business' || handoff.cycle!=='Annual' || handoff.purchase_type!=='new' ||
           !handoff.name || handoff.status==='Awaiting payment')return unavailable();
        // Display context for the shared billing form. No workspace is read,
        // provisioned, selected or stored until Finance approves the order.
        const w={id:null,owner_id:owner,kind:'Business',name:handoff.name};
        const billing={plan:'Business',role:'Owner',payment_country_required:true,
          prices:handoff.prices || [],catalog:[{plan:'Business',available:true}]};
        data={w,spaces:[],billing,userId:owner,role:'Owner',businessOrder:true};
        content('<p role="status">Loading your selection…</p>',{switchUser:true});
        await workspaceBilling.checkout(data,{...handoff,id});
        return;
      }
      if(!handoff || !uuid.test(handoff.workspace_id))return unavailable();
      const spaces=await api(q('workspaces?select=*&id=eq.'+handoff.workspace_id));
      if(!active())return;
      const w=spaces.find(row=>row.id===handoff.workspace_id && row.owner_id===owner && !row.suspended);
      if(!w)return unavailable();
      const domain=profile || (globalThis.mushavoAccounts && session.accountType);
      if(domain==='business' && w.kind!=='Business' || domain==='personal' && !['Personal','Family'].includes(w.kind)) {
        if(!profile)return unavailable();
        return message('Switch workspace type','Choose '+(w.kind==='Business'?'Business':'Personal &amp; Family')+
          ' for the same sign-in to continue this checkout.',leave,{switchUser:true});
      }
      if(profile && (profile==='business' ? handoff.plan!=='Business' || handoff.purchase_type==='new' :
          handoff.plan==='Business'))return unavailable();
      const billing=await workspaceBilling.load(w.id);
      if(!active())return;
      if(billing.role!=='Owner'||billing.status==='Suspended')return unavailable();
      data={w,spaces:[w],billing,userId:owner,workspaceProfile:profile,role:'Owner'};
      content('<p role="status">Loading your selection…</p>',{switchUser:true});
      await workspaceBilling.checkout(data,{...handoff,id});
    } catch(error) {failed(error,request);}
  }

  document.addEventListener('click',async event=>{
    const button=event.target.closest('button');
    if(!button)return;
    if(button.hasAttribute('data-checkout-retry'))return location.reload();
    if(!button.hasAttribute('data-checkout-switch')||button.disabled)return;
    if(globalThis.mushavoAccounts) {
      button.disabled=true;
      try {await accountSessions.checkoutSwitch();}
      catch(error){button.disabled=false;notify(error.message);}
      return;
    }
    if(globalThis.unsavedWork?.hasPending()&&!confirm('Discard the current checkout form and switch accounts?'))return;
    button.disabled=true;
    version++;
    data=null;
    content('<p role="status">Signing out of this browser…</p>');
    try {await post('/auth/v1/logout?scope=local',{});} catch {}
    if(signedIn())setSession(null);
    location.reload();
  });
  function revoke() {
    version++;
    data=null;
    session=null;
    if(dlg.open)dlg.close();
    dlg.replaceChildren();
    message('Your sign-in changed','Reload checkout to continue with the current account.',retry);
  }
  window.addEventListener('storage',event=>{
    if((event.key==='mb.session'||event.key===null||globalThis.mushavoAccounts?.handles(event.key))&&owner&&!signedIn())revoke();
  });
  window.addEventListener('pageshow',event=>{if(event.persisted)location.reload();});
  window.addEventListener('pagehide',event=>{if(event.persisted)revoke();});
  return {refresh,finish};
})();

// Shared billing handlers refresh the checkout, never an unrelated workspace.
function workspace(){return browserCheckout.refresh();}
void browserCheckout.refresh();

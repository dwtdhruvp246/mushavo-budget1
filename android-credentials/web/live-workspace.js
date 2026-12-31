'use strict';

// Recheck the visible Android workspace on return, reconnect, a relevant
// notification or a known plan deadline. An open page never polls for changes.
window.liveWorkspace = (() => {
  let paused=false, epoch=0, pending, deferred, deadline, staleScope, recent;
  const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
  // The Cashbook clock advances on every read. Only changes to actual
  // access, expiry or trial days should replace a user's current view.
  // A freshly read summary has no loaded invoice pages. Keep open receipts,
  // history pagination and scroll position when the server state is unchanged.
  const invoiceCache = new Set(['invoices','invoicePage','invoiceTotal','invoiceError','fetching','linkedReceipt','linkedReview']);
  const planSnapshot = billing => Object.fromEntries(Object.entries(billing).filter(([key])=>!invoiceCache.has(key)));
  function resourceEqual(name,a,b) {
    if (name==='cashAccess' && a && b)
      return ['allowed','reason','expires_at','days_left'].every(key=>a[key]===b[key]);
    if (name==='billing' && a && b) return same(planSnapshot(a),planSnapshot(b));
    return same(a,b);
  }
  const byId = rows => [...rows].sort((a,b)=>a.id.localeCompare(b.id));
  const active = () => !paused && !document.hidden && navigator.onLine &&
    session?.user?.id && isWorkspaceRoute() && data?.userId === session.user.id &&
    data?.w?.id && data.generation === loadGeneration && !openingWorkspace;
  function busy() {
    return unsavedWork.hasPending() || data.pending.size || data.ratesLoading ||
      document.activeElement?.matches?.('input, textarea, select, [contenteditable="true"]') ||
      document.querySelector('dialog[open], [aria-busy="true"], [data-staff-code-gate]');
  }
  function defer(delay=1500) {
    const scope=data;
    if (deferred) return;
    deferred = setTimeout(() => {
      deferred = null;
      if (scope===data && staleScope===scope) void check();
    },delay);
  }
  function shown(scope) {
    clearTimeout(deadline);
    if (scope!==recent?.scope) recent={scope,epoch,at:scope.checkedAt};
    if (scope!==staleScope) {
      clearTimeout(deferred);
      deferred=null;
      staleScope=null;
    }
    // These are actual, already-known changes. Never poll for a future date
    // and never schedule another read for a date that has already passed.
    const next=Math.min(...[scope.w.paid_through,scope.w.next_seats_at]
      .map(value=>Date.parse(value)).filter(date=>date>scope.checkedAt));
    if (!Number.isFinite(next)) return;
    const wake=()=>{
      if (scope!==data) return;
      const wait=next-Date.now();
      if (wait>0) deadline=setTimeout(wake,Math.min(wait,2147483647));
      else signal(true);
    };
    wake();
  }

  async function reconcile() {
    const scope = data, visit = workspaceVisit, route = location.href, start = epoch;
    const current = () => start === epoch && scope === data && visit === workspaceVisit &&
      route === location.href && active();
    const ready = () => {
      if (!current()) return false;
      if (!busy()) return true;
      defer();
      return false;
    };
    try {
      // Run access and membership checks together. A revoked workspace must
      // disappear before loading any new page data or selecting a fallback.
      const workspaceProfile=scope.workspaceProfile||null;
      const filter=workspaceProfile==='business'?'&kind=eq.Business':workspaceProfile==='personal'?'&kind=in.(Personal,Family)':'';
      const [rows,access]=await Promise.all([api(q('workspaces?select=*&order=kind.desc'+filter)),checkAccess()]);
      if (!ready() || !Array.isArray(rows)) return;
      const domain=workspaceProfile||session.accountType;
      const spaces=domain==='business'?rows.filter(row=>row.kind==='Business'):
        domain==='personal'?rows.filter(row=>['Personal','Family'].includes(row.kind)):rows;
      const w = spaces.find(row=>row.id === scope.w.id);
      const now = Date.now();
      const reached = value => value && Date.parse(value) > scope.checkedAt && Date.parse(value) <= now;
      const changed = !w || workspaceDay !== today() || !same(byId(spaces), byId(scope.spaces)) ||
        reached(w.paid_through) || reached(w.next_seats_at);
      if (!access.customer || access.staff_mfa_required) {
        data = null;
        root.replaceChildren();
        location.replace('/admin.html');
        return;
      }
      if (!w || w.kind !== scope.w.kind || workspaceProfile !== (session.workspaceProfile||null) ||
          domain==='business' && spaces.length>1 && spaces.some(space=>space.owner_id!==scope.userId)) {
        // Membership changed. Remove the old view before picking a legal one.
        data = null;
        root.replaceChildren();
        return await workspace({passiveRefresh:true});
      }

      const section = tab();
      const next = {w,spaces,userId:scope.userId,workspaceProfile,pending:new Map(),
        staff:access.staff_role ? [access.staff_role] : [],staffMfaRequired:false};
      if (w.kind === 'Business') {
        if (w.owner_id === scope.userId) next.role = 'Owner';
        else await loadWorkspaceResource('role',next);
        if (!ready()) return;
        if(workspaceProfile && !next.role) {
          data=null;
          root.replaceChildren();
          return await workspace({passiveRefresh:true});
        }
      }
      const legal = workspaceSections(w.kind,next.role,w);
      const target = legal.includes(section) ? section : legal[0];
      const resources = workspaceResources(target,w.kind);
      await Promise.all([ensureWorkspaceFeature(workspaceFeature(target,w.kind)),
        ...resources.filter(key=>!Object.hasOwn(next,key)).map(key=>loadWorkspaceResource(key,next))]);
      if (!ready()) return;
      staleScope=null;
      recent={scope,epoch,at:Date.now()};
      const returned=checkout?.returned && checkoutScope(scope);
      if (returned) checkout=null;
      if (!returned && !changed && target === section && same(scope.staff,next.staff) &&
          (w.kind !== 'Business' || scope.role === next.role && scope.businessReadRole === next.businessReadRole) &&
          resources.every(key=>resourceEqual(key,scope[key],next[key]))) return;

      // Publish only a complete, still-current snapshot. Discard cached tabs
      // from the previous plan, including free-plan restrictions on schedules.
      // The drawer itself shows the account plan. Keep it open and preserve
      // the user's position when the new workspace header replaces the old one.
      const x = window.scrollX, y = window.scrollY;
      const rail = document.querySelector('.drawer-open #workspace-navigation');
      const railTop = rail?.scrollTop;
      const sectionFocus = rail?.contains(document.activeElement) && document.activeElement.dataset.section;
      openingWorkspace = null;
      next.checkedAt = Date.now();
      next.generation = ++loadGeneration;
      data = next;
      await showWorkspaceSection({passiveRefresh:true});
      if (data !== next || workspaceVisit !== visit+1) return;
      if (rail && !rail.isConnected) {
        const trigger = document.querySelector('.workspace-topbar [data-workspace-menu]');
        const newRail = document.getElementById('workspace-navigation');
        if (trigger && newRail) {
          setWorkspaceDrawer(true,trigger);
          if (sectionFocus) Array.from(newRail.querySelectorAll('[data-section]'))
            .find(link=>link.dataset.section===sectionFocus)?.focus({preventScroll:true});
          newRail.scrollTop = railTop;
        }
      }
      window.scrollTo({left:x,top:y,behavior:'instant'});
    } catch (error) {
      // An intermittent failure leaves the last verified view intact. The
      // session handler distinguishes a revoked account from an offline phone.
      if (!current()) return;
      if (redirectSessionError(error)) return;
      if (error.code === 'staff_mfa_required') location.replace('/admin.html');
      else refreshWorkspaceDay();
    }
  }
  function check() {
    if (!paused && !navigator.onLine) refreshWorkspaceDay();
    if (!active()) return Promise.resolve();
    staleScope=data;
    if (pending?.scope === data && pending.visit === workspaceVisit && pending.epoch === epoch) {
      return pending.request;
    }
    if (busy()) { defer(); return Promise.resolve(); }
    clearTimeout(deferred);
    deferred = null;
    const flight = {scope:data,visit:workspaceVisit,epoch};
    pending = flight;
    flight.request = reconcile().finally(()=>{ if (pending === flight) pending = null; });
    return flight.request;
  }
  function invalidate() {
    epoch++;
    staleScope=data;
    clearTimeout(deferred);
    deferred=null;
  }
  function signal(force=false) {
    if (!active()) return;
    if (force) invalidate();
    if (pending?.scope===data && pending.epoch===epoch && pending.visit===workspaceVisit) return;
    const elapsed=Date.now()-recent?.at;
    if (!force && recent?.scope===data && recent.epoch===epoch && elapsed>=0 && elapsed<3000) return;
    staleScope=data;
    // Let a push tap or page change start its own authenticated read first.
    defer(120);
  }
  function pause() { paused = true; invalidate(); }
  // Included inside liveWorkspace on Android. Only the opaque server-issued
  // checkout identifier crosses applications. It grants no login or plan access.
  let checkout, openingCheckout=false;
  function checkoutScope(scope) {
    return !!checkout && scope?.userId===checkout.user && session?.user?.id===checkout.user &&
      scope.w?.id===checkout.workspace;
  }
  globalThis.phoneCheckout=Object.freeze({
    async open(token) {
      const scope=data, w=scope?.w, b=scope?.billing, owner=session?.user?.id;
      if (typeof token!=='string' || token.length!==36 ||
          !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(token))
        throw Error('Invalid checkout. Select the plan again.');
      if (!navigator.onLine) throw Error('Reconnect to open checkout.');
      if (!owner || !session.access_token || !session.appAccess?.customer || session.appAccess.staff_mfa_required ||
          scope?.userId!==owner || !w?.id || w.owner_id!==owner || w.suspended ||
          b?.id!==w.id || b.role!=='Owner' || b.status==='Suspended' || !isWorkspaceRoute() ||
          paused || document.hidden || window.phoneLock?.blocked())
        throw Error('Your workspace or access changed. Refresh your subscription and try again.');
      if (openingCheckout) throw Error('Checkout is already opening.');
      const browser=window.Capacitor?.Plugins?.Browser;
      if (!window.Capacitor?.isNativePlatform?.() || !browser?.open)
        throw Error('Browser unavailable. Open mushavobudget.com and sign in to manage your plan.');
      openingCheckout=true;
      const visit={user:owner,workspace:w.id,returned:false};
      checkout=visit;
      try {
        await browser.open({url:'https://mushavobudget.com/checkout/#handoff='+token});
      } catch {
        if (checkout===visit) checkout=null;
        throw Error('Could not open checkout. Try again or sign in at mushavobudget.com.');
      } finally {
        openingCheckout=false;
      }
    }
  });

  // mobile.js calls resume only after the lock screen has accepted the user.
  // Reuse the normal server reconciliation and its offline, edit and role
  // guards. A fresh invoice list may be needed even when the plan is unchanged.
  function resume() {
    paused=false;
    refreshWorkspaceDay();
    if (checkout && !checkoutScope(data)) checkout=null;
    if (checkout) checkout.returned=true;
    signal(!!checkout);
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) invalidate();
    else signal();
  });
  window.addEventListener('online', () => signal());
  window.addEventListener('offline',invalidate);
  return Object.freeze({check,pause,resume,shown,stale:scope=>scope===staleScope,
    paymentChanged:()=>signal(true)});
})();

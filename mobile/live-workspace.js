'use strict';

// Reconcile the open Android workspace with the same authenticated reads as
// the website. Background checks never replay purchases, grants or user edits.
window.liveWorkspace = (() => {
  const interval = 15000;
  const fullInterval = 60000;
  let paused = false, epoch = 0, pending, deferred, needsFull = false;
  let lastFull = 0, lastPlan = 0;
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
  const planScreen = () => ['Subscription','Subscription & Billing'].includes(tab());
  const active = () => !paused && !document.hidden && navigator.onLine &&
    session?.user?.id && isWorkspaceRoute() && data?.userId === session.user.id &&
    data?.w?.id && data.generation === loadGeneration;
  function busy() {
    return unsavedWork.hasPending() || data.pending.size || data.ratesLoading ||
      document.activeElement?.matches?.('input, textarea, select, [contenteditable="true"]') ||
      document.querySelector('dialog[open], [aria-busy="true"], [data-staff-code-gate]');
  }
  function defer() {
    if (!deferred) deferred = setTimeout(() => {
      deferred = null;
      void check(false);
    }, 1500);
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
      // One workspace-list read per tick, independent of bill history size.
      const spaces = await api(q('workspaces?select=*&order=kind.desc'));
      if (!ready() || !Array.isArray(spaces)) return;
      const w = spaces.find(row=>row.id === scope.w.id);
      const now = Date.now();
      const reached = value => value && Date.parse(value) > scope.checkedAt && Date.parse(value) <= now;
      const changed = !w || workspaceDay !== today() || !same(byId(spaces), byId(scope.spaces)) ||
        reached(w.paid_through) || reached(w.next_seats_at);
      // A full read is limited to the visible section. Use the mobile billing
      // summary when a plan is visible, even if the workspace row did not change.
      if (!changed && !needsFull && !planScreen() &&
          now - Math.max(scope.checkedAt, lastFull) < fullInterval) return;
      const access = await checkAccess();
      if (!ready()) return;
      if (!access.customer || access.staff_mfa_required) {
        data = null;
        root.replaceChildren();
        location.replace('/admin.html');
        return;
      }
      if (!w || w.kind !== scope.w.kind) {
        // Membership changed. Remove the old view before picking a legal one.
        data = null;
        root.replaceChildren();
        return await workspace();
      }

      const section = tab();
      const next = {w,spaces,userId:scope.userId,pending:new Map(),
        staff:access.staff_role ? [access.staff_role] : [],staffMfaRequired:false};
      if (w.kind === 'Business') {
        if (w.owner_id === scope.userId) next.role = 'Owner';
        else await loadWorkspaceResource('role',next);
        if (!ready()) return;
      }
      const legal = workspaceSections(w.kind,next.role,w);
      const target = legal.includes(section) ? section : legal[0];
      const resources = workspaceResources(target,w.kind);
      await Promise.all([ensureWorkspaceFeature(workspaceFeature(target,w.kind)),
        ...resources.filter(key=>!Object.hasOwn(next,key)).map(key=>loadWorkspaceResource(key,next))]);
      if (!ready()) return;
      lastFull = Date.now();
      needsFull = false;
      if (planScreen()) lastPlan = lastFull;
      if (!changed && target === section && same(scope.staff,next.staff) &&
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
      await showWorkspaceSection();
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
  function check(full = true) {
    if (!paused && !navigator.onLine) refreshWorkspaceDay();
    if (!active()) return Promise.resolve();
    if (full) needsFull = true;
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
  function pause() { paused = true; epoch++; }
  function resume() { paused = false; return check(); }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) epoch++;
    else void check();
  });
  window.addEventListener('online', () => { void check(); });
  window.addEventListener('offline', () => { epoch++; });
  document.addEventListener('click', event => {
    if (!event.target.closest?.('[data-section="Subscription"],[data-section="Subscription & Billing"]')) return;
    // The target tab may still be loading when its link is tapped.
    if (active() && planScreen() && Date.now()-lastPlan > 2000) void check(false);
  });
  setInterval(()=>{ void check(false); }, interval);
  return Object.freeze({check,pause,resume});
})();

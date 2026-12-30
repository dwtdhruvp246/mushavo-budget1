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

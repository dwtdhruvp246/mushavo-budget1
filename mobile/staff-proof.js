'use strict';

// The billing object belongs to the purchaser, not the operator. The detail
// RPC and the private bucket's policy are authoritative for access.
async function openStaffProof(view, button) {
  const unavailable = 'This proof is unavailable. Refresh the invoice and try again.';
  try {
    const invoice = view?.invoice;
    const {id, user_id:buyer, proof_path:path} = invoice || {};
    const role = view?.role;
    const userId = session?.user?.id;
    const current = () => userId && session?.user?.id === userId && session.access_token &&
      session.appAccess?.staff_role === role && !session.appAccess.staff_mfa_required &&
      (role === 'Finance' || role === 'Super Admin') && loc() === '/admin' &&
      adminData === view && view.userId === userId && view.role === role &&
      view.invoice === invoice && invoice.id === id && invoice.user_id === buyer &&
      invoice.proof_path === path && button?.isConnected && button.dataset.staffInvoiceProof === id;

    // uploadReceipt stores buyer UUID / request (invoice) UUID / object name.
    // Never accept an absolute URL, a different invoice, or an extra path level.
    const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
    const parts = typeof path === 'string' ? path.split('/') : [];
    if (parts.length !== 3 || !uuid.test(buyer) || !uuid.test(id) ||
        parts[0] !== buyer || parts[1] !== id ||
        !/^[\w-][\w. -]*$/.test(parts[2]) || !current()) throw Error();
    const route = '/object/sign/billing-proofs/' + parts.map(encodeURIComponent).join('/');
    await mobileTransport.requireNativeBuild();
    if (!current()) throw Error();
    const response = await post('/storage/v1' + route, {expiresIn:60});
    const signed = response?.signedURL;
    const prefix = route + '?token=';
    if (typeof signed !== 'string' || !signed.startsWith(prefix) ||
        !/^[\w.-]+$/.test(signed.slice(prefix.length))) throw Error();
    await mobileTransport.requireNativeBuild();
    if (!current()) throw Error();
    await window.Capacitor.Plugins.Browser.open({url:config.url + '/storage/v1' + signed});
  } catch {
    // Storage and browser errors can contain a signed link or a bearer token.
    throw Error(unavailable);
  }
}

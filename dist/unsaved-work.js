'use strict';

// This state belongs to the currently open document. It never stores field values.
globalThis.unsavedWork = (() => {
  const drafts = new WeakMap();
  const operations = new Set();
  let listening = false;

  function activeForm(form) {
    return form?.isConnected && !form.closest('[hidden], dialog:not([open]), [data-filter-form], [data-form-filter]') &&
      form.getClientRects().length > 0 && getComputedStyle(form).visibility === 'visible';
  }

  function hasPending() {
    return operations.size > 0 || Array.from(document.forms).some(form => drafts.has(form) && activeForm(form));
  }

  // Only user exits ask. Successful saves and session teardown close the
  // dialog directly. Leave staff notices and announcements to their guards.
  const financialForms = new Set([
    'plan-features','grant','savings-goal','bill','record','purchase','proof','invoice','movement','edit-payment',
    'archive-payment','reverse-payment','biz-delete-payment','cc-schedule','cc-record','cc-purchase','bp-edit','confirm-amount',
    'cash-payment','cash-movement','cash-edit','cash-reverse','cash-account',
    'biz-record','biz-command','biz-proof','biz-opening','biz-account','biz-budget','biz-revise-budget','biz-notices','biz-company-confirm'
  ]);
  function canDismiss(dialog, phoneBack=false) {
    const forms = Array.from(dialog.querySelectorAll('form')).filter(form =>
      financialForms.has(form.dataset.form) || 'billingPurchase' in form.dataset);
    if (forms.length && Array.from(operations).some(op=>forms.includes(op.form))) return false;
    const edited = forms.length ? forms.some(form=>drafts.has(form)) : phoneBack && hasPending();
    return !edited || confirm('Close without saving?');
  }
  document.addEventListener('cancel', event => {
    if (event.target.id === 'dialog' && !event.defaultPrevented && !canDismiss(event.target)) event.preventDefault();
  }, true);

  function beforeUnload(event) {
    if (!hasPending()) return;
    event.preventDefault();
    event.returnValue = true;
  }

  function listen() {
    if (listening) return;
    window.addEventListener('beforeunload', beforeUnload);
    listening = true;
  }

  function stopIfClean() {
    // A temporarily hidden draft can become visible again without another edit.
    if (!listening || operations.size || Array.from(document.forms).some(form => drafts.has(form))) return;
    window.removeEventListener('beforeunload', beforeUnload);
    listening = false;
  }

  function markEdited(event) {
    const form = event.target.form || event.target.closest?.('form');
    if (!activeForm(form)) return;
    if (form.dataset?.form==='account-currencies') {
      const selected=form.elements.selected_currencies;
      const primary=form.querySelector('[data-selected]');
      if (selected && primary && selected.value===selected.dataset.initial &&
          primary.value===primary.defaultValue && form.elements.currency.value===primary.dataset.initial) {
        drafts.delete(form);
        stopIfClean();
        return;
      }
    }
    drafts.set(form, Symbol());
    listen();
  }
  document.addEventListener('input', markEdited, true);
  document.addEventListener('change', markEdited, true);
  document.addEventListener('reset', event => {
    const form = event.target, revision = drafts.get(form);
    queueMicrotask(() => {
      if (!event.defaultPrevented && drafts.get(form) === revision) drafts.delete(form);
      stopIfClean();
    });
  }, true);
  document.addEventListener('close', stopIfClean, true);

  function begin(form) {
    const operation = {form}, revision = drafts.get(form);
    operations.add(operation);
    listen();
    return function finish(saved = false) {
      if (!operations.delete(operation)) return;
      // A later edit while the request was in flight is still unsaved.
      if (saved && form && drafts.get(form) === revision) drafts.delete(form);
      stopIfClean();
    };
  }
  return {begin, hasPending, canDismiss};
})();

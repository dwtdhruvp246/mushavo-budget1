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
    const operation = Symbol(), revision = drafts.get(form);
    operations.add(operation);
    listen();
    return function finish(saved = false) {
      if (!operations.delete(operation)) return;
      // A later edit while the request was in flight is still unsaved.
      if (saved && form && drafts.get(form) === revision) drafts.delete(form);
      stopIfClean();
    };
  }
  return {begin, hasPending};
})();

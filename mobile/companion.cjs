'use strict';

// Operate on a fresh mobile copy only. Leave the web checkout and its email
// links intact on the website. No changes to account entitlements or SQL.
const fs = require('node:fs');
const path = require('node:path');
const {Script} = require('node:vm');
const assert = require('node:assert/strict');

module.exports = function companion(directory) {
  const root = fs.realpathSync(directory);
  const web = path.resolve(__dirname, '../dist');
  assert.notEqual(root, fs.existsSync(web) ? fs.realpathSync(web) : web,
    'The companion build needs a separate copy of the web files');
  const output = new Map();

  function edit(name, transform) {
    const file = path.join(root, name);
    const stat = fs.lstatSync(file);
    assert.ok(stat.isFile() && stat.nlink === 1, name + ' must be a standalone copy');
    let source = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
    function unique(anchor) {
      const start = source.indexOf(anchor);
      assert.ok(start !== -1 && source.lastIndexOf(anchor) === start,
        name + ' changed. Review the companion build at ' + anchor);
      return start;
    }
    function replace(target, next = '', expected = 1) {
      const parts = source.split(target);
      assert.equal(parts.length - 1, expected, name + ' changed. Review the companion build at ' + target);
      source = parts.join(next);
    }
    // Replace from the start marker up to (but excluding) the end marker.
    function span(first, after, next = '') {
      const start = unique(first), end = unique(after);
      assert.ok(end > start, name + ' markers are out of order');
      source = source.slice(0, start) + next + source.slice(end);
    }
    source = transform({replace, span, unique}) ?? source;
    assert.doesNotMatch(source, /billing_quote|billing_submit|billing-proofs|submit_invoice|review_invoice|data-invoice|openWorkspaceBilling|plan-comparison|data-billing-purchase|subscriptionLink|\/pricing|\b(?:buy|upgrade|new-family)\b|\brenew (?:the |your )?(?:business|subscription)|\bpayment instructions\b/i, name + ' contains a web purchase path');
    new Script(source, {filename:name});
    output.set(file, source);
  }

  edit('app.js', ({span, replace}) => {
    span("    : section==='Subscription'\n", "    : '<p role=\"status\">These workspace settings");
    span('    const subscriptionLink=', '    const warm = !refresh', `    // Manual renewals and subscription receipts stay in the browser.
    const webParams = ['renew','receipt','review','expires','price'];
    if (webParams.some(key => params.has(key))) {
      for (const key of webParams) params.delete(key);
      history.replaceState(null, '', '/workspace' + (params.toString() ? '?' + params : ''));
      refresh = true;
    }
`);
    span('    if (subscriptionLink &&', "    if (scope.w.kind==='Business' && !Object.hasOwn");
    replace("    let section = subscriptionLink ? (scope.w.kind==='Business'?'Subscription & Billing':'Subscription') : tab();",
      '    let section = tab();');
    span('    if (subscriptionLink) {', '    const showsTotals =');
    replace('    if (subscriptionLink) return workspaceBilling.showEmailLink(scope,params);\n');
    span("  const intent = sessionStorage.getItem('mb.intent');", '  return showWorkspaceSection({refresh:true});',
      "  sessionStorage.removeItem('mb.intent');\n");
  });

  edit('workspace-frame.js', ({span, replace}) => {
    span("  if (feature==='workspace-billing' && typeof planComparison", "  if (feature==='business-ledger' && typeof businessReceipts");
    // Keep the web route names and the full read-only access rules.
    replace('function workspaceNavLink(name,current,label=name) {',
      "function workspaceNavLink(name,current,label=name) {\n  if(name==='Subscription' || name==='Subscription & Billing')label='Plan status';");
  });

  // Both the active trial and the read-only notice should open the public
  // comparison. The companion never passes a workspace ID to the browser.
  edit('cashbook.js', ({replace}) => {
    replace(`<a href="/workspace?workspace='+encodeURIComponent(data.w.id)+'&amp;tab=Subscription">View plans</a>`,
      '<button type="button" data-phone-web="plans" aria-label="View plans on the website">View plans <span aria-hidden="true">↗</span></button>',2);
  });

  edit('family-hub.js', ({span, replace}) => {
    span('  const seatLabel=', "  return '<section class=\"fh-summary");
    replace("familyButton(seatLabel,'seats',{tone:'fh-green',disabled:!h.editable||h.pending_seats||h.paid>=100})+");
    span('  if (!h.can_create) {', '  const options=[...currencies]', `  if (!h.can_create) {
    return h.subscribed ? familyNotice('Family limit reached.',
      'You own '+h.owned+' of '+h.limit+' allowed families.') : '';
  }
`);
    replace('Buy additional places or cancel a pending invitation to free a place.',
      'Cancel a pending invitation to free a place.');
    replace(`      if (action==='seats' || action==='new-family') {
        await ensureWorkspaceFeature('workspace-billing');
        await openWorkspaceBilling(action,w.id);
      } else if (action==='accept' || action==='reject') {`, "      if (action==='accept' || action==='reject') {");
  });

  edit('business-ledger.js', ({span, replace}) => {
    span("      notice=group('Subscription expired','Read-only access'", "      if(data.w.business_setup_complete===false || tab==='Settings')", `      notice=group('Subscription expired','Read-only access',
        '<p>You can still view your permitted records.</p>');
`);
    replace("'reset','renew','acct-open'", "'reset','acct-open'");
    replace('Refresh after renewal to make changes.', 'You can still view your permitted records.');
    replace("      if(op==='renew') {await ensureWorkspaceFeature('workspace-billing');await openWorkspaceBilling('renew',data.w.id);}\n");
  });

  edit('shared.js', ({span, replace}) => {
    replace("    case 'invoices': return read(name,'&user_id=eq.'+scope.userId);\n");
    replace("    case 'prices': return read(name);\n");
    span("invoice:()=>rpc('submit_invoice'", "price:()=>writeStaffPrice");
    span("if('invoice'in a)", "if('price'in a");
    replace("'quote'in a?['quote',{p_price:a.quote,p_id:crypto.randomUUID()}]:");
    replace("'approveInvoice'in a||'declineInvoice'in a?['review_invoice',{p_id:a.approveInvoice||a.declineInvoice,p_approve:'approveInvoice'in a}]:");
  });

  edit('workspace-billing.js', ({unique}) => {
    for (const name of ['billing_summary','save_free_payments','remove_free_payment','billing_submit']) {
      unique("rpc('" + name + "'");
    }
    return `'use strict';
const mobilePlan = (${mobilePlanControls.toString()})();
function readWorkspaceBilling(id) { return mobilePlan.read(id); }
function renderWorkspaceBilling(scope) { return mobilePlan.render(scope); }
`;
  });

  // Validate the full set before updating even one file.
  for (const [file, body] of output) fs.writeFileSync(file, body);
};

// This function is shipped as a browser script. It uses the same runtime,
// form submission guard, session and membership checks as the workspace.
function mobilePlanControls() {
  const dates = new Intl.DateTimeFormat(undefined, {year:'numeric', month:'short', day:'numeric', timeZone:'UTC'});
  const date = value => value && Number.isFinite(Date.parse(value)) ? dates.format(new Date(value)) : '—';
  const fact = (label,value) => '<div class="bl-fact"><dt>'+label+'</dt><dd>'+displayText(value)+'</dd></div>';
  const pending = new WeakSet();

  async function read(id) {
    const b = await rpc('billing_summary', {p_workspace:id});
    const {role, status, plan, cycle, started_at, paid_through, used, seats, active_items} = b;
    const limit = Number(b.catalog?.find(row => row.plan === 'Free')?.item_limit);
    const personal = role === 'Owner' && (plan === 'Free' || status === 'Expired');
    return {id, role, status, plan, cycle, started_at, paid_through, used, seats, active_items,
      review:role==='Owner' && b.has_pending===true, limit, items:personal && Array.isArray(b.free_items) ? b.free_items : []};
  }

  function canSelect(d) {
    const {w, billing:b} = d;
    return w.kind === 'Personal' && !w.suspended && b.id === w.id && b.role === 'Owner' &&
      d.userId === session?.user?.id && w.owner_id === d.userId &&
      (b.status === 'Expired' || (b.status === 'Active' && b.plan === 'Free')) &&
      Number.isSafeInteger(b.limit) && b.limit > 0 && b.items.length > b.limit;
  }

  function schedules(d) {
    if (!canSelect(d)) return '';
    const {items, limit} = d.billing;
    const count = items.filter(item => item.active).length;
    return '<section class="bl-card"><h2>Choose '+limit+' active payments</h2>'+
      '<p>Paused payments keep their history. You can only edit, record and receive reminders for active payments.</p>'+
      '<form data-billing-free data-form="mobile-schedules" data-limit="'+limit+'">'+hidden('workspace',d.w.id)+
      items.map(item => '<div class="bl-check"><label><input type="checkbox" name="payment" value="'+safe(item.id)+'"'+
        (item.active?' checked':'')+'><span>'+displayText(item.name)+'</span></label><small>'+
        (item.active?'Active':'Paused')+'</small>'+(!item.active?'<button type="button" data-remove-paused="'+
          safe(item.id)+'">Remove</button>':'')+'</div>').join('')+
      '<p role="alert" class="error" hidden></p><footer class="bl-split"><output aria-live="polite">'+
      count+' of '+limit+' selected</output><button type="submit" class="primary"'+(count!==limit?' disabled':'')+
      '>Save selection</button></footer></form></section>';
  }

  function guide(w,b) {
    const owner=b.role==='Owner' && w.owner_id===session.user.id;
    const suspended=w.suspended || b.status==='Suspended';
    const destination=w.kind==='Business' ? 'Subscription &amp; Billing' : 'Subscription';
    let instructions;
    if (suspended) instructions='<p>Contact support to restore access before changing this plan.</p>';
    else if (!owner) instructions='<p>Only the workspace owner can change this plan.</p>';
    else if (b.review) instructions='<p>Your payment is under review. Check the existing request on the website before paying again.</p>';
    else instructions='<ol><li>Compare plans and prices on the website.</li>'+
      '<li>Sign in with the same account, select <strong>'+displayText(w.name)+'</strong> and open <strong>'+destination+'</strong>. Follow the payment steps there.</li>'+
      '<li>Return to the app. Your plan refreshes automatically after approval.</li></ol>';
    return '<section class="bl-card phone-plan-guide"><h2>'+
      (owner && !suspended ? (b.review?'Payment under review':'Manage your plan on the website') : 'Plan access')+
      '</h2>'+instructions+'<div class="phone-plan-actions">'+
      (owner && !suspended ? '<button type="button" data-phone-web="plans">Compare plans <span aria-hidden="true">↗</span></button>'+
        '<button type="button" class="primary" data-phone-web="website">Open website <span aria-hidden="true">↗</span></button>' : '')+
      '<button type="button" data-phone-refresh-plan>Refresh status</button></div></section>';
  }

  function render(d) {
    const {w, billing:b} = d;
    if (!b || b.id !== w.id || d.userId !== session?.user?.id) return '';
    const expired = b.status === 'Expired';
    const notice = w.suspended || b.status === 'Suspended' ? 'Access to this workspace is suspended.' :
      expired ? (w.kind === 'Personal' ? 'Your paid term has ended. Free plan limits apply.' :
        'This workspace is read-only.') : '';
    const usage = w.kind === 'Personal' ? fact('Active payments',b.active_items ?? '—') :
      fact('Places in use',b.used == null || b.seats == null ? '—' : b.used+' of '+b.seats);
    return '<div class="bl-workspace"><header><span class="bl-eyebrow">'+safe(w.kind)+
      ' workspace</span><h1>Plan status</h1></header><section class="bl-card"><header class="bl-split"><h2>'+
      displayText(w.name)+'</h2><div class="bl-plan-tag"><strong>'+safe(b.plan)+'</strong><span class="bl-badge '+
      (b.status==='Active'?'good':'attention')+'">'+safe(b.status)+'</span></div></header>'+
      '<dl class="bl-facts">'+fact('Start date',date(b.started_at))+fact('Paid through',date(b.paid_through))+
      fact('Period',b.cycle || '—')+usage+'</dl></section>'+
      (notice?'<aside class="bl-notice">'+notice+'</aside>':'')+guide(w,b)+schedules(d)+'</div>';
  }

  document.addEventListener('click', async event => {
    const button=event.target.closest?.('[data-phone-refresh-plan]');
    if (!button?.isConnected || button.disabled || !data?.billing || pending.has(data) ||
        data.userId!==session?.user?.id || data.billing.id!==data.w.id) return;
    if (!navigator.onLine) return notify('Reconnect to refresh your plan.');
    if (globalThis.unsavedWork?.hasPending()) return notify('Save your changes before refreshing your plan.');
    button.disabled=true;
    try { await workspace(); }
    finally { button.disabled=false; }
  });

  document.addEventListener('change', event => {
    const f = event.target.closest?.('[data-billing-free]');
    if (!f || pending.has(data)) return;
    const count = f.querySelectorAll('input[name=payment]:checked').length;
    f.querySelector('output').textContent = count+' of '+f.dataset.limit+' selected';
    f.querySelector('[type=submit]').disabled = count !== Number(f.dataset.limit);
  });

  document.addEventListener('click', event => {
    const button = event.target.closest?.('[data-remove-paused]');
    if (!button || !data?.billing || !canSelect(data) || pending.has(data)) return;
    const item = data.billing.items.find(p => !p.active && p.id === button.dataset.removePaused);
    if (item) modal('Remove '+displayText(item.name)+'?',
      '<p>This removes the schedule. Previous installments stay in your payment history.</p>'+
      form('mobile-remove',hidden('workspace',data.w.id)+hidden('bill',item.id)+
        '<button type="button" data-close>Cancel</button>', 'Remove schedule'));
  });

  async function update(action, values, f) {
    const d = data;
    if (!d?.billing || !canSelect(d) || values.workspace !== d.w.id || pending.has(d)) {
      throw Error('Refresh the workspace and check the selected payments.');
    }
    const {items, limit} = d.billing;
    pending.add(d);
    try {
      if (action === 'mobile-remove') {
        if (!items.some(p => p.id === values.bill && !p.active)) throw Error('Choose a paused payment.');
        await rpc('remove_free_payment', {p_workspace:d.w.id,p_bill:values.bill});
      } else {
        const ids = new FormData(f).getAll('payment');
        if (ids.length !== limit || new Set(ids).size !== limit || ids.some(id => !items.some(p => p.id === id))) {
          throw Error('Choose '+limit+' different payments.');
        }
        await rpc('save_free_payments', {p_workspace:d.w.id,p_bills:ids});
      }
      if (data !== d || session?.user?.id !== d.userId) return;
      if (dlg.open && dlg.contains(f)) dlg.close();
      await workspace();
      if (data?.w.id === d.w.id && session?.user?.id === d.userId) {
        notify(action === 'mobile-remove' ? 'Schedule removed.' : 'Active payments saved.');
      }
    } finally {
      pending.delete(d);
    }
  }
  pageForms.set('mobile-schedules',update);
  pageForms.set('mobile-remove',update);
  return {read,render};
}

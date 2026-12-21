'use strict';

// Operate on a fresh mobile copy only. Keep the shared pricing, quote, submission
// and entitlement checks. A website link must never start an Android order.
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
    if (name!=='workspace-billing.js') assert.doesNotMatch(source,/billing_quote|billing_submit|request_payment_instructions/i,
      name + ' contains an unexpected billing mutation');
    assert.doesNotMatch(source,/window\.open\(|data-phone-web|\/pricing\b/i,name);
    new Script(source, {filename:name});
    output.set(file, source);
  }

  edit('app.js', ({span, replace}) => {
    span("    : section==='Subscription'\n", "    : '<p role=\"status\">These workspace settings");
    span('    const subscriptionLink=', '    const warm = !refresh', `    // Do not consume a web quote or an email link as an Android instruction.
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

  edit('shared.js', ({replace}) => {
    replace("'quote'in a?['quote',{p_price:a.quote,p_id:crypto.randomUUID()}]:");
    replace("'approveInvoice'in a||'declineInvoice'in a?['review_invoice',{p_id:a.approveInvoice||a.declineInvoice,p_approve:'approveInvoice'in a}]:");
  });

  edit('workspace-billing.js', ({replace, span, unique}) => {
    // The website owns the available plans, annual-only Business rule, payment
    // instructions, retry payload and role checks. Keep those paths intact.
    for (const anchor of ["rpc('billing_summary'", "read('prices'", "rpc('billing_quote',args)",
      "rpc('billing_submit',payload)", "rpc('request_payment_instructions'", "await uploadReceipt(f,'billing-proofs'"]) unique(anchor);
    replace('return {...summary,prices,invoices:null', 'return {...summary,id,prices,invoices:null');
    replace('    if(!d?.billing || !d.w)return \'\';',
      "    if(!d?.billing || !d.w || d.billing.id!==d.w.id || d.userId!==session?.user?.id)return '';");
    replace('    d.billing=b;', `    if(b.id!==d.w.id || b.role!=='Owner' || d.userId!==subject || !owned(d.w))return;
    d.billing=b;`);
    replace('    owned(data.w) && dlg.open && f.isConnected;',
      "    owned(data.w) && data.userId===i.userId && data.billing===i.billing && i.billing.role==='Owner' && dlg.open && f.isConnected;");
    replace('    if(!i.quote || i.busy ||', '    if(!i || !current(i,f) || !i.quote || i.busy ||');
    replace("    if(action==='refresh')return workspace();", `    if(action==='refresh') {
      if(!navigator.onLine)return notify('Reconnect to refresh your plan.');
      if(globalThis.unsavedWork?.hasPending())return notify('Save your changes before refreshing your plan.');
      return workspace();
    }`);

    // Keep the mobile safeguards for a current owner selecting distinct active
    // schedules. A detached form or a changed workspace cannot authorize a save.
    replace('  function freePanel(d) {', `  const changingSchedules=new WeakSet();
  function canSelect(d,limit) {
    return d?.w?.kind==='Personal' && d.w.owner_id===d.userId && !d.w.suspended &&
      d.userId===session?.user?.id && d.billing?.id===d.w.id && d.billing.role==='Owner' &&
      (d.billing.status==='Expired' || d.billing.status==='Active' && d.billing.plan==='Free') &&
      Number.isSafeInteger(limit) && limit>0 && limit===d.billing.catalog?.find(p=>p.plan==='Free')?.item_limit &&
      d.billing.free_items?.length>limit && !changingSchedules.has(d);
  }
  function freePanel(d) {`);
    span('    if(!owned(d.w) || d.w.kind!==\'Personal\' || !(b.plan===', '    const count=b.free_items.filter',
      "    if(!canSelect(d,limit))return '';\n");
    replace('Choose your five Free payments', "Choose '+limit+' active payments");
    replace('Save my five payments', 'Save selection');
    replace('<form data-billing-free data-limit="', `<form data-billing-free data-workspace="'+safe(d.w.id)+'" data-limit="`);
    replace("      const bill=d.billing.free_items?.find",`      if(!a.isConnected || !canSelect(d,d.billing.catalog?.find(p=>p.plan==='Free')?.item_limit))return;
      const bill=d.billing.free_items?.find`);
    replace("        try {await rpc('remove_free_payment'", "        changingSchedules.add(d);\n        try {await rpc('remove_free_payment'");
    replace("        finally {finish?.();a.disabled=false;}", "        finally {changingSchedules.delete(d);finish?.();a.disabled=false;}");
    span("        const ids=new FormData(f).getAll('payment')", "      } else await submit(intent,f);", `        const d=data,limit=Number(f.dataset.limit),id=f.dataset.workspace;
        if(!f.isConnected || !canSelect(d,limit) || d.w.id!==id)return;
        const ids=new FormData(f).getAll('payment');
        if(ids.length!==limit || new Set(ids).size!==limit || ids.some(id=>!d.billing.free_items.some(item=>item.id===id)))
          throw Error('Choose '+limit+' different payments.');
        const save=f.querySelector('[type=submit]');if(save.disabled)return;
        save.disabled=true;
        changingSchedules.add(d);
        const finish=globalThis.unsavedWork?.begin(f);
        try {
          await rpc('save_free_payments',{p_workspace:id,p_bills:ids});
          finish?.(true);
          if(data===d && session?.user?.id===d.userId){notify('Active payments saved.');await workspace();}
        } finally {changingSchedules.delete(d);finish?.();save.disabled=false;}
`);

    // Render only this verified invoice on Android. No popup, external URL,
    // or native plugin receives invoice HTML or an authentication credential.
    span("      if(action==='proof') {", "    if(action==='go-business') {", `      if(action==='proof')return mobileTransport.openBillingProof(d,row,a);
      if(row.status==='Approved' && row.receipt) {
        const html='<main><h1>Mushavo Budget</h1><h2>Payment receipt</h2><p>'+displayText(row.workspace_name||d.w.name)+
          '</p><p>'+safe(row.plan)+' · '+safe(money(row.amount,row.currency))+' · Approved</p><dl>'+invoiceFacts(row)+'</dl></main>';
        return mobileTransport.printReceipt(d,row,a,html);
      }
      return;
    }
`);
  });
  // Validate the full set before updating even one file.
  for (const [file, body] of output) fs.writeFileSync(file, body);
};

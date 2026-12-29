'use strict';

// Executed in the loopback Chrome frame with the customer's Personal workspace.
async function checkBillSchedule({frame,doc,q,expect,visible,resize,preview},section,codes=['USD','EUR'],excluded='JPY') {
  const dashboard=section==='Dashboard', win=frame.contentWindow;
  if(dashboard) q('[data-cc-add]').click();
  q(dashboard?'[data-cc-schedule]':'[data-add]').click();
  const dialog=q('#dialog[open]'), form=dialog.querySelector('form');
  const input=form.querySelector('.currency-query'), {currency,amount,recurrence}=form.elements;
  const options=()=>[...form.querySelectorAll('[role=option][data-code]')].map(el=>el.dataset.code);
  function search(code) {
    input.focus();
    input.value=code;
    input.dispatchEvent(new win.Event('input',{bubbles:true}));
  }
  input.focus();
  expect(currency.value===codes[0] && options().join(',')===codes.join(','),
    section+' must offer exactly the saved budgeting currencies, default first');
  search(excluded);
  expect(!options().length,section+' search offered an unselected currency');
  input.blur();
  expect(!input.validity.valid && !currency.value,section+' accepted a typed, unselected currency on blur');
  search(codes[1]);
  form.querySelector('[role=option][data-code="'+codes[1]+'"]').click();
  expect(currency.value===codes[1] && amount.dataset.money===codes[1],section+' did not apply a selected currency');

  recurrence.value='Every N months';
  recurrence.dispatchEvent(new win.Event('change',{bubbles:true}));
  for(const width of [1440,320]) {
    await resize(width);
    for(const name of ['recurrence','interval_count','reminder']) {
      const button=form.querySelector('[data-bill-help="'+name+'"]');
      const tip=doc().getElementById(button?.getAttribute('aria-controls'));
      const label=section+' '+name+' help at '+width;
      expect(visible(button) && button.type==='button' && button.getAttribute('aria-label') && tip?.textContent.trim(),label+' needs an accessible explanation');
      const expanded=()=>button.getAttribute('aria-expanded')==='true' && visible(tip);
      if(width===1440) {
        button.dispatchEvent(new win.PointerEvent('pointerenter',{pointerType:'mouse'}));
        expect(expanded(),label+' did not respond to hover');
        button.parentElement.dispatchEvent(new win.PointerEvent('pointerleave',{pointerType:'mouse'}));
        button.focus();
      } else {
        button.dispatchEvent(new win.PointerEvent('pointerdown',{pointerType:'touch',bubbles:true}));
        button.focus();
        button.click();
      }
      expect(expanded() && dialog.scrollWidth<=dialog.clientWidth+1,label+' did not open or overflows the dialog');
      if(excluded==='JPY' && name==='interval_count') {
        if(dashboard && width===1440) await preview('personal-schedule-desktop',1440,950);
        if(!dashboard && width===320) await preview('personal-schedule-mobile',375,900);
      }
      button.dispatchEvent(new win.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
      expect(dialog.open && !visible(tip) && button.getAttribute('aria-expanded')==='false',label+' Escape must dismiss only the explanation');
      button.blur();
      if(win.innerWidth!==width) await resize(width);
    }
  }
  if(dashboard) {
    const destination=form.elements.workspace;
    function switchTo(id) {
      destination.value=id;
      destination.dispatchEvent(new win.Event('change',{bubbles:true}));
      const query=form.querySelector('.currency-query');
      query.focus();
      return query;
    }
    switchTo('owned-family');
    expect(!visible(form.querySelector('[data-bill-help]')) && options().includes(excluded),'Personal restrictions leaked into Family');
    form.querySelector('[data-code="'+excluded+'"]').click();
    switchTo('currency-personal');
    expect(options().join(',')===codes.join(',') && form.elements.currency.value===codes[0] && amount.dataset.money===codes[0] &&
      visible(form.querySelector('[data-bill-help]')),'Returning to Personal kept an unselected Family currency or lost its help');
  }
  const previousConfirm=win.confirm, close=dialog.querySelector('[data-close]');
  let confirms=0;
  try {
    win.confirm=()=>{confirms++;return false;};
    close.click();
    expect(dialog.open && confirms===1 && dialog.querySelector('form')===form &&
      recurrence.value==='Every N months',section+' lost the bill draft when cancelling Close');
    const escape=new win.Event('cancel',{cancelable:true});
    dialog.dispatchEvent(escape);
    expect(escape.defaultPrevented && confirms===2 && dialog.open,section+' ignored Escape cancellation');
    win.confirm=()=>{confirms++;return true;};
    close.click();
    expect(!dialog.open && confirms===3,section+' did not close after confirming discard');
  } finally {win.confirm=previousConfirm;}
}

// Isolate corrections from the source records used by the Cashbook and currency checks.
function personalEditFixture(records,forbidden) {
  const rows=structuredClone(records), due='2026-11-15';
  const insurance=rows.bills.find(b=>b.id==='insurance');
  rows.payments.find(p=>p.id==='electricity-1').method='EFT';
  const rent=rows.payments.find(p=>p.id==='rent-1');
  Object.assign(rent,{method:'EFT',reference:'NOV-RENT',notes:'Monthly transfer',proof_path:'rent-1/receipt.pdf'});
  rows.bills.push({...insurance,id:'purchase-1',name:'Supplies',purchase:true,category:'Other',due_date:due,decimal_value:'25.00'});
  rows.payments.push({id:'purchase-1',bill_id:'purchase-1',method:'Cash',due_date:due,paid_date:due,decimal_value:'25.00'});
  function reply(method,params,allowed,send) {
    function reject() {
      forbidden.push('Unexpected Personal edit: '+method);
      return send('application/json','{"message":"Unexpected Personal edit."}',400);
    }
    if(!allowed) return reject();
    if(method==='save_dashboard_schedule') {
      if(params.p_id!==insurance.id || !params.p_edit || params.p_workspace!==insurance.workspace_id ||
        params.p_currency!==insurance.currency || params.p_due!==insurance.due_date) return reject();
      insurance.name=params.p_name;
      return send('application/json','null');
    }
    const payment=rows.payments.find(p=>p.id===params.p_payment);
    if(!payment) return reject();
    const bill=rows.bills.find(b=>b.id===payment.bill_id);
    const locked=rows.movements.some(m=>m.payment_id===payment.id),revision=payment.edit_revision||0;
    if(method==='personal_payment_edit_info') return send('application/json',JSON.stringify({
      revision,locked,reason:locked?'Linked to Cashbook.':null
    }));
    if(!params.p_request || params.p_revision!==revision || revision ||
      locked && (Number(params.p_amount)!==Number(payment.decimal_value) || params.p_date!==payment.paid_date)) return reject();
    if(bill.purchase) {
      Object.assign(bill,{name:params.p_name,category:params.p_category,decimal_value:params.p_amount,due_date:params.p_date});
      payment.due_date=params.p_date;
    } else if(params.p_name!==null || params.p_category!==null) return reject();
    Object.assign(payment,{decimal_value:params.p_amount,paid_date:params.p_date,method:params.p_method,
      reference:params.p_reference,notes:params.p_notes,edit_revision:revision+1});
    return send('application/json','null');
  }
  return {rows,reply};
}

async function checkPaymentEdits({frame,doc,q,open,change,resize,expect,until,visible,checkFit,preview,exportedReport}) {
  const url='/workspace?workspace=currency-personal&tab=';
  document.cookie='personal_edit_fixture=1; path=/';
  await resize(1440);
  await open(url+'Payments','#bill-list');
  change(q('[data-month]'),'2026-11');
  q('[data-bill-history="insurance"]').click();
  await until(()=>q('[data-history-bill="insurance"]'),'Scheduled bill did not open');
  expect(visible(q('[data-edit-bill="insurance"]')) && !q('[data-edit-payment]'),'An unpaid schedule must offer Edit bill only');
  q('[data-edit-bill="insurance"]').click();
  await until(()=>q('#dialog[open] form[data-form=cc-schedule]'),'Edit bill did not open the schedule');
  const schedule=q('#dialog[open] form[data-form=cc-schedule]');
  expect(schedule?.elements.name.value==='Home insurance' && schedule.elements.key.value==='insurance','Wrong bill opened for editing');
  schedule.elements.name.value='House insurance';
  schedule.requestSubmit();
  await until(()=>q('[data-history-bill="insurance"] h2')?.textContent==='House insurance','Payments did not save the schedule in place');

  const record=id=>'[data-history-installment="'+id+'"][aria-current=true]';
  async function edit(id,width) {
    q('[data-history-back]').click();
    const link='[data-payment-history="'+id+'"]';
    await until(()=>q(link),'Missing payment link for '+id);
    await resize(width);
    q(link).click();
    await until(()=>q(record(id)),'Missing selected payment '+id);
    if(id==='rent-1' || id==='electricity-1') await open(doc().location.href,record(id));
    const button=q(record(id)+' [data-edit-payment="'+id+'"]');
    expect(visible(button) && /edit/i.test(button.textContent),'Missing Edit on the selected payment '+id);
    checkFit('Payment details',width);
    if(id==='rent-1') await preview('personal-payment-details-desktop',1440,1050);
    if(id==='electricity-1') await preview('personal-payment-details-mobile',375,1280);
    button.click();
    const selector='#dialog[open] form[data-form=edit-payment]';
    await until(()=>q(selector),'Edit payment did not open for '+id);
    expect(q('#dialog').scrollWidth<=q('#dialog').clientWidth+1,'Payment editor overflows at '+width);
    return q(selector);
  }
  async function save(form,id,reference) {
    form.elements.reference.value=reference;
    const button=form.querySelector('button[type=submit]');
    button.click();
    expect(button.disabled,'The save button must prevent duplicate payment updates');
    button.click();
    await until(()=>!q('#dialog[open]') && q(record(id))?.textContent.includes(reference),'Payment edit did not refresh '+id);
    const updated=q(record(id));
    expect(/edited/i.test(updated.textContent) && doc().querySelectorAll('[data-history-installment]').length===1,
      'Payment correction missing or duplicated for '+id);
    return updated;
  }

  const rent=await edit('rent-1',1440), fields=rent.elements;
  expect(Number(fields.amount.value)===950 && Number(fields.amount.max)===950 && fields.date.value==='2026-11-01' &&
    fields.method.value==='EFT' && fields.reference.value==='NOV-RENT' && fields.notes.value==='Monthly transfer',
    'Edit payment must preload the saved values and include the selected payment in its limit');
  fields.amount.value='950.01';
  expect(!rent.checkValidity(),'An overpayment was allowed');
  fields.amount.value='900.15';
  fields.date.value='2026-11-02';
  fields.method.value='Card';
  await preview('personal-edit-desktop',1440,950);
  fields.notes.value='Adjusted <rent>';
  const updated=await save(rent,'rent-1','NOV-ADJUSTED');
  expect(['900.15','Card','Adjusted <rent>'].every(value=>updated.textContent.includes(value)) &&
    updated.querySelector('time[datetime="2026-11-02"]') && updated.querySelector('[data-proof="rent-1"]') &&
    q('[data-history-due="2026-11-01"]') && q('[data-edit-bill="rent"]'),
    'Editing rent lost its proof, due period, schedule or payment details');

  const payment=await edit('purchase-1',320);
  expect(!q('[data-edit-bill]') && payment.elements.name.value==='Supplies' && payment.elements.category.value==='Other',
    'One-time purchases need their own name and category, without a second schedule editor');
  await preview('personal-edit-mobile',375,900);
  payment.elements.name.value='School supplies';
  payment.elements.category.value='School';
  payment.elements.amount.value='31.28';
  payment.elements.date.value='2026-11-16';
  await save(payment,'purchase-1','BOOKS');
  expect(q('[data-history-bill="purchase-1"] h2').textContent==='School supplies' &&
    q('[data-history-due="2026-11-16"]').textContent.includes('31.28'),'Purchase correction left the old name, amount or date');

  const linked=await edit('electricity-1',375);
  expect(linked.elements.amount.readOnly && linked.elements.date.readOnly && /cashbook/i.test(q('#dialog').textContent),
    'Cashbook-linked payment must explain its locked values');
  const corrected=await save(linked,'electricity-1','UTILITIES');
  expect(corrected.textContent.includes('40.00') && corrected.querySelector('time[datetime="2026-11-10"]'),
    'A reference edit changed a linked amount or date');

  await open(url+'Reports','.month-bills');
  change(q('[data-month]'),'2026-11');
  const win=frame.contentWindow, original=win.print;
  let printed;
  win.print=()=>{ printed=q('.month-overview').textContent; };
  try {
    q('[data-print]').click();
    await until(()=>printed,'The report did not reach print after checking access');
  } finally { win.print=original; }
  expect(q('.month-metric-recorded').textContent.includes('971.43') && q('.month-metric-remaining').textContent.includes('159.85') &&
    printed?.includes('971.43') && printed.includes('159.85'),'Saved corrections did not reconcile on the report and at print time');
  const {rows}=await exportedReport();
  expect(rows.length===5 && rows.includes('"Apartment rent","2026-11-01","USD","950.00","900.15","49.85"') &&
    rows.includes('"School supplies","2026-11-16","USD","31.28","31.28","0.00"'),'CSV did not reconcile the corrected payments');
  await open(url+'Dashboard','#command-center');
  change(q('[data-month]'),'2026-11');
  expect(q('.cc-metric-money').textContent.includes('1,131.28'),'Dashboard did not refresh the corrected monthly total');
  document.cookie='personal_edit_fixture=; path=/; max-age=0';
  await open(url+'Payments','#bill-list');
}

module.exports={checkBillSchedule,checkPaymentEdits,personalEditFixture};

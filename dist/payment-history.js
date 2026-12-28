'use strict';

const historyDay = new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeZone:'UTC'});
const historyTime = new Intl.DateTimeFormat(undefined,{year:'numeric',month:'short',day:'numeric',hour:'numeric',minute:'2-digit',timeZoneName:'short'});

function historyDate(value, withTime=false) {
  if (!value) return '';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  return '<time datetime="'+safe(value)+'">'+safe((withTime?historyTime:historyDay).format(date))+'</time>';
}

function historyFact(label,formatted) {
  return '<div><dt>'+safe(label)+'</dt><dd>'+(formatted||'<span class="muted">Not recorded</span>')+'</dd></div>';
}

function historyPerson(saved,id,people) {
  if (saved) return displayText(saved);
  const current = people.get(id) || (id && id===session.user.id && accountDisplayName(session.user));
  return current ? displayText(current)+' <small>(current account name)</small>' : '';
}

function canEditPersonalBill(bill) {
  return data.w.kind==='Personal' && bill.workspace_id===data.w.id && workspaceCanRecord(bill);
}

function paymentHistoryEntries(rows,bill,selected,people) {
  const recent=(a,b)=>(b.paid_date||'').localeCompare(a.paid_date||'') ||
    (b.created_at||'').localeCompare(a.created_at||'') || b.id.localeCompare(a.id);
  return [...rows].sort(recent).map(p=>{
    const facts = [
      historyFact('Paid on',historyDate(p.paid_date)),
      historyFact('Paid by',historyPerson(p.payer_name,p.payer,people)),
      historyFact('Recorded on',historyDate(p.created_at,true)),
      historyFact('Recorded by',historyPerson(p.recorder_name,p.recorder,people))
    ];
    if (data.w.kind==='Family') facts.push(historyFact('Responsible when recorded',displayText(p.responsible_name)));
    facts.push(historyFact('Method',displayText(p.method)),historyFact('Reference',displayText(p.reference)));
    if (p.notes) facts.push(historyFact('Payment notes',displayText(p.notes)));
    const proof=proofButton(p,bill);
    const edit=!p.voided_at && canEditPersonalBill(bill) ? action('Edit payment','edit-payment',p.id) : '';
    return '<article data-history-installment="'+safe(p.id)+'" tabindex="-1"'+(p.id===selected?' aria-current="true"':'')+'>'+
      '<div class="history-heading"><h4>'+(p.voided_at?'Corrected · ':'')+money(p.amount,bill.currency)+
      (p.edit_revision>0?' <small class="muted">Edited</small>':'')+'</h4>'+edit+'</div><dl class="history-facts">'+facts.join('')+'</dl>'+
      (proof?'<div class="history-proof">'+proof+'</div>':'')+'</article>';
  }).join('');
}

function paymentHistoryDetail(billId, paymentId) {
  const back='<a class="history-back" data-history-back href="'+safe(workspaceUrl('Payments'))+'">Back to payments</a>';
  const bill=data.bills.find(b=>b.id===billId && b.workspace_id===data.w.id);
  const rows=bill ? data.payments.filter(p=>p.bill_id===bill.id) : [];
  const selected=paymentId ? rows.find(p=>p.id===paymentId) : null;
  if (!bill || (paymentId!==null && !selected)) {
    return back+'<p class="panel" role="status">This payment history is unavailable.</p>';
  }
  const people=new Map((data.roster||[]).map(m=>[m.id,m.name]));
  const isFamily=data.w.kind==='Family';
  const rule=bill.installment_plan?.versions.at(-1);
  const cadence=rule?.renewal_cadence||rule?.cadence||bill.recurrence, interval=rule?.interval_count||bill.interval_count;
  const schedule=cadence==='Every N months'?'Every '+interval+' months':
    cadence==='Every N days'?'Every '+interval+' days':cadence;
  const facts=[
    historyFact(bill.purchase?'Purchase amount':'Amount per due date',money(bill.amount,bill.currency)),
    historyFact('Category',displayText(bill.category)),
    historyFact(bill.purchase?'Purchase date':'First due date',historyDate(bill.due_date))
  ];
  if (!bill.purchase) facts.push(historyFact('Recurrence',displayText(schedule)));
  if (!bill.purchase && cadence!=='Once-off') {
    const renewal=renewalDate(bill);
    facts.push(historyFact('Calculate next due date from',renewal?'Actual payment date':'Scheduled due date'));
    if(renewal && !scheduleIsInactive(bill))facts.push(historyFact(renewal<today()?'Expired':'Next expiry',historyDate(renewal)));
  }
  if (isFamily) facts.push(historyFact('Currently responsible',displayText(bill.responsible?(people.get(bill.responsible)||bill.responsible_name||'Name not recorded'):'Unassigned')));
  if (bill.notes) facts.push(historyFact('Bill notes',displayText(bill.notes)));

  const byDue = groupRows(rows,p=>p.due_date);
  const dates = [...byDue.keys()].sort().reverse();
  const nominal=new URLSearchParams(location.search).get('installment');
  const openDate=selected?.due_date || nominal || dates[0];
  const groups=dates.map(due=>{
    const group=byDue.get(due);
    const effective=recordedEffectiveDate(bill,due,group);
    const o=occurrence(bill,effective,group);
    const open=due===openDate;
    return '<details class="history-group" data-history-due="'+safe(due)+'"'+(open?' open':'')+'><summary>'+
      '<span>Due '+historyDate(effective)+(effective!==due?' · originally '+historyDate(due):'')+'<small>'+group.length+' '+(group.length===1?'payment':'payments')+' · '+safe(occurrenceStatusLabel(o))+'</small></span>'+
      '<span class="history-group-amount"><b>'+money(o.paid,bill.currency)+' recorded</b>'+
      '<small>'+money(o.left,bill.currency)+' remaining</small></span></summary><div data-history-entries>'+
      (open?paymentHistoryEntries(group,bill,paymentId,people):'')+'</div></details>';
  }).join('');
  const saved=bill.installment_plan?.slots.find(s=>s.nominal_due===nominal);
  const due=saved?.effective_due||nominal;
  const openInstallment=!scheduleIsInactive(bill) && !saved?.skipped && due && /^\d{4}-\d\d-\d\d$/.test(due) &&
    monthDates(bill,due.slice(0,7)).includes(due) && installmentSlot(bill,due).nominal===nominal;
  const details=openInstallment ? installmentButton('Open installment due '+due,'installment',bill.id,due) :
    nominal ? '<p role="status">The installment in this link is no longer on the active schedule.</p>' : '';
  const skipped=(bill.installment_plan?.slots||[]).filter(s=>s.skipped).map(s=>'<p>Skipped installment · '+historyDate(s.nominal_due)+'</p>').join('');
  const edit=!bill.purchase && canEditPersonalBill(bill) ? action('Edit bill','edit-bill',bill.id) : '';
  return '<div data-payment-history-detail data-history-bill="'+safe(bill.id)+'">'+back+
    '<section class="panel"><div class="history-heading"><h2>'+displayText(bill.name)+'</h2>'+edit+'</div><dl class="history-facts">'+facts.join('')+'</dl>'+details+skipped+'</section>'+
    '<section class="panel"><h2>Payment history</h2>'+(groups||workspaceEmpty('No payments recorded for this bill yet.'))+'</section></div>';
}

// Keep collapsed due dates lightweight even for schedules with years of installments.
document.addEventListener('toggle',event=>{
  const group=event.target;
  if (!group.open || !group.matches?.('[data-history-due]') || !group.isConnected) return;
  const entries=group.querySelector('[data-history-entries]');
  if (entries.childElementCount) return;
  const id=group.closest('[data-history-bill]').dataset.historyBill;
  const bill=data.bills.find(b=>b.id===id && b.workspace_id===data.w.id);
  if (!bill) return;
  const rows=data.payments.filter(p=>p.bill_id===id && p.due_date===group.dataset.historyDue);
  const people=new Map((data.roster||[]).map(m=>[m.id,m.name]));
  entries.innerHTML=paymentHistoryEntries(rows,bill,new URLSearchParams(location.search).get('payment'),people);
},true);

// Keep the original identity and revision with this dialog, independent of the editable fields.
const paymentEditors = new WeakMap();
function editPaymentDialog(bill,payment,info) {
  const code=bill.currency;
  const amount=decimalAmount(minorUnits(payment.amount,code),code);
  let maximum, due;
  if (!bill.purchase) {
    const rows=data.payments.filter(p=>p.bill_id===bill.id && p.due_date===payment.due_date);
    due=recordedEffectiveDate(bill,payment.due_date,rows);
    const item=occurrence(bill,due,rows);
    maximum=decimalAmount(minorUnits(item.left,code)+minorUnits(amount,code),code);
  }
  const purchaseFields=bill.purchase ?
    field('Purchase name','name','text','maxlength="160" value="'+safe(bill.name)+'"')+
    select('Category','category',[...new Set(['Groceries','Transport','Entertainment',...cats,bill.category])],bill.category) : '';
  const methods=[...new Set(['EFT','Cash','Card','Bank deposit','Other',payment.method])];
  const guidance=info.locked ? safe(info.reason) : bill.purchase ?
    'The purchase total and date will update with this payment.' :
    'For the installment due '+historyDate(due)+'. You can record up to '+money(maximum,code)+' here.';
  modal('Edit payment','<p class="history-edit-summary"><strong>'+displayText(bill.name)+'</strong><br>'+guidance+'</p>'+
    form('edit-payment',purchaseFields+
      amountInput('Amount paid ('+safe(code)+')','amount',code,{value:amount,max:maximum})+
      field('Payment date','date','date','max="'+today()+'" value="'+safe(payment.paid_date)+'"')+
      select('Payment method','method',methods,payment.method)+
      '<label>Reference (optional)<input name="reference" maxlength="160" value="'+safe(payment.reference)+'"></label>'+
      '<label>Payment notes (optional)<textarea name="notes" maxlength="1000">'+safe(payment.notes)+'</textarea></label>'+
      (payment.proof_path?'<small>Your proof will stay attached.</small>':''),'Save changes'));
  const editor=dlg.querySelector('form');
  if (info.locked) {
    editor.elements.amount.readOnly=true;
    editor.elements.date.readOnly=true;
  }
  paymentEditors.set(editor,{scope:data,bill,payment,revision:info.revision,request:crypto.randomUUID()});
}

document.addEventListener('click',async event=>{
  const button=event.target.closest('[data-edit-payment],[data-edit-bill]');
  const detail=button?.closest('[data-history-bill]');
  if (!detail || button.disabled || !data || data.userId!==session?.user?.id) return;
  const scope=data;
  const bill=scope.bills.find(b=>b.id===detail.dataset.historyBill);
  if (!bill || !canEditPersonalBill(bill)) return;
  const current=()=>button.isConnected && data===scope && session?.user?.id===scope.userId && !dlg.open;
  button.disabled=true;
  try {
    if (button.dataset.editBill===bill.id && !bill.purchase) {
      await ensureWorkspaceFeature('command-center');
      if (current()) commandSchedule({b:bill,space:scope.w});
      return;
    }
    const payment=scope.payments.find(p=>p.id===button.dataset.editPayment && p.bill_id===bill.id && !p.voided_at);
    if (!payment) return;
    const info=await rpc('personal_payment_edit_info',{p_payment:payment.id});
    if (!current()) return;
    if (info.revision!==(payment.edit_revision??0)) {
      await workspace();
      notify('This payment changed. Review the latest details before editing.');
      return;
    }
    editPaymentDialog(bill,payment,info);
  } catch (error) {
    if (current() && !redirectSessionError(error)) notify(error.message||'Unable to open this payment. Please try again.');
  } finally { button.disabled=false; }
});

pageForms.set('edit-payment',async (_,v,f)=>{
  const editor=paymentEditors.get(f);
  if (!editor || editor.scope!==data || session?.user?.id!==data?.userId || !canEditPersonalBill(editor.bill)) {
    throw Error('Open this payment again in the current workspace.');
  }
  const {scope,bill,payment,revision,request}=editor;
  const amount=decimalAmount(minorUnits(v.amount.replace(/^\./,'0.'),bill.currency),bill.currency);
  // Older entries can store blank optional fields as null. Preserve those on an unchanged save.
  const optional=key=>v[key]==='' && payment[key]==null ? null : v[key];
  await rpc('edit_personal_payment',{p_payment:payment.id,p_revision:revision,p_request:request,
    p_amount:amount,p_date:v.date,p_method:v.method,p_reference:optional('reference'),p_notes:optional('notes'),
    p_name:bill.purchase?v.name:null,p_category:bill.purchase?v.category:null});
  if (data!==scope || session?.user?.id!==scope.userId) return;
  if (dlg.open && dlg.contains(f)) dlg.close();
  await workspace();
  notify('Payment updated.');
});

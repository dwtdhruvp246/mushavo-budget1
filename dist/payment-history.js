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
  return !bill.archived_at && data.w.kind==='Personal' && bill.workspace_id===data.w.id && workspaceCanRecord(bill);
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
    if(p.voided_at)facts.push(historyFact('Reversed on',historyDate(p.voided_at,true)),
      historyFact('Reversed by',displayText(p.voided_by_name||'Workspace user')),
      historyFact('Reason',displayText(p.void_reason||'Correction')));
    const proof=proofButton(p,bill);
    const reverse=!p.voided_at && !bill.plan_paused && canManagePayment(bill)
      ? action('Reverse payment','reverse-payment',p.id) : '';
    const edit=!p.voided_at && canEditPersonalBill(bill) ? action('Edit payment','edit-payment',p.id) : '';
    return '<article data-history-installment="'+safe(p.id)+'" tabindex="-1"'+(p.id===selected?' aria-current="true"':'')+'>'+
      '<div class="history-heading"><h4>'+(p.voided_at?'Reversed · ':'')+money(p.amount,bill.currency)+
      (p.edit_revision>0?' <small class="muted">Edited</small>':'')+'</h4><div class="row">'+edit+reverse+'</div></div><dl class="history-facts">'+facts.join('')+'</dl>'+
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
    facts.push(historyFact('Calculate next due date from',(rule?.due_basis||bill.due_basis)==='payment'?'Actual payment date':'Scheduled due date'));
    if(renewal && !scheduleIsInactive(bill))facts.push(historyFact(renewal<today()?'Expired':'Next expiry',historyDate(renewal)));
  }
  if (isFamily) facts.push(historyFact('Currently responsible',displayText(bill.responsible?(people.get(bill.responsible)||bill.responsible_name||'Name not recorded'):'Unassigned')));
  if (bill.notes) facts.push(historyFact('Bill notes',displayText(bill.notes)));

  if(bill.archived_at){
    facts.push(historyFact('Deleted on',historyDate(bill.archived_at,true)),
      historyFact('Outstanding balance',bill.archive_cancel?'Cancelled':'Kept where applicable'));
    if(bill.archive_reason)facts.push(historyFact('Reason',displayText(bill.archive_reason)));
  }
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
  const openInstallment=!bill.archived_at && !scheduleIsInactive(bill) && !saved?.skipped && due && /^\d{4}-\d\d-\d\d$/.test(due) &&
    monthDates(bill,due.slice(0,7)).includes(due) && installmentSlot(bill,due).nominal===nominal;
  const details=openInstallment ? installmentButton('Open installment due '+due,'installment',bill.id,due) :
    nominal ? '<p role="status">The installment in this link is no longer on the active schedule.</p>' : '';
  const skipped=(bill.installment_plan?.slots||[]).filter(s=>s.skipped).map(s=>'<p>Skipped installment · '+historyDate(s.nominal_due)+'</p>').join('');
  const edit=!bill.purchase && canEditPersonalBill(bill) ? action('Edit bill','edit-bill',bill.id) : '';
  const manage=canManagePayment(bill);
  const remove=!manage?'':bill.archived_at?
    (bill.purchase?'':action('Restart as new payment','restart-payment',bill.id)):
    action('Delete payment','archive-payment',bill.id);
  const retained=bill.archived_at && !bill.archive_cancel ? retainedInstallments(bill,rows,bill.archive_through) : [];
  const outstanding=retained.length?'<h3>Outstanding installments</h3>'+retained.map(billrow).join(''):'';
  return '<div data-payment-history-detail data-history-bill="'+safe(bill.id)+'">'+back+
    '<section class="panel"><div class="history-heading"><h2>'+displayText(bill.name)+(bill.archived_at?' · Deleted':'')+'</h2><div class="row">'+edit+remove+'</div></div><dl class="history-facts">'+facts.join('')+'</dl>'+details+skipped+outstanding+'</section>'+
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
  await workspace({savedScope:scope,change:'payments'});
  notify('Payment updated.');
});

// Archive the schedule and keep the original bill as the history key.
// A separate correction can reverse one recorded payment, including its debit.
const paymentActions=new WeakMap();
function canManagePayment(bill) {
  return !bill.paused && bill.workspace_id===data.w.id && workspaceCanRecord() &&
    (data.w.kind==='Personal' || (data.w.kind==='Family' && ['Owner','Reviewer'].includes(data.role)));
}
function retainedInstallments(bill,rows,through) {
  if(bill.purchase || bill.archive_cancel)return [];
  const paid=groupRows(rows,p=>p.due_date),dates=new Set();
  // Previously paid future dates can carry a deposit. No unrelated future
  // dates between the cutoff and the deposit should be created.
  for(const [nominal,group] of paid)dates.add(recordedEffectiveDate(bill,nominal,group));
  for(let m=scheduleStart(bill);m<=through.slice(0,7);) {
    for(const date of monthDates(bill,m))if(date<=through)dates.add(date);
    if(bill.recurrence==='Once-off' && !bill.installment_plan)break;
    const n=Number(m.slice(5)),year=Number(m.slice(0,4))+(n===12?1:0);
    if(year>9999)break;
    m=String(year).padStart(4,'0')+'-'+String(n%12+1).padStart(2,'0');
  }
  return [...dates].sort().flatMap(date=>{
    const slot=installmentSlot(bill,date);
    if(bill.installment_plan?.slots.some(s=>s.nominal_due===slot.nominal && s.skipped))return [];
    const item=occurrence(bill,date,paid.get(slot.nominal)||[]);
    return !item.renewal && minorUnits(item.left,bill.currency)>0n ? [item] : [];
  });
}
function archiveDialog(bill) {
  const through=today();
  const items=retainedInstallments(bill,data.payments.filter(p=>p.bill_id===bill.id),through);
  const due=items.reduce((n,item)=>n+minorUnits(item.left,bill.currency),0n);
  const amount=money(decimalAmount(due,bill.currency),bill.currency);
  const options=due>0n?
    '<p>Outstanding '+(items.some(item=>item.estimated)?'(estimated) ':'')+'<b>'+amount+'</b> across '+items.length+
    (items.length===1?' installment':' installments')+'.</p>'+
    '<label>Outstanding balance<select name="balance"><option value="keep" selected>Keep outstanding balance</option>'+
    '<option value="cancel">Cancel outstanding balance</option></select></label>'+
    '<p data-balance-help>These installments will remain payable.</p>'+
    '<label hidden data-cancel-reason>Reason for cancellation<textarea name="reason" minlength="2" maxlength="500" disabled></textarea></label>':
    '<p>No outstanding balance to keep. Expired services add no further charges.</p>';
  modal('Delete payment?',form('archive-payment',
    '<p><strong>'+displayText(bill.name)+'</strong><br>This removes the payment from Active and stops future dates and reminders. '+
    'History, receipts, recorded spending and Cashbook entries stay in place. Funds reserved for removed installments become available again.</p>'+
    options+'<button type="button" data-close>Go back</button>','Delete payment'));
  const f=dlg.querySelector('form');
  paymentActions.set(f,{scope:data,bill,through});
  f.elements.balance?.addEventListener('change',()=>{
    const cancel=f.elements.balance.value==='cancel';
    f.querySelector('[data-cancel-reason]').hidden=!cancel;
    f.elements.reason.disabled=!cancel;
    f.elements.reason.required=cancel;
    f.querySelector('[data-balance-help]').textContent=cancel?
      'The remaining balance will be cancelled. This cannot be undone. Your reason will stay in the history.':
      'These installments will remain payable.';
  });
}
function reversePaymentDialog(bill,payment) {
  const keeps=bill.archived_at && (bill.archive_cancel||bill.purchase);
  const effect=bill.purchase?'This purchase will stop counting as spending.':
    keeps?'This will not reopen the cancelled balance.':'The amount due or next renewal will be recalculated.';
  modal('Reverse payment?',form('reverse-payment',
    '<p><strong>'+displayText(bill.name)+' · '+money(payment.amount,bill.currency)+'</strong><br>Paid '+historyDate(payment.paid_date)+'</p>'+
    '<p>This corrects the recorded amount in reports and reverses your linked Cashbook entry, if any. '+effect+
    ' No money will be transferred. The original entry, proof and reason stay in history.</p>'+
    '<label>Reason for reversal<textarea name="reason" required minlength="3" maxlength="500"></textarea></label>'+
    '<button type="button" data-close>Go back</button>','Reverse payment'));
  paymentActions.set(dlg.querySelector('form'),{scope:data,bill,payment});
}
document.addEventListener('click',async event=>{
  const button=event.target.closest?.('[data-archive-payment],[data-restart-payment],[data-reverse-payment]');
  if(!button || button.disabled || !data || data.userId!==session?.user?.id || dlg.open)return;
  const scope=data, id=button.closest('[data-history-bill]')?.dataset.historyBill;
  const bill=scope.bills.find(b=>b.id===id);
  if(!bill || !canManagePayment(bill))return;
  if(button.dataset.archivePayment===id && !bill.archived_at)return archiveDialog(bill);
  if(button.dataset.restartPayment===id && bill.archived_at && !bill.purchase) {
    button.disabled=true;
    try{
      await ensureWorkspaceFeature('command-center');
      if(data===scope && session?.user?.id===scope.userId && button.isConnected && !dlg.open)
        commandSchedule({b:bill,space:scope.w,restart:true});
    }catch(e){if(data===scope)notify(e.message);}
    finally{button.disabled=false;}
    return;
  }
  const p=scope.payments.find(row=>row.bill_id===id && row.id===button.dataset.reversePayment && !row.voided_at);
  if(p && !bill.plan_paused)reversePaymentDialog(bill,p);
});
async function savePaymentAction(type,v,f) {
  const ctx=paymentActions.get(f);
  if(!ctx || ctx.scope!==data || data.userId!==session?.user?.id || !canManagePayment(ctx.bill))
    throw Error('Open the payment again in this workspace.');
  const reason=(v.reason||'').trim(),cancel=v.balance==='cancel';
  if(reason.length<(ctx.payment?3:cancel?2:0))throw Error('Enter a reason before continuing.');
  if(ctx.payment)await rpc('reverse_payment',{p_workspace:data.w.id,p_payment:ctx.payment.id,p_reason:reason});
  else await rpc('archive_payment_schedule',{p_workspace:data.w.id,p_bill:ctx.bill.id,p_through:ctx.through,
    p_cancel:cancel,p_reason:cancel?reason:null});
  if(data!==ctx.scope || session?.user?.id!==ctx.scope.userId)return;
  if(dlg.open && dlg.contains(f))dlg.close();
  await workspace({savedScope:ctx.scope,change:'payments'});
  notify(ctx.payment?'Payment reversed. The original entry is in history.':'Payment deleted. History kept.');
}
pageForms.set('archive-payment',savePaymentAction);
pageForms.set('reverse-payment',savePaymentAction);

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
    return '<article data-history-installment="'+safe(p.id)+'" tabindex="-1"'+(p.id===selected?' aria-current="true"':'')+'>'+
      '<h4>'+(p.voided_at?'Corrected · ':'')+money(p.amount,bill.currency)+'</h4><dl class="history-facts">'+facts.join('')+'</dl>'+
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
  const schedule=bill.recurrence==='Every N months'?'Every '+bill.interval_count+' months':
    bill.recurrence==='Every N days'?'Every '+bill.interval_count+' days':bill.recurrence;
  const facts=[
    historyFact(bill.purchase?'Purchase amount':'Amount per due date',money(bill.amount,bill.currency)),
    historyFact('Category',displayText(bill.category)),
    historyFact(bill.purchase?'Purchase date':'First due date',historyDate(bill.due_date))
  ];
  if (!bill.purchase) facts.push(historyFact('Recurrence',displayText(schedule)));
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
  return '<div data-payment-history-detail data-history-bill="'+safe(bill.id)+'">'+back+
    '<section class="panel"><h2>'+displayText(bill.name)+'</h2><dl class="history-facts">'+facts.join('')+'</dl>'+details+skipped+'</section>'+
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

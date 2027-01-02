'use strict';
const sections=['Dashboard','Payments','Cashbook','Family & Members','Reports','Subscription','Settings','Support'];
const tab=()=>new URLSearchParams(location.search).get('tab')||workspaceHome(data?.w.kind);
let workspaceDay=today(),followCurrentMonth=true,calendarVisit;
let month=workspaceDay.slice(0,7),filter='All statuses',search='',currency=defaultBudgetingCurrency;
function datesFor(b,m){let start=b.due_date.slice(0,7),d=b.schedule_day ?? Number(b.due_date.slice(8)),n=(+m.slice(0,4)- +start.slice(0,4))*12+(+m.slice(5)- +start.slice(5)),k={'Once-off':0,Monthly:1,Quarterly:3,Yearly:12,'Every N months':Number(b.interval_count)}[b.recurrence];if(n<0||(!k&&n)||(k&&n%k))return null;return m+'-'+String(Math.min(d,new Date(+m.slice(0,4),+m.slice(5),0).getDate())).padStart(2,'0')}
function baseMonthDates(b,m){if(b.paused)return [];if(b.recurrence!=='Every N days'){let d=datesFor(b,m);return d?[d]:[]}let start=Date.parse(b.due_date),lo=Date.parse(m+'-01'),end=new Date(lo);end.setUTCMonth(end.getUTCMonth()+1);let inc=b.interval_count*86400000,first=start+Math.max(0,Math.ceil((lo-start)/inc))*inc,ds=[];for(let x=first;x<end.getTime();x+=inc)ds.push(new Date(x).toISOString().slice(0,10));return ds}
function scheduleStart(bill) {
  return (bill.installment_plan?.slots||[]).reduce((start,slot)=>slot.effective_due<start?slot.effective_due:start,bill.due_date).slice(0,7);
}
function installmentSlot(bill,effective) {
  const plan=bill.installment_plan;
  if (!plan) return {nominal:effective,amount:bill.amount};
  const override=plan.slots.find(slot=>slot.effective_due===effective && !slot.skipped);
  if (override) return {nominal:override.nominal_due,amount:override.amount,estimated:override.estimated};
  const version=plan.versions.filter(v=>v.starts<=effective).at(-1);
  return {nominal:effective,amount:version?.amount??bill.amount,estimated:version?.estimated};
}
// A payment-based rule has just one pending date. Only a server-confirmed
// payment advances it. Past installments keep their original receipt keys.
function renewalDate(bill) {
  if(bill.archived_at)return null;
  const plan=bill.installment_plan, rule=plan?.versions.at(-1);
  if ((rule?.due_basis||bill.due_basis)!=='payment') return null;
  const nominal=rule?.renewal_due||rule?.first_due||bill.due_date;
  const date=plan?.slots.find(s=>s.nominal_due===nominal)?.effective_due||nominal;
  return bill.business_repeat_through && date>bill.business_repeat_through ? null : date;
}
function monthDates(bill,period) {
  const dates=plannedMonthDates(bill,period);
  if(!bill.archived_at)return dates;
  return dates.filter(date=>{
    const nominal=installmentSlot(bill,date).nominal;
    const saved=bill.installment_plan?.slots.find(o=>o.nominal_due===nominal);
    if(saved?.has_history)return true;
    const basis=bill.installment_plan?.versions.filter(v=>v.starts<=nominal).at(-1)?.due_basis||bill.due_basis;
    return !bill.archive_cancel && basis!=='payment' && date<=bill.archive_through;
  });
}
function plannedMonthDates(bill,period) {
  const plan=bill.installment_plan;
  if (!plan && bill.due_basis==='payment') {
    const date=renewalDate(bill);
    return !bill.paused && date?.slice(0,7)===period ? [date] : [];
  }
  if (!plan) return baseMonthDates(bill,period);
  if (bill.paused) return [];
  const dates=new Set(), saved=new Set(plan.slots.map(s=>s.nominal_due));
  for (let i=0;i<plan.versions.length;i++) {
    const v=plan.versions[i],end=plan.versions[i+1]?.starts;
    if(v.starts.slice(0,7)>period || (end && end.slice(0,7)<period))continue;
    if (v.due_basis==='payment') {
      const day=v.renewal_due||v.first_due;
      if(day.slice(0,7)===period && (!end||day<end) && !saved.has(day))dates.add(day);
      continue;
    }
    const rule={due_date:v.first_due,schedule_day:v.anchor_day,recurrence:v.cadence,interval_count:v.interval_count};
    for(const day of baseMonthDates(rule,period))
      if(day>=v.first_due && day>=v.starts && (!end||day<end) && !saved.has(day))dates.add(day);
  }
  for(const s of plan.slots)if(!s.skipped && s.effective_due.slice(0,7)===period)dates.add(s.effective_due);
  return [...dates].sort();
}
// Wait for the signed-in policy check and a completed Dashboard visit, in either order.
// Only the server can decide whether a reminder is due for this member and workspace.
globalThis.reminderPrompt = (() => {
  const dismissed=new Set();
  let owner, page, timer;
  function current(s) {
    return s && s===page && owner===s.user && s.scope===data && s.visit===workspaceVisit &&
      calendarVisit===s.visit && data.generation===loadGeneration && s.id===data.w.id &&
      data.userId===owner && owner===session?.user?.id && session.access_token &&
      session.appAccess?.customer===true && !session.appAccess.staff_mfa_required &&
      !data.w.suspended && isWorkspaceRoute() && tab()==='Dashboard' &&
      new URLSearchParams(location.search).get('workspace')===s.id;
  }
  function visible(s) {
    return current(s) && !document.hidden && !document.prerendering && !window.phoneLock?.blocked?.();
  }
  function open(s) {
    return !!s?.panel?.isConnected && dlg.open && dlg.contains(s.panel);
  }
  function available(s) {
    return visible(s) && !dlg.open && !document.querySelector('dialog[open], .drawer-open, [aria-busy="true"]') &&
      !globalThis.unsavedWork?.hasPending() &&
      !document.activeElement?.matches?.('input,textarea,select,[contenteditable="true"]');
  }
  function leave() {
    if (open(page)) dlg.close();
    page=null;
    if (timer!==undefined) clearTimeout(timer);
    timer=undefined;
  }
  function reset() {
    leave();
    owner=null;
    dismissed.clear();
  }
  function status(s,later) {
    return rpc('reminder_prompt',{p_workspace:s.id,p_later:later},{
      signal:globalThis.AbortSignal?.timeout?.(12000),priority:later?'auto':'low'
    });
  }
  function waitUntilDue(s,result) {
    const delay=Date.parse(result?.remind_at)-Date.parse(result?.server_time);
    if (!(delay>0 && delay<=72*3600000+1000)) return false;
    clearTimeout(timer);
    dismissed.delete(s.key);
    timer=setTimeout(()=>{if(current(s))void check(s);},delay+50);
    return true;
  }
  async function later(s) {
    if (!visible(s) || !open(s) || s.saving) return;
    s.saving=true;
    const buttons=s.panel.querySelectorAll('button'), error=s.panel.querySelector('[role="alert"]');
    for (const button of buttons) button.disabled=true;
    s.panel.setAttribute('aria-busy','true');
    error.hidden=true;
    try {
      const result=await status(s,true);
      if (!current(s)) return;
      const enabled=result?.status==='enabled';
      if (result?.show!==false || (!enabled && !waitUntilDue(s,result))) throw Error();
      if (open(s)) {
        dlg.close();
        notify(enabled?'Email reminders are already on.':'We’ll ask again in 3 days if email reminders are still off.');
      }
    } catch {
      if (!open(s) || !current(s)) return;
      error.textContent='Couldn’t save your choice. Check your connection and try again.';
      error.hidden=false;
    } finally {
      s.saving=false;
      s.panel.removeAttribute('aria-busy');
      for (const button of buttons) button.disabled=false;
    }
  }
  function present(s,state) {
    const pending=state==='pending', family=s.scope.w.kind==='Family';
    const title=pending?'Finish setting up email reminders':'Get bill reminders by email';
    const text=family?'Get reminders for bills assigned to you in <strong dir="auto">'+safe(workspaceLabel(s.scope.w))+'</strong>.':
      'Get an email when a bill in your Personal budget is coming due.';
    const next=pending?'Enter the code we sent you to finish turning on reminders.':
      'Choose a delivery time and verify your email in Settings.';
    modal(title,'<section data-reminder-prompt><p>'+text+' '+next+'</p>'+
      '<p class="error" role="alert" hidden></p><div class="row">'+
      '<button type="button" class="primary" data-reminder-setup>'+(pending?'Finish verification':'Turn on email reminders')+'</button>'+
      '<button type="button" data-reminder-later>Remind me later</button></div>'+
      '<p class="muted">If you choose later, we’ll ask again in 3 days only if reminders are still off.</p></section>');
    dismissed.add(s.key);
    s.panel=dlg.querySelector('[data-reminder-prompt]');
    s.panel.querySelector('[data-reminder-later]').addEventListener('click',()=>later(s));
    const setup=s.panel.querySelector('[data-reminder-setup]');
    setup.addEventListener('click',()=>{
      if (!visible(s) || !open(s) || s.saving) return;
      dlg.close();
      history.pushState(null,'',reminderSettingsUrl(s.id));
      void showWorkspaceSection({navigation:true,scrollTop:true});
    });
    setup.focus();
  }
  async function check(s) {
    if (!visible(s) || s.reading || s.saving || globalThis.navigator?.onLine===false) return;
    const reviewing=open(s);
    if (!reviewing && (dismissed.has(s.key) || !available(s))) return;
    s.reading=true;
    try {
      const result=await status(s,false);
      if (!visible(s) || s.saving || reviewing!==!!open(s)) return;
      if (result?.show===false) {
        if (reviewing) dlg.close();
        waitUntilDue(s,result);
      } else if (result?.show===true && ['disabled','expired','pending'].includes(result.status) &&
                 !result.remind_at && !reviewing && available(s)) present(s,result.status);
    } catch { /* A failed check must never interrupt the Dashboard. */ }
    finally { s.reading=false; }
  }
  document.addEventListener('visibilitychange',()=>{if(!document.hidden && page)void check(page);});
  globalThis.window?.addEventListener?.('online',()=>{if(page)void check(page);});
  return Object.freeze({
    visit(scope) {
      const {w,userId}=scope;
      if (!userId || !['Personal','Family'].includes(w.kind) ||
          (w.kind==='Personal' && w.owner_id!==userId)) return;
      page={scope,user:userId,id:w.id,key:userId+'/'+w.id,visit:workspaceVisit};
      void check(page);
    },
    policyReady(user) {
      if (!user || user!==session?.user?.id) return;
      owner=user;
      if (page) void check(page);
    },
    leave,reset
  });
})();

function reminderSettingsUrl(workspaceId) {
  return workspaceUrl('Settings',workspaceId)+'&reminders=verify';
}
function billReminderSetup(workspaceId) {
  return '<p class="cc-wide">To receive reminder emails, verify your email for this workspace. '+
    '<a data-reminder-settings-link href="'+safe(reminderSettingsUrl(workspaceId))+'" target="_blank" rel="noopener">Open email reminder settings (new tab)</a></p>';
}
function installmentButton(label,action,bill='',date='') {
  return '<button type="button" data-planner="'+safe(action)+'" data-item="'+safe(bill)+'" data-day="'+safe(date)+'">'+safe(label)+'</button>';
}
document.addEventListener('click',async event=>{
  const goals=event.target.closest?.('[data-savings-goals]');
  if (goals && data?.w && data.w.kind!=='Business') {
    const scope=data;
    goals.disabled=true;
    try {
      await ensureWorkspaceFeature('savings-goals');
      if (scope===data && goals.isConnected && !dlg.open) await savingsGoals.open();
    } catch(error) { if(scope===data && !redirectSessionError(error))notify(error.message); }
    finally {goals.disabled=false;}
    return;
  }
  const button=event.target.closest?.('[data-planner]');
  if(!button?.dataset?.planner || !data?.w || data.w.kind==='Business')return;
  const scope=data;
  try {
    await ensureWorkspaceFeature('budget-planner');
    if(scope===data)await budgetPlanner.open(button.dataset.planner,button.dataset.item,button.dataset.day);
  } catch(error){notify(error.message);}
});
function groupRows(rows, keyFor) {
  const groups = new Map();
  for (const row of rows) {
    const key = keyFor(row);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return groups;
}

// Build an index for this render so every due date sees the same payment snapshot and local day.
function occurrenceLookup() {
  const rowsByDate = groupRows(data.payments, row => row.bill_id + '/' + row.due_date);
  const asOf = Date.parse(today());
  return (bill, date) => occurrence(bill, date, rowsByDate.get(bill.id + '/' + installmentSlot(bill,date).nominal) || [], asOf);
}

function scheduleIsInactive(bill) {
  return Boolean(bill?.paused || bill?.plan_paused);
}
function recordedEffectiveDate(bill, nominal, rows) {
  const slot = bill.installment_plan?.slots.find(item => item.nominal_due === nominal);
  return slot?.effective_due || rows.find(row => !row.voided_at && row.effective_due)?.effective_due ||
    rows.find(row => row.effective_due)?.effective_due || nominal;
}
function recordedMonthOccurrences(bill, period, paymentsForBill, asOf = Date.parse(today())) {
  const byNominal = groupRows(paymentsForBill.filter(row => !row.voided_at), row => row.due_date);
  const items = [];
  for (const [nominal, rows] of byNominal) {
    const date = recordedEffectiveDate(bill, nominal, rows);
    if (date.slice(0,7) === period) items.push({...occurrence(bill,date,rows,asOf), nominal});
  }
  return items;
}
function monthOccurrences(m, code, lookup = occurrenceLookup()) {
  const bills = data.bills.filter(bill => bill.currency === code);
  const recorded = new Map();
  for (const bill of bills) if (scheduleIsInactive(bill)) recorded.set(bill.id, []);
  if (recorded.size) {
    for (const row of data.payments) recorded.get(row.bill_id)?.push(row);
  }
  return bills.flatMap(bill => recorded.has(bill.id)
    ? recordedMonthOccurrences(bill, m, recorded.get(bill.id))
    : monthDates(bill, m).map(date => lookup(bill,date))).sort((a,b) => a.d.localeCompare(b.d));
}
function monthlyTotals(occurrences, code=currency) {
  let due = 0n, paid = 0n, remaining = 0n;
  for (const item of occurrences) {
    due += minorUnits(item.expired ? item.paid : item.b.amount,code);
    paid += minorUnits(item.paid,code);
    if (!item.expired) remaining += minorUnits(item.left,code);
  }
  return {due:decimalAmount(due,code), paid:decimalAmount(paid,code), remaining:decimalAmount(remaining,code)};
}
function occurrence(b,d,rows,asOf = Date.parse(today())) {
  const terms=installmentSlot(b,d);
  if(b.installment_plan)b={...b,amount:terms.amount};
  rows=(rows || data.payments.filter(p=>p.bill_id===b.id && p.due_date===terms.nominal)).filter(p=>!p.voided_at);
  const paidUnits = rows.reduce((sum,p) => sum + minorUnits(p.amount,b.currency),0n);
  const basis=b.installment_plan?.versions.filter(v=>v.starts<=terms.nominal).at(-1)?.due_basis||b.due_basis;
  const released=!!b.archived_at && (b.archive_cancel || b.purchase || basis==='payment');
  // A cancelled balance changes what is due, never what was paid.
  const closedShort=released && paidUnits<minorUnits(b.amount,b.currency);
  if(released)b={...b,amount:decimalAmount(paidUnits,b.currency)};
  const outstanding = minorUnits(b.amount,b.currency) - paidUnits;
  const leftUnits = outstanding > 0n ? outstanding : 0n;
  const days = (Date.parse(d) - asOf) / 86400000;
  const inactive = scheduleIsInactive(b);
  const renewal=basis==='payment';
  const past = !inactive && leftUnits > 0n && days < 0;
  const expired = past && renewal, overdue = past && !renewal;
  return {b,d,nominal:terms.nominal,estimated:terms.estimated,rows,paid:decimalAmount(paidUnits,b.currency),left:decimalAmount(leftUnits,b.currency),overdue,
    renewal,expired,closedShort,status:!leftUnits ? 'Paid' : expired ? 'Expired' : paidUnits ? 'Partial' : inactive ? 'Unpaid' : overdue ? 'Overdue' : days <= (b.reminder ?? 3) ? 'Due soon' : 'Upcoming'};
}
function occurrenceStatusLabel(item) {
  if(item.closedShort){
    if(!item.rows.length)return 'Reversed · Deleted';
    return item.renewal?'Part paid · Renewal ended · Deleted':'Part paid · Balance cancelled · Deleted';
  }
  if(item.b.archived_at)return item.status+' · Deleted';
  if (scheduleIsInactive(item.b)) return item.status + (item.b.paused ? ' · Schedule removed' : ' · Paused by plan');
  if (item.expired) return item.rows.length ? 'Expired · Part paid' : 'Expired';
  const status=item.status === 'Partial' && item.overdue ? 'Partial · Overdue' : item.status;
  return item.estimated ? 'Estimate · '+status : status;
}
function personalCurrencyWorkspace() {
  return data.spaces?.find(w=>w.kind==='Personal' && w.owner_id===session.user.id);
}
function myBudgetingCurrencies() {
  const home=personalCurrencyWorkspace() || data.w;
  return budgetingCurrencyCodes(home.currency, home.additional_currencies);
}
function billCurrencyPicker(space, selected=space.currency, editing=false) {
  const personal=space.kind==='Personal';
  const codes=personal ? budgetingCurrencyCodes(space.currency,space.additional_currencies) : myBudgetingCurrencies();
  // Keep the saved currency when reopening an old bill, even if the budget has changed.
  const code=!selected || (personal && !editing && !codes.includes(selected)) ? space.currency : selected;
  return currencyPicker('Bill currency','currency',code,codes,{budgetOnly:personal});
}
const billTimingHelp = {
  recurrence:['recurrence','Choose how often the bill is due. Once-off creates one due date. For a custom schedule, choose Every N days or Every N months.'],
  interval_count:['the custom interval','This number replaces N in custom schedules. Enter 2 to repeat every two days or every two months, depending on your choice.'],
  reminder:['reminder days','Enter 3 to start reminders three days before the bill is due, or 0 for the due date only. If enabled, emails repeat daily until you pay or reach the due date.']
};
function billTimingField(name,control) {
  const [label,help]=billTimingHelp[name], id='bill-help-'+name;
  return `<div class="bill-timing">${control}
    <button type="button" data-bill-help="${name}" aria-label="About ${label}" aria-controls="${id}" aria-describedby="${id}" aria-expanded="false">i</button>
    <small hidden id="${id}">${help}</small></div>`;
}
function dueBasisHint(basis) {
  return basis==='payment'
    ? 'The next period starts on the date you finish paying. Missed periods do not add charges. Paying early restarts the period immediately.'
    : 'Dates stay fixed even if you pay late. Unpaid amounts carry forward.';
}
function dueBasisSelect(basis,locked=false) {
  const payment=basis==='payment';
  return '<label>Calculate next due date from<select name="due_basis" aria-describedby="due-basis-hint"'+(locked?' disabled':'')+'>'+
    '<option value="scheduled"'+(payment?'':' selected')+'>Scheduled due date</option>'+
    '<option value="payment"'+(payment?' selected':'')+'>Actual payment date</option></select></label>'+
    '<small id="due-basis-hint" aria-live="polite">'+dueBasisHint(basis)+'</small>';
}
function dueBasisField(cadence,basis,locked=false) {
  return '<div class="cc-wide" data-due-basis'+(locked?' data-locked':'')+
    (cadence==='Once-off'?' hidden>': '>'+dueBasisSelect(basis,locked))+'</div>';
}
// The Payments and supplier forms start with a once-off bill. Never submit a
// previous renewal choice when changing back to once-off or matching an approval.
document.addEventListener('change',event=>{
  const el=event.target, f=el.form;
  if(!['bill','cc-schedule','bp-edit','biz-record'].includes(f?.dataset?.form))return;
  if(el.name==='due_basis') {
    f.querySelector('#due-basis-hint').textContent=dueBasisHint(el.value);
    const anchor=f.querySelector('[data-anchor-day]');
    if(anchor) {
      anchor.hidden=el.value==='payment';
      anchor.querySelector('input').disabled=anchor.hidden;
    }
    return;
  }
  if(!['recurrence','cadence'].includes(el.name))return;
  const section=f.querySelector('[data-due-basis]');
  if(!section)return;
  section.hidden=el.disabled || el.value==='Once-off';
  if(!section.hidden && !section.firstElementChild) section.innerHTML=dueBasisSelect('scheduled');
  const basis=section.querySelector('select');
  if(basis)basis.disabled=section.hidden || section.hasAttribute('data-locked');
  const custom=f.querySelector('[data-custom-interval]');
  if(custom) {
    custom.hidden=el.disabled || !el.value.startsWith('Every N');
    const count=custom.querySelector('input');
    count.disabled=custom.hidden;
    count.max=el.value==='Every N months'?'120':'3650';
  }
});
function showBillHelp(button,open) {
  button.nextElementSibling.hidden=!open;
  button.setAttribute('aria-expanded',String(open));
  if (!open) delete button.dataset.pinned;
}
function setupBillHelp(space) {
  for (const button of dlg.querySelectorAll?.('[data-bill-help]') || []) {
    button.hidden=space.kind!=='Personal';
    button.addEventListener('pointerenter',event=>{if(event.pointerType==='mouse')showBillHelp(button,true);});
    button.parentElement.addEventListener('pointerleave',()=>{if(!button.matches(':focus'))showBillHelp(button,false);});
    button.addEventListener('focus',()=>showBillHelp(button,true));
    button.addEventListener('blur',()=>showBillHelp(button,false));
    button.addEventListener('click',()=>{
      button.focus();
      if (button.dataset.pinned) showBillHelp(button,false);
      else { button.dataset.pinned='true'; showBillHelp(button,true); }
    });
  }
}
document.addEventListener('keydown',event=>{
  if (event.key!=='Escape' || event.defaultPrevented || !dlg?.open) return;
  // A hovered explanation can be open while keyboard focus is on the dialog's Close button.
  for (const button of dlg.querySelectorAll('[data-bill-help][aria-expanded="true"]')) {
    event.preventDefault();
    showBillHelp(button,false);
  }
});
function workspaceCurrencies() {
  const codes = new Set([data.w.currency, ...myBudgetingCurrencies()]);
  for (const bill of tab()==='Dashboard' ? (data.commandPersonal?.bills || []) : []) if (currencies.has(bill.currency)) codes.add(bill.currency);
  for (const group of ['bills','accounts','movements','budgets','requests']) {
    for (const row of data[group] || []) if (currencies.has(row.currency)) codes.add(row.currency);
  }
  return [data.w.currency,...[...codes].filter(c=>c!==data.w.currency).sort()];
}
function settingsCard(title,icon,body) {
  return '<section class="panel settings-card"><header class="settings-card-head"><span class="settings-icon">'+staffIcon(icon)+
    '</span><h2>'+safe(title)+'</h2></header><div class="settings-card-body">'+body+'</div></section>';
}
function closureSettings() {
  const w=data.w,owner=w.owner_id===session.user.id;
  const membership=w.kind==='Personal'?'':'<div class="settings-risk"><div><strong>'+safe(w.name||w.kind)+'</strong>'+
    '<p>'+(owner?'Review ownership and transfer options for this workspace.':'Review leaving this workspace. You keep your account and other workspaces.')+'</p></div>'+
    '<button type="button" data-closure="membership" data-key="'+safe(w.id)+'">'+(owner?'Review ownership':'Review leaving')+'</button></div>';
  return '<section class="closure-entry"><h2>Danger zone</h2>'+membership+
    '<div class="settings-risk"><div><strong>Entire account</strong><p>Deleting your account affects all workspaces you own. You have 15 days to cancel a scheduled deletion.</p></div>'+
    '<button type="button" data-closure="open">Review deletion and requests</button></div></section>';
}
function budgetingCurrencyForm(home) {
  return form('account-currencies',currencyPreferencesFields(home.currency,home.additional_currencies,'Country, name or code'),'Save my currencies');
}
function sharedCurrencyForm(w) {
  return form('workspace-currency',currencyPicker('Workspace default','currency',w.currency,myBudgetingCurrencies()),'Save Family default');
}
function workspaceSettings() {
  const home=personalCurrencyWorkspace(),w=data.w,business=w.kind==='Business',family=w.kind==='Family';
  const owner=w.owner_id===session.user.id && data.role==='Owner',active=workspaceAccessLabel(w)==='Active';
  const mobileAlerts=window.androidPush?.link('settings')||'';
  const inbox=mobileAlerts?'':'<button type="button" data-workspace-bell>Notification inbox</button>';
  const invitations=w.kind==='Personal'&&w.owner_id===session.user.id?
    '<button type="button" data-invitation-settings>Invitations</button>':'';
  const account=settingsCard('My account','users',
    '<p class="settings-identity"><span>Signed in as</span><strong>'+displayText(session.user?.email||'')+'</strong></p>'+
    '<div class="settings-actions">'+(typeof userAccounts!=='undefined' && userAccounts?.customer()?
      '<button type="button" data-manage-accounts aria-haspopup="dialog">Manage accounts</button>':'')+
      btn('Request password reset','/forgot-password')+'<button type="button" data-signout>Sign out</button></div>'+
    (globalThis.mushavoTheme?.control()||'')+
    '<div class="settings-links"><a href="/privacy#requests">Privacy and account data requests</a><a href="/terms">Terms of use</a>'+
    (data.staff?.length?'<a href="/admin">Open platform console</a>':'')+'</div>');
  const alerts=business?settingsCard('My notifications','clock',
    !w.suspended&&w.paid_through?'<p>Choose how you receive updates for this company.</p><div class="settings-actions">'+
      '<button type="button" data-alert-settings="personal">Notification preferences</button>'+inbox+'</div>':
      '<p>Company notifications are unavailable until this workspace is active.</p>'):
    settingsCard(family?'Bill reminders':'My notifications','clock','<p>'+(family?'You receive reminders only for Family bills assigned to you.':'Set your bill reminder time and manage workspace invitations.')+'</p>'+
      '<div class="settings-actions">'+installmentButton('Email reminder settings','reminders')+inbox+invitations+'</div>');
  const personal=account+alerts+mobileAlerts+(window.phoneLock?.link('settings')||'')+
    settingsCard('My data','plans','<p>Save a private copy of your account and financial history. Attachments are excluded.</p>'+
      '<button type="button" data-closure="data">Download my data</button>');
  let preferences=home?settingsCard('My budgeting currencies','finance',
    '<p>Your default currency applies to Personal and Family estimates. '+(business?'Company reporting and records keep their own currencies.':'Existing amounts keep their original currencies.')+'</p>'+
    budgetingCurrencyForm(home)):'';
  if(family) {
    preferences+=settingsCard('Shared workspace currency','workspaces',
      '<p class="settings-identity"><span>Family workspace</span><strong>'+displayText(w.name||'Family')+'</strong></p>'+
      (owner&&active?'<p>Choose the starting currency for new entries by everyone in this Family.</p>'+sharedCurrencyForm(w):
        '<p>Workspace default · '+safe(w.currency)+'</p><p>Only the owner can change this currency while the Family plan is active.</p>')+
      '<div class="settings-links"><a href="'+safe(workspaceUrl('Family & Members',w.id))+'">Family &amp; Members</a></div>');
  }
  if(business) {
    const manage=owner&&active&&w.business_setup_complete!==false;
    const controls=manage?'<div class="settings-links"><a href="'+safe(workspaceUrl('Settings',w.id)+'&company=details')+'">Company details</a>'+
      '<a href="'+safe(workspaceUrl('Team',w.id))+'">Team access</a></div>'+
      '<p>Choose who receives approval requests and supplier bill alerts.</p><button type="button" data-alert-settings="routing">Company routing</button>':
      !active?'<p>Company changes are unavailable while the workspace is inactive.</p>':
      owner?'<a href="'+safe(workspaceUrl('Overview',w.id))+'">Continue company setup</a>':
      '<p>The owner manages company details, team access and notification routing.</p>';
    const branding=typeof companyIdentity==='undefined'?'':companyIdentity.settings(w);
    preferences+=settingsCard('Company settings','workspaces',branding+
      '<p class="settings-identity">'+(branding?'':'<span>'+safe(w.name||'Business')+'</span>')+
      '<strong>Reporting currency · '+safe(w.currency)+'</strong></p>'+controls);
  }
  return '<div class="settings-layout"><div class="settings-column">'+personal+
    (preferences?'</div><div class="settings-column">'+preferences:'')+closureSettings()+'</div></div>';
}
function exchangeContents(lookup) {
  const selected=myBudgetingCurrencies();
  if(data.ratesLoading) return '<p class="panel" role="status">Loading exchange rates…</p>';
  return exchangeMonthPanel(month,selected,selected[0],data.rateSnapshot,{converter:true,lookup});
}
async function loadWorkspaceRates(generation, codes) {
  let snapshot=null;
  try {
    const params=new URLSearchParams({currencies:codes});
    const response=await fetch('/api/exchange-rates?'+params,{
      headers:{Authorization:'Bearer '+session.access_token},credentials:'omit',redirect:'error',signal:AbortSignal.timeout(6500)
    });
    if(response.ok) snapshot=await response.json();
  } catch { /* The original-currency workspace stays available when estimates cannot load. */ }
  if(generation!==loadGeneration || data?.rateCodes!==codes)return;
  data.rateSnapshot=snapshot;
  data.ratesLoading=false;
  if (tab()==='Dashboard' && typeof refreshCommandRates==='function') { refreshCommandRates(); return; }
  const panel=document.getElementById('workspace-exchange');
  if(panel)panel.innerHTML=tab()==='Cashbook'?cashBalances():exchangeContents();
}
function previousUnpaidOccurrences(lookup) {
  const unpaid = [];
  for (const bill of data.bills) {
    if (bill.currency !== currency || bill.paused) continue;
    let period = scheduleStart(bill);
    while (period < month) {
      for (const date of monthDates(bill,period)) {
        const item = lookup(bill,date);
        if (item.status !== 'Paid' && !item.expired) unpaid.push(item);
      }
      if (bill.recurrence === 'Once-off' && !bill.installment_plan) break;
      const next = new Date(period+'-01T12:00:00Z');
      next.setUTCMonth(next.getUTCMonth() + 1);
      period = next.toISOString().slice(0,7);
    }
  }
  return unpaid;
}

globalThis.reportsTrial = (() => {
  // Only a server decision can open a Personal report. Workspace dates let
  // other pages show a reminder without another request on every navigation.
  const checks = new WeakMap(), pending = new WeakMap();
  const day = 86400000;
  const owner = scope => scope?.w.kind==='Personal' && !!scope.userId &&
    scope.userId===scope.w.owner_id && scope.userId===session?.user?.id &&
    !!session.access_token && session.appAccess?.customer===true && !session.appAccess.staff_mfa_required &&
    (!scope.role || scope.role==='Owner');
  const age = check => Math.max(0,Date.now()-check.at,(globalThis.performance?.now()??0)-check.elapsed);
  const remaining = check => check.duration-age(check);
  const allowed = scope => {
    const check=checks.get(scope);
    return owner(scope) && !scope.w.suspended && check?.id===scope.w.id &&
      check.allowed===true && remaining(check)>0;
  };
  function locked(scope=data) {
    const w=scope?.w;
    if (w?.kind!=='Personal') return false;
    const check=checks.get(scope);
    if (check && !check.error) return !allowed(scope);
    return !!w.suspended || !(Date.parse(w.plan==='Personal'?w.paid_through:w.reports_trial_ends_at)>Date.now());
  }
  async function refresh(scope, reuse=false) {
    if (!owner(scope)) return false;
    const cached=checks.get(scope);
    if (reuse && allowed(scope) && age(cached)<workspaceFreshMs) return true;
    if (reuse && pending.has(scope)) return pending.get(scope);
    const id=scope.w.id, at=Date.now(), elapsed=globalThis.performance?.now()??0;
    const request=Promise.resolve().then(async ()=>{
      let check;
      try {
        const result=await rpc('reports_access',{p_workspace:id});
        const duration=Date.parse(result.expires_at)-Date.parse(result.server_time);
        if (result.allowed===true ? !['trial','personal'].includes(result.reason) || !Number.isFinite(duration)
            : result.allowed!==false || !['expired','suspended'].includes(result.reason)) throw Error();
        check={...result,duration,id,at,elapsed};
      } catch { check={error:true,id}; }
      if (pending.get(scope)!==request || !owner(scope) || scope.w.id!==id) return false;
      checks.set(scope,check);
      return allowed(scope);
    });
    pending.set(scope,request);
    try { return await request; }
    finally { if (pending.get(scope)===request) pending.delete(scope); }
  }
  async function authorize(scope) {
    const visit=workspaceVisit, period=month, code=currency;
    const current=()=>scope===data && owner(scope) && tab()==='Reports' &&
      visit===workspaceVisit && month===period && currency===code;
    if (!current()) return false;
    const ok=await refresh(scope);
    if (!current()) return false;
    if (ok) watch(scope,'Reports');
    else if (!allowed(scope)) drawWorkspace();
    return ok && allowed(scope);
  }
  const upgrade=scope=>'<a class="primary" href="'+safe(workspaceUrl('Subscription',scope.w.id))+'">Upgrade now</a>';
  function banner(scope) {
    if (scope.w.kind!=='Personal' || scope.w.suspended) return '';
    const check=checks.get(scope);
    const end=check ? check.reason==='trial' && check.expires_at :
      scope.w.plan==='Free' && scope.w.reports_trial_ends_at;
    if (!end) return '';
    const days=Math.ceil((check?remaining(check):Date.parse(end)-Date.now())/day);
    if (!(days>0 && days<=7)) return '';
    const when=new Date(end).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'});
    return '<aside class="panel between" data-reports-reminder><div><strong>Reports trial · '+
      days+(days===1?' day':' days')+' left</strong><p>Access ends '+safe(when)+
      '. Upgrade to Personal to keep your reports and exports. There’s no automatic charge.</p></div>'+upgrade(scope)+'</aside>';
  }
  function preview(scope) {
    const check=checks.get(scope);
    if (scope.w.suspended || check?.reason==='suspended')
      return '<section class="panel" data-reports-locked><h2>Reports unavailable</h2><p>This workspace is suspended.</p></section>';
    if (!check || check.error || !owner(scope))
      return '<section class="panel" data-reports-error><p role="alert">We couldn’t check your Reports access. Check your connection and try again.</p><button data-retry>Retry</button></section>';
    return '<section class="panel" data-reports-locked><h2>Unlock your financial reports</h2>'+
      '<p>Upgrade to Personal to see spending trends and monthly breakdowns, export CSV files and save reports as PDFs.</p>'+
      '<p>Your Dashboard, payments, history and receipts are still available.</p>'+upgrade(scope)+
      '<h3>Example monthly breakdown</h3><p class="muted">Illustration only</p>'+
      '<div class="entry"><span>Housing</span><strong>50%</strong></div>'+
      '<div class="entry"><span>Groceries</span><strong>30%</strong></div>'+
      '<div class="entry"><span>Transport</span><strong>20%</strong></div></section>';
  }
  let timer;
  function watch(scope,section) {
    if (!window.setTimeout || !window.clearTimeout) return;
    window.clearTimeout(timer);
    const check=checks.get(scope);
    if (section!=='Reports' || !allowed(scope)) return;
    // Replace an open report at expiry, including after a suspended tab resumes.
    const visit=workspaceVisit;
    const update=()=>{
      if (scope!==data || visit!==workspaceVisit || tab()!=='Reports' || checks.get(scope)!==check) return;
      if (!allowed(scope)) drawWorkspace();
      else timer=window.setTimeout(update,Math.min(remaining(check)+1,2147483647));
    };
    update();
  }
  document.addEventListener('visibilitychange',()=>{
    if (!document.hidden && data?.w.kind==='Personal' && tab()==='Reports' &&
        checks.has(data) && !allowed(data)) drawWorkspace();
  });
  return Object.freeze({allowed,refresh,locked,authorize,banner,preview,watch});
})();

function monthOverview(occurrences, totals) {
  const count = occurrences.filter(item=>!item.expired && !item.closedShort).length;
  const metrics = [
    ['Due this month', totals.due, 'due', 'plans'],
    ['Recorded', totals.paid, 'recorded', 'finance'],
    ['Remaining', totals.remaining, 'remaining', 'clock']
  ];
  const cards = metrics.map(([label, amount, tone, icon]) =>
    `<article class="month-metric month-metric-${tone}"><div class="muted">${staffIcon(icon)}${label}</div><div class="big">${money(amount,currency)}</div></article>`).join('');
  const paidCount = occurrences.filter(item => item.status === 'Paid' && !item.closedShort).length;
  const progress = count ? `<div class="month-progress"><span>Due dates paid in full</span>
    <progress aria-label="Due dates paid in full" value="${paidCount}" max="${count}"></progress><strong>${paidCount} of ${count}</strong></div>` : '';
  return `<section class="month-overview" aria-labelledby="month-overview-title">
    <div class="month-toolbar"><div><h2 id="month-overview-title">Monthly overview</h2>
    <p>${count} scheduled due ${count === 1 ? 'date' : 'dates'} in ${safe(currency)}</p></div>
    <div class="month-filters"><label>Month<input type="month" data-month value="${safe(month)}"></label>
    ${select('Original currency','viewCurrency',workspaceCurrencies(),currency)}</div></div>
    <div class="month-metrics">${cards}</div>${progress}</section>`;
}

function workspaceEmpty(message) {
  return `<p class="workspace-empty">${safe(message)}</p>`;
}

const billDateFormat = new Intl.DateTimeFormat(undefined, {month:'short', timeZone:'UTC'});
function paymentHistoryUrl(bill, payment) {
  return workspaceUrl('Payments')+'&bill='+encodeURIComponent(bill)+(payment?'&payment='+encodeURIComponent(payment):'');
}

function billrow(o) {
  const paymentsPage=tab()==='Payments';
  const name=paymentsPage
    ? '<a class="payment-history-link" data-bill-history="'+safe(o.b.id)+'" href="'+safe(paymentHistoryUrl(o.b.id))+'">'+displayText(o.b.name)+'</a>'
    : displayText(o.b.name);
  let dueAction='';
  if(scheduleIsInactive(o.b) && o.rows.length) {
    const payment=o.rows[0];
    dueAction='<a class="history-back" data-payment-history="'+safe(payment.id)+'" href="'+safe(paymentHistoryUrl(o.b.id,payment.id))+'" aria-label="'+
      safe('View payment history for '+o.b.name+' due '+o.d)+'">View payment history</a>';
  } else if(!paymentsPage || (o.status!=='Paid' && workspaceCanRecord(o.b))) {
    const actionLabel=paymentsPage?(o.estimated?'Confirm amount':o.expired?'Renew':'Record payment'):'View bill';
    dueAction='<button '+(paymentsPage&&o.estimated?'data-confirm-amount':'data-detail')+'="'+safe(o.b.id)+'" data-date="'+safe(o.d)+'" aria-label="'+
      safe(actionLabel+' for '+o.b.name+' due '+o.d)+'">'+actionLabel+'</button>';
  }
  const date = new Date(o.d + 'T12:00:00Z');
  return `<div class="entry bill-row"><time datetime="${safe(o.d)}" title="${safe(o.d)}">
    <span>${safe(billDateFormat.format(date))}</span><strong>${safe(o.d.slice(-2))}</strong></time>
    <div class="bill-description"><h3>${name}</h3><small>${safe(o.b.category)} · ${safe(o.d.slice(0,4))}${o.renewal?(o.status==='Paid'&&renewalDate(o.b)?' · Next expiry '+safe(renewalDate(o.b)):' · Renewal'):''}</small></div>
    <div class="bill-balance"><b>${money(o.left,o.b.currency)}</b><span class="chip ${o.overdue?'alert':o.status==='Partial'?'caution':''}">${occurrenceStatusLabel(o)}</span></div>
    ${dueAction}</div>`;
}
const workspaceFreshMs = 30000;
let openingWorkspace;
let workspaceVisit = 0;
let renderedGeneration = null;
const visitReports = new Map();
let currentWorkspaceVisit;

// Zimbabwe uses Central Africa Time (UTC+2) throughout the year.
function nextActivityMidnight(now) {
  return now + 86400000 - (now + 2*3600000) % 86400000;
}

function recordWorkspaceVisit(scope) {
  currentWorkspaceVisit = {visit:workspaceVisit,user:scope.userId,workspace:scope.w.id};
  reportWorkspaceActivity();
}

// The opening visit may have preceded acknowledgement. Give the first
// eligible visit its own chance, still subject to all foreground checks.
function workspacePolicyAccepted(user) {
  const current = currentWorkspaceVisit;
  if (!current || current.user!==user || current.visit!==workspaceVisit || current.reviewed) return;
  current.reviewed = true;
  visitReports.delete(current.user + '/' + current.workspace);
  reportWorkspaceActivity();
}

// Only the last settled screen can report. Loading, failed access checks,
// redraws and background work must never advance the user's last visit.
function reportWorkspaceActivity() {
  const current = currentWorkspaceVisit;
  if (!current || current.visit!==workspaceVisit || calendarVisit!==workspaceVisit ||
      document.hidden || document.prerendering || !session?.access_token || session.user?.id!==current.user ||
      session.appAccess?.customer===false || data?.userId!==current.user ||
      data.w?.id!==current.workspace || data.generation!==loadGeneration) return;
  const key = current.user + '/' + current.workspace;
  const now = Date.now();
  const previous = visitReports.get(key);
  if (previous?.until>now && previous.until-now<=60000) return;
  if (window.phoneLock?.blocked?.() || !isWorkspaceRoute() ||
      new URLSearchParams(location.search).get('workspace')!==current.workspace) return;
  if (globalThis.navigator?.onLine===false) {
    current.offlineAt = now;
    return;
  }
  delete current.offlineAt;
  for (const [id,report] of visitReports) {
    if (report.until<=now) visitReports.delete(id);
  }
  // A visit just before midnight must not suppress the next Zimbabwe day.
  // The server independently assigns its own timestamp and calendar date.
  const report = {until:Math.min(now+60000,nextActivityMidnight(now))};
  visitReports.set(key,report);
  // Never delay navigation or poll. After a failure the next genuine use can
  // retry after 15, 30, then 60 seconds. Only the server timestamps a visit.
  void rpc('record_workspace_visit',{p_workspace:current.workspace},{
    signal:globalThis.AbortSignal?.timeout?.(10000),priority:'low'
  }).catch(() => {
    if (visitReports.get(key)!==report) return;
    report.backoff = previous?.backoff ? Math.min(60000,previous.backoff*2) : 15000;
    report.until = Date.now()+report.backoff;
  });
}

function onWorkspaceActivity(event) {
  if (!event?.isTrusted || !currentWorkspaceVisit) return;
  if (event.type==='pointerdown' && (!event.isPrimary || event.button!==0)) return;
  if (event.type==='keydown' && (event.repeat || ['Alt','Control','Meta','Shift'].includes(event.key))) return;
  if (event.type==='wheel' && !event.deltaX && !event.deltaY) return;
  if (event.type==='online') {
    const now = Date.now(), offlineAt = currentWorkspaceVisit.offlineAt;
    const age = now-offlineAt;
    if (!Number.isFinite(age) || age<0 || age>=60000 || now>=nextActivityMidnight(offlineAt)) return;
  }
  reportWorkspaceActivity();
}
for (const type of ['pointerdown','keydown','wheel','visibilitychange']) {
  document.addEventListener(type,onWorkspaceActivity,{capture:true,passive:true});
}
window.addEventListener?.('online',onWorkspaceActivity);

function isWorkspaceRoute(path = loc()) {
  return ['/workspace','/v1'].includes(path.replace(/\/$/, ''));
}

function wantedWorkspaceId() {
  const params=new URLSearchParams(location.search);
  // Public links carry no company ID. Always open the customer's own workspace,
  // including a warm return from a Business tab. Explicit email links stay scoped.
  if (!params.has('workspace') && (params.get('invitations')==='1' || params.get('tab')==='Support' ||
      (params.get('tab')==='Subscription' && params.has('price')))) {
    return data?.userId===session.user.id && data.spaces?.find(w=>w.kind==='Personal' && w.owner_id===session.user.id)?.id || null;
  }
  return params.get('workspace') || localStorage.getItem(workspaceSelectionKey());
}
function workspaceSelectionKey() {
  return 'mb.workspace.'+session.user.id+(session.workspaceProfile ? '.'+session.workspaceProfile : '');
}
function sameWorkspaceProfile(scope) {
  return (scope?.workspaceProfile||null)===(session?.workspaceProfile||null);
}
function freshWorkspace() {
  return data && sameWorkspaceProfile(data) && (!wantedWorkspaceId() || wantedWorkspaceId() === data.w.id) && data.userId === session?.user?.id && data.generation === loadGeneration &&
    Date.now() - data.checkedAt < workspaceFreshMs &&
    (!session.expires_at || Date.now() < session.expires_at * 1000);
}

function workspaceLoading(section) {
  return `<div class="panel" role="status">Loading ${safe(section.toLowerCase())}…</div>`;
}

// A Business account may have invitations or an order before any company
// exists. Keep that page outside a workspace and its cached financial data.
const businessEntry=(()=>{
  const enabled=()=>globalThis.MUSHAVO_CONFIG?.dualAccounts===true &&
    globalThis.MUSHAVO_CONFIG?.businessOnboarding===true;
  const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
  const route=name=>'/workspace/?business='+name;
  let policyReady;
  const openLink=w=>'<a class="entry-link" href="'+safe(workspaceUrl('Overview',w.id))+'">Open '+
    displayText(workspaceLabel(w))+'</a>';
  const tabs=(mode,create,orders)=>{
    const link=(page,label)=>'<a href="'+route(page)+'"'+(mode===page?' aria-current="page"':'')+'>'+label+'</a>';
    return '<nav class="company-tabs" aria-label="Business setup">'+(create?link('create','Create company'):'')+
      link('join','Invitations')+(orders?link('orders','Orders'):'')+'</nav>';
  };
  const load=async()=>{
    const result=await rpc('business_onboarding',{});
    if(!result || !Array.isArray(result.invitations) ||
       (result.link_invitations!==undefined && !Array.isArray(result.link_invitations)))
      throw Error('Could not check your Business account.');
    return result;
  };
  async function prices() {
    const catalog=await api(q('rpc/public_plan_comparison'),{method:'POST',token:null,body:{}});
    const plan=catalog?.plans?.find(p=>p.plan==='Business' && p.available===true);
    if(!plan || !Array.isArray(catalog.prices))return [];
    return catalog.prices.map(p=>({...p,amount:p.decimal_value??p.amount,included:p.included_seats??plan.included_seats}))
      .filter(p=>{
        if(p.plan!=='Business'||p.cycle!=='Annual'||p.active===false||!uuid.test(p.id)||
            !Number.isInteger(p.included)||p.included<1||p.included>100||!currencies.has(p.currency))return false;
        try {return minorUnits(p.amount,p.currency)>0n;}catch{return false;}
      });
  }
  function orderList(orders,spaces) {
    if(!orders.length)return '<p>You have no company orders yet.</p>';
    return '<ul class="company-rows">'+orders.map(row=>{
      const w=row.status==='Approved' && spaces.find(space=>space.id===row.workspace_id);
      const date=new Date(row.created_at);
      const day=Number.isFinite(date.getTime())?date.toLocaleDateString(undefined,{dateStyle:'medium'}):'';
      const note=row.status==='In review'?'We’ll open the company after your payment is approved. There’s no need to pay again.':
        row.status==='Declined'?row.review_reason||'Check your payment details before trying again.':
        row.status==='Awaiting payment'?'Payment has not been confirmed.':row.status==='Approved'&&!w?'Refresh this page to check access.':'';
      return '<li><div class="company-row"><strong>'+displayText(row.workspace_name||'Company order')+
        '</strong><span class="chip">'+safe(row.status)+'</span></div><small>'+safe(day)+' · '+
        safe(money(row.amount,row.currency))+'</small>'+(note?'<p>'+displayText(note)+'</p>':'')+
        (w?openLink(w):'')+'</li>';
    }).join('')+'</ul>';
  }
  // Email-link invitations and older inbox offers have different server
  // proofs. Keep their origin through the refresh so a resend or replacement
  // cannot turn a decision on one type into a decision on the other.
  function invitationRows(entry) {
    if(!entry.email_confirmed || !entry.mailbox_verified)return [];
    const identified=i=>i && uuid.test(i.id) && uuid.test(i.workspace_id);
    const links=(entry.link_invitations||[]).filter(i=>identified(i) &&
      typeof i.workspace_name==='string' && i.workspace_name.trim() &&
      ['Member','Viewer','Reviewer'].includes(i.role) &&
      Number.isSafeInteger(i.revision) && i.revision>0 && Date.parse(i.expires_at)>Date.now());
    return links.map(i=>({...i,linked:true})).concat(
      entry.invitations.filter(identified).map(i=>({...i,linked:false})));
  }
  // Ordinary, verified Business sign-in can review a single current offer
  // here. The separate email-link page requires a token and a new login.
  function joinReview(invite) {
    const permissions={
      Member:'Submit expenses, requests and claims.',
      Reviewer:'View company finances, review submissions and record payments.',
      Viewer:'Read records available to you.'
    };
    const expiry=new Date(invite.expires_at).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'});
    return '<div class="company-title"><span>Company invitation</span></div>'+
      '<h1 tabindex="-1">Join <bdi>'+displayText(invite.workspace_name)+'</bdi></h1>'+
      '<dl class="join-details"><div><dt>Invited email</dt><dd><bdi>'+displayText(session.user.email)+'</bdi></dd></div>'+
      '<div><dt>Your role</dt><dd>'+safe(invite.role)+'<small>'+permissions[invite.role]+'</small></dd></div>'+
      '<div><dt>Expires</dt><dd>'+safe(expiry)+'</dd></div></dl>'+
      '<p>As an employee, you can join one company. Your employer covers the subscription.</p>'+
      '<p class="error" role="alert" hidden></p>'+
      '<div class="join-actions"><button type="button" class="dark" data-decision="accept" data-index="0">Join company</button>'+
      '<a class="entry-link" href="'+route('join')+'">Not now</a></div>';
  }
  function invites(host,entry,valid,rows,direct) {
    if(!entry.mailbox_verified) {
      host.innerHTML='<p>Verify this email address before viewing invitations.</p>'+
        btn('Verify email','/sign-in/?next=invitations','dark');
      return;
    }
    if(!rows.length) {
      host.innerHTML='<p>No pending invitations for this email. If you expected one, check the address above or ask the owner to resend it.</p>';
      return;
    }
    host.innerHTML=direct?joinReview(rows[0]):'<p>Check the company and your role before joining. As an employee, you can join one company. Your employer covers the subscription.</p>'+
      '<ul class="company-rows">'+rows.map((i,n)=>(i.linked?'<li data-company-link>':'<li>')+
        '<strong>'+displayText(i.workspace_name)+'</strong><div>'+safe(i.role)+'</div>'+
        (i.linked?'<small>Expires '+safe(new Date(i.expires_at).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'}))+'</small>':'')+
        (i.can_accept===true?'':'<p>This invitation cannot be accepted right now. Check with the owner.</p>')+
        '<div class="row">'+(i.can_accept===true?'<button type="button" class="dark" data-decision="accept" data-index="'+n+'">'+
          (i.linked?'Join company':'Accept invitation')+'</button>':'')+
        '<button type="button" data-decision="decline" data-index="'+n+'">Decline</button></div></li>').join('')+
      '</ul><p class="error" role="alert" hidden></p>';
    if(direct)host.querySelector('h1')?.focus({preventScroll:true});
    let pending=false;
    host.addEventListener('click',async event=>{
      const button=event.target.closest('button[data-decision]');
      if(!button || pending || button.disabled || !valid())return;
      const invite=rows[button.dataset.index],accept=button.dataset.decision==='accept';
      if(!invite || (accept && invite.can_accept!==true))return;
      if(invite.linked) {
        const prompt=accept?'Join '+invite.workspace_name+' as '+invite.role+'? An employee can join one company. Your employer covers the subscription.':
          'Decline the invitation to join '+invite.workspace_name+' as '+invite.role+'?';
        if(!confirm(prompt) || !valid())return;
      } else if(!accept && !confirm('Decline the invitation from '+invite.workspace_name+'?'))return;
      pending=true;
      const finish=globalThis.unsavedWork?.begin();
      const error=host.querySelector('[role=alert]');
      error.hidden=true;
      host.querySelectorAll('button').forEach(b=>b.disabled=true);
      try {
        const [fresh,proof]=await Promise.all([load(),rpc('invitation_mailbox_verified',{})]);
        const same=invitationRows(fresh).find(i=>i.linked===invite.linked && i.id===invite.id &&
          i.workspace_id===invite.workspace_id && i.workspace_name===invite.workspace_name && i.role===invite.role &&
          (!invite.linked || (i.revision===invite.revision && i.expires_at===invite.expires_at)));
        if(!valid())return;
        if(!fresh.email_confirmed || !fresh.mailbox_verified || proof!==true ||
           !same || (accept && same.can_accept!==true))throw Error();
        if(invite.linked) {
          const result=await rpc('answer_company_inbox',{p_id:invite.id,p_revision:invite.revision,
            p_workspace:invite.workspace_id,p_role:invite.role,p_name:invite.workspace_name,p_accept:accept,p_consent:accept});
          if(result?.workspace_id!==invite.workspace_id || result.status!==(accept?'Accepted':'Declined'))throw Error();
        } else if(accept)await rpc('accept_invite',{p_id:invite.id});
        else await rpc('manage_invite',{p_id:invite.id,p_status:'Declined'});
        if(!valid())return;
        finish?.(true);
        if(accept)location.replace(workspaceUrl('Overview',invite.workspace_id));
        else location.replace(route('join'));
      } catch(e) {
        if(!valid() || redirectSessionError(e))return;
        error.hidden=false;
        error.textContent=e.code==='MB401'?
          'For your security, sign out and sign in to Business again, or open your latest invitation email to continue.':
          'Could not confirm this invitation. Refresh and check that your email and the invitation are still valid.';
        host.querySelectorAll('button').forEach(b=>b.disabled=false);
        pending=false;
      } finally {finish?.();}
    });
  }
  async function companyForm(host,entry,params,valid) {
    if(entry.can_create!==true) {
      host.innerHTML='<p>Company creation is unavailable for this account. If you’re joining a team, open Invitations.</p>';
      return;
    }
    const rows=await prices();
    if(!valid())return;
    const chosen=params.get('price')||entry.price_id;
    const selected=rows.find(p=>p.id===chosen);

    if(!rows.length) {
      host.innerHTML='<p>There are no annual Business plans available right now.</p>'+btn('Check plans','/pricing?cycle=Annual#business');
      return;
    }
    const options=rows.map(p=>'<option value="'+safe(p.id)+'"'+(p===selected?' selected':'')+'>'+
      safe(money(p.amount,p.currency))+' per year</option>').join('');
    const choice=selected || (!chosen?rows[0]:null);
    host.innerHTML=(chosen&&!selected?'<p role="status">Your previous plan is unavailable. Choose a current offer.</p>':'')+
      '<p>Each company has its own annual subscription. Review the full price before you pay.</p>'+
      '<form class="fields" data-form="company-start" method="post">'+
        '<label>Company name<input name="companyName" maxlength="100" autocomplete="organization" required></label>'+
        '<label>Annual Business plan<select name="offer" required>'+(choice?'':'<option value="">Choose an offer</option>')+options+'</select></label>'+
        '<div class="company-pair"><label>Total people, including you<input type="number" name="seats" required min="1" max="100" step="1" aria-describedby="place-note"></label>'+
        '<label>Paying from (optional)<select name="country" autocomplete="country">'+
        '<option value="">Choose at checkout</option>'+paymentCountryOptions(null)+'</select></label></div>'+
        '<p id="place-note" role="status"></p><p role="alert" class="error" hidden></p>'+
        '<button class="dark" type="submit">Continue to checkout</button></form>'+
        '<p class="entry-fine">Your company opens after payment approval. Creating a sign-in does not start a subscription.</p>';
    const form=host.querySelector('form');
    const {seats,offer}=form.elements;
    const choices=()=>rows.find(p=>p.id===offer.value);
    const update=()=>{
      const active=choices();
      seats.disabled=!active;
      seats.min=active?.included||1;
      seats.value=active?.included||'';
      host.querySelector('#place-note').textContent=active?
        'Includes '+active.included+' people. Extra places may cost more. You can choose up to 100 people.':'';
    };
    offer.addEventListener('change',update);
    update();
    let opened=false;
    pageForms.set('company-start',async(type,values,source)=>{
      if(opened || source!==form || !valid())throw Error('Reopen company setup to continue.');
      const initial=choices(),name=values.companyName.trim(),count=Number(values.seats);
      if(!name || name.length>100 || /[\u0000-\u001f\u007f-\u009f]/.test(values.companyName))
        throw Error('Enter a company name of up to 100 characters.');
      if(!initial || !Number.isInteger(count) || count<initial.included || count>100 ||
         (values.country&&!paymentCountries.includes(values.country)))throw Error('Check your plan, team size and country.');
      const [fresh,offers,latest]=await Promise.all([load(),prices(),rpc('business_orders',{}),ensureWorkspaceFeature('workspace-billing')]);
      const match=offers.find(p=>p.id===initial.id);
      if(latest.some(o=>['In review','Awaiting payment'].includes(o.status)))
        throw Error('You already have an open order. Check Orders before paying.');
      if(!valid() || !fresh.email_confirmed || !fresh.can_create || !match || match.included!==initial.included ||
         match.currency!==initial.currency || match.amount!==initial.amount || choices()!==initial ||
         form.elements.companyName.value!==values.companyName || seats.value!==values.seats ||
         form.elements.country.value!==values.country)throw Error('Your selection or price changed. Refresh and review the current offer.');
      const result=await globalThis.workspaceBilling.startCompany({price:initial.id,seats:count,name,country:values.country||null});
      if(!valid())return;
      if(!result?.opened)throw Error('Checkout could not open. Please try again.');
      opened=true;
      host.innerHTML='<p role="status">Checkout opened. Return here after payment to check the review.</p>'+btn('Check orders',route('orders'),'dark');
    });
  }
  async function show(scope,params,visit) {
    const existing=data;
    data=openingWorkspace=renderedGeneration=calendarVisit=null;
    if(dlg.open)dlg.close();
    // A previous workspace may already have mounted the policy review. An
    // account that just lost its last membership needs a clean document.
    if(existing && !policyReady){location.reload();return;}
    const subject=scope.userId;
    root.innerHTML='<main id="workspace-content" class="company-entry" tabindex="-1">'+
      '<header><a href="/" aria-label="Mushavo Budget home">'+workspaceLogo+'</a>'+
      (userAccounts?.button()||'<button type="button" data-signout>Sign out</button>')+'</header><div data-entry-body><p role="status">Checking access…</p></div></main>';
    const main=document.getElementById('workspace-content'),body=main.querySelector('[data-entry-body]');
    const valid=()=>main.isConnected && visit===workspaceVisit && session?.user?.id===subject &&
      session.accountType==='business' && globalThis.mushavoAccounts?.isCurrent(subject);
    const showError=e=>{
      if(!valid() || redirectSessionError(e))return;
      body.innerHTML='<p role="alert">Unable to load company setup. Check your connection and retry.</p>'+btn('Try again',safe(location.pathname+location.search));
    };
    try {
      if(!globalThis.policyReview)throw Error();
      policyReady??=new Promise(resolve=>globalThis.policyReview.mount(main,false,resolve));
      if(await policyReady!==subject || !valid())return;
      const entry=await load();
      if(!valid())return;
      const orders=entry.email_confirmed===true?await rpc('business_orders',{}):[];
      if(!valid())return;
      const pending=orders.some(o=>['In review','Awaiting payment'].includes(o.status));
      const requested=params.get('invitations')==='1'?'join':params.get('business');
      const rows=invitationRows(entry);
      // Explicit inbox, checkout and owner navigation must always remain reachable.
      // Showing a review never accepts or binds an invitation.
      const direct=!requested && !scope.spaces.length && !pending &&
        entry.email_confirmed===true && entry.mailbox_verified===true &&
        rows.length===1 && rows[0].linked && rows[0].can_accept===true;
      const showInvites=requested==='join' || (!scope.spaces.length && !['create','orders'].includes(requested) &&
        rows.length>0);
      const mode=showInvites?'join':pending?'orders':['create','orders'].includes(requested)?requested:
        (entry.mode==='join'?'join':'create');
      const orderPage=mode==='orders',create=mode==='create';
      const title=direct?'Join company':orderPage?'Company orders':create?(scope.spaces.length?'Add another company':'Create your company'):'Business invitations';
      document.title=title+' | Mushavo Budget';
      const remaining=scope.spaces.filter(space=>!orderPage || !orders.some(row=>row.status==='Approved' && row.workspace_id===space.id));
      const companies=remaining.length?'<div class="company-list">'+remaining.map(openLink).join('')+'</div>':'';
      body.innerHTML=direct?'<section class="panel" data-entry-panel data-join-company></section>':
        '<div class="company-title"><span>Business account</span><div><bdi>'+displayText(session.user.email)+'</bdi></div></div>'+
        companies+tabs(mode,entry.can_create && !pending,entry.can_create || orders.length || orderPage)+
        (pending && !orderPage?'<p class="account-hint">You have an open company order. <a class="entry-link" href="'+
          route('orders')+'">Check its status</a> before accepting an invitation.</p>':'')+
        '<section class="panel"><h1>'+title+'</h1><div data-entry-panel><p role="status">Loading…</p></div></section>'+
        '<div class="entry-footer"><a class="entry-link" href="'+route(mode)+'">Refresh</a>'+
        '<a class="entry-link" href="/contact?topic=Setup+help">Get help</a></div>';
      const host=body.querySelector('[data-entry-panel]');
      if(entry.email_confirmed!==true) {
        host.innerHTML='<p>Confirm your email address, then refresh to continue.</p>'+btn('Resend confirmation','/resend','dark');
        return;
      }
      if(!orderPage && !create)return invites(host,entry,valid,rows,direct);
      if(orderPage)host.innerHTML=orderList(orders,scope.spaces);
      else await companyForm(host,entry,params,valid);
    }catch(e){showError(e);}
  }
  return {enabled,show};
})();

function beginWorkspaceRead(section) {
  const generation = loadGeneration;
  const userId = session.user.id;
  const profile = session.workspaceProfile || null;
  // A pre-update session may acquire its first profile during checkAccess.
  // Renew an expired session before starting provisional reads. Otherwise each
  // resource can enqueue another credential check behind the same session lock.
  const verifyFirst = !!profile || ['legacy','staff'].includes(session.accountType) ||
    !!(session.expires_at && Date.now() >= session.expires_at*1000);
  const selected = wantedWorkspaceId();
  if (openingWorkspace?.generation === generation && openingWorkspace.userId === userId &&
      openingWorkspace.profile === profile && openingWorkspace.selected === selected && Date.now() - openingWorkspace.startedAt < workspaceFreshMs) {
    prefetchSection(openingWorkspace.provisional,section);
    return openingWorkspace.request;
  }

  // For a previously authorized workspace, overlap the fresh rows with both live access checks.
  // Keep the new snapshot separate from the displayed one until its membership is confirmed.
  const existing = data?.userId === userId && sameWorkspaceProfile(data) ? data.spaces?.find(space=>space.id===(selected || data.w.id)) : null;
  // A previous snapshot cannot authorise reading the selected company's
  // records. Wait for current account and membership rows on every switch.
  const businessPilot=globalThis.MUSHAVO_CONFIG?.dualAccounts===true &&
    globalThis.MUSHAVO_CONFIG.businessOnboarding===true && (profile||session.accountType)==='business';
  const switchingCompany=businessPilot && existing && selected!==data.w.id;
  const provisional = existing && !verifyFirst && !businessPilot ? {w:existing,spaces:data.spaces,userId,pending:new Map()} : null;
  // Only static scripts can start early. Company records still wait for access and membership.
  if(existing && !provisional && workspaceSections(existing.kind,undefined,existing).includes(section))
    ensureWorkspaceFeature(workspaceFeature(section,existing.kind)).catch(()=>{});
  const readSpaces = () => api(q('workspaces?select=*&order=kind.desc'+
    (session.workspaceProfile==='business'?'&kind=eq.Business':session.workspaceProfile==='personal'?'&kind=in.(Personal,Family)':'')));
  const stage = {userId,generation,selected,profile,startedAt:Date.now(),provisional};
  openingWorkspace = stage;
  stage.request = (async () => {
    const accessRequest = checkAccess();
    const knownCustomer = session.appAccess?.customer === true;
    const spaceRequest = !verifyFirst && (provisional || knownCustomer) ? readSpaces().then(rows => ({rows}),error => ({error})) : null;
    prefetchSection(provisional,section);
    const access = await accessRequest;
    if (generation !== loadGeneration || userId !== session?.user?.id) return;
    // A shared sign-in must verify staff access before resolving its customer
    // profiles. On the original single-login site the staff challenge belongs
    // to the admin console and does not block an independent customer view.
    const needsProfileCheck = verifyFirst || session.accountType==='staff' ||
      globalThis.MUSHAVO_CONFIG?.dualAccounts===true;
    if (!access.customer || (access.staff_mfa_required && needsProfileCheck)) {
      data = null; location.replace('/admin'); return;
    }
    const workspaceProfile = session.workspaceProfile || null;
    if (profile && profile !== workspaceProfile) return;
    const result = spaceRequest ? await spaceRequest : {rows:await readSpaces()};
    if (result.error) throw result.error;
    if (generation !== loadGeneration || userId !== session?.user?.id) return;
    if (workspaceProfile !== (session.workspaceProfile||null)) return;
    const accountType=workspaceProfile || (globalThis.mushavoAccounts && session.accountType);
    const spaces = accountType==='business'?result.rows.filter(space=>space.kind==='Business'):
      accountType==='personal'?result.rows.filter(space=>['Personal','Family'].includes(space.kind)):result.rows;
    const query=new URLSearchParams(location.search);
    if(globalThis.MUSHAVO_CONFIG?.businessOnboarding===true && globalThis.MUSHAVO_CONFIG?.dualAccounts===true) {
      if(accountType==='business') {
        const owned=spaces.filter(w=>w.owner_id===userId);
        if(switchingCompany && !owned.some(w=>w.id===selected))
          throw Error('This company is no longer available to you as owner.');
        if(owned.length!==spaces.length && spaces.length>1)
          throw Error('Company access has changed. Please contact support to review your membership.');
        if(query.has('workspace') && !spaces.some(w=>w.id===selected))
          throw Error('This workspace is unavailable to the current account.');
      }
      if(accountType==='business' && session.accountType==='business' && (!spaces.length || query.has('business') || query.get('invitations')==='1'))
        return {businessEntry:true,userId,spaces};
      if(query.has('business') && session.accountType!=='business')return {requiresBusiness:true};
    }
    const preferred=workspaceProfile!==profile?wantedWorkspaceId():selected;
    const selectedSpace=spaces.find(space=>space.id===preferred);
    if(accountType && !selectedSpace && new URLSearchParams(location.search).has('workspace'))
      throw Error('This workspace is unavailable to the current account.');
    const w = selectedSpace || (accountType==='business'?spaces[0]:
      spaces.find(space => space.kind === 'Personal' && space.owner_id === userId) ||
      (workspaceProfile==='personal' && spaces.find(space=>space.kind==='Family')));
    if(!w && accountType==='business')throw Error('No company is currently available to this Business account.');
    if (!w) throw Error('Your Personal workspace could not be loaded.');
    const verified = provisional && w.id === existing.id && w.kind === existing.kind
      ? provisional : {userId,pending:new Map()};
    return Object.assign(verified,{w,spaces,workspaceProfile,checkedAt:Date.now(),staff:access.staff_role ? [access.staff_role] : [],
      staffMfaRequired:access.staff_mfa_required===true});
  })().catch(error => {
    if (openingWorkspace === stage) openingWorkspace = null;
    throw error;
  });
  return stage.request;
}

function prefetchSection(scope,section) {
  if (section==='Reports' && scope?.w.kind==='Personal' && !globalThis.reportsTrial.allowed(scope)) return;
  if(section==='Audit History'||section==='Settings'&&scope?.w.kind==='Business')return; // Check membership before loading company data.
  if (!scope || !workspaceSections(scope.w.kind,scope.role,scope.w).includes(section)) return;
  ensureWorkspaceFeature(workspaceFeature(section,scope.w.kind)).catch(()=>{});
  for (const name of workspaceResources(section,scope.w.kind)) {
    if (!Object.hasOwn(scope,name)) loadWorkspaceResource(name,scope).catch(() => {});
  }
}

function workspaceCanRecord(bill) {
  if(data.w.suspended || scheduleIsInactive(bill))return false;
  if(data.w.kind==='Personal')return data.w.owner_id===session.user.id;
  return workspaceAccessLabel(data.w)==='Active' && ['Owner','Member','Reviewer'].includes(data.role);
}

function writeWorkspaceScreen(section, body, ready = true) {
  calendarVisit = ready ? workspaceVisit : null;
  globalThis.reportsTrial.watch(data,ready?section:null);
  if (ready && ['Dashboard','Reports','Subscription'].includes(section)) body=globalThis.reportsTrial.banner(data)+body;
  if (ready && ['Payments', 'Reports', 'Cashbook', 'Activity & Transactions', 'Bills & Recurring'].includes(section)) {
    body += '<div class="workspace-return"><a class="back-to-top" href="#workspace-content"><span>Back to top</span></a></div>';
  }
  const fullHeader = section!=='Payments' && !!workspaceFeature(section,data.w.kind);
  const heading = fullHeader && ready ? '' : '<div class="workspace-heading workspace-page-head between"><h1>'+safe(section)+'</h1>'+
    (ready && section==='Payments' && !new URLSearchParams(location.search).has('bill') && workspaceCanRecord()?'<div class="row"><button data-purchase>Record a one-time purchase</button><button class="primary" data-add>Schedule a bill</button></div>':'')+'</div>';
  const main = document.getElementById('workspace-content');
  const frameKey = [data.generation,data.w.id,data.role || '',globalThis.reportsTrial.locked(data)].join('/');
  if (main && renderedGeneration === frameKey) {
    main.dataset.workspacePage = section;
    main.innerHTML = heading + body;
    if (ready) globalThis.policyReview?.mount(main);
    for (const link of document.querySelectorAll('.workspace-screen [data-section]')) {
      if (link.dataset.section === section) link.setAttribute('aria-current','page');
      else link.removeAttribute('aria-current');
    }
    return;
  }
  setWorkspaceDrawer(false);
  renderedGeneration = frameKey;
  const business = data.w.kind === 'Business';
  const identity=business && typeof companyIdentity!=='undefined' && companyIdentity.active(data.w)?' data-business-shell data-accent="'+companyIdentity.theme(data.w).accent+'"':'';
  root.innerHTML = '<div class="workspace-screen'+(business?' business-frame':'')+'"'+identity+'>'+workspaceHeader(data.w)+
    '<div class="shell workspace-shell">'+workspaceSidebar(data.w,section)+
    '<main class="workspace-content" id="workspace-content" data-workspace-page="'+safe(section)+'" tabindex="-1">'+heading+body+
    '</main></div>'+(business?workspaceBottomBar(section):'')+'</div>';
  if (ready) globalThis.policyReview?.mount(document.getElementById('workspace-content'));
  // A save can rebuild the header without changing pages.
  if (!business && typeof restoreFamilyCount==='function') restoreFamilyCount();
}

// Run after navigation succeeds, including button routes and browser history.
// Loading placeholders, hover prefetch, filters and redraws are not visits.
let lastInvitationPage;
async function checkPageInvitations(scope,section,params,openingBell) {
  checkWorkspaceBadge();
  if (scope.w.kind==='Business') { lastInvitationPage=null;return; }
  const page=JSON.stringify([scope.userId,scope.w.id,section,params.get('bill'),params.get('payment'),params.get('installment')]);
  if (page===lastInvitationPage) return;
  lastInvitationPage=page;
  if (openingBell) return;
  try {
    await ensureWorkspaceFeature('family-hub');
    if (data===scope && scope.userId===session?.user?.id && lastInvitationPage===page) checkFamilyNotices();
  } catch { /* The next visit or opening the bell retries a failed download. */ }
}

function showUnavailableWorkspaceLink(section) {
  ++loadGeneration;
  openingWorkspace=null;
  renderedGeneration=null;
  data=null;
  if (dlg.open) dlg.close();
  const message=section==='Payments'
    ? '<p role="status">This payment history is unavailable.</p><a data-history-back href="/workspace?tab=Payments">Back to payments</a>'
    : section==='Subscription'
    ? '<p role="status">This subscription link is unavailable. Open the original email and sign in as the workspace owner.</p><a href="/workspace">Back to workspace</a>'
    : '<p role="status">These workspace settings are unavailable to this account.</p><a href="/workspace">Back to workspace</a>';
  root.innerHTML=workspaceHeader()+'<main class="wrap" id="workspace-content" tabindex="-1"><h1>'+safe(section)+'</h1>'+message+'</main>';
  focusWorkspaceSection(true);
}

function focusWorkspaceSection(scrollTop) {
  const main = document.getElementById('workspace-content');
  if (main) main.focus({preventScroll:true});
  if (scrollTop) window.scrollTo({top:0,behavior:'instant'});
}

async function showWorkspaceSection({refresh = false, navigation = false, scrollTop = false} = {}) {
  globalThis.reminderPrompt?.leave();
  const visit = ++workspaceVisit;
  if (!session?.user) { location.replace(workspaceSignInPath()); return; }
  try {
    const params=new URLSearchParams(location.search);
    const subscriptionLink=['renew','receipt','review'].some(k=>params.has(k));
    if (subscriptionLink) {
      if (!['Subscription','Subscription & Billing'].includes(tab()) || !reminderReturnParams()) {
        showUnavailableWorkspaceLink('Subscription');
        return;
      }
      // Email links require current ownership, payment review state and expiry, even on back/forward.
      refresh=true;
    }
    const noticeTarget=params.has('notices') && reminderReturnParams()?.get('workspace');
    if(noticeTarget||params.get('company')==='details'&&tab()==='Settings')refresh=true;
    const warm = !refresh && freshWorkspace();
    if (!warm) {
      if (data && sameWorkspaceProfile(data) && (!wantedWorkspaceId() || wantedWorkspaceId()===data.w.id) && document.getElementById('workspace-navigation')) {
        writeWorkspaceScreen(tab(),workspaceLoading(tab()),false);
        if (navigation) focusWorkspaceSection(scrollTop);
      } else {
        setWorkspaceDrawer(false);
        root.innerHTML = workspaceHeader() + '<main class="wrap" id="workspace-content"><p role="status">Opening workspace…</p></main>';
      }
      if (refresh) { ++loadGeneration; openingWorkspace = null; }
      const generation = loadGeneration;
      const verified = await beginWorkspaceRead(tab());
      if (!verified || visit !== workspaceVisit || generation !== loadGeneration) return;
      if(verified.requiresBusiness) {
        data=openingWorkspace=renderedGeneration=calendarVisit=null;
        root.innerHTML=workspaceHeader()+'<main class="company-entry panel" id="workspace-content"><h1>Business sign-in required</h1>'+
          (session.workspaceProfile?'<p>Company setup is available only with a separate Business account. For existing companies, choose Business in Manage accounts.</p>':
            '<p>Use the separate Business account for this company.</p>')+'<div class="row">'+
          btn('Back to my workspace','/workspace/','dark')+(userAccounts?.button()||'<button type="button" data-signout>Sign out</button>')+'</div></main>';
        return;
      }
      if(verified.businessEntry)return businessEntry.show(verified,params,visit);
      data = verified;
      data.generation = ++loadGeneration;
      openingWorkspace = null;
      const saved = localStorage.getItem('mb.currency.'+data.w.id);
      currency = currencies.has(saved) ? saved : data.w.currency;
    }
    const scope = data;
    if(params.has('notices')) {
      if(!noticeTarget || scope.w.kind!=='Business' || noticeTarget!==scope.w.id) {
        history.replaceState(null,'',workspaceUrl(workspaceHome(scope.w.kind),scope.w.id));
        notify('These notifications are unavailable to this account.');
        return showWorkspaceSection({refresh:true});
      }
      params.delete('notices');
      history.replaceState(null,'','/workspace?'+params);
    }
    if (subscriptionLink && (scope.w.owner_id!==session.user.id || scope.w.id!==params.get('workspace'))) {
      showUnavailableWorkspaceLink('Subscription');
      return;
    }
    if (scope.w.kind==='Business' && !Object.hasOwn(scope,'role')) {
      if (scope.w.owner_id===session.user.id) scope.role='Owner';
      else await loadWorkspaceResource('role',scope);
      if (visit!==workspaceVisit || scope!==data || scope.generation!==loadGeneration) return;
      if(companyIdentity.active(scope.w) && !scope.role)throw Error('This company is no longer available to this account.');
    }
    let section = subscriptionLink ? (scope.w.kind==='Business'?'Subscription & Billing':'Subscription') : tab();
    const detail=section==='Payments' && params.has('bill');
    const verifyReminders=section==='Settings' && params.get('reminders')==='verify';
    // A reminder belongs to the workspace named by the email, including older Settings links.
    const wrongWorkspace=params.has('workspace') && params.get('workspace')!==scope.w.id;
    const invalidSettingsLink=verifyReminders && (!params.has('workspace') || scope.w.kind==='Business');
    if (((detail || section==='Settings') && wrongWorkspace) || (detail && scope.w.kind==='Business') || invalidSettingsLink) {
      showUnavailableWorkspaceLink(section);
      return;
    }
    const legal = workspaceSections(scope.w.kind,scope.role,scope.w);
    if (!legal.includes(section)) section=legal[0];
    const strayHistory=section!=='Payments' && (params.has('bill') || params.has('payment'));
    if(params.get('workspace')!==scope.w.id || params.get('tab')!==section || strayHistory) {
      if (strayHistory) { params.delete('bill'); params.delete('payment'); }
      params.set('workspace',scope.w.id);
      params.set('tab',section);
      history.replaceState(null,'','/workspace?'+params);
    }
    localStorage.setItem(workspaceSelectionKey(),scope.w.id);
    const auditVisit=section==='Audit History'&&scope.w.kind==='Business';
    if ((detail || section==='Settings'&&scope.w.kind!=='Personal' || auditVisit) && warm) {
      // Recheck membership before opening a link using previously loaded workspace data.
      writeWorkspaceScreen(section,workspaceLoading(section),false);
      const role=await rpc('member_role',{w:scope.w.id});
      if (visit!==workspaceVisit || data!==scope || scope.generation!==loadGeneration) return;
      if (!role) { showUnavailableWorkspaceLink(section); return; }
      if (scope.w.kind==='Family' && !Object.hasOwn(scope,'role'))scope.role=role;
      if (scope.role && role!==scope.role) {
        return showWorkspaceSection({refresh:true,navigation,scrollTop});
      }
    }
    if (section==='Reports' && scope.w.kind==='Personal') {
      if (!globalThis.reportsTrial.allowed(scope)) writeWorkspaceScreen(section,workspaceLoading(section),false);
      const granted=await globalThis.reportsTrial.refresh(scope,true);
      if (visit!==workspaceVisit || scope!==data || scope.generation!==loadGeneration) return;
      if (!granted) {
        writeWorkspaceScreen(section,globalThis.reportsTrial.preview(scope));
        if (navigation) focusWorkspaceSection(scrollTop);
        return;
      }
    }
    const feature=workspaceFeature(section,scope.w.kind);
    // A changed role must not expose a previously loaded audit or stale links.
    if(auditVisit) {
      delete scope.businessAudit;
      delete scope.businessBook;
    }
    const missing = workspaceResources(section,scope.w.kind).filter(name => !Object.hasOwn(scope,name));
    if (missing.length || feature && !loadedWorkspaceFeatures.has(feature)) {
      writeWorkspaceScreen(section,workspaceLoading(section),false);
      if (navigation) focusWorkspaceSection(scrollTop);
      await Promise.all([ensureWorkspaceFeature(feature),...missing.map(name => loadWorkspaceResource(name,scope))]);
      if (visit !== workspaceVisit || data !== scope || scope.generation !== loadGeneration) return;
    }
    if (scope.w.kind==='Family' && Object.hasOwn(scope,'role') && !scope.role) {
      data=null;
      throw Error('This family is no longer available to this account.');
    }
    if ((detail || section==='Settings') && scope.w.kind!=='Personal' && !scope.role) { showUnavailableWorkspaceLink(section); return; }
    if (subscriptionLink) {
      if (scope.billing.role!=='Owner') { showUnavailableWorkspaceLink('Subscription'); return; }
      if (params.has('receipt') || params.has('review')) {
        const receipt=params.has('receipt');
        const row=receipt ? await workspaceBilling.readReceipt(scope,params.get('receipt'))
          : await workspaceBilling.readReview(scope,params.get('review'));
        if (visit!==workspaceVisit || scope!==data || scope.generation!==loadGeneration) return;
        if (!row) { showUnavailableWorkspaceLink('Subscription'); return; }
        scope.billing[receipt?'linkedReceipt':'linkedReview']=row;
      }
      // Consume the link once. Refreshing or submitting a payment must not reopen the prompt.
      history.replaceState(null,'',workspaceUrl(section,scope.w.id));
    }
    const showsTotals = scope.w.kind!=='Business' && (section === 'Dashboard' || section === 'Reports');
    if (showsTotals && !workspaceCurrencies().includes(currency)) currency = scope.w.currency;
    const dashboardTarget = section==='Dashboard' && myBudgetingCurrencies()[0];
    const dashboardFx = dashboardTarget && [scope.bills,scope.commandPersonal?.bills].some(rows=>
      rows?.some(bill=>bill.currency!==dashboardTarget));
    if (showsTotals && (section==='Reports' || dashboardFx) || (section === 'Cashbook' && scope.accounts.some(a => a.currency !== myBudgetingCurrencies()[0]))) {
      // An added or removed currency needs a matching exchange-rate response.
      const codes = workspaceCurrencies().join(',');
      if (codes !== scope.rateCodes) {
        scope.rateCodes = codes;
        scope.ratesLoading = true;
        loadWorkspaceRates(scope.generation,codes);
      }
    }
    drawWorkspace();

    if(params.get('manage')==='deletion'&&!dlg.open) {
      history.replaceState(null,'',workspaceUrl(section,scope.w.id));
      return accountClosure.open();
    }
    recordWorkspaceVisit(scope);
    const openingBell=params.get('invitations')==='1' && section==='Dashboard' && scope.w.kind==='Personal';
    void checkPageInvitations(scope,section,params,openingBell);
    if (noticeTarget) return openWorkspaceNotifications(noticeTarget);
    if (subscriptionLink) return workspaceBilling.showEmailLink(scope,params);
    if (openingBell) {
      history.replaceState(null,'',workspaceUrl(section,scope.w.id));
      await ensureWorkspaceFeature('family-hub');
      if (visit===workspaceVisit && data===scope && !dlg.open) await openFamilyNotifications();
      return;
    }
    if (verifyReminders) {
      await ensureWorkspaceFeature('budget-planner');
      if (visit===workspaceVisit && scope===data) {
        // Consume the link once so a refresh cannot reopen a dismissed dialog.
        history.replaceState(null,'',workspaceUrl('Settings',scope.w.id));
        await budgetPlanner.open('reminders');
      }
      return;
    }
    if (section==='Dashboard') globalThis.reminderPrompt?.visit(scope);
    const selected = detail && document.querySelector('[data-history-installment][aria-current="true"]');
    if (selected) {
      selected.focus({preventScroll:true});
      selected.scrollIntoView({block:'center'});
    } else if (navigation && (!missing.length || detail)) focusWorkspaceSection(scrollTop);
  } catch (error) {
    if (visit !== workspaceVisit || redirectSessionError(error)) return;
    const alternative=typeof userAccounts!=='undefined' && userAccounts?.customer()?
      '<div class="row"><a href="/workspace/" data-reopen-account>My workspaces</a>'+userAccounts.button()+'</div>':'';
    const message = `<div class="panel"><p role="alert">${safe(error.message)}</p><button data-retry>Retry</button>${alternative}</div>`;
    if (data?.generation === loadGeneration && sameWorkspaceProfile(data) && !(data?.w?.kind==='Business' && companyIdentity.active(data.w)))
      writeWorkspaceScreen(tab(),message,false);
    else {
      data = null;
      root.innerHTML = workspaceHeader() + `<main id="workspace-content" class="wrap section">${message}</main>`;
    }
  }
}

// After a confirmed financial write, keep only the current, still-fresh
// workspace context. Never renew its access timestamp or reuse changed rows.
function refreshSavedResources(scope,change) {
  if(!scope?.w || scope!==data || !freshWorkspace() || openingWorkspace ||
     !scope.pending || scope.pending.size || scope.ratesLoading || scope.checkedAt>Date.now() ||
     session.appAccess?.customer!==true || session.appAccess.staff_mfa_required || scope.staffMfaRequired)return false;
  const {w}=scope, section=tab();
  if(w.suspended || w.paid_through && !(Date.parse(w.paid_through)>Date.now()) ||
     w.next_seats_at && Date.parse(w.next_seats_at)<=Date.now())return false;
  let affected;
  if(change==='payments' && ['Personal','Family'].includes(w.kind) &&
     (section==='Dashboard' || section==='Payments' || section==='Cashbook' && w.kind==='Personal')) {
    affected=['bills','payments','movements','commandPersonal','cashAccess'];
    if(w.kind==='Family')affected.push('role','roster','familyHub','billing');
  } else if(change==='book' && w.kind==='Business' && w.paid_through && w.business_setup_complete!==false &&
            scope.role && scope.businessBook && !scope.businessBook.read_only &&
            !['Audit History','Settings','Team','Subscription & Billing'].includes(section)) {
    // A member must resolve their current role before the company book is read.
    affected=['role','businessReadRole','businessBook','businessAudit','invites','roster','billing'];
  } else return false;
  const next={...scope,pending:new Map()};
  for(const key of affected)delete next[key];
  data=next;
  return true;
}

// Called on first entry and after writes; only confirmed saves can use the current context.
function workspace({savedScope,change}={}) {
  if (session?.workspaceProfile==='business') sessionStorage.removeItem('mb.intent');
  const intent = sessionStorage.getItem('mb.intent');
  if (intent && !location.search) {
    history.replaceState(null,'','/workspace?tab=Subscription&price='+encodeURIComponent(intent));
    sessionStorage.removeItem('mb.intent');
  }
  return showWorkspaceSection({refresh:!refreshSavedResources(savedScope,change)});
}

async function switchToWorkspaceScreen(id, section, {refresh=false, userNavigation=false,companyDetails=false}={}) {
  const target=data?.spaces?.find(space=>space.id===id);
  if (!section) {
    const sameShell=target && (target.kind==='Business')===(data.w.kind==='Business');
    section=sameShell && workspaceSections(target.kind,undefined,target).includes(tab()) ? tab() : workspaceHome(target?.kind);
  }
  const url=workspaceUrl(section,id)+(companyDetails&&section==='Settings'?'&company=details':'');
  if (userNavigation && globalThis.unsavedWork?.hasPending()) {
    const picker=document.querySelector('[data-space]');
    if(picker) picker.value=data.w.id;
    if(location.pathname+location.search!==url) location.assign(url);
    return;
  }
  setWorkspaceDrawer(false);
  if(dlg.open)dlg.close();
  if(location.pathname+location.search!==url)history.pushState(null,'',url);
  return showWorkspaceSection({refresh,navigation:true,scrollTop:true});
}

function workspaceLink(event) {
  if (!isWorkspaceRoute() || !data || event.defaultPrevented) return;
  const link = event.target.closest?.('a[href]');
  if (!link?.href || link.target && link.target !== '_self' || link.hasAttribute('download')) return;
  const url = new URL(link.href);
  if (url.origin !== location.origin || !isWorkspaceRoute(url.pathname) || url.hash) return;
  if (businessEntry.enabled() && url.searchParams.has('business')) return;
  return url;
}

document.addEventListener('click', event => {
  if (event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
  const url = workspaceLink(event);
  if (!url) return;
  event.preventDefault();
  if(!url.searchParams.has('workspace'))url.searchParams.set('workspace',data.w.id);
  if (globalThis.unsavedWork?.hasPending()) {
    if(url.href!==location.href) location.assign(url.href);
    return;
  }
  setWorkspaceDrawer(false);
  if (url.href !== location.href) history.pushState(null,'',url.href);
  void showWorkspaceSection({navigation:true,scrollTop:true});
});

function prepareWorkspaceLink(event) {
  const url = workspaceLink(event);
  if (!url || data.userId !== session?.user?.id) return;
  if (url.searchParams.get('workspace') && url.searchParams.get('workspace')!==data.w.id) return;
  const section = url.searchParams.get('tab') || workspaceHome(data.w.kind);
  if (!workspaceSections().includes(section)) return;
  // Hover and keyboard focus can warm static assets. Access checks and
  // workspace data belong to the actual visit, even near snapshot expiry.
  ensureWorkspaceFeature(workspaceFeature(section,data.w.kind)).catch(()=>{});
}
document.addEventListener('pointerover',prepareWorkspaceLink);
document.addEventListener('pointerdown',prepareWorkspaceLink,{passive:true});
document.addEventListener('focusin',prepareWorkspaceLink);
window.addEventListener?.('popstate', () => {
  if (isWorkspaceRoute()) {
    setWorkspaceDrawer(false);
    void showWorkspaceSection({navigation:true});
  }
});
window.addEventListener?.('pageshow', event => {
  if (event.persisted && isWorkspaceRoute()) void workspace();
});
window.addEventListener?.('storage', event => {
  if (globalThis.mushavoAccounts || !isWorkspaceRoute() || !session) return;
  if (event.key === 'mb.session' || event.key === null) {
    const next = JSON.parse(localStorage.getItem('mb.session') || 'null');
    if (!next || next.user?.id !== session.user?.id) {
      ++workspaceVisit;
      ++loadGeneration;
      data = null;
      openingWorkspace = null;
      renderedGeneration = null;
      if (dlg.open) dlg.close();
      session = next;
      root.replaceChildren();
      location.replace('/app.html');
      return;
    }
    const previousAccess = session.appAccess;
    session = next;
    if (next.appAccess?.customer !== previousAccess?.customer ||
        next.appAccess?.staff_role !== previousAccess?.staff_role ||
        next.appAccess?.staff_mfa_required !== previousAccess?.staff_mfa_required) void workspace();
  }
});

// A bill can become overdue with no edit to any server row. Only redraw an
// already loaded view. A new navigation, open form or save takes precedence.
function refreshWorkspaceDay() {
  if (document.hidden || calendarVisit!==workspaceVisit || !session?.user?.id ||
      data?.userId!==session.user.id || data.generation!==loadGeneration ||
      data.w.kind==='Business' || !['Dashboard','Payments','Reports'].includes(tab()) ||
      workspaceDay===today() || data.pending?.size || data.ratesLoading ||
      globalThis.unsavedWork?.hasPending() || document.querySelector('dialog[open], [aria-busy="true"]') ||
      document.activeElement?.matches?.('input,textarea,select,[contenteditable="true"]')) return;
  drawWorkspace();
}
// Android checks the calendar as part of its own workspace refresh.
if (!window.Capacitor?.isNativePlatform?.()) {
  document.addEventListener('visibilitychange',refreshWorkspaceDay);
  document.addEventListener('close',refreshWorkspaceDay,true);
  window.addEventListener?.('focus',refreshWorkspaceDay);
  window.setInterval?.(refreshWorkspaceDay,30000);
}
function drawWorkspace(){const w=data.w,t=tab();let body='';
const day=today();
if (workspaceDay!==day) {
  workspaceDay=day;
  if (followCurrentMonth) month=day.slice(0,7);
}
if(t==='Subscription' || t==='Subscription & Billing') return writeWorkspaceScreen(t,renderWorkspaceBilling(data));
if(t==='Settings'){
  if(w.kind==='Business'&&companyEditorOpen())return writeWorkspaceScreen(t,
    '<a class="settings-back" href="'+safe(workspaceUrl('Settings',w.id))+'">← Back to Settings</a>'+businessLedger.render(t));
  return writeWorkspaceScreen(t,workspaceSettings());
}
if(w.kind==='Business' && t!=='Team')return writeWorkspaceScreen(t,businessLedger.render(t));
if(t==='Dashboard')return writeWorkspaceScreen(t,commandCenter());
if(t==='Family & Members')return writeWorkspaceScreen(t,familyHubScreen(data));
if(t==='Cashbook')return writeWorkspaceScreen(t,cashbook());
if(t==='Reports' && w.kind==='Personal' && !globalThis.reportsTrial.allowed(data))
  return writeWorkspaceScreen(t,globalThis.reportsTrial.preview(data));
const lookup = ['Reports','Payments'].includes(t) ? occurrenceLookup() : undefined;
if(t==='Reports') {
  const os=monthOccurrences(month,currency,lookup);
  body=monthOverview(os,monthlyTotals(os))+
    (typeof spendingTrends==='undefined'?'':spendingTrends.customer(data,month,currency,day))+'<section class="panel month-bills"><div class="between"><h2>Monthly breakdown</h2>'+
    '<div class="row report-actions"><button data-export>Export CSV</button><button data-print>Print / Save PDF</button></div></div>'+
    (os.map(billrow).join('') || workspaceEmpty('No matching bills this month.'))+
    '</section>'+(globalThis.paymentExport?.render(data,month,currency)||'')+
    '<div id="workspace-exchange">'+exchangeContents(lookup)+'</div>';
}
if(t==='Payments') {
  const params=new URLSearchParams(location.search);
  if(params.has('bill')) return writeWorkspaceScreen(t,paymentHistoryDetail(params.get('bill'),params.get('payment')));
  const billsById=new Map(data.bills.map(bill=>[bill.id,bill]));
  const history=data.payments.map(p=>{
    const b=billsById.get(p.bill_id);
    if (!b) return '';
    const payer=w.kind==='Family' && p.payer_name?' · Paid by '+displayText(p.payer_name):'';
    return '<a class="entry payment-history-row" data-payment-history="'+safe(p.id)+'" href="'+safe(paymentHistoryUrl(b.id,p.id))+'">'+
      '<span><strong>'+displayText(b.name)+'</strong><small>'+(b.archived_at?'Deleted · ':'')+(p.voided_at?'Reversed · ':'')+'Paid '+safe(p.paid_date)+payer+'</small></span><b>'+money(p.amount,b.currency)+'</b></a>';
  }).join('');
  body='<section class="panel"><div class="row"><label>Month<input type="month" data-month value="'+safe(month)+'"></label>'+
    paymentViewPicker()+'<label>Search bills<input data-search type="search" value="'+safe(search)+'" placeholder="Name, category or currency"></label></div>'+
    '<div id="bill-list">'+paymentList(lookup)+'</div></section><section class="section panel"><h2>Payment history</h2>'+
    (history||workspaceEmpty('Your recorded payments will appear here.'))+'</section>';
}
if(t==='Support') {
  const tickets = data.tickets.map(ticket => line(ticket.subject,ticket.status,action('Open thread','thread',ticket.id)));
  body = box(heading('Open a support ticket') + form('ticket',
    ticketAudienceNotice(w,'ticket-audience') +
    field('Subject','subject','text','maxlength="140" aria-describedby="ticket-audience"') +
    select('Category','category',['Account','Subscription/payment','Notifications','Technical','Other']) +
    select('Priority','priority',['Low','Normal','High','Urgent'],'Normal') +
    '<label>Description<textarea name="message" required maxlength="4000" aria-describedby="ticket-audience"></textarea></label>','Submit ticket')) +
    box(heading(w.kind==='Family'?'Family workspace tickets':'Your tickets') + (tickets.join('') || workspaceEmpty('No tickets yet.')));
}
writeWorkspaceScreen(t,extraBody(t,body,lookup));
}
let paymentFilterSpace='',paymentFilter='Active';
function paymentView() {
  if(paymentFilterSpace!==data.w.id){paymentFilterSpace=data.w.id;paymentFilter='Active';}
  return paymentFilter;
}
function paymentViewPicker() {
  const view=paymentView();
  return '<label>Payments<select data-payment-view>'+['Active','Deleted','All'].map(value=>
    '<option'+(value===view?' selected':'')+'>'+value+'</option>').join('')+'</select></label>';
}
function paymentList(lookup = occurrenceLookup()) {
  const query=search.toLowerCase();
  const view=paymentView();
  const bills=data.bills.filter(b=> (view==='All'||(view==='Deleted')===!!b.archived_at)
    && [b.name,b.currency,b.category].join(' ').toLowerCase().includes(query));
  return bills.map(bill=>{
    const dates=scheduleIsInactive(bill) ? [] : monthDates(bill,month);
    const renewal=scheduleIsInactive(bill)?null:renewalDate(bill);
    if(renewal && renewal.slice(0,7)<month && renewal<today())dates.push(renewal);
    const scheduleNote=bill.archived_at?'Deleted · View history':renewal?'Next expiry '+safe(renewal):bill.paused?'Schedule removed':bill.plan_paused?'Paused by plan':'No installment due this month';
    if(!dates.length)return '<a class="entry payment-history-row" data-bill-history="'+safe(bill.id)+'" href="'+safe(paymentHistoryUrl(bill.id))+'">'+
      '<span><strong>'+displayText(bill.name)+'</strong><small>'+scheduleNote+'</small></span></a>';
    return dates.map(date=>billrow(lookup(bill,date))).join('');
  }).join('') || workspaceEmpty('No matching bills.');
}


document.addEventListener('change',e=>{
  if(!e.target.matches?.('[data-payment-view]'))return;
  paymentFilter=e.target.value;
  document.querySelector('#bill-list').innerHTML=paymentList();
});
const cats=['Housing','Utilities','School','Insurance','Loan','Subscription','Family contribution','Other'];
// Confirm just this occurrence using the same revision guard as the installment editor.
// Keep the payment and any proof upload as a separate, explicit action.
const amountConfirmations=new WeakMap();
function confirmInstallmentAmount(item) {
  if(!item?.estimated || item.status==='Paid' || item.b.purchase || scheduleIsInactive(item.b))return;
  const {b,d,space}=item;
  if(space ? !commandCanWrite(space) : !workspaceCanRecord(b))return;
  const label=space ? space.kind+' · ' : '';
  modal('Confirm amount', '<p><b>'+displayText(b.name)+'</b> · '+safe(label+d)+'</p>'+
    '<p>This amount is an estimate. Check the final amount for this installment. You can record the payment separately on the next screen.</p>'+
    form('confirm-amount',amountInput('Final amount ('+b.currency+')','amount',b.currency,{value:b.amount}),'Confirm amount'));
  amountConfirmations.set(dlg.querySelector('form'),{item,scope:data,visit:workspaceVisit,key:crypto.randomUUID()});
  pageForms.set('confirm-amount',saveInstallmentAmount);
}
async function saveInstallmentAmount(_,v,f) {
  const entry=amountConfirmations.get(f);
  if(!entry || !dlg.open || !f.isConnected || entry.scope!==data || entry.visit!==workspaceVisit || data.userId!==session?.user?.id)
    throw Error('Open this installment again in the current workspace.');
  const {item,scope,visit,key}=entry,{b,d,nominal,space}=item;
  if(space ? !commandCanWrite(space) : !workspaceCanRecord(b))throw Error('You no longer have access to edit this bill.');
  await rpc('edit_installment',{p_id:key,p_bill:b.id,p_due:nominal,p_revision:b.plan_revision||0,
    p_action:'edit',p_values:{date:d,amount:v.amount,estimated:false}});
  amountConfirmations.delete(f);
  if(scope!==data || visit!==workspaceVisit || !dlg.open || !f.isConnected)return;
  dlg.close();
  await workspace();
  if(visit+1!==workspaceVisit || data?.w?.id!==scope.w.id || data.userId!==scope.userId ||
     session?.user?.id!==scope.userId || dlg.open)return;
  // A concurrent payment, plan change or new estimate must not open a stale form.
  const fresh=space ? commandView?.scope===data && commandView.byId.get(b.id+'/'+d) :
    data.bills?.find(row=>row.id===b.id && row.workspace_id===data.w.id);
  const next=space ? fresh : fresh && data.payments && occurrence(fresh,d);
  if(!next || next.estimated || next.nominal!==nominal || next.status==='Paid' || scheduleIsInactive(next.b) ||
    Number(next.b.plan_revision)!==Number(b.plan_revision||0)+1 || minorUnits(next.b.amount,b.currency)!==minorUnits(v.amount,b.currency) ||
    (space ? next.space.id!==space.id || !commandCanWrite(next.space) : !workspaceCanRecord(next.b)))
    return notify('Amount confirmed. Review this installment before recording a payment.');
  if(space)commandRecord(next);
  else showDetail(b.id,d);
}
function showDetail(id,date) {
  const bill=data.bills.find(b=>b.id===id);
  const item=occurrence(bill,date);
  const history=item.rows.map(p=>
    `<p>${safe(p.paid_date)} · ${money(p.amount,bill.currency)} · ${safe(p.method)} · Paid by ${displayText(p.payer_name)} · Recorded by ${displayText(p.recorder_name)} · ${displayText(p.reference)} ${proofButton(p)}</p>`
  ).join('') || '<p>No payments recorded for this due date.</p>';
  let recordForm='';
  if(item.estimated && item.status!=='Paid' && workspaceCanRecord(bill)) {
    recordForm='<button type="button" class="primary" data-confirm-amount="'+safe(id)+'" data-date="'+safe(date)+'">Confirm amount</button>';
  } else if(item.status!=='Paid' && workspaceCanRecord(bill)) {
    recordForm=form('record',
      `<input type="hidden" name="id" value="${safe(id)}"><input type="hidden" name="due" value="${safe(item.nominal)}">`+
      `<input type="hidden" name="revision" value="${safe(bill.plan_revision||0)}"><input type="hidden" name="key" value="${crypto.randomUUID()}">`+
      amountInput('Amount paid ('+bill.currency+')','amount',bill.currency,{max:item.left,value:item.left})+
      field('Actual paid date','paid','date',`max="${today()}" value="${today()}"`)+
      select('Payment method','method',['EFT','Cash','Card','Bank deposit','Other'])+payerSelect()+
      '<label>Reference (optional)<input name="reference" maxlength="160"></label>','Record payment');
  }
  const planner=!bill.purchase && !bill.archived_at && !scheduleIsInactive(bill) ? installmentButton('Installment and target','installment',id,date) : '';
  modal(displayText(bill.name),
    `<p>${safe(date)} · ${safe(bill.category)} · ${occurrenceStatusLabel(item)}</p>`+
    `<p>Due <b>${money(item.b.amount,bill.currency)}</b> · Recorded <b>${money(item.paid,bill.currency)}</b></p>`+
    `<div class="big">${money(item.left,bill.currency)}</div><small>${item.expired?'Renewal cost':'Remaining balance'}</small>`+
    `<div class="row">${planner}</div><h3>History</h3>${history}${recordForm}`);
}
document.addEventListener('click',async e=>{let b=e.target.closest('button');if(!b)return;let a=b.dataset;
if('retry'in a)workspace();
if('add'in a){
  modal('Schedule a bill',form('bill',field('Bill name','name','text','maxlength="160"')+
    billCurrencyPicker(data.w)+amountInput('Amount due','amount',data.w.currency)+
    select('Category','category',cats)+field('First due date','due_date','date',`value="${today()}"`)+
    billTimingField('recurrence',select('Recurrence','recurrence',['Once-off','Monthly','Quarterly','Yearly','Every N months','Every N days']))+
    dueBasisField('Once-off')+
    '<div data-custom-interval hidden>'+billTimingField('interval_count',field('Interval for custom schedules','interval_count','number','disabled min="1" max="3650" value="1"'))+'</div>'+
    billTimingField('reminder',field('Reminder days before due date','reminder','number','min="0" max="30" value="3"'))+
    billReminderSetup(data.w.id)+(data.w.kind==='Family'?choice('Responsible member','responsible',data.roster.map(m=>[m.id,m.name])):'')+
    '<label>Notes (optional)<textarea name="notes" maxlength="1000"></textarea></label>','Save bill'));
  setupBillHelp(data.w);
}
if('detail'in a)showDetail(a.detail,a.date);
if('confirmAmount'in a){
  const bill=data.bills.find(row=>row.id===a.confirmAmount && row.workspace_id===data.w.id);
  if(bill)confirmInstallmentAmount(occurrence(bill,a.date));
}
if('movement'in a)modal('Cashbook movement',form('movement',field('Description','label')+select('Direction','direction',['Cash In','Cash Out'])+currencyPicker('Currency','currency',data.w.currency,myBudgetingCurrencies())+amountInput('Amount','amount',data.w.currency)+field('Value date','date','date',`value="${today()}"`),'Save movement'));
if ('export' in a) {
  const finish = globalThis.unsavedWork?.begin();
  try {
    if (data.w.kind==='Personal' && !await globalThis.reportsTrial.authorize(data)) return;
    const rows = [['Name', 'Due date', 'Currency', 'Due', 'Recorded', 'Remaining']];
    const items=monthOccurrences(month,currency), revised=items.some(item=>item.b.installment_plan || item.nominal!==item.d);
    if(revised){rows[0][1]='Effective due date';rows[0].push('Original due date','Paid dates');}
    for (const item of items) {
      const row=[item.b.name,item.d,currency,decimalAmount(minorUnits(item.expired?item.paid:item.b.amount,currency),currency),item.paid,item.expired?decimalAmount(0n,currency):item.left];
      if(revised)row.push(item.nominal,item.rows.map(p=>p.paid_date).join(', '));
      rows.push(row);
    }
    const cell = value => {
      const text = String(value);
      const guarded = /^[\t\r\n]|^\s*[=+@＝＋－＠-]/u.test(text) ? "'" + text : text;
      return '"' + guarded.replaceAll('"', '""') + '"';
    };
    const csv = rows.map(row => row.map(cell).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], {type: 'text/csv'}));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'mushavo-' + month + '.csv';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } finally { finish?.(); }
}
});
document.addEventListener('input',e=>{if(e.target.hasAttribute('data-search')){search=e.target.value;document.querySelector('#bill-list').innerHTML=paymentList()}});
document.addEventListener('change',e=>{let el=e.target;if(el.name==='viewCurrency'){currency=el.value;localStorage.setItem('mb.currency.'+data.w.id,currency);drawWorkspace()}if(el.name==='status'){filter=el.value;drawWorkspace()}if(el.hasAttribute('data-month')&&el.value){month=el.value;followCurrentMonth=month===today().slice(0,7);drawWorkspace()}});

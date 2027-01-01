'use strict';

const commandStates = ['All statuses','Upcoming','Due soon','Overdue','Partial','Paid','Expired'];
const commandPriority = ['Overdue','Partial','Due soon','Upcoming','Paid','Expired'];
const commandRank = item => commandPriority.indexOf(item.overdue ? 'Overdue' : item.status);
const commandMonthFormat = new Intl.DateTimeFormat('en', {month:'long',year:'numeric',timeZone:'UTC'});
const commandDateFormat = new Intl.DateTimeFormat('en', {day:'numeric',month:'short',year:'numeric',timeZone:'UTC'});
const commandMonthChip = new Intl.DateTimeFormat('en', {month:'short',timeZone:'UTC'});
const commandMethods = ['EFT','Cash','Card','Bank deposit','Other'];
const commandCadences = ['Once-off','Monthly','Quarterly','Yearly','Every N months','Every N days'];
let commandView;

// Only this tab's display preference is stored. No bill data or shared settings change.
const commandScopeFallback = new Map();
function commandFamilyScope(scope,userId) {
  const own=scope.commandPersonal?.w;
  if(scope.w.kind!=='Family' || !userId || own?.kind!=='Personal' || own.owner_id!==userId) return null;
  const key='mb.dashboard.scope.'+userId+'.'+scope.w.id;
  let saved=commandScopeFallback.get(key);
  if(!saved)try {saved=sessionStorage.getItem(key);} catch { /* Storage can be unavailable in private browsing. */ }
  return {key,value:saved==='family'?'family':'combined'};
}
function commandScopeSwitch(choice) {
  if(!choice)return '';
  const description=choice.value==='combined'?'Totals include your Personal bills.':'Only Family bills are shown.';
  return '<div class="cc-scope" role="group" aria-label="Bills included on this dashboard" aria-description="'+description+'">'+
    '<button type="button" data-cc-scope="family" aria-pressed="'+(choice.value==='family')+'">Family only</button>'+
    '<button type="button" data-cc-scope="combined" aria-pressed="'+(choice.value==='combined')+'">Family + my bills</button></div>';
}

async function readCommandPersonal(scope) {
  const isOwn = space => space.kind === 'Personal' && space.owner_id === scope.userId;
  const spaces = scope.spaces || await api(q('workspaces?select=*&kind=eq.Personal&owner_id=eq.' + encodeURIComponent(scope.userId)));
  const w = spaces.find(isOwn);
  if (!w) return {bills:[],payments:[]};
  const [bills,payments] = await Promise.all(['bills','payments'].map(name => readWorkspaceResource(name,{w})));
  return {w,bills,payments};
}

function commandMonthAfter(period, n) {
  const date = new Date(period + '-01T00:00:00Z');
  date.setUTCMonth(date.getUTCMonth()+n);
  return date.toISOString().slice(0,7);
}

function commandData(scope, userId, period, status, day) {
  const owner = scope.w.kind === 'Personal' && scope.w.owner_id === userId;
  const selected = owner || scope.w.kind === 'Family' ? [scope] : [];
  const personal = scope.commandPersonal;
  const familyScope=commandFamilyScope(scope,userId);
  // Choose the source before calculating dates, history, status filters or amounts.
  if (familyScope?.value==='combined') selected.push(personal);
  const months = Array.from({length:7}, (_,n) => commandMonthAfter(period,n));
  const previous = [], current = [], groups = months.map(() => []), inactiveHistory = [];
  const members = new Map((scope.w.kind === 'Family' ? scope.roster || [] : []).map(row => [row.id,row]));
  const fallback = [...members.values()].find(member => member.role === 'Owner') ||
    {id:'household',name:'Household account',role:'Unassigned family payments'};
  const end = months.at(-1), asOf = Date.parse(day);
  const byDate = (a,b) => a.d.localeCompare(b.d) || a.b.name.localeCompare(b.b.name);
  let next = null;
  let firstBill = selected.length > 0 && selected.every(source => Array.isArray(source.bills));
  for (const source of selected) {
    const paymentsByBill = groupRows(source.payments || [], row => row.bill_id);
    for (const bill of source.bills || []) {
      if (bill.workspace_id !== source.w.id) continue;
      firstBill = false;
      const payments = paymentsByBill.get(bill.id) || [];
      if (scheduleIsInactive(bill)) {
        // Paused schedules contribute booked installments only to the financial summary.
        for (const item of recordedMonthOccurrences(bill,period,payments,asOf)) {
          inactiveHistory.push(item);
        }
        continue;
      }
      const paymentsByDue = groupRows(payments,row => row.due_date);
      // Calculate only months this schedule can reach. One-time records never scan historical months.
      const start = scheduleStart(bill);
      const step = bill.installment_plan ? 1 : {Monthly:1,Quarterly:3,Yearly:12,'Every N months':Number(bill.interval_count)}[bill.recurrence] || 1;
      for (let m=start; m<=end; m=commandMonthAfter(m,step)) {
        for (const date of monthDates(bill,m)) {
          const item = occurrence(bill,date,paymentsByDue.get(installmentSlot(bill,date).nominal) || [],asOf);
          const daysLeft = (Date.parse(date)-asOf)/86400000;
          item.reminder = !bill.archived_at && daysLeft <= (bill.reminder ?? 3);
          item.space = source.w;
          item.member = source.w.kind === 'Family' ? members.get(bill.responsible) || fallback : null;
          const matches = status === 'All statuses' || item.status === status || (status === 'Overdue' && item.overdue);
          // The status picker narrows the schedule. Progress must still use the entire month.
          if(bill.archived_at && item.status==='Paid'){
            if(m===period)inactiveHistory.push(item);
            continue;
          }
          if (m === period) current.push(item);
          if (matches && !item.expired && item.status !== 'Paid' && (!next || byDate(item,next)<0)) next = item;
          if (m < period) {
            if (item.status !== 'Paid' && (!item.expired || matches)) previous.push(item);
          } else if (matches) groups[months.indexOf(m)].push(item);
        }
        if (bill.recurrence === 'Once-off' && !bill.installment_plan) break;
      }
    }
  }
  previous.sort(byDate);
  for (const group of groups) group.sort((a,b) => commandRank(a)-commandRank(b) || byDate(a,b));
  const attention = [...previous,...current];
  const workloads = groupRows(attention.filter(item => item.member), item => item.member.id);
  // A payment can still be opened from the Family assignments when its schedule row is filtered out.
  const byId = new Map([attention,...groups.slice(1)].flatMap(rows => rows.map(item => [item.b.id+'/'+item.d,item])));
  return {scope,period,status,months,previous,current,groups,inactiveHistory,attention,workloads,byId,next,firstBill,familyScope};
}

function commandTotals(items) {
  const codes = groupRows(items, item => item.b.currency);
  const rows = [...codes].map(([code,occurrences]) => ({code,totals:monthlyTotals(occurrences,code)}));
  // The original-currency report filter and shared entry default are separate preferences.
  const target = myBudgetingCurrencies()[0];
  const rates = exchangeDate(data.rateSnapshot) ? data.rateSnapshot.rates : null;
  const {totals} = exchangeTotals(rows,target,rates);
  const display = key => {
    if (totals[key] !== null) return money(totals[key],target);
    return rows.filter(row => minorUnits(row.totals[key],row.code)!==0n)
      .map(row => money(row.totals[key],row.code)).join(' + ') || money(0,target);
  };
  let percent = 0;
  if (totals.due !== null && totals.paid !== null && minorUnits(totals.due,target)>0n) {
    const due = minorUnits(totals.due,target);
    percent = Math.min(100,Number((minorUnits(totals.paid,target)*100n+due/2n)/due));
  } else if (rows.length === 1) {
    const {code,totals:original} = rows[0], due=minorUnits(original.due,code);
    if (due) percent = Math.min(100,Number((minorUnits(original.paid,code)*100n+due/2n)/due));
  } else if (items.length) percent = Math.round(100*items.filter(item => item.status === 'Paid').length/items.length);
  const originals = rows.filter(row=>minorUnits(row.totals.remaining,row.code)>0n);
  const compareCode = totals.remaining!==null ? target : originals.length===1 ? originals[0].code : null;
  const compareUnits = compareCode ? minorUnits(totals.remaining??originals[0].totals.remaining,compareCode) : null;
  return {display,percent,remaining:totals.remaining,foreign:rows.some(row=>row.code!==target),compareCode,compareUnits};
}

function commandCanWrite(space) {
  if (!space || space.suspended) return false;
  if (space.kind === 'Personal') return space.owner_id === session.user.id;
  return space?.id === data.w.id && space.kind === 'Family' && ['Owner','Member','Reviewer'].includes(data.role) &&
    Date.parse(space.paid_through)>Date.now();
}
const commandMeter = (percent,label) => `<progress max="100" value="${percent}" aria-label="${safe(label)}">${percent}%</progress>`;
const commandTag = (name,style='') => `<span class="cc-tag ${safe(style)}">${displayText(name)}</span>`;
const commandAction = (label,op,key='') => `<button type="button" data-cc-${op}="${safe(key)}">${safe(label)}</button>`;
const commandMetricPaths = [
  'M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM8 3v4m8-4v4M3 10h18M8 15h3',
  'M4 8l12-5 2 5M5 8h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2ZM21 12h-5a2 2 0 0 0 0 4h5',
  'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 7v5l3 2',
  'M9 6h12M9 12h12M9 18h12M3 6h1m-1 6h1m-1 6h1'
];
function commandMetrics(view) {
  const selected=[...view.current,...view.inactiveHistory], totals=commandTotals(selected), all=commandTotals(view.attention);
  const open = view.attention.filter(item => item.status !== 'Paid' && !item.expired);
  const late = open.filter(item => item.overdue).length;
  const assigned = open.filter(item => item.space.kind === 'Personal' || item.member?.id === session.user.id).length;
  const helper = !open.length ? 'All clear' : all.remaining === null ? 'Original currencies' :
    all.foreign ? 'Converted to '+myBudgetingCurrencies()[0] : view.previous.length ? 'Includes earlier bills' : 'Still outstanding';
  const cards = [
    ['Due this month',totals.display('due'),selected.length ? totals.percent+'% paid this month'+(view.inactiveHistory.length?' · Includes history from inactive bills':'') : 'No bills in this view',commandMeter(totals.percent,'Paid this month')],
    ['Outstanding',all.display('remaining'),helper,''],['Overdue',late,late?'Due date has passed':'No overdue bills',''],
    view.scope.w.kind==='Family' ? ['Assigned to me',assigned,'Including earlier bills',''] : ['Bills left',open.length,'Including earlier bills','']
  ];
  return cards.map(([label,value,caption,meter],index) => {
    const full=safe(value);
    // Keep each Family currency with its amount when it fits, and allow long amounts to wrap at the code.
    const formatted=full.replace(/([A-Z]{3})[\u00a0\u202f]|[\u00a0\u202f]([A-Z]{3})/gu,(_,prefix,suffix)=>prefix?prefix+' ':' '+suffix);
    const display=view.scope.w.kind==='Family' && formatted.includes(' + ')
      ? formatted.split(' + ').map(item=>'<span>'+item+'</span>').join(' + ') : formatted;
    const amount=typeof value==='string'
      ? `<strong class="cc-metric-money" title="${full}">${display}</strong>`
      : `<strong>${full}</strong>`;
    const icon = `<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"><path d="${commandMetricPaths[index]}"/></svg>`;
    return `<article class="cc-metric${label==='Overdue' && late ? ' cc-metric-alert' : ''}"><span>${icon}${label}</span>${amount}<footer>${meter}${safe(caption)}</footer></article>`;
  }).join('');
}

function commandFacts(pairs) {
  return '<dl class="cc-facts">'+pairs.map(([label,value]) => `<div><dt>${safe(label)}</dt><dd>${displayText(value)}</dd></div>`).join('')+'</dl>';
}

function commandDueRow(item) {
  const {b,d,space,rows}=item, key=b.id+'/'+d;
  const payers = [...new Set(rows.map(row => row.payer_name).filter(Boolean))].join(', ');
  const paid = item.status === 'Paid', statusStyle = paid ? 'cc-paid' : item.overdue ? 'cc-late' : item.reminder ? 'cc-attention' : '';
  const date = new Date(d+'T00:00:00Z'), formatted = commandDateFormat.format(date);
  return `<details class="cc-item ${statusStyle}"><summary>
    <span class="cc-date"><b>${date.getUTCDate()}</b><small>${commandMonthChip.format(date)}</small></span>
    <span class="cc-item-name"><strong>${displayText(b.name)}</strong>${commandTag(space.kind,space.kind==='Family'?'cc-family':'cc-personal')}
    <small>${formatted} · ${occurrenceStatusLabel(item)}${paid && payers?' · Paid by '+displayText(payers):''}</small></span>
    <b class="cc-item-amount">${item.status==='Partial'?money(item.left,b.currency)+' left':money(b.amount,b.currency)}</b><i class="cc-chevron" aria-hidden="true"></i></summary>
    <div class="cc-item-body" data-cc-body="${safe(key)}"></div></details>`;
}
function commandPaymentAction(item,label='Record payment') {
  const key=item.b.id+'/'+item.d;
  return item.estimated ? commandAction('Confirm amount','confirm',key) : commandAction(item.expired?'Renew':label,'record',key);
}
function commandDueDetails(item) {
  const {b,d,space,member,rows}=item, key=b.id+'/'+d, paid=item.status==='Paid';
  const payers=[...new Set(rows.map(row=>row.payer_name).filter(Boolean))].join(', ');
  return `${commandFacts([['Responsible',member?.name || accountDisplayName(session.user)],['Category',b.category],['Amount due',money(b.amount,b.currency)],['Paid',money(item.paid,b.currency)],[item.expired?'Renewal cost':'Outstanding',money(item.left,b.currency)]])}
    <div class="cc-tags">${commandTag(occurrenceStatusLabel(item))}${payers?commandTag('Paid by '+payers):''}${!b.purchase && !b.archived_at ? commandTag('Reminder window starts '+(b.reminder ?? 3)+' days before') : ''}</div>
    ${rows.length ? '<ul class="cc-history" aria-label="Payment history">'+rows.map(p=>`<li><span>${safe(p.paid_date)} · ${money(p.amount,b.currency)} · ${safe(p.method)}${p.payer_name?' · Paid by '+displayText(p.payer_name):''}${p.recorder_name?' · Recorded by '+displayText(p.recorder_name):''}${p.reference?' · '+displayText(p.reference):''}${p.notes?' · '+displayText(p.notes):''}</span>${p.proof_path ? commandAction('View proof','proof',p.id) : ''}</li>`).join('')+'</ul>' : ''}
    <div class="cc-actions">${!b.purchase && !b.archived_at && space.id===data.w.id?installmentButton('Installment and target','installment',b.id,d):''}${paid ? commandTag('Paid in full','cc-family') : commandCanWrite(space) ? (b.archived_at?'':commandAction('Edit','edit',key))+commandPaymentAction(item) : ''}</div>`;
}
const commandEmpty = (heading,description) => `<div class="cc-empty"><strong>${heading}</strong><p>${description}</p></div>`;
const commandEmptyMonth = () => commandEmpty('No payments this month','There are no scheduled payments for this month and filter.');
function commandGroupAmount(items,filtered) {
  return items.length ? items.length+' payment'+(items.length===1?'':'s')+' · '+commandTotals(items).display('remaining')+' outstanding' : filtered ? 'No matching payments' : 'No payments scheduled';
}
function commandGroup(view,index) {
  const previous = index === -1, items = previous ? view.previous : view.groups[index];
  const title = previous ? (items.some(o=>o.expired)?'Earlier bills and renewals':'Previous unpaid') : commandMonthFormat.format(new Date(view.months[index]+'-01'));
  const header = `<span><small>${previous?'Earlier months':index===0?'Selected month':'Upcoming month'}</small><b>${title}</b></span>
    <span class="cc-group-total" data-cc-group-total="${index}">${safe(commandGroupAmount(items,view.status!=='All statuses'))}</span>`;
  if (index > 0) return `<details class="cc-group" data-cc-future="${index}"><summary>${header}<i aria-hidden="true" class="cc-chevron"></i></summary><div class="cc-rows"></div></details>`;
  return `<section class="cc-group"><header>${header}</header><div class="cc-rows">${items.map(commandDueRow).join('')||commandEmptyMonth()}</div></section>`;
}
function commandWorkload(view) {
  const members = [...view.workloads].map(([id,items]) => {
    const sorted=[...items].sort((a,b)=>a.d.localeCompare(b.d));
    const rank = items.reduce((best,item)=>Math.min(best,commandRank(item)),Infinity);
    const totals=commandTotals(items);
    return {id,items:sorted,member:items[0].member,rank,totals};
  });
  members.sort((a,b)=>{
    if(a.rank!==b.rank)return a.rank-b.rank;
    if(a.totals.compareCode && a.totals.compareCode===b.totals.compareCode) {
      const av=a.totals.compareUnits,bv=b.totals.compareUnits;
      if(av!==bv)return av>bv?-1:1;
    }
    return a.member.name.localeCompare(b.member.name);
  });
  return members.map(({id,items,member,rank,totals})=>{
    const next=items.find(item=>item.status!=='Paid'), overdue=items.filter(item=>item.overdue).length;
    const color = [...id].reduce((total,char)=>total+char.codePointAt(0),0)%5;
    const tint=/^#[a-f0-9]{6}$/i.test(member.colour) ? member.colour : '';
    const avatarStyle=tint ? ' style="background:color-mix(in srgb,'+tint+' 25%,white);border:2px solid '+tint+';color:#152a2a"' : '';
    return `<article class="cc-member"><header><span class="cc-avatar cc-avatar-${color}"${avatarStyle}>${safe(accountInitials(member.name))}</span>
      <span><strong>${displayText(member.name)}</strong><small>${safe(member.relationship || member.role)}</small></span>${commandTag(['Overdue','Partial','Due soon','On track','Paid','Expired'][rank],['cc-late','cc-attention','cc-attention','cc-paid','cc-paid','cc-attention'][rank])}</header>
      ${commandFacts([['Assigned',items.length],['Total due',totals.display('due')],['Paid',totals.display('paid')],['Outstanding',totals.display('remaining')]])}
      ${commandMeter(totals.percent,'Assigned payments paid')}<small>${totals.percent}% paid${overdue?' · '+overdue+' overdue':''}</small>
      <p>${next?'<b>Next</b> · '+displayText(next.b.name)+' · '+commandDateFormat.format(new Date(next.d)):'All assigned payments are paid'}</p>
      <details data-cc-member="${safe(id)}"><summary><span class="cc-when-closed">View payments</span><span class="cc-when-open">Hide payments</span><i class="cc-chevron" aria-hidden="true"></i></summary>
      ${items.map(item=>`<div class="cc-member-item"><span><b>${displayText(item.b.name)}</b><small>${safe(item.d)} · ${occurrenceStatusLabel(item)} · ${money(item.left,item.b.currency)} ${item.expired?'to renew':'outstanding'}</small></span>${item.status!=='Paid' && commandCanWrite(item.space) ? commandPaymentAction(item,'Record'):''}</div>`).join('')}</details></article>`;
  }).join('') || commandEmpty('No family bills in this view','Family bills for the selected month and earlier unpaid bills appear here under the person looking after them.');
}

function commandSpotlight(view) {
  const space = view.scope.w;
  if (view.firstBill) {
    if (!commandCanWrite(space)) return commandEmpty('No bills scheduled yet','Bills added to this workspace will appear here.');
    return `<section class="cc-spotlight cc-first-bill" aria-labelledby="cc-first-title"><div>
      <h2 id="cc-first-title">Start with a bill you know</h2><p>Enter the amount and due date for rent, electricity or another bill you pay.</p></div>
      <div class="cc-actions"><button class="cc-add" type="button" data-cc-schedule>Schedule your first bill</button>
      ${commandAction('Record a purchase','purchase')}</div></section>`;
  }
  const item = view.next;
  if (!item) return '';
  const key = item.b.id+'/'+item.d;
  const label = space.kind==='Personal' ? 'Your next bill' : item.space.kind==='Family' ? 'Next family bill' : 'Next personal bill';
  const writable = commandCanWrite(item.space);
  return `<section class="cc-spotlight" aria-labelledby="cc-next-title"><div><p class="cc-eyebrow">${label}</p>
    <h2 id="cc-next-title">${displayText(item.b.name)}</h2><p>Due ${commandDateFormat.format(new Date(item.d))} · ${money(item.left,item.b.currency)} left · ${safe(occurrenceStatusLabel(item))}</p></div>
    <div class="cc-actions">${writable ? commandPaymentAction(item) : commandAction('View bill','view',key)}</div></section>`;
}

function commandRateNote(view) {
  const target=myBudgetingCurrencies()[0];
  const foreign=items=>items.some(item=>item.b.currency!==target);
  if (!foreign(view.attention) && !foreign(view.inactiveHistory) && !view.groups.some(foreign)) return '';
  const snapshot=data.rateSnapshot;
  if (!snapshot && data.ratesLoading) return '<p class="exchange-rate-note">Loading exchange rates…</p>';
  return exchangeRateNote(snapshot,exchangeDate(snapshot));
}

function commandCenter() {
  const day = today();
  const view = commandView = commandData(data,session.user.id,month,filter,day);
  const family = data.w.kind === 'Family';
  const add = !view.firstBill && commandCanWrite(data.w) ? '<button class="primary cc-add" type="button" data-cc-add><span aria-hidden="true">+</span> Add payment</button>' : '';
  const targets = installmentButton('Set-aside targets','targets')+
    '<button type="button" data-savings-goals>Savings goals</button>';
  const header = `<header class="cc-head"><div><p class="cc-eyebrow">${family?'Family':'Personal'} dashboard</p>
    <h1>${commandMonthFormat.format(new Date(month+'-01'))}</h1></div>${view.firstBill?targets:add}${commandScopeSwitch(view.familyScope)}</header>`;
  const start = `<section class="cc-screen" id="command-center">${header}${commandSpotlight(view)}`;
  if (view.firstBill) return start + '</section>';
  const scopeNote = view.status === 'All statuses' ? '' : view.previous.length
    ? 'The status filter keeps totals and earlier unpaid bills unchanged.'
    : 'The status filter keeps totals unchanged.';
  const rates=commandRateNote(view);
  return start + `<div class="cc-controls"><div class="cc-period"><h2>${month===day.slice(0,7)?'This month':'Selected month'}</h2>
    <div data-cc-rate-note${rates?'':' hidden'}>${rates}</div></div><label><span>Month</span>
    <input type="month" data-month value="${safe(month)}" required></label>${select('Status','status',commandStates,filter)}</div>
    ${scopeNote ? '<p class="cc-scope-note">'+scopeNote+'</p>' : ''}
    <div class="cc-metrics">${commandMetrics(view)}</div>
    <div class="cc-columns${family?'':' cc-personal-bills'}">
    <section class="cc-panel"><div class="cc-schedule-head"><h2>Bill schedule</h2>${targets}</div>
      ${view.previous.length?commandGroup(view,-1):''}${view.groups.map((_,i)=>commandGroup(view,i)).join('')}</section>
    ${family?'<section class="cc-panel"><h2>Who’s looking after each bill?</h2><div class="cc-workload">'+commandWorkload(view)+'</div></section>':''}</div></section>`;
}

function refreshCommandRates() {
  const screen = document.getElementById('command-center');
  if (!screen || commandView?.scope !== data || commandView.firstBill) return;
  screen.querySelector('.cc-metrics').innerHTML=commandMetrics(commandView);
  const note=screen.querySelector('[data-cc-rate-note]');
  note.innerHTML=commandRateNote(commandView);
  note.hidden=!note.innerHTML;
  for (const el of screen.querySelectorAll('[data-cc-group-total]')) {
    const i=Number(el.dataset.ccGroupTotal);
    el.textContent=commandGroupAmount(i<0 ? commandView.previous : commandView.groups[i],commandView.status!=='All statuses');
  }
  const workload = screen.querySelector('.cc-workload');
  if (!workload) return;
  const open = [...screen.querySelectorAll('[data-cc-member][open]')].map(el=>el.dataset.ccMember);
  workload.innerHTML=commandWorkload(commandView);
  for (const el of screen.querySelectorAll('[data-cc-member]')) el.open=open.includes(el.dataset.ccMember);
}

document.addEventListener('toggle',event=>{
  const el=event.target;
  if (!el.open || !commandView || !el.isConnected) return;
  const body=el.querySelector(':scope > [data-cc-body]');
  if (body && !body.hasChildNodes()) {
    const item=commandView.byId.get(body.dataset.ccBody);
    if (item) body.innerHTML=commandDueDetails(item);
  }
  if (el.dataset.ccFuture===undefined || el.dataset.ccRendered) return;
  el.dataset.ccRendered='true';
  el.querySelector('.cc-rows').innerHTML=commandView.groups[Number(el.dataset.ccFuture)].map(commandDueRow).join('')||commandEmptyMonth();
},true);

function commandDialog(eyebrow,title,body) {
  modal(safe(title),body);
  dlg.classList.add('cc-dialog');
  dlg.querySelector('.dialog-heading h2').insertAdjacentHTML('beforebegin','<p class="cc-eyebrow">'+safe(eyebrow)+'</p>');
  const close=dlg.querySelector('[data-close]');
  close.textContent='Close';
  dlg.addEventListener('close',()=>dlg.classList.remove('cc-dialog'),{once:true});
}
function commandChoices() {
  commandDialog('Add payment','What would you like to record?',`<div class="cc-choices">
    <article><h3>Record a bill payment</h3><p>Record a full or partial payment against a scheduled bill.</p>${commandAction('Choose bill','existing')}</article>
    <article><h3>Schedule a payment</h3><p>Set a due date for a future or recurring payment.</p>${commandAction('Schedule bill','schedule')}</article>
    <article><h3>Record a one-time purchase</h3><p>Save a separate purchase and its receipt.</p>${commandAction('Record purchase','purchase')}</article></div>`);
}
function commandSelect(label,name,items,value,extra='') {
  return `<label>${safe(label)}<select name="${safe(name)}" ${extra}>${items.map(([id,text])=>`<option value="${safe(id)}" ${id===value?'selected':''}>${safe(text)}</option>`).join('')}</select></label>`;
}
const commandSpaceName = w => w.kind==='Personal' ? 'Personal budget' : w.name;
const commandNote = (label,name,value='') => `<label class="cc-wide">${label}<textarea name="${name}" maxlength="1000">${safe(value)}</textarea></label>`;
function commandPayer(space) {
  if (space.kind==='Personal') return field('Paid by','payer_name','text','readonly value="'+safe(accountDisplayName(session.user))+'"');
  return commandSelect('Paid by','payer',data.roster.map(m=>[m.id,m.name]),session.user.id,'required');
}
function commandPaymentFields(space) {
  return commandPayer(space)+field('Payment date','date','date',`value="${today()}" max="${today()}"`)+
    select('Method','method',commandMethods)+'<label>Reference<input name="reference" maxlength="160"></label>'+
    commandNote('Payment details','notes')+`<label class="cc-wide">Receipt or proof (optional)<input name="file" type="file" accept="image/jpeg,image/png,image/webp,application/pdf" aria-describedby="receipt-audience"></label><small class="cc-wide" id="receipt-audience">JPG, PNG, WebP or PDF up to 10 MiB. ${receiptAudience(space)}</small>`;
}
function commandPurchase() {
  const w=data.w;
  if (!commandCanWrite(w)) return;
  commandDialog('Purchases','Record a one-time purchase',
    form('cc-purchase',hidden('key',crypto.randomUUID())+hidden('workspace',w.id)+
      field('Purchase name','name','text','maxlength="160"')+amountInput('Amount paid','amount',w.currency)+
      currencyPicker('Currency','currency',w.currency,myBudgetingCurrencies())+select('Category','category',['Groceries','Transport','Entertainment',...cats])+
      commandPaymentFields(w),'Save purchase'));
}
function commandRecord(item) {
  if (!item || item.status==='Paid' || !commandCanWrite(item.space)) return;
  if (item.estimated) return confirmInstallmentAmount(item);
  const {b,d,space}=item;
  commandDialog('Payment record','Record payment',`<p><b>${displayText(b.name)}</b> · ${commandDateFormat.format(new Date(d))} · ${money(item.left,b.currency)} ${item.expired?'to renew':'outstanding'}</p>`+
    form('cc-record',hidden('key',crypto.randomUUID())+hidden('bill',b.id)+hidden('due',item.nominal||d)+hidden('revision',b.plan_revision||0)+hidden('workspace',space.id)+
      '<fieldset class="cc-pay-mode"><legend>Payment amount</legend><label><input type="radio" name="mode" value="full" checked>Pay in full</label><label><input type="radio" name="mode" value="partial">Partial payment</label></fieldset>'+
      amountInput('Amount paid','amount',b.currency,{value:item.left,max:item.left}).replace('data-money','readonly data-money')+
      field('Currency','currency','text','readonly value="'+safe(b.currency)+'"')+commandPaymentFields(space),'Save payment'));
}
function commandResponsible(roster,selected) {
  const owner=roster.find(member=>member.role==='Owner');
  return commandSelect('Responsible member','responsible',roster.map(m=>[m.id,m.name]),selected||owner?.id||session.user.id,'required');
}
// The same schedule form opens from the dashboard and from a bill on Payments.
const commandScheduleScopes=new WeakMap();
function commandSchedule(item) {
  const w=item?.space || data.w;
  if (!commandCanWrite(w)) return;
  // An occurrence may have its own amount. Save the original bill's terms
  // when changing its details, never the selected installment's override.
  const source=w.id===data.w.id ? data : data.commandPersonal;
  const original=item?.b && (source?.bills?.find(row=>row.id===item.b.id) || item.b);
  const restart=!!original?.archived_at && item.restart;
  if(original?.archived_at && !restart)return;
  const rule=original?.installment_plan?.versions.at(-1);
  const b=restart ? {...original,id:null,plan_revision:0,installment_plan:null,due_date:today(),schedule_day:null,
    amount:rule?.amount??original.amount,recurrence:rule?.renewal_cadence||rule?.cadence||original.recurrence,
    interval_count:rule?.interval_count||original.interval_count,due_basis:rule?.due_basis||original.due_basis} : original;
  const key=b?.id||crypto.randomUUID();
  const start=b?.due_date || (month===today().slice(0,7)?today():month+'-01');
  const spaces = b ? [w] : (data.spaces||[w]).filter(space=>
    !space.suspended && (space.kind==='Personal' ? space.owner_id===session.user.id : space.kind==='Family' && Date.parse(space.paid_through)>Date.now()));
  const historic = !!b && !restart && (b.plan_revision>0 || b.installment_plan?.slots?.length>0 || source?.payments?.some(p=>p.bill_id===b.id));
  const cadence = b?.recurrence||'Monthly';
  commandDialog('Bill details',restart?'Restart as a new payment':b?'Edit bill':'Schedule a bill',form('cc-schedule',
    hidden('key',key)+hidden('edit',b&&!restart?'yes':'no')+field('Bill name','name','text',`maxlength="160" value="${safe(b?.name)}"`)+
    commandSelect('Workspace','workspace',spaces.map(s=>[s.id,commandSpaceName(s)]),w.id,b?'disabled':'required')+
    (b?hidden('workspace',w.id):'')+
    (historic?'<p class="cc-wide">This bill has payment or installment history. To change future dates, open the first unpaid installment and choose “Change this and future installments”.</p>':'')+
    amountInput('Amount due','amount',b?.currency||w.currency,{value:b?.amount||''})+
    (historic ? field('Currency','currency','text','readonly value="'+safe(b.currency)+'"') : billCurrencyPicker(w,b?.currency,!!b))+
    select('Category','category',[...new Set([...cats,...(b?.category?[b.category]:[])])],b?.category)+
    '<div data-cc-responsible '+(w.kind!=='Family'?'hidden':'')+'>'+(w.kind==='Family'?commandResponsible(data.roster,b?.responsible):'')+'</div>'+
    billTimingField('recurrence',select('Recurrence','recurrence',commandCadences,cadence))+
    dueBasisField(cadence,b?.due_basis,historic)+
    '<div data-cc-interval '+(!cadence.startsWith('Every N')?'hidden':'')+'>'+
      billTimingField('interval_count',field('Interval','interval_count','number',`min="1" max="${cadence==='Every N months'?120:3650}" value="${safe(b?.interval_count||1)}"`))+'</div>'+
    field('Due day','day','number',`min="1" max="31" value="${b?.schedule_day ?? Number(start.slice(8))}"`)+field('Schedule starts','start','month',`value="${safe(start.slice(0,7))}"`)+
    billTimingField('reminder',field('Remind days before (daily until due date)','reminder','number',`min="0" max="30" value="${b?.reminder??3}"`))+
    billReminderSetup(w.id)+commandNote('Notes','notes',b?.notes),restart?'Start new schedule':b?'Save changes':'Save bill'));
  const f=dlg.querySelector('form');
  commandScheduleScopes.set(f,data);
  if(restart) {
    f.dataset.restart='yes';
    f.elements.start.value='';
    f.elements.start.min=today().slice(0,7);
    f.insertAdjacentHTML('afterbegin','<p class="cc-wide">Choose a new start date. The deleted schedule and its history stay separate.</p>');
  }
  setupBillHelp(w);
  if (historic) {
    for (const name of ['amount','day','start','interval_count']) f.elements[name].readOnly=true;
    f.elements.recurrence.disabled=true;
    f.insertAdjacentHTML('beforeend',hidden('recurrence',cadence));
    if(cadence!=='Once-off')f.insertAdjacentHTML('beforeend',hidden('due_basis',b.due_basis||'scheduled'));
  }
}

async function commandChangeDestination(el) {
  const f=el.form, w=data.spaces.find(space=>space.id===el.value), place=f.querySelector('[data-cc-responsible]');
  const button=f.querySelector('[type=submit]'), error=f.querySelector('.error');
  error.hidden=true;
  place.innerHTML=''; place.hidden=w?.kind!=='Family'; button.disabled=true;
  const id=el.value;
  f.querySelector('[data-reminder-settings-link]').href=reminderSettingsUrl(id);
  try {
    if (!w || w.suspended || w.kind==='Business' || (w.kind==='Personal' && w.owner_id!==session.user.id)) throw Error('Choose an accessible workspace.');
    const previous=f.elements.currency.value;
    f.querySelector('.currency-picker').outerHTML=billCurrencyPicker(w,previous);
    setInputCurrency(f.elements.amount,f.elements.currency.value);
    if (previous && previous!==f.elements.currency.value) {
      f.querySelector('.currency-feedback').textContent=`Currency changed from ${previous} to ${f.elements.currency.value}. Check the amount before saving.`;
    }
    for (const help of f.querySelectorAll('[data-bill-help]')) {
      help.hidden=w.kind!=='Personal';
      showBillHelp(help,false);
    }
    if (w.kind==='Family') {
      const [role,roster]=w.id===data.w.id ? [data.role,data.roster] :
        await Promise.all([rpc('member_role',{w:w.id}),rpc('roster',{p_workspace:w.id})]);
      if (!f.isConnected || el.value!==id) return;
      if (!['Owner','Member','Reviewer'].includes(role)) throw Error('You have read-only access to this workspace.');
      place.innerHTML=commandResponsible(roster);
    }
    button.disabled=false;
  } catch (ex) { if (f.isConnected && el.value===id) {error.hidden=false;error.textContent=ex.message;} }
}

document.addEventListener('change',event=>{
  const el=event.target, f=el.form;
  if (f?.dataset.form==='cc-record' && el.name==='mode') {
    const amount=f.elements.amount;
    amount.readOnly=el.value==='full';
    amount.value=amount.readOnly?amount.max:'';
    if (!amount.readOnly) amount.focus();
  }
  if (f?.dataset.form!=='cc-schedule') return;
  if (el.name==='workspace') void commandChangeDestination(el);
  if (el.name==='recurrence') {
    const interval=f.elements.interval_count;
    interval.max=el.value==='Every N months'?'120':'3650';
    f.querySelector('[data-cc-interval]').hidden=!el.value.startsWith('Every N');
    if (!el.value.startsWith('Every N')) interval.value='1';
  }
});

document.addEventListener('click',async event=>{
  const button=event.target.closest?.('button');
  if (!button || !commandView || commandView.scope!==data || session?.user?.id!==data.userId) return;
  const a=button.dataset;
  try {
    if ('ccScope' in a) {
      const choice=commandView.familyScope;
      if (!choice || !['family','combined'].includes(a.ccScope) || choice.value===a.ccScope) return;
      try {
        sessionStorage.setItem(choice.key,a.ccScope);
        commandScopeFallback.delete(choice.key);
      } catch { commandScopeFallback.set(choice.key,a.ccScope); }
      drawWorkspace();
      document.querySelector('[data-cc-scope="'+a.ccScope+'"]')?.focus?.({preventScroll:true});
      return;
    }
    if ('ccAdd' in a) commandChoices();
    if ('ccExisting' in a) await switchToWorkspaceScreen(data.w.id,'Payments',{userNavigation:true});
    if ('ccSchedule' in a) commandSchedule();
    if ('ccPurchase' in a) commandPurchase();
    if ('ccRecord' in a) commandRecord(commandView.byId.get(a.ccRecord));
    if ('ccConfirm' in a) confirmInstallmentAmount(commandView.byId.get(a.ccConfirm));
    if ('ccView' in a) {
      const item = commandView.byId.get(a.ccView);
      if (item) commandDialog('Due '+commandDateFormat.format(new Date(item.d)),item.b.name,commandDueDetails(item));
    }
    if ('ccEdit' in a) {
      const item=commandView.byId.get(a.ccEdit);
      if (item) commandSchedule(item);
    }
    if ('ccProof' in a) {
      const p=[...(data.payments||[]),...(data.commandPersonal?.payments||[])].find(row=>row.id===a.ccProof);
      if (!p?.proof_path) return;
      const scope=data;
      const signed=await post('/storage/v1/object/sign/payment-proofs/'+p.proof_path,{expiresIn:60});
      if(data!==scope || !signed?.signedURL)return;
      const link=document.createElement('a');
      link.href=backendUrl('/storage/v1'+signed.signedURL); link.target='_blank'; link.rel='noopener'; link.click();
    }
  } catch(error){ notify(error.message); }
});

async function commandSave(type,v,f) {
  const origin=type==='cc-schedule' ? commandScheduleScopes.get(f) : commandView?.scope;
  if (!origin || origin!==data || data?.userId!==session?.user?.id) throw Error('Open this form again in the current workspace.');
  if (type==='cc-schedule') {
    const startDate = new Date(v.start + '-01T00:00:00Z'), day = Number(v.day);
    if (!/^\d{4}-\d\d$/.test(v.start) || !Number.isFinite(+startDate) || !Number.isInteger(day) || day<1 || day>31) throw Error('Choose a valid starting month and due day.');
    const last = new Date(+startDate);
    last.setUTCMonth(last.getUTCMonth()+1,0);
    const monthly = !['Once-off','Every N days'].includes(v.recurrence);
    if (!monthly && day>last.getUTCDate()) throw Error('Choose a due day that exists in the starting month.');
    const due=v.start+'-'+String(Math.min(day,last.getUTCDate())).padStart(2,'0');
    if(f.dataset.restart && due<today())throw Error('Choose today or a future date to restart.');
    await rpc('save_dashboard_schedule',{p_id:v.key,p_edit:v.edit==='yes',p_workspace:v.workspace,p_name:v.name,
      p_amount:v.amount,p_currency:v.currency,p_category:v.category,p_responsible:v.responsible||null,
      p_recurrence:v.recurrence,p_due_basis:v.recurrence==='Once-off'?'scheduled':v.due_basis||'scheduled',
      p_interval:Number(v.interval_count||1),p_due:due,p_day:monthly?day:null,p_reminder:Number(v.reminder),p_notes:v.notes||''});
  } else {
    const file=f.elements.file.files[0];
    if (file) validateReceipt(file);
    if (!f.dataset.saved) {
      if (type==='cc-purchase') await rpc('record_purchase',{p_id:v.key,p_workspace:v.workspace,p_name:v.name,p_amount:v.amount,
        p_currency:v.currency,p_category:v.category,p_date:v.date,p_method:v.method,p_ref:v.reference,p_notes:v.notes,p_payer:v.payer||null});
      else await rpc(Number(v.revision)>0?'pay_installment':'record_payment',{...(Number(v.revision)>0?{p_revision:Number(v.revision)}:{}),p_id:v.key,p_bill:v.bill,p_due:v.due,p_date:v.date,p_amount:v.amount,p_method:v.method,
        p_reference:v.reference,p_payer:v.payer||null,p_notes:v.notes});
      f.dataset.saved='true';
    }
    if (file) {
      try {
        await attachPaymentReceipt(f,v.key,file);
      } catch (error) {
        if (error.code==='MB409') {
          delete f.dataset.refreshOnClose;
          if (dlg.open) dlg.close();
          await workspace();
          notify('Your payment was saved with the receipt already attached to it.');
          return;
        }
        // The committed payment has a stable ID. Retry only the remaining receipt operation.
        for (const input of f.querySelectorAll('input:not([type=hidden]),select,textarea')) input.disabled=true;
        f.querySelector('button[type=submit]').textContent='Retry receipt';
        if (!f.dataset.refreshOnClose) {
          f.dataset.refreshOnClose='true';
          const scope=data;
          dlg.addEventListener('close',()=>{if(f.dataset.refreshOnClose==='true' && data===scope) void workspace();},{once:true});
        }
        throw Error('Your payment was saved. Retry to attach the receipt.');
      }
    }
  }
  delete f.dataset.refreshOnClose;
  if(dlg.open)dlg.close();
  await workspace({savedScope:origin,change:'payments'});
  notify(type==='cc-schedule'?'Schedule saved.':'Payment saved.');
}
for (const type of ['cc-schedule','cc-purchase','cc-record']) pageForms.set(type,commandSave);

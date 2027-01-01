'use strict';

const businessLedger = (() => {
  const screens = ['Overview','Accounts','Activity & Transactions','Bills & Recurring','Requests & Approvals','Budgets','Reports','Audit History','Settings'];
  const sources = ['Cash','Bank transfer','Mobile money','Card','Other'];
  const financeRole = role => ['Owner','Reviewer'].includes(role);
  const finance = () => financeRole(data.businessBook?.read_role || data.role) || data.w.owner_id===session.user.id;
  const owner = () => data.w.owner_id===session.user.id;
  const enabled = () => [...new Set([data.w.currency,...(data.w.additional_currencies || [])])];
  const clean = value => String(value || '').split(',').map(v=>v.trim()).filter(Boolean);
  const settings = () => data.w.business_preferences || {};
  const budgetDay = () => {
    const day=Number(data?.w?.business_preferences?.period_start);
    return Number.isInteger(day)&&day>=1&&day<=28?day:1;
  };
  const emptyBook = {bills:[],payments:[],requests:[],income:[],budgets:[],setup:null};
  const book = () => data.businessBook || emptyBook;
  const resources = tab => tab==='Audit History'?['role','businessBook','businessAudit']:screens.includes(tab) ? ['role','businessBook'] : [];
  const read = (name,scope) => name==='businessAudit'?rpc('business_audit',{p_workspace:scope.w.id,p_record:null}):rpc('business_book',{p_workspace:scope.w.id});
  const configuring = (w,role) => w.business_setup_complete===false && (role==='Owner' || w.owner_id===session?.user?.id);
  const unavailable = w => w.suspended || !w.paid_through || Date.parse(w.paid_through)<=Date.now();
  const readOnly = () => unavailable(data.w) || data.businessBook?.read_only===true || data.businessBook===null;
  const allowedAction = op => !readOnly() || (op.startsWith('audit-')&&!['audit-csv','audit-print'].includes(op)) || ['view','view-proof','prev','next','reset','renew','acct-open','acct-view','acct-list','acct-prev','acct-next','budget-period','budget-history','supplier-view'].includes(op);
  const receiptOption = () => typeof businessReceipts==='undefined'?'':businessReceipts.option;
  const requireWritable = () => {if(readOnly())throw Error('This workspace is read-only. Refresh after renewal to make changes.');};
  function companyDate(stamp) {
    if(!stamp||stamp.length===10)return stamp;
    const date=new Date(stamp);
    if(!Number.isFinite(+date))return undefined;
    return new Intl.DateTimeFormat('en-CA',{timeZone:data?.w?.business_preferences?.timezone||'UTC'}).format(date);
  }
  const operatingDay = () => new Intl.DateTimeFormat('en-CA',{timeZone:settings().timezone || 'UTC'}).format(new Date());
  const labelDate = (d,opts={day:'numeric',month:'short',year:'numeric'}) => d ? new Intl.DateTimeFormat('en-GB',{...opts,timeZone:'UTC'}).format(new Date(d.slice(0,10)+'T12:00:00Z')) : 'Date unavailable';
  const plusDays = (d,n) => new Date(Date.parse(d)+n*86400000).toISOString().slice(0,10);
  const nextMonth = m => {const d=new Date(m+'-01T12:00:00Z'); d.setUTCMonth(d.getUTCMonth()+1);return d.toISOString().slice(0,7);};
  const button = (label,op,value='',css='') => !allowedAction(op)?'':`<button type="button" class="biz-btn ${css}" data-biz="${safe(op)}" data-value="${safe(value)}">${safe(label)}</button>`;
  const link = (label,screen) => `<a class="biz-link" href="${safe(workspaceUrl(screen))}">${safe(label)}</a>`;
  const badge = s => `<span class="biz-badge" data-tone="${['Paid','Received','Approved'].includes(s)?'green':['Overdue','Declined','Voided'].includes(s)?'red':'neutral'}">${safe(s)}</span>`;
  const eyebrow = text => `<p class="biz-eyebrow">${safe(text)}</p>`;
  const empty = s => `<p class="biz-empty">${safe(s)}</p>`;
  const group = (ey,title,body,action='') => `<section class="biz-panel"><div class="biz-panel-head"><div>${eyebrow(ey)}<h2>${safe(title)}</h2></div>${action}</div>${body}</section>`;
  const panelHeading = (ey,title,sub,actions='') => `<header class="biz-heading"><div>${eyebrow(ey)}<h1>${safe(title)}</h1>${sub?`<p>${safe(sub)}</p>`:''}</div>${actions}</header>`;
  const fieldValue = (label,name,value='',type='text',extra='',required=true) => `<label>${safe(label)}<input name="${name}" type="${type}" value="${safe(value)}" ${required?'required':''} ${extra}></label>`;
  const choices = (label,name,options,value='',blank='',required=false) => `<label>${safe(label)}<select name="${name}"${required?' required':''}>${blank?`<option value="">${safe(blank)}</option>`:''}${options.map(o=>`<option ${o===value?'selected':''}>${safe(o)}</option>`).join('')}</select></label>`;
  const commands = ['Income received','Company expense','Supplier bill','Spending request','Employee claim'];
  const operationOptions = () => finance() ? commands : data.role==='Member'?['Company expense','Spending request','Employee claim']:[];
  const metricLabels = ['Paid expenses','Income received','Payments recorded','Committed, unpaid'];

  // The inclusive cutoff never moves the first due date or erases older
  // unpaid occurrences. Budgets use this same rule beyond the 30-day view.
  function businessMonthDates(bill,month) {
    const cutoff=bill.business_repeat_through;
    if(cutoff && month>cutoff.slice(0,7))return [];
    const dates=monthDates(bill,month);
    return cutoff?dates.filter(d=>d<=cutoff):dates;
  }
  const reminderDays=bill=>bill.supplier?(bill.reminder??3):30;
  const keepBalance=b=>b.archived_at && !b.archive_cancel && b.due_basis!=='payment';
  function* occurrenceDates(bill,until,from=bill.due_date) {
    if(bill.paused)return;
    if(bill.archived_at) {
      if(!keepBalance(bill)||!bill.archive_through||bill.due_date>bill.archive_through)return;
      if(bill.archive_through<until)until=bill.archive_through;
    }
    if(bill.recurrence==='Once-off') {yield bill.due_date;return;}
    if(bill.business_repeat_through && bill.business_repeat_through<until)until=bill.business_repeat_through;
    const start=from>bill.due_date?from:bill.due_date;
    for(let mo=start.slice(0,7);mo<=until.slice(0,7);mo=nextMonth(mo)) {
      for(const d of businessMonthDates(bill,mo))if(d>=start&&d<=until)yield d;
      if(mo===until.slice(0,7))break;
    }
  }

  // Allocate rounded reporting values by successive cumulative amounts. Several partial
  // payments therefore add up to precisely the converted invoice total on final settlement.
  function convertedUnits(units,source,reportCode,rates) {
    if (source.currency===reportCode) return units;
    if (source.reporting_currency===reportCode && source.reporting_amount!=null)
      return exchangeRound(units*minorUnits(source.reporting_amount,reportCode),minorUnits(source.amount,source.currency));
    const ratio=exchangeMinorRatio(source.currency,reportCode,rates);
    return ratio?exchangeRound(units*ratio.numerator,ratio.denominator):null;
  }
  function total(rows,code) {
    let units=0n;
    for (const row of rows) { if(row.units==null) return null; units+=row.units; }
    return money(decimalAmount(units,code),code);
  }

  // Keep the submitter separate from the supplier, claimant and payment recorder.
  function submissionLabels(requests) {
    // A short request number separates repeated titles even if staff share a display name.
    const counts=new Map(),title=r=>(r.title||'').trim().toLowerCase();
    for(const r of requests)counts.set(title(r),(counts.get(title(r))||0)+1);
    return r=>{
      const name=r.submitter_name || (r.creator?'Employee …'+r.creator.slice(-8):'Name unavailable');
      return counts.get(title(r))>1&&r.id?name+' · Request #'+r.id.slice(-8):name;
    };
  }
  function claimIdentity(request) {
    if(request?.record_type!=='Employee claim')return {};
    return {claim:request,party:request.claimant_name || (request.creator?'Employee …'+request.creator.slice(-8):'Employee unavailable')};
  }
  const ownClaim = row => row.claim && row.claim.creator===session.user.id;
  function model(rows,asOf,reportCode,rates=null) {
    const billsById=new Map(rows.bills.map(b=>[b.id,b]));
    const linked=new Map(rows.requests.filter(r=>r.bill_id).map(r=>[r.bill_id,r]));
    const label=submissionLabels(rows.requests);
    const requestIdentity=r=>r&&r.record_type!=='Employee claim'?{submission:r,submissionLabel:label(r)}:claimIdentity(r);
    const paymentGroups=new Map();
    const activity=[],settlements=[],liabilities=[],expired=[],income=[];
    const links=new Map();
    const accountFields=a=>({account:a.name,account_id:a.id,department:a.department});
    if(rows.cashbook) {
      const accounts=new Map(rows.cashbook.accounts.map(a=>[a.id,a]));
      for(const e of rows.cashbook.entries) {
        const a=accounts.get(e.account_id);
        if(!a)continue;
        if(e.kind==='payment'||e.kind==='income')links.set(e.kind+'/'+e.source_id,accountFields(a));
        // A transfer's principal only moves balances. Its fee is one expense
        // on the actual transfer date and has no separate bill or liability.
        if(e.kind!=='fee')continue;
        const currency=a.currency,paid=-minorUnits(e.amount,currency);
        if(paid<=0n)continue;
        const amount=decimalAmount(paid,currency);
        const fee={currency,amount,reporting_currency:e.reporting_currency,
          reporting_amount:e.reporting_amount==null?null:String(e.reporting_amount).replace(/^-/,'')};
        const row={key:'fee/'+e.id,type:'Transfer fee',title:e.label||'Transfer fee',date:e.value_date,stamp:e.created_at,
          status:e.reversed_at?'Reversed':'Paid',currency,amount,...accountFields(a),source:'Transfer',category:'Transfer fee',
          reference:e.reference,units:convertedUnits(paid,fee,reportCode,rates),raw:e};
        activity.push(row);
        if(!e.reversed_at)settlements.push(row);
      }
    }
    const until=plusDays(asOf,30);
    for(const p of [...rows.payments,...(rows.reversed_payments||[])]) {
      const key=p.bill_id+'/'+p.due_date;
      if(!paymentGroups.has(key))paymentGroups.set(key,[]);
      paymentGroups.get(key).push(p);
    }
    const paidByDate=new Map(),advances=new Map();
    for(const [key,payments] of paymentGroups) {
      const bill=billsById.get(payments[0].bill_id);
      if(!bill)continue;
      // An advance (even if later reversed) protects that installment only.
      // Do not recreate intermediate dates or extend the old schedule.
      const due=payments[0].due_date;
      if(keepBalance(bill)&&due>bill.archive_through) {
        if(!advances.has(bill.id))advances.set(bill.id,[]);
        advances.get(bill.id).push(due);
      }
      const request=linked.get(bill.id);
      let paid=0n;
      for(const p of payments.sort((a,b)=>(a.created_at || '').localeCompare(b.created_at || '')||a.id.localeCompare(b.id))) {
        const prev=convertedUnits(paid,bill,reportCode,rates);
        if(!p.voided_at)paid+=minorUnits(p.amount,bill.currency);
        const now=convertedUnits(paid,bill,reportCode,rates);
        const type=request?.record_type==='Employee claim'?'Company reimbursement':request?.record_type==='Company expense'||bill.purchase?'Company expense payment':'Bill settlement';
        const row={key:'payment/'+p.id,type,title:bill.name,date:p.paid_date,stamp:p.created_at,status:p.voided_at?'Reversed':'Paid',
          amount:p.amount,currency:bill.currency,units:now===null?null:now-prev,source:p.method,party:bill.supplier || p.payer_name || p.recorder_name,
          reference:p.reference,invoiceReference:bill.supplier?bill.business_reference:null,
          notes:p.notes,category:bill.category,tag:bill.business_tag,...links.get('payment/'+p.id),raw:p,bill,requestReference:request?.reference,...requestIdentity(request)};
        activity.push(row); if(!p.voided_at)settlements.push(row);
      }
      paidByDate.set(key,paid);
    }
    function unpaidBill(bill,date) {
      const full=minorUnits(bill.amount,bill.currency),paid=paidByDate.get(bill.id+'/'+date)||0n;
      if(paid>=full)return null;
      const request=linked.get(bill.id);
      const original=convertedUnits(full,bill,reportCode,rates),settled=convertedUnits(paid,bill,reportCode,rates);
      const lapsed=bill.due_basis==='payment' && date<asOf;
      const overdue=!lapsed&&date<asOf,dueSoon=!bill.archived_at&&date>=asOf&&date<=plusDays(asOf,reminderDays(bill));
      return {key:'due/'+bill.id+'/'+date,title:bill.name,type:request?.record_type || 'Supplier bill',date,overdue,
        status:lapsed?'Expired':paid?'Partial':overdue?'Overdue':dueSoon?'Due soon':'Open',dueSoon,amount:decimalAmount(full-paid,bill.currency),
        currency:bill.currency,units:original===null?null:original-settled,category:bill.category,tag:bill.business_tag,
        source:'',party:bill.supplier,reference:bill.business_reference,notes:bill.notes,raw:bill,bill,requestReference:request?.reference,...requestIdentity(request)};
    }
    const requestBalances=new Map();
    for(const bill of rows.bills) {
      const request=linked.get(bill.id);
      // A linked request and its auto-created payable describe one liability.
      if(!bill.purchase) {
        // Age belongs to the unpaid occurrence, not the payment or invoice entry date.
        // Keep a single register row even if several occurrences need attention.
        const flags={overdue:false,partial:false};
        const dates=occurrenceDates(bill,until);
        for(const date of advances.has(bill.id)?[...dates,...advances.get(bill.id)]:dates) {
          const row=unpaidBill(bill,date);
          if(!row)continue;
          if(row.status==='Expired'){expired.push(row);flags.expired=true;continue;}
          if(row.overdue)flags.overdue=true;
          if(row.dueSoon&&bill.supplier)flags.dueSoon=true;
          if(row.status==='Partial')flags.partial=true;
          liabilities.push(row);
        }
        if(!request || bill.supplier) {
          const anchorPaid=paidByDate.get(bill.id+'/'+bill.due_date)||0n;
          const status=bill.archived_at?'Deleted':bill.paused?'Paused':bill.business_repeat_through?(bill.business_repeat_through<=asOf?'Schedule ended':'End scheduled'):
            flags.expired?'Expired':bill.recurrence!=='Once-off'?'Recurring':anchorPaid>=minorUnits(bill.amount,bill.currency)?'Paid':anchorPaid?'Partial':bill.due_date<asOf?'Overdue':'Open';
          activity.push({key:'bill/'+bill.id,title:bill.name,type:'Supplier bill',date:companyDate(bill.supplier_matched_at||bill.created_at)||bill.due_date,
            stamp:bill.supplier_matched_at||bill.created_at,status,...flags,
            amount:bill.amount,currency:bill.currency,party:bill.supplier,source:'',
            reference:bill.business_reference,notes:bill.notes,category:bill.category,tag:bill.business_tag,raw:bill,bill});
        } else requestBalances.set(request.id,flags); // Only the request appears in Activity.
      }
    }
    for(const r of rows.requests) {
      const bill=billsById.get(r.bill_id);
      const settled=bill && (paidByDate.get(bill.id+'/'+bill.due_date)||0n)>=minorUnits(bill.amount,bill.currency);
      const row={key:'request/'+r.id,title:r.title,type:r.record_type||'Spending request',date:r.value_date||companyDate(r.created_at),
        stamp:r.created_at,status:settled?'Paid':r.status,amount:r.amount,currency:r.currency,source:r.source,reference:r.reference,
        notes:r.notes,category:r.category,tag:r.tag,raw:r,bill,...requestIdentity(r),...requestBalances.get(r.id)};
      activity.push(row);
      if(r.status==='Approved' && !r.bill_id)liabilities.push({...row,units:convertedUnits(minorUnits(r.amount,r.currency),r,reportCode,rates)});
    }
    for(const i of rows.income) {
      const row={key:'income/'+i.id,title:i.title,type:'Income received',date:i.value_date,stamp:i.created_at,status:i.voided_at?'Voided':'Received',
        amount:i.amount,currency:i.currency,units:convertedUnits(minorUnits(i.amount,i.currency),i,reportCode,rates),source:i.source,party:i.party,
        reference:i.reference,notes:i.notes,category:i.category,tag:i.tag,...links.get('income/'+i.id),raw:i};
      activity.push(row); if(!i.voided_at)income.push(row);
    }
    activity.sort((a,b)=>(b.date||'').localeCompare(a.date||'')||(b.stamp||'').localeCompare(a.stamp||'')||b.key.localeCompare(a.key));
    liabilities.sort((a,b)=>(a.date||'').localeCompare(b.date||'')||a.key.localeCompare(b.key));
    // The stored month identifies the start month. Keep settlements in the
    // same due period as their bills, including payments made in a later period.
    const day=String(budgetDay()).padStart(2,'0');
    const budgets=rows.budgets.map(b=>{
      const mo=b.month.slice(0,7),cc=b.currency;
      const periodStart=b.business_period_start||mo+'-'+day;
      const periodEnd=b.business_period_end||plusDays(nextMonth(mo)+'-'+day,-1);
      const months=[...new Set([periodStart.slice(0,7),periodEnd.slice(0,7)])];
      const inPeriod=d=>d>=periodStart&&d<=periodEnd;
      const planned=minorUnits(b.amount,cc);
      const paid=settlements.filter(r=>r.currency===cc&&inPeriod(r.raw.due_date||r.date)).reduce((sum,r)=>sum+minorUnits(r.amount,cc),0n);
      // Deleted schedules retain a finite set of balances, including future
      // advances. Use those same balances in budgets and in the payment queue.
      let committed=0n;
      for(const r of liabilities)if(r.bill?.archived_at&&r.currency===cc&&inPeriod(r.date))
        committed+=minorUnits(r.amount,cc);
      for(const bill of rows.bills) {
        if(bill.currency!==cc || bill.purchase || bill.paused || bill.archived_at)continue;
        for(const month of months)for(const date of businessMonthDates(bill,month)) {
          if(!inPeriod(date) || (bill.due_basis==='payment' && date<asOf))continue;
          const remaining=minorUnits(bill.amount,cc)-(paidByDate.get(bill.id+'/'+date)||0n);
          if(remaining>0n)committed+=remaining;
        }
      }
      for(const r of rows.requests) {
        if(r.status==='Approved'&&!r.bill_id&&r.currency===cc&&inPeriod(r.value_date))committed+=minorUnits(r.amount,cc);
      }
      return {...b,periodStart,periodEnd,current:inPeriod(asOf),paid,committed,available:planned-paid-committed,warn:planned===0n?paid+committed>0n:5n*(paid+committed)>=4n*planned};
    });
    const due=liabilities.filter(r=>r.bill && r.date<=until);
    // Expand only a finite report. The billing queue and reminders retain
    // their own horizon. Reuse only the most recent expansion of this book.
    let expansion;
    const through=({from,to}={})=>{
      if(!to||to<=until)return liabilities;
      const start=from>until?from:plusDays(until,1);
      if(expansion?.start===start&&expansion.to===to)return expansion.rows;
      const extended=liabilities.slice();
      for(const bill of rows.bills) {
        if(bill.purchase||bill.paused||bill.archived_at||bill.recurrence==='Once-off')continue;
        for(const date of occurrenceDates(bill,to,start)) {
          const row=unpaidBill(bill,date);
          if(row)extended.push(row);
        }
      }
      expansion={start,to,rows:extended};
      return extended;
    };
    return {activity,settlements,liabilities,expired,income,budgets,due,through,reminders:due.filter(r=>!r.bill.archived_at&&(r.overdue||r.dueSoon)),asOf};
  }
  const viewCache=new WeakMap(), legacyRates=new WeakMap();
  function loadLegacyRates(b) {
    if(legacyRates.has(b))return legacyRates.get(b);
    const scope=data,target=scope.w.currency;
    const missing=new Set([target]);
    for(const group of [b.bills,b.requests,b.income])
      for(const r of group)if(r.currency!==target && (r.reporting_currency!==target || r.reporting_amount==null))missing.add(r.currency);
    if(b.cashbook) {
      const codes=new Map(b.cashbook.accounts.map(a=>[a.id,a.currency]));
      for(const e of b.cashbook.entries)if(e.kind==='fee' && !e.reversed_at && codes.has(e.account_id) &&
        (e.reporting_currency!==target || e.reporting_amount==null))missing.add(codes.get(e.account_id));
    }
    legacyRates.set(b,null);
    if(missing.size>1 && typeof fetch==='function') {
      const query=new URLSearchParams({currencies:[...missing].join(',')});
      fetch('/api/exchange-rates?'+query,{headers:{Authorization:'Bearer '+session.access_token},credentials:'omit',redirect:'error',signal:AbortSignal.timeout(6500)})
        .then(response=>response.ok?response.json():null)
        .then(quote=>{
          if(!exchangeDate(quote))return;
          legacyRates.set(b,quote.rates);viewCache.delete(b);
          if(data===scope && book()===b && document.querySelector('.biz-screen'))drawWorkspace();
        }).catch(()=>{});
    }
    return null;
  }
  function snapshot() {
    const b=book(),access=finance() && !!b.cashbook,key=operatingDay()+'/'+data.w.currency+'/'+budgetDay()+'/'+access;
    const prev=viewCache.get(b);
    if(prev?.key===key)return prev.result;
    const visible=!access && b.cashbook?{...b,cashbook:null}:b;
    const result=model(visible,key.slice(0,10),data.w.currency,loadLegacyRates(visible));
    viewCache.set(b,{key,result});return result;
  }
  // A balance can be both partially paid and overdue. Use the same labels for
  // filtering, screen and exports without counting its value a second time.
  function rowStatuses(r) {
    const values=[r.status];
    if(r.bill?.archived_at&&r.key.startsWith('due/'))values.push('Deleted schedule');
    if(r.projected)values.push('Forecast');
    if(r.partial&&r.status!=='Partial')values.push('Partial');
    if(r.dueSoon&&r.status!=='Due soon')values.push('Due soon');
    if(r.overdue&&r.status!=='Overdue')values.push('Overdue');
    return values;
  }
  const statusText=r=>rowStatuses(r).join(' · ');
  const invoiceLabel=r=>[r.invoiceReference&&'Invoice '+r.invoiceReference,
    r.requestReference&&'Request '+r.requestReference].filter(Boolean).join(' · ');
  function rowMarkup(r) {
    const submitted=r.submission&&r.key.startsWith('request/')?'Submitted by '+r.submissionLabel:'';
    const source=r.source || (['Supplier bill','Spending request','Company expense','Employee claim'].includes(r.type)?'': 'Source unrecorded');
    return `<article class="biz-row"><div><b>${displayText(r.title)}</b><div class="biz-meta">${safe(r.type)} · ${safe(labelDate(r.date))} ${rowStatuses(r).map(badge).join(' ')}</div>
      <small>${displayText([submitted,source,r.account,r.claim?'Claimant · '+r.party:r.party,r.reference,invoiceLabel(r)].filter(Boolean).join(' · '))}</small></div><div class="biz-value"><strong>${safe(money(r.amount,r.currency))}</strong>${button('View','view',r.key)}</div></article>`;
  }
  const rowList = (rows,message='No financial activity yet.') => rows.length?rows.map(rowMarkup).join(''):empty(message);
  function metrics(m) {
    const cc=data.w.currency;
    let controls='',values=['Private','Private','—','Private'];
    const notes=['By payment date, including fees','By receipt date, excluding voids','Includes reimbursements and transfer fees','By due date'];
    if(finance()) {
      const f=reportRange(m,filters('Overview'));
      const range=rows=>filtered(rows,f);
      const paid=range(m.settlements),unpaid=range(m.through(f));
      const forecast=total(unpaid.filter(r=>r.date>m.asOf),cc);
      values=[total(paid,cc),total(range(m.income),cc),String(paid.length),total(unpaid,cc)];
      notes[3]='Forecast · '+(forecast??'unknown value');
      const dates=[periods[f.period],f.from&&'From '+f.from,f.to&&'To '+f.to].filter(Boolean).join(' · ');
      controls=`<details class="biz-filters"><summary>Reporting dates · ${safe(dates)}</summary>${periodControls('Overview',f)}
        <p class="biz-meta">${safe(horizon(m.asOf,f))}. Account balances, activity and alerts stay current.</p></details>`;
      if(!f.to)notes[3]+=' · Recurring through '+labelDate(plusDays(m.asOf,30),{day:'numeric',month:'short'});
    }
    return `<div class="biz-metrics">${metricLabels.map((label,i)=>`<div class="biz-metric"><span>${safe(label)}</span><strong>${safe(values[i]??'Rate unavailable')}</strong><small>${safe(notes[i])}</small></div>`).join('')}</div>`+controls;
  }
  // The shortcut and the queue use the same eligible set. Filters from the
  // ordinary request register must never hide an approval in this queue.
  const pendingRequest = row => row?.key.startsWith('request/') && row.raw.status==='Pending' && !row.raw.bill_id;
  const canReview = row => pendingRequest(row) && !readOnly() && finance() && row.raw.creator!==session.user.id;
  const canWithdraw = row => pendingRequest(row) && !readOnly() && ['Owner','Reviewer','Member'].includes(data.role) && row.raw.creator===session.user.id;
  function requestScreen(m,tab) {
    const waiting=focus()==='waiting';
    const rows=waiting?m.activity.filter(canReview):m.activity.filter(r=>r.key.startsWith('request/'));
    const register=waiting?(rows.length?pagedRows('Approvals waiting',rows):empty('No requests are waiting for your decision.')):listScreen(tab,rows);
    const own=m.activity.filter(canWithdraw);
    const notice=own.length && book().can_submit_for_review===false
      ?empty('Your pending submissions need another reviewer. You can withdraw them from their details or '+(owner()?'assign a Reviewer in Team.':'ask the owner for help.')):'';
    return panelHeading('Company workflow',tab,'',operationOptions().length?button('+ Add','add','','biz-primary'):'')+
      group('Review queue',waiting?'Waiting for your decision':'Spending requests and claims',notice+register,
        waiting?link('Back to requests and filters',tab):'');
  }
  function overview(m) {
    const acts=`<div class="biz-desktop-actions"><time>${safe(labelDate(m.asOf,{weekday:'short',day:'numeric',month:'short'}))}</time>${operationOptions().length?button('+ Add','add','','biz-primary'):''}</div>`;
    const attention=(label,value,screen,focus)=>`<a class="biz-attention" href="${safe(workspaceUrl(screen)+'&focus='+focus)}"><span>${safe(label)}</span><strong>${safe(value)}</strong></a>`;
    const draft=!readOnly()&&owner()&&book().setup?.draft?.draft_title;
    const recent=(draft?`<div class="biz-draft"><div>${badge('Setup draft')} <b>${displayText(draft)}</b></div>${button('Open draft','draft')}</div>`:'')+rowList(m.activity.slice(0,5));
    const count=m.activity.filter(canReview).length;
    return panelHeading('Business overview','Business overview','',acts)+metrics(m)+
      (finance() && book().cashbook && typeof accountOverview==='function'?accountOverview(m):'')+
      `<div class="biz-overview-grid">${group('Company activity','Recent transactions',recent,link('View activity','Activity & Transactions'))}${group('Today','Needs action',
        attention('Approvals waiting',count,'Requests & Approvals','waiting')+attention('Bills due soon or overdue',m.reminders.length,'Bills & Recurring','due')+
        attention('Budget warnings',finance()?m.budgets.filter(b=>b.current&&b.warn).length:'Private','Budgets','warnings')+link('Open requests & approvals →','Requests & Approvals'))}</div>`;
  }
  const filtersByScreen=new Map();
  const filterKey = screen => [session.user.id,data.w.id,screen,finance()?'finance':'limited'].join('/');
  const filters = screen => filtersByScreen.get(filterKey(screen)) || {};
  const periods={
    current:'Current reporting period',previous:'Previous reporting period',ytd:'Financial year to date',
    year:'Full financial year',prior:'Previous financial year',custom:'Custom dates',all:'All time'
  };
  // Mirror the saved reporting boundaries, including a shorter or longer
  // transition month when a company changes its start day.
  function periodAround(m,date) {
    const month=date.slice(0,7),prev=mo=>plusDays(mo+'-01',-1).slice(0,7);
    const saved=mo=>m.budgets.find(b=>b.month.slice(0,7)===mo);
    const start=mo=>{
      const pinned=saved(mo)?.periodStart,end=saved(prev(mo))?.periodEnd;
      return pinned||(end?plusDays(end,1):mo+'-'+String(budgetDay()).padStart(2,'0'));
    };
    const mo=start(month)>date?prev(month):month;
    return {from:start(mo),to:plusDays(start(nextMonth(mo)),-1)};
  }
  function reportRange(m,f={}) {
    const period=Object.hasOwn(periods,f.period)?f.period:f.from||f.to?'custom':'all';
    const range={...f,period,from:'',to:''};
    if(period==='all')return range;
    if(period==='custom')return {...range,from:f.from||'',to:f.to||''};
    if(period==='current'||period==='previous') {
      const current=periodAround(m,m.asOf);
      return {...range,...(period==='current'?current:periodAround(m,plusDays(current.from,-1)))};
    }
    const configured=Number(settings().year_start);
    const month=Number.isInteger(configured)&&configured>=1&&configured<=12?configured:1;
    const suffix='-'+String(month).padStart(2,'0')+'-01';
    const year=Number(m.asOf.slice(0,4))-(Number(m.asOf.slice(5,7))<month?1:0)-(period==='prior'?1:0);
    return {...range,from:year+suffix,to:period==='ytd'?m.asOf:plusDays((year+1)+suffix,-1)};
  }
  function periodControls(screen,f,extra='') {
    const open=['account','currency','department','category','tag','status','source','type','search'].some(k=>f[k]);
    const options=Object.entries(periods).map(([key,label])=>
      `<option value="${key}"${key===f.period?' selected':''}>${label}</option>`).join('');
    return `<form data-form="biz-filter" data-filter-form class="biz-filter-form biz-period">
      <input type="hidden" name="screen" value="${screen}">
      <label>Reporting dates<select name="period">${options}</select></label>
      ${fieldValue('From','from',f.from,'date','',false)}${fieldValue('To','to',f.to,'date','',false)}
      <div><button type="submit">Apply</button> ${button('Reset','reset',screen)}</div>
      ${extra?`<details class="biz-filters" ${open?'open':''}><summary>Search and filter</summary><div class="biz-filter-form">${extra}</div></details>`:''}
      <p class="error" hidden></p></form>`;
  }
  function sharePeriod(screen,f) {
    const other=screen==='Overview'?'Reports':'Overview';
    // Report-only selectors never silently narrow company-wide Overview figures.
    const {period,from,to}=f;
    filtersByScreen.set(filterKey(other),{...filters(other),period,from,to,page:1});
  }
  const horizon=(asOf,f)=>f.to?'Recurring bills through '+f.to:
    'All one-off balances · recurring bills through '+plusDays(asOf,30)+' (30 days ahead)';
  function filtered(rows,f) {
    const term=(f.search||'').trim().toLowerCase();
    return rows.filter(r=>(!term||[r.title,r.party,r.account,r.department,r.reference,r.invoiceReference,r.requestReference,r.notes,r.category,r.tag,
      r.claim?.reviewer_name,r.submissionLabel,r.submission?.reviewer_name,r.raw?.recorder_name].some(s=>(s||'').toLowerCase().includes(term)))&&
      (!f.type||r.type===f.type)&&(!f.status||rowStatuses(r).includes(f.status))&&(!f.currency||r.currency===f.currency)&&
      (!f.source||r.source===f.source)&&(!f.category||r.category===f.category)&&(!f.tag||r.tag===f.tag)&&
      (!f.account||r.account_id===f.account)&&(!f.department||r.department===f.department)&&
      (!f.from||r.date>=f.from)&&(!f.to||r.date<=f.to));
  }
  const accountLabel=a=>a.name+' · '+a.currency+(a.archived?' · Archived · '+labelDate(a.opening_date):'');
  function filterControls(screen,rows,range) {
    const f=filters(screen),report=screen==='Reports'&&finance(),accounts=report?book().cashbook?.accounts||[]:[];
    const vals=k=>{
      const values=k==='status'?rows.flatMap(rowStatuses):rows.map(r=>r[k]);
      if(k==='currency')for(const account of accounts)values.push(account.currency);
      // Keep an applied forecast filter visible after changing the date range.
      if(report&&f[k])values.push(f[k]);
      return [...new Set(values.filter(Boolean))].sort();
    };
    const accountOptions=accounts.map(a=>`<option value="${safe(a.id)}"${a.id===f.account?' selected':''}>${safe(accountLabel(a))}</option>`);
    if(report&&f.account&&!accounts.some(a=>a.id===f.account))
      accountOptions.push(`<option selected value="${safe(f.account)}">Unavailable account</option>`);
    const departments=[...new Set([...accounts.map(a=>a.department),report&&f.department].filter(Boolean))].sort();
    const fields=(report?'':fieldValue('From','from',f.from,'date','',false)+fieldValue('To','to',f.to,'date','',false))+
      (accountOptions.length?`<label>Account<select name="account"><option value="">All accounts</option>${accountOptions.join('')}</select></label>`:'')+
      (departments.length?choices('Account department','department',departments,f.department,'All'):'')+
      // The command centre listens for changes to "status" before Apply.
      ['currency','category','tag','type','status','source'].map((k,i)=>choices(['Currency','Category',report?'Project or department tag':'Organisation tag','Type','Status','Payment source'][i],k==='status'?'businessStatus':k,vals(k),f[k],'All')).join('')+
      fieldValue('Search','search',f.search,'search','',false);
    if(report)return periodControls(screen,range,fields);
    return `<details class="biz-filters" ${Object.keys(f).some(k=>k!=='page'&&f[k])?'open':''}><summary>Search and filter</summary><form data-form="biz-filter" data-filter-form class="biz-filter-form">${hidden('screen',screen)}${fields}<p class="error" hidden></p><div><button type="submit">Apply</button> ${button('Reset','reset',screen)}</div></form></details>`;
  }
  function pagedRows(screen,all) {
    const f=filters(screen),pages=Math.max(1,Math.ceil(all.length/50)),page=Math.min(pages,Math.max(1,Number(f.page)||1));
    const paging=pages>1?`<div class="biz-page">${page>1?button('Previous','prev',screen):''} Page ${page} of ${pages} ${page<pages?button('Next','next',screen):''}</div>`:'';
    return `<p class="biz-count">${all.length} ${all.length===1?'record':'records'}</p>`+rowList(all.slice((page-1)*50,page*50),'No matching records.')+paging;
  }
  function listScreen(screen,rows) {
    return filterControls(screen,rows)+pagedRows(screen,filtered(rows,filters(screen)));
  }
  const focus = () => new URLSearchParams(location.search).get('focus');
  const budgetPeriods=[['current','Current'],['upcoming','Upcoming'],['past','Past'],['all','All periods']];
  const budgetPeriod=(b,day)=>b.current?'current':b.periodStart>day?'upcoming':'past';
  const budgetDates=b=>labelDate(b.periodStart)+' – '+labelDate(b.periodEnd);
  const budgetMoney=(b,units)=>money(decimalAmount(units,b.currency),b.currency);
  const canRevise=(b,day)=>owner()&&!readOnly()&&b.revision_locked===false&&
    Number.isInteger(b.revision)&&b.periodEnd>=day&&data.userId===session.user.id;
  const reviseButton=(b,day)=>canRevise(b,day)?button('Revise target','budget-revise',b.id):'';
  function budgetView(m) {
    if(!finance())return group('Budgets','Monthly budgets',empty('Company budget figures are private.'));
    const warnings=focus()==='warnings',view=filters('Budgets').period||'current';
    const periods=warnings?'':'<div class="biz-budget-periods" role="group" aria-label="Budget period">'+budgetPeriods.map(([id,label])=>
      `<button type="button" class="biz-btn" data-biz="budget-period" data-value="${id}" aria-pressed="${view===id}">${label}</button>`).join('')+'</div>';
    const rows=m.budgets.filter(b=>warnings?b.current&&b.warn:view==='all'||budgetPeriod(b,m.asOf)===view)
      .sort((a,b)=>(view==='upcoming'?1:-1)*a.periodStart.localeCompare(b.periodStart)||a.currency.localeCompare(b.currency))
      .map(b=>{
        const period=budgetPeriod(b,m.asOf),label=budgetPeriods.find(([key])=>period===key)[1];
        const status=b.available<0n?'Over target':b.warn?(period==='current'?'Budget warning':'At least 80% used'):period==='past'?'Within target':'On track';
        const actions=button(b.revision?'History ('+b.revision+')':'Details','budget-history',b.id)+reviseButton(b,m.asOf);
        return `<article class="biz-row"><div><b>${safe(budgetDates(b))}</b>
          <div class="biz-meta">${label} · Paid ${safe(budgetMoney(b,b.paid))} · Committed ${safe(budgetMoney(b,b.committed))}</div>
          <div class="biz-dialog-actions">${actions}</div></div>
          <div class="biz-value">${badge(status)}<b>${safe(budgetMoney(b,b.available))} available</b><small>Target ${safe(money(b.amount,b.currency))}</small></div></article>`;
      });
    const none=warnings?'No budget warnings.':view==='all'?'No budgets set.':'No '+view+' budgets.';
    const note='<p class="biz-meta">Bills count against their due period, even when paid later. Warnings start at 80% of the current target.</p>';
    return group('Company planning',warnings?'Current budget warnings':'Monthly budgets',periods+note+(rows.join('')||empty(none)),
      warnings?link('Back to budgets','Budgets'):owner()?button('Add budget','budget','','biz-primary'):'');
  }
  function budgetDetails(b) {
    return detailList([['Target',money(b.amount,b.currency)],['Paid',budgetMoney(b,b.paid)],
      ['Committed',budgetMoney(b,b.committed)],['Available',budgetMoney(b,b.available)]]);
  }
  function budgetHistory(b) {
    const timeZone=settings().timezone||'UTC',day=operatingDay();
    const stamp=new Intl.DateTimeFormat('en-GB',{timeZone,dateStyle:'medium',timeStyle:'short'});
    const history=(b.revisions||[]).map(r=>`<li><strong>${safe(money(r.old_amount,b.currency))} → ${safe(money(r.new_amount,b.currency))}</strong>
      <div class="biz-meta">Change · ${safe(budgetMoney(b,minorUnits(r.new_amount,b.currency)-minorUnits(r.old_amount,b.currency)))}</div>
      <div class="biz-meta">Revision ${safe(r.revision)} · ${displayText(r.actor_name||r.actor)} · ${safe(stamp.format(new Date(r.changed_at)))}</div>
      ${r.used_amount==null?'':'<div class="biz-meta">Paid and committed then · '+safe(money(r.used_amount,b.currency))+'</div>'}
      <p>${displayText(r.reason)}</p></li>`).join('');
    const lock=b.periodEnd<day?'This period has ended.':b.revision_locked?'This target is locked.':'';
    const revisions=b.original_amount!=null?'<h3>Revision history</h3><p>Original target · '+safe(money(b.original_amount,b.currency))+'</p>'+
      (history?'<p class="biz-meta">Times in '+safe(timeZone)+'</p><ol class="biz-budget-history">'+history+'</ol>':empty('No revisions.')):'';
    layoutDialog('Budget',budgetDates(b),budgetDetails(b)+auditLink('budget/'+b.id)+reviseButton(b,day)+(lock?empty(lock):'')+revisions);
  }
  const revisionForms=new WeakMap();
  function reviseBudget(b) {
    if(!canRevise(b,operatingDay()))throw Error('Refresh and open an editable budget.');
    const body=amountInput('New target in '+b.currency,'amount',b.currency,{value:b.amount})+
      '<output class="biz-meta" aria-live="polite"></output>'+
      '<label>Reason for revision<textarea name="reason" rows="3" minlength="2" maxlength="500" required></textarea></label>'+
      '<p class="biz-meta">Only the target changes. The owner and reviewers can see your reason and both amounts in the revision history.</p>';
    layoutDialog('Revise budget',budgetDates(b),budgetDetails(b)+form('biz-revise-budget',body,'Save revision'));
    const f=dlg.querySelector('[data-form="biz-revise-budget"]');
    revisionForms.set(f,{scope:data,user:session.user.id,workspace:data.w.id,source:book(),budget:b,key:crypto.randomUUID()});
    previewRevision(f);
  }
  function revisionAmount(value,b) {
    const amount=minorUnits(value,b.currency);
    if(amount<=0n||decimalAmount(amount,b.currency).split('.')[0].length>14)throw Error('Enter a positive target with up to 14 digits before the decimal point.');
    return amount;
  }
  function previewRevision(f) {
    const b=revisionForms.get(f)?.budget,out=f.querySelector('output');
    if(!b||!out)return;
    try {
      const available=revisionAmount(f.elements.amount.value,b)-b.paid-b.committed;
      out.textContent=available<0n?'Over the new target by '+budgetMoney(b,-available):'Available after revision · '+budgetMoney(b,available);
    } catch {out.textContent='Check the new target and currency precision.';}
  }
  const supplierViews=['Active','Deleted','All'];
  function supplierView(view) {
    filtersByScreen.set(filterKey('Supplier schedules'),{view});
    filtersByScreen.delete(filterKey('Bills & Recurring'));
  }
  function billsView(m) {
    const due=m.due,late=due.filter(r=>r.date<m.asOf),soon=due.length-late.length;
    const summary=`<div class="biz-mini">${[['Due in 30 days',soon],['Overdue',late.length],['Outstanding',finance()?(total(m.liabilities,data.w.currency)??'Rate unavailable'):'Private']].map(([k,v])=>`<div><small>${k}</small><strong>${safe(v)}</strong></div>`).join('')}</div>`;
    const onlyDue=focus()==='due';
    const openBills=onlyDue?m.reminders:m.liabilities.filter(r=>r.bill);
    const view=filters('Supplier schedules').view||'Active';
    const register=m.activity.filter(r=>r.type==='Supplier bill' &&
      (view==='All'||!!r.bill.archived_at===(view==='Deleted')));
    const tabs='<div class="biz-budget-periods" role="group" aria-label="Supplier schedules">'+supplierViews.map(v=>
      '<button type="button" class="biz-btn" data-biz="supplier-view" data-value="'+v+'" aria-pressed="'+(view===v)+'">'+v+'</button>').join('')+'</div>';
    const scope='<p class="biz-meta">Outstanding includes one-off bills, retained balances and recurring amounts through '+safe(labelDate(plusDays(m.asOf,30)))+
      '. Supplier reminders also appear in Overview. Finance users can check the notification bell and choose email and Android alerts in Preferences.</p>';
    return summary+scope+group('Upcoming and overdue',onlyDue?'Bills due soon or overdue':'Outstanding bills',rowList(openBills,onlyDue?'No bills need attention.':'No outstanding bills.'),onlyDue?link('All bills','Bills & Recurring'):finance()?button('Add supplier bill','new','Supplier bill','biz-primary'):'')+
      (!onlyDue && m.expired.length?group('Optional renewals','Expired services',rowList(m.expired)):'')+
      group('Company records','Supplier bills and recurring schedules',tabs+listScreen('Bills & Recurring',register));
  }
  // Screen, print and CSV share all matching rows, independent of pagination.
  // Actual cash dates determine income and payments. The date range on unpaid
  // amounts refers to due dates, with the amount still outstanding today.
  function reportRows(m,range) {
    const liabilities=m.through(range).map(r=>r.date>m.asOf?{...r,projected:true}:r);
    return [...m.income,...m.settlements,...liabilities];
  }
  function reportData(m,f={}) {
    f=reportRange(m,f);
    const accounts=finance()?book().cashbook?.accounts||[]:[];
    const choices=reportRows(m,f);
    const rows=filtered(choices,f).sort((a,b)=>b.date.localeCompare(a.date)||a.key.localeCompare(b.key));
    const totals=new Map(),groups=new Map(),cc=data.w.currency;
    const summary=currency=>({currency,income:0n,paid:0n,net:0n,unpaid:0n,outstanding:0n,forecast:0n,count:0});
    const combined=summary(cc);
    let canConvert=true;
    for(const r of rows) {
      const units=minorUnits(r.amount,r.currency),key=r.key.split('/')[0];
      const field=key==='income'?'income':key==='payment'||key==='fee'?'paid':'unpaid';
      if(!totals.has(r.currency))totals.set(r.currency,summary(r.currency));
      const t=totals.get(r.currency);
      t[field]+=units;
      if(r.units==null)canConvert=false;else combined[field]+=r.units;
      if(field==='paid'){t.count++;combined.count++;}
      if(field!=='unpaid')continue;
      const timing=r.projected?'forecast':'outstanding';
      t[timing]+=units;
      if(r.units!=null)combined[timing]+=r.units;
      const kind=r.claim?'Employee':r.party?'Supplier':'Other';
      const party=r.party||r.type,identifier=r.claim?r.claim.creator||r.claim.id:party.trim().toLowerCase();
      const id=JSON.stringify([r.currency,kind,identifier]);
      if(!groups.has(id))groups.set(id,{kind,party,currency:r.currency,current:0n,days1_30:0n,days31_60:0n,days61_90:0n,days91:0n,total:0n});
      const g=groups.get(id),days=(Date.parse(m.asOf)-Date.parse(r.date))/86400000;
      g[days<=0?'current':days<=30?'days1_30':days<=60?'days31_60':days<=90?'days61_90':'days91']+=units;
      g.total+=units;
    }
    for(const t of [...totals.values(),combined])t.net=t.income-t.paid;
    const converted=[...totals.keys()].some(k=>k!==cc);
    const restricted=!!(f.search?.trim()||f.type||f.status||f.source||f.category||f.tag);
    const balances=new Map();
    // Never imply a partial statement is an account's actual closing balance.
    if(!restricted) {
      for(const a of accounts) {
        if(a.opening==null||(f.to&&a.opening_date>f.to)||(f.account&&a.id!==f.account)||
          (f.department&&a.department!==f.department)||(f.currency&&a.currency!==f.currency))continue;
        balances.set(a.id,{id:a.id,name:a.name,archived:a.archived,department:a.department,currency:a.currency,
          from:f.from&&f.from>a.opening_date?f.from:a.opening_date,opening:minorUnits(a.opening,a.currency),incoming:0n,outgoing:0n});
      }
      if(balances.size)for(const e of book().cashbook.entries) {
        const s=balances.get(e.account_id);
        if(!s||e.reversed_at||(f.to&&e.value_date>f.to))continue;
        const amount=minorUnits(e.amount,s.currency);
        if(f.from&&e.value_date<f.from)s.opening+=amount;
        else if(amount>=0n)s.incoming+=amount;
        else s.outgoing-=amount;
      }
      for(const s of balances.values())s.closing=s.opening+s.incoming-s.outgoing;
    }
    const account=accounts.find(a=>a.id===f.account);
    const selection=[periods[f.period],f.from&&'From '+f.from,f.to&&'To '+f.to,f.account&&('Account · '+(account?accountLabel(account):'Unavailable')),
      f.department&&'Account department · '+f.department,f.currency,f.category&&'Category · '+f.category,
      f.tag&&'Tag · '+f.tag,f.type,f.status,f.source,f.search&&'Search · '+f.search].filter(Boolean).join('  /  ')||'All records';
    // A partial month or filtered subset cannot be compared to a whole target.
    const budgetComparison=finance()&&!restricted&&!f.account&&!f.department&&f.from&&f.to?
      m.budgets.filter(b=>b.periodStart===f.from&&b.periodEnd===f.to&&(!f.currency||b.currency===f.currency))
        .map(b=>({currency:b.currency,target:minorUnits(b.amount,b.currency),duePaid:b.paid,committed:b.committed,available:b.available})):[];
    return {budgetComparison,asOf:m.asOf,company:data.w.name||'Business',filters:f,selection,rows,choices,
      totals:[...totals.values()].sort((x,y)=>x.currency.localeCompare(y.currency)),converted,
      reporting:converted&&canConvert?combined:null,aging:[...groups.values()].sort((a,b)=>a.currency.localeCompare(b.currency)||a.party.localeCompare(b.party)),
      statements:[...balances.values()],restricted:restricted&&accounts.length>0};
  }
  const reportMeasures={
    totals:[['income','Income received'],['paid','Paid expenses'],['net','Net operating cash flow'],['unpaid','Committed, unpaid']],
    aging:[['current','Not overdue'],['days1_30','1–30 days'],['days31_60','31–60 days'],['days61_90','61–90 days'],['days91','91+ days'],['total','Total due']],
    statements:[['opening','Opening balance'],['incoming','Money in'],['outgoing','Money out'],['closing','Closing balance']]
  };
  const budgetMeasures=[['target','Target'],['duePaid','Paid by due period'],['committed','Committed'],['available','Available']];
  function reportFigures(type,rows) {
    if(!rows.length)return '';
    const columns=type==='budgets'?budgetMeasures:reportMeasures[type];
    return `<div class="biz-report-grid" data-report-section="${type}">`+rows.map(r=>{
      const title=type==='totals'||type==='budgets'?r.currency:type==='aging'?r.party:r.name;
      const hint=type==='budgets'?'Saved budget':type==='totals'?(r.count===1?'1 payment':r.count+' payments'):type==='aging'?r.kind+' · '+r.currency:
        [r.currency,r.department,'From '+labelDate(r.from),r.archived?'Archived':''].filter(Boolean).join(' · ');
      return `<article><div><b>${displayText(title)}</b><small>${displayText(hint)}</small></div>${columns.map(([field,label])=>
        `<div><small>${safe(field==='total'?'Total unpaid':label)}</small><strong>${safe(money(decimalAmount(r[field],r.currency),r.currency))}</strong>${field==='unpaid'?
          `<small>Due through today · ${safe(money(decimalAmount(r.outstanding,r.currency),r.currency))}</small><small>Forecast · ${safe(money(decimalAmount(r.forecast,r.currency),r.currency))}</small>`:''}</div>`).join('')}</article>`;
    }).join('')+'</div>';
  }
  function reportSummary(d) {
    const conversion=d.reporting?'<h3>Reporting currency equivalent</h3>'+reportFigures('totals',[d.reporting]):
      d.converted?empty('Reporting currency total unavailable. An exchange rate is missing.'):'';
    const scope=d.filters.account||d.filters.department?'Unpaid items have no payment account and are excluded here.':
      'Unpaid uses current balances by due date. Forecast is the portion due after today. '+horizon(d.asOf,d.filters)+'.';
    const summary=group('Finance reports','Company totals',
      `<p class="biz-meta">${displayText(d.selection)} · ${safe(labelDate(d.asOf))}</p>`+
      (reportFigures('totals',d.totals)||empty('No matching income, payments or commitments.'))+conversion+
      `<p class="biz-meta">Operating cash flow uses receipt and payment dates, including fees. Budgets use bill due dates. ${scope}</p>`);
    const budgets=d.budgetComparison.length?group('Same reporting dates','Budget comparison',reportFigures('budgets',d.budgetComparison)+
      '<p class="biz-meta">Available is the target less paid and committed. A late payment counts here in the bill’s due period and in cash flow on the payment date.</p>'):'';
    const aging=d.aging.length?group('Unpaid balances by due date','Days past due',reportFigures('aging',d.aging)):'';
    const balances=d.restricted?empty('Clear search, category, tag, type, status and payment source to see complete account statements.'):
      d.statements.length?group('Account statements','Balances for the period',reportFigures('statements',d.statements)+
        '<p class="biz-meta">Money in and out include transfers, owner funds and loan principal. These movements stay outside operating cash flow.</p>'):'';
    return summary+budgets+aging+balances;
  }
  // Only generated monetary columns can contain unguarded signed decimals.
  function reportCSV(d) {
    const headings=['Section','Date','Type','Status','Description','Party','Account','Department','Category','Tag','Payment source','Reference','Currency','Amount','Payments recorded'];
    const measures=Object.values(reportMeasures).flat();
    // Preserve all existing column positions and keep both references searchable.
    const columns=[...headings,...measures.map(([,label])=>label),'Invoice reference','Request reference','Due through today','Forecast unpaid',...budgetMeasures.map(([,label])=>label)];
    const firstNumber=columns.indexOf('Amount'),lastNumber=columns.indexOf('Invoice reference')-1;
    const lines=[];
    const write=values=>lines.push(values.map((v,i)=>{
      const s=String(v??'');
      const value=(i<firstNumber||i===lastNumber+1||i===lastNumber+2)&&/^[\t\r\n]|^[\s\u0000-\u001f]*[=+@＝＋－＠-]/u.test(s)?"'"+s:s;
      return '"'+value.replaceAll('"','""')+'"';
    }).join(','));
    write(columns);
    const add=(section,date,r,description='')=>{
      write([section,date,r.type||r.kind,statusText(r),description,r.party,r.account,r.department,r.category,r.tag,r.source,r.reference,
        r.currency,r.amount==null?'':decimalAmount(minorUnits(r.amount,r.currency),r.currency),r.count,
        ...measures.map(([field])=>typeof r[field]==='bigint'?decimalAmount(r[field],r.currency):''),r.invoiceReference,r.requestReference,
        ...['outstanding','forecast',...budgetMeasures.map(([k])=>k)].map(k=>typeof r[k]==='bigint'?decimalAmount(r[k],r.currency):'')]);
    };
    add('Selection',d.asOf,{},d.company+' · '+d.selection+' · '+horizon(d.asOf,d.filters));
    for(const t of d.totals)add('Company totals',d.asOf,t);
    if(d.reporting)add('Reporting currency equivalent',d.asOf,d.reporting);
    for(const b of d.budgetComparison)add('Budget comparison',d.filters.from,b,'Paid by due period through '+d.filters.to);
    for(const g of d.aging)add('Days past due',d.asOf,g);
    for(const s of d.statements)add('Account statement',s.from,{...s,account:s.name,status:s.archived?'Archived':'Active'});
    for(const r of d.rows)add('Record',r.date,r,r.title);
    return lines.join('\r\n');
  }
  function reportPrint(d) {
    const records=d.rows.map(r=>`<article class="biz-row"><div><b>${displayText(r.title)}</b>
      <div class="biz-meta">${safe(labelDate(r.date))} · ${safe(r.type)} · ${safe(statusText(r))}</div>
      <small>${displayText([r.party,r.account,r.department,r.category,r.tag,r.source,r.reference,invoiceLabel(r)].filter(Boolean).join(' · '))}</small></div>
      <strong>${safe(money(r.amount,r.currency))}</strong></article>`).join('');
    return `<h1>${displayText(d.company)} · Financial report</h1>`+reportSummary(d)+
      group('Report detail','Underlying records',`<p>${d.rows.length} ${d.rows.length===1?'record':'records'}</p>`+records);
  }
  async function exportReport(op) {
    const scope=data,source=book(),user=session.user.id,id=scope.w.id,f=filtersByScreen.get(filterKey('Reports'));
    if(!finance()||readOnly()||scope.w.suspended||!scope.businessBook)return;
    const finish=globalThis.unsavedWork?.begin();
    try {
      // The effective role also becomes Viewer on suspension or expiry.
      const role=await rpc('member_role',{w:id});
      if(data!==scope||session?.user?.id!==user||data.w.id!==id||book()!==source)return;
      if(!financeRole(role)||!finance()||readOnly()||data.w.suspended)throw Error('Refresh and check your company finance access.');
      if(filtersByScreen.get(filterKey('Reports'))!==f)throw Error('Apply your filters again before exporting.');
      const d=reportData(snapshot(),f);
      if(op==='report-print') {
        const sheet=document.createElement('section');
        sheet.className='biz-report-print';
        sheet.innerHTML=reportPrint(d);
        document.body.appendChild(sheet);
        try {window.print();} finally {sheet.remove();}
      } else if(op==='report-csv') {
        const url=URL.createObjectURL(new Blob([reportCSV(d)],{type:'text/csv;charset=utf-8'}));
        const link=document.createElement('a');
        link.href=url;
        link.download='mushavo-business-'+d.asOf+'.csv';
        try {link.click();} finally {setTimeout(()=>URL.revokeObjectURL(url),1000);}
      }
    } finally {finish?.();}
  }
  function reportView(m) {
    if(!finance())return group('Finance reports','Your visible records',empty('Company-wide reporting figures are private.'))+
      group('Report detail','Underlying records',listScreen('Reports',reportRows(m)));
    const d=reportData(m,filters('Reports'));
    const actions=button('Export CSV','report-csv')+button('Print / Save PDF','report-print');
    return `<div class="biz-report"><div class="biz-report-toolbar">${filterControls('Reports',d.choices,d.filters)}${actions?`<div class="biz-dialog-actions">${actions}</div>`:''}</div>`+
      reportSummary(d)+(typeof spendingTrends==='undefined'?'':spendingTrends.business(d))+
      group('Report detail','Underlying records',pagedRows('Reports',d.rows))+'</div>';
  }
  // Audit records are evidence, never inputs to cash, budget or liability totals.
  const auditFinanceAreas=new Set(['Payments','Income','Bills','Requests','Accounts','Receipts','Budgets']);
  function auditRole() {
    if(!data?.businessBook||!session?.user?.id||!data.w?.id||data.userId!==session.user.id||
      data.w.kind!=='Business'||data.w.suspended||!data.w.paid_through||data.w.business_setup_complete===false)return null;
    const role=book().read_role||data.role;
    if(role==='Owner'&&!owner()||!readOnly()&&role!==data.role)return null;
    return role;
  }
  function auditPermitted(rows,role) {
    return Array.isArray(rows)?rows.filter(r=>r&&(
      (financeRole(role)?auditFinanceAreas.has(r.section):['Requests','Bills','Payments','Receipts'].includes(r.section))||
      role==='Owner'&&['Team','Settings'].includes(r.section)
    )):[];
  }
  function canTrace(ref,role=auditRole()) {
    if(!role||!ref)return false;
    if(financeRole(role))return true;
    if(!['Member','Viewer'].includes(role))return false;
    const [type,id]=ref.split('/'),b=book(),user=session.user.id;
    if(!id)return false;
    const mine=r=>r.creator===user;
    if(type==='request')return b.requests.some(r=>r.id===id&&mine(r));
    const linked=type==='payment'?[...b.payments,...(b.reversed_payments||[])].find(p=>p.id===id)?.bill_id:type==='bill'?id:null;
    return !!linked&&(b.bills.some(bill=>bill.id===linked&&bill.responsible===user)||
      b.requests.some(r=>r.bill_id===linked&&mine(r)));
  }
  const auditLink=ref=>canTrace(ref)?button('View timeline','audit-trail',ref):'';
  const auditZone=()=>settings().timezone||'UTC';
  const auditActor=row=>[row.actor_name||'Name unavailable',row.actor_code].filter(Boolean).join(' · ');
  const auditPerson=row=>row.actor_code?'id/'+row.actor_code:'name/'+auditActor(row);
  const auditKey=()=>filterKey('Audit History')+'/'+auditRole();
  const auditFilters=()=>filtersByScreen.get(auditKey())||{};
  const auditLabels={search:'Search',from:'From',to:'To',section:'Type',action:'Action',person:'Person',currency:'Currency',min:'Minimum',max:'Maximum'};
  const auditSummary=f=>Object.entries(auditLabels).filter(([k])=>f[k]).map(([k,label])=>
    label+' · '+(k==='person'?f.personName:f[k])).join('   /   ');
  // Compare original amounts as signed thousandths across currency scales.
  function auditUnits(s) {
    const matches=/^(-?)(\d{1,25})(?:\.(\d{1,3})0*)?$/.exec(String(s));
    if(!matches)throw Error('Enter an amount with up to 3 decimal places, without commas.');
    return BigInt(matches[1]+matches[2]+(matches[3]||'').padEnd(3,'0'));
  }
  function auditMatches(rows,f) {
    const term=f.search?.trim().toLowerCase(),lo=f.min?auditUnits(f.min):null,hi=f.max?auditUnits(f.max):null;
    const day=(f.from||f.to)&&new Intl.DateTimeFormat('en-CA',{timeZone:auditZone()});
    return rows.filter(r=>{
      if(f.person&&f.person!==auditPerson(r)||['section','action','currency'].some(k=>f[k]&&f[k]!==r[k]))return false;
      if(day) {
        if(!r.happened_at)return false;
        const date=day.format(new Date(r.happened_at));
        if(f.from&&date<f.from||f.to&&date>f.to)return false;
      }
      if(lo!==null||hi!==null) {
        if(r.amount==null)return false;
        const units=auditUnits(r.amount);
        if(lo!==null&&units<lo||hi!==null&&units>hi)return false;
      }
      return !term||[r.title,r.action,r.section,r.reference,r.reason,r.before_value,r.after_value,
        r.actor_name,r.actor_code,r.currency,r.amount,r.ref,r.id].some(v=>String(v??'').toLowerCase().includes(term));
    });
  }
  function auditForm(rows,f) {
    const list=k=>[...new Set(rows.map(r=>r[k]).filter(Boolean))].sort();
    const people=new Map(rows.map(r=>[auditPerson(r),auditActor(r)]));
    const names=[...people].sort((a,b)=>a[1].localeCompare(b[1])).map(([code,label])=>
      `<option value="${safe(code)}"${code===f.person?' selected':''}>${safe(label)}</option>`).join('');
    const input=(k,type,attrs='')=>fieldValue(auditLabels[k],k,f[k],type,attrs,false);
    const selector=k=>choices(auditLabels[k],k,list(k),f[k],'All');
    const more=['section','action','person','currency','min','max'].some(k=>f[k]);
    return `<form data-form="biz-audit" class="biz-filter-form biz-audit-form">
      ${input('search','search','maxlength="180" placeholder="Record, reference or reason"')}
      ${input('from','date')}${input('to','date')}
      <details class="biz-filters"${more?' open':''}><summary>Person, type and amount</summary>
        <div class="biz-filter-form"><label>Person<select name="person"><option value="">Everyone</option>${names}</select></label>
          ${selector('section')}${selector('action')}${selector('currency')}
          ${input('min','text','inputmode="decimal"')}${input('max','text','inputmode="decimal"')}</div>
        <p class="biz-meta">Amounts use the original currency. Select a currency to compare like amounts.</p>
      </details>
      <p hidden class="error"></p><div class="biz-dialog-actions"><button type="submit">Apply filters</button>
        ${button('Reset','audit-reset')}${button('Refresh','audit-refresh')}</div>
    </form>`;
  }
  function auditRecordLink(ref) {
    const [kind,id]=String(ref||'').split('/');
    if(!id)return '';
    if(kind==='account'&&book().cashbook?.accounts.some(a=>a.id===id))
      return button('Open account','acct-open',id);
    if(kind==='budget'&&book().budgets.some(b=>b.id===id))
      return button('Open budget','budget-history',id);
    if(['payment','request','income','bill','fee'].includes(kind)&&findRecord(ref))
      return button('Open record','view',ref);
    return '';
  }
  function auditList(rows,mode) {
    const fmt=new Intl.DateTimeFormat('en-GB',{timeZone:auditZone(),day:'numeric',month:'short',
      year:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit',timeZoneName:'short'});
    return '<div class="biz-audit-list">'+rows.map(r=>{
      const date=r.happened_at?fmt.format(new Date(r.happened_at)):'Time unavailable';
      const cash=value=>safe(money(value,r.currency));
      const change=r.before_value!=null||r.after_value!=null?
        `<dl><dt>Before</dt><dd>${displayText(r.before_value??'Unavailable')}</dd><dt>After</dt><dd>${displayText(r.after_value??'Unavailable')}</dd></dl>`:'';
      const controls=mode==='central'?auditLink(r.ref):mode==='timeline'&&financeRole(auditRole())?auditRecordLink(r.ref):'';
      return `<article class="biz-audit-event"><div class="biz-audit-line"><small>${safe(r.section)} · ${safe(date)}</small>
        ${r.legacy?badge('Earlier record'):''}</div>
        <div class="biz-audit-line"><b>${displayText(r.action)}</b>${r.amount!=null&&r.currency?`<strong>${cash(r.amount)}</strong>`:''}</div>
        <p>${displayText([r.title,r.reference].filter(Boolean).join(' · '))}</p>
        <div class="biz-meta">By ${displayText(auditActor(r))}${mode==='print'?' · Event '+displayText(r.id):''}</div>
        ${r.balance!=null&&r.currency?`<div class="biz-meta">Outstanding · ${cash(r.balance)}</div>`:''}
        ${change}${r.reason?`<p class="biz-audit-reason"><b>Reason</b> ${displayText(r.reason)}</p>`:''}
        ${controls}</article>`;
    }).join('')+'</div>';
  }
  const auditNote=()=>`Times use ${auditZone()}. Earlier records may have missing details. Related events can show the same amount more than once.`;
  function auditView() {
    const role=auditRole();
    if(!financeRole(role))return empty('Company audit history is restricted. Open your own record to see its timeline.');
    const heading=panelHeading(role==='Owner'?'Company history':'Financial history','Audit History',auditNote());
    if(!Array.isArray(data.businessAudit))return heading+empty('History unavailable. Refresh to try again.')+button('Refresh','audit-refresh');
    const rows=auditPermitted(data.businessAudit,role),f=auditFilters(),matches=auditMatches(rows,f),n=matches.length;
    const count=n===1?'1 event':n+' events',perPage=25,pages=Math.max(1,Math.ceil(n/perPage));
    const page=Math.min(pages,Math.max(f.page||1,1)),offset=(page-1)*perPage;
    const paging=pages>1?`<div class="biz-page">${page>1?button('Previous','audit-prev'):''}
      Page ${page} of ${pages} ${page<pages?button('Next','audit-next'):''}</div>`:'';
    const share=typeof mobileTransport!=='undefined';
    const actions=n&&!readOnly()?'<div class="biz-dialog-actions">'+button(share?'Share CSV':'Export CSV','audit-csv')+
      button('Print / Save PDF','audit-print')+'</div>':'';
    const summary=auditSummary(f);
    return heading+auditForm(rows,f)+group('Newest first',count,
      (summary?`<p class="biz-meta">${displayText(summary)}</p>`:'')+
      (n?auditList(matches.slice(offset,offset+perPage),'central'):empty(rows.length?'No events match these filters.':'No events yet.'))+paging,actions);
  }
  pageForms.set('biz-audit',async(_,v)=>{
    const role=auditRole();
    if(!financeRole(role)||!Array.isArray(data.businessAudit))throw Error('Refresh your access to this company.');
    const f=Object.fromEntries(Object.keys(auditLabels).map(k=>[k,(v[k]||'').trim()]));
    if(f.from&&f.to&&f.from>f.to)throw Error('Choose an end date on or after the start date.');
    if(f.person) {
      const person=auditPermitted(data.businessAudit,role).find(r=>auditPerson(r)===f.person);
      if(!person)throw Error('Choose a person from this company.');
      f.personName=auditActor(person);
    }
    for(const value of [f.min,f.max])if(value) {
      auditUnits(value);
      if(f.currency)minorUnits(value,f.currency);
    }
    if(f.min&&f.max&&auditUnits(f.max)<auditUnits(f.min))throw Error('Choose a maximum at or above the minimum.');
    filtersByScreen.set(auditKey(),f);drawWorkspace();
  });
  function auditCSV(rows) {
    const day=new Intl.DateTimeFormat('en-CA',{timeZone:auditZone()});
    const clock=new Intl.DateTimeFormat('en-GB',{hour:'2-digit',minute:'2-digit',second:'2-digit',timeZone:auditZone()});
    const quote=(v,i)=>{
      const s=String(v??'');
      // Only validated decimal columns may start with a minus sign.
      const numeric=(i===12||i===13)&&/^-?\d+(?:\.\d+)?$/.test(s);
      const protect=!numeric&&/^[\t\r\n]|^[\s\u0000-\u001f]*[=+@＝＋－＠-]/u.test(s);
      return '"'+(protect?"'":'')+s.replaceAll('"','""')+'"';
    };
    const line=values=>values.map(quote).join(',');
    return [line(['Company','Local date','Local time','Time zone','Event timestamp','Type','Action','Record','Reference',
      'Person','Person code','Currency','Amount','Outstanding','Reason','Before','After','Source','Event ID']),
      ...rows.map(r=>{
        const date=r.happened_at&&new Date(r.happened_at);
        return line([data.w.name,date?day.format(date):'',date?clock.format(date):'',auditZone(),r.happened_at||'Time unavailable',
          r.section,r.action,r.title,r.reference,r.actor_name||'Name unavailable',r.actor_code,r.currency,r.amount,r.balance,
          r.reason,r.before_value,r.after_value,r.legacy?'Earlier record':'Audit history',r.id]);
      })].join('\r\n');
  }
  async function auditExport(op,rows,f,scope) {
    const day=operatingDay();
    if(op==='audit-csv') {
      const csv=auditCSV(rows);
      if(typeof mobileTransport!=='undefined')return mobileTransport.shareReport(day,csv,true);
      const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));
      const link=document.createElement('a');
      link.href=url;link.download='mushavo-audit-'+day+'.csv';
      try {link.click();} finally {setTimeout(()=>URL.revokeObjectURL(url),1000);}
    } else {
      const sheet=document.createElement('section');
      sheet.className='biz-report-print';
      sheet.innerHTML=`<h1>${displayText(scope.w.name)} · Audit History</h1>
        <p>${safe(day)} · ${rows.length===1?'1 event':rows.length+' events'} · ${displayText(auditSummary(f)||'All permitted events')}</p>
        <p>${safe(auditNote())}</p>`+auditList(rows,'print');
      document.body.appendChild(sheet);
      try {
        if(typeof mobileTransport!=='undefined')await mobileTransport.printReport(scope);
        else window.print();
      } finally {sheet.remove();}
    }
  }
  let auditRequest=0;
  async function auditAction(op,ref,el) {
    const role=auditRole(),trail=op==='audit-trail';
    if(!role||!(trail?canTrace(ref,role):financeRole(role)))return;
    const scope=data,id=scope.w.id,user=session.user.id,source=book(),loaded=scope.businessAudit,key=auditKey();
    const prior=filtersByScreen.get(key),f=prior||{};
    if(['audit-prev','audit-next','audit-reset'].includes(op)) {
      if(op==='audit-reset')filtersByScreen.delete(key);
      else filtersByScreen.set(key,{...f,page:Math.max(1,(f.page||1)+(op==='audit-prev'?-1:1))});
      drawWorkspace();return;
    }
    const exporting=op==='audit-print'||op==='audit-csv';
    if(!trail&&!exporting&&op!=='audit-refresh'||exporting&&(readOnly()||!Array.isArray(loaded)))return;
    const request=++auditRequest,dialog=el.closest?.('dialog');
    const active=()=>request===auditRequest&&scope===data&&session?.user?.id===user&&scope.w.id===id&&
      book()===source&&scope.businessAudit===loaded&&role===auditRole()&&filtersByScreen.get(key)===prior&&
      el.isConnected!==false&&(!dialog||dialog.open);
    const finish=globalThis.unsavedWork?.begin();
    el.disabled=true;
    try {
      const response=await rpc('business_audit',{p_workspace:id,p_record:trail?ref:null});
      if(!active())return;
      if(!Array.isArray(response))throw Error('History unavailable. Refresh and check your access.');
      const rows=auditPermitted(response,role);
      if(trail) {
        if(!canTrace(ref,role))return;
        if(!rows.length)throw Error('No permitted history is available for this record.');
        const undated=rows.filter(r=>!r.happened_at);
        const events=rows.filter(r=>r.happened_at).reverse();
        const timeline=(undated.length?'<h3>Time unavailable</h3>'+auditList(undated,'timeline'):'')+
          (events.length?'<h3>Oldest first</h3>'+auditList(events,'timeline'):'');
        layoutDialog('Audit history','Record timeline','<p class="biz-meta">'+safe(auditNote())+'</p>'+timeline);
      } else if(exporting) {
        // A stale page must never export data for a previous role, company or filter.
        const current=await rpc('member_role',{w:id});
        if(!active())return;
        if(current!==role||readOnly())throw Error('Refresh your company access before exporting.');
        const matches=auditMatches(rows,f);
        if(!matches.length||JSON.stringify(matches)!==JSON.stringify(auditMatches(auditPermitted(loaded,role),f)))
          throw Error('Audit history changed. Refresh the list and try again.');
        await auditExport(op,matches,f,scope);
      } else {
        scope.businessAudit=rows;filtersByScreen.delete(key);drawWorkspace();
      }
    } finally {finish?.();el.disabled=false;}
  }

  function layoutDialog(ey,title,body) {
    if(dlg.open)dlg.close();
    modal(displayText(title),`<div class="biz-dialog">${eyebrow(ey)}${body}</div>`);
  }
  function add() {
    if(!data || data.w.kind!=='Business')return;
    if(readOnly() || data.w.business_setup_complete===false) {
      switchToWorkspaceScreen(data.w.id,'Overview');return;
    }
    const options=operationOptions();
    if(!options.length){notify('Your role can view its permitted company records.');return;}
    const icons=['↙','↗','▣','☷','▤'];
    const items=options.map(o=>`<button type="button" data-biz="new" data-value="${safe(o)}"><span aria-hidden="true">${icons[commands.indexOf(o)]}</span><strong>${safe(o)}</strong><i aria-hidden="true">›</i></button>`);
    if(owner()&&book().setup?.draft?.draft_title)items.push('<button type="button" data-biz="draft"><span aria-hidden="true">✎</span><strong>Setup draft</strong><i aria-hidden="true">›</i></button>');
    layoutDialog('New Business record','What would you like to add?',`<div class="biz-options">${items.join('')}</div>`);
  }

  function approvedPurchases() {
    const bills=new Map(book().bills.map(b=>[b.id,b]));
    return book().requests.filter(r=>{
      const b=bills.get(r.bill_id);
      return r.record_type==='Spending request' && r.status==='Approved' && b && !b.supplier &&
        !b.purchase && !b.paused && b.recurrence==='Once-off';
    });
  }
  function purchaseSelector() {
    const requests=approvedPurchases();
    if(!requests.length)return '';
    const submitter=submissionLabels(book().requests);
    const options=requests.map(r=>{
      const label=[r.reference,r.title,money(r.amount,r.currency),r.value_date&&labelDate(r.value_date),r.tag,submitter(r)].filter(Boolean).join(' · ');
      return `<option value="${safe(r.id)}">${safe(label)}</option>`;
    });
    return '<label>Match approved spending<select name="approved_request"><option value="">New supplier bill</option>'+
      options.join('')+'</select></label><small data-match-info aria-live="polite">If this purchase was approved, select its request to avoid counting it twice.</small>';
  }
  function choosePurchase(el) {
    const f=el.form,fields=f.elements,request=approvedPurchases().find(r=>r.id===el.value);
    const bill=request && book().bills.find(b=>b.id===request.bill_id);
    for(const key of ['category','tag','recurrence']) {
      const field=fields.namedItem(key);
      if(field){field.disabled=!!bill;field.closest('label').hidden=!!bill;}
    }
    fields.namedItem('recurrence').dispatchEvent(new Event('change',{bubbles:true}));
    const info=f.querySelector('[data-match-info]');
    info.textContent=bill?'The existing bill will keep its approved amount, currency, category and tag.':'Select an approval if this purchase was already recorded.';
    f.querySelector('[type=submit]').textContent=bill?'Match invoice to request':'Save supplier bill';
    if(!bill)return;
    const field=k=>fields.namedItem(k);
    field('title').value=bill.name;
    field('amount').value=bill.amount;
    field('currency').value=bill.currency;
    field('currency').dispatchEvent(new Event('change',{bubbles:true}));
    field('date').value=bill.due_date;
    if(field('reporting_amount') && bill.reporting_currency===data.w.currency)field('reporting_amount').value=bill.reporting_amount;
    field('reference').placeholder=request.reference||'Invoice reference';
  }

  function eligibleAccounts({accounts,checks=[]},cc,date) {
    const closed=new Set(checks.filter(c=>c.status==='closed' && c.as_of>=date).map(c=>c.account_id));
    return accounts.filter(a=>!a.archived && a.currency===cc && a.opening_date<=date && !closed.has(a.id));
  }
  function cashAccountField(incoming,cc,date,current='') {
    if(!finance() || !book().cashbook)return '';
    if(!book().cashbook.accounts.length)return '<small>Account tracking has not started. '+(owner()?'Set up balances in Accounts before posting to an account.':'Ask the owner to set up Accounts.')+'</small>';
    const eligible=eligibleAccounts(book().cashbook,cc,date);
    const options=eligible.map(a=>`<option value="${safe(a.id)}"${a.id===current?' selected':''}>${safe(a.name)} · ${safe(a.kind)} · ${safe(a.currency)}</option>`);
    const hint=eligible.length?'Choose an account':'No available '+cc+' account on this date';
    return `<label>${incoming?'Received into':'Paid from'}<select required name="account"><option value="">${safe(hint)}</option>${options.join('')}</select></label>`+
      (eligible.length?'':'<small>Check the currency, opening date and signed-off periods or ask the owner to add an account.</small>');
  }
  function accountContext(incoming,cc,date) {
    const field=cashAccountField(incoming,cc,date);
    return field?`<div data-biz-account="${safe(cc)}" aria-live="polite">${field}</div>`:'';
  }
  const incomeWarnings=new WeakMap();
  const incomeReference=value=>(value||'').replace(/\s+/g,'').toLowerCase();
  const incomeParty=value=>(value||'').trim().replace(/\s+/g,' ').toLowerCase();
  function matchingIncome(v) {
    if(!v.party||!v.currency||!v.date||!v.amount)return null;
    const b=book(),units=minorUnits(v.amount,v.currency);
    if(b.income.some(i=>i.id===v.key))return null; // Retry the original command unchanged.
    const links=new Map((b.cashbook?.entries||[]).filter(e=>e.kind==='income'&&!e.reversed_at)
      .map(e=>[e.source_id,e.account_id]));
    return b.income.find(i=>!i.voided_at&&i.value_date===v.date&&i.currency===v.currency&&
      minorUnits(i.amount,i.currency)===units&&(links.get(i.id)||'')===(v.account||'')&&
      incomeParty(i.party)===incomeParty(v.party)&&incomeReference(i.reference)===incomeReference(v.reference));
  }
  const incomeKey=v=>JSON.stringify([data.w.id,v.key,v.account,v.party,v.amount,v.currency,v.date,v.reference,v.source]);
  function warnIncome(f,v,match) {
    const panel=f?.querySelector?.('[data-income-review]');
    if(panel) {
      incomeWarnings.set(f,incomeKey(v));
      panel.querySelector('input').checked=false;
      panel.querySelector('small').textContent=match?
        [match.title,match.party,money(match.amount,match.currency),labelDate(match.value_date),match.reference].filter(Boolean).join(' · '):
        'A matching receipt was found in the latest company records.';
      panel.hidden=false;
    }
    throw Error('Possible duplicate income. Check the earlier receipt and confirm only if you received another payment.');
  }
  const needsReview = (kind,ready) => kind==='Employee claim'||kind==='Spending request'||
    (kind==='Company expense'&&!(owner()&&ready==='ready'));
  const reviewerHint = () => owner()
    ? 'Assign another person the Reviewer role in Team before submitting. Your own requests and claims need an independent decision.'
    : 'A different active Owner or Reviewer must be available. Ask your workspace owner to check the team.';
  function recordForm(type,draft,restart) {
    if(!operationOptions().includes(type))return;
    if(book().can_submit_for_review===false && needsReview(type,'ready')) {
      return layoutDialog(type,'Another reviewer is needed',empty(reviewerHint())+(owner()?link('Manage team','Team'):''));
    }
    const cash=type==='Income received',bill=type==='Supplier bill',claim=type==='Employee claim';
    const d=draft || {};
    if(d.draft_currency&&!enabled().includes(d.draft_currency)) {
      return layoutDialog('Setup draft','Review the draft currency',
        empty('This draft uses '+d.draft_currency+'. Enable it in Company details and save your changes before recording it. Your draft is saved.')+
        button('Open company settings','draft-settings'));
    }
    if(restart&&!enabled().includes(restart.currency)) {
      return layoutDialog('Supplier bill','Currency unavailable',
        empty('Enable '+restart.currency+' in Company details before restarting this payment.'));
    }
    const cc=restart?.currency||d.draft_currency||data.w.currency;
    const categoryChoices=clean(settings().categories),tagOptions=clean(settings().tags);
    // Never infer an expense category from the order of a company's list.
    const fallback=cash?'Income':'Operating expense';
    const suggested=restart?.category||categoryChoices.find(name=>name.toLowerCase()===fallback.toLowerCase());
    const category=categoryChoices.length?choices('Category','category',categoryChoices,suggested,'Choose a category',true):fieldValue('Category','category',restart?.category||fallback,'text','maxlength="80"');
    const reportField=`<div data-biz-conversion ${cc===data.w.currency?'hidden':''}>${fieldValue('Reporting amount in '+data.w.currency,'reporting_amount','','number',`step="${currencyStep(data.w.currency)}" min="${currencyStep(data.w.currency)}"`,cc!==data.w.currency)}</div>`;
    const reporting=enabled().length>1?reportField:'';
    // Reopening a saved setup record must reuse the original request across tabs.
    const key=draft?book().setup?.draft_version:crypto.randomUUID();
    if(draft&&!key)throw Error('Refresh the workspace before opening this setup draft.');
    const custom=restart?.recurrence.startsWith('Every N');
    const body=hidden('key',key)+hidden('kind',type)+(draft?hidden('setup_draft','yes'):'')+
      (restart?hidden('restart_bill',restart.id)+hidden('restart_workspace',data.w.id)+
        '<p>Choose a new first date. The deleted payment and its history stay separate.</p>':bill?purchaseSelector():'')+
      fieldValue('Title','title',restart?.name||d.draft_title,'text','maxlength="160"')+
      (cash||bill?fieldValue(cash?'Received from':'Supplier','party',restart?.supplier||'','text','maxlength="160" minlength="2"'):'')+
      `<div class="biz-fields-pair">${draft&&!d.draft_currency?choices('Currency','currency',enabled(),'','Choose a currency',true):choices('Currency','currency',enabled(),cc)}${amountInput('Amount','amount',cc,{value:restart?.amount||d.draft_amount||''})}</div>`+
      reporting+(restart?fieldValue('New first date','date','','date',`min="${operatingDay()}"`):
        fieldValue(bill?'Due or first date':cash?'Date received':claim?'Employee paid date':type==='Spending request'?'Planned date':'Expense date','date',d.draft_date||operatingDay(),'date',!bill&&type!=='Spending request'?`max="${operatingDay()}"`:''))+
      (cash?accountContext(true,cc,d.draft_date||operatingDay()):'')+
      (cash||claim?choices(claim?'Employee payment source':'Payment source','source',sources):'')+category+
      (tagOptions.length?choices('Organisation tag','tag',tagOptions,restart?.business_tag||'','No tag'):'')+
      (bill?choices('Recurrence','recurrence',['Once-off','Monthly','Quarterly','Yearly','Every N months','Every N days'],restart?.recurrence)+
        (restart?dueBasisField(restart.recurrence,restart.due_basis):'<div data-due-basis hidden></div>')+
        '<div data-custom-interval'+(custom?'':' hidden')+'>'+fieldValue('Interval for custom schedules','interval',restart?.interval_count||'1','number',
          (custom?'':'disabled ')+'min="1" max="'+(restart?.recurrence==='Every N months'?120:3650)+'"')+'</div>'+
        fieldValue('Reminder (days before due)','reminder',restart?.reminder??'3','number','min="0" max="30"')+
        '<small>Choose 0 to flag the bill on its due date. The person handling bills can enable phone alerts under Notifications → Preferences.</small>':'')+
      fieldValue('Reference (optional)','reference','','text','maxlength="160"',false)+
      '<label>Details<textarea name="notes" maxlength="1000"></textarea></label>'+
      (cash?'<div data-income-review hidden aria-live="polite"><b>Matching income already recorded</b><small></small>'+
        '<label class="biz-check"><input type="checkbox" name="separate_income" value="yes"> I checked the earlier receipt and this is a separate payment.</label></div>':'')+
      (bill?'<label class="biz-check"><input type="checkbox" name="duplicate" value="yes"> I checked the existing records and this is a separate purchase</label>':'')+
      (type==='Company expense'&&owner()?'<label class="biz-check"><input type="checkbox" name="owner_entry" value="ready" checked> Ready for payment</label>'+
        '<small>This records an owner expense directly. '+(book().can_submit_for_review===false?'Assign a Reviewer in Team before requesting independent review.':'Clear this option to request independent review.')+'</small>':'');
    layoutDialog('New Business record',type,form('biz-record',body+receiptOption(),cash?'Save income':bill?'Save supplier bill':type==='Company expense'&&owner()?'Save expense':'Submit for review'));
  }
  function draftDialog() {
    if(!owner())return;
    const d=book().setup?.draft;
    if(!d?.draft_title)return;
    recordForm(commands.includes(d.draft_type)?d.draft_type:'Income received',d);
  }
  function findRecord(key,m=snapshot()) {
    const row=m.activity.find(r=>r.key===key)||m.liabilities.find(r=>r.key===key)||m.expired.find(r=>r.key===key);
    if(row||!key.startsWith('due/')||!finance())return row;
    return m.through(reportRange(m,filters('Reports'))).find(r=>r.key===key);
  }
  function reviewPeople(r) {
    const request=r.claim||r.submission;
    if(!request)return [];
    const people=[r.claim?['Claimant',r.party]:['Submitted by',r.submissionLabel]];
    if(request.status==='Approved'||request.status==='Declined'){
      const reviewer=request.reviewer_name || (request.reviewed_by?'Reviewer …'+request.reviewed_by.slice(-8):'Not recorded');
      const date=request.reviewed_at?new Date(request.reviewed_at).toLocaleDateString('en-GB',{
        day:'numeric',month:'short',year:'numeric',timeZone:settings().timezone||'UTC'
      }):'Not recorded';
      people.push([request.status==='Declined'?'Declined by':'Approved by',reviewer],['Reviewed on',date]);
    }
    if(r.raw.recorder_name)people.push(['Recorded by',r.raw.recorder_name]);
    return people;
  }
  const detailList=pairs=>pairs.length?`<dl class="biz-detail">${pairs.filter(([,v])=>v).map(([k,v])=>`<div><dt>${safe(k)}</dt><dd>${displayText(v)}</dd></div>`).join('')}</dl>`:'';
  // Records made before account tracking have no linked cash entry or account lock.
  function correctionBlock(cash,id,date) {
    if(!id)return '';
    const a=cash?.accounts.find(a=>a.id===id);
    if(!a)return 'Refresh to check access to the original account.';
    if(a.archived)return 'The owner must restore the archived account before making a correction.';
    if(cash.checks?.some(c=>c.account_id===id&&c.status==='closed'&&c.as_of>=date))
      return 'The owner must reopen the signed-off period before making a correction.';
    return '';
  }
  function retainedFee(cash,e) {
    if(!owner()||e.kind!=='fee'||e.reversed_at||!e.transfer_id)return false;
    const legs=cash.entries.filter(t=>t.kind==='transfer'&&t.transfer_id===e.transfer_id);
    return legs.length===2&&legs.every(t=>t.reversed_at)&&legs.some(t=>t.account_id===e.account_id);
  }
  function canEndSchedule(bill) {
    return finance()&&!readOnly()&&bill?.supplier&&bill.recurrence!=='Once-off'&&
      !bill.business_repeat_through&&!bill.paused&&!bill.purchase&&!bill.archived_at;
  }
  // Approval, purchase and claim records retain their own lifecycle.
  function canManageSupplier(bill) {
    return finance()&&!readOnly()&&bill?.supplier&&!bill.purchase&&!bill.paused&&!bill.supplier_matched_at&&
      !book().requests.some(r=>r.bill_id===bill.id);
  }
  function deletionBalance(bill,through) {
    const matching=p=>p.bill_id===bill.id;
    const preview=model({bills:[{...bill,archived_at:through,archive_through:through,archive_cancel:false}],
      payments:book().payments.filter(matching),reversed_payments:(book().reversed_payments||[]).filter(matching),
      requests:[],income:[],budgets:[]},through,bill.currency);
    return preview.liabilities.reduce((sum,r)=>sum+r.units,0n);
  }
  function deleteSupplier(id) {
    const bill=book().bills.find(b=>b.id===id);
    if(!canManageSupplier(bill)||bill.archived_at)return;
    const through=operatingDay(),balance=deletionBalance(bill,through);
    const body=hidden('operation','archive')+hidden('workspace',data.w.id)+hidden('bill',id)+hidden('through',through)+
      '<p><strong>'+displayText(bill.name)+'</strong> · '+displayText(bill.supplier)+'</p>'+
      '<p>This stops future dates and reminders. Payments, receipts, reports and Cashbook entries stay on file. No money moves.</p>'+
      (balance>0n?
        '<p>Outstanding through '+safe(labelDate(through))+', including any balances on advance payments · <strong>'+
          safe(money(decimalAmount(balance,bill.currency),bill.currency))+'</strong></p>'+
        '<label class="biz-check"><input type="radio" name="balance" value="keep" checked> Keep outstanding balance</label>'+
        '<small>You can still pay this balance under Outstanding bills.</small>'+
        '<label class="biz-check"><input type="radio" name="balance" value="cancel"> Cancel outstanding balance</label>'+
        '<div hidden><label>Reason for cancellation<textarea name="reason" minlength="2" maxlength="500" disabled></textarea></label>'+
        '<small>This cancels the unpaid amount. Only choose this if nothing more is owed.</small></div>':
        hidden('balance','keep')+(bill.due_basis==='payment'?
          '<p>This service will leave the renewal list. There is no balance to pay.</p>':
          '<p>Nothing is outstanding. Reversing a payment later can reopen its balance.</p>'))+
      '<small>This decision is final. You can start a new payment later from Deleted.</small>';
    layoutDialog('Supplier bill','Delete payment?',form('biz-delete-payment',body,'Delete payment'));
  }
  function earliestScheduleEnd(bill) {
    return [...book().payments,...(book().reversed_payments||[])].reduce((last,p)=>
      p.bill_id===bill.id&&p.due_date>last?p.due_date:last,operatingDay());
  }
  function endSchedule(id) {
    const bill=book().bills.find(b=>b.id===id);
    if(!canEndSchedule(bill))return;
    const first=earliestScheduleEnd(bill);
    const body=hidden('workspace',data.w.id)+hidden('bill',bill.id)+
      '<p><strong>'+displayText(bill.name)+'</strong> · '+displayText(bill.supplier)+' · '+safe(money(bill.amount,bill.currency))+'</p>'+
      '<p>Keep all instalments due on or before the end date, including unpaid balances. Later instalments will stop. Payments and receipts stay on file.</p>'+
      fieldValue('End date (inclusive)','through',first,'date','min="'+safe(first)+'" max="9999-12-31"')+
      (first>operatingDay()?'<small>The earliest end date includes the last instalment with payment history.</small>':'')+
      '<label>Reason<textarea name="reason" required minlength="2" maxlength="500"></textarea></label>'+
      '<p>This end date is final. To restart later, add a new supplier schedule.</p>';
    layoutDialog('Supplier bill','End recurring schedule',form('biz-end-schedule',body,'Confirm end date'));
  }
  // Use only a retained identity or the same short identifier as history.
  // The bill's responsible person is not necessarily the person who acted.
  const namedActor=(name,id)=>name||(id?'User · '+String(id).slice(-12):'Unavailable');
  function detail(key) {
    const m=snapshot(),r=findRecord(key,m);
    if(!r)return;
    const isReceipt=key.startsWith('income/');
    const pairs=[['Status',statusText(r)],['Date',labelDate(r.date)],['Amount',money(r.amount,r.currency)],['Source',r.source],
      ['Party',!r.claim&&r.party],...(r.claim||r.submission?reviewPeople(r):[['Recorded by',isReceipt?namedActor(r.raw.creator_name,r.raw.creator):r.raw.recorder_name]]),
      ['Category',r.category],['Organisation tag',r.tag],['Reference',r.reference],['Invoice reference',r.invoiceReference],['Request reference',r.requestReference],['Notes',r.notes],['Review reason',r.raw.review_reason],
      [key.startsWith('payment/')?'Reversal reason':'Void reason',r.raw.void_reason],
      [isReceipt?'Voided by':'Reversed by',r.raw.voided_at&&namedActor(r.raw.voided_by_name,r.raw.voided_by)],
      [key.startsWith('payment/')?'Reversed on':'Voided on',r.raw.voided_at&&new Date(r.raw.voided_at).toLocaleString('en-GB',{timeZone:settings().timezone||'UTC',timeZoneName:'short'})]];
    if(key.startsWith('request/')&&r.status==='Withdrawn')pairs.push(
      ['Withdrawn by submitter',r.raw.withdrawn_at&&new Date(r.raw.withdrawn_at).toLocaleString('en-GB',{timeZone:settings().timezone||'UTC',timeZoneName:'short'})],
      ['Withdrawal reason',r.raw.withdrawal_reason]);
    if(r.bill?.supplier_matched_at && key.startsWith('request/'))pairs.push(
      ['Supplier',r.bill.supplier],['Invoice reference',r.bill.business_reference],['Matched on',labelDate(companyDate(r.bill.supplier_matched_at))]);
    if(r.bill?.supplier_matched_at&&(key.startsWith('request/')||key.startsWith('bill/')||key.startsWith('due/')))
      pairs.push(['Matched by',namedActor(r.bill.supplier_matched_name,r.bill.supplier_matched_by)]);
    if(r.account)pairs.push([key.startsWith('income/')?'Received into':'Paid from',r.account]);
    if(key.startsWith('fee/'))pairs.push(['Recorded by',r.raw.actor_name],['Reversal reason',r.raw.reason],
      ['Reversed by',r.raw.reversed_at&&namedActor(r.raw.reversed_by_name,r.raw.reversed_by)],
      ['Reversed on',r.raw.reversed_at && labelDate(companyDate(r.raw.reversed_at))]);
    const bill=r.bill,billId=bill?.id;
    const supplierItem=bill?.supplier&&(key.startsWith('bill/')||key.startsWith('due/'));
    if(supplierItem) {
      const lead=reminderDays(bill);
      if(bill.recurrence!=='Once-off')pairs.push(['Calculate next due date from',bill.due_basis==='payment'?'Actual payment date':'Scheduled due date']);
      if(!bill.archived_at&&bill.due_basis==='payment' && renewalDate(bill))pairs.push(['Expiry date',labelDate(renewalDate(bill))]);
      pairs.push(['Recurrence',bill.recurrence],['First due date',labelDate(bill.due_date)],
        ['Reminder',bill.archived_at?'Off':lead?lead+(lead===1?' day':' days')+' before due':'On the due date']);
      if(bill.archived_at)pairs.push(['Deleted on',labelDate(bill.archive_through)],
        ['Balance at deletion',bill.archive_cancel?'Cancelled':bill.due_basis==='payment'?'No renewal due':'Kept'],
        ['Reason for cancellation',bill.archive_reason]);
      if(bill.business_repeat_through)pairs.push(['Schedule end (inclusive)',labelDate(bill.business_repeat_through)],
        ['End date set by',bill.business_stopped_name||'Finance user'],
        ['Recorded on',bill.business_stopped_at&&new Date(bill.business_stopped_at).toLocaleString('en-GB',{timeZone:settings().timezone||'UTC',timeZoneName:'short'})],
        ['Reason for ending',bill.business_stop_reason]);
    }
    const details=detailList(pairs);
    const open=billId?[...m.liabilities,...m.expired].filter(other=>other.bill?.id===billId):[];
    const history=billId?m.activity.filter(other=>other.key.startsWith('payment/') && other.bill?.id===billId && (key.startsWith('due/')?other.raw.due_date===r.date:true)):[];
    let actions=supplierItem&&canEndSchedule(bill)?button('End recurring schedule','end-schedule',bill.id):'';
    if(supplierItem&&canManageSupplier(bill))actions+=bill.archived_at?
      button('Restart as new payment','restart-supplier',bill.id):button('Delete payment','delete-supplier',bill.id);
    if(key.startsWith('payment/')&&bill?.supplier&&!bill.purchase)
      actions+=button(bill.archived_at?'View deleted supplier bill':'View supplier bill','view','bill/'+bill.id);
    if(canReview(r))
      actions+=button('Approve','decision',r.key,'biz-primary')+button('Decline','decline',r.key);
    if(canWithdraw(r))actions+=button('Withdraw submission','withdraw',r.key);
    const canPost=finance()&&!readOnly();
    const cash=book().cashbook;
    const income=key.startsWith('income/')&&r.status==='Received';
    const payment=key.startsWith('payment/')&&r.status==='Paid'&&!ownClaim(r);
    const fee=key.startsWith('fee/')&&cash&&retainedFee(cash,r.raw);
    const block=canPost&&(income||payment||fee)&&correctionBlock(cash,r.account_id,r.date);
    if(block)actions+=empty(block);
    else if(canPost&&income)actions+=button('Void income','void',r.key);
    else if(canPost&&payment)actions+=button('Reverse payment record','reverse_settlement',r.key);
    else if(canPost&&fee)actions+=button('Reverse fee','acct-reverse',r.raw.id);
    const notice=canPost&&ownClaim(r)&&r.claim.status==='Approved'
      ?'<p>A different person with Owner or Reviewer access must record or reverse your reimbursement.</p>':'';
    const dueRows=key.startsWith('due/')?[r]:open;
    const balances=dueRows.map(v=>`<div class="biz-attention"><span>${safe(labelDate(v.date))} · ${safe(statusText(v))}</span><div><b>${safe(money(v.amount,v.currency))}</b> ${canPost&&!ownClaim(v)?button(v.claim?'Record reimbursement':v.status==='Expired'?'Renew':'Record payment','settle',v.key):''}</div></div>`).join('');
    const receipts=typeof businessReceipts==='undefined'?'':businessReceipts.controls(r,button);
    actions+=auditLink(key.startsWith('due/')?'bill/'+billId:key);
    layoutDialog(r.type,r.title,details+notice+`<div class="biz-dialog-actions">${actions}</div>`+receipts+(balances?`<h3>${dueRows[0]?.status==='Expired'?'Renewal cost':'Outstanding'}</h3>${balances}`:'')+
      (history.length&&!key.startsWith('payment/')?`<h3>Payment history</h3>${rowList(history)}`:''));
  }
  function withdrawalForm(key) {
    const r=findRecord(key);
    if(!canWithdraw(r))return;
    layoutDialog(r.type,'Withdraw submission?',
      '<p>'+displayText(r.title)+' · '+safe(money(r.amount,r.currency))+'</p>'+
      '<p>This removes it from the review queue. Its details and any attached receipt stay in the history. You can submit a new record if needed.</p>'+
      form('biz-withdraw',hidden('workspace',data.w.id)+hidden('record',r.raw.id)+
        fieldValue('Reason for withdrawing','reason','','text','minlength="2" maxlength="500"'),'Withdraw submission'));
  }
  function changeForm(op,key) {
    const r=findRecord(key);if(!r||!finance())return;
    if((op==='void'||op==='reverse_settlement')&&correctionBlock(book().cashbook,r.account_id,r.date))return;
    if((op==='settle'||op==='reverse_settlement')&&ownClaim(r))return;
    if((op==='decision'||op==='decline')&&!canReview(r))return;
    const keyField=hidden('key',crypto.randomUUID()),target=hidden('record',r.raw.id);
    if(op==='settle') {
      if(!key.startsWith('due/'))return;
      const content=keyField+hidden('operation','settle')+hidden('bill',r.bill.id)+hidden('due',r.date)+
        amountInput('Amount in '+r.currency,'amount',r.currency,{value:r.amount,max:r.amount})+
        fieldValue('Date paid','date',operatingDay(),'date',`max="${operatingDay()}"`)+accountContext(false,r.currency,operatingDay())+
        choices('Company payment source','source',sources)+
        fieldValue('Reference (optional)','reference','','text','maxlength="160"',false)+'<label>Notes<textarea name="notes" maxlength="1000"></textarea></label>';
      layoutDialog('Company settlement',r.type==='Employee claim'?'Record reimbursement':'Record payment',`<p>${displayText(r.title)} · Due ${safe(labelDate(r.date))}</p>`+detailList(reviewPeople(r))+form('biz-command',content+receiptOption(),'Save payment'));
      return;
    }
    if(op==='reverse_settlement') {
      if(!key.startsWith('payment/')||r.status!=='Paid'||readOnly())return;
      const content=keyField+target+hidden('operation',op)+fieldValue('Reason for reversal','reason','','text','minlength="2" maxlength="500"');
      layoutDialog(r.type,'Reverse payment record',
        `<p>${displayText(r.title)} · ${safe(money(r.amount,r.currency))} · ${safe(labelDate(r.date))}</p>`+
        detailList(reviewPeople(r))+'<p>This corrects your company records and recalculates the balance. No money will move. The original payment and your reason stay in the history.</p>'+
        form('biz-command',content,'Confirm reversal'));
      return;
    }
    const voiding=op==='void',reject=op==='decline';
    const title=voiding?'Void income':reject?'Decline submission':'Approve submission';
    layoutDialog(r.type,title,`<p>${displayText(r.title)} · ${safe(money(r.amount,r.currency))}</p>`+detailList(reviewPeople(r))+
      form('biz-command',keyField+target+hidden('operation',voiding?'void':'review')+(voiding?'':hidden('decision',reject?'Declined':'Approved'))+
        (voiding||reject?fieldValue('Reason','reason','','text','minlength="2" maxlength="500"'):''),title));
  }
  function validSetupZone(zone) {
    // Intl also accepts bare offsets in some browsers. Setup needs a named zone.
    if(typeof zone!=='string'||!/^[A-Za-z]/.test(zone))return false;
    try {new Intl.DateTimeFormat('en',{timeZone:zone});return true;}
    catch {return false;}
  }
  function setupZonePicker(selected) {
    const option=(zone,label)=>'<option value="'+safe(zone)+'"'+(zone===selected?' selected':'')+'>'+safe(label)+'</option>';
    const zones=new Set(Intl.supportedValuesOf?.('timeZone')||[]);
    const deviceZone=Intl.DateTimeFormat().resolvedOptions().timeZone;
    if(validSetupZone(deviceZone))zones.add(deviceZone);
    zones.add('Africa/Harare');
    if(selected)zones.add(selected); // Preserve valid aliases omitted from the browser's list.
    const regions=new Map();
    let options=option('','Choose a time zone')+option('UTC','UTC');
    for(const zone of [...zones].sort()) {
      if(zone==='UTC')continue;
      const [region,...places]=zone.replaceAll('_',' ').split('/');
      if(!places.length){options+=option(zone,zone);continue;}
      const city=places.pop(),label=places.length?city+' ('+places.join(' / ')+')':city;
      if(!regions.has(region))regions.set(region,[]);
      regions.get(region).push([zone,label]);
    }
    for(const [region,entries] of regions) {
      entries.sort((a,b)=>a[1].localeCompare(b[1]));
      options+='<optgroup label="'+safe(region)+'">'+entries.map(([zone,label])=>option(zone,label)).join('')+'</optgroup>';
    }
    return '<label>Time zone<select name="timezone" required>'+options+'</select></label>'+
      (selected?'':'<p>Choose a time zone to replace the previous entry.</p>');
  }
  const initialCategories='Sales, Services, Operating expense, Travel, Supplies';
  const setupLists={
    enabled:{label:'Other enabled currencies',item:'currency',placeholder:'Country, currency or code'},
    categories:{label:'Income and expense categories',item:'category',placeholder:'Search or enter a category',
      suggestions:[...clean(initialCategories),'Income','Consulting','Other income','Inventory','Rent','Utilities',
        'Salaries','Transport','Fuel','Repairs','Marketing','Insurance','Bank charges','Subscriptions','Taxes']},
    tags:{label:'Projects or departments',item:'tag',placeholder:'Search or enter a tag',
      suggestions:['Operations','Sales','Finance','Marketing','Administration','Customer service','Human resources',
        'Production','Procurement','IT','Head office','Warehouse','Retail','Online']}
  };
  function setupValues(name,raw,primary) {
    const seen=new Set(),result=[];
    for(const item of clean(raw)) {
      const value=name==='enabled'?item.toUpperCase():item;
      if(name==='enabled'&&value===primary||seen.has(value))continue;
      result.push(value);seen.add(value);
    }
    return result;
  }
  function setupChips(name,values) {
    return values.map(value=>{
      const label=name==='enabled'&&currencies.has(value)?currencyLabel(value):value;
      return '<li><span>'+safe(label)+'</span><button type="button" data-list-remove="'+safe(value)+
        '" value="'+safe(value)+'" aria-label="Remove '+safe(label)+'">×</button></li>';
    }).join('');
  }
  function setupList(name,raw,primary='') {
    const {label,item,placeholder}=setupLists[name],id='biz-setup-'+name;
    const values=setupValues(name,raw,primary);
    const stored=name==='enabled'?values.join(','):raw;
    const hint=name==='enabled'?'Search by country, currency name or code. The reporting currency is already enabled.':
      'Choose a suggestion or type your own '+item+' and press +. This list is optional.';
    return `<div class="biz-setup-list" data-setup-list="${name}" data-primary="${safe(primary)}">
      <label for="${id}">${label}</label>
      <small class="currency-hint" id="${id}-hint">${hint}</small>
      <div class="biz-list-search">
        <input type="search" id="${id}" role="combobox" aria-autocomplete="list" aria-expanded="false"
          aria-controls="${id}-options" aria-describedby="${id}-hint ${id}-status" autocomplete="off"
          spellcheck="false" placeholder="${placeholder}" enterkeyhint="done">
        <button type="button" class="biz-btn biz-primary" data-list-add aria-label="Add ${item}">+</button>
      </div>
      <div class="currency-options" role="listbox" aria-label="${label}" id="${id}-options" hidden></div>
      <small id="${id}-status" role="status"></small>
      <input type="hidden" name="${name}" value="${safe(stored)}" data-original="${safe(stored)}">
      <ul class="currency-chips" aria-label="Selected ${label.toLowerCase()}">${setupChips(name,values)}</ul>
    </div>`;
  }
  function listControls(group) {
    const field=group.querySelector('input[type=hidden]'),name=field.name;
    return {name,field,values:setupValues(name,field.value),input:group.querySelector('[role=combobox]'),
      list:group.querySelector('[role=listbox]'),status:group.querySelector('[role=status]')};
  }
  function closeSetupList(group) {
    const {input,list}=listControls(group);
    input.setAttribute('aria-expanded','false');
    input.removeAttribute('aria-activedescendant');
    list.hidden=true;
    list.replaceChildren();
  }
  function showSetupList(group) {
    const {input,list,values,name,status,field}=listControls(group),raw=input.value.trim(),term=searchKey(raw);
    const used=new Set(values.map(v=>v.toLowerCase()));
    let matches=[],message='';
    if(name==='enabled') {
      matches=matchingCurrencies(raw).filter(c=>!used.has(c.code.toLowerCase())&&c.code!==group.dataset.primary)
        .map(c=>[c.code,'<b>'+c.code+'</b><span>'+safe(c.name)+'</span>']);
      if(!matches.length)message=used.has(term)||group.dataset.primary.toLowerCase()===term?
        'This currency is already enabled.':'No matching currency. Try a country, name or code.';
    } else {
      const choices=[...clean(field.dataset.original),...clean(settings()[name]),...setupLists[name].suggestions];
      for(const value of choices) {
        const key=value.toLowerCase();
        if(!used.has(key)&&searchKey(value).includes(term))matches.push([value,safe(value)]);
        used.add(key);
      }
      if(raw.includes(','))message='Add one name at a time without commas.';
      else if(values.some(v=>v.toLowerCase()===raw.toLowerCase()))message='Already selected.';
      else if(raw&&!used.has(raw.toLowerCase()))matches.push([raw,'Add “'+safe(raw)+'”']);
      else if(!matches.length)message='Type a name to add your own '+setupLists[name].item+'.';
    }
    list.innerHTML=matches.map(([value,label],i)=>`<div role="option" id="${input.id}-${i}"
      aria-selected="false" data-value="${safe(value)}">${label}</div>`).join('');
    list.hidden=!matches.length;
    list.scrollTop=0;
    input.setAttribute('aria-expanded',String(!!matches.length));
    input.removeAttribute('aria-activedescendant');
    status.textContent=message;
  }
  function updateSetupList(group,values,message) {
    const {name,field,input,status}=listControls(group);
    let stored=values.join(', ');
    if(name==='enabled'||stored.length>1000)stored=values.join(',');
    if(name!=='enabled'&&stored.length>1000) {
      status.textContent='This list can hold up to 1,000 characters. Shorten a name or remove an item.';
      return false;
    }
    if(name==='enabled'&&values.length>153) {
      status.textContent='You can add up to 153 other currencies.';
      return false;
    }
    // Preserve unchanged legacy formatting so a no-op does not create a settings audit event.
    const original=field.dataset.original;
    field.value=JSON.stringify(setupValues(name,original))===JSON.stringify(values)?original:stored;
    group.querySelector('ul').innerHTML=setupChips(name,values);
    input.value='';
    closeSetupList(group);
    status.textContent=message;
    field.dispatchEvent(new Event('change',{bubbles:true}));
    return true;
  }
  function addSetupChoice(group,choice) {
    const {name,input,list,values}=listControls(group);
    const query=input.value.trim();
    if(!choice) {
      input.focus();
      if(list.hidden)showSetupList(group);
      if(!query)return;
      const exact=Array.from(list.children).find(o=>o.dataset.value.toLowerCase()===query.toLowerCase());
      choice=exact||(name==='enabled'&&list.children.length===1?list.firstElementChild:null);
      if(!choice)return;
    }
    const value=choice.dataset.value;
    if(!value||value.includes(',')||values.some(v=>v.toLowerCase()===value.toLowerCase()))return;
    if(name==='enabled'&&(!currencies.has(value)||value===group.dataset.primary))return;
    input.focus();
    if(updateSetupList(group,[...values,value],value+' added.'))group.querySelector('ul').lastElementChild?.scrollIntoView({block:'nearest'});
  }
  function swapSetupCurrency(group,primary) {
    if(!currencies.has(primary)||primary===group.dataset.primary)return;
    const previous=group.dataset.primary,{values}=listControls(group);
    const extra=values.filter(v=>v!==primary);
    const keep=previous&&(data.w.business_setup_complete||values.includes(primary)||
      book().cashbook?.accounts?.some(a=>!a.archived&&a.currency===previous));
    if(keep&&!extra.includes(previous))extra.push(previous);
    group.dataset.primary=primary;
    updateSetupList(group,extra,keep?previous+' stays enabled.':'');
  }
  document.addEventListener('focusin',e=>{
    if(e.target.matches?.('[data-setup-list] [role=combobox]'))showSetupList(e.target.closest('[data-setup-list]'));
  });
  document.addEventListener('focusout',e=>{
    const group=e.target.closest?.('[data-setup-list]');
    if(group&&!group.contains(e.relatedTarget))closeSetupList(group);
  });
  document.addEventListener('pointerdown',e=>{
    if(e.target.closest?.('[data-setup-list] [role=option]'))e.preventDefault();
  });
  document.addEventListener('click',e=>{
    const group=e.target.closest?.('[data-setup-list]');
    if(!group)return;
    const {input,values,name,status}=listControls(group);
    const remove=e.target.closest('[data-list-remove]'),option=e.target.closest('[role=option]');
    if(remove) {
      const value=remove.dataset.listRemove;
      if(name==='enabled'&&book().cashbook?.accounts?.some(a=>!a.archived&&a.currency===value)) {
        status.textContent='An active account uses '+value+'. Archive that account before removing its currency.';
        return;
      }
      const index=values.indexOf(value);
      updateSetupList(group,values.filter(v=>v!==value),value+' removed.');
      const remaining=group.querySelectorAll('[data-list-remove]');
      (remaining[Math.min(index,remaining.length-1)]||group.querySelector('[data-list-add]')).focus();
    } else if(option||e.target.closest('[data-list-add]'))addSetupChoice(group,option);
    else if(e.target===input&&input.getAttribute('aria-expanded')==='false')showSetupList(group);
  });
  document.addEventListener('keydown',e=>{
    if(e.isComposing||!e.target.matches?.('[data-setup-list] [role=combobox]'))return;
    const input=e.target,group=input.closest('[data-setup-list]'),{list,status}=listControls(group);
    const current=list.querySelector('[aria-selected=true]');
    if(e.key==='Escape') {
      e.preventDefault();input.value='';status.textContent='';closeSetupList(group);
    } else if(e.key==='Enter') {
      e.preventDefault();addSetupChoice(group,current);
    } else if(e.key==='ArrowDown'||e.key==='ArrowUp') {
      e.preventDefault();
      if(list.hidden)showSetupList(group);
      const next=e.key==='ArrowDown'?current?.nextElementSibling||list.firstElementChild:current?.previousElementSibling||list.lastElementChild;
      if(!next)return;
      current?.setAttribute('aria-selected','false');
      next.setAttribute('aria-selected','true');
      input.setAttribute('aria-activedescendant',next.id);
      next.scrollIntoView({block:'nearest'});
    }
  });
  // A completed company edits live preferences. An older setup draft can contain
  // unapplied changes and an independent first record. Never use it as the form.
  const companyLabels={name:'Company name',timezone:'Time zone',year_start:'Financial year starts',
    period_start:'Reporting start day',currency:'Reporting currency',enabled:'Other currencies',
    categories:'Categories',tags:'Organisation tags'};
  const companyMonths=Array.from({length:12},(_,i)=>new Intl.DateTimeFormat('en-GB',
    {month:'long',timeZone:'UTC'}).format(new Date(Date.UTC(2024,i,1))));
  const companyEditors=new WeakMap(),companyReviews=new WeakMap();
  let companySequence=0;
  function companyOwner(){
    return data?.w.kind==='Business'&&data.userId===session?.user?.id&&owner()&&data.role==='Owner'&&
      data.w.business_setup_complete===true&&!!data.businessBook&&!readOnly();
  }
  function companySnapshot(){
    const w=data.w,s=book().setup;
    return {name:w.name,currency:w.currency,additional_currencies:w.additional_currencies||[],
      business_preferences:settings(),draft:s?.draft||{},draft_version:s?.draft_version||null};
  }
  function companyText(key,value){
    if(key==='year_start')return companyMonths[Number(value)-1]||String(value);
    if(['categories','tags','enabled'].includes(key)){
      const items=clean(value);
      return items.length?items.length+' · '+items.join(', '):'No selections';
    }
    return String(value||'None');
  }
  function oldCompanyValue(expected,key,current){
    const d=expected.draft;
    if(!Object.hasOwn(d,key)||d[key]==null)return '';
    if(key==='enabled'&&clean(d[key]).sort().join()===clean(current).sort().join())return '';
    const before=companyText(key,d[key]);
    return before===companyText(key,current)?'':before;
  }
  function companyEditor(){
    const expected=JSON.parse(JSON.stringify(companySnapshot())),p=expected.business_preferences,d=expected.draft;
    const live={name:expected.name,currency:expected.currency,enabled:expected.additional_currencies.join(','),
      timezone:p.timezone||'UTC',year_start:String(p.year_start||1),period_start:String(p.period_start||1),
      categories:p.categories??'',tags:p.tags??''};
    const id=String(++companySequence);
    companyEditors.set(data,{expected,live,id});
    const earlier=Object.entries(companyLabels).map(([key,label])=>{
      const value=oldCompanyValue(expected,key,live[key]);
      return value?'<li><strong>'+safe(label)+'</strong> · '+safe(value)+'</li>':'';
    }).join('');
    const info=earlier?'<details class="biz-previous"><summary>Earlier setup edits</summary>'+
      '<p>The fields below show live settings. Enter any earlier changes you still want to apply. Saving a field replaces its earlier edit.</p><ul>'+earlier+'</ul></details>':'';
    const first=d.draft_title?.trim()?'<p class="biz-company-note">Saved first record · <strong>'+safe(d.draft_title)+'</strong> · '+
      safe(d.draft_currency||live.currency)+' '+safe(d.draft_amount||'')+
      '. Open it from '+link('Overview','Overview')+'. Saving settings leaves the record unposted.</p>':'';
    const financial='<label>Financial year starts<select name="year_start" required>'+companyMonths.map((m,i)=>
      '<option value="'+(i+1)+'"'+(i+1===Number(live.year_start)?' selected':'')+'>'+m+'</option>').join('')+'</select></label>';
    const profile=group('Company','Name and time zone',
      fieldValue('Company name','name',live.name,'text','minlength="2" maxlength="120"')+
      setupZonePicker(validSetupZone(live.timezone)?live.timezone:''));
    const reporting=group('Reporting','Financial periods',financial+
      fieldValue('Reporting period start day','period_start',live.period_start,'number','min="1" max="28" step="1" inputmode="numeric"')+
      '<p class="biz-meta">Choose day 1 to 28. Saved budget periods keep their dates.</p>');
    const money=group('Currencies','Company currencies','<div class="biz-company-pair"><div>'+
      currencyPicker('Reporting currency','currency',live.currency)+
      '<p class="biz-meta">Existing transactions keep their original amounts and currencies.</p></div>'+
      setupList('enabled',live.enabled,live.currency)+'</div>'+first);
    const lists=group('Income and expenses','Categories',setupList('categories',live.categories))+
      group('Projects and departments','Organisation tags',setupList('tags',live.tags));
    return panelHeading('Company details',live.name,'Edit the fields you need, then review your changes before saving.')+info+
      form('biz-company',hidden('editor_id',id)+'<div class="biz-company-grid">'+profile+reporting+
        '<div class="biz-company-wide">'+money+'</div>'+lists+'</div>','Review changes');
  }
  function companyChanges(values,editor){
    const current=editor.live,changes={};
    const next={...values,name:values.name.trim()};
    if(next.name.length<2||next.name.length>120)throw Error('Enter a company name of 2 to 120 characters.');
    if(!validSetupZone(next.timezone))throw Error('Choose a time zone from the list.');
    for(const [key,max] of [['year_start',12],['period_start',28]]) {
      const n=Number(next[key]);
      if(!Number.isInteger(n)||n<1||n>max)throw Error(companyLabels[key]+' must be between 1 and '+max+'.');
      next[key]=String(n);
    }
    for(const key of ['name','timezone','year_start','period_start','categories','tags']){
      if(next[key]===current[key])continue;
      if(key==='categories'||key==='tags'){
        const names=clean(next[key]);
        if(next[key].length>1000||names.length!==new Set(names.map(x=>x.toLowerCase())).size)
          throw Error('Check the length and remove duplicates in '+companyLabels[key].toLowerCase()+'.');
        if(companyText(key,next[key])===companyText(key,current[key]))continue;
      }
      changes[key]=next[key];
    }
    const extra=setupValues('enabled',next.enabled,next.currency);
    if(next.currency!==current.currency||[...extra].sort().join()!==clean(current.enabled).sort().join()){
      const enabled=[next.currency,...extra],draft=editor.expected.draft;
      if(enabled.some(code=>!currencies.has(code)))throw Error('Select valid currencies from the list.');
      const blocked=book().cashbook?.accounts?.filter(a=>!a.archived&&!enabled.includes(a.currency))||[];
      if(blocked.length)throw Error('Keep the currency enabled for each active account. Check '+
        blocked.map(a=>a.name+' ('+a.currency+')').join(', ')+'.');
      if(draft.draft_title?.trim()){
        if(!draft.draft_currency&&current.currency!==next.currency)throw Error('Review the first record in Overview before changing the reporting currency. The draft has no saved currency.');
        if([current.currency,...clean(current.enabled)].includes(draft.draft_currency)&&!enabled.includes(draft.draft_currency))
          throw Error('Keep '+draft.draft_currency+' enabled for the first record saved in Overview.');
      }
      changes.currency=next.currency;
      changes.enabled=extra.join(',');
    }
    if(!Object.keys(changes).length)throw Error('No company settings have changed.');
    return changes;
  }
  function reviewCompany(_,values,f){
    const editor=companyEditors.get(data);
    if(!companyOwner()||!editor||editor.id!==values.editor_id||!f.isConnected||dlg.open)
      throw Error('Reopen Company details as the current owner.');
    const pending=Array.from(f.querySelectorAll('[data-setup-list] [role=combobox]')).find(el=>el.value.trim());
    if(pending){pending.focus();throw Error('Select an item, press + to add it or clear the search before reviewing.');}
    const changes=companyChanges(values,editor);
    const rows=Object.keys(changes).map(key=>{
      const old=companyText(key,editor.live[key]),next=companyText(key,changes[key]);
      const prior=oldCompanyValue(editor.expected,key,editor.live[key]);
      if(old===next&&!prior&&!!changes[key]===!!editor.live[key])return '';
      return '<section class="biz-company-change"><h3>'+safe(companyLabels[key])+'</h3><div>'+
        '<div><small>Current</small><strong>'+safe(old)+'</strong></div>'+
        '<div><small>Proposed</small><strong>'+safe(next)+'</strong></div></div>'+
        (prior?'<p class="biz-meta">Replaces earlier setup edit · '+safe(prior)+'</p>':'')+'</section>';
    }).join('');
    const notes=[];
    if(changes.timezone)notes.push('The new time zone applies to company dates and local reminder times.');
    if(changes.year_start||changes.period_start)notes.push('Saved budget periods keep their dates. The next budget continues from the previous period.');
    if(changes.currency){
      notes.push('Existing amounts and account currencies stay unchanged.');
      const draft=editor.expected.draft;
      if(draft.draft_title?.trim())notes.push('Saved first record · '+draft.draft_title+' · '+(draft.draft_currency||editor.live.currency)+
        (draft.draft_currency&&![changes.currency,...clean(changes.enabled)].includes(draft.draft_currency)?' remains disabled.':' will be enabled.'));
    }
    if('categories' in changes||'tags' in changes)notes.push('Existing entries keep their saved categories and tags.');
    layoutDialog(editor.live.name,'Review company changes',form('biz-company-confirm',
      '<div class="biz-company-review">'+rows+'</div>'+notes.map(s=>'<p class="biz-meta">'+safe(s)+'</p>').join('')+
      '<button type="button" data-close>Back to editing</button>'+
      '<button type="button" data-biz="company-reload" hidden>Reload latest settings</button>','Save company changes'));
    const target=dlg.querySelector('form[data-form="biz-company-confirm"]');
    companyReviews.set(target,{scope:data,editor,changes,source:f});
    return {keepDraft:true};
  }
  async function applyCompany(_,v,f){
    const review=companyReviews.get(f);
    if(!review||review.busy||review.stale||!companyOwner()||data!==review.scope||!f.isConnected||!dlg.open||
      companyEditors.get(data)!==review.editor||!review.source.isConnected)
      throw Error('Close this review and reopen Company details.');
    const {scope,editor,source,changes}=review;
    const latest=companyChanges(Object.fromEntries(new FormData(source)),editor);
    if(JSON.stringify(latest)!==JSON.stringify(changes))throw Error('Your edits changed. Go back and review them again.');
    review.busy=true;
    try{
      await rpc('save_company_settings',{p_workspace:scope.w.id,p_expected:editor.expected,p_values:changes});
      companyReviews.delete(f);
      if(data!==scope||!f.isConnected||!dlg.open||scope.userId!==session?.user?.id)return;
      companyEditors.delete(scope);
      dlg.close();
      notify('Company changes saved.');
      await workspace();
    }catch(error){
      if(error.code==='MB409'){
        review.stale=true;
        f.querySelector('[data-biz="company-reload"]').hidden=false;
        f.querySelector('[type=submit]').hidden=true;
      }
      throw error;
    }finally{review.busy=false;}
  }
  function setupView() {
    const b=book(),draft=b.setup?.draft||{},w=data.w;
    const preferred=draft.timezone??settings().timezone??Intl.DateTimeFormat().resolvedOptions().timeZone??'UTC';
    const zone=validSetupZone(preferred)?preferred:'';
    const step=!zone?1:Math.min(4,Math.max(1,Number(b.setup?.step || 1)));
    const primary=currencies.has(draft.currency)?draft.currency:w.currency;
    const extras=draft.enabled??(w.additional_currencies||[]).join(',');
    const enabledChoices=[primary,...setupValues('enabled',extras,primary).filter(code=>currencies.has(code))];
    const missingDraftCurrency=draft.draft_title?.trim()&&!enabledChoices.includes(draft.draft_currency);
    const amountStep=currencyStep(enabledChoices.includes(draft.draft_currency)?draft.draft_currency:primary);
    const setupToday=new Intl.DateTimeFormat('en-CA',{timeZone:zone||'UTC'}).format(new Date());
    const stageNames=['Company details','Categories','Organisation tags','First record'];
    let content='';
    if(step===1)content=fieldValue('Company name','name',draft.name||w.name,'text','minlength="2" maxlength="120"')+
      currencyPicker('Reporting currency','currency',primary)+
      setupList('enabled',extras,primary)+
      setupZonePicker(zone)+
      `<div class="biz-fields-pair">${fieldValue('Financial year starting month','year_start',draft.year_start||settings().year_start||1,'number','min="1" max="12"')}${fieldValue('Reporting period start day','period_start',draft.period_start||settings().period_start||1,'number','min="1" max="28"')}</div>
      <p class="biz-meta">Changing the start day affects new budgets. Saved periods keep their dates. The next budget continues from the previous period.</p>`;
    if(step===2)content=setupList('categories',draft.categories??settings().categories??initialCategories);
    if(step===3)content=setupList('tags',draft.tags??settings().tags??'');
    if(step===4)content='<div class="biz-meta" data-setup-review>'+
      '<p><strong>Categories</strong> · '+safe(clean(draft.categories??settings().categories).join(', ')||'None')+'</p>'+
      '<p><strong>Organisation tags</strong> · '+safe(clean(draft.tags??settings().tags).join(', ')||'None')+'</p></div>'+
      '<p>Save an optional first record as a draft. You can complete it from your overview.</p>'+
      choices('Record type','draft_type',['Income received','Company expense','Supplier bill'],draft.draft_type)+
      fieldValue('Description','draft_title',draft.draft_title,'text','maxlength="160"',false)+
      fieldValue('Amount','draft_amount',draft.draft_amount,'number',`min="${amountStep}" step="${amountStep}" inputmode="decimal"`,false)+
      choices('Currency','draft_currency',enabledChoices,draft.draft_currency,missingDraftCurrency?'Choose a currency':'')+
      (missingDraftCurrency?'<p class="biz-meta">'+(draft.draft_currency?'The draft used '+safe(draft.draft_currency)+'. Enable it again or choose a currency':'Choose the draft currency')+' and check the amount.</p>':'')+
      fieldValue('Record or due date','draft_date',draft.draft_date||setupToday,'date',
        `data-today="${setupToday}"`+(draft.draft_type==='Supplier bill'?'':` max="${setupToday}"`),false);
    const nav=`<ol class="biz-steps">${stageNames.map((s,i)=>`<li ${i+1===step?'aria-current="step"':''}><span>${i+1}</span> ${safe(s)}</li>`).join('')}</ol>`;
    const picker=`<div class="biz-step-actions">${step>1?button('Back','setup-back'):''}${step>1&&step<4?button('Keep previous list','setup-skip'):''}${button('Save draft','setup-save')}</div>`;
    return panelHeading('Company setup',w.business_setup_complete?'Company settings':'Make this workspace yours','')+
      nav+group(`Step ${step} of 4`,stageNames[step-1],form('biz-setup',hidden('step',step)+
        (step===4?hidden('draft_version',b.setup?.draft_version||''):'')+content+picker,step===4?'Finish setup':'Save and continue'));
  }
  function render(tab) {
    let html='',notice='';
    if(data.w.suspended || data.businessBook===null || !data.w.paid_through) {
      html=group('Business workspace',data.w.suspended?'Workspace suspended':'Records unavailable',
        empty(data.w.suspended?'Company operations are suspended. Contact support for assistance.':'Refresh the workspace to check your access.'));
      return `<div class="biz-screen">${html}</div>`;
    }
    if(readOnly()) {
      notice=group('Subscription expired','Read-only access',
        `<p>You can still view your permitted records. ${owner()?'Renew to resume editing.':'The workspace owner can renew to resume editing.'}</p>`,
        owner()?button('Renew Business workspace','renew','','biz-primary'):'');
      if(data.w.business_setup_complete===false || tab==='Settings')return `<div class="biz-screen">${notice}</div>`;
    }
    if(!data.w.business_setup_complete && data.w.business_setup_complete!==undefined) {
      html=owner()?setupView():group('Company setup','Workspace setup in progress',empty('The owner is completing the initial company setup.'));
    } else if(tab==='Settings') {
      html=companyOwner()?companyEditor():group('Company settings','Company configuration',empty('The workspace owner manages company settings.'));
    } else {
      const m=snapshot();
      switch(tab) {
        case 'Overview': html=overview(m);break;
        case 'Accounts':html=finance() && book().cashbook && typeof accountsView==='function'?accountsView():
          group('Company accounts','Accounts unavailable',empty('This view requires company finance access and account tracking support.'));break;
        case 'Activity & Transactions':html=panelHeading('Company activity',tab,'',operationOptions().length?button('+ Add','add','','biz-primary'):'')+group('Activity register','Transactions',listScreen(tab,m.activity));break;
        case 'Bills & Recurring':html=panelHeading('Company payables',tab,'')+billsView(m);break;
        case 'Requests & Approvals':html=requestScreen(m,tab);break;
        case 'Budgets':html=panelHeading('Company planning',tab,'')+budgetView(m);break;
        case 'Audit History':html=auditView();break;
        case 'Reports':html=panelHeading('Company finance',tab,'')+reportView(m);break;
      }
    }
    return `<div class="biz-screen">${notice}${html}</div>`;
  }
  async function refresh(message,scope,financial=false) {
    if(data!==scope)return;
    if(dlg.open)dlg.close();
    await workspace(financial?{savedScope:scope,change:'book'}:undefined);if(message)notify(message);
  }
  async function saveSetup(currentForm,mode) {
    requireWritable();
    const scope=data,values=Object.fromEntries(new FormData(currentForm)),step=Number(values.step);delete values.step;
    if(!owner())throw Error('Only the workspace owner can change company settings.');
    if(step===1) {
      if(!validSetupZone(values.timezone))throw Error('Choose a time zone from the list.');
      const extra=setupValues('enabled',values.enabled,values.currency);
      if(!currencies.has(values.currency))throw Error('Choose a reporting currency from the list.');
      const unknown=extra.find(code=>!currencies.has(code));
      if(unknown)throw Error('Remove the unsupported currency '+unknown+' and choose a currency from the list.');
      if(extra.length>153)throw Error('You can add up to 153 other currencies.');
      if(book().cashbook?.accounts?.some(a=>!a.archived&&a.currency!==values.currency&&!extra.includes(a.currency)))
        throw Error('Keep the currency of each active account enabled.');
      values.enabled=extra.join(',');
    }
    const pending=currentForm.querySelector('[data-setup-list] [role=combobox]');
    if(pending?.value.trim()&&mode!=='skip'&&mode!=='back') {
      pending.focus();
      throw Error('Select an item or press + to add it. Clear the search to continue without adding it.');
    }
    if(step===4&&values.draft_title?.trim()&&!values.draft_currency) {
      if(mode==='back')values.draft_currency=book().setup?.draft?.draft_currency;
      else throw Error('Select a currency and check the draft amount.');
    }
    const next=mode==='back'?Math.max(1,step-1):mode==='save'?step:Math.min(4,step+1);
    const finish=step===4&&mode==='next';
    if(step===4&&mode!=='back'&&(values.draft_title?.trim()||values.draft_amount)) {
      const {draft_amount:amount,draft_date:date,draft_currency:code,draft_type:type}=values;
      if(finish&&values.draft_title?.trim()&&(!amount||!date))throw Error('Enter the draft amount and date, or clear its description.');
      if(!currencies.has(code))throw Error('Choose a valid draft currency.');
      if(amount) {
        const units=minorUnits(amount,code);
        if(units<=0n)throw Error('Enter a positive draft amount.');
        if(units>=minorUnits('100000000000000',code))throw Error('Enter a draft amount below 100,000,000,000,000.');
      }
      if(date) {
        if(!/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(Date.parse(date))||plusDays(date,0)!==date)
          throw Error('Choose a valid date with a four-digit year.');
        const timeZone=book().setup?.draft?.timezone||settings().timezone||'UTC';
        if(type!=='Supplier bill'&&date>new Intl.DateTimeFormat('en-CA',{timeZone}).format(new Date()))
          throw Error('Income and expenses cannot be dated in the future.');
      }
    }
    const field=step===2?'categories':'tags';
    const prior=book().setup?.draft?.[field]??settings()[field];
    if(mode==='skip') {
      const original=prior??(step===2?initialCategories:'');
      if((values[field]!==original||pending?.value.trim())&&!confirm('Discard your changes to '+(step===2?'categories':'organisation tags')+' and continue with the previous list?'))
        return false;
    }
    const skipped=prior==null?{}:{[field]:prior};
    await rpc('save_business_setup',{p_workspace:scope.w.id,p_step:next,p_values:mode==='skip'?skipped:values,p_finish:finish});
    await refresh(finish?'Company setup saved.':mode==='save'?'Setup draft saved.':'',scope);
    if(finish&&data?.w.id===scope.w.id && new URLSearchParams(location.search).get('tab')!=='Overview')await switchToWorkspaceScreen(scope.w.id,'Overview');
  }
  // Only finance roles receive account data. Keep selection local to the signed-in workspace.
  let pickedAccount={};
  const accountKey=()=>session.user.id+'/'+data.w.id;
  const accountStatus=(checks,id)=>checks.filter(c=>c.account_id===id)
    .sort((a,b)=>b.as_of.localeCompare(a.as_of)||b.created_at.localeCompare(a.created_at));
  const accountTotal=(units,cc)=>money(decimalAmount(units,cc),cc);
  const accountMarkup=(units,cc)=>safe(accountTotal(units,cc));
  const accountPill=(label,tone='neutral')=>`<span class="biz-badge" data-tone="${tone}">${safe(label)}</span>`;
  function accountTotals(accounts) {
    const totals=new Map();
    for(const a of accounts)if(!a.archived)totals.set(a.currency,(totals.get(a.currency)||0n)+minorUnits(a.balance,a.currency));
    if(!totals.size)return empty('There are no active accounts.');
    return `<div class="biz-account-totals">${Array.from(totals,([cc,v])=>
      `<div><small>${safe(cc)} balance</small><strong>${accountMarkup(v,cc)}</strong></div>`).join('')}</div>`;
  }
  // A private, resumable opening plan. No balances or linked entries exist
  // until the Owner confirms the specific draft version shown in the review.
  const sourceKey=r=>r.kind+'/'+r.source_id;
  function openingSources(date) {
    const b=book(),bills=new Map(b.bills.map(row=>[row.id,row]));
    const claims=new Map(b.requests.filter(r=>r.record_type==='Employee claim'&&r.bill_id).map(r=>[r.bill_id,r]));
    const rows=[];
    for(const i of b.income)if(!i.voided_at&&i.value_date>=date)rows.push({
      kind:'income',source_id:i.id,date:i.value_date,currency:i.currency,amount:i.amount,
      title:i.title,party:i.party,method:i.source,reference:i.reference
    });
    for(const p of b.payments)if(!p.voided_at&&p.paid_date>=date) {
      const bill=bills.get(p.bill_id),employee=claimIdentity(claims.get(p.bill_id)).party;
      if(bill)rows.push({kind:'payment',source_id:p.id,date:p.paid_date,currency:bill.currency,amount:p.amount,
        title:bill.name,party:employee?'Claimant · '+employee:bill.supplier||(p.recorder_name?'Recorded by '+p.recorder_name:''),
        method:p.method,reference:p.reference});
    }
    return rows.sort((x,y)=>x.date.localeCompare(y.date)||sourceKey(x).localeCompare(sourceKey(y)));
  }
  function openingReview(plan) {
    const rows=openingSources(plan.date),links=new Map(plan.assignments.map(r=>[sourceKey(r),r]));
    const accounts=new Map(),totals=new Map(),issues=[];
    for(const a of plan.accounts) {
      const verified=a.verified===true&&String(a.opening??'')!==''&&!!a.reference?.trim();
      const balance=verified?minorUnits(a.opening,a.currency):null;
      if(!enabled().includes(a.currency))issues.push('Enable '+a.currency+' in Settings or change the currency for '+a.name+'.');
      if(!verified)issues.push('Verify the opening balance and reference for '+a.name+'.');
      accounts.set(a.id,{...a,verified,balance,days:new Map()});
      const t=totals.get(a.currency)||{opening:0n,income:0n,payment:0n,unknown:false};
      if(verified)t.opening+=balance;else t.unknown=true;
      totals.set(a.currency,t);
    }
    const assignments=[];
    for(const r of rows) {
      const link=links.get(sourceKey(r)),a=accounts.get(link?.account);
      const units=minorUnits(r.amount,r.currency);
      if(a&&a.currency===r.currency&&link.currency===r.currency&&link.date===r.date&&minorUnits(link.amount,r.currency)===units) {
        r.account=a.id;
        assignments.push(link);
        a.days.set(r.date,(a.days.get(r.date)||0n)+(r.kind==='payment'?-units:units));
        totals.get(a.currency)[r.kind]+=units;
      }
    }
    for(const a of accounts.values())if(a.verified) {
      for(const [date,change] of a.days) {
        a.balance+=change;
        if(a.balance<0n&&!a.short) {
          a.short=date;
          issues.push(a.name+' falls below zero on '+labelDate(date)+'. Check the opening and assignments.');
        }
      }
    }
    const missing=rows.length-assignments.length,stale=assignments.length!==plan.assignments.length;
    if(!accounts.size)issues.push('Add an account before starting tracking.');
    if(missing)issues.push('Choose an account for every receipt and payment.');
    if(stale)issues.push('The transaction list changed. Save the assignments again to update the draft.');
    return {accounts,totals,rows,assignments,missing,stale,issues};
  }
  function openingTotals(review) {
    return '<div class="biz-opening-totals">'+Array.from(review.totals,([cc,t])=>{
      const value=n=>t.unknown?'Incomplete':accountMarkup(n,cc);
      return `<article><div><small>Opening</small><strong>${value(t.opening)}</strong></div>
        <div><small>Assigned receipts</small><strong>${accountMarkup(t.income,cc)}</strong></div>
        <div><small>Assigned payments</small><strong>${accountMarkup(t.payment,cc)}</strong></div>
        <div><small>Projected balance</small><strong>${review.missing||review.stale?'Pending':value(t.opening+t.income-t.payment)}</strong></div></article>`;
    }).join('')+'</div>';
  }
  function openingView(plan) {
    const review=openingReview(plan),count=review.rows.length;
    const cards=Array.from(review.accounts.values(),a=>`<article>
      <div class="biz-meta">${displayText([a.kind,a.department].filter(Boolean).join(' · '))}</div>
      <h3>${displayText(a.name)}</h3>
      <div>${accountPill(a.verified?'Verified':'Not set up',a.verified?'green':'neutral')}
        <p>Opening · ${String(a.opening??'')===''?'Unknown':safe(money(a.opening,a.currency))}</p>
        <small>${displayText(a.reference||'No reference')}</small></div>
      <strong>After assignments · ${a.verified?accountMarkup(a.balance,a.currency):'Pending'}</strong>
      <div class="biz-dialog-actions">${button('Edit','acct-edit',a.id)}${button('Remove','acct-remove',a.id)}</div></article>`).join('');
    const progress=review.assignments.length+' of '+count+' assigned';
    const intro=group('1 · Opening balances','Start of '+labelDate(plan.date),
      '<p class="biz-meta">Use balances before any activity on this date. Earlier transactions stay in history. Your draft is saved and tracking is off.</p>'+
      (cards?'<div class="biz-account-cards biz-opening-cards">'+cards+'</div>':''),
      button('Change date','acct-date'));
    const links=group('2 · Existing receipts and payments',count?progress:'No transactions to assign',
      '<p class="biz-meta">Only actual receipts and payments from the start date count. Unpaid bills stay due.</p>'+
      (count||review.stale?button('Review assignments','acct-assign','','biz-primary'):''));
    const alert=review.issues.length?'<ul class="biz-opening-issues">'+review.issues.map(msg=>'<li>'+safe(msg)+'</li>').join('')+'</ul>':'';
    return intro+links+group('3 · Review by currency','Confirm opening balances',
      openingTotals(review)+alert+'<div class="biz-dialog-actions">'+
      (review.issues.length?'':button('Review and activate','acct-activate','','biz-primary'))+
      button('Discard draft','acct-discard')+'</div>');
  }
  function accountIdentityFields(accounts,a={}) {
    const kinds=Array.from(new Set(accounts.map(v=>v.kind)));
    const options=kinds.map(k=>`<option value="${safe(k)}"></option>`).join('');
    return fieldValue('Account name','name',a.name||'','text','maxlength="80"')+
      fieldValue('Account type','kind',a.kind||'','text','maxlength="60" list="biz-types" placeholder="Enter your own type"')+
      `<datalist id="biz-types">${options}</datalist><small>Choose your own label${kinds.length?' or reuse a previous one':''}. Never enter banking credentials.</small>`+
      fieldValue('Department (optional)','department',a.department||'','text','maxlength="80"',false);
  }
  function openingDialog(op,val) {
    const plan=book().cashbook.opening_draft;
    if(!owner()||(!plan&&op!=='acct-create'))return;
    const item=plan?.accounts.find(a=>a.id===val),date=plan?.date||operatingDay();
    const start=fieldValue('Company start date','date',date,'date',`max="${operatingDay()}"`);
    const check=(name,label)=>`<label class="biz-check"><input type="checkbox" name="${name}" value="yes" required>${label}</label>`;
    const open=(title,body,submit,id='')=>layoutDialog('Opening balances',title,form('biz-opening',
      hidden('workspace',data.w.id)+hidden('key',crypto.randomUUID())+hidden('operation',op)+
      hidden('version',plan?.version||'')+hidden('item',id)+body,submit));
    if(op==='acct-create'||(op==='acct-edit'&&item)) {
      const cc=item?.currency||data.w.currency;
      const currencies=[...new Set([...enabled(),cc])];
      open(item?'Edit opening account':'Add account',
        (plan?'<div>Start of '+safe(labelDate(date))+' · All accounts</div>':start)+
        accountIdentityFields(plan?.accounts||[],item)+
        '<div class="biz-fields-pair">'+choices('Currency','currency',currencies,cc)+
        fieldValue('Opening balance','opening',item?.opening??'','number',`data-money="${safe(cc)}" min="0" step="${currencyStep(cc)}" inputmode="decimal"`,false)+'</div>'+
        '<small>Enter the start-of-day amount. Enter 0 for a verified zero or leave blank if unknown.</small>'+
        fieldValue('Statement or count reference','reference',item?.reference||'','text','maxlength="160"',false)+
        '<label class="biz-check"><input type="checkbox" name="verified" value="yes" '+(item?.verified?'checked':'')+'>I verified this opening balance against the reference.</label>'+
        '<small>You can return to this draft before activating tracking. Changing currency clears this account’s assignments.</small>',
        'Save draft',item?.id||crypto.randomUUID());
    }
    if(op==='acct-date')open('Change start date',start+
      '<p>Changing this date clears assignments and marks all openings for verification. Review the balances for the new date.</p>','Save date');
    if(op==='acct-remove'&&item)open('Remove draft account',check('confirmed','Remove '+safe(item.name)+' and clear its draft assignments.'),'Remove account',item.id);
    if(op==='acct-discard')open('Discard opening draft',check('confirmed','Remove the draft accounts and assignments. Existing receipts and payments will stay in history.'),'Discard draft');
    if(op==='acct-assign') {
      const {rows}=openingReview(plan);
      open('Assign transactions','<small>Match each record to the account that received or paid it. You can save a partial list.</small>'+
        rows.map(r=>{
          const eligible=plan.accounts.filter(a=>a.currency===r.currency);
          const title=[r.title,r.party,r.method,r.reference].filter(Boolean).join(' · ');
          return `<label class="biz-opening-link">${safe(labelDate(r.date))} · ${r.kind==='income'?'Received':'Paid'} ${safe(money(r.amount,r.currency))}
            <small>${displayText(title)}</small><select name="${safe(sourceKey(r))}"><option value="">${eligible.length?'Choose account':'Add a '+safe(r.currency)+' account first'}</option>
            ${eligible.map(a=>`<option value="${safe(a.id)}"${r.account===a.id?' selected':''}>${safe(a.name)}</option>`).join('')}</select></label>`;
        }).join('')+(rows.length?'':'<p>Save to clear outdated assignments.</p>'),'Save assignments');
    }
    if(op==='acct-activate') {
      const review=openingReview(plan);
      if(review.issues.length)return;
      open('Start account tracking','<p>Start of '+safe(labelDate(date))+' · '+review.rows.length+' assigned transactions</p>'+
        Array.from(review.accounts.values(),a=>`<div class="biz-opening-link"><b>${displayText(a.name)}</b>
          <small>Opening ${safe(money(a.opening,a.currency))} · Projected ${accountMarkup(a.balance,a.currency)}</small></div>`).join('')+
        openingTotals(review)+
        '<small>Existing records will be linked once. The start date becomes permanent and future receipts and payments will need an account.</small>'+
        check('confirmed','I reviewed every opening balance and transaction assignment.'),'Activate tracking');
    }
  }
  async function saveOpening(_,v) {
    requireWritable();
    const scope=data,cash=book().cashbook,plan=cash?.opening_draft;
    if(!owner()||v.workspace!==scope.w.id||!cash||cash.accounts.length||v.version!==(plan?.version||''))
      throw Error('Reopen the latest draft in the correct workspace.');
    const op=v.operation,version=plan?.version||null;
    let action='save',values={version},accounts=plan?.accounts||[],date=plan?.date||v.date;
    let assignments=plan?openingReview(plan).assignments:[];
    if(op==='acct-create'||op==='acct-edit') {
      const a={id:v.item,name:v.name.trim(),kind:v.kind.trim(),currency:v.currency,department:v.department.trim(),
        reference:v.reference.trim(),opening:v.opening,verified:v.verified==='yes'};
      if(a.verified&&(!a.opening||!a.reference))throw Error('Enter the verified opening amount and its reference, or leave verification unchecked.');
      if(!a.name||!a.kind)throw Error('Enter an account name and type.');
      if(a.opening) {
        if(minorUnits(a.opening,a.currency)<0n)throw Error('Enter a non-negative opening balance.');
        a.opening=decimalAmount(minorUnits(a.opening,a.currency),a.currency);
      }
      if(op==='acct-edit') {
        if(accounts.find(item=>item.id===a.id)?.currency!==a.currency)assignments=assignments.filter(l=>l.account!==a.id);
        accounts=accounts.map(item=>item.id===a.id?a:item);
      } else accounts=[...accounts,a];
    } else if(op==='acct-date') {
      if(date!==v.date) {
        date=v.date;assignments=[];
        accounts=accounts.map(a=>({...a,verified:false}));
      }
    } else if(op==='acct-remove'&&v.confirmed) {
      accounts=accounts.filter(a=>a.id!==v.item);
      assignments=assignments.filter(link=>link.account!==v.item);
    } else if(op==='acct-assign') {
      assignments=openingSources(date).filter(r=>v[sourceKey(r)]).map(r=>({
        kind:r.kind,source_id:r.source_id,date:r.date,currency:r.currency,amount:r.amount,account:v[sourceKey(r)]
      }));
    } else if(op==='acct-activate'&&v.confirmed==='yes'&&!openingReview(plan).issues.length) {
      action='activate';values.confirmed=true;
    } else if(op==='acct-discard'&&v.confirmed==='yes')action='discard';
    else throw Error('Review this change before continuing.');
    if(action==='save')values={version,date,accounts,assignments};
    await rpc('business_opening_action',{p_workspace:v.workspace,p_id:v.key,p_action:action,p_values:values});
    await refresh(action==='activate'?'Account tracking started.':action==='discard'?'Opening draft discarded.':'Opening draft saved.',scope);
  }
  const carriedItems=check=>(check?.items||[]).filter(item=>!item.cleared);
  const checkDifference=(c,cc)=>minorUnits(c.actual,cc)-minorUnits(c.expected,cc);
  const checkVersion=checks=>[...checks].sort((x,y)=>(y.created_at||'').localeCompare(x.created_at||'')||
    y.id.localeCompare(x.id))[0]?.id||null;
  function checkState(cash,a) {
    const checks=accountStatus(cash.checks,a.id),closed=checks.find(c=>c.status==='closed');
    const unsigned=cash.entries.filter(e=>e.account_id===a.id&&!e.reversed_at&&(!closed||e.value_date>closed.as_of)).length;
    const active=new Map();
    for(const c of checks)if(c.as_of>(closed?.as_of||'')&&!active.has(c.as_of))active.set(c.as_of,c);
    const changes=[...active.values()],outstanding=carriedItems(closed);
    const issues=changes.filter(c=>c.status==='draft'&&checkDifference(c,a.currency)!==0n);
    const texts=issues.map(c=>{
      const diff=checkDifference(c,a.currency);
      return (diff<0n?'Short by ':'Over by ')+accountTotal(diff<0n?-diff:diff,a.currency)+' · '+labelDate(c.as_of);
    });
    if(changes.some(c=>c.status==='reopened'))texts.push('Reopened for review');
    if(outstanding.length)texts.push(outstanding.length+' carried forward');
    if(unsigned)texts.push(unsigned+(unsigned===1?' entry':' entries')+' awaiting sign-off');
    if(!texts.length)texts.push(changes.length?'Awaiting sign-off':closed?'Reconciled':'Unchecked');
    return {checks,closed,outstanding,changes,issues,texts,unsigned};
  }
  const canArchive=(a,state)=>!a.archived&&minorUnits(a.balance,a.currency)===0n&&
    !state.changes.length&&!state.outstanding.length&&!state.unsigned;
  function canReverseEntry(cash,e) {
    if(readOnly()||e.reversed_at||correctionBlock(cash,e.account_id,e.value_date))return false;
    if(e.kind==='transfer'&&e.transfer_id&&String(e.amount).startsWith('-')) {
      const other=cash.entries.find(t=>t.transfer_id===e.transfer_id&&t.kind==='transfer'&&t.account_id!==e.account_id);
      return !!other&&!other.reversed_at&&!correctionBlock(cash,other.account_id,other.value_date);
    }
    return (owner()&&Object.hasOwn(fundLabels,e.kind))||retainedFee(cash,e);
  }
  function accountOverview(m) {
    const cash=book().cashbook;
    if(!finance()||!cash)return '';
    const draft=owner()&&cash.opening_draft;
    const accounts=cash.accounts.filter(a=>!a.archived);
    const balances=new Map();
    function currency(cc) {
      if(!balances.has(cc))balances.set(cc,{cc,cash:0n,owed:0n,accounts:[],rows:[]});
      return balances.get(cc);
    }
    for(const a of accounts) {
      const line=currency(a.currency);
      line.cash+=minorUnits(a.balance,a.currency);line.accounts.push(a);
    }
    for(const row of m.liabilities) {
      const line=currency(row.currency);
      line.owed+=minorUnits(row.amount,row.currency);line.rows.push(row);
    }
    const amounts=[...balances.values()].map(line=>{
      const {cc,accounts,rows}=line,remaining=line.cash-line.owed;
      const entries=accounts.map(a=>`<div class="biz-row"><div><b>${displayText(a.name)}</b>
        <div class="biz-meta">${safe(money(a.balance,cc))}</div></div>${button('View account','acct-open',a.id)}</div>`).join('');
      return `<details class="biz-cash-line" data-biz-cash="${safe(cc)}"><summary>
        <span><small>Recorded balance</small><b>${accounts.length?accountMarkup(line.cash,cc):'No '+safe(cc)+' account'}</b></span>
        <span><small>Committed, unpaid</small><b>${accountMarkup(line.owed,cc)}</b></span>
        <span><small>Cash after commitments</small><b class="${remaining<0n?'biz-short':''}">${accounts.length?accountMarkup(remaining,cc):'Unknown'}</b></span>
        <span class="biz-cash-toggle">Breakdown</span></summary>
        ${entries||empty('Set up an account in '+cc+' to calculate remaining cash.')}
        ${rows.length?'<h3>Outstanding commitments</h3>'+rowList(rows):empty('No unpaid commitments in '+cc+'.')}</details>`;
    }).join('');
    const setup=!accounts.length?empty(draft?'Review your saved opening draft before starting tracking.':
      cash.accounts.length?'All accounts are archived. The owner can restore one or add an account.':
      owner()?'Prepare and review opening balances before starting account tracking.':'The owner can add the company’s first account.'):'';
    const coverage=group('Company accounts today',draft?'Opening draft':!accounts.length?'Set up account balances':'Cash after commitments',
      setup+amounts+(amounts?'<p class="biz-meta">Current balances are independent of reporting dates. We subtract unpaid commitments in the same currency, including recurring bills through '+
        safe(labelDate(plusDays(m.asOf,30)))+'. Expand a currency to see the accounts and amounts owed.</p>':''),
      link(draft?'Resume setup':accounts.length?'View accounts':'Set up accounts','Accounts'));
    if(!accounts.length)return coverage;
    const checks=accounts.map(a=>({a,state:checkState(cash,a)})).sort((x,y)=>y.state.issues.length-x.state.issues.length);
    const alerts=checks.map(({a,state:s})=>{
      const recent=s.checks[0];
      return `<article class="biz-row"><div><b>${displayText(a.name)}</b>
        <div class="biz-meta">${recent?'Last check · '+safe(labelDate(recent.as_of)):'No checks yet'}${s.closed?' · Signed through '+safe(labelDate(s.closed.as_of)):''}</div>
        <div class="biz-check-tags">${s.texts.map(t=>accountPill(t,s.issues.length?'red':t==='Reconciled'?'green':'neutral')).join('')}</div></div>
        ${button('View account','acct-open',a.id)}</article>`;
    }).join('');
    return coverage+group('Reconciliation','Account checks','<div data-biz-alerts>'+alerts+'</div>');
  }
  const fundLabels={contribution:'Owner contribution',drawing:'Owner drawing',loan_in:'Loan received',loan_out:'Loan principal repaid'};
  function accountsView() {
    const cash=book().cashbook;
    if(!finance()||!cash)return group('Accounts','Company accounts',empty('Account details are private to company finance users.'));
    const {accounts,checks}=cash;
    const selected=pickedAccount.key===accountKey()&&accounts.find(a=>a.id===pickedAccount.id);
    if(selected)return accountStatement(selected,cash);
    const heading=panelHeading('Company cashbook','Accounts','Track money held by this company in each currency.',
      owner()?button('Add account','acct-create','','biz-primary'):'');
    if(!accounts.length&&owner()&&cash.opening_draft)return heading+openingView(cash.opening_draft);
    if(!accounts.length)return heading+group('Getting started','Your first account',empty(owner()
      ?'Enter a name and account type that your team recognises. Use a statement or cash count to confirm the opening balance. Save each account as a draft, then review all opening balances and existing transactions before starting tracking.'
      :'The company owner sets up accounts and confirms the starting balances.'));
    const cards=archived=>`<div class="biz-account-cards">${accounts.filter(a=>!!a.archived===archived).map(a=>{
      const state=checkState(cash,a),latest=state.checks[0];
      const status=state.texts.map(t=>accountPill(t,state.issues.length?'red':t==='Reconciled'?'green':'neutral')).join(' ');
      return `<article><div class="biz-meta">${displayText([a.kind,a.department].filter(Boolean).join(' · '))}</div>
        <h3>${displayText(a.name)}</h3><strong>${safe(money(a.balance,a.currency))}</strong>
        <div class="biz-meta">${status} ${latest?safe(labelDate(latest.as_of)):''}</div>
        ${button('View account','acct-view',a.id)}</article>`;
    }).join('')}</div>`;
    const active=accounts.filter(a=>!a.archived);
    return heading+accountTotals(active)+(active.length?group('Balances and activity','Active accounts',cards(false)):'')+
      (active.length<accounts.length?group('History','Archived accounts',cards(true)):'');
  }
  function datedBalance(a,entries,date) {
    return entries.reduce((sum,e)=>e.account_id===a.id&&!e.reversed_at&&e.value_date<=date?sum+minorUnits(e.amount,a.currency):sum,minorUnits(a.opening,a.currency));
  }
  function reviewItems(cash,a,date) {
    const {closed,changes}=checkState(cash,a);
    const carry=new Map(carriedItems(closed).map(item=>[item.entry,item]));
    const draft=changes.find(c=>c.as_of===date&&c.status==='draft'&&(c.prior||null)===(closed?.id||null));
    const saved=new Map((draft?.items||[]).map(item=>[item.entry,item]));
    const entries=cash.entries.filter(e=>e.account_id===a.id&&!e.reversed_at&&e.value_date<=date&&
      (!closed||e.value_date>closed.as_of||carry.has(e.id)));
    return {draft,entries,carry,saved};
  }
  function reviewFields(cash,a,date) {
    const {entries,carry,saved}=reviewItems(cash,a,date);
    const lines=entries.map(e=>{
      const prior=carry.get(e.id),item=saved.get(e.id)||prior,checked=item?.cleared!==false;
      const ref=item?.reference||prior?.reference||'';
      return `<div class="biz-clear-item">${hidden('review/'+e.id,'yes')}
        <label class="biz-check"><input type="checkbox" name="cleared/${safe(e.id)}" value="yes" ${checked?'checked':''}>
        <span>Cleared · ${safe(money(e.amount,a.currency))} · ${safe(labelDate(e.value_date))}</span></label>
        <small>${displayText([e.label,e.reference,prior?'Carried forward · '+prior.reference:''].filter(Boolean).join(' · '))}</small>
        <label data-timing ${checked?'hidden':''}>Timing reference
          <input name="timing/${safe(e.id)}" value="${safe(ref)}" maxlength="160" placeholder="Why is this still outstanding?"></label></div>`;
    }).join('');
    return hidden('review_date',date)+hidden('basis',decimalAmount(datedBalance(a,cash.entries,date),a.currency))+
      (lines?'<p class="biz-meta">Check each entry against the statement. Untick items that have not cleared. Give each one a reference to carry it forward.</p>'+lines:
        '<p class="biz-meta">No entries need clearing through this date.</p>');
  }
  function reviewedCheck(cash,a,v) {
    const {entries}=reviewItems(cash,a,v.date);
    const items=entries.map(e=>{
      if(!v['review/'+e.id])throw Error('Review the updated transaction list.');
      const cleared=v['cleared/'+e.id]==='yes';
      return {entry:e.id,cleared,reference:cleared?'':(v['timing/'+e.id]||'').trim()};
    });
    const carry=entries.reduce((sum,e,i)=>items[i].cleared?sum:sum+minorUnits(e.amount,a.currency),0n);
    const recorded=minorUnits(v.basis,a.currency);
    const expected=recorded-carry;
    const diff=v.actual!==''?minorUnits(v.actual,a.currency)-expected:null;
    return {items,recorded,expected,carry,diff};
  }
  function previewCheck(f,out,cash,a,v) {
    if(!v.date){out.textContent='Choose a statement date.';return;}
    if(v.review_date!==v.date) {
      const block=f.querySelector('[data-check-items]');
      const {draft}=reviewItems(cash,a,v.date);
      block.innerHTML=reviewFields(cash,a,v.date);
      f.elements.actual.value=draft?.actual??'';
      f.elements.notes.value=draft?.notes||'';
      if(f.elements.close)f.elements.close.checked=false;
      v=Object.fromEntries(new FormData(f));
    }
    const {items,recorded,expected,carry,diff}=reviewedCheck(cash,a,v);
    const count=items.filter(i=>!i.cleared).length;
    for(const item of items) {
      const input=f.elements.namedItem('timing/'+item.entry);
      input.closest('[data-timing]').hidden=item.cleared;
      input.required=!item.cleared&&!!v.close;
    }
    const amount=units=>accountTotal(units,a.currency);
    out.textContent='Recorded '+amount(recorded)+(count?' · '+count+' outstanding ('+amount(carry)+')':'')+
      ' · Expected on statement '+amount(expected)+(diff===null?'':diff===0n?' · Matched':
      (diff<0n?' · Short by ':' · Over by ')+amount(diff<0n?-diff:diff));
    f.elements.notes.required=!!v.close||!!diff;
  }
  function checkedValues(cash,v) {
    const a=cash.accounts.find(a=>a.id===v.account);
    if(!a||v.date!==v.review_date)throw Error('Review the account and date again.');
    const {items,diff}=reviewedCheck(cash,a,v);
    if(v.close&&diff!==0n)throw Error('Resolve the unexplained difference before signing off.');
    if(v.close&&items.some(i=>!i.cleared&&!i.reference))throw Error('Give every outstanding item a timing reference.');
    return {account:a.id,date:v.date,basis:v.basis,actual:v.actual,notes:v.notes,close:v.close||'',
      prior:v.prior||null,version:v.version||null,items};
  }
  function checkHistory(c,cc,byId) {
    const carried=minorUnits(c.carried||'0',cc);
    const recorded=minorUnits(c.expected,cc)+carried;
    const summary=`<div class="biz-meta">Recorded ${accountMarkup(recorded,cc)} · Expected ${safe(money(c.expected,cc))} · Observed ${safe(money(c.actual,cc))}</div>`;
    if(!c.items?.length)return summary;
    const pending=carriedItems(c);
    const rows=c.items.map(item=>{
      const e=byId.get(item.entry);
      const label=e?[labelDate(e.value_date),e.label,e.reference,money(e.amount,cc)].filter(Boolean).join(' · '):'Original entry';
      return `<li>${displayText(label)} · ${item.cleared?'Cleared':displayText('Outstanding · '+(item.reference||'Reference needed'))}</li>`;
    }).join('');
    return summary+`<details class="biz-check-history"><summary>${c.items.length-pending.length} cleared · ${pending.length} outstanding</summary><ul>${rows}</ul></details>`;
  }
  function accountStatement(a,cash) {
    const cc=a.currency,entries=cash.entries.filter(e=>e.account_id===a.id)
      .sort((x,y)=>x.value_date.localeCompare(y.value_date)||x.created_at.localeCompare(y.created_at)||x.id.localeCompare(y.id));
    const state=checkState(cash,a),{checks,closed}=state;
    const edit=!a.archived&&!readOnly();
    const today=operatingDay(),locked=closed?.as_of>=today;
    const compatible=eligibleAccounts(cash,cc,today).some(other=>other.id!==a.id);
    const actions=edit&&locked?empty('Reconciled through today. New transactions can be recorded from tomorrow.'):edit?`<div class="biz-dialog-actions">${compatible?button('Record transfer','acct-transfer',a.id,'biz-primary'):''}
      ${button('Reconcile','acct-check',a.id)}${owner()?button('Other funds','acct-funds',a.id):''}</div>`:'';
    const head=panelHeading(a.archived?'Archived account':'Account statement',a.name,[a.kind,cc,a.department].filter(Boolean).join(' · '),button('All accounts','acct-list'));
    const summary=`<div class="biz-account-totals"><div><small>Recorded balance</small><strong>${safe(money(a.balance,cc))}</strong></div>
      <div><small>Opened ${safe(labelDate(a.opening_date))}</small><strong>${safe(money(a.opening,cc))}</strong></div>
      <div><small>Reconciled through</small><strong>${closed?safe(labelDate(closed.as_of)):'Unchecked'}</strong></div></div>`;
    const byId=new Map(entries.map(e=>[e.id,e]));
    const checkRows=checks.map(c=>{
      const diff=minorUnits(c.actual,cc)-minorUnits(c.expected,cc);
      const status=c.status==='closed'?'Closed':c.status==='reopened'?'Reopened':'Draft';
      return `<article class="biz-row"><div><b>${safe(labelDate(c.as_of))}</b> ${accountPill(status,c.status==='closed'?'green':'neutral')}
        ${checkHistory(c,cc,byId)}
        <small>${displayText([c.actor_name,c.notes].filter(Boolean).join(' · '))}</small>
        ${c.status==='reopened'?'<div class="biz-meta">Reopened '+safe(labelDate(companyDate(c.reopened_at)))+' · '+displayText(namedActor(c.reopened_by_name,c.reopened_by))+' · '+displayText(c.reason)+'</div>':''}</div>
        <div class="biz-value">${diff?accountPill('Difference '+accountTotal(diff,cc),'red'):accountPill('Matched','green')}
        ${owner()&&edit&&c===closed?button('Reopen','acct-reopen',c.id):''}</div></article>`;
    }).join('');
    const corrections=(cash.corrections||[]).filter(h=>h.account_id===a.id).map(h=>
      `<article class="biz-row"><div><b>${safe(labelDate(h.created_at))}</b>
        <div class="biz-meta">${displayText([h.actor_name,h.reason].filter(Boolean).join(' · '))}</div></div>
        <div class="biz-value"><strong>${safe(money(h.corrected,cc))}</strong>
        <small>Previously ${safe(money(h.previous,cc))}</small></div></article>`).join('');
    let running=minorUnits(a.opening,cc);
    const rows=entries.map(e=>{if(!e.reversed_at)running+=minorUnits(e.amount,cc);return {e,running};}).reverse();
    const pages=Math.max(1,Math.ceil(rows.length/30)),page=Math.min(pages,pickedAccount.page||1);
    const history=rows.slice((page-1)*30,page*30).map(({e,running})=>{
      const units=minorUnits(e.amount,cc);
      const source=['income','payment'].includes(e.kind);
      const action=source?button('View record','view',e.kind+'/'+e.source_id):
        edit&&canReverseEntry(cash,e)?button(e.kind==='fee'?'Reverse fee':'Reverse','acct-reverse',e.id):'';
      return `<article class="biz-row"><div><b>${displayText(e.label||fundLabels[e.kind]||e.kind)}</b> ${e.reversed_at?accountPill('Reversed','red'):''}
        <div class="biz-meta">${safe(labelDate(e.value_date))} · ${displayText(e.actor_name)}</div>
        <small>${displayText([e.reference,e.notes,e.reason].filter(Boolean).join(' · '))}</small></div>
        <div class="biz-value"><strong class="${e.reversed_at?'biz-account-void':''}">${units>0n?'+':''}${accountMarkup(units,cc)}</strong>
        <small>Balance ${accountMarkup(running,cc)}</small>${action}${source?'':auditLink((e.kind==='fee'?'fee/':'entry/')+e.id)}</div></article>`;
    }).join('');
    const navigation=pages>1?`<div class="biz-page">${page>1?button('Previous','acct-prev'):''} Page ${page} of ${pages} ${page<pages?button('Next','acct-next'):''}</div>`:'';
    const restored=(a.restore_history||[]).slice().reverse().map(h=>
      `<article class="biz-row"><div><b>Restored ${safe(new Date(h.restored_at).toLocaleDateString('en-GB',{timeZone:settings().timezone||'UTC'}))}</b>
        <div class="biz-meta">${displayText([h.actor_name,h.reason].filter(Boolean).join(' · '))}</div>
        <small>${displayText(h.previous_name===h.name?h.name:h.previous_name+' → '+h.name)}</small></div></article>`).join('');
    const management=edit&&owner()?group('Owner controls','Account settings',`<div class="biz-dialog-actions">
      ${!closed?button('Correct opening balance','acct-correct',a.id):''}${canArchive(a,state)?button('Archive account','acct-archive',a.id):''}</div>
      <p class="biz-meta">${closed?'Reopen the signed-off period to correct the opening. ':''}Before archiving, clear the balance and carried items, then sign off all entries and checks.</p>`):'';
    const restore=a.archived&&owner()&&!readOnly()?group('Owner controls','Archived account',
      enabled().includes(cc)?button('Restore account','acct-restore',a.id):empty('Enable '+cc+' in Settings before restoring this account.')):'';
    const pending=state.unsigned?empty(state.texts.join(' · ')):'';
    return head+summary+auditLink('account/'+a.id)+pending+actions+restore+(edit&&!locked&&!compatible?empty('A transfer requires another open account in '+cc+'.'):'')+
      group('Account activity','Transactions',history+navigation+`<div class="biz-meta">Opening reference · ${displayText(a.reference||'None')}</div>`)+
      group('Balance checks','Reconciliation history',checkRows||empty('No balance checks yet.'))+
      (corrections?group('Change history','Opening balance corrections',corrections):'')+
      (restored?group('Change history','Account restorations',restored):'')+management;
  }
  function destinationOptions(cash,a,date,current='') {
    const others=eligibleAccounts(cash,a.currency,date).filter(b=>b.id!==a.id);
    return '<option value="">'+(others.length?'Choose an account':'No other account available on this date')+'</option>'+
      others.map(b=>`<option value="${safe(b.id)}"${b.id===current?' selected':''}>${safe(b.name)} · ${safe(money(b.balance,a.currency))}</option>`).join('');
  }
  function accountAction(op,val) {
    const cash=book().cashbook;
    if(!finance()||!cash)return;
    if(op==='acct-open'&&cash.accounts.some(a=>a.id===val)) {
      if(typeof dlg!=='undefined'&&dlg.open)dlg.close();
      pickedAccount={key:accountKey(),id:val,page:1};
      return switchToWorkspaceScreen(data.w.id,'Accounts');
    }
    if(op==='acct-view'||op==='acct-list') {
      pickedAccount={key:accountKey(),id:op==='acct-view'?val:null,page:1};
      drawWorkspace();return;
    }
    if(op==='acct-prev'||op==='acct-next') {
      pickedAccount.page=Math.max(1,pickedAccount.page+(op==='acct-next'?1:-1));drawWorkspace();return;
    }
    requireWritable();
    const {accounts,entries,checks}=cash,today=operatingDay();
    if(!accounts.length)return openingDialog(op,val);
    const check=op==='acct-reopen'&&checks.find(c=>c.id===val);
    const entry=op==='acct-reverse'&&entries.find(e=>e.id===val);
    const a=accounts.find(row=>row.id===(check?.account_id||entry?.account_id||val));
    const open=(action,title,body,submit)=>{
      const markers=hidden('key',crypto.randomUUID())+hidden('operation',action)+hidden('workspace',data.w.id)+
        (a&&!entry?hidden('account',a.id):'');
      layoutDialog(a?a.name:'Company accounts',title,form('biz-account',markers+body,submit));
    };
    const reference=required=>fieldValue(required?'Reference':'Opening reference (optional)','reference','','text','maxlength="160"',required);
    const note=(label,required=false)=>`<label>${label}<textarea name="notes" maxlength="500" ${required?'required':''}></textarea></label>`;
    const reason=fieldValue('Reason','reason','','text','minlength="2" maxlength="500"');
    const day=(label,name,min)=>fieldValue(label,name,today,'date',`max="${today}" ${min?`min="${safe(min)}"`:''}`);
    const confirm=label=>`<label class="biz-check"><input type="checkbox" required>${label}</label>`;
    if(op==='acct-create'&&owner()) {
      const min=accounts.map(r=>r.opening_date).sort()[0];
      open('create','Add account',accountIdentityFields(accounts)+
        `<div class="biz-fields-pair">${choices('Currency','currency',enabled(),data.w.currency)}
         ${amountInput('Opening balance','opening',data.w.currency,{positive:false})}</div>`+
        day('Opening date','opening_date',min)+reference(false)+
        `<small>Enter the balance at the start of the day.${min?' Earliest date · '+safe(labelDate(min)):''}</small>`+
        confirm('I verified this opening balance.'),'Save account');
      return;
    }
    if(op==='acct-restore'&&owner()&&a?.archived&&enabled().includes(a.currency)) {
      const collision=accounts.some(b=>!b.archived&&b.name.toLowerCase()===a.name.toLowerCase());
      open('restore','Restore account',hidden('archived_at',a.archived_at)+
        '<p>Restoring allows new entries. Existing balances, transactions and signed-off periods stay unchanged.</p>'+
        (collision?'<p>An active account uses this name. Choose another name for the restored account.</p>':'')+
        fieldValue('Account name','name',a.name,'text','maxlength="80"')+reason,'Restore account');
      return;
    }
    if(!a||a.archived)return;
    const cc=a.currency,closed=accountStatus(checks,a.id).find(c=>c.status==='closed');
    if(closed?.as_of>=today&&['acct-funds','acct-transfer','acct-check'].includes(op))return;
    const date=day('Date','date',closed?plusDays(closed.as_of,1):a.opening_date);
    const preview='<output aria-live="polite" class="biz-account-preview"></output>';
    const amount=amountInput('Amount in '+cc,'amount',cc);
    if(op==='acct-transfer') {
      if(!eligibleAccounts(cash,cc,today).some(b=>b.id!==a.id))return;
      open('transfer','Record transfer',
        `<div>From ${displayText(a.name)} · ${safe(money(a.balance,cc))}</div>
        <label>To account<select name="to" required>${destinationOptions(cash,a,today)}</select></label>`+
        `<div class="biz-fields-pair">${amount}${fieldValue('Fee in '+cc,'fee','0','number',`min="0" step="${currencyStep(cc)}"`)}</div>`+
        (cc!==data.w.currency?`<div data-fee-conversion hidden>${fieldValue('Fee in '+data.w.currency,'reporting_fee','','number',`min="${currencyStep(data.w.currency)}" step="${currencyStep(data.w.currency)}"`,false)}</div>`:'')+
        date+reference(true)+note('Notes (optional)')+preview+confirm('This transfer already took place outside Mushavo.'),'Record transfer');
    }
    if(op==='acct-funds'&&owner())open('funds','Other funds',
      `<label>Movement<select name="kind" required>${Object.entries(fundLabels).map(([key,label])=>`<option value="${key}">${label}</option>`).join('')}</select></label>
      <small>These movements change the account balance and stay outside trading income and budgets.</small>`+
      amount+date+reference(true)+note('Reason',true)+preview,'Record movement');
    if(op==='acct-check') {
      const state=checkState(cash,a);
      const last=state.changes.find(c=>c.status==='draft'&&(c.prior||null)===(closed?.id||null));
      const until=last?.as_of||today;
      open('check','Reconcile account',
        hidden('prior',closed?.id||'')+hidden('version',checkVersion(state.checks)||'')+
        fieldValue('Check through','date',until,'date',`min="${closed?plusDays(closed.as_of,1):a.opening_date}" max="${today}"`)+
        amountInput('Statement or counted balance in '+cc,'actual',cc,{value:last?.actual||'',positive:false})+
        '<div class="biz-clear-list" data-check-items>'+reviewFields(cash,a,until)+'</div>'+preview+
        `<label>Evidence reference or explanation<textarea name="notes" maxlength="500">${safe(last?.notes||'')}</textarea></label>`+
        '<small>Explain any difference. Sign-off requires a matching statement and a reference. Checking an entry never moves money.</small>'+
        (owner()?'<label class="biz-check"><input type="checkbox" name="close" value="yes">Sign off and lock entries through this date</label>':''),'Save check');
    }
    if(op==='acct-reopen'&&check&&owner())open('reopen','Reopen reconciliation',
      hidden('date',check.as_of)+`<p>Unlock the period ending ${safe(labelDate(check.as_of))} and review it again after corrections.</p>`+reason,'Reopen period');
    if(op==='acct-correct'&&!closed&&owner())open('correct_opening','Correct opening balance',
      `<p>Opening on ${safe(labelDate(a.opening_date))} · ${safe(money(a.opening,cc))}</p>`+
      amountInput('Corrected opening in '+cc,'opening',cc,{positive:false})+reason,'Save correction');
    if(op==='acct-archive'&&owner()&&canArchive(a,checkState(cash,a)))open('archive','Archive account',
      `<p>${displayText(a.name)} will remain visible in history. New entries will be disabled.</p>`+confirm('I have cleared all outstanding items.'),'Archive account');
    if(entry&&canReverseEntry(cash,entry)) {
      const summary=`<p>${displayText(entry.label)} · ${safe(money(entry.amount,cc))} · ${safe(labelDate(entry.value_date))}</p>`;
      if(entry.kind==='transfer') {
        const fee=entries.find(e=>e.kind==='fee'&&e.transfer_id===entry.transfer_id&&!e.reversed_at);
        open('reverse','Reverse transfer record',hidden('transfer',entry.transfer_id)+summary+
          '<small>Both account entries will be reversed. No money moves.</small>'+reason+
          (fee?`<label class="biz-check"><input type="checkbox" name="reverse_fee" value="yes">Also reverse the fee of ${accountMarkup(-minorUnits(fee.amount,cc),cc)} if it was incorrect or refunded.</label>`:''),'Confirm reversal');
      } else if(entry.kind==='fee')open('reverse_fee','Reverse retained fee',hidden('entry',entry.id)+summary+
        '<p>This removes the fee from expenses on its original date and restores the amount to this account. The transfer stays reversed. No money moves.</p>'+
        reason+confirm('I verified that this fee should be reversed.'),'Reverse fee');
      else if(owner()&&Object.hasOwn(fundLabels,entry.kind))open('reverse_funds','Reverse movement',hidden('entry',entry.id)+summary+reason,'Confirm reversal');
    }
    if(dlg.open)updateAccountPreview(dlg.querySelector('form[data-form="biz-account"]'));
  }
  function updateAccountPreview(f) {
    const out=f?.querySelector('.biz-account-preview');
    if(!out||data?.w.id!==f.elements.workspace.value||!finance())return;
    const v=Object.fromEntries(new FormData(f)),cash=book().cashbook;
    const a=cash.accounts.find(row=>row.id===v.account);
    if(!a)return;
    const cc=a.currency;
    try {
      if(v.operation==='check')return previewCheck(f,out,cash,a,v);
      const fee=minorUnits(v.fee||'0',cc),converted=f.querySelector('[data-fee-conversion]');
      if(converted) {
        converted.hidden=fee<=0n;
        f.elements.reporting_fee.required=!converted.hidden;
        f.elements.reporting_fee.disabled=converted.hidden;
      }
      const amount=minorUnits(v.amount||'0',cc),credit=['contribution','loan_in'].includes(v.kind);
      const balance=minorUnits(a.balance,cc)+(credit?amount:-amount)-fee;
      const b=cash.accounts.find(row=>row.id===v.to);
      out.textContent='After recording · '+a.name+' '+accountTotal(balance,cc)+
        (b?' · '+b.name+' '+accountTotal(minorUnits(b.balance,cc)+amount,cc):'')+
        (balance<0n?' · Insufficient funds':'');
    } catch {out.textContent='Check the amounts and currency precision.';}
  }
  document.addEventListener('input',e=>{
    const f=e.target.form;
    if(['biz-setup','biz-company'].includes(f?.dataset.form)&&e.target.matches('[data-setup-list] [role=combobox]'))
      showSetupList(e.target.closest('[data-setup-list]'));
    if(f?.dataset.form==='biz-account')updateAccountPreview(f);
    if(f?.dataset.form==='biz-revise-budget'&&e.target.name==='amount')previewRevision(f);
  });
  function registerDialogSave(type,save) {
    pageForms.set(type,async(name,values,f)=>{
      const dialog=f?.closest?.('dialog');
      if(!dialog)return save(name,values,f);
      // The submitted snapshot stays visible until the server accepts or rejects it.
      const controls=dialog.querySelectorAll('input:enabled,select:enabled,textarea:enabled,button:enabled');
      const preventClose=event=>event.preventDefault();
      dialog.addEventListener('cancel',preventClose);
      for(const control of controls)control.disabled=true;
      try {return await save(name,values,f);}
      finally {
        dialog.removeEventListener('cancel',preventClose);
        for(const control of controls)control.disabled=false;
      }
    });
  }
  registerDialogSave('biz-opening',saveOpening);
  registerDialogSave('biz-delete-payment',async(_,v)=>{
    requireWritable();
    const scope=data,bill=book().bills.find(b=>b.id===v.bill),through=operatingDay();
    if(scope.w.id!==v.workspace||!canManageSupplier(bill)||bill.archived_at||v.through!==through)
      throw Error('Refresh and reopen this supplier bill in the correct workspace.');
    const cancel=v.balance==='cancel',reason=cancel?(v.reason||'').trim():'';
    if(!['keep','cancel'].includes(v.balance)||(cancel&&!deletionBalance(bill,through)))
      throw Error('Check the outstanding balance and reopen this payment.');
    if(cancel&&(reason.replace(/\s/g,'').length<2||reason.length>500))
      throw Error('Enter a reason for cancelling the balance between 2 and 500 characters.');
    await rpc('archive_payment_schedule',{p_workspace:v.workspace,p_bill:v.bill,p_cancel:cancel,p_reason:reason,p_through:through});
    await refresh('Payment deleted. Its history is still available.',scope,true);
  });
  registerDialogSave('biz-end-schedule',async(_,v)=>{
    requireWritable();
    const scope=data,bill=book().bills.find(b=>b.id===v.bill);
    if(scope.w.id!==v.workspace||!canEndSchedule(bill))throw Error('Reopen this supplier bill in the correct workspace.');
    if(!/^\d{4}-\d{2}-\d{2}$/.test(v.through)||v.through<earliestScheduleEnd(bill))
      throw Error('Keep today and all instalments with payment history.');
    const reason=(v.reason||'').trim();
    if(reason.replace(/\s/g,'').length<2||reason.length>500)throw Error('Enter a reason for ending this schedule.');
    await rpc('end_business_schedule',{p_workspace:v.workspace,p_bill:v.bill,p_through:v.through,p_reason:reason});
    await refresh('Schedule ends after '+labelDate(v.through)+'. Earlier balances are preserved.',scope,true);
  });
  registerDialogSave('biz-account',async(_,values)=>{
    requireWritable();
    const scope=data,{key,operation,workspace:workspaceId,...args}=values;
    if(!finance()||scope.w.id!==workspaceId)throw Error('Reopen the account in the correct workspace.');
    const payload=operation==='check'?checkedValues(book().cashbook,args):args;
    await rpc('business_account_action',{p_workspace:workspaceId,p_id:key,p_action:operation,p_values:payload});
    await refresh(operation==='transfer'?'Transfer recorded.':'Account record saved.',scope,true);
  });

  pageForms.set('biz-company',reviewCompany);
  registerDialogSave('biz-company-confirm',applyCompany);
  pageForms.set('biz-setup',(_,v,f)=>saveSetup(f,'next'));
  pageForms.set('biz-filter',async(_,v)=>{
    const screen=v.screen;delete v.screen;
    if('businessStatus' in v){v.status=v.businessStatus;delete v.businessStatus;}
    const shared=finance()&&['Overview','Reports'].includes(screen);
    if(shared) {
      v=reportRange(snapshot(),v);
      if(v.period==='custom'&&!v.from&&!v.to)throw Error('Choose a start or end date.');
      for(const date of [v.from,v.to])if(date&&(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(Date.parse(date))||plusDays(date,0)!==date))
        throw Error('Choose a valid date with a four-digit year.');
    }
    if(v.from&&v.to&&v.to<v.from)throw Error('Select an end date on or after the start date.');
    if(shared) {
      // Catch extreme mistyped end years before updating either view. A
      // narrow interval far ahead only enumerates its own scheduled dates.
      const rolling=plusDays(operatingDay(),30);
      if(v.period==='custom'&&v.to>rolling) {
        let dates=0;
        const start=v.from>rolling?v.from:plusDays(rolling,1);
        for(const b of book().bills)if(!b.purchase&&b.recurrence!=='Once-off') {
          for(const date of occurrenceDates(b,v.to,start))if(++dates>50000)
            throw Error('This forecast exceeds 50,000 extra scheduled bills. Choose a shorter period.');
        }
      }
      sharePeriod(screen,v);
    }
    filtersByScreen.set(filterKey(screen),v);drawWorkspace();
  });
  registerDialogSave('biz-withdraw',async(_,v)=>{
    requireWritable();
    const scope=data,reason=v.reason?.trim();
    if(v.workspace!==scope.w.id || !canWithdraw(findRecord('request/'+v.record)))throw Error('Refresh and reopen your pending submission.');
    if(!reason || reason.length<2 || reason.length>500)throw Error('Enter a reason between 2 and 500 characters.');
    await rpc('withdraw_business_request',{p_workspace:scope.w.id,p_request:v.record,p_reason:reason});
    await refresh('Submission withdrawn.',scope,true);
  });
  registerDialogSave('biz-record',async(_,v,f)=>{
    requireWritable();
    const scope=data,{key,kind,attach_receipt,restart_bill,restart_workspace,...values}=v;
    if(restart_bill) {
      const source=book().bills.find(b=>b.id===restart_bill);
      if(restart_workspace!==scope.w.id||kind!=='Supplier bill'||!canManageSupplier(source)||!source.archived_at||
        key===restart_bill||values.approved_request||values.setup_draft)
        throw Error('Reopen the deleted supplier bill in the correct workspace.');
      if(!values.date||values.date<operatingDay())throw Error('Choose today or a later date for the new payment.');
    }
    if(values.setup_draft==='yes') {
      const setup=book().setup,code=setup?.draft?.draft_currency;
      if(!owner()||!key||setup?.draft_version!==key||!setup.draft?.draft_title)
        throw Error('Refresh and reopen the current setup draft as its owner.');
      if(code&&!enabled().includes(code))throw Error('Enable '+code+' in Company details before recording this draft.');
      if(!enabled().includes(values.currency))throw Error('Choose an enabled currency and check the draft amount.');
      if(code&&code!==values.currency&&!confirm('Record this '+code+' draft as '+values.currency+' '+values.amount+'? Check the amount before continuing.'))
        throw Error('Review the draft currency and amount.');
    }
    if(book().can_submit_for_review===false && needsReview(kind,values.owner_entry))throw Error(reviewerHint());
    if(kind==='Income received') {
      const match=matchingIncome(v),warned=f&&incomeWarnings.get(f)===incomeKey(v);
      if((match||warned)&&!(warned&&values.separate_income==='yes'))warnIncome(f,v,match);
      if(!warned)delete values.separate_income;
    }
    try {
      await rpc('business_record',{p_workspace:scope.w.id,p_id:key,p_action:kind,p_values:values});
    } catch(error) {
      // A concurrent receipt can appear after this form was opened.
      if(kind==='Income received'&&error.code==='MB412'&&scope===data)warnIncome(f,v);
      throw error;
    }
    if(restart_bill&&scope===data)supplierView('Active');
    if(attach_receipt)return businessReceipts.afterSave(scope,key,kind,values,refresh);
    await refresh('Company record saved.',scope,true);
  });
  registerDialogSave('biz-command',async(_,v)=>{
    requireWritable();
    const scope=data,{key,operation,attach_receipt,...values}=v;
    await rpc('business_record',{p_workspace:scope.w.id,p_id:key,p_action:operation,p_values:values});
    if(attach_receipt&&operation==='settle')return businessReceipts.afterSave(scope,key,operation,values,refresh);
    await refresh(operation==='reverse_settlement'?'Payment record reversed.':'Company record updated.',scope,true);
  });
  registerDialogSave('biz-proof',(_,v,f)=>businessReceipts.attach(f,refresh));
  registerDialogSave('biz-revise-budget',async(_,v,f)=>{
    const draft=revisionForms.get(f),b=draft?.budget;
    if(!b||!dlg.open||!dlg.contains(f)||!data?.w||data!==draft.scope||data.w.id!==draft.workspace||
       session?.user?.id!==draft.user||book()!==draft.source||!canRevise(b,operatingDay())||
       !book().budgets.some(x=>x.id===b.id&&x.revision===b.revision&&!x.revision_locked))
      throw Error('Refresh and reopen this budget before revising it.');
    const amount=revisionAmount(v.amount,b),reason=(v.reason||'').trim();
    if(amount===minorUnits(b.amount,b.currency))throw Error('Enter a different target.');
    if(reason.replace(/\s/g,'').length<2||reason.length>500)throw Error('Enter a reason of 2 to 500 characters.');
    const revision=await rpc('revise_business_budget',{p_workspace:draft.workspace,p_budget:b.id,p_request:draft.key,
      p_expected_revision:b.revision,p_amount:decimalAmount(amount,b.currency),p_reason:reason});
    if(revision!==b.revision+1)throw Error('Revision unconfirmed. Refresh the budget to check its history.');
    revisionForms.delete(f);
    if(data===draft.scope&&session?.user?.id===draft.user&&book()===draft.source&&dlg.contains(f))
      await refresh('Budget revised.',draft.scope,true);
  });
  registerDialogSave('biz-budget',async(_,v)=>{
    requireWritable();
    const scope=data;
    await post(q('budgets'),{workspace_id:scope.w.id,month:v.month+'-01',currency:v.currency,amount:v.amount});
    if(data===scope)filtersByScreen.set(filterKey('Budgets'),{period:'all'});
    await refresh('Budget saved.',scope,true);
  });
  document.addEventListener('change',e=>{
    const el=e.target,form=el.form,formName=form?.dataset.form;
    if(formName==='biz-delete-payment'&&el.name==='balance') {
      const input=form.elements.reason,cancel=el.value==='cancel';
      input.closest('div').hidden=input.disabled=!cancel;
      input.required=cancel;
      return;
    }
    if(formName==='biz-setup'&&el.name==='draft_currency'&&currencies.has(el.value)) {
      const amount=form.elements.draft_amount;
      amount.min=amount.step=currencyStep(el.value);
    }
    if(formName==='biz-setup'&&el.name==='draft_type') {
      const date=form.elements.draft_date;
      date.max=el.value==='Supplier bill'?'':date.dataset.today;
    }
    if(['biz-setup','biz-company'].includes(formName)&&el.name==='currency') {
      const group=form.querySelector('[data-setup-list=enabled]');
      if(group)swapSetupCurrency(group,el.value);
      return;
    }
    if(formName==='biz-filter'&&form.elements?.period) {
      const {period,from,to}=form.elements;
      if(el===from||el===to)period.value='custom';
      if(el===period&&period.value!=='custom') {
        const f=reportRange(snapshot(),{period:period.value});
        from.value=f.from;to.value=f.to;
      }
      return;
    }
    if(formName==='biz-account'&&form.elements.operation?.value==='check')return updateAccountPreview(form);
    if(formName==='biz-account'&&el.name==='date'&&form.elements.to&&data?.w.id===form.elements.workspace.value&&finance()) {
      const cash=book().cashbook,a=cash.accounts.find(row=>row.id===form.elements.account.value);
      if(a)form.elements.to.innerHTML=destinationOptions(cash,a,el.value,form.elements.to.value);
      updateAccountPreview(form);
    }
    if(!['biz-record','biz-command'].includes(formName))return;
    if(formName==='biz-record'&&incomeWarnings.has(form)&&
      ['party','amount','currency','date','reference','account','source'].includes(el.name)) {
      const panel=form.querySelector('[data-income-review]');
      panel.hidden=true;panel.querySelector('input').checked=false;incomeWarnings.delete(form);
    }
    if(el.name==='date' || el.name==='currency') {
      const block=form.querySelector('[data-biz-account]');
      if(block) {
        const incoming=formName==='biz-record',fields=form.elements;
        const cc=incoming?fields.namedItem('currency').value:block.dataset.bizAccount;
        block.innerHTML=cashAccountField(incoming,cc,fields.namedItem('date').value,fields.namedItem('account')?.value);
      }
    }
    if(formName!=='biz-record')return;
    if(el.name==='approved_request')return choosePurchase(el);
    if(el.name!=='currency')return;
    const conversion=el.form.querySelector('[data-biz-conversion]');
    if(conversion){conversion.hidden=el.value===data.w.currency;conversion.querySelector('input').required=!conversion.hidden;}
  });
  document.addEventListener('click',async e=>{
    const el=e.target.closest?.('[data-biz]');if(!el || data?.w.kind!=='Business' || el.disabled)return;
    const op=el.dataset.biz,val=el.dataset.value;
    if(!allowedAction(op))return;
    try {
      if(op.startsWith('audit-'))return await auditAction(op,val,el);
      if(['report-csv','report-print'].includes(op))return await exportReport(op);
      if(op==='attach-proof'||op==='view-proof')return await businessReceipts.open(op,val,el);
      if(op.startsWith('acct-') && finance() && book().cashbook && typeof accountAction==='function')return await accountAction(op,val);
      if(op==='add')add();
      if(op==='new')recordForm(val);
      if(op==='company-reload'){
        const review=companyReviews.get(el.form);
        if(review?.stale&&data===review.scope&&companyOwner()&&confirm('Discard these edits and load the latest company settings?')) {
          dlg.close();await workspace();
        }
        return;
      }
      if(op==='draft')draftDialog();
      if(op==='draft-settings'&&owner())return await switchToWorkspaceScreen(data.w.id,'Settings',{userNavigation:true,companyDetails:true});
      if(op==='view')detail(val);
      if(op==='end-schedule')endSchedule(val);
      if(op==='delete-supplier')deleteSupplier(val);
      if(op==='restart-supplier') {
        const bill=book().bills.find(b=>b.id===val);
        if(canManageSupplier(bill)&&bill.archived_at)recordForm('Supplier bill',null,bill);
      }
      if(op==='supplier-view'&&supplierViews.includes(val)) {
        supplierView(val);drawWorkspace();
      }
      if(op==='withdraw')withdrawalForm(val);
      if(['decision','decline','void','settle','reverse_settlement'].includes(op))changeForm(op,val);
      if(op==='budget-period'&&finance()&&budgetPeriods.some(([key])=>val===key)) {
        filtersByScreen.set(filterKey('Budgets'),{period:val});
        drawWorkspace();
      }
      if(op==='budget-history'||op==='budget-revise') {
        if(!finance()||!data.businessBook||data.userId!==session?.user?.id||data.w.suspended)return;
        const b=snapshot().budgets.find(b=>b.id===val);
        if(!b)throw Error('Refresh and reopen this budget.');
        if(op==='budget-history')budgetHistory(b);else reviseBudget(b);
      }
      if(op==='budget'&&owner()) {
        const day=budgetDay(),month=plusDays(operatingDay(),1-day).slice(0,7);
        const hint=`<p>New periods normally start on day ${day}. Saved dates take priority so neighbouring budgets stay continuous.</p>`;
        layoutDialog('Company planning','Add a monthly budget',form('biz-budget',
          fieldValue('Period start month','month',month,'month')+hint+choices('Budget currency','currency',enabled(),data.w.currency)+amountInput('Planned amount','amount',data.w.currency),'Save budget'));
      }
      if(['prev','next','reset'].includes(op)) {
        const key=filterKey(val),f=filters(val);
        if(op==='reset') {
          filtersByScreen.delete(key);
          if(finance()&&['Overview','Reports'].includes(val))sharePeriod(val,{period:'all',from:'',to:''});
        } else filtersByScreen.set(key,{...f,page:Math.max(1,(Number(f.page)||1)+(op==='next'?1:-1))});
        drawWorkspace();
      }
      if(op.startsWith('setup-')) {
        el.disabled=true;
        const finish=globalThis.unsavedWork?.begin(el.form);
        try {const saved=await saveSetup(el.form,op.slice(6));finish?.(saved!==false);}
        finally {finish?.();}
      }
      if(op==='renew') {await ensureWorkspaceFeature('workspace-billing');await openWorkspaceBilling('renew',data.w.id);}
    } catch(error) {notify(error.message);} finally {el.disabled=false;}
  });
  // Called only after a fresh company read. Never dispatch a financial
  // command from a notification. Resolve the reference against this snapshot.
  function openNotification(ref) {
    if(!data?.businessBook || data.w.kind!=='Business' || data.w.business_setup_complete===false ||
        data.w.suspended || data.userId!==session?.user?.id || dlg.open)return false;
    const [type,id]=ref.split('/');
    if(type==='account') {
      if(!finance() || !book().cashbook?.accounts.some(a=>a.id===id))return false;
      accountAction('acct-view',id);
    } else if(type==='budget') {
      if(!finance())return false;
      const b=snapshot().budgets.find(b=>b.id===id);
      if(!b)return false;
      budgetHistory(b);
    } else {
      const row=findRecord(ref);
      if(!row || !finance() && (type!=='request' || row.raw.creator!==session.user.id))return false;
      detail(ref);
    }
    return true;
  }
  return {resources,read,render,add,configuring,model,filtered,openNotification};
})();

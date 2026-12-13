'use strict';

const businessLedger = (() => {
  const screens = ['Overview','Activity & Transactions','Bills & Recurring','Requests & Approvals','Budgets','Reports','Settings'];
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
  const resources = tab => screens.includes(tab) ? ['role','businessBook'] : [];
  const read = (name,scope) => rpc('business_book',{p_workspace:scope.w.id});
  const configuring = (w,role) => w.business_setup_complete===false && (role==='Owner' || w.owner_id===session?.user?.id);
  const unavailable = w => w.suspended || !w.paid_through || Date.parse(w.paid_through)<=Date.now();
  const readOnly = () => unavailable(data.w) || data.businessBook?.read_only===true || data.businessBook===null;
  const allowedAction = op => !readOnly() || ['view','prev','next','reset','renew'].includes(op);
  const requireWritable = () => {if(readOnly())throw Error('This workspace is read-only. Refresh after renewal to make changes.');};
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
  const choices = (label,name,options,value='',blank='') => `<label>${safe(label)}<select name="${name}">${blank?`<option value="">${safe(blank)}</option>`:''}${options.map(o=>`<option ${o===value?'selected':''}>${safe(o)}</option>`).join('')}</select></label>`;
  const commands = ['Income received','Company expense','Supplier bill','Spending request','Employee claim'];
  const operationOptions = () => finance() ? commands : data.role==='Member'?['Company expense','Spending request','Employee claim']:[];
  const metricLabels = ['Paid expenses','Income received','Payments recorded','Committed, unpaid'];
  const metricNotes = ['Recorded company payments and reimbursements','All recorded dates · excludes voided income','Company expenses, bill payments and reimbursements','Approved requests, expenses and outstanding bills'];

  function occurrenceDates(bill,until) {
    if (bill.paused) return [];
    if (bill.recurrence==='Once-off') return [bill.due_date];
    const out=[];
    for(let mo=bill.due_date.slice(0,7);mo<=until.slice(0,7);mo=nextMonth(mo)) {
      for(const d of monthDates(bill,mo)) if(d<=until) out.push(d);
    }
    return out;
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

  // Claims follow the employee across approval, the unpaid balance and every
  // instalment. A missing legacy name must never default to the payment recorder.
  function claimIdentity(request) {
    if(request?.record_type!=='Employee claim')return {};
    return {claim:request,party:request.claimant_name || (request.creator?'Employee …'+request.creator.slice(-8):'Employee unavailable')};
  }
  function model(rows,asOf,reportCode,rates=null) {
    const billsById=new Map(rows.bills.map(b=>[b.id,b]));
    const linked=new Map(rows.requests.filter(r=>r.bill_id).map(r=>[r.bill_id,r]));
    const paymentGroups=new Map();
    const activity=[],settlements=[],liabilities=[],income=[];
    const until=plusDays(asOf,30);
    for(const p of [...rows.payments,...(rows.reversed_payments||[])]) {
      const key=p.bill_id+'/'+p.due_date;
      if(!paymentGroups.has(key))paymentGroups.set(key,[]);
      paymentGroups.get(key).push(p);
    }
    const paidByDate=new Map();
    for(const [key,payments] of paymentGroups) {
      const bill=billsById.get(payments[0].bill_id);
      if(!bill)continue;
      const request=linked.get(bill.id);
      let paid=0n;
      for(const p of payments.sort((a,b)=>(a.created_at || '').localeCompare(b.created_at || '')||a.id.localeCompare(b.id))) {
        const prev=convertedUnits(paid,bill,reportCode,rates);
        if(!p.voided_at)paid+=minorUnits(p.amount,bill.currency);
        const now=convertedUnits(paid,bill,reportCode,rates);
        const type=request?.record_type==='Employee claim'?'Company reimbursement':request?.record_type==='Company expense'||bill.purchase?'Company expense payment':'Bill settlement';
        const row={key:'payment/'+p.id,type,title:bill.name,date:p.paid_date,stamp:p.created_at,status:p.voided_at?'Reversed':'Paid',
          amount:p.amount,currency:bill.currency,units:now===null?null:now-prev,source:p.method,party:bill.supplier || p.payer_name || p.recorder_name,
          reference:p.reference,notes:p.notes,category:bill.category,tag:bill.business_tag,raw:p,bill,...claimIdentity(request)};
        activity.push(row); if(!p.voided_at)settlements.push(row);
      }
      paidByDate.set(key,paid);
    }
    for(const bill of rows.bills) {
      const request=linked.get(bill.id);
      // A linked request and its auto-created payable describe one liability.
      if(!bill.purchase) {
        for(const date of occurrenceDates(bill,until)) {
          const full=minorUnits(bill.amount,bill.currency),paid=paidByDate.get(bill.id+'/'+date)||0n;
          if(paid>=full)continue;
          const original=convertedUnits(full,bill,reportCode,rates),settled=convertedUnits(paid,bill,reportCode,rates);
          liabilities.push({key:'due/'+bill.id+'/'+date,title:bill.name,type:request?.record_type || 'Supplier bill',date,
            status:paid?'Partial':date<asOf?'Overdue':date<=until?'Due soon':'Open',amount:decimalAmount(full-paid,bill.currency),
            currency:bill.currency,units:original===null?null:original-settled,category:bill.category,tag:bill.business_tag,
            source:'',party:bill.supplier,reference:bill.business_reference,notes:bill.notes,raw:bill,bill,...claimIdentity(request)});
        }
        if(!request || bill.supplier) {
          const anchorPaid=paidByDate.get(bill.id+'/'+bill.due_date)||0n;
          const status=bill.paused?'Paused':bill.recurrence!=='Once-off'?'Recurring':anchorPaid>=minorUnits(bill.amount,bill.currency)?'Paid':anchorPaid?'Partial':bill.due_date<asOf?'Overdue':'Open';
          activity.push({key:'bill/'+bill.id,title:bill.name,type:'Supplier bill',date:(bill.supplier_matched_at||bill.created_at)?.slice(0,10)||bill.due_date,
            stamp:bill.supplier_matched_at||bill.created_at,status,amount:bill.amount,currency:bill.currency,party:bill.supplier,source:'',
            reference:bill.business_reference,notes:bill.notes,category:bill.category,tag:bill.business_tag,raw:bill,bill});
        }
      }
    }
    for(const r of rows.requests) {
      const bill=billsById.get(r.bill_id);
      const settled=bill && (paidByDate.get(bill.id+'/'+bill.due_date)||0n)>=minorUnits(bill.amount,bill.currency);
      const row={key:'request/'+r.id,title:r.title,type:r.record_type||'Spending request',date:r.value_date||r.created_at?.slice(0,10),
        stamp:r.created_at,status:settled?'Paid':r.status,amount:r.amount,currency:r.currency,source:r.source,reference:r.reference,
        notes:r.notes,category:r.category,tag:r.tag,raw:r,bill,...claimIdentity(r)};
      activity.push(row);
      if(r.status==='Approved' && !r.bill_id)liabilities.push({...row,units:convertedUnits(minorUnits(r.amount,r.currency),r,reportCode,rates)});
    }
    for(const i of rows.income) {
      const row={key:'income/'+i.id,title:i.title,type:'Income received',date:i.value_date,stamp:i.created_at,status:i.voided_at?'Voided':'Received',
        amount:i.amount,currency:i.currency,units:convertedUnits(minorUnits(i.amount,i.currency),i,reportCode,rates),source:i.source,party:i.party,
        reference:i.reference,notes:i.notes,category:i.category,tag:i.tag,raw:i};
      activity.push(row); if(!i.voided_at)income.push(row);
    }
    activity.sort((a,b)=>(b.date||'').localeCompare(a.date||'')||(b.stamp||'').localeCompare(a.stamp||'')||b.key.localeCompare(a.key));
    liabilities.sort((a,b)=>(a.date||'').localeCompare(b.date||'')||a.key.localeCompare(b.key));
    // The stored month identifies the start month. Keep settlements in the
    // same due period as their bills, including payments made in a later period.
    const day=String(budgetDay()).padStart(2,'0');
    const budgets=rows.budgets.map(b=>{
      const mo=b.month.slice(0,7),cc=b.currency;
      const periodStart=mo+'-'+day,periodEnd=plusDays(nextMonth(mo)+'-'+day,-1);
      const months=day==='01'?[mo]:[mo,periodEnd.slice(0,7)];
      const inPeriod=d=>d>=periodStart&&d<=periodEnd;
      const planned=minorUnits(b.amount,cc);
      const paid=settlements.filter(r=>r.currency===cc&&inPeriod(r.raw.due_date)).reduce((sum,r)=>sum+minorUnits(r.amount,cc),0n);
      let committed=0n;
      for(const bill of rows.bills) {
        if(bill.currency!==cc || bill.purchase || bill.paused)continue;
        for(const month of months)for(const date of monthDates(bill,month)) {
          if(!inPeriod(date))continue;
          const remaining=minorUnits(bill.amount,cc)-(paidByDate.get(bill.id+'/'+date)||0n);
          if(remaining>0n)committed+=remaining;
        }
      }
      for(const r of rows.requests) {
        if(r.status==='Approved'&&!r.bill_id&&r.currency===cc&&inPeriod(r.value_date))committed+=minorUnits(r.amount,cc);
      }
      return {...b,periodStart,periodEnd,paid,committed,available:planned-paid-committed,warn:planned===0n?paid+committed>0n:5n*(paid+committed)>=4n*planned};
    });
    return {activity,settlements,liabilities,income,budgets,due:liabilities.filter(r=>r.bill && r.date<=until),asOf};
  }
  const viewCache=new WeakMap(), legacyRates=new WeakMap();
  function loadLegacyRates(b) {
    if(legacyRates.has(b))return legacyRates.get(b);
    const scope=data,target=scope.w.currency;
    const missing=new Set([target]);
    for(const group of [b.bills,b.requests,b.income])
      for(const r of group)if(r.currency!==target && (r.reporting_currency!==target || r.reporting_amount==null))missing.add(r.currency);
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
    const b=book(),key=operatingDay()+'/'+data.w.currency+'/'+budgetDay();
    const prev=viewCache.get(b);
    if(prev?.key===key)return prev.result;
    const result=model(b,key.slice(0,10),data.w.currency,loadLegacyRates(b));
    viewCache.set(b,{key,result});return result;
  }
  function rowMarkup(r) {
    const source=r.source || (['Supplier bill','Spending request','Company expense','Employee claim'].includes(r.type)?'': 'Source unrecorded');
    return `<article class="biz-row"><div><b>${displayText(r.title)}</b><div class="biz-meta">${safe(r.type)} · ${safe(labelDate(r.date))} ${badge(r.status)}</div>
      <small>${displayText([source,r.claim?'Claimant · '+r.party:r.party,r.reference].filter(Boolean).join(' · '))}</small></div><div class="biz-value"><strong>${safe(money(r.amount,r.currency))}</strong>${button('View','view',r.key)}</div></article>`;
  }
  const rowList = (rows,message='No financial activity yet.') => rows.length?rows.map(rowMarkup).join(''):empty(message);
  function metrics(m) {
    const cc=data.w.currency,visible=finance();
    const values=visible?[total(m.settlements,cc),total(m.income,cc),String(m.settlements.length),total(m.liabilities,cc)]:['Private','Private','—','Private'];
    return `<div class="biz-metrics">${metricLabels.map((label,i)=>`<div class="biz-metric"><span>${safe(label)}</span><strong>${safe(values[i]??'Rate unavailable')}</strong><small>${safe(metricNotes[i])}</small></div>`).join('')}</div>`;
  }
  function overview(m) {
    const acts=`<div class="biz-desktop-actions"><time>${safe(labelDate(m.asOf,{weekday:'short',day:'numeric',month:'short'}))}</time>${operationOptions().length?button('+ Add','add','','biz-primary'):''}</div>`;
    const attention=(label,value,screen,focus)=>`<a class="biz-attention" href="${safe(workspaceUrl(screen)+'&focus='+focus)}"><span>${safe(label)}</span><strong>${safe(value)}</strong></a>`;
    const draft=!readOnly()&&owner()&&book().setup?.draft?.draft_title;
    const recent=(draft?`<div class="biz-draft"><div>${badge('Setup draft')} <b>${displayText(draft)}</b></div>${button('Open draft','draft')}</div>`:'')+rowList(m.activity.slice(0,5));
    const count=finance()?book().requests.filter(r=>r.status==='Pending' && r.creator!==session.user.id).length:0;
    return panelHeading('Business overview','Business overview','A clear view of your company’s financial activity.',acts)+metrics(m)+
      `<div class="biz-overview-grid">${group('Company activity','Recent transactions',recent,link('View activity','Activity & Transactions'))}${group('Attention','Needs action',
        attention('Approvals waiting',count,'Requests & Approvals','waiting')+attention('Bills due soon or overdue',m.due.length,'Bills & Recurring','due')+
        attention('Budget warnings',finance()?m.budgets.filter(b=>b.warn).length:'Private','Budgets','warnings')+link('Open requests & approvals →','Requests & Approvals'))}</div>`;
  }
  const filtersByScreen=new Map();
  const filterKey = screen => [session.user.id,data.w.id,screen].join('/');
  const filters = screen => filtersByScreen.get(filterKey(screen)) || {};
  function filtered(rows,f) {
    const term=(f.search||'').trim().toLowerCase();
    return rows.filter(r=>(!term||[r.title,r.party,r.reference,r.notes,r.category,r.tag,r.claim?.reviewer_name,r.raw?.recorder_name].some(s=>(s||'').toLowerCase().includes(term)))&&
      (!f.type||r.type===f.type)&&(!f.status||r.status===f.status)&&(!f.currency||r.currency===f.currency)&&
      (!f.source||r.source===f.source)&&(!f.category||r.category===f.category)&&(!f.tag||r.tag===f.tag)&&
      (!f.from||r.date>=f.from)&&(!f.to||r.date<=f.to));
  }
  function listScreen(screen,rows) {
    const f=filters(screen),all=filtered(rows,f),pages=Math.max(1,Math.ceil(all.length/50)),page=Math.min(pages,Math.max(1,Number(f.page)||1));
    const vals=k=>[...new Set(rows.map(r=>r[k]).filter(Boolean))].sort();
    const filtersHtml=fieldValue('Search','search',f.search,'search','',false)+
      ['type','status','currency','category','tag','source'].map((k,i)=>choices(['Type','Status','Currency','Category','Organisation tag','Payment source'][i],k,vals(k),f[k],'All')).join('')+
      fieldValue('From','from',f.from,'date','',false)+fieldValue('To','to',f.to,'date','',false);
    const controls=`<details class="biz-filters" ${Object.keys(f).some(k=>k!=='page'&&f[k])?'open':''}><summary>Search and filter</summary><form data-form="biz-filter" data-filter-form class="biz-filter-form">${hidden('screen',screen)}${filtersHtml}<p class="error" hidden></p><div><button type="submit">Apply</button> ${button('Reset','reset',screen)}</div></form></details>`;
    const paging=pages>1?`<div class="biz-page">${page>1?button('Previous','prev',screen):''} Page ${page} of ${pages} ${page<pages?button('Next','next',screen):''}</div>`:'';
    return controls+`<p class="biz-count">${all.length} ${all.length===1?'record':'records'}</p>`+rowList(all.slice((page-1)*50,page*50),'No matching records.')+paging;
  }
  const focus = () => new URLSearchParams(location.search).get('focus');
  function budgetView(m) {
    if(!finance())return group('Budgets','Monthly budgets',empty('Company budget figures are private.'));
    const warnings=focus()==='warnings';
    const rows=m.budgets.filter(b=>!warnings||b.warn).map(b=>`<article class="biz-row"><div><b>${safe(labelDate(b.periodStart))} – ${safe(labelDate(b.periodEnd))}</b>
      <div class="biz-meta">Paid ${safe(money(decimalAmount(b.paid,b.currency),b.currency))} · Committed ${safe(money(decimalAmount(b.committed,b.currency),b.currency))}</div></div>
      <div class="biz-value">${badge(b.warn?'Budget warning':'On track')}<b>${safe(money(decimalAmount(b.available,b.currency),b.currency))} available</b><small>Target ${safe(money(b.amount,b.currency))}</small></div></article>`);
    return group('Company planning',warnings?'Budget warnings':'Monthly budgets',rows.join('')||empty(warnings?'No budget warnings.':'No budgets set.'),warnings?link('All budgets','Budgets'):owner()?button('Add budget','budget','','biz-primary'):'');
  }
  function billsView(m) {
    const due=m.due,late=due.filter(r=>r.date<m.asOf),soon=due.length-late.length;
    const summary=`<div class="biz-mini">${[['Due in 30 days',soon],['Overdue',late.length],['Outstanding',finance()?(total(m.liabilities,data.w.currency)??'Rate unavailable'):'Private']].map(([k,v])=>`<div><small>${k}</small><strong>${safe(v)}</strong></div>`).join('')}</div>`;
    const onlyDue=focus()==='due';
    const openBills=onlyDue?m.due:m.liabilities.filter(r=>r.bill);
    return summary+group('Upcoming and overdue',onlyDue?'Bills due soon or overdue':'Outstanding bills',rowList(openBills,'No outstanding bills.'),onlyDue?link('All bills','Bills & Recurring'):finance()?button('Add supplier bill','new','Supplier bill','biz-primary'):'')+
      group('Company records','Supplier bills and recurring schedules',listScreen('Bills & Recurring',m.activity.filter(r=>r.type==='Supplier bill')));
  }
  function reportView(m) {
    const rows=[...m.income,...m.settlements,...m.liabilities];
    return group('Finance reports',finance()?'Company totals':'Your visible records',finance()?metrics(m):empty('Company-wide reporting figures are private.'))+
      group('Report detail','Underlying records',listScreen('Reports',rows));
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
    const options=requests.map(r=>{
      const label=[r.reference,r.title,money(r.amount,r.currency),r.value_date&&labelDate(r.value_date),r.tag].filter(Boolean).join(' · ');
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

  function recordForm(type,draft) {
    if(!operationOptions().includes(type))return;
    const cash=type==='Income received',bill=type==='Supplier bill',claim=type==='Employee claim';
    const d=draft || {},cc=enabled().includes(d.draft_currency)?d.draft_currency:data.w.currency;
    const categoryChoices=clean(settings().categories),tagOptions=clean(settings().tags);
    const category=categoryChoices.length?choices('Category','category',categoryChoices):fieldValue('Category','category',cash?'Income':'Operating expense','text','maxlength="80"');
    const reportField=`<div data-biz-conversion ${cc===data.w.currency?'hidden':''}>${fieldValue('Reporting amount in '+data.w.currency,'reporting_amount','','number',`step="${currencyStep(data.w.currency)}" min="${currencyStep(data.w.currency)}"`,cc!==data.w.currency)}</div>`;
    const reporting=enabled().length>1?reportField:'';
    const body=hidden('key',crypto.randomUUID())+hidden('kind',type)+(draft?hidden('setup_draft','yes'):'')+
      (bill?purchaseSelector():'')+fieldValue('Title','title',d.draft_title,'text','maxlength="160"')+
      (cash||bill?fieldValue(cash?'Received from':'Supplier','party','','text','maxlength="160" minlength="2"'):'')+
      `<div class="biz-fields-pair">${choices('Currency','currency',enabled(),cc)}${amountInput('Amount','amount',cc,{value:d.draft_amount||''})}</div>`+
      reporting+fieldValue(bill?'Due or first date':cash?'Date received':claim?'Employee paid date':type==='Spending request'?'Planned date':'Expense date','date',d.draft_date||operatingDay(),'date',!bill&&type!=='Spending request'?`max="${operatingDay()}"`:'')+
      (cash||claim?choices(claim?'Employee payment source':'Payment source','source',sources):'')+category+
      (tagOptions.length?choices('Organisation tag','tag',tagOptions,'','No tag'):'')+
      (bill?choices('Recurrence','recurrence',['Once-off','Monthly','Quarterly','Yearly'])+fieldValue('Remind days before','reminder','3','number','min="0" max="30"'):'')+
      fieldValue('Reference (optional)','reference','','text','maxlength="160"',false)+
      '<label>Details<textarea name="notes" maxlength="1000"></textarea></label>'+
      (bill?'<label class="biz-check"><input type="checkbox" name="duplicate" value="yes"> I checked the existing records and this is a separate purchase</label>':'')+
      (type==='Company expense'&&owner()?'<label class="biz-check"><input type="checkbox" name="owner_entry" value="ready" checked> Ready for payment</label>':'');
    layoutDialog('New Business record',type,form('biz-record',body,cash?'Save income':bill?'Save supplier bill':type==='Company expense'&&owner()?'Save expense':'Submit for review'));
  }
  function draftDialog() {
    if(!owner())return;
    const d=book().setup?.draft;
    if(!d?.draft_title)return;
    recordForm(commands.includes(d.draft_type)?d.draft_type:'Income received',d);
  }
  function findRecord(key,m=snapshot()) {
    return m.activity.find(r=>r.key===key)||m.liabilities.find(r=>r.key===key);
  }
  function claimPeople(r) {
    if(!r.claim)return [];
    const claim=r.claim;
    return [['Claimant',r.party],[claim.status==='Declined'?'Declined by':'Approved by',claim.reviewer_name],
      ['Reviewed on',claim.reviewed_at&&labelDate(claim.reviewed_at)],
      ['Recorded by',r.raw.recorder_name]];
  }
  const detailList=pairs=>pairs.length?`<dl class="biz-detail">${pairs.filter(([,v])=>v).map(([k,v])=>`<div><dt>${safe(k)}</dt><dd>${displayText(v)}</dd></div>`).join('')}</dl>`:'';
  function detail(key) {
    const m=snapshot(),r=findRecord(key,m);
    if(!r)return;
    const pairs=[['Status',r.status],['Date',labelDate(r.date)],['Amount',money(r.amount,r.currency)],['Source',r.source],...(r.claim?claimPeople(r):[['Party',r.party],['Recorded by',r.raw.recorder_name]]),
      ['Category',r.category],['Organisation tag',r.tag],['Reference',r.reference],['Notes',r.notes],['Review reason',r.raw.review_reason],
      [key.startsWith('payment/')?'Reversal reason':'Void reason',r.raw.void_reason],
      ['Reversed by',r.raw.voided_by_name],
      [key.startsWith('payment/')?'Reversed on':'Voided on',r.raw.voided_at&&new Date(r.raw.voided_at).toLocaleString('en-GB',{timeZone:settings().timezone||'UTC',timeZoneName:'short'})]];
    if(r.bill?.supplier_matched_at && key.startsWith('request/'))pairs.push(
      ['Supplier',r.bill.supplier],['Invoice reference',r.bill.business_reference],['Matched on',labelDate(r.bill.supplier_matched_at)]);
    const details=detailList(pairs);
    const bill=r.bill,billId=bill?.id;
    const open=billId?m.liabilities.filter(other=>other.bill?.id===billId):[];
    const history=billId?m.activity.filter(other=>other.key.startsWith('payment/') && other.bill?.id===billId && (key.startsWith('due/')?other.raw.due_date===r.date:true)):[];
    let actions='';
    if(finance()&&r.key.startsWith('request/')&&r.status==='Pending'&&r.raw.creator!==session.user.id)
      actions+=button('Approve','decision',r.key,'biz-primary')+button('Decline','decline',r.key);
    if(finance()&&key.startsWith('income/')&&r.status==='Received')actions+=button('Void income','void',r.key);
    if(finance()&&!readOnly()&&key.startsWith('payment/')&&r.status==='Paid')actions+=button('Reverse payment record','reverse_settlement',r.key);
    const dueRows=key.startsWith('due/')?[r]:open;
    const balances=dueRows.map(v=>`<div class="biz-attention"><span>${safe(labelDate(v.date))} · ${safe(v.status)}</span><div><b>${safe(money(v.amount,v.currency))}</b> ${finance()?button(v.claim?'Record reimbursement':'Record payment','settle',v.key):''}</div></div>`).join('');
    layoutDialog(r.type,r.title,details+`<div class="biz-dialog-actions">${actions}</div>`+(balances?`<h3>Outstanding</h3>${balances}`:'')+
      (history.length&&!key.startsWith('payment/')?`<h3>Payment history</h3>${rowList(history)}`:''));
  }
  function changeForm(op,key) {
    const r=findRecord(key);if(!r||!finance())return;
    const keyField=hidden('key',crypto.randomUUID()),target=hidden('record',r.raw.id);
    if(op==='settle') {
      const content=keyField+hidden('operation','settle')+hidden('bill',r.bill.id)+hidden('due',r.date)+
        amountInput('Amount in '+r.currency,'amount',r.currency,{value:r.amount,max:r.amount})+
        fieldValue('Date paid','date',operatingDay(),'date',`max="${operatingDay()}"`)+choices('Company payment source','source',sources)+
        fieldValue('Reference (optional)','reference','','text','maxlength="160"',false)+'<label>Notes<textarea name="notes" maxlength="1000"></textarea></label>';
      layoutDialog('Company settlement',r.type==='Employee claim'?'Record reimbursement':'Record payment',`<p>${displayText(r.title)} · Due ${safe(labelDate(r.date))}</p>`+detailList(claimPeople(r))+form('biz-command',content,'Save payment'));
      return;
    }
    if(op==='reverse_settlement') {
      if(!key.startsWith('payment/')||r.status!=='Paid'||readOnly())return;
      const content=keyField+target+hidden('operation',op)+fieldValue('Reason for reversal','reason','','text','minlength="2" maxlength="500"');
      layoutDialog(r.type,'Reverse payment record',
        `<p>${displayText(r.title)} · ${safe(money(r.amount,r.currency))} · ${safe(labelDate(r.date))}</p>`+
        detailList(claimPeople(r))+'<p>This corrects your company records and recalculates the balance. No money will move. The original payment and your reason stay in the history.</p>'+
        form('biz-command',content,'Confirm reversal'));
      return;
    }
    const voiding=op==='void',reject=op==='decline';
    const title=voiding?'Void income':reject?'Decline submission':'Approve submission';
    layoutDialog(r.type,title,`<p>${displayText(r.title)} · ${safe(money(r.amount,r.currency))}</p>`+detailList(claimPeople(r))+
      form('biz-command',keyField+target+hidden('operation',voiding?'void':'review')+(voiding?'':hidden('decision',reject?'Declined':'Approved'))+
        (voiding||reject?fieldValue('Reason','reason','','text','minlength="2" maxlength="500"'):''),title));
  }
  function setupView(edit=false) {
    const b=book(),draft=b.setup?.draft||{},w=data.w;
    const step=edit?1:Math.min(4,Math.max(1,Number(b.setup?.step || 1)));
    const stageNames=['Company details','Categories','Organisation tags','First record'];
    const date=operatingDay();
    let content='';
    if(step===1)content=fieldValue('Company name','name',draft.name||w.name,'text','minlength="2" maxlength="120"')+
      currencyPicker('Reporting currency','currency',draft.currency||w.currency)+
      fieldValue('Other enabled currencies (comma-separated codes)','enabled',draft.enabled||(w.additional_currencies||[]).join(', '),'text','maxlength="650"',false)+
      fieldValue('Timezone','timezone',draft.timezone||settings().timezone||Intl.DateTimeFormat().resolvedOptions().timeZone,'text','maxlength="80"')+
      `<div class="biz-fields-pair">${fieldValue('Financial year starting month','year_start',draft.year_start||settings().year_start||1,'number','min="1" max="12"')}${fieldValue('Reporting period start day','period_start',draft.period_start||settings().period_start||1,'number','min="1" max="28"')}</div>`;
    if(step===2)content=fieldValue('Income and expense categories','categories',draft.categories??'Sales, Services, Operating expense, Travel, Supplies','text','maxlength="1000"',false)+'<p>Separate category names with commas.</p>';
    if(step===3)content=fieldValue('Branches, projects or departments','tags',draft.tags||'','text','maxlength="1000"',false)+'<p>Separate tag names with commas. You can leave this step empty.</p>';
    if(step===4)content='<p>Save an optional first record as a draft. You can complete it from your overview.</p>'+
      choices('Record type','draft_type',['Income received','Company expense','Supplier bill'],draft.draft_type)+
      fieldValue('Description','draft_title',draft.draft_title,'text','maxlength="160"',false)+
      fieldValue('Amount','draft_amount',draft.draft_amount,'number','min="0.0001" step="any"',false)+
      choices('Currency','draft_currency',[...new Set([draft.currency||w.currency,...clean(draft.enabled).map(x=>x.toUpperCase())])],draft.draft_currency)+
      fieldValue('Record or due date','draft_date',draft.draft_date||date,'date','',false);
    const nav=`<ol class="biz-steps">${stageNames.map((s,i)=>`<li ${i+1===step?'aria-current="step"':''}><span>${i+1}</span> ${safe(s)}</li>`).join('')}</ol>`;
    const picker=`<div class="biz-step-actions">${step>1?button('Back','setup-back'):''}${step>1&&step<4?button('Skip','setup-skip'):''}${button('Save draft','setup-save')}</div>`;
    return panelHeading('Company setup',w.business_setup_complete?'Company settings':'Make this workspace yours','')+
      nav+group(`Step ${step} of 4`,stageNames[step-1],form('biz-setup',hidden('step',step)+content+picker,step===4?'Finish setup':'Save and continue'));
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
      html=owner()?setupView():group('Company settings','Company configuration',empty('The workspace owner manages company settings.'));
    } else {
      const m=snapshot();
      switch(tab) {
        case 'Overview': html=overview(m);break;
        case 'Activity & Transactions':html=panelHeading('Company activity',tab,'',operationOptions().length?button('+ Add','add','','biz-primary'):'')+group('Activity register','Transactions',listScreen(tab,m.activity));break;
        case 'Bills & Recurring':html=panelHeading('Company payables',tab,'')+billsView(m);break;
        case 'Requests & Approvals':html=panelHeading('Company workflow',tab,'',operationOptions().length?button('+ Add','add','','biz-primary'):'')+group('Review queue','Spending requests and claims',listScreen(tab,m.activity.filter(r=>r.key.startsWith('request/') && (focus()!=='waiting'||finance()&&r.status==='Pending'&&r.raw.creator!==session.user.id))),focus()==='waiting'?link('All requests','Requests & Approvals'):'');break;
        case 'Budgets':html=panelHeading('Company planning',tab,'')+budgetView(m);break;
        case 'Reports':html=panelHeading('Company finance',tab,'')+reportView(m);break;
      }
    }
    return `<div class="biz-screen">${notice}${html}</div>`;
  }
  async function refresh(message,scope) {
    if(data!==scope)return;
    if(dlg.open)dlg.close();
    await workspace();if(message)notify(message);
  }
  async function saveSetup(currentForm,mode) {
    requireWritable();
    const scope=data,values=Object.fromEntries(new FormData(currentForm)),step=Number(values.step);delete values.step;
    const next=mode==='back'?Math.max(1,step-1):mode==='save'?step:Math.min(4,step+1);
    const finish=step===4&&mode==='next';
    if(finish && values.draft_title?.trim() && (!Number(values.draft_amount)||!values.draft_date))throw Error('Enter the draft amount and date, or clear its description.');
    await rpc('save_business_setup',{p_workspace:scope.w.id,p_step:next,p_values:mode==='skip'?{}:values,p_finish:finish});
    await refresh(finish?'Company setup saved.':mode==='save'?'Setup draft saved.':'',scope);
    if(finish&&data?.w.id===scope.w.id && new URLSearchParams(location.search).get('tab')!=='Overview')await switchToWorkspaceScreen(scope.w.id,'Overview');
  }
  pageForms.set('biz-setup',(_,v,f)=>saveSetup(f,'next'));
  pageForms.set('biz-filter',async(_,v)=>{
    const screen=v.screen;delete v.screen;
    if(v.from&&v.to&&v.to<v.from)throw Error('Select an end date on or after the start date.');
    filtersByScreen.set(filterKey(screen),v);drawWorkspace();
  });
  pageForms.set('biz-record',async(_,v)=>{
    requireWritable();
    const scope=data,{key,kind,...values}=v;
    await rpc('business_record',{p_workspace:scope.w.id,p_id:key,p_action:kind,p_values:values});
    await refresh('Company record saved.',scope);
  });
  pageForms.set('biz-command',async(_,v)=>{
    requireWritable();
    const scope=data,{key,operation,...values}=v;
    await rpc('business_record',{p_workspace:scope.w.id,p_id:key,p_action:operation,p_values:values});
    await refresh(operation==='reverse_settlement'?'Payment record reversed.':'Company record updated.',scope);
  });
  pageForms.set('biz-budget',async(_,v)=>{
    requireWritable();
    const scope=data;
    await post(q('budgets'),{workspace_id:scope.w.id,month:v.month+'-01',currency:v.currency,amount:v.amount});
    await refresh('Budget saved.',scope);
  });
  document.addEventListener('change',e=>{
    const el=e.target;if(el.form?.dataset.form!=='biz-record')return;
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
      if(op==='add')add();
      if(op==='new')recordForm(val);
      if(op==='draft')draftDialog();
      if(op==='view')detail(val);
      if(['decision','decline','void','settle','reverse_settlement'].includes(op))changeForm(op,val);
      if(op==='budget'&&owner()) {
        const day=budgetDay(),month=plusDays(operatingDay(),1-day).slice(0,7);
        const hint=day===1?'':`<p>The budget covers day ${day} of the selected month through day ${day-1} of the next month.</p>`;
        layoutDialog('Company planning','Add a monthly budget',form('biz-budget',
          fieldValue('Period start month','month',month,'month')+hint+choices('Budget currency','currency',enabled(),data.w.currency)+amountInput('Planned amount','amount',data.w.currency),'Save budget'));
      }
      if(['prev','next','reset'].includes(op)) {
        const key=filterKey(val),f=filters(val);
        if(op==='reset')filtersByScreen.delete(key);else filtersByScreen.set(key,{...f,page:Math.max(1,(Number(f.page)||1)+(op==='next'?1:-1))});
        drawWorkspace();
      }
      if(op.startsWith('setup-')) {
        el.disabled=true;
        const finish=globalThis.unsavedWork?.begin(el.form);
        try {await saveSetup(el.form,op.slice(6));finish?.(true);}
        finally {finish?.();}
      }
      if(op==='renew') {await ensureWorkspaceFeature('workspace-billing');await openWorkspaceBilling('renew',data.w.id);}
    } catch(error) {notify(error.message);} finally {el.disabled=false;}
  });
  return {resources,read,render,add,configuring,model,filtered};
})();

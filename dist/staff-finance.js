'use strict';

// Platform subscription reports. No customer workspace transactions are used.
const staffFinance = (() => {
  const reportLink='/admin?tab=Analytics&amp;section=finance';
  const dayLabel=new Intl.DateTimeFormat(undefined,{month:'short',day:'numeric',timeZone:'UTC'});
  const types={new:'New subscription',renew:'Renewal',seats:'Extra places'};
  const datePart=date=>new Date(date).toISOString().slice(0,10);
  const paymentType=key=>Object.hasOwn(types,key)?types[key]:'Other';
  const sale=row=>row.status==='Approved' && minorUnits(row.amount,row.currency)>0n;
  const format=(value,code)=>safe(money(value,code));
  const count=value=>staffNumber.format(value);
  const rangeText=r=>staffDateFormat.formatRange(new Date(r.start),new Date(r.end))+' UTC';

  function tabs(detail) {
    const selected=' aria-current="page"';
    return `<nav class="sf-tabs" aria-label="Analytics sections">
      <a href="/admin?tab=Analytics"${detail?'':selected}>Overview</a>
      <a data-finance-link href="${reportLink}"${detail?selected:''}>Finance</a></nav>`;
  }

  function metrics(report,detail) {
    const cell=(label,value,hint='')=>`<div><dt>${label}</dt><dd>${value}</dd>${hint?'<dd class="sf-note">'+hint+'</dd>':''}</div>`;
    const rows=report.totals.filter(t=>!detail || t.sales || t.declined || t.free).map(t=>{
      const amount=val=>format(val,t.currency);
      const open=(name,n,value)=>cell(name,amount(value),count(n)+(n===1?' invoice':' invoices'));
      return `<dl aria-label="${safe(t.currency)} totals">
        ${cell('Approved income',amount(t.income))}${cell('Paid sales',count(t.sales))}
        ${detail?cell('Declined',count(t.declined))+cell('No-charge approvals',count(t.free)):
          open('In review',t.in_review,t.in_review_amount)+open('Awaiting payment',t.awaiting,t.awaiting_amount)}
      </dl>`;
    });
    return `<div class="sf-totals" data-finance-totals>${rows.join('') ||
      '<p class="sf-empty">'+(detail?'No invoice activity for these filters.':'No sales this month or invoices waiting for payment or review.')+'</p>'}</div>`;
  }

  function summary(r) {
    return `<section class="staff-panel sf-report sf-summary" data-finance-report>
      <header class="sf-title"><div><h2>Subscription sales</h2><p>${safe(rangeText(r))} · Month to date</p></div>
      ${r.role==='Super Admin'?`<a class="sf-link" data-finance-link href="${reportLink}">Finance analytics ${staffIcon('Analytics')}</a>`:''}</header>
      ${metrics(r,false)}
      <p class="sf-note">Only payments above zero count as sales, by approval date. Open invoices cover all dates.</p>
    </section>`;
  }

  function filters(r) {
    const select=(key,title,options)=>`<label>${title}<select name="${key}"><option value="">All ${key==='currency'?'currencies':'plans'}</option>
      ${options.map(value=>`<option${value===r[key]?' selected':''}>${safe(value)}</option>`).join('')}</select></label>`;
    return `<form data-finance-filters data-filter-form class="sf-filters" aria-label="Filter financial decisions">
      <label>From<input required type="date" name="start" value="${safe(r.start)}"></label>
      <label>To<input required type="date" name="end" value="${safe(r.end)}"></label>
      ${select('plan','Plan',['Personal','Family','Business'])}${select('currency','Currency',r.currencies)}
      <div><button type="submit" class="primary">Apply</button><button type="button" data-finance-reset>Reset</button></div>
    </form>`;
  }

  // Aggregate each currency independently with exact minor units. Gaps are
  // retained, so quiet weeks and months are visible on the same time axis.
  function buckets(report,code) {
    const start=Date.parse(report.start),end=Date.parse(report.end);
    const days=(end-start)/utcDay+1;
    const step=days<=14?1:days<=84?7:0;
    const result=[];
    let current=start;
    while (current<=end) {
      const date=new Date(current);
      let next=current+step*utcDay;
      if (!step) {
        date.setUTCDate(1);
        date.setUTCMonth(date.getUTCMonth()+1);
        next=date.getTime();
      }
      const last=Math.min(next-utcDay,end);
      result.push({start:datePart(current),end:datePart(last),units:0n,sales:0});
      current=next;
    }
    for (const item of report.trend) {
      if (item.currency!==code) continue;
      const row=result.find(b=>item.day>=b.start && item.day<=b.end);
      if (!row) throw Error('The sales dates have changed. Refresh this report.');
      row.units+=minorUnits(item.income,code);
      row.sales+=item.sales;
    }
    return result;
  }

  function chart(r,code) {
    const series=buckets(r,code);
    const peak=series.reduce((v,b)=>b.units>v?b.units:v,0n);
    const bars=series.map(b=>{
      const pct=peak?Number(b.units*10000n/peak)/100:0;
      const caption=safe(rangeText(b)+' · '+money(decimalAmount(b.units,code),code)+' · '+count(b.sales)+(b.sales===1?' sale':' sales'));
      return `<button type="button" data-finance-bar aria-label="${caption}" title="${caption}">
        <span style="height:${pct}%" class="${b.units?'sf-bar':'sf-zero'}"></span></button>`;
    }).join('');
    const best=series.find(b=>b.units===peak);
    const mode=(Date.parse(r.end)-Date.parse(r.start))/utcDay;
    return `<div class="sf-chart" data-finance-chart>
      <h3>${mode<14?'Daily':mode<84?'Weekly':'Monthly'} income · ${safe(code)}</h3>
      <p class="sf-caption">Peak · ${safe(rangeText(best))} · ${format(decimalAmount(peak,code),code)}</p>
      <div class="sf-bars">${bars}</div><div class="sf-axis"><span>${safe(dayLabel.format(new Date(r.start)))}</span>
      ${series.length>1?`<span>${safe(dayLabel.format(new Date(r.end)))}</span>`:''}</div>
    </div>`;
  }

  function analysis(r) {
    const groups=r.totals.filter(t=>t.sales>0);
    if (!groups.length) return '<p class="sf-empty">No paid sales in this period.</p>';
    return groups.map(t=>{
      const rows=r.breakdown.filter(b=>b.currency===t.currency).map(b=>`<li>
        <div><strong>${safe(b.plan)}</strong><small>${paymentType(b.purchase_type)}</small></div>
        <span>${count(b.sales)} ${b.sales===1?'sale':'sales'}</span><b>${format(b.income,t.currency)}</b></li>`);
      return `<div class="sf-analysis">${chart(r,t.currency)}
        <div data-finance-breakdown><h3>Sales by plan · ${safe(t.currency)}</h3><ul>${rows.join('')}</ul></div></div>`;
    }).join('');
  }

  function decisionRow(row) {
    const paid=sale(row);
    const decision=paid?'Approved':row.status==='Declined'?'Declined':'No charge';
    return `<tr><td>${staffRecordLink('Finance',row.id,row.reference || row.id)}
        <small>${safe(row.plan)} · ${paymentType(row.purchase_type)}</small></td>
      <td>${staffRecordDate(row.reviewed_at)}
        <small>${row.payment_date?'Paid '+staffRecordDate(row.payment_date):'No payment date'}</small></td>
      <td><span class="sf-status" data-decision="${decision}">${decision}</span>
        <small>${displayText(row.method || 'No method recorded')}</small></td>
      <td><strong>${format(row.amount,row.currency)}</strong></td>
      <td><details><summary>Audit IDs</summary><dl>
        ${staffFact('Invoice',displayText(row.id))}${staffFact('Receipt',displayText(row.receipt))}
        ${staffFact('Reviewer',displayText(row.reviewed_by))}</dl></details></td></tr>`;
  }

  function audit(r,offset) {
    const total=r.audit_total,last=offset+r.audit.length;
    const link=(value,label)=>`<button type="button" data-finance-page="${value}">${label}</button>`;
    return `<section class="staff-panel sf-audit" data-finance-audit tabindex="-1">
      <header class="sf-title"><div><h2>Invoice audit</h2><p>${count(total)} ${total===1?'decision':'decisions'} · Open an invoice to see the reviewer and payment details.</p></div>
      <button type="button" data-finance-export ${total?'':'disabled'}>Export CSV</button></header>
      ${total?`<table aria-label="Reviewed subscription invoices"><thead><tr><th>Reference</th><th>Reviewed (UTC)</th>
        <th>Decision</th><th>Invoice amount</th><th>Trace</th></tr></thead><tbody>${r.audit.map(decisionRow).join('')}</tbody></table>`:
        '<p class="sf-empty">No decisions for this period and selection.</p>'}
      ${total>staffPageSize?`<nav aria-label="Invoice audit pages">${offset?link(offset-staffPageSize,'Previous'):''}
        <span>${count(offset+1)}–${count(last)} of ${count(total)}</span>${last<total?link(last,'Next'):''}</nav>`:''}
      <p class="sf-feedback" role="status"></p></section>`;
  }

  function render(r,detail,offset=0) {
    if (!r || r.role!==adminData.role || (detail && r.role!=='Super Admin')) {
      return '<p role="alert">Financial summary unavailable. Refresh to try again.</p>';
    }
    if (!detail) return summary(r);
    return `<div class="sf-report" data-finance-report>
      <section class="staff-panel sf-analysis-panel">
      <header class="sf-title"><div><h2>Subscription income</h2>
        <p>${safe(rangeText(r))} · By review date · Approved payments above zero count as sales.</p></div></header>
      ${filters(r)}<p class="sf-feedback" role="status"></p>${metrics(r,true)}${analysis(r)}
      </section>${audit(r,offset)}</div>`;
  }

  const criteria=({start,end,plan,currency})=>({start,end,plan,currency});
  const sameFilters=(a,b)=>Object.keys(criteria(a)).every(k=>a[k]===b[k]);
  function fetchPage(filters,offset) {
    return rpc('staff_finance_report',{p_start:filters.start,p_end:filters.end,p_plan:filters.plan,
      p_currency:filters.currency,p_offset:offset,p_detail:true});
  }

  function csv(rows) {
    const quote=value=>{
      const s=String(value??'');
      const guarded=/^[\t\r\n]|^[\s\u0000-\u001f]*[=+@＝＋－＠-]/u.test(s)?"'"+s:s;
      return '"'+guarded.replaceAll('"','""')+'"';
    };
    const columns=['Invoice ID','Reference','Review date (UTC)','Reviewer ID','Decision','Receipt ID','Payment date',
      'Method','Plan','Cycle','Purchase type','Currency','Invoice amount','Approved income'];
    const table=rows.map(row=>[row.id,row.reference,new Date(row.reviewed_at).toISOString(),row.reviewed_by,row.status,row.receipt,
      row.payment_date,row.method,row.plan,row.cycle,paymentType(row.purchase_type),row.currency,row.amount,
      sale(row)?row.amount:decimalAmount(0n,row.currency)]);
    return [columns,...table].map(fields=>fields.map(quote).join(',')).join('\r\n')+'\r\n';
  }

  // Revalidate the role for every page, including the first, and reconcile
  // before creating a download. Never return a partial or drifting export.
  async function exportAudit(report,active,feedback) {
    const changed='The decisions changed. Refresh the report before exporting.';
    const rows=[],ids=new Set();
    const expected=new Map(report.totals.map(t=>[t.currency,{sales:t.sales,declined:t.declined,free:t.free,
      income:minorUnits(t.income,t.currency)}]));
    for (let offset=0;offset<report.audit_total;offset+=staffPageSize) {
      feedback.textContent='Preparing '+count(offset+1)+'–'+count(Math.min(report.audit_total,offset+staffPageSize))+
        ' of '+count(report.audit_total)+' decisions…';
      const page=await fetchPage(report,offset);
      if (!active()) return;
      if (page.role!=='Super Admin' || !sameFilters(page,report) || page.audit_total!==report.audit_total ||
          page.audit.length!==Math.min(staffPageSize,report.audit_total-offset)) throw Error(changed);
      for (const row of page.audit) {
        const totals=expected.get(row.currency);
        if (!totals || ids.has(row.id)) throw Error(changed);
        ids.add(row.id);
        if (sale(row)) {
          totals.sales--;
          totals.income-=minorUnits(row.amount,row.currency);
        } else if (row.status==='Declined') totals.declined--;
        else totals.free--;
        rows.push(row);
      }
    }
    if (!rows.length || [...expected.values()].some(t=>t.sales || t.income || t.declined || t.free)) throw Error(changed);
    const blob=new Blob(['\uFEFF',csv(rows)],{type:'text/csv;charset=utf-8'});
    const anchor=document.createElement('a');
    anchor.href=URL.createObjectURL(blob);
    anchor.download='Mushavo-invoice-audit-'+report.start+'-to-'+report.end+'.csv';
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(()=>URL.revokeObjectURL(anchor.href),30000);
    feedback.textContent='CSV prepared with '+count(rows.length)+(rows.length===1?' decision.':' decisions.');
  }

  async function change(action,filters,offset=0) {
    const panel=root.querySelector('[data-finance-report]'),view=adminData;
    const active=()=>panel?.isConnected && adminData===view && session?.user?.id===view?.userId && view?.role==='Super Admin';
    if (!active() || !view.finance || panel.hasAttribute('aria-busy')) return;
    const form=panel.querySelector('[data-finance-filters]');
    if (!form) return;
    const current=Object.fromEntries(new FormData(form));
    const paged=action==='page',downloading=action==='export';
    const message=panel.querySelector('.sf-feedback');
    const feedback=downloading || paged?panel.querySelector('.sf-audit .sf-feedback'):message;
    panel.querySelectorAll('.sf-feedback').forEach(p=>p.textContent='');
    if ((paged || downloading) && !sameFilters(current,view.finance)) {
      feedback.textContent='Apply or reset the changed filters first.';
      form.elements.start.focus();
      return;
    }
    if (filters.start && (filters.start>filters.end || Date.parse(filters.end)-Date.parse(filters.start)>=366*utcDay)) {
      feedback.textContent='Choose a range of 1 to 366 days, with the start date first.';
      form.elements.start.focus();
      return;
    }
    feedback.textContent='Loading decisions…';
    panel.setAttribute('aria-busy','true');
    const controls=panel.querySelectorAll('button:enabled,input:enabled,select:enabled');
    controls.forEach(el=>el.disabled=true);
    try {
      if (downloading) return await exportAudit(view.finance,active,feedback);
      let result=await fetchPage(filters,offset);
      if (!active()) return;
      if (offset && !result.audit.length) {
        offset=0;
        result=await fetchPage(filters,offset);
        if (!active()) return;
      }
      if (result.role!==view.role) return adminPage();
      const html=render(result,true,offset);
      view.finance=result;
      const state=action==='reset'?null:{filters:criteria(result),offset};
      history.replaceState({...history.state,finance:state},'',location.href);
      panel.outerHTML=html;
      if (paged) root.querySelector('[data-finance-audit]')?.focus();
      else if (action!=='restore') {
        root.querySelector('.sf-feedback').textContent=count(result.audit_total)+(result.audit_total===1?' decision found.':' decisions found.');
        root.querySelector('[data-finance-filters] button[type=submit]')?.focus({preventScroll:true});
      }
    } catch (error) {
      if (!active()) return;
      if (redirectSessionError(error)) { clearStaffView(); return; }
      if (error.status===403 || error.code==='staff_mfa_required') {
        clearStaffView();
        history.replaceState(null,'',location.href);
        return adminPage();
      }
      feedback.textContent=error.message || 'Could not update the report. Try again.';
    } finally {
      panel.removeAttribute('aria-busy');
      controls.forEach(el=>el.disabled=false);
    }
  }

  function restore() {
    const saved=history.state?.finance;
    if (saved && (saved.offset || !sameFilters(saved.filters,adminData.finance))) change('restore',saved.filters,saved.offset);
  }
  document.addEventListener('submit',event=>{
    if (!event.target.matches?.('[data-finance-filters]')) return;
    event.preventDefault();
    change('filter',Object.fromEntries(new FormData(event.target)));
  });
  document.addEventListener('click',event=>{
    const button=event.target.closest?.('[data-finance-report] button');
    if (!button || button.disabled) return;
    if (button.hasAttribute('data-finance-page')) change('page',adminData.finance,Number(button.dataset.financePage));
    if (button.hasAttribute('data-finance-export')) change('export',adminData.finance);
    if (button.hasAttribute('data-finance-reset')) change('reset',{start:null,end:null,plan:'',currency:''});
  });
  function showBar(event) {
    const bar=event.target.closest?.('[data-finance-bar]');
    if (bar) bar.closest('.sf-chart').querySelector('.sf-caption').textContent=bar.getAttribute('aria-label');
  }
  for (const type of ['pointerover','focusin','click']) document.addEventListener(type,showBar);
  return {tabs,render,restore};
})();

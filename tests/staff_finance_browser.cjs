'use strict';

// Fictional August decisions include a KWD invoice from staff_record_details,
// 48 paid subscriptions, one no-charge approval and one declined payment.
function financeFixture(ids) {
  const identifier=i=>'26000000-0000-4000-a000-'+String(800+i).padStart(12,'0');
  const decisions=Array.from({length:50},(_,i)=>{
    const day='2026-08-'+String(1+i%24).padStart(2,'0');
    return {id:identifier(i),reference:'Transfer '+(800+i),payment_date:day,reviewed_at:day+'T10:00:00Z',
      plan:i===48?'Family':i%2?'Personal':'Business',cycle:'Monthly',currency:'USD',
      amount:i===48?'0.00':i===49?'14.00':'5.00',status:i===49?'Declined':'Approved',
      purchase_type:i===48?'seats':i%2?'renew':'new',method:i===48?null:'Bank transfer'};
  });
  // A first Personal upgrade and a later renewal share the same plan.
  decisions[1].purchase_type='new';
  decisions[2].reference='=1+2';
  decisions.push({id:ids.invoice,reference:'Account payment 1648',payment_date:'2026-08-02',reviewed_at:'2026-08-04T12:00:00Z',
    plan:'Family',cycle:'Monthly',currency:'KWD',amount:'10.005',status:'Approved',purchase_type:'renew',method:'EFT'});
  decisions.forEach((item,i)=>{
    item.reviewed_by='26000000-0000-4000-a000-000000000002';
    item.receipt=item.status==='Approved'?identifier(100+i):null;
  });
  decisions.sort((a,b)=>b.reviewed_at.localeCompare(a.reviewed_at)||b.id.localeCompare(a.id));
  const queue=[
    {id:identifier(51),plan:'Personal',currency:'USD',status:'In review',amount:'6.00',reference:'Submitted transfer'},
    {id:identifier(52),plan:'Business',currency:'USD',status:'Awaiting payment',amount:'45.00',reference:'Annual subscription'}
  ];
  function report(role,{p_start:start='2026-08-01',p_end:end='2026-08-31',p_plan:plan='',p_currency:currency='',
    p_offset:offset=0,p_detail:detail},populated=true) {
    const match=row=>populated && (!plan || plan===row.plan) && (!currency || currency===row.currency);
    const audit=decisions.filter(row=>match(row) && row.reviewed_at.slice(0,10)>=start && row.reviewed_at.slice(0,10)<=end);
    const result={role,start,end,plan,currency,as_of:'2026-08-31T13:00:00Z',currencies:['KWD','USD'],
      totals:[],trend:[],breakdown:[],audit_total:detail?audit.length:0,audit:detail?audit.slice(offset,offset+50):[]};
    for(const code of result.currencies) {
      const rows=audit.filter(r=>r.currency===code),open=queue.filter(row=>match(row)&&row.currency===code);
      if(!rows.length && !open.length)continue;
      const paid=rows.filter(row=>row.status==='Approved'&&row.amount!=='0.00');
      const income=items=>code==='KWD'?(items.length?'10.005':'0.000'):items.length*5+'.00';
      const pending=status=>open.find(row=>row.status===status);
      result.totals.push({currency:code,income:income(paid),sales:paid.length,
        in_review:pending('In review')?1:0,in_review_amount:pending('In review')?.amount||'0',
        awaiting:pending('Awaiting payment')?1:0,awaiting_amount:pending('Awaiting payment')?.amount||'0',
        declined:rows.filter(r=>r.status==='Declined').length,free:rows.filter(r=>r.amount==='0.00').length});
      if(!detail)continue;
      for(const day of new Set(paid.map(row=>row.reviewed_at.slice(0,10)))) {
        const items=paid.filter(row=>row.reviewed_at.startsWith(day));
        result.trend.push({currency:code,day,sales:items.length,income:income(items)});
      }
      for(const plan of new Set(paid.map(row=>row.plan))) {
        const group=paid.filter(row=>row.plan===plan);
        for(const purchase_type of new Set(group.map(row=>row.purchase_type))) {
          const items=group.filter(row=>row.purchase_type===purchase_type);
          result.breakdown.push({currency:code,plan,purchase_type,sales:items.length,income:income(items)});
        }
      }
    }
    return result;
  }
  return {report,invoices:[...queue,...decisions]};
}

async function checkStaffFinance({frame,doc,q,go,until,expect,resize,fits,widths,preview},ids) {
  const totals=()=>q('[data-finance-totals]')?.textContent||'';
  const links=()=>[...doc().querySelectorAll('[data-finance-audit] a[data-staff-invoice]')];
  const filters=()=>q('form[data-finance-filters]');
  const auditUrl='/admin?tab=Analytics&section=finance';
  async function checkExport() {
    // Read the generated file before the console revokes its temporary URL.
    const win=frame.contentWindow,proto=win.HTMLAnchorElement.prototype,click=proto.click;
    let download;
    try {
      proto.click=function() {
        if (!this.download) return click.call(this);
        download=win.fetch(this.href).then(response=>response.text());
      };
      q('[data-finance-export]').click();
      await until(()=>download,'The audit export did not generate a file');
      const [header,...rows]=(await download).trim().split(/\r?\n/);
      const idsInFile=new Set(rows.map(row=>row.split(',')[0]));
      expect(header.includes('Invoice ID') && rows.length===51 && idsInFile.size===51 &&
        rows.some(row=>row.includes('Transfer 800')) && rows.some(row=>row.includes("'=1+2")) &&
        rows.some(row=>row.includes('Transfer 801') && row.includes('"Personal","Monthly","New subscription"')) &&
        rows.some(row=>row.includes('Transfer 803') && row.includes('"Personal","Monthly","Renewal"')) &&
        rows.some(row=>row.includes('Declined') && row.endsWith('"14.00","0.00"')) &&
        rows.some(row=>row.includes(ids.invoice) && row.includes('10.005')),
        'CSV must include every decision once, across pages, with exact decimal amounts');
    } finally { proto.click=click; }
  }
  async function checkWidths(name) {
    await doc().fonts.ready;
    for(const width of widths) {
      await resize(width);
      expect(fits(width),name+' overflows at '+width);
      for (const el of doc().querySelectorAll('[data-finance-report] :is(input,select,button)')) {
        const bounds=el.getBoundingClientRect();
        if(!bounds.width)continue;
        expect(bounds.left>=0 && bounds.right<=width+1 && (el.labels?.length || el.textContent.trim() ||
          el.getAttribute('aria-label') || el.getAttribute('aria-labelledby')),name+' has an unnamed or clipped control at '+width);
      }
    }
  }
  document.cookie='finance_fixture=1; path=/';
  document.cookie='staff_fixture_role=Finance; path=/';
  await go('/admin?tab=Finance','Finance');
  expect(totals().includes('240.00') && totals().includes('10.005') &&
    !q('[data-finance-link],[data-finance-audit],[data-finance-export]'),'Finance needs income by currency without audit access');
  await go(auditUrl,'Analytics');
  expect(q('main [role=alert]') && !q('[data-finance-report]'),'Finance accessed the Super Admin audit by URL');

  document.cookie='staff_fixture_role=SuperAdmin; path=/';
  await go('/admin?tab=Finance','Finance');
  expect(q('[data-finance-link]') && q('[data-staff-search="Finance"]') && q('.staff-invoice-row') &&
    totals().includes('240.00') && totals().includes('10.005') && totals().includes('45.00') && totals().includes('6.00'),
    'Incomplete Finance dashboard or existing invoice controls missing');
  await checkWidths('Finance summary');
  await preview('finance-desktop',1536,924);
  await preview('finance-mobile',390,930);
  q('[data-finance-link]').click();
  await until(()=>links().length===50,'Could not open the first audit page from Finance');
  expect(filters() && q('[data-finance-chart]') && q('[data-finance-breakdown]') && q('[data-finance-export]') &&
    totals().includes('240.00') && totals().includes('10.005'),'Analytics should reconcile to the dashboard');
  expect(q('[data-finance-audit] [data-decision="Declined"]') && q('[data-finance-audit] [data-decision="No charge"]') &&
    [...doc().querySelectorAll('[data-finance-breakdown]')].some(el=>el.textContent.includes('Business') &&
      el.textContent.includes('120.00')),'Missing separate free and declined decisions or paid sales breakdown');
  const personal=[...doc().querySelectorAll('[data-finance-breakdown] li')]
    .filter(el=>el.querySelector('strong')?.textContent==='Personal');
  expect(personal.length===2 && personal.some(el=>el.textContent.includes('New subscription') && el.textContent.includes('5.00')) &&
    personal.some(el=>el.textContent.includes('Renewal') && el.textContent.includes('115.00')),
    'A Personal upgrade and its renewals must appear separately in Analytics');
  const trace=q('[data-finance-audit] details');
  trace.querySelector('summary').click();
  expect(trace.open && trace.textContent.includes(links()[0].dataset.staffInvoice) &&
    trace.textContent.includes('26000000-0000-4000-a000-000000000002'),'Audit IDs lost the invoice or reviewer');
  await checkWidths('Finance analytics');
  trace.open=false;
  await preview('finance-analytics-desktop',1536,1160);
  const bar=q('[data-finance-bar]');
  bar.click();
  expect(bar.closest('[data-finance-chart]').textContent.includes(bar.getAttribute('aria-label')),
    'Selecting an income bar should show its exact period and amount');
  await checkExport();
  q('[data-finance-page="50"]').click();
  await until(()=>links().length===1 && links()[0].dataset.staffInvoice.endsWith('0800'),'Missing second audit page');
  expect(totals().includes('240.00') && totals().includes('10.005'),'Paging changed the report totals');
  function filter(day) {
    const form=filters();
    for (const [key,value] of Object.entries({start:day,end:day,plan:'Family',currency:'KWD'})) {
      form.elements[key].value=value;
      expect(form.elements[key].value===value,'Missing '+key+' report option');
    }
    form.requestSubmit();
  }
  filter('2026-08-02');
  await until(()=>!links().length && q('[data-finance-audit]')?.textContent.includes('No decisions'),
    'Payment date counted as the approval date or empty audit missing');
  expect(q('[data-finance-export]')?.disabled,'An empty audit should disable the export');
  filter('2026-08-04');
  await until(()=>links().length===1 && links()[0].dataset.staffInvoice===ids.invoice,'Filtered audit missing the approved invoice');
  expect(totals().includes('10.005') && !totals().includes('USD') && filters().elements.plan.value==='Family' &&
    filters().elements.currency.value==='KWD','Currency or plan filter lost on the audit page');
  links()[0].click();
  await until(()=>q('[data-staff-detail]')?.textContent.includes('Rhea Reviewer'),'Audit link did not open the reviewed invoice');
  frame.contentWindow.history.back();
  await until(()=>links().length===1 && links()[0].dataset.staffInvoice===ids.invoice &&
    filters().elements.start.value==='2026-08-04','Back lost the selected audit period');
  await go('/admin?tab=Analytics','Analytics');
  expect(q('[data-finance-link]') && q('.staff-mix-key') && !q('[data-finance-audit]'),'Analytics overview lost its finance link or existing metrics');
  document.cookie='finance_fixture=; path=/; max-age=0';
}

module.exports={financeFixture,checkStaffFinance};

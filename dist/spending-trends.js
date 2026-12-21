'use strict';

// Work only with records already available to this report. The monthly
// overview uses due dates. A payment here belongs to the date it was made.
const spendingTrends = (() => {
  const title=new Intl.DateTimeFormat('en-GB',{month:'short',year:'numeric',timeZone:'UTC'});
  const label=month=>title.format(new Date(month+'-01T00:00:00Z'));
  const range=(start,end)=>{
    const first=Number(start.slice(-2)),last=Number(end.slice(-2));
    return (first===last?last:first+'–'+last)+' '+label(end.slice(0,7));
  };
  const boundary=(month,offset,day)=>{
    const d=new Date(month+'-01T00:00:00Z');
    d.setUTCMonth(d.getUTCMonth()+offset,day);
    return d.toISOString().slice(0,10);
  };
  const earlier=(a,b)=>a<b?a:b;

  function periods(end,from) {
    const month=end.slice(0,7), months=[];
    for(let i=-5;i<=0;i++) {
      const first=boundary(month,i,1),last=boundary(month,i+1,0);
      const start=from>first?from:first, stop=earlier(end,last);
      if(start<=stop)months.push({month:first.slice(0,7),start,stop,full:start===first&&stop===last});
    }
    return months;
  }

  function series(period,rows,code) {
    const months=period.map(p=>({...p,paid:0n}));
    const byMonth=new Map(months.map(p=>[p.month,p]));
    const current=months.at(-1),previous=months.at(-2);
    // Compare closed calendar months in full. For an open month, use
    // matching days in both periods, even at a February/March boundary.
    const comparable=previous?.full;
    const cutoff=comparable&&!current.full?earlier(current.stop.slice(-2),previous.stop.slice(-2)):null;
    let recent=0n,prior=0n;
    for(const row of rows) {
      const bucket=byMonth.get(row.date?.slice(0,7));
      if(!bucket||row.date<bucket.start||row.date>bucket.stop)continue;
      const amount=minorUnits(row.amount,code);
      bucket.paid+=amount;
      if(cutoff && row.date.slice(-2)>cutoff)continue;
      if(bucket===current)recent+=amount;
      if(bucket===previous)prior+=amount;
    }
    const dates=p=>range(p.start,cutoff?p.month+'-'+cutoff:p.stop);
    return {months,comparison:comparable?{recent,prior,current:dates(current),previous:dates(previous)}:null};
  }
  const amount=(units,code)=>safe(money(decimalAmount(units,code),code));
  function difference(recent,prior,code) {
    if(recent===prior)return 'No change';
    const delta=recent-prior,absolute=delta<0n?-delta:delta;
    const change=amount(absolute,code)+(delta>0n?' more':' less');
    if(!prior)return change;
    const tenths=(absolute*1000n+prior/2n)/prior;
    const percentage=tenths===0n?'&lt;0.1':String(tenths/10n)+(tenths%10n?'.'+tenths%10n:'');
    return change+' ('+percentage+'%)';
  }
  function chart(code,period,rows) {
    const {months,comparison:c}=series(period,rows,code);
    const max=months.reduce((peak,p)=>peak>p.paid?peak:p.paid,0n);
    if(!max)return '';
    const summary=c?'<dl class="trend-comparison">'+
      '<div><dt>'+c.current+'</dt><dd>'+amount(c.recent,code)+'</dd></div>'+
      '<div><dt>'+c.previous+'</dt><dd>'+amount(c.prior,code)+'</dd></div>'+
      '<div><dt>Change</dt><dd>'+difference(c.recent,c.prior,code)+'</dd></div></dl>':
      '<p>Include the full previous month in your date range to compare spending.</p>';
    const bars=months.map(p=>{
      const width=Number(p.paid*10000n/max)/100;
      const caption=p.full?label(p.month):range(p.start,p.stop);
      return '<li data-trend-month="'+p.month+'"><time datetime="'+p.month+'">'+caption+'</time>'+
        '<span aria-hidden="true"><i style="width:'+width+'%"></i></span><b>'+amount(p.paid,code)+'</b></li>';
    }).join('');
    return '<div class="trend-series" data-trend-currency="'+safe(code)+'">'+
      '<div><h3>'+safe(code)+' · Month comparison</h3>'+summary+'</div>'+
      '<figure><figcaption>Monthly totals in '+safe(code)+'</figcaption><ol role="list">'+bars+'</ol></figure></div>';
  }
  function panel(note,body) {
    return '<section class="panel spending-trends" aria-labelledby="spending-trends-title">'+
      '<h2 id="spending-trends-title">Spending trends</h2><p>'+note+'</p>'+body+'</section>';
  }
  function customer(scope,month,code,day) {
    const w=scope.w;
    if(!['Personal','Family'].includes(w.kind) || (w.kind==='Family'&&!scope.role) ||
      !/^\d{4}-(0[1-9]|1[0-2])$/.test(month))return '';
    if(month>day.slice(0,7))return panel('Choose this month or an earlier month to compare payments.','');
    const period=periods(earlier(day,boundary(month,1,0)));
    const ids=new Set(scope.bills.filter(b=>b.currency===code&&(!b.workspace_id||b.workspace_id===w.id)).map(b=>b.id));
    const rows=[];
    for(const p of scope.payments) {
      if(!ids.has(p.bill_id)||p.voided_at||p.reversed_at)continue;
      if((p.workspace_id&&p.workspace_id!==w.id)||(p.bills?.workspace_id&&p.bills.workspace_id!==w.id))continue;
      rows.push({date:p.paid_date,amount:p.amount});
    }
    const body=chart(code,period,rows)||'<p>No payments in '+safe(code)+' from '+label(period[0].month)+' to '+label(month)+'.</p>';
    return panel('Six months of '+(w.kind==='Family'?'family':'personal')+
      ' payments and purchases by date paid. The overview above groups payments by due date.',body);
  }
  function business(report) {
    const {filters,asOf}=report;
    const period=periods(earlier(filters.to||asOf,asOf),filters.from);
    const grouped=new Map();
    for(const row of report.rows) {
      if(!/^(payment|fee)\//.test(row.key)||row.status!=='Paid'||row.raw?.voided_at||row.raw?.reversed_at)continue;
      if(!grouped.has(row.currency))grouped.set(row.currency,[]);
      grouped.get(row.currency).push(row);
    }
    const body=[...grouped.keys()].sort().map(code=>chart(code,period,grouped.get(code))).join('');
    return panel('Payments and transfer fees by date paid. Your report filters apply to the last six calendar months ending '+
      (filters.to&&filters.to<asOf?'on '+safe(filters.to):'today')+'.',
      body||'<p>No payments or fees match these dates and filters.</p>');
  }
  return {customer,business};
})();

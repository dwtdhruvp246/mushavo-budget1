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
      const amount=row.paid??minorUnits(row.amount,code);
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
  // The controls in each Reports view work on its already-authorised rows.
  // Keep the snapshot in memory only. No names or identifiers in control values.
  const views=new WeakMap();
  let chartNumber=0;
  const colours=['#007967','#435AC1','#BC5418','#893BA9','#15739F','#AF395E','#497125','#64748B','#876705','#3B5177','#9F4039','#256949'];
  const groups={category:'Category',name:'Bill or purchase',month:'Month paid',type:'Type',method:'Payment method',
    payer:'Paid by',source:'Source'};
  const shortDay=new Intl.DateTimeFormat('en-GB',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'});
  const dayLabel=day=>shortDay.format(new Date(day+'T00:00:00Z'));

  function payerLabels(rows) {
    const names=new Map(),counts=new Map(),used=new Set();
    for(const r of rows)if(!names.get(r.person))names.set(r.person,r.payer);
    for(const [person,value] of names) {
      const name=value||'Name not recorded';
      let n=counts.get(name)||0,display;
      do {
        n++;
        display=name+(n>1?' ('+n+')':'');
      } while(used.has(display));
      counts.set(name,n);
      used.add(display);
      names.set(person,display);
    }
    for(const r of rows)r.payer=names.get(r.person);
  }
  function portion(value,total) {
    const n=(value*1000n+total/2n)/total;
    if(n===0n)return '&lt;0.1%';
    if(n===1000n&&value<total)return '&gt;99.9%';
    return String(n/10n)+(n%10n?'.'+n%10n:'')+'%';
  }
  // Limit the number of slices without dropping money. Keep time in order.
  function breakdown(view) {
    const {code,period,category,payer,group}=view.state;
    const from=view.month?boundary(view.month,1-Number(period),1):view.from;
    const values=new Map();
    let count=0,total=0n;
    for(const r of view.rows) {
      if(r.currency!==code || (from&&r.date<from) || (category&&r.category!==view.categories[category-1]) ||
        (payer&&r.payer!==view.people[payer-1]))continue;
      const key=group==='month'?r.date.slice(0,7):r[group]||'Not recorded';
      values.set(key,(values.get(key)||0n)+r.paid);
      total+=r.paid;
      count++;
    }
    const time=group==='month',limit=time?colours.length:8;
    const items=[...values].map(([key,paid])=>({key,paid}));
    items.sort((a,b)=>time||a.paid===b.paid?a.key.localeCompare(b.key):a.paid>b.paid?-1:1);
    if(items.length>limit) {
      const rest=time?items.splice(0,items.length-limit+1):items.splice(limit-1);
      const paid=rest.reduce((sum,r)=>sum+r.paid,0n);
      if(time)items.unshift({name:'Before '+label(items[0].key),paid});
      else items.push({name:'Other ('+rest.length+' groups)',paid});
    }
    return {items:items.map((r,i)=>({...r,name:r.name||(time?label(r.key):r.key),
      colour:colours[i],share:portion(r.paid,total)})),total,count,from};
  }

  function pie(items,total) {
    const point=(value,radius,divisor=total)=>{
      const angle=Number(value*1000000000000n/divisor)/1e12*Math.PI*2;
      return [radius*Math.sin(angle),-radius*Math.cos(angle)];
    };
    let start=0n;
    return '<svg class="sc-pie" viewBox="-102 -102 204 204" aria-hidden="true">'+items.map(r=>{
      const end=start+r.paid;
      const title='<title>'+safe(r.name)+' · '+r.share+'</title>';
      const shape=items.length===1?'<circle r="100" fill="'+r.colour+'">'+title+'</circle>':
        '<path fill="'+r.colour+'" d="M0 0 L'+point(start,100).join(' ')+' A100 100 0 '+
        (2n*r.paid>total?1:0)+' 1 '+point(end,100).join(' ')+' Z">'+title+'</path>';
      const [x,y]=point(start+end,items.length===1?0:66,2n*total);
      start=end;
      return shape+(r.paid*9n>=total?'<text x="'+x+'" y="'+y+'">'+r.share+'</text>':'');
    }).join('')+'</svg>';
  }
  function result(view) {
    const {kind,code,group}=view.state;
    const {items,total,count,from}=breakdown(view);
    const dates=from?dayLabel(from)+' – '+dayLabel(view.to):'Through '+dayLabel(view.to);
    const scope=[groups[group],dates,view.categories[view.state.category-1],view.people[view.state.payer-1]].filter(Boolean);
    if(!count)return '<p class="sc-empty">No spending matches these filters. Try another date range or category.</p>';
    const peak=items.reduce((highest,r)=>r.paid>highest?r.paid:highest,0n);
    const bars=kind==='bar';
    return '<div class="sc-summary"><div><span>Paid in '+safe(code)+'</span><strong data-chart-total>'+
      amount(total,code)+'</strong></div><div>'+safe(scope.join(' · '))+'<br>'+count+(count===1?' payment':' payments')+
      '</div></div><div class="sc-visual" data-chart-visual="'+kind+'">'+(bars?'':pie(items,total))+
      '<ol role="list" aria-label="Spending by '+groups[group].toLowerCase()+'">'+items.map(r=>{
        const width=Number(r.paid*100000n/peak)/1000;
        const colour='style="background-color:'+r.colour+'"';
        return '<li><span class="sc-key"><i aria-hidden="true" '+colour+'></i><span>'+safe(r.name)+'</span></span>'+
          '<span class="sc-value"><b>'+amount(r.paid,code)+'</b><span>'+r.share+'</span></span>'+
          (bars?'<span aria-hidden="true" class="sc-track"><i style="width:'+width+'%;background-color:'+r.colour+'"></i></span>':'')+'</li>';
      }).join('')+'</ol></div>';
  }

  function chartPanel(scope,rows,{code,month,from,to,business=false}) {
    const family=scope?.w.kind==='Family';
    const codes=[...new Set(rows.map(r=>r.currency))].sort();
    if(!code||business&&!codes.includes(code))code=codes[0]||code;
    const keys=business?['category','type','source','month']:['category','name','type','month','method'];
    if(family){payerLabels(rows);keys.push('payer');}
    const list=key=>[...new Set(rows.map(r=>r[key]))].sort((a,b)=>a.localeCompare(b));
    const categories=list('category'),people=family?list('payer'):[];
    const defaults={kind:'pie',period:'1',group:'category',category:'',payer:'',code};
    const view={number:String(++chartNumber),month,from,to,rows,categories,people,defaults,state:{...defaults}};
    if(scope?.w) {
      const {w,role,userId,bills,payments,businessBook}=scope,{id,kind}=w,readRole=businessBook?.read_role;
      view.current=()=>scope.w===w&&w.id===id&&w.kind===kind&&!w.suspended&&scope.userId===userId&&
        (!userId||session?.user?.id===userId)&&scope.role===role&&scope.bills===bills&&scope.payments===payments&&
        scope.businessBook===businessBook&&businessBook?.read_role===readRole&&
        (kind!=='Personal'||!globalThis.reportsTrial||globalThis.reportsTrial.allowed(scope));
      views.set(scope,view);
    }
    const select=(key,title,options)=>'<label>'+title+'<select data-chart-field="'+key+'">'+options.map(([value,text])=>
      '<option value="'+safe(value)+'"'+(value===defaults[key==='currency'?'code':key]?' selected':'')+'>'+safe(text)+'</option>').join('')+'</select></label>';
    const options=(all,names)=>[['',all],...names.map((name,i)=>[String(i+1),name])];
    const toggle=(kind,text,path)=>'<button type="button" data-chart-kind="'+kind+'" aria-pressed="'+(kind==='pie')+
      '"><svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18"><path d="'+path+'"/></svg>'+text+'</button>';
    return '<section class="panel spending-charts" data-report-charts="'+view.number+'" aria-labelledby="sc-title">'+
      '<div class="sc-heading"><h2 id="sc-title">Spending breakdown</h2><div class="sc-toggle" role="group" aria-label="Chart type">'+
      toggle('pie','Pie','M10 3a9 9 0 1 0 11 11H10Z M14 2v8h8a9 9 0 0 0-8-8Z')+
      toggle('bar','Bar','M3 20h18 M5 16V9h2v7Z M11 16V3h2v13Z M17 16v-5h2v5Z')+'</div></div>'+
      '<p>'+(business?'Payments and transfer fees matching your report filters.':'Payments and purchases by date paid in '+safe(code)+'.')+
      ' These controls change only this chart.</p><div class="sc-controls">'+
      (business?(codes.length>1?select('currency','Currency',codes.map(c=>[c,c])):''):
      select('period','Period',['1','3','6','12'].map(n=>[n,n==='1'?label(month):n+' months to '+label(month)])))+
      select('group','Group by',keys.map(k=>[k,groups[k]]))+
      select('category','Category',options('All categories',categories))+
      (family?select('payer','Paid by',options('Everyone',people)):'')+
      '<button type="button" data-chart-reset>Reset chart</button></div>'+
      '<div data-chart-result aria-live="polite" aria-atomic="true">'+result(view)+'</div></section>';
  }
  function update(event) {
    const control=event.target.closest?.(event.type==='change'?'[data-chart-field]':'[data-chart-kind],[data-chart-reset]');
    const panel=control?.closest('[data-report-charts]');
    if(!panel?.isConnected)return;
    const view=views.get(data);
    if(!view||panel.dataset.reportCharts!==view.number||!view.current()||
      (typeof selectedTab==='function'&&selectedTab()!=='Reports')) {
      panel.textContent='This report has changed. Reopen Reports to refresh the chart.';
      return;
    }
    const reset=control.hasAttribute('data-chart-reset');
    if(reset)view.state={...view.defaults};
    if(control.dataset.chartKind)view.state.kind=control.dataset.chartKind;
    for(const select of panel.querySelectorAll('[data-chart-field]')) {
      const field=select.dataset.chartField,key=field==='currency'?'code':field;
      if(reset)select.value=view.defaults[key];
      else view.state[key]=select.value;
    }
    for(const button of panel.querySelectorAll('[data-chart-kind]'))
      button.setAttribute('aria-pressed',String(button.dataset.chartKind===view.state.kind));
    panel.querySelector('[data-chart-result]').innerHTML=result(view);
  }
  if(typeof document!=='undefined') {
    document.addEventListener('change',update);
    document.addEventListener('click',update);
  }

  function customer(scope,month,code,day) {
    const w=scope.w;
    if(w.suspended || !['Personal','Family'].includes(w.kind) || (w.kind==='Family'&&!scope.role) ||
      !/^\d{4}-(0[1-9]|1[0-2])$/.test(month))return '';
    if(month>day.slice(0,7))return panel('Choose this month or an earlier month to compare payments.','');
    const period=periods(earlier(day,boundary(month,1,0)));
    const bills=new Map(scope.bills.filter(b=>b.currency===code&&(!b.workspace_id||b.workspace_id===w.id)).map(b=>[b.id,b]));
    const rows=[],first=boundary(month,-11,1),to=period.at(-1).stop;
    for(const p of scope.payments) {
      const b=bills.get(p.bill_id);
      if(!b||p.voided_at||p.reversed_at||!p.paid_date||p.paid_date<first||p.paid_date>to)continue;
      if((p.workspace_id&&p.workspace_id!==w.id)||(p.bills?.workspace_id&&p.bills.workspace_id!==w.id))continue;
      const paid=minorUnits(p.amount,code);
      if(paid>0n)rows.push({date:p.paid_date,paid,currency:code,category:b.category||'Uncategorised',
        name:b.name,type:b.purchase?'Purchase':'Bill',method:p.method,payer:p.payer_name,
        person:p.payer||'legacy/'+(p.payer_name||'')});
    }
    const body=chart(code,period,rows)||'<p>No payments in '+safe(code)+' from '+label(period[0].month)+' to '+label(month)+'.</p>';
    return chartPanel(scope,rows,{code,month,to})+panel('Six months of '+(w.kind==='Family'?'family':'personal')+
      ' payments and purchases by date paid. The overview above groups payments by due date.',body);
  }
  function business(report) {
    const {filters,asOf}=report;
    const to=earlier(filters.to||asOf,asOf),period=periods(to,filters.from);
    const grouped=new Map(),rows=[];
    const scope=typeof data==='undefined'?null:data;
    for(const row of report.rows) {
      if(!/^(payment|fee)\//.test(row.key)||row.status!=='Paid'||row.raw?.voided_at||row.raw?.reversed_at)continue;
      if(!row.date||row.date>to||filters.from&&row.date<filters.from)continue;
      const paid=minorUnits(row.amount,row.currency);
      if(paid<=0n)continue;
      const entry={currency:row.currency,date:row.date,category:row.category||'Uncategorised',type:row.type,source:row.source,paid};
      rows.push(entry);
      if(!grouped.has(row.currency))grouped.set(row.currency,[]);
      grouped.get(row.currency).push(entry);
    }
    const body=[...grouped.keys()].sort().map(code=>chart(code,period,grouped.get(code))).join('');
    return chartPanel(scope,rows,{code:filters.currency||scope?.w.currency,from:filters.from,to,business:true})+
      panel('Payments and transfer fees by date paid. Your report filters apply to the last six calendar months ending '+
      (filters.to&&filters.to<asOf?'on '+safe(filters.to):'today')+'.',
      body||'<p>No payments or fees match these dates and filters.</p>');
  }
  return {customer,business};
})();

'use strict';

const staffGroups = [
  {label:'Overview', tabs:['Dashboard','Analytics']},
  {label:'Management', tabs:['Workspaces','Users','Plans']},
  {label:'Operations', tabs:['Finance','Enquiries','Support']},
  {label:'Configuration', tabs:['Payment Methods','Settings']}
];
const serviceSources = [
  {key:'enquiries',tab:'Enquiries',label:'Enquiries',queue:'New enquiries',tone:'mint'},
  {key:'tickets',tab:'Support',label:'Tickets',queue:'Open tickets',tone:'blue'},
  {key:'invoices',tab:'Finance',label:'Invoices',queue:'Invoices in review',tone:'amber'}
];
const staffDescriptions = {
  Analytics: 'Compare workspace activity or review subscription sales.',
  Workspaces: 'Review workspace details, plans and members.',
  Users: 'Check account access and workspace memberships.',
  Plans: 'Manage plan availability and published prices.',
  Finance: 'Track subscription income and review payments.',
  Enquiries: 'Review messages from the contact form.',
  Support: 'Read and respond to customer tickets.',
  'Payment Methods': 'Manage payment instructions by country.',
  Settings: 'Manage Android updates, announcements and your notification preferences.'
};
const workspaceTones = {Personal:'var(--kind-personal)', Family:'var(--kind-family)', Business:'var(--kind-business)'};
const utcDay = 86400000;
const staffNumber = new Intl.NumberFormat(undefined,{maximumFractionDigits:0});
const staffUtcDate = new Intl.DateTimeFormat(undefined,{day:'numeric',month:'short',timeZone:'UTC'});
const staffPageSize = 50;
const staffCacheMs = 30000;
let staffRequest = 0;
let staffPageRead;

function permittedStaffTabs(role) {
  if (role==='Super Admin') return staffGroups.flatMap(group=>group.tabs);
  if (role==='Support') return ['Dashboard','Enquiries','Support'];
  return role==='Finance' ? ['Dashboard','Finance'] : [];
}
function staffHref(tab, record='', offset=0, paymentsOffset=0) {
  const params = new URLSearchParams({tab});
  if (record) params.set('record',record);
  if (offset) params.set('offset',String(offset));
  if (paymentsOffset) params.set('payments',String(paymentsOffset));
  return '/admin?'+params;
}
function staffHeader(now=new Date(), role='') {
  const date = new Intl.DateTimeFormat(undefined,{weekday:'short',day:'numeric',month:'long',year:'numeric'}).format(now);
  return `<a class="pub-skip" href="#staff-content">Skip to content</a>
    <header class="staff-header"><div class="staff-header-inner">
      <span class="staff-identity"><img src="/assets/mushavo-budget-wb2.png" width="180" height="180" alt="Mushavo Budget">
        <span><strong>Platform Admin</strong>${role?`<small class="staff-header-role">${safe(role)}</small>`:''}</span></span>
      <div class="staff-header-actions"><time class="staff-today" datetime="${now.toISOString()}">${safe(date)}</time>
        ${permittedStaffTabs(role).length?staffBell.header():''}
        <button type="button" data-signout>Sign out</button></div>
    </div></header>`;
}
function staffLayout(role, allowed, tab, body, now, customer) {
  const displayName=accountDisplayName(session.user);
  const nav=staffGroups.map(group=>{
    const tabs=group.tabs.filter(item=>allowed.includes(item));
    if(!tabs.length)return '';
    return `<div class="staff-nav-group"><span class="staff-nav-caption">${group.label}</span>${tabs.map(item=>
      `<a href="${staffHref(item)}"${item===tab?' aria-current="page"':''}>${staffIcon(item)}<span>${item}</span></a>`).join('')}</div>`;
  }).join('');
  return `<div class="staff-app">${staffHeader(now, role)}
    <div class="staff-layout"><aside class="staff-sidebar" aria-label="Platform administration">
      <div class="staff-sidebar-title"><h2>Navigation</h2>
        <button class="staff-menu-toggle" type="button" aria-expanded="false" aria-controls="staff-sections">
          ${staffIcon('menu')}Menu<span class="staff-menu-section">${safe(tab)}</span></button></div>
      <nav id="staff-sections" aria-label="Admin sections">${customer ? accountSwitchLink(false) : ''}${nav}
        <div class="staff-account"><span class="staff-avatar" aria-hidden="true">${safe(accountInitials(displayName))}</span>
          <strong dir="auto">${displayText(displayName)}</strong><span class="staff-role">${safe(role)}</span>
          ${appVersionLabel()}</div>
        ${globalThis.mushavoTheme?.control()||''}
        <button type="button" data-staff-authenticator>Sign-in security</button>
      </nav></aside>
      <main class="staff-content" id="staff-content" data-staff-page="${safe(tab)}" tabindex="-1">
        <div class="staff-page-head"><div class="staff-page-info"><h1>${safe(tab)}</h1>
          <p class="staff-description">${allowed.includes(tab) ? safe(staffDescriptions[tab] || '') : ''}</p></div>
          <button class="staff-refresh" type="button" data-staff-refresh>${staffIcon('refresh')}Refresh</button></div>
        <div class="staff-dashboard-body">${body}</div>
      </main></div></div>`;
}
function staffNotice(error) {
  const body=error
    ? `<h1>Unable to open this section</h1><p role="alert">${safe(error.message)}</p>
        <button type="button" data-staff-refresh>Try again</button> <a class="btn" href="/admin">Open dashboard</a>`
    : '<p role="status">Loading staff console…</p>';
  return `<div class="staff-app">${staffHeader()}<main class="staff-notice" id="staff-content" tabindex="-1">${body}</main></div>`;
}

function firstUtcDay(now, days) {
  return Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),now.getUTCDate())-(days-1)*utcDay;
}
function staffMetric(label,count,tab,tone) {
  return `<a class="card staff-metric" data-tone="${tone}" href="${staffHref(tab)}">
    <span class="staff-metric-top"><span class="staff-metric-icon">${staffIcon(tab)}</span>
      <span class="staff-metric-label">${safe(label)}</span></span>
    <strong class="staff-value">${staffNumber.format(count)}</strong></a>`;
}
function overviewMetrics(data) {
  const w=data.workspaces;
  const cards=w ? [
    staffMetric('Total workspaces',w.total,'Workspaces','navy'),
    staffMetric('Customer accounts',w.customers,'Users','mint'),
    staffMetric('Published prices',w.prices,'Plans','blue')
  ] : data.services.map(s=>staffMetric(s.queue,s.count,s.tab,s.tone));
  return `<div class="staff-metrics">${cards.join('')}</div>`;
}
function staffPanelHead(title,sub='',control='') {
  return `<header class="staff-panel-head"><div><h2>${safe(title)}</h2>${sub?`<p>${safe(sub)}</p>`:''}</div>${control}</header>`;
}
function workspaceMix(w) {
  let end=0;
  const bands=w.mix.filter(row=>row.count>0).map(({kind,count})=>{
    const start=end;
    end+=count*100/w.total;
    return `${workspaceTones[kind]} ${start}% ${end}%`;
  });
  const ring=bands.length?'conic-gradient('+bands.join(',')+')':'var(--admin-soft-line)';
  const rows=w.mix.map(({kind,count})=>{
    const pct=w.total?new Intl.NumberFormat(undefined,{style:'percent',maximumFractionDigits:1}).format(count/w.total):'—';
    return `<li data-kind="${kind.toLowerCase()}"><i data-kind="${kind.toLowerCase()}" aria-hidden="true"></i>
      <span>${safe(kind)}</span><b data-count>${staffNumber.format(count)}</b><small>${pct}</small></li>`;
  });
  return `<article class="staff-panel">${staffPanelHead('Workspace mix','Current share by workspace type')}
    <div class="staff-mix-content"><div class="staff-ring" style="--ring:${ring}" aria-hidden="true">
      <span><strong>${staffNumber.format(w.total)}</strong><small>${w.total===1?'workspace':'workspaces'}</small></span></div>
      <ul class="staff-mix-key" aria-label="Workspace counts and percentages">${rows.join('')}</ul></div></article>`;
}
const activityPeriods=new Map([
  ['24h','Last 24 hours'],['today','Today'],['yesterday','Yesterday'],
  ['week','This week'],['7','Last 7 days'],['month','This month'],['last-month','Last month'],
  ['30','Last 30 days'],['90','Last 90 days'],['year','This year']
]);
function activityPeriod(value=new URLSearchParams(location.search).get('period')) {
  return activityPeriods.has(String(value))?String(value):'7';
}
// Use the server snapshot for both the latest instant and every calendar boundary.
function staffActivityBuckets(services,now,value) {
  const period=activityPeriod(value),year=now.getUTCFullYear(),month=now.getUTCMonth();
  const today=firstUtcDay(now,1);
  const bin=(start,end)=>({start,end,counts:services.map(()=>0),total:0});
  let bins,rows,index;
  if (period==='24h') {
    const start=now.getTime()-utcDay,step=utcDay/6;
    bins=Array.from({length:6},(_,i)=>bin(start+i*step,start+(i+1)*step));
    rows=s=>s.extended?.hours;
    index=row=>row.slot;
  } else if (period==='year') {
    bins=Array.from({length:month+1},(_,i)=>bin(Date.UTC(year,i,1),Math.min(today,Date.UTC(year,i+1,0))));
    rows=s=>s.extended?.months;
    index=row=>{
      const start=Date.parse(row.month+'T00:00:00Z');
      return bins.findIndex(b=>b.start===start);
    };
  } else {
    let start=today,end=today;
    switch (period) {
      case 'yesterday': start=end=today-utcDay; break;
      case 'week': start=today-((now.getUTCDay()+6)%7)*utcDay; break;
      case 'month': start=Date.UTC(year,month,1); break;
      case 'last-month': start=Date.UTC(year,month-1,1); end=Date.UTC(year,month,0); break;
      case 'today': break;
      default: start=firstUtcDay(now,Number(period));
    }
    const days=1+(end-start)/utcDay,span=days<=7?1:days<=31?5:15;
    bins=Array.from({length:Math.ceil(days/span)},(_,i)=>
      bin(start+i*span*utcDay,Math.min(end,start+((i+1)*span-1)*utcDay)));
    rows=s=>period==='7'||period==='30'?s.buckets:s.extended?.days;
    index=row=>{
      const day=Date.parse(row.day+'T00:00:00Z');
      return day<=end?Math.floor((day-start)/(span*utcDay)):-1;
    };
  }
  for (const [i,service] of services.entries()) {
    const entries=rows(service);
    if (!Array.isArray(entries)) return null; // An older snapshot has no extended counts.
    for (const row of entries) {
      const target=bins[index(row)];
      if (!target) continue;
      target.counts[i]+=row.count;
      target.total+=row.count;
    }
  }
  return bins;
}
function chartScale(max) {
  if(max<=4)return Math.max(2,Math.ceil(max/2)*2);
  const unit=10**Math.floor(Math.log10(max));
  const halfUnit=Math.max(2,unit);
  return Math.ceil(max/halfUnit)*halfUnit;
}
function activityChart(data,value) {
  const {services,now}=data;
  const period=activityPeriod(value),bins=staffActivityBuckets(services,now,period);
  const picker=`<label class="staff-period"><span class="pub-sr-only">Activity period</span>
    <select data-period>${[...activityPeriods].map(([key,label])=>`<option value="${key}"${key===period?' selected':''}>${label}</option>`).join('')}</select></label>`;
  const panel='<article class="staff-panel staff-activity" data-staff-chart aria-label="Service activity">';
  if (!bins) return panel+staffPanelHead('Service activity','',picker)+
    '<p class="staff-empty-chart" role="status">Activity is unavailable for this period. Refresh or choose another period.</p></article>';
  const total=bins.reduce((n,b)=>n+b.total,0);
  const scale=chartScale(Math.max(...bins.map(b=>b.total)));
  const hourly=period==='24h',monthly=period==='year';
  const time=ms=>new Date(ms).toISOString().slice(11,16);
  const date=ms=>staffUtcDate.format(ms)+(hourly?' '+time(ms):'');
  const range=(start,end)=>date(start)+(start===end?'':' – '+date(end));
  const first=bins[0].start,last=bins[bins.length-1].end;
  const span=range(first,last)+(monthly?' '+now.getUTCFullYear():'')+' UTC';
  const group=hourly?'4-hour totals':monthly?'Monthly totals':period==='90'?'15-day totals':
    bins[0].end!==bins[0].start?'5-day groups':'Daily totals';
  const bars=bins.map(bin=>{
    const caption=range(bin.start,bin.end)+' UTC. '+services.map((s,i)=>s.label+' '+bin.counts[i]).join(', ')+'.';
    return `<li class="staff-column" title="${safe(caption)}"><span class="pub-sr-only">${safe(caption)}</span>
      <div class="staff-stack" style="--height:${bin.total*100/scale}%" aria-hidden="true">
      ${services.map((s,i)=>bin.counts[i]?`<i data-series="${s.key}" style="--part:${bin.counts[i]*100/bin.total}%"></i>`:'').join('')}</div></li>`;
  }).join('');
  const monthName=monthly && new Intl.DateTimeFormat(undefined,{month:'short',timeZone:'UTC'});
  const ticks=bins.map(({start},i)=>{
    const label=hourly?time(start):monthly?monthName.format(start):date(start);
    const key=i===0||i===bins.length-1||i===Math.floor(bins.length/2);
    return `<span${key?' class="staff-key-tick"':''}>${safe(label)}</span>`;
  }).join('');
  const legend=services.map((s,i)=>{
    const count=bins.reduce((n,b)=>n+b.counts[i],0);
    return `<span><i data-series="${s.key}"></i>${s.label} <b>${staffNumber.format(count)}</b></span>`;
  }).join('');
  return `${panel}
    ${staffPanelHead('Service activity',span+' · '+group,picker)}
    <div class="staff-chart-top"><span class="staff-chart-total" role="status"><b>${staffNumber.format(total)}</b><span>${total===1?'new record':'new records'}</span></span>
      <div class="staff-legend">${legend}</div></div>
    <div class="staff-plot"><div class="staff-axis" aria-hidden="true"><span>${staffNumber.format(scale)}</span><span>${staffNumber.format(scale/2)}</span><span>0</span></div>
      <ol class="staff-bars" style="--bins:${bins.length}" aria-label="${safe(span)}">${bars}</ol>
      ${total?'':'<p class="staff-empty-chart">No new activity in this period.</p>'}</div>
    <div class="staff-chart-dates" style="--bins:${bins.length}" aria-hidden="true">${ticks}</div>
  </article>`;
}
function workQueues(services) {
  return `<article class="staff-panel">${staffPanelHead('Work queues','Items awaiting a staff response')}
    <div class="staff-queue-list">${services.map(s=>`<a class="staff-queue" href="${staffHref(s.tab)}">
      <span class="staff-queue-icon" data-tone="${s.tone}">${staffIcon(s.tab)}</span><span>${s.queue}</span>
      <strong>${staffNumber.format(s.count)}</strong></a>`).join('')}</div></article>`;
}
function workspaceDirectoryRow(row,offset=0,full=false) {
  const email=full && row.email?'<bdi>'+displayText(row.email)+'</bdi>':'';
  return `<tr class="${full?'entry ':''}staff-record-row">
    <th scope="row" data-label="Workspace">${staffRecordLink('Workspaces',row.wid,row.workspace,offset)}</th>
    <td data-label="Type">${safe(row.kind)}</td>
    <td data-label="Plan"><span class="staff-plan">${safe(row.plan)}</span></td>
    ${full?`<td data-label="Email">${email}</td>`:''}</tr>`;
}
function workspaceDirectoryTable(rows,full=false) {
  return `<div class="staff-directory"><table class="staff-table${full?' staff-directory-full':''}" aria-label="Workspace directory">
    <thead><tr><th scope="col">Workspace</th><th scope="col">Type</th><th scope="col">Plan</th>${full?'<th scope="col">Email</th>':''}</tr></thead>
    <tbody>${rows}</tbody></table></div>`;
}
function directoryPreview(w) {
  const link=`<a class="staff-panel-link" href="${staffHref('Workspaces')}">View directory</a>`;
  const rows=w.directory.map(row=>workspaceDirectoryRow(row)).join('');
  return `<article class="staff-panel">${staffPanelHead('Workspace directory','',link)}
    ${rows?workspaceDirectoryTable(rows):'<p class="staff-empty">Workspaces will appear here when created.</p>'}</article>`;
}
function latestActivity(data) {
  const records=data.services.flatMap(s=>s.recent.map(record=>({
    tab:s.tab,id:s.tab==='Finance'?record.id:null,tone:s.tone,kind:s.label,date:Date.parse(record.created_at),title:record.title||s.label
  }))).filter(r=>Number.isFinite(r.date)).sort((a,b)=>b.date-a.date).slice(0,5);
  return `<article class="staff-panel">${staffPanelHead('Recent records','Latest entries from the past 30 days')}
    ${records.length?`<div class="staff-queue-list">${records.map(row=>`<a class="staff-queue" href="${safe(staffHref(row.tab,row.id))}">
      <span class="staff-queue-icon" data-tone="${row.tone}">${staffIcon(row.tab)}</span>
      <span><bdi>${displayText(row.title)}</bdi><small class="staff-record-type">${safe(row.kind)}</small></span>
      <time datetime="${new Date(row.date).toISOString()}">${safe(staffUtcDate.format(row.date))}</time></a>`).join('')}</div>`:
      '<p class="staff-empty">No records were created in the past 30 days.</p>'}</article>`;
}
function renderStaffOverview(data) {
  return overviewMetrics(data)+`<div class="staff-insights">${activityChart(data,activityPeriod())}
    ${data.workspaces?workspaceMix(data.workspaces):latestActivity(data)}</div>`
    +(data.workspaces?`<div class="staff-lower-grid">${workQueues(data.services)}${directoryPreview(data.workspaces)}</div>`:'');
}

const staffDetailSections = {Finance:'Subscription invoices',Workspaces:'Workspace directory',Users:'Customer accounts',Plans:'Published prices'};
const staffPaymentPageSize = 20;
const staffDateFormat = new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeZone:'UTC'});
const staffTimeFormat = new Intl.DateTimeFormat(undefined,{year:'numeric',month:'short',day:'numeric',
  hour:'numeric',minute:'2-digit',timeZone:'UTC',timeZoneName:'short'});

function staffRecordLink(tab,id,label,offset=0) {
  const text='<bdi>'+displayText(label)+'</bdi>';
  return id ? '<a class="staff-record-link" data-staff-record'+(tab==='Finance'?' data-staff-invoice="'+safe(id)+'"':'')+
    ' href="'+safe(staffHref(tab,id,offset))+'">'+text+'</a>' : text;
}
function staffRecordRow(tab,id,title,detail,offset=0,control='') {
  return '<div class="entry between staff-record-row"><div><b>'+staffRecordLink(tab,id,title,offset)+
    '</b><div class="muted">'+displayText(detail)+'</div></div>'+control+'</div>';
}
function staffInvoiceRow(i,offset=0) {
  const detail=[i.workspace_name,i.payer_name?'Reported payer: '+i.payer_name:null,
    i.account_email?(i.status==='Awaiting payment'?'Requested by ':'Submitted by ')+i.account_email:null,i.reference||i.id].filter(Boolean).join(' · ');
  const title=i.plan+' · '+money(i.amount,i.currency);
  return '<div class="entry staff-record-row staff-invoice-row"><b>'+staffRecordLink('Finance',i.id,title,offset)+'</b>'+
    '<span class="staff-invoice-status" data-status="'+safe(i.status)+'">'+safe(i.status||'Unknown')+'</span>'+
    '<div class="muted">'+displayText(detail)+'</div></div>';
}
function staffInstructionRequests(requests,total,requestOffset=null) {
  if (!requests.length) return '';
  const rows=requests.map(request=>{
    const info=[paymentCountryName(request.country),request.plan,request.cycle,request.currency].map(displayText).join(' · ');
    const address=encodeURIComponent(request.email).replaceAll('%40','@');
    return '<li class="staff-request"><div><a class="staff-record-link" href="mailto:'+safe(address)+'">'+displayText(request.email)+'</a>'+
      '<p>'+info+'</p><small>Requested '+staffRecordDate(request.created_at)+'</small></div>'+
      '<button type="button" data-staff-answer-request="'+safe(request.id)+'" aria-label="Mark answered for '+safe(request.email)+'">Mark answered</button></li>';
  });
  return '<details open class="staff-panel staff-requests" data-staff-requests><summary>Payment instruction requests '+
    '<span class="staff-count">'+staffNumber.format(total)+' open</span></summary>'+
    '<p>Reply by email first. Marking a request answered removes it from this list without sending an email.</p>'+
    '<ul>'+rows.join('')+'</ul>'+
    (requestOffset!==null ? staffPagination('Finance',requestOffset,requests.length,total) :
      total>rows.length?'<button type="button" data-staff-all-requests>View all '+staffNumber.format(total)+' requests</button>':'')+
    '</details>';
}
function staffRecordBack(tab,offset) {
  return '<a class="staff-record-back" href="'+safe(staffHref(tab,'',offset))+'">Back to '+safe(staffDetailSections[tab].toLowerCase())+'</a>';
}
const staffHarareTime = new Intl.DateTimeFormat('en-GB',{year:'numeric',month:'short',day:'numeric',
  hour:'2-digit',minute:'2-digit',hourCycle:'h23',timeZone:'Africa/Harare'});
function staffRecordDate(value,format=staffTimeFormat) {
  if (!value) return '';
  const time=new Date(value);
  if (!Number.isFinite(time.getTime())) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) format=staffDateFormat;
  return '<time datetime="'+safe(value)+'">'+safe(format.format(time))+(format===staffHarareTime?' CAT':'')+'</time>';
}
// Each value is escaped by the text, link or date formatter that supplies it.
function staffFact(label,html,fallback='Not recorded') {
  return '<div><dt>'+safe(label)+'</dt><dd>'+(html||'<span class="muted">'+safe(fallback)+'</span>')+'</dd></div>';
}
function staffFacts(title,facts,note='') {
  return '<section class="staff-panel"><h3>'+safe(title)+'</h3><dl class="staff-facts">'+facts.join('')+'</dl>'+
    (note?'<p class="staff-related-meta">'+safe(note)+'</p>':'')+'</section>';
}
const staffUsageNote='Web and Android 1.3.34 activity can lag by about a minute. Earlier Android versions report only workspace page loads.';
function staffAccountActivity(user) {
  const facts=[
    staffFact('Last used',staffRecordDate(user.last_used_at,staffHarareTime),'No usage recorded'),
    staffFact('Last sign-in',staffRecordDate(user.last_sign_in_at,staffHarareTime),'No sign-in recorded')
  ];
  // These are server calendar dates in Harare. Never infer usage from a sign-in
  // or fill in days before the account's privacy review.
  const {days_7:week,days_30:month,since,today}=user.activity||{};
  const day=value=>/^\d{4}-\d{2}-\d{2}$/.test(value)?Date.parse(value):NaN;
  const coverage=1+(day(today)-day(since))/utcDay;
  let note='Times use Central Africa Time (CAT, UTC+2). ';
  if (coverage>=1 && Number.isInteger(week) && Number.isInteger(month) && week>=0 &&
      week<=7 && week<=month && month<=Math.min(30,coverage) && month-week<=23) {
    const active=n=>staffNumber.format(n)+(n===1?' active day':' active days');
    facts.push(staffFact('Last 7 days',active(week)),staffFact('Last 30 days',active(month)));
    note='Each day with workspace activity counts once, including today (CAT, UTC+2). ';
    if (coverage<30) note+='Partial history since '+staffDateFormat.format(day(since))+'. ';
  } else {
    facts.push(staffFact('Active days','',user.activity===null?'Available after privacy review':'History unavailable'));
  }
  return staffFacts('Account activity',facts,note+staffUsageNote);
}
function staffPriceTitle(price) {
  return [price.plan,price.cycle,price.currency].join(' · ');
}
function staffPlanFeatures(plan,catalog) {
  let body='<p class="staff-empty">Feature catalogue unavailable.</p>';
  if (catalog) {
    const rows=planComparison.featureRows(plan,catalog.features,catalog.display_features);
    body=!rows.length?'<p class="staff-empty">No features shown on this plan.</p>':'<ul class="staff-plan-features">'+rows.map(({label,available,scope})=>
      '<li data-feature="'+safe(label)+'" data-included="'+available+'"><span>'+displayText(label)+
      (scope?'<small class="staff-related-meta">'+displayText(scope)+'</small>':'')+'</span>'+
      '<span class="staff-feature-status"><span aria-hidden="true">'+(available?'✓':'×')+'</span> '+
      (available?'Included':'Not included')+'</span></li>').join('')+'</ul>';
  }
  return '<section class="staff-panel" data-feature-detail><div class="staff-panel-head"><h3>Plan features</h3>'+
    '<button type="button" data-edit-features="'+safe(plan)+'">Edit features</button></div>'+body+'</section>';
}
function staffPriceDetail(price,catalog) {
  const seats=price.included_seats ?? catalog?.included_seats;
  const facts=[
    ...(catalog?.title && catalog.title!==price.plan?[staffFact('Plan name',displayText(catalog.title))]:[]),
    staffFact('Base price',displayText(money(price.amount,price.currency))),
    staffFact('Billing cycle',displayText(price.cycle)),
    staffFact('Included people',seats==null?'':displayText(seats)+(price.included_seats==null?' (plan default)':''),'Allowance unavailable'),
    staffFact('Payment schedules',catalog?displayText(catalog.item_limit ?? 'Unlimited'):'','Limit unavailable'),
    staffFact('Plan availability',catalog?(catalog.available?'Available':'Closed to new purchases'):'','Unknown')
  ];
  if (price.plan!=='Personal') {
    const rate=price.plan==='Business' && price.term_seat_price!=null
      ? money(price.term_seat_price,price.currency)+(price.cycle==='Annual'?' per year':' per month')
      : price.monthly_seat_price!=null ? money(price.monthly_seat_price,price.currency)+' per month' : '';
    facts.push(staffFact('Additional person',displayText(rate),'Additional people unavailable'));
    if (price.plan==='Business' && price.term_seat_price!=null && price.monthly_seat_price!=null)
      facts.push(staffFact('Monthly rate before billing-period override',displayText(money(price.monthly_seat_price,price.currency))));
  }
  facts.push(staffFact('Payment instructions',price.currency==='USD'
    ? '<a class="staff-record-link" href="'+staffHref('Payment Methods')+'">Manage in Payment Methods</a>'
    : 'Customers can request instructions from the team.'));
  const description=catalog?.description?'<p class="staff-price-description">'+displayText(catalog.description)+'</p>':'';
  return {title:staffPriceTitle(price),control:action('Edit price','price',price.id),prices:[price],
    body:description+'<div class="staff-detail-grid">'+staffFacts('Price details',facts)+staffPlanFeatures(price.plan,catalog)+'</div>'};
}
function staffPerson(person,canOpen) {
  if (!person) return '';
  const text=person.name || person.email || person.id;
  return text?staffRecordLink('Users',canOpen && person.profile_available===true && person.id,text)+
    (person.email && person.email!==text?'<small class="staff-identity-email" dir="auto">'+displayText(person.email)+'</small>':''):'';
}
function staffWorkspaceName(id,name,canOpen) {
  if (!id && !name) return '';
  return staffRecordLink('Workspaces',canOpen && id,name||id);
}
function staffInvoiceDetail(i,role) {
  const admin=role==='Super Admin',free=/^0+(\.0+)?$/.test(String(i.amount));
  const country=i.payment_country || i.quote_snapshot?.payment_country;
  const payment=staffFacts('Payment details',[
    staffFact('Payer name (reported)',displayText(i.payer_name),free?'No payment required':'Not recorded'),
    staffFact(i.status==='Awaiting payment'?'Requested by':'Submitted by',staffPerson(i.account,admin)),
    staffFact('Amount',displayText(money(i.amount,i.currency))),
    staffFact('Payment country',country?displayText(paymentCountryName(country)):'',free?'No payment required':'Not recorded'),
    staffFact('Payment method',displayText(i.method),free?'No payment required':'Not recorded'),
    staffFact('Payment date',staffRecordDate(i.payment_date)),
    staffFact('Payment reference',displayText(i.reference)),
    staffFact('Payment notes',displayText(i.notes)),
    staffFact('Proof of payment',i.proof_path?action('View proof','staff-invoice-proof',i.id):'',free?'No payment required':'No proof attached')
  ]);
  const subscription=staffFacts('Subscription details',[
    staffFact('Workspace',staffWorkspaceName(i.workspace_id,i.workspace_name,admin)),
    ...(i.source_workspace_id && i.source_workspace_id!==i.workspace_id?[staffFact('Requested from',staffWorkspaceName(i.source_workspace_id,i.source_workspace_name,admin))]:[]),
    staffFact('Plan',displayText(i.plan)),staffFact('Purchase',displayText(i.purchase_type)),
    staffFact('Billing cycle',displayText(i.cycle)),staffFact('Seats',displayText(i.seats)),
    staffFact('Term starts',staffRecordDate(i.term_start)),staffFact('Term ends',staffRecordDate(i.term_end))
  ]);
  const review=staffFacts('Invoice review',[
    staffFact('Status',displayText(i.status)),staffFact('Invoice ID',displayText(i.id)),
    staffFact('Invoice created',staffRecordDate(i.created_at)),staffFact('Reviewed by',staffPerson(i.reviewer,false)),
    staffFact('Reviewed',staffRecordDate(i.reviewed_at)),staffFact('Review reason',displayText(i.review_reason)),
    staffFact('Receipt number',displayText(i.receipt))
  ]);
  const reviewAction=i.status==='In review'?action('Review payment','staff-start-payment-review',i.id):'';
  return {title:i.plan+' · '+money(i.amount,i.currency),control:reviewAction,
    body:'<div class="staff-detail-grid">'+payment+subscription+review+'</div>',invoice:i};
}
function staffRecordItems(title,total,items,render,empty) {
  return '<section class="staff-panel"><h3>'+safe(title)+' <span class="staff-count">'+safe(staffNumber.format(total))+'</span></h3>'+
    (items.length?'<ul class="staff-related-list">'+items.map(item=>'<li>'+render(item)+'</li>').join('')+'</ul>':
      '<p class="staff-empty">'+safe(empty)+'</p>')+'</section>';
}
function staffWorkspaceDetail(w) {
  const details=staffFacts('Workspace details',[
    staffFact('Created',staffRecordDate(w.created_at,staffHarareTime)),
    staffFact('Last used by any member',staffRecordDate(w.last_used_at,staffHarareTime),'No usage recorded'),
    staffFact('Owner',staffPerson({id:w.owner_id,name:w.owner_name,email:w.owner_email,profile_available:w.owner_profile_available},true)),
    staffFact('Workspace type',displayText(w.kind)),staffFact('Plan',displayText(w.plan)),
    staffFact('Subscription status',displayText(w.status)),staffFact('Billing cycle',displayText(w.billing_cycle)),
    staffFact('Paid through',staffRecordDate(w.paid_through)),staffFact('Seats',displayText(w.seats)),
    staffFact('Billing currency',displayText(w.billing_currency)),staffFact('Workspace currency',displayText(w.currency)),
    staffFact('Workspace ID',displayText(w.id))
  ],'Member activity uses Central Africa Time (CAT, UTC+2). '+staffUsageNote);
  const members=staffRecordItems('Members',w.member_count,w.members,person=>
    staffPerson(person,true)+'<span class="staff-related-meta">'+displayText(person.role)+
    (person.joined_at?' · Joined '+staffRecordDate(person.joined_at,staffHarareTime):'')+'</span>','No members recorded.');
  return {title:w.name,body:'<div class="staff-detail-grid">'+details+members+'</div>'};
}
function staffUserDetail(user) {
  const profile=staffFacts('Account details',[
    staffFact('Email address',displayText(user.email)),staffFact('Email status',user.confirmed?'Confirmed':'Confirmation pending'),
    staffFact('Joined',staffRecordDate(user.joined_at,staffHarareTime)),
    staffFact('User ID',displayText(user.id))
  ]);
  const workspaces=staffRecordItems('Workspaces',user.workspace_count,user.workspaces,w=>
    staffRecordLink('Workspaces',w.id,w.name)+'<span class="staff-related-meta">'+
    displayText([w.kind,w.plan,w.role].filter(Boolean).join(' · '))+
    (w.joined_at?' · Joined '+staffRecordDate(w.joined_at,staffHarareTime):'')+'</span>','This account has no workspaces.');
  return {title:user.name||user.email,control:action('Family ownership allowance','family-allowance',user.id),
    body:'<div class="staff-detail-grid">'+profile+staffAccountActivity(user)+workspaces+'</div>'};
}
function staffInvoiceHistory(tab,id,listOffset,paymentsOffset,payload) {
  const {invoices,invoice_total:total}=payload;
  const rows=invoices.map(i=>'<li>'+staffRecordLink('Finance',i.id,i.plan+' · '+money(i.amount,i.currency))+
    '<span class="staff-related-meta">'+displayText([i.workspace_name,i.status,i.reference,i.relation].filter(Boolean).join(' · '))+
    (i.created_at?' · '+staffRecordDate(i.created_at):'')+'</span></li>').join('');
  const pageLink=(label,offset)=>'<a href="'+safe(staffHref(tab,id,listOffset,offset))+'">'+label+'</a>';
  const pagination=total>staffPaymentPageSize || paymentsOffset>0
    ? '<nav aria-label="Subscription invoice history" class="staff-detail-pagination">'+
      (paymentsOffset>0?pageLink('Previous invoices',Math.min(Math.max(0,Math.floor((total-1)/staffPaymentPageSize)*staffPaymentPageSize),paymentsOffset-staffPaymentPageSize)):'')+
      (invoices.length?'<span>'+safe(staffNumber.format(paymentsOffset+1))+'–'+safe(staffNumber.format(paymentsOffset+invoices.length))+' of '+safe(staffNumber.format(total))+'</span>':'')+
      (paymentsOffset+invoices.length<total?pageLink('Next invoices',paymentsOffset+staffPaymentPageSize):'')+'</nav>' : '';
  const title=tab==='Users'?'Account subscription invoices':'Subscription invoices';
  const empty=total?'No invoices on this page.':tab==='Users'?'No subscription invoices for this account.':'No subscription invoices for this workspace.';
  return '<section class="staff-panel"><h3>'+title+'</h3>'+(rows?'<ul class="staff-related-list">'+rows+'</ul>':'<p class="staff-empty">'+empty+'</p>')+pagination+'</section>';
}
function renderStaffRecord(tab,role,payload,id,offset,paymentsOffset) {
  if (!permittedStaffTabs(role).includes(tab)) throw Error('Your staff role does not have access to this section.');
  const back=staffRecordBack(tab,offset);
  if (tab!=='Finance' && !payload.record)
    return {body:back+'<p class="staff-empty" role="status">This record is unavailable.</p>'};
  let view;
  let history='';
  if (tab==='Finance') view=staffInvoiceDetail(payload,role);
  else if (tab==='Plans') view=staffPriceDetail(payload.record,payload.catalog);
  else {
    view=tab==='Workspaces'?staffWorkspaceDetail(payload.record):staffUserDetail(payload.record);
    history=staffInvoiceHistory(tab,id,offset,paymentsOffset,payload);
  }
  const body='<section data-staff-detail>'+back+'<header class="staff-record-head"><h2 class="staff-record-name" tabindex="-1" dir="auto">'+
    displayText(view.title)+'</h2>'+(view.control||'')+'</header>'+view.body+history+'</section>';
  return {body,invoice:view.invoice,prices:view.prices};
}

function staffPagination(tab, offset, count, total) {
  if (total<=staffPageSize && offset===0) return '';
  const lastOffset=Math.max(0, Math.floor((total-1)/staffPageSize)*staffPageSize);
  const previous=Math.min(lastOffset, Math.max(0, offset-staffPageSize));
  const next=offset+staffPageSize;
  const range=count ? staffNumber.format(offset+1)+'–'+staffNumber.format(offset+count)+' of '+staffNumber.format(total) : 'No records on this page';
  return '<nav class="row staff-pagination" aria-label="'+safe(tab)+' pagination">'+
    '<button type="button" data-staff-offset="'+previous+'"'+(offset===0?' disabled':'')+'>Previous</button>'+
    '<span role="status">'+range+'</span>'+
    '<button type="button" data-staff-offset="'+next+'"'+(next>=total?' disabled':'')+'>Next</button></nav>';
}

function staffPlanStatus({plan,available,priced}) {
  if (plan==='Free') return available?'Free signup is open.':'Free signup is closed.';
  if (!priced) return 'Coming soon · No active price';
  return available?'Available at published prices':'Closed to new purchases';
}
function staffPlanSwitches(plans) {
  const intro=staffPanelHead('Plan availability','Changes apply immediately to new signups and purchases. Existing subscriptions and renewals stay unchanged.',
    '<button type="button" class="dark" data-preview-plans>Preview plans</button>');
  const content=plans?.length===4 && plans.every(row=>typeof row.available==='boolean' && typeof row.priced==='boolean')
    ? '<ul>'+plans.map(row=>{
        const {plan,available}=row;
        return '<li><div><h3>'+plan+'</h3><p id="plan-status-'+plan+'" data-plan-status="'+plan+'">'+staffPlanStatus(row)+'</p>'+
          '<p role="status" data-plan-feedback="'+plan+'"></p>'+
          '<button type="button" class="plan-edit-button" data-edit-features="'+plan+'" aria-label="Edit '+plan+' features">Edit features</button></div>'+
          '<button type="button" role="switch" aria-label="'+plan+' plan" aria-describedby="plan-status-'+plan+'" aria-checked="'+available+
          '" data-staff-plan="'+plan+'">'+(available?'On':'Off')+'</button></li>';
      }).join('')+'</ul><p>When customers select Monthly, Business shows “Annual only”. Other missing prices appear as “Coming soon”.</p>'
    : '<p role="alert">Could not load plan availability. Refresh to try again.</p>';
  return '<section class="staff-panel staff-plan-switches">'+intro+content+'</section>';
}
document.addEventListener('click',async event=>{
  const button=event.target.closest?.('[data-staff-plan]'),view=adminData;
  if (!button?.isConnected || button.disabled || view?.role!=='Super Admin' || view.userId!==session?.user?.id) return;
  const row=view.plans?.find(item=>item.plan===button.dataset.staffPlan);
  if (!row || button.getAttribute('aria-checked')!==String(row.available)) return;
  // This handler owns the switch until the write completes. The shared
  // action handler would otherwise re-enable it immediately.
  event.stopImmediatePropagation();
  const plan=row.plan,available=!row.available;
  const feedback=root.querySelector('[data-plan-feedback="'+plan+'"]');
  const hadFocus=document.activeElement===button;
  button.disabled=true;
  feedback.textContent='Saving…';
  try {
    // Compare with the value displayed when clicked so stale tabs cannot
    // silently overwrite a change made by another administrator.
    const rows=await api(q('billing_catalog?plan=eq.'+plan+'&available=eq.'+row.available+'&select=plan,available'),{
      method:'PATCH',body:{available},headers:{Prefer:'return=representation'}
    });
    if (adminData!==view || !button.isConnected) return;
    if (!Array.isArray(rows) || rows.length!==1 || rows[0]?.plan!==plan || rows[0].available!==available) {
      feedback.textContent='Could not confirm the setting. Refresh to check the current value.';
      return;
    }
    row.available=available;
    button.setAttribute('aria-checked',String(available));
    button.textContent=available?'On':'Off';
    root.querySelector('[data-plan-status="'+plan+'"]').textContent=staffPlanStatus(row);
    feedback.textContent=plan+' setting saved.';
  } catch(error) {
    if (adminData!==view || !button.isConnected) return;
    if (redirectSessionError(error)) { clearStaffView(); return; }
    if (error.status===403 || error.code==='staff_mfa_required') { await adminPage(); return; }
    feedback.textContent='Could not confirm the change. Refresh before trying again.';
  } finally {
    button.disabled=false;
    if (hadFocus && button.isConnected && document.activeElement===document.body) button.focus({preventScroll:true});
  }
});

const staffSearchFields = {
  Workspaces: {hint:'Name, owner or email',label:'Workspace type',all:'All types',
    filters:['Personal','Family','Business'],plans:['Free','Personal','Family','Business']},
  Users: {hint:'Name, email or ID',label:'Email confirmation',all:'All accounts',filters:['Confirmed','Pending']},
  Finance: {hint:'Reference or payer',label:'Status',all:'All statuses',
    filters:['Awaiting payment','In review','Approved','Declined','Requests'],plans:['Personal','Family','Business']},
  Enquiries: {hint:'Name, topic or email',label:'Status',all:'All statuses',filters:['New','Open','Closed']},
  Support: {hint:'Subject, text or ID',label:'Status',all:'All statuses',filters:['Open','Waiting for customer','Closed']}
};
function staffSearchBar(tab,search) {
  if (!Object.hasOwn(staffSearchFields,tab)) return '';
  const fields=staffSearchFields[tab];
  const choice=(label,name,all,options)=>'<label>'+safe(label)+'<select name="'+name+'">'+
    '<option value="">'+safe(all)+'</option>'+options.map(value=>
      '<option value="'+safe(value)+'"'+(value===search?.[name]?' selected':'')+'>'+
      safe(value==='Requests'?'Payment requests':value)+'</option>').join('')+'</select></label>';
  return '<form class="staff-search" data-staff-search="'+safe(tab)+'" data-filter-form role="search" '+
    'aria-label="Search '+safe(tab)+'" autocomplete="off" method="post">'+
    '<label class="staff-search-field">Search '+safe(tab==='Finance'?'invoices and requests':tab.toLowerCase())+'<span>'+
    '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">'+
    '<circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/></svg>'+
    '<input name="query" type="search" maxlength="160" enterkeyhint="search" spellcheck="false" autocapitalize="off" '+
    'placeholder="'+safe(fields.hint)+'" value="'+safe(search?.query)+'"></span></label>'+
    choice(fields.label,'filter',fields.all,fields.filters)+
    (fields.plans?choice('Plan','plan','All plans',fields.plans):'')+
    '<div class="staff-search-actions"><button class="primary" type="submit">Search</button>'+
    '<button type="button" data-staff-clear>Clear</button></div></form>';
}

// Keep searches in this document only. History carries an opaque key, never a
// customer's name, email or payment reference. An account or role change clears it.
const staffSearchHistory = new Map();
function activeStaffSearch(tab) {
  const entry=staffSearchHistory.get(globalThis.history?.state?.staffSearch);
  if (entry && entry.tab===tab && entry.userId===session?.user?.id && entry.role===adminData?.role) return entry;
}
function submitStaffSearch(form,clear=false) {
  const tab=form?.dataset.staffSearch;
  if (!form?.isConnected || tab!==selectedTab() || !Object.hasOwn(staffSearchFields,tab) ||
      adminData?.userId!==session?.user?.id || !permittedStaffTabs(adminData?.role).includes(tab)) return;
  const values=new FormData(form);
  const query=clear?'':values.get('query').trim();
  const filter=clear?'':values.get('filter'), plan=clear?'':values.get('plan')||'';
  let state=null;
  if (query || filter || plan) {
    const key=crypto.randomUUID();
    staffSearchHistory.set(key,{tab,query,filter,plan,userId:adminData.userId,role:adminData.role});
    if (staffSearchHistory.size>24) staffSearchHistory.delete(staffSearchHistory.keys().next().value);
    state={staffSearch:key};
  }
  // Changing any criterion always returns to the first page.
  history.replaceState(state,'',staffHref(tab));
  adminPage('search');
}
document.addEventListener('submit',event=>{
  if (!event.target.matches?.('form[data-staff-search]')) return;
  event.preventDefault();
  submitStaffSearch(event.target);
});
document.addEventListener('change',event=>{
  if (event.target.matches?.('[data-staff-search] select')) submitStaffSearch(event.target.form);
});
document.addEventListener('search',event=>{
  if (event.target.matches?.('[data-staff-search] input') && !event.target.value &&
      activeStaffSearch(selectedTab())?.query) submitStaffSearch(event.target.form);
},true);

function renderStaffPage(tab, role, payload, offset=0, search) {
  const tabs=permittedStaffTabs(role);
  if (!tabs.includes(tab)) throw Error('Your staff role does not have access to this section.');

  if (tab==='Dashboard' || tab==='Analytics') {
    const {services,workspaces,now}=payload.overview;
    const allowed=serviceSources.filter(source=>tabs.includes(source.tab));
    const byKey=new Map(services.map(service=>[service.key,service]));
    return {overview:{now:new Date(now),services:allowed.map(source=>({...byKey.get(source.key),...source})),
      workspaces:tab==='Analytics'?workspaces:null}};
  }

  const {rows,total}=payload;
  const bar=staffSearchBar(tab,search);
  function list(title, renderRow, empty, button='') {
    const items=rows.map(renderRow).join('');
    const entries=items && tab==='Workspaces'?workspaceDirectoryTable(items,true):items;
    const message=offset>0 && total>0?'No records on this page.':search?
      'No matching '+(tab==='Finance'?'invoices':tab==='Support'?'tickets':tab.toLowerCase())+'. Try a different search or clear the filters.':empty;
    const count=search?'<span role="status" class="staff-match-count">'+staffNumber.format(total)+(total===1?' match':' matches')+'</span>':'';
    return box(heading(title,count && button?'<div class="row">'+count+button+'</div>':count||button)+
      (entries||'<p class="staff-empty">'+safe(message)+'</p>')+
      staffPagination(tab,offset,rows.length,total));
  }

  switch(tab) {
    case 'Workspaces':
      return {body:bar+list('Workspace directory',w=>workspaceDirectoryRow(w,offset,true),
        'No workspaces have been created.','<div class="staff-directory-actions">'+action('Subscription history','subscription-activity')+action('Grant plan','grant')+'</div>')};
    case 'Users':
      return {body:bar+list('Customer accounts',user=>staffRecordRow(tab,user.user_id,user.email,
        user.confirmed?'Email confirmed':'Email confirmation pending',offset,action('Family ownership allowance','family-allowance',user.user_id)),
        'No customer accounts yet.')};
    case 'Plans':
      return {prices:rows,plans:payload.plans,body:staffPlanSwitches(payload.plans)+list('Published prices',p=>staffRecordRow(tab,p.id,staffPriceTitle(p),money(p.amount,p.currency),offset,action('Edit price','price',p.id)),
        'No paid prices have been published.',action('Add price','price'))};
    case 'Payment Methods':
      return {methodCountry:payload.country,body:staffMethodsPage(payload.country,payload.methods)};
    case 'Finance': {
      if (search?.filter==='Requests') {
        const queue=staffInstructionRequests(payload.payment_requests||[],payload.payment_request_count,offset);
        return {body:bar+(queue||box(heading('Payment instruction requests')+
          '<p class="staff-empty" role="status">No matching payment requests. Try a different search or clear the filters.</p>'))};
      }
      const requests=offset===0?payload.payment_requests || []:[];
      return {body:bar+staffInstructionRequests(requests,payload.payment_request_count ?? requests.length)+list('Subscription invoices',i=>staffInvoiceRow(i,offset),
        'New subscription invoices will appear here.')};
    }
    case 'Enquiries':
      return {body:bar+'<div class="closure-actions"><button type="button" data-closure="admin">Deletion centre</button></div>'+list('Customer enquiries',i=>line([i.name,i.topic].filter(Boolean).join(' · '),[i.email,i.country,i.status,i.message].filter(Boolean).join(' · '),
        i.status!=='Closed'?action('Close enquiry','close-enquiry',i.id):''),'New contact enquiries will appear here.')};
    case 'Support':
      return {tickets:rows,body:bar+list('Support tickets',i=>line(i.subject,i.status,action('Open thread','thread',i.id)),
        'New support tickets will appear here.')};
    case 'Settings': {
      const version=appVersion();
      return {body:box(heading('Platform settings')+line('Staff access',role)+(version?line('Version',version):'')+
        line('Published prices',staffNumber.format(total)))+(role==='Super Admin'?staffAndroidPanel()+staffPushPanel():'')+staffBell.preferences()};
    }
  }
}
function cachedStaffSection(pages, tab, now) {
  const entry = pages.get(tab);
  if (!entry || now - entry.fetchedAt >= staffCacheMs ||
      now.toISOString().slice(0, 10) !== entry.fetchedAt.toISOString().slice(0, 10)) return null;
  return entry.result;
}

function beginStaffNavigation(tab, refreshing) {
  const main = document.getElementById('staff-content');
  main.dataset.staffPage = tab;
  main.querySelector('h1').textContent = tab;
  main.querySelector('.staff-description').textContent = permittedStaffTabs(adminData.role).includes(tab) ? staffDescriptions[tab] || '' : '';
  main.querySelector('.staff-dashboard-body').innerHTML = '<p class="staff-loading" role="status">Loading '+safe(tab)+'…</p>';
  main.setAttribute('aria-busy', 'true');
  for (const link of root.querySelectorAll('#staff-sections a')) {
    if (link.getAttribute('href') === staffHref(tab)) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  const menu = root.querySelector('.staff-menu-toggle');
  menu.setAttribute('aria-expanded', 'false');
  menu.querySelector('.staff-menu-section').textContent = tab;
  const refresh = main.querySelector('[data-staff-refresh]');
  if (refresh.disabled && !refreshing) {
    refresh.disabled = false;
    refresh.innerHTML = staffIcon('refresh') + 'Refresh';
  }
  document.title = tab + ' · Platform Admin | Mushavo Budget';
  main.focus({preventScroll:true});
}

function staffPageOffset(param='offset',size=staffPageSize) {
  const raw = new URLSearchParams(location.search).get(param);
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 && value <= 2147483647
    ? value - value % size : 0;
}

// Only construct destinations from known kinds. Each record request is checked
// by the live staff role, even if a link was copied or an item has since closed.
const staffAlertTabs = {ticket:'Support',enquiry:'Enquiries',deletion:'Enquiries',instructions:'Finance'};
function staffAlertHref({kind,source,meta={}}) {
  if (Object.hasOwn(staffAlertTabs,kind)) {
    return '/admin?'+new URLSearchParams({tab:staffAlertTabs[kind],notice:kind,record:source});
  }
  switch(kind) {
    case 'invoice':return staffHref('Finance',source);
    case 'sales':return staffHref('Finance');
    case 'price':return staffHref('Plans',meta.active && meta.price_id || '');
    case 'plan':return staffHref('Plans');
    case 'method':return staffHref('Payment Methods')+'&country='+encodeURIComponent(meta.country);
    case 'role':case 'signups':return staffHref('Users');
    default:return '';
  }
}
function staffOpenAlert(href) {
  const target=new URL(href,location.origin);
  if (target.origin!==location.origin || target.pathname!=='/admin') return;
  if (globalThis.unsavedWork?.hasPending()) {
    if (target.href!==location.href) location.assign(target.href);
    return;
  }
  if (target.href!==location.href) history.pushState(null,'',target.href);
  adminPage('alert');
  window.scrollTo(0,0);
}
let staffAccessRetryAt=0;
function staffAlertAccessChanged() {
  clearStaffView();
  if (!session || loc()!=='/admin') return;
  // One fresh authorization check. A persistently denied bell must not loop
  // through mounting the staff shell, even if the main tab still has access.
  if (Date.now()<staffAccessRetryAt) {
    root.innerHTML=staffNotice(Error('Your staff access needs to be verified again.'));
    return;
  }
  staffAccessRetryAt=Date.now()+10000;
  adminPage();
}
function staffNoticeBack(tab) {
  return '<a class="staff-record-back" href="'+safe(staffHref(tab))+'">Back to '+safe(tab)+'</a>';
}
function staffNoticeRecord(tab,role,kind,payload,record) {
  if (!permittedStaffTabs(role).includes(tab) || staffAlertTabs[kind]!==tab || payload.item?.id!==record)
    throw Error('This notification is no longer available.');
  const item=payload.item;
  let body=staffNoticeBack(tab);
  if (kind==='instructions') {
    body+=item.closed_at ? box(heading('Payment instructions')+'<p>This request has been answered.</p>'):
      staffInstructionRequests([item],1);
    return {body};
  }
  if (kind==='ticket') {
    return {tickets:[item],body:body+box(heading('Support ticket')+
      line(item.subject,item.status,action('Open thread','thread',item.id)))};
  }
  if (kind==='deletion') body+=box(heading('Account deletion review')+
    '<p>Verify the requester and check affected workspaces and billing history. Closing this enquiry ends the review. It does not delete the account.</p>');
  return {body:body+box(heading('Customer enquiry')+
    line([item.name,item.topic].filter(Boolean).join(' · '),
      [item.email,item.country,item.status,item.message].filter(Boolean).join(' · '),
      item.status!=='Closed'?action('Close enquiry','close-enquiry',item.id):''))};
}

async function adminPage(mode = 'reload') {
  if (!session) { location.replace(workspaceSignInPath()); return; }
  const request = ++staffRequest;
  // Supersede only this view's reads. Shared token renewal, edits and saves
  // keep their own lifetimes, and current() still guards late completions.
  staffPageRead?.abort();
  const controller = staffPageRead = new AbortController();
  const readPage = (name,args) => rpc(name,args,{signal:controller.signal,priority:'high'});
  const userId = session.user.id;
  const tab = selectedTab() || 'Dashboard';
  const methods = tab==='Payment Methods';
  let offset = staffPageOffset();
  const params = new URLSearchParams(location.search);
  const country = methods ? params.get('country') || 'ZW' : null;
  const notice = params.get('notice');
  const direct = Object.hasOwn(staffAlertTabs,notice) && staffAlertTabs[notice]===tab && !!params.get('record');
  const record = (direct || Object.hasOwn(staffDetailSections,tab)) && params.get('record');
  const paymentsOffset = staffPageOffset('payments',staffPaymentPageSize);
  const search = !record && activeStaffSearch(tab);
  const financeDetail=tab==='Analytics' && params.get('section')==='finance';
  const financeSummary=tab==='Finance' && !record && !search && !offset;
  const key = tab + '/' + offset + (financeDetail?'/finance':'');
  const current = () => request === staffRequest && session?.user?.id === userId;
  const previous = adminData?.userId === userId ? adminData : null;
  const hasShell = previous && root.querySelector('.staff-layout');
  if (mode !== 'navigate') previous?.pages.clear();
  if (dlg.open) dlg.close();
  if (hasShell) {
    // Clear active record actions and visible private rows before checking this visit.
    adminData = {userId, role:previous.role, customer:previous.customer, pages:previous.pages};
    beginStaffNavigation(tab, mode === 'refresh');
  } else root.innerHTML = staffNotice();

  let role, allowed, customer=false;
  try {
    const now = new Date();
    let result = !financeDetail && !search && !record && !methods && previous && cachedStaffSection(previous.pages,key,now);
    let access, payload;
    if (result) {
      const live = await readPage('app_access',{});
      if (!current()) return;
      if (live.staff_mfa_required) { await staffCodeGate(current); return; }
      access = live;
      if (live.staff_role !== previous?.role) {
        previous?.pages.clear();
        result = null;
      }
    }
    if (!result && (!access || permittedStaffTabs(access.staff_role).includes(tab))) {
      // The server verifies the current role before it selects this page.
      if (methods || (tab==='Plans' && !record)) {
        payload = await readPage('staff_navigation',{p_tab:tab,p_offset:methods?0:offset,p_country:country});
      } else if (search) {
        const load=()=>readPage('staff_navigation',{p_tab:tab,p_offset:offset,p_query:search.query,
          p_filter:search.filter,p_plan:search.plan});
        payload=await load();
        if (!current()) return;
        // A review or reply may have removed the last result from this page.
        const count=search.filter==='Requests'?payload.payment_request_count:payload.total;
        if (offset && offset>=count && payload.role===search.role) {
          offset=Math.max(0,Math.floor((count-1)/staffPageSize)*staffPageSize);
          history.replaceState(history.state,'',staffHref(tab,'',offset));
          payload=await load();
        }
      }
      else if (!record) payload = await readPage('staff_navigation',{p_tab:tab,p_offset:financeDetail?0:offset,
        ...(financeDetail || financeSummary ? {p_finance:true} : {})});
      else if (direct) payload = await readPage('staff_alert_detail',{p_kind:notice,p_id:record});
      else if (tab==='Finance') payload = await readPage('staff_invoice_detail',{p_id:record});
      else if (tab==='Plans') payload = await readPage('staff_price_detail',{p_id:record});
      else payload = await readPage('staff_directory_detail',{p_kind:tab==='Users'?'user':'workspace',p_id:record,p_offset:paymentsOffset});
      if (!current()) return;
      access = {customer:payload.customer,staff_role:payload.role};
    }
    role = access.staff_role;
    if (previous && role!==previous.role) staffSearchHistory.clear();
    customer = access.customer === true;
    allowed = permittedStaffTabs(role);
    if (!allowed.length && access.customer !== true) throw sessionError(accountUnavailable,'account_unavailable');
    if (session.appAccess?.staff_role !== role || session.appAccess?.customer !== access.customer) {
      setSession({...session,appAccess:access});
    }
    if (!allowed.length) { clearStaffView(); location.replace('/workspace'); return; }
    if (!allowed.includes(tab)) throw Error('Your staff role does not have access to this section.');
    if (search && role!==search.role) return adminPage('reload');

    const pages = previous?.role === role ? previous.pages : new Map();
    if (methods) {
      // Keep payment details out of the navigation cache and the list markup.
      if (payload.country!==country || !paymentCountryName(country)) throw Error('Select a valid payment country from Payment Methods.');
      result=renderStaffPage(tab,role,payload);
    } else if (direct) {
      result=staffNoticeRecord(tab,role,notice,payload,record);
    } else if (record) {
      result=renderStaffRecord(tab,role,payload,record,offset,paymentsOffset);
    } else if (!result) {
      result = financeDetail ? {} : renderStaffPage(tab,role,payload,offset,search);
      if (financeDetail || financeSummary) result.finance=payload.finance;
      // Discard expired pages as the operator moves through long directories.
      for (const pageKey of pages.keys()) if (!cachedStaffSection(pages,pageKey,now)) pages.delete(pageKey);
      if (!financeDetail && !search && tab!=='Plans') pages.set(key,{result,fetchedAt:now});
    }
    adminData = {...result,userId,role,customer,pages};
    const body = (tab==='Analytics'?staffFinance.tabs(financeDetail):'')+
      (financeDetail || financeSummary?staffFinance.render(result.finance,financeDetail):'')+
      (result.overview ? renderStaffOverview(result.overview) : result.body || '');
    if (hasShell && previous.role === role && previous.customer === customer) {
      const main = document.getElementById('staff-content');
      main.querySelector('.staff-dashboard-body').innerHTML = body;
      main.removeAttribute('aria-busy');
    } else {
      root.innerHTML = staffLayout(role,allowed,tab,body,now,customer);
    }
    staffBell.mount(mode);
    globalThis.policyReview?.mount(document.getElementById('staff-content'));
    if (tab==='Settings' && role==='Super Admin' && window.Capacitor?.isNativePlatform?.()) void loadStaffAndroidNotice(root.querySelector('[data-android-manage]'));
    if (financeDetail && result.finance) staffFinance.restore();
    if (direct && notice==='ticket' && mode==='alert') root.querySelector('#staff-content [data-thread]')?.click();
    const detailName=root.querySelector('.staff-record-name');
    document.title = (detailName?'Record details · ':'')+tab+' · Platform Admin | Mushavo Budget';
    if (detailName && mode==='navigate') detailName.focus({preventScroll:true});
    if (mode === 'refresh') {
      const refresh = root.querySelector('[data-staff-refresh]');
      refresh.disabled = false;
      refresh.innerHTML = staffIcon('refresh') + 'Refresh';
      refresh.focus({preventScroll:true});
    }
  } catch (error) {
    if (!current()) return;
    if (error.code==='staff_mfa_required') { await staffCodeGate(current); return; }
    if (redirectSessionError(error)) { clearStaffView(); return; }
    // On missing or inaccessible deep links the server can reject before returning a role.
    if ((record || search || methods) && !allowed) {
      try {
        const access=await readPage('app_access',{});
        if (!current()) return;
        if (access.staff_mfa_required) { await staffCodeGate(current); return; }
        role=access.staff_role;
        customer=access.customer===true;
        allowed=permittedStaffTabs(role);
        if (!allowed.length && access.customer===true) { clearStaffView(); location.replace('/workspace'); return; }
      } catch (accessError) {
        if (!current()) return;
        if (redirectSessionError(accessError)) { clearStaffView(); return; }
      }
    }
    if (allowed?.length) {
      adminData = {userId,role,customer,pages:new Map()};
      const back=record && allowed.includes(tab)?(direct?staffNoticeBack(tab):staffRecordBack(tab,offset)):'';
      const retryBar=search && allowed.includes(tab) && role===search.role?staffSearchBar(tab,search):'';
      const message=back+retryBar+'<p role="alert">'+safe(error.message)+'</p><button type="button" data-staff-refresh>Try again</button>';
      root.innerHTML = staffLayout(role,allowed,tab,message,new Date(),customer);
      staffBell.mount();
    } else {
      staffBell.reset();
      adminData = null;
      root.innerHTML = staffNotice(error);
    }
  } finally {
    if (staffPageRead === controller) staffPageRead = null;
  }
}

function navigateStaffSection(event) {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey ||
      event.shiftKey || event.altKey) return;
  const link = event.target.closest('a[href]');
  if (!link || !link.closest('.staff-app') || link.target || link.hasAttribute('download') || link.getAttribute('href').startsWith('#')) return;
  const target = new URL(link.href);
  if (target.origin !== location.origin || target.pathname.replace(/\/$/, '') !== '/admin') return;
  event.preventDefault();
  if (globalThis.unsavedWork?.hasPending()) {
    if(target.href!==location.href) location.assign(target.href);
    return;
  }
  const keepSearch=target.searchParams.get('tab')===selectedTab() &&
    (target.searchParams.has('record') || link.matches('.staff-record-back'));
  if (target.href !== location.href) history.pushState(keepSearch?history.state:null, '', target.href);
  else if (!keepSearch && history.state?.staffSearch) history.replaceState(null,'',target.href);
  adminPage('navigate');
  window.scrollTo(0, 0);
}
function clearStaffView() {
  staffSearchHistory.clear();
  staffBell.reset();
  ++staffRequest;
  staffPageRead?.abort();
  staffPageRead = null;
  adminData = null;
  if (dlg.open) dlg.close();
  root.replaceChildren();
}

function syncStaffSession(restored = false) {
  if (loc() !== '/admin') return;
  if (globalThis.mushavoAccounts) {
    if (restored && globalThis.mushavoAccounts.isCurrent(session?.user?.id)) return adminPage();
    return;
  }
  let next;
  try { next = JSON.parse(localStorage.getItem('mb.session') || 'null'); } catch { next = null; }
  const previous = session;
  // Adopt the shared session without writing it back to the other tabs.
  session = next;
  if (!next?.access_token || !next.user?.id || next.user.id !== previous?.user?.id) {
    clearStaffView();
    location.replace('/app.html');
    return;
  }
  if (restored || next.appAccess?.staff_role !== previous.appAccess?.staff_role ||
      next.appAccess?.customer !== previous.appAccess?.customer) {
    clearStaffView();
    return adminPage();
  }
}
globalThis.addEventListener?.('storage', event => {
  if (event.key === 'mb.session' || event.key === null) syncStaffSession();
});
globalThis.addEventListener?.('pagehide', event => {
  if (event.persisted && loc() === '/admin') clearStaffView();
});
globalThis.addEventListener?.('pageshow', event => {
  if (event.persisted) syncStaffSession(true);
});
document.addEventListener('click', navigateStaffSection);
globalThis.addEventListener?.('popstate', () => {
  if (loc() === '/admin') adminPage('navigate');
});
document.addEventListener('click',event=>{
  const button=event.target.closest('button');
  if(!button)return;
  if (button.hasAttribute('data-staff-clear')) return submitStaffSearch(button.form,true);
  if (button.hasAttribute('data-staff-all-requests')) {
    const form=root.querySelector('[data-staff-search="Finance"]');
    if (form) {
      form.elements.filter.value='Requests';
      submitStaffSearch(form);
      window.scrollTo(0,0);
    }
    return;
  }
  if(button.hasAttribute('data-staff-offset') && !button.disabled) {
    const target = new URL(location.href);
    const offset = Number(button.dataset.staffOffset);
    if (offset) target.searchParams.set('offset',String(offset));
    else target.searchParams.delete('offset');
    history.pushState(history.state,'',target.href);
    adminPage('navigate');
    window.scrollTo(0,0);
    return;
  }
  if(button.matches?.('.staff-menu-toggle')){
    button.setAttribute('aria-expanded',String(button.getAttribute('aria-expanded')!=='true'));
  }
  if('staffRefresh' in button.dataset){
    button.disabled=true;
    button.textContent='Refreshing…';
    document.getElementById('staff-content')?.setAttribute('aria-busy','true');
    adminPage('refresh');
  }
});
document.addEventListener('keydown',event=>{
  if(event.key!=='Escape')return;
  const toggle=event.target.closest?.('.staff-sidebar')?.querySelector('.staff-menu-toggle[aria-expanded="true"]');
  if(!toggle||!toggle.getClientRects().length)return;
  toggle.setAttribute('aria-expanded','false');
  toggle.focus();
});
document.addEventListener('change',event=>{
  if(!event.target.matches?.('select[data-period]')||!adminData?.overview)return;
  const period=activityPeriod(event.target.value);
  const query=new URLSearchParams(location.search);
  query.set('period',period);
  history.replaceState(history.state,'',location.pathname+'?'+query+location.hash);
  const chart=event.target.closest('[data-staff-chart]');
  chart.outerHTML=activityChart(adminData.overview,period);
  root.querySelector('select[data-period]')?.focus({preventScroll:true});
});


document.addEventListener('click',async event=>{
  const button=event.target.closest?.('[data-staff-answer-request]'),view=adminData;
  if (!button || button.disabled || !button.isConnected || !['Finance','Super Admin'].includes(view?.role)) return;
  button.disabled=true;
  button.textContent='Updating…';
  const finish=globalThis.unsavedWork?.begin();
  try {
    await rpc('close_payment_request',{p_id:button.dataset.staffAnswerRequest});
    view.pages.clear();
    if (adminData!==view) return;
    notify('Payment instruction request marked answered.');
    await adminPage('refresh');
  } catch(error) {
    if (adminData!==view) return;
    if (redirectSessionError(error)) { clearStaffView(); return; }
    if (error.status===403) { await adminPage(); return; }
    notify('Could not update this request. Refresh and try again.');
  } finally {
    finish?.();
    button.disabled=false;
    button.textContent='Mark answered';
  }
});

document.addEventListener('click',async event=>{
  const button=event.target.closest?.('[data-staff-start-payment-review],[data-staff-invoice-proof]');
  if (!button || !['Finance','Super Admin'].includes(adminData?.role)) return;
  const view=adminData, i=view.invoice;
  if (!i || i.id!==(button.dataset.staffStartPaymentReview || button.dataset.staffInvoiceProof)) return;
  if (button.hasAttribute('data-staff-invoice-proof')) {
    if (!i.proof_path) return;
    const popup=window.open('about:blank','_blank');
    if (!popup) { notify('Allow a new tab to view the proof.'); return; }
    popup.opener=null;
    try {
      const signed=await post('/storage/v1/object/sign/billing-proofs/'+i.proof_path.split('/').map(encodeURIComponent).join('/'),{expiresIn:60});
      if (adminData!==view || !button.isConnected) { popup.close(); return; }
      popup.location.replace(backendUrl('/storage/v1'+signed.signedURL));
    } catch(error) { popup.close(); notify(error.message); }
    return;
  }
  if (i.status!=='In review') return;
  modal('Review subscription payment',line(i.plan,money(i.amount,i.currency)+' · '+(i.reference || i.id))+
    '<form class="fields" data-staff-payment-review="'+safe(i.id)+'"><label>Review reason<textarea name="reason" maxlength="1000"></textarea></label><p class="error" role="alert" hidden></p><div class="row"><button type="submit" class="primary" value="approve">Approve payment</button><button type="submit" value="decline">Decline payment</button></div></form>');
});
document.addEventListener('submit',async event=>{
  const f=event.target;
  if(!f.matches?.('[data-staff-payment-review]'))return;
  event.preventDefault();
  if(f.dataset.saving || !event.submitter || !['Finance','Super Admin'].includes(adminData?.role))return;
  const approved=event.submitter.value==='approve',reason=f.elements.reason.value.trim();
  const error=f.querySelector('[role="alert"]');
  if(!approved && !reason){error.hidden=false;error.textContent='Enter a reason for declining this payment.';f.elements.reason.focus();return;}
  f.dataset.saving='true';
  const buttons=f.querySelectorAll('button');buttons.forEach(b=>b.disabled=true);
  const finish=globalThis.unsavedWork?.begin(f);
  try {
    await rpc('billing_review',{p_id:f.dataset.staffPaymentReview,p_approve:approved,p_reason:reason || null});
    finish?.(true);
    dlg.close();notify(approved?'Payment approved.':'Payment declined.');await adminPage();
  } catch(e){error.hidden=false;error.textContent=e.message;}
  finally {finish?.();delete f.dataset.saving;buttons.forEach(b=>b.disabled=false);}
});


function staffPriceForm(priceId) {
  if(adminData?.role!=='Super Admin')return;
  const price=priceId?adminData.prices?.find(p=>p.id===priceId):null;
  if(priceId && !price)throw Error('Refresh the price catalogue.');
  const code=price?.currency || 'USD';
  const identity=price?hidden('id',price.id)+line(price.plan,price.cycle+' · '+code):
    select('Plan','plan',names)+select('Cycle','cycle',['Monthly','Annual'])+currencyPicker('Billing currency','currency',code);
  const seatPrice=(label,key)=>'<label>'+label+'<input type="number" name="'+key+'" min="0" step="'+safe(currencyStep(code))+'" data-seat-price value="'+safe(price?.[key]??'')+'"></label>';
  const controls='<div data-shared-seat-fields'+((price?.plan || 'Personal')==='Personal'?' hidden':'')+'><label>Included people<input type="number" name="included_seats" min="1" max="100" step="1" value="'+safe(price?.included_seats??'')+'"><small>Leave blank to use the plan catalogue allowance.</small></label>'+
    seatPrice('Monthly price per additional person','monthly_seat_price')+
    '<div data-business-seat-rate'+((price?.plan || 'Personal')==='Business'?'':' hidden')+'>'+seatPrice('Business price per additional seat for this billing period','term_seat_price')+'</div></div>'+
    '<small>Manage USD instructions under <strong>Configuration → Payment Methods</strong>. For other currencies, customers can request instructions from the team.</small>';
  modal(price?'Edit plan price':'Publish a plan price',form('price',identity+amountInput('Price','amount',code,{value:price?.amount || ''})+controls,price?'Save price':'Publish price'));
}
document.addEventListener('change',event=>{
  const el=event.target, f=el.form;
  if(f?.dataset.form!=='price')return;
  if(el.name==='currency' && currencies.has(el.value))for(const rate of f.querySelectorAll('[data-seat-price]'))rate.step=currencyStep(el.value);
  if(el.name==='plan') {
    f.querySelector('[data-shared-seat-fields]').hidden=el.value==='Personal';
    f.querySelector('[data-business-seat-rate]').hidden=el.value!=='Business';
  }
});
async function writeStaffPrice(values) {
  if(adminData?.role!=='Super Admin')throw Error('Administrator access required.');
  const existing=values.id && adminData.prices?.find(p=>p.id===values.id);
  if(values.id && !existing)throw Error('Refresh the price catalogue.');
  const plan=existing?.plan || values.plan,code=existing?.currency || values.currency;
  if(!currencies.has(code))throw Error('Select a billing currency.');
  const decimal=value=>{
    if(!value)return null;
    const units=minorUnits(value,code);
    if(units<0n)throw Error('Prices must be zero or greater.');
    return decimalAmount(units,code);
  };
  const fields={amount:decimal(values.amount),included_seats:plan==='Personal'?1:values.included_seats?Number(values.included_seats):null,
    monthly_seat_price:plan==='Personal'?null:decimal(values.monthly_seat_price),term_seat_price:plan==='Business'?decimal(values.term_seat_price):null};
  if(!existing)return post(q('prices'),{...fields,plan,currency:code,cycle:values.cycle});
  const rows=await api(q('prices?id=eq.'+encodeURIComponent(existing.id)+'&select=id'),{method:'PATCH',body:fields,headers:{Prefer:'return=representation'}});
  if(rows.length!==1)throw Error('The price changed or is unavailable. Refresh and try again.');
}


document.addEventListener('click',async event=>{
  const button=event.target.closest?.('[data-family-allowance]');
  if (!button || button.disabled || adminData?.role!=='Super Admin') return;
  button.disabled=true;
  try {
    const account=await rpc('staff_family_allowance',{p_user_id:button.dataset.familyAllowance,p_limit:null});
    if (!button.isConnected || adminData?.role!=='Super Admin') return;
    modal('Family ownership allowance','<p>'+safe(account.email)+' currently owns '+safe(account.owned)+' family workspaces.</p>'+
      form('staff-family-allowance','<input type="hidden" name="user_id" value="'+safe(account.user_id)+'">'+
        field('Allowed family workspaces','limit','number','min="0" max="2147483647" step="1" value="'+safe(account.allowance)+'"')+
        '<p>Customers with an active Family subscription can create families up to this allowance. Lowering it keeps their existing families.</p>','Save allowance'));
    dlg.querySelector('[name=limit]').focus();
  } catch(error) {notify(error.message||'The allowance could not be loaded.');}
  finally {button.disabled=false;}
});
pageForms.set('staff-family-allowance',async (_type,values)=>{
  if (adminData?.role!=='Super Admin') throw Error('Super Admin access required.');
  const limit=Number(values.limit);
  if (!Number.isInteger(limit) || limit<0 || limit>2147483647) throw Error('Enter a nonnegative whole number.');
  await rpc('staff_family_allowance',{p_user_id:values.user_id,p_limit:limit});
  dlg.close();
  notify('Family ownership allowance saved.');
});

const staffCodeInput='<label>Authenticator code<input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required></label>';

async function staffCodeGate(current) {
  staffSearchHistory.clear();
  staffBell.reset();
  adminData=null;
  root.innerHTML='<div class="staff-app">'+staffHeader()+'<main class="staff-notice" id="staff-content"><h1>Verify your staff sign-in</h1><div data-staff-code-gate role="status">Loading authenticators…</div></main></div>';
  const mount=root.querySelector('[data-staff-code-gate]');
  try {
    const {factors=[]}=await api('/auth/v1/user');
    if (!current() || !mount.isConnected) return;
    mount.removeAttribute('role');
    const verified=factors.filter(f=>f.status==='verified' && f.factor_type==='totp');
    if (!verified.length) {
      mount.textContent='No supported authenticator is available for this account. Contact the operator responsible for staff account recovery.';
      return;
    }
    const choices=verified.map((f,i)=>'<option value="'+safe(f.id)+'">'+safe(f.friendly_name||'Authenticator '+(i+1))+'</option>').join('');
    mount.innerHTML='<form class="fields" data-staff-code>'+ (verified.length===1?
      '<input type="hidden" name="factor" value="'+safe(verified[0].id)+'">':'<label>Authenticator<select name="factor">'+choices+'</select></label>')+
      staffCodeInput+'<p role="alert" class="error"></p><button type="submit">Verify and open staff console</button></form>'+
      '<p>Lost your device? Use the authenticator restored from your secure backup, or contact your account recovery operator.</p>';
  } catch(error) {
    if(current() && mount.isConnected) root.innerHTML=staffNotice(error);
  }
}

document.addEventListener('click',event=>{
  if(!event.target.closest?.('[data-staff-authenticator]') || !adminData?.role) return;
  modal('Staff sign-in security','<form class="fields" data-staff-enrol><label>Authenticator name<input name="label" placeholder="My phone" maxlength="64" required></label>'+
    '<p>Add an authenticator app for staff sign-in. Have a separate secure place to keep the setup key so you can recover access if this device is lost.</p>'+
    '<p role="alert" class="error"></p><button type="submit">Set up authenticator</button></form>');
});
document.addEventListener('close',event=>{
  // Discard the one-time setup key as soon as the operator leaves this dialog.
  if(event.target===dlg && !dlg.open && dlg.querySelector('[data-staff-enrol],[data-staff-code]')) dlg.replaceChildren();
},true);
async function submitStaffAuthenticator(event) {
  const form=event.target;
  if(!form.matches?.('[data-staff-enrol],[data-staff-code]')) return;
  event.preventDefault();
  const submit=form.querySelector('[type=submit]');
  if(submit.disabled) return;
  const userId=session?.user?.id;
  const current=()=>userId && session?.user?.id===userId && form.isConnected && (!form.closest('dialog') || dlg.open);
  submit.disabled=true;
  const errorText=form.querySelector('[role=alert]');
  errorText.textContent='';
  const finish=globalThis.unsavedWork?.begin(form);
  let saved=false;
  try {
    if(form.hasAttribute('data-staff-enrol')) {
      if(!adminData?.role) throw Error('Open the staff console again to verify access.');
      const factor=await api('/auth/v1/factors',{method:'POST',body:{factor_type:'totp',issuer:'Mushavo Budget',friendly_name:form.elements.label.value.trim()}});
      if(!current()) return;
      if(!factor.id || !factor.totp?.secret) throw Error('Authenticator setup could not start.');
      form.innerHTML='<input type="hidden" name="factor" value="'+safe(factor.id)+'"><p>In your authenticator app, add a time-based key for Mushavo Budget. Enter this setup key and save a copy in a separate, secure location.</p>'+
        '<p><code translate="no">'+safe(factor.totp.secret)+'</code></p>'+
        '<label><input type="checkbox" required> I can recover this key if I lose my authenticator device.</label>'+staffCodeInput+
        '<p role="alert" class="error"></p><button type="submit">Verify and finish setup</button>';
      form.removeAttribute('data-staff-enrol');
      form.setAttribute('data-staff-code','');
      saved=true;
      return;
    }
    const factorPath='/auth/v1/factors/'+encodeURIComponent(form.elements.factor.value);
    const challenge=await api(factorPath+'/challenge',{method:'POST',body:{}});
    if(!current()) return;
    const verified=await api(factorPath+'/verify',{method:'POST',body:{challenge_id:challenge.id,code:form.elements.code.value}});
    // Verification rotates the session. Keep the new tokens even if the dialog
    // closed while the provider was responding, but never switch accounts.
    if(session?.user?.id!==userId) return;
    if(!verified.access_token || !verified.refresh_token || (verified.user && verified.user.id!==userId)) throw Error('Could not verify this session. Sign in and try again.');
    setSession({...session,...verified,user:verified.user||session.user});
    saved=true;
    if(!current()) return;
    if(session.pendingProfile && typeof workspaceProfiles!=='undefined'){
      const access=await checkAccess();
      if(!current())return;
      if(!access.staff_mfa_required && workspaceProfiles.scoped(session) &&
         !['Payment Methods','Finance'].includes(new URLSearchParams(location.search).get('tab'))){
        if(dlg.open)dlg.close();
        location.replace('/workspace/');
        return;
      }
    }
    if(dlg.open) dlg.close();
    await adminPage();
  } catch(error) {
    if(current()) errorText.textContent=error.message;
  } finally {
    finish?.(saved);
    if(current()) submit.disabled=false;
  }
}
document.addEventListener('submit',submitStaffAuthenticator);

// Only customer-facing payment directions belong here. The server controls
// access, accepted fields, the published state and the revision on every write.
const walletFields=[['name','Registered name'],['number','Wallet number']];
const staffMethods={
  bank_transfer:{hint:'Bank account and branch',fields:[['bank','Bank name'],['account_name','Account holder'],['account_number','Account number'],['branch','Branch']]},
  ecocash:{hint:'EcoCash wallet',fields:walletFields},
  innbucks:{hint:'InnBucks wallet',fields:walletFields},
  cash:{hint:'Where and how to pay in cash',fields:[['instructions','Where, when and who to pay']]},
  other:{hint:'Another way to pay',fields:[['instructions','Payment method and instructions']]}
};
function staffMethodState(enabled) {
  return '<span class="staff-method-state" data-enabled="'+enabled+'">'+(enabled?'Enabled':'Disabled')+'</span>';
}
function staffMethodKeys(country) {
  return country==='ZW'?Object.keys(staffMethods):['bank_transfer','cash','other'];
}
function staffMethodsPage(country,methods) {
  const keys=staffMethodKeys(country);
  if (!Array.isArray(methods) || methods.length!==keys.length || methods.some(row=>row.country!==country))
    throw Error('Could not confirm the payment methods for this country. Refresh and try again.');
  const rows=keys.map(key=>{
    const method=staffMethods[key];
    const row=methods.find(item=>item.key===key);
    if (!row || typeof row.enabled!=='boolean') throw Error('Payment methods are unavailable. Refresh and try again.');
    return '<li class="staff-method-row"><div><h3>'+safe(row.label)+'</h3><p>'+method.hint+'</p>'+
      '<p role="status" data-method-feedback="'+key+'"></p></div>'+
      staffMethodState(row.enabled)+'<button type="button" data-staff-method="'+key+'" aria-label="Manage '+safe(row.label)+'">Manage</button></li>';
  });
  return '<section class="staff-panel staff-methods"><header class="staff-panel-head"><div><h2>Subscription payments</h2>'+
    '<p>Each country has its own payment settings. Customers see enabled methods when they choose that country on a USD quote.</p></div>'+
    '<label class="staff-method-country">Payment country<select data-staff-method-country>'+paymentCountryOptions(country)+'</select></label></header>'+
    '<div class="staff-method-summary"><h3>'+safe(paymentCountryName(country))+'</h3>'+
    '<strong class="staff-method-count" role="status">'+methods.filter(row=>row.enabled).length+' of '+rows.length+' enabled</strong></div>'+
    '<ul>'+rows.join('')+'</ul><p class="staff-method-help">For other currencies, or when all methods for this country are disabled, customers can request instructions from the team.</p></section>';
}
function staffMethodField(key,label,details,enabled) {
  const value=safe(details[key]),long=key==='note' || key==='instructions';
  const limit=long?1000:key==='number' || key==='account_number'?64:160;
  const attrs='name="'+key+'" maxlength="'+limit+'" autocomplete="off"'+
    (key==='note'?'':' data-method-required'+(enabled?' required':''));
  const input=long?'<textarea '+attrs+' rows="3">'+value+'</textarea>':
    '<input '+attrs+' type="'+(key==='number'?'tel':'text')+'" value="'+value+'">';
  return '<label'+(long?' class="staff-method-wide"':'')+'>'+label+input+'</label>';
}
function staffMethodEditor(row) {
  const fields=[...staffMethods[row.key].fields,['note','Note for customers (optional)']];
  return '<form class="fields" data-form="staff-method" data-country="'+safe(row.country)+'" data-key="'+row.key+'" data-revision="'+row.revision+'" autocomplete="off">'+
    '<fieldset aria-label="Payment details">'+
    '<p>Enter only details customers need to pay in USD. Never share PINs, one-time codes or sign-in credentials.</p>'+
    '<div class="staff-method-fields">'+fields.map(([key,label])=>staffMethodField(key,label,row.details,row.enabled)).join('')+'</div>'+
    '<label class="staff-method-publish"><input type="checkbox" role="switch" name="enabled" aria-describedby="method-help"'+(row.enabled?' checked':'')+'>'+
    '<span>Show on USD quotes for '+safe(paymentCountryName(row.country))+'</span></label>'+
    '<p id="method-help">While disabled, you can save a draft. To enable, complete all fields except the note.</p></fieldset>'+
    '<p role="alert" class="error" hidden></p><button type="submit" class="dark">Save method</button></form>';
}
document.addEventListener('change',async event=>{
  const picker=event.target;
  if (!picker.matches?.('[data-staff-method-country]') || adminData?.role!=='Super Admin' || !picker.isConnected) return;
  const country=picker.value;
  if (country===adminData.methodCountry || !paymentCountryName(country)) return;
  const target=new URL(location.href);
  target.searchParams.set('country',country);
  history.replaceState(null,'',target.href);
  // Navigation clears the previous list immediately and invalidates pending edits.
  await adminPage('navigate');
  if (adminData?.methodCountry===country) root.querySelector('[data-staff-method-country]')?.focus({preventScroll:true});
});
document.addEventListener('click',async event=>{
  const button=event.target.closest?.('[data-staff-method]'),view=adminData;
  if (!button || button.disabled || view?.role!=='Super Admin' || view.loadingMethod) return;
  const key=button.dataset.staffMethod,country=view.methodCountry;
  if (!country || !staffMethodKeys(country).includes(key)) return;
  view.loadingMethod=true;
  const status=root.querySelector('[data-method-feedback="'+key+'"]');
  status.textContent='Loading payment details…';
  try {
    // Read again when opening the editor so a revoked role cannot reveal details.
    const methods=await rpc('staff_payment_methods',{p_country:country});
    if (view!==adminData || !button.isConnected) return;
    status.textContent='';
    if (dlg.open) return;
    const row=methods.find(item=>item.key===key && item.country===country);
    if (!row || !Number.isSafeInteger(row.revision)) throw Error();
    button.focus({preventScroll:true});
    modal(safe(row.label)+'<small class="staff-method-location">'+safe(paymentCountryName(country))+'</small>',staffMethodEditor(row));
    dlg.querySelector('[data-method-required]').focus({preventScroll:true});
  } catch(error) {
    if (view!==adminData) return;
    if (redirectSessionError(error)) { clearStaffView(); return; }
    if (error.status===403) { await adminPage(); return; }
    status.textContent='Could not load payment details. Refresh and try again.';
  } finally { view.loadingMethod=false; }
});
document.addEventListener('change',event=>{
  const toggle=event.target;
  if (toggle.form?.dataset.form!=='staff-method' || toggle.name!=='enabled') return;
  for (const field of toggle.form.querySelectorAll('[data-method-required]')) field.required=toggle.checked;
});
document.addEventListener('close',event=>{
  if (event.target===dlg && !dlg.open && dlg.querySelector('[data-form="staff-method"]')) dlg.replaceChildren();
},true);
pageForms.set('staff-method',async (_type,values,f)=>{
  const view=adminData,key=f.dataset.key,country=f.dataset.country,enabled=f.elements.enabled.checked;
  if (view?.role!=='Super Admin' || !country || country!==view.methodCountry ||
      !staffMethodKeys(country).includes(key) || !f.isConnected || !dlg.open)
    throw Error('Open Payment Methods as a Super Admin.');
  const details={};
  for (const [name,label] of staffMethods[key].fields) {
    const value=values[name]?.trim();
    if (enabled && !value) {
      f.elements.namedItem(name).focus();
      throw Error('Complete the “'+label+'” field before enabling this method.');
    }
    if (value) details[name]=value;
  }
  if (values.note?.trim()) details.note=values.note.trim();
  const inputs=f.querySelector('fieldset'),save=f.querySelector('[type="submit"]');
  inputs.disabled=true;
  save.textContent='Saving…';
  try {
    const updated=await rpc('save_payment_method',{p_country:country,p_key:key,p_details:details,p_enabled:enabled,p_revision:Number(f.dataset.revision)});
    if (adminData!==view) return;
    if (updated?.country!==country || updated.key!==key || updated.enabled!==enabled) throw Error();
    if (f.isConnected && dlg.open) dlg.close();
    const button=root.querySelector('[data-staff-method="'+key+'"]');
    button.previousElementSibling.outerHTML=staffMethodState(enabled);
    const count=root.querySelectorAll('.staff-method-state[data-enabled="true"]').length;
    root.querySelector('.staff-method-count').textContent=count+' of '+staffMethodKeys(country).length+' enabled';
    const feedback=root.querySelector('[data-method-feedback="'+key+'"]');
    feedback.textContent=updated.label+' saved. '+(enabled?'Enabled':'Disabled')+' for '+paymentCountryName(country)+'.';
  } catch(error) {
    if (adminData!==view) return;
    if (error.status===403 || error.code==='staff_mfa_required') { await adminPage(); return; }
    if (error.code==='session_expired' || error.code==='account_unavailable') { clearStaffView(); throw error; }
    const message=error.status===409 || error.code==='40001'
      ? 'This method changed during editing. Close and reopen it to review the latest details.'
      : 'Could not confirm the change. Check the details and refresh before trying again.';
    if (f.isConnected && dlg.open) throw Error(message);
    root.querySelector('[data-method-feedback="'+key+'"]').textContent=message;
  } finally {
    inputs.disabled=false;
    save.textContent='Save method';
  }
});

// Personal read receipts and preferences. The database owns visibility and work status.
const staffBell=(()=>{
  const filters=['All','Unread','Needs action','Resolved'];
  const options=[
    ['changes','Staff access, pricing and payment method changes'],
    ['delivery','Email failures and uncertain deliveries'],
    ['daily','Daily registrations and approved payments']
  ];
  const icon=path=>'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="'+path+'"/></svg>';
  const check=icon('M4 12l5 5L20 6');
  const bell=icon('M18 9a6 6 0 0 0-12 0c0 4-1.5 6-3 8h18c-1.5-2-3-4-3-8ZM10 20a2.5 2.5 0 0 0 4 0');
  const tool=(action,title,path)=>'<button type="button" class="inbox-tool" data-alert-'+action+' aria-label="'+title+'" title="'+title+'">'+icon(path)+'</button>';
  function header(){
    return '<button type="button" class="staff-bell" data-staff-bell aria-haspopup="dialog" aria-expanded="false" aria-controls="staff-inbox" aria-label="Notifications" title="Notifications">'+
      bell+'<span class="staff-bell-count" aria-hidden="true" hidden></span></button>'+
      '<dialog id="staff-inbox" data-staff-notifications class="staff-inbox" aria-labelledby="staff-inbox-title">'+
        '<div class="inbox-top"><h2 id="staff-inbox-title">Notifications</h2>'+
          tool('settings','Notification preferences','M3 7h4m4 0h10m-18 10h10m4 0h4M7 7a2 2 0 1 0 4 0 2 2 0 1 0-4 0M13 17a2 2 0 1 0 4 0 2 2 0 1 0-4 0')+
          tool('refresh','Refresh notifications','M20 10a8 8 0 1 0-2 8m2-14v6h-6')+
          tool('close','Close notifications','M6 6l12 12M6 18L18 6')+'</div>'+
        '<div class="inbox-filters" role="group" aria-label="Filter notifications">'+filters.map((name,i)=>
          '<button type="button" data-alert-filter="'+name+'" aria-pressed="'+(i===0)+'">'+name+'</button>').join('')+'</div>'+
        '<div class="inbox-message" role="alert"></div><div class="inbox-scroll" data-alert-list tabindex="0" aria-label="Notification history"></div>'+
        '<div class="inbox-footer"><span role="status"></span><button type="button" data-alert-read-all disabled>Mark all as read</button></div></dialog>';
  }
  function preferences(){
    return '<form class="staff-panel staff-alert-settings" data-alert-preferences>'+
      '<header class="staff-panel-head"><div><h2>Notification preferences</h2>'+
      '<p>Choose optional updates for your bell. Items that need action stay on. Your email settings are unchanged.</p></div></header>'+
      '<fieldset disabled><legend>Optional notifications</legend>'+options.map(([key,label])=>
        '<label><input type="checkbox" data-alert-pref="'+key+'">'+label+'</label>').join('')+'</fieldset>'+
      '<div><button type="submit" data-alert-save disabled>Save preferences</button><span role="status">Loading preferences…</span></div></form>';
  }

  // Use only the compact metadata approved for previews. Never render ticket text or payment references.
  function describe({kind,meta={},state}) {
    const m=meta||{}, resolved=state==='resolved';
    const country=()=>paymentCountryName(m.country) || 'Other country';
    switch(kind){
      case 'invoice': {
        const noun=m.purchase_type==='renew'?'renewal':m.purchase_type==='seats'?'extra seats':'payment';
        return [[m.plan,noun,resolved?'reviewed':'awaiting review'].filter(Boolean).join(' '),'Finance','Open invoice'];
      }
      case 'instructions':return [resolved?'Payment instructions answered':'Payment instructions requested',country(),'View request'];
      case 'enquiry':return [resolved?'Contact enquiry closed':'New contact enquiry','Support','Open enquiry'];
      case 'deletion':return [resolved?'Account deletion review ended':'Account deletion requested','Support','Review enquiry'];
      case 'ticket':return [resolved?'Support ticket updated':m.reply?'Customer replied to a support ticket':'New support ticket','Support','Open thread'];
      case 'role':return ['Staff access '+m.change,m.role || m.previous,'Open users'];
      case 'method':return [({bank_transfer:'Bank transfer',ecocash:'EcoCash',innbucks:'InnBucks',cash:'Cash',other:'Other payment method'})[m.method]+
        (m.enabled?' enabled or updated':' disabled'),country(),'View payment methods'];
      case 'price':return [m.plan+' price '+m.change,[m.cycle,m.currency].filter(Boolean).join(' · '),'View pricing'];
      case 'plan':return [m.plan+' plan switched '+(m.available?'on':'off'),'Plan availability','Open plans'];
      case 'signups':return [m.count+' new '+(m.count===1?'registration':'registrations'),m.day+' UTC','View users'];
      case 'sales':return [m.count+' approved '+(m.count===1?'payment':'payments')+' · '+money(m.amount,m.currency),m.day+' UTC','Open Finance'];
      case 'reminder_mail':case 'subscription_mail':case 'payment_mail': {
        const type={reminder_mail:'Reminder',subscription_mail:'Subscription',payment_mail:'Payment'}[kind];
        return [type+' emails need review',m.day+' UTC · '+m.failed+' failed · '+m.unknown+' unconfirmed','Check delivery status before resending.'];
      }
      default:return ['Staff notification','Platform Admin','View record'];
    }
  }
  function row(item,i) {
    const [title,detail,link]=describe(item);
    const date=new Date(item.at),when=date.toLocaleString(undefined,{month:'short',day:'numeric',year:'numeric',hour:'numeric',minute:'2-digit'});
    const overdue=item.state==='action' && Date.now()-date.getTime()>=utcDay;
    const high=overdue || ['deletion','invoice','role','method','payment_mail','subscription_mail','reminder_mail'].includes(item.kind);
    const [tone,label]=item.state==='resolved'?['resolved','Resolved']:high?['high',overdue?'Over 24h':'High priority']:
      item.state==='action'?['medium','Needs action']:['info','Update'];
    const action=staffAlertHref(item);
    const intro='<span>'+safe(title)+'</span><span class="inbox-meta"><span class="inbox-level" data-tone="'+tone+'">'+label+
      '</span><time datetime="'+safe(item.at)+'">'+safe(when)+'</time></span>'+
      '<span class="inbox-meta">'+safe(detail)+'</span><span class="inbox-action">'+
      safe(action?link+' →':item.kind.endsWith('_mail')?link:'')+'</span>';
    const name=safe((item.read?'':'Unread. ')+title+'. '+detail+'. '+label+'. '+when+'. '+link);
    return '<li class="inbox-entry" data-alert-kind="'+safe(item.kind)+'" data-alert-index="'+i+'"'+(item.read?'':' data-unread')+'>'+
      (action?'<button class="inbox-item" type="button" data-alert-open aria-label="'+name+'">'+intro+'</button>':
        '<div class="inbox-item">'+intro+'</div>')+
      (item.read?'':'<button type="button" data-alert-read title="Mark as read" aria-label="Mark as read · '+safe(title)+'">'+check+'</button>')+'</li>';
  }

  let active;
  const reset=()=>{active?.stop();active=null;};
  function mount(mode){
    const trigger=root.querySelector('[data-staff-bell]');
    if(!trigger || !adminData?.userId || adminData.userId!==session?.user?.id){reset();return;}
    const page=location.pathname+location.search;
    if(active?.current()){active.visit(page,mode);return;}
    reset();
    const {userId,role}=adminData, panel=root.querySelector('[data-staff-notifications]');
    const current=()=>trigger.isConnected && adminData?.userId===userId && session?.user?.id===userId && adminData.role===role;
    const $=selector=>panel.querySelector(selector);
    const list=$('[data-alert-list]'), badge=trigger.querySelector('.staff-bell-count'),markAll=$('[data-alert-read-all]');
    const message=$('.inbox-message'), status=$('.inbox-footer span');
    const controller=new AbortController(),listen=(el,type,fn)=>el.addEventListener(type,fn,{signal:controller.signal});
    let seq=0, writing=false, loading=false, unread=0, filter='All', prefs, watermark, rows=[];
    let lastPage=page, lastRead=null, listTotal;
    const valid=()=>!controller.signal.aborted&&current();
    function denied(error){
      if(!valid())return true;
      if([401,403].includes(error.status)||['staff_mfa_required','account_unavailable','session_expired','42501'].includes(error.code)){
        reset();staffAlertAccessChanged();return true;
      }
      return false;
    }
    function settings(){
      const section=root.querySelector('[data-alert-preferences]');
      if(!section || role!=='Super Admin' || section.hasAttribute('data-editing'))return;
      const legend=section.querySelector('[role=status]');
      if(!prefs){
        if(!loading)legend.textContent='Open the bell to retry loading preferences.';
        return;
      }
      const fieldset=section.querySelector('fieldset');
      if(fieldset.disabled)legend.textContent='';
      for(const input of section.querySelectorAll('[data-alert-pref]'))input.checked=!!prefs[input.dataset.alertPref];
      fieldset.disabled=false;
      section.querySelector('[data-alert-save]').disabled=false;
    }
    function count(data){
      unread=data.unread;
      badge.textContent=unread>99?'99+':String(unread);
      badge.hidden=unread===0;
      trigger.setAttribute('aria-label','Notifications, '+unread+' unread');
      trigger.title='Notifications';
      prefs=data.preferences;
      settings();
    }
    function paint(data,more){
      const position=list.scrollTop, focus=document.activeElement;
      const item=focus?.closest('[data-alert-index]');
      const was=rows[item?.dataset.alertIndex];
      const target=focus?.matches('[data-alert-read]')?'[data-alert-read]':'[data-alert-open]';
      rows=more?rows.concat(data.items):data.items;
      watermark=data.watermark;
      listTotal=data.total;
      const seen=new Set();
      rows=rows.filter(r=>!seen.has(r.version)&&seen.add(r.version));
      const empty={'All':'No notifications yet','Unread':'You’re all caught up','Needs action':'Nothing needs action','Resolved':'No resolved items yet'};
      const html=rows.length?'<ul>'+rows.map(row).join('')+'</ul>':
        '<div class="inbox-empty"><b>'+empty[filter]+'</b>New activity will appear here.</div>';
      list.innerHTML=html+(rows.length<data.total && data.items.length?
        '<div class="inbox-more"><button type="button" data-alert-more>Load more</button></div>':'');
      list.scrollTop=position;
      status.textContent=unread+' unread';
      if(was || focus?.hasAttribute('data-alert-more')){
        const i=was?rows.findIndex(r=>r.version===was.version):rows.length-data.items.length;
        const el=list.querySelector('[data-alert-index="'+Math.max(0,i<0?Number(item?.dataset.alertIndex||0):i)+'"]');
        (el?.querySelector(target)||el?.querySelector('button')||list).focus({preventScroll:!more});
      }
    }
    function busy(){
      markAll.disabled=writing||loading||!unread||!watermark;
      list.setAttribute('aria-busy',String(writing||loading));
      $('[data-alert-refresh]').disabled=writing||loading;
    }
    async function refresh(more=false,automatic=false){
      if(!valid()||writing)return;
      const request=++seq,mode=panel.open?filter:'Count',offset=more?rows.length:0;
      loading=true;
      busy();
      if(panel.open&&!rows.length){
        list.innerHTML='<p class="inbox-empty" role="status">Loading notifications…</p>';
        status.textContent='';
      }
      try{
        // Refresh only pages already shown. Reading an older item must not collapse
        // the list to its first page or scroll the operator away from their place.
        let data;
        const pages=more||mode==='Count'?1:Math.max(1,Math.ceil(rows.length/25));
        for(let page=0;page<pages;page++){
          const part=await rpc('staff_notifications',{p_filter:mode,p_offset:offset+page*25},
            {signal:controller.signal,priority:mode==='Count'?'low':'auto'});
          if(!valid()||request!==seq)return;
          if(!part?.role||!Number.isInteger(part.unread))throw Error('Invalid response');
          if(part.role!==role){reset();staffAlertAccessChanged();return;}
          if(page===0) {
            // Returning to unchanged history needs only the first page. Always
            // apply the fresh badge, even if a later history page fails.
            const unchanged=automatic && pages>1 && part.total===listTotal &&
              part.watermark===watermark && part.unread===unread &&
              JSON.stringify(part.items)===JSON.stringify(rows.slice(0,25));
            lastRead=Date.now();
            count(part);
            if(unchanged){message.textContent='';return;}
          }
          data=page?{...part,items:data.items.concat(part.items)}:part;
          if(mode==='Count'||data.items.length>=part.total||!part.items.length)break;
        }
        message.textContent='';
        if(mode!=='Count' && panel.open)paint(data,more);
      }catch(error){
        if(request!==seq||denied(error))return;
        trigger.title='Notifications could not refresh. Open to retry.';
        trigger.setAttribute('aria-label',trigger.title);
        if(panel.open){
          message.textContent='Could not refresh notifications. Check your connection and select Refresh.';
          if(!rows.length)list.replaceChildren();
        }
      }finally{
        if(request===seq && valid()){
          loading=false;
          busy();
          settings();
        }
      }
    }
    function dismiss(){
      if(panel.open)panel.close();
      trigger.setAttribute('aria-expanded','false');
      ++seq;
      loading=false;
      rows=[];watermark=null;
      list.replaceChildren();
      message.textContent=status.textContent='';
    }
    async function mark(item,open){
      if(!valid()||writing)return;
      const href=open&&staffAlertHref(item);
      const version=item?item.version:watermark;
      if(!version||!panel.open)return;
      const request=++seq;
      loading=false;
      writing=true;
      busy();
      try{
        if(!item?.read)await rpc('read_staff_notifications',{p_version:version,p_all:!item});
      }catch(error){
        if(!denied(error)&&panel.open)message.textContent='Could not mark notifications as read. Refresh and try again.';
        return;
      }finally{
        writing=false;
        busy();
      }
      if(!valid())return;
      if(href && panel.open && request===seq){
        dismiss();
        staffOpenAlert(href);
      }
      await refresh();
    }
    async function save(section){
      if(!valid()||role!=='Super Admin'||writing)return;
      const controls=section.querySelector('fieldset'), button=section.querySelector('[data-alert-save]'),note=section.querySelector('[role=status]');
      const next=Object.fromEntries([...controls.querySelectorAll('[data-alert-pref]')].map(el=>[el.dataset.alertPref,el.checked]));
      controls.disabled=button.disabled=true;
      note.textContent='Saving…';
      section.dataset.editing='true';
      const finish=globalThis.unsavedWork?.begin(section);
      let saved=false;
      try{
        await rpc('save_staff_notification_preferences',{p_changes:next.changes,p_delivery:next.delivery,p_daily:next.daily});
        if(!valid())return;
        saved=true;
        prefs=next;
        delete section.dataset.editing;
        note.textContent='Preferences saved.';
        refresh();
      }catch(error){
        if(!denied(error))note.textContent='Unable to confirm your preferences. Try saving again.';
      }finally{
        finish?.(saved);
        controls.disabled=button.disabled=false;
      }
    }
    listen(root,'change',event=>{
      const section=event.target.closest('[data-alert-preferences]');
      if(section&&event.target.matches('[data-alert-pref]')){
        section.dataset.editing='true';
        section.querySelector('[role=status]').textContent='Unsaved changes';
      }
    });
    listen(root,'submit',event=>{
      if(!event.target.matches('[data-alert-preferences]'))return;
      event.preventDefault();
      if(!event.target.querySelector('[data-alert-save]').disabled)save(event.target);
    });
    $('[data-alert-settings]').hidden=role!=='Super Admin';
    listen(trigger,'click',()=>{
      if(!valid()||panel.open)return;
      trigger.setAttribute('aria-expanded','true');
      panel.showModal();
      $('[data-alert-filter][aria-pressed=true]').focus({preventScroll:true});
      refresh();
    });
    listen(panel,'cancel',event=>{event.preventDefault();dismiss();});
    listen(panel,'click',event=>{
      if(!valid())return;
      if(event.target===panel){
        const rect=panel.getBoundingClientRect();
        if(event.clientX<rect.left||event.clientX>=rect.right||event.clientY<rect.top||event.clientY>=rect.bottom)dismiss();
        return;
      }
      const button=event.target.closest('button');
      if(!button||button.disabled)return;
      if(button.hasAttribute('data-alert-close')){dismiss();return;}
      if(writing)return;
      if(button.hasAttribute('data-alert-settings')&&role==='Super Admin'){dismiss();staffOpenAlert(staffHref('Settings'));return;}
      if(button.hasAttribute('data-alert-refresh')){refresh();return;}
      if(button.hasAttribute('data-alert-more')){if(!loading)refresh(true);return;}
      if(button.hasAttribute('data-alert-read-all')){mark(null,false);return;}
      if(button.hasAttribute('data-alert-filter')){
        filter=button.dataset.alertFilter;
        for(const b of panel.querySelectorAll('[data-alert-filter]'))b.setAttribute('aria-pressed',String(b===button));
        rows=[];watermark=null;
        refresh();return;
      }
      const item=rows[button.closest('[data-alert-index]')?.dataset.alertIndex];
      if(item)mark(item,button.hasAttribute('data-alert-open'));
    });
    // No background timer. Nearby visits and foreground events share a read.
    // Explicit bell actions and refreshes after writes still run immediately.
    function check(){
      if(!current()){reset();return;}
      if(document.hidden||navigator.onLine===false||loading||writing)return;
      const elapsed=Date.now()-lastRead;
      if(lastRead===null||elapsed<0||elapsed>=3000)void refresh(false,true);
    }
    function visit(next,mode){
      const changed=next!==lastPage;
      lastPage=next;
      settings();
      if(mode==='refresh'||mode==='reload')void refresh();
      else if(changed)check();
    }
    listen(document,'visibilitychange',check);
    listen(window,'focus',check);
    listen(window,'online',check);
    active={current,visit,refresh,stop(){controller.abort();dismiss();}};
    check();
  }
  return {header,preferences,mount,reset,refresh:()=>active?.refresh()};
})();

// Bump this only after installing and checking the corresponding website APK.
// It prefills the first draft, never overrides saved values or publishes a notice.
const androidDownloadVersion='1.3.45';
// The website reads the latest revision on demand so opening Settings needs
// only the navigation request. Never cache a draft in navigation history.
function staffAndroidPanel() {
  const download=window.BudgetRelease?.urls(androidDownloadVersion)?.[0];
  const link=download && !window.Capacitor?.isNativePlatform?.()
    ? '<a href="'+safe(download)+'" download>Download APK · '+safe(androidDownloadVersion)+'</a>' : '';
  return '<section class="staff-panel staff-android">'+staffPanelHead('Android updates',
    'Show a message when people open an older version of the app. Update checks started in version 1.3.5.')+
    '<div><button class="primary" type="button" data-android-manage>Manage notice</button>'+link+
    '<span role="status"></span></div></section>';
}
function staffAndroidStatus(settings) {
  if (settings.mode==='off') return 'Update notices are off.';
  return (settings.mode==='required'?'Required':'Optional')+' update to '+settings.version+' is live.';
}
async function staffAndroidDenied(error) {
  if (redirectSessionError(error)) { clearStaffView(); return true; }
  if ([401,403].includes(error.status) || ['42501','staff_mfa_required'].includes(error.code)) {
    await adminPage();
    return true;
  }
  return false;
}
document.addEventListener('click',event=>{
  const button=event.target.closest?.('[data-android-manage]');
  if (!button) return;
  event.stopImmediatePropagation();
  void loadStaffAndroidNotice(button,true);
});
async function loadStaffAndroidNotice(button,edit=false) {
  const view=adminData;
  const current=()=>button?.isConnected && view===adminData && view?.role==='Super Admin' &&
    session?.user?.id===view.userId && session.appAccess?.staff_role==='Super Admin' &&
    !session.appAccess.staff_mfa_required && selectedTab()==='Settings';
  if (!current() || button.disabled || dlg.open) return;
  const status=button.parentElement.querySelector('[role=status]');
  button.disabled=true;
  status.textContent='Checking the current notice…';
  try {
    const settings=await rpc('android_release_settings',{});
    if (!current()) return;
    if (!window.BudgetRelease || !Number.isSafeInteger(settings?.revision) || settings.revision<0 ||
        !['off','optional','required'].includes(settings.mode)) throw Error();
    status.textContent=staffAndroidStatus(settings);
    if (edit && !dlg.open) staffAndroidEditor(settings,current,status);
  } catch (error) {
    if (!current()) return;
    // Avoid looping through the Settings mount if the API denies this read.
    if (edit ? await staffAndroidDenied(error) : redirectSessionError(error)) return;
    if (current()) {
      status.textContent=error.code==='PGRST202' || error.status===404
        ? 'Android update notices are not enabled on this server yet.'
        : 'Could not load the notice. Please try again.';
    }
  } finally { button.disabled=false; }
}
function staffAndroidEditor(saved,current,status) {
  const release=window.BudgetRelease;
  modal('Android update notice',
    '<form class="fields" data-android-editor><fieldset>'+
    '<p data-android-status></p>'+
    '<div class="android-setting"><label class="staff-method-publish">Enable update notice'+
    '<input type="checkbox" role="switch" name="noticeEnabled" aria-controls="android-settings" aria-describedby="android-enabled-help"></label>'+
    '<p id="android-enabled-help"></p><small data-android-first-link hidden></small></div>'+
    '<div id="android-settings" data-android-details hidden>'+
    '<div class="android-setting"><label class="staff-method-publish">Allow “Remind me later”'+
    '<input type="checkbox" role="switch" name="allowLater" aria-describedby="android-later-help"></label>'+
    '<p id="android-later-help" aria-live="polite"></p></div>'+
    '<div class="android-destination"><label>New Android version<input name="version" placeholder="1.4.0" autocomplete="off" spellcheck="false" aria-describedby="android-url"></label>'+
    '<label>Download from<select name="source"><option value="0">Mushavo Budget website</option>'+
    '<option value="1">GitHub Releases</option></select></label></div>'+
    '<small id="android-url" data-android-url></small><button type="button" data-android-test-link>Open download link</button>'+
    '<label class="android-verified"><input type="checkbox" name="verified" disabled>I checked that this link downloads the correct APK.</label>'+
    '<label>Public message<textarea rows="3" name="message" aria-describedby="android-count" placeholder="Tell people what changed"></textarea></label>'+
    '<small id="android-count"></small>'+
    '<section class="android-preview"><small>Notice preview</small><strong></strong><p></p><span></span></section>'+
    '<small>Versions 1.3.5 and 1.3.6 use the earlier notice layout. They can delay an optional reminder for 24 hours or check again for a required update.</small></div>'+
    '<p class="error" role="alert" hidden></p><button type="submit" class="primary"></button></fieldset></form>');
  const form=dlg.querySelector('[data-android-editor]'),find=selector=>form.querySelector(selector);
  const {noticeEnabled,allowLater,version,source,message,verified}=form.elements;
  const noticeMode=()=>!noticeEnabled.checked?'off':allowLater.checked?'optional':'required';
  const fieldset=find('fieldset'),test=find('[data-android-test-link]'),submit=find('button[type=submit]');
  const error=find('[role=alert]'),close=dlg.querySelector('[data-close]');
  const active=()=>current() && dlg.open && form.isConnected;
  const getLink=()=>release.validVersion(version.value)?release.urls(version.value)[source.value]:'';
  const warn=text=>{ error.hidden=!text; error.textContent=text; };
  let checkedLink='',dirty=false,stale=false;
  find('[data-android-status]').textContent=staffAndroidStatus(saved);
  find('[data-android-status]').dataset.mode=saved.mode;
  noticeEnabled.checked=saved.mode!=='off';
  // Always start a new notice as optional. A previous requirement must never
  // silently carry over after withdrawal.
  allowLater.checked=saved.mode!=='required';
  const firstDraft=saved.revision===0 && saved.mode==='off' && !saved.version;
  version.value=firstDraft?androidDownloadVersion:saved.version;
  if (firstDraft) find('[data-android-first-link]').textContent=release.urls(androidDownloadVersion)[0];
  message.value=saved.message;
  source.value=release.validVersion(saved.version) && saved.url===release.urls(saved.version)[1]?'1':'0';

  function preview() {
    const mode=noticeMode(),off=mode==='off',required=mode==='required',link=getLink();
    const length=Array.from(message.value).length;
    if (link!==checkedLink) { checkedLink=''; verified.checked=false; }
    verified.disabled=!checkedLink;
    find('[data-android-details]').hidden=off;
    find('[data-android-first-link]').hidden=!firstDraft || !off || version.value!==androidDownloadVersion || source.value!=='0';
    find('#android-enabled-help').textContent=off
      ? (saved.mode==='off'?'Turn this on to prepare a notice.':'Save to stop showing this notice. Your last published details will be kept.')
      : 'Only people using a version below the one you enter will see this notice.';
    find('#android-later-help').textContent=required
      ? 'Updating is required. Confirm the APK installs before blocking older versions.'
      : 'People can keep using the app and see the reminder again when they reopen it.';
    find('#android-later-help').classList.toggle('android-required',required);
    find('[data-android-url]').textContent=link || 'Enter three numbers separated by dots, such as 1.4.0.';
    test.disabled=!link;
    find('#android-count').textContent=length+' / 400 characters';
    find('#android-count').classList.toggle('error',length>400);
    find('.android-preview strong').textContent=(required?'Update required':'Update available')+(link?' · '+version.value:'');
    find('.android-preview p').textContent=message.value.trim() || 'Your message will appear here.';
    find('.android-preview span').textContent=required?'Update now':'Update now · Remind me later';
    submit.textContent=off?(saved.mode==='off'?'No active notice':'Turn off notice'):required?'Require update':'Post optional update';
    submit.disabled=stale || (off?saved.mode==='off':!verified.checked);
  }
  preview();
  function edit() {
    dirty=true;
    if (!stale) warn('');
    preview();
  }
  form.addEventListener('input',edit);
  form.addEventListener('change',edit);
  function guard(event) {
    if (fieldset.disabled || (dirty && !confirm('Discard changes to the Android notice?'))) {
      event.preventDefault();
      event.stopPropagation();
    }
  }
  close.addEventListener('click',guard);
  dlg.addEventListener('cancel',guard);
  dlg.addEventListener('close',()=>{
    dlg.removeEventListener('cancel',guard);
    form.remove();
  },{once:true});

  test.addEventListener('click',async()=>{
    const url=getLink();
    if (!active() || !release.validUrl(url,version.value)) return;
    warn('');
    try {
      if (window.Capacitor?.isNativePlatform?.()) await window.Capacitor.Plugins.Browser.open({url});
      else {
        const link=document.createElement('a');
        link.href=url; link.target='_blank'; link.rel='noopener noreferrer'; link.click();
      }
      if (active() && getLink()===url) { checkedLink=url; preview(); }
    } catch {
      if (active()) warn('Could not open the download. Check your connection and try again.');
    }
  });
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    if (!active() || fieldset.disabled || submit.disabled) return;
    const mode=noticeMode(),off=mode==='off',url=getLink(),text=message.value.trim();
    if (!off) {
      if (!verified.checked || checkedLink!==url || !release.validUrl(url,version.value)) return warn('Check the download link first.');
      if (!/[^\s\u0085\u200b]/u.test(text) || Array.from(message.value).length>400) return warn('Enter a message of 1 to 400 characters.');
      if (mode==='required' && !confirm('Require version '+version.value+'? This blocks older supported versions, including staff accounts. You can turn it off on the website.')) return;
    }
    fieldset.disabled=close.disabled=true;
    const finish=globalThis.unsavedWork?.begin(form);
    let confirmed=false;
    submit.textContent='Saving…';
    warn('');
    try {
      const result=await rpc('save_android_release',{p_revision:saved.revision,p_mode:mode,
        p_version:off?saved.version:version.value,p_message:off?saved.message:text,p_url:off?saved.url:url});
      if (!active()) return;
      if (result?.revision!==saved.revision+1 || result.mode!==mode ||
          (!off && (result.version!==version.value || result.url!==url || result.message!==text))) throw Error();
      confirmed=true;
      status.textContent=staffAndroidStatus(result);
      dlg.close();
      notify(status.textContent);
    } catch (failure) {
      if (!active() || await staffAndroidDenied(failure)) return;
      stale=failure.code==='40001';
      warn(stale?'Another administrator changed this notice. Copy your edits, then close and reopen to see the latest notice.':
        'Could not confirm the change. Check the current notice before trying again.');
    } finally {
      finish?.(confirmed);
      if (active()) { fieldset.disabled=close.disabled=false; preview(); }
    }
  });
}

// Opening Settings should not access recipients or load announcement history.
// The server rechecks staff permission on every read and write.
function staffPushPanel() {
  return '<section class="staff-panel staff-android">'+staffPanelHead('Announcement centre',
    'Send or schedule a message for people who opted in to announcements on Android.')+
    '<div><button type="button" class="primary" data-push-centre>Manage announcements</button>'+
    '<span role="status"></span></div></section>';
}
document.addEventListener('click',async event=>{
  const button=event.target.closest?.('[data-push-centre]'), view=adminData;
  const current=()=>button?.isConnected && view===adminData && view?.role==='Super Admin' &&
    session?.user?.id===view.userId && session.appAccess?.staff_role==='Super Admin' &&
    !session.appAccess.staff_mfa_required && selectedTab()==='Settings';
  if (!current() || button.disabled || dlg.open) return;
  const status=button.parentElement.querySelector('[role=status]');
  status.textContent='Checking announcement settings…';
  button.disabled=true;
  try {
    const data=await rpc('android_push_centre',{});
    if (!current()) return;
    if (!Array.isArray(data?.history) || !Number.isSafeInteger(data.devices) || typeof data.ready!=='boolean') throw Error();
    status.textContent='';
    if (!dlg.open) staffPushEditor(data,current);
  } catch(error) {
    if (!current() || await staffAndroidDenied(error)) return;
    status.textContent='Could not open announcements. Please try again.';
  } finally { button.disabled=false; }
});
function staffPushEditor(data,current) {
  const audiences={all:'All users',Free:'Free plan owners',Personal:'Personal plan owners',
    Family:'Family plan owners',Business:'Business plan owners',staff:'Staff',individual:'One person'};
  const clock=new Intl.DateTimeFormat(undefined,
    {day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit',timeZoneName:'short'});
  const localTime=iso=>clock.format(new Date(iso));
  const count=(n,noun)=>staffNumber.format(n)+' '+noun+(n===1?'':'s');
  const whenLabel=iso=>iso?localTime(iso):'As soon as possible';
  modal('Announcement centre',`
    <section data-push-editor>
      <div class="push-actions">
        <div class="push-switch" role="group" aria-label="Announcement views">
          <button type="button" data-compose aria-pressed="true">Compose</button>
          <button type="button" data-history aria-pressed="false">History</button>
        </div>
        <span data-push-ready></span>
      </div>
      <p role="status" hidden></p>
      <p role="alert" class="error" hidden></p>
      <form class="fields" data-push-form autocomplete="off">
        <fieldset>
          <div class="push-fields">
            <label>Audience<select required name="audience">
              <option value="">Select audience</option>
              ${Object.entries(audiences).map(([key,label])=>`<option value="${key}">${label}</option>`).join('')}
            </select></label>
            <label>Delivery<select name="timing"><option value="now">Send now</option><option value="later">Schedule</option></select></label>
          </div>
          <label hidden>Account email<input type="email" name="email" required disabled maxlength="254" placeholder="name@example.com" autocomplete="off"></label>
          <label hidden>Send on<input type="datetime-local" name="scheduled" disabled required>
            <small>Choose a time in the next 90 days. Local time zone · ${safe(clock.resolvedOptions().timeZone)}</small>
          </label>
          <label>Title<input name="subject" required placeholder="What’s new in Mushavo Budget" aria-describedby="push-title-count"></label>
          <small id="push-title-count" class="push-count"></small>
          <label>Message<textarea name="message" rows="3" required placeholder="Share one short update" aria-describedby="push-message-count push-privacy"></textarea></label>
          <small id="push-message-count" class="push-count"></small>
          <p id="push-privacy">This may appear on a lock screen. Leave out personal and financial details.</p>
          <button type="submit" class="primary">Review announcement</button>
        </fieldset>
        <div hidden data-push-review>
          <div class="push-preview">
            <small>Mushavo Budget · Android preview</small>
            <strong dir="auto"></strong><p dir="auto"></p>
          </div>
          <dl><dt>Audience</dt><dd data-group></dd><dt>Eligible now</dt><dd data-reach></dd><dt>Delivery</dt><dd data-time></dd></dl>
          <p data-push-note></p>
          <div class="push-actions"><button type="button" data-edit>Edit</button>
            <button type="button" class="primary" data-send disabled>Send now</button></div>
        </div>
      </form>
      <section data-push-log hidden>
        <div class="push-actions"><strong>Scheduled and recent announcements</strong><button type="button" data-reload>Refresh</button></div>
        <p>All scheduled messages and up to 50 past announcements. Accepted means Firebase accepted the message. It does not confirm the device received it.</p>
        <div data-push-rows></div>
      </section>
    </section>`);
  const editor=dlg.querySelector('[data-push-editor]'),find=sel=>editor.querySelector(sel);
  const active=()=>current() && editor.isConnected && dlg.open;
  const form=find('form'),fields=find('fieldset'),review=find('[data-push-review]'),send=find('[data-send]');
  const {audience,email,timing,scheduled,subject,message}=form.elements;
  const compose=find('[data-compose]'),history=find('[data-history]'),log=find('[data-push-log]');
  const close=dlg.querySelector('[data-close]'),error=find('[role=alert]'),status=find('[role=status]');
  let pending=false,dirty=false,prepared=null,requestId=null;
  function feedback(note='',failure=false) {
    status.hidden=failure||!note; status.textContent=failure?'':note;
    error.hidden=!failure||!note; error.textContent=failure?note:'';
    if (note) dlg.scrollTop=0;
  }
  function selectHistory(show) {
    form.hidden=show; log.hidden=!show;
    history.setAttribute('aria-pressed',String(show));
    compose.setAttribute('aria-pressed',String(!show));
    feedback();dlg.scrollTop=0;
  }
  function controls() {
    email.disabled=audience.value!=='individual'; email.parentElement.hidden=email.disabled;
    scheduled.disabled=timing.value!=='later'; scheduled.parentElement.hidden=scheduled.disabled;
    for (const [input,limit,id] of [[subject,60,'#push-title-count'],[message,200,'#push-message-count']]) {
      const n=Array.from(input.value).length,counter=find(id);
      counter.textContent=n+' / '+limit;
      counter.classList.toggle('error',n>limit);
      input.setCustomValidity(n>limit?'Shorten this text to '+limit+' characters.':
        /[\x00-\x1f\x7f]/.test(input.value)?'Use a single line without tabs.':
        input.value && !input.value.trim()?'Use at least one visible character.':'');
    }
    find('[type=submit]').disabled=!data.ready;
  }
  function render() {
    find('[data-push-ready]').textContent=data.ready?count(data.devices,'device')+' opted in':'Sending unavailable';
    find('[data-push-rows]').innerHTML=data.history.map((item,index)=>{
      const group=item.audience==='individual'?item.email:audiences[item.audience];
      const when=item.scheduled_at || item.created_at;
      const canCancel=item.status==='scheduled' && Date.parse(when)>Date.now();
      const stats=['queued','complete'].includes(item.status)?'<p>'+['accepted','pending','failed','skipped']
        .map(key=>staffNumber.format(item[key]||0)+' '+key).join(' · ')+'</p>':'';
      return `<article><div class="push-actions"><strong dir="auto">${safe(item.title)}</strong>
        <span class="push-state" data-state="${safe(item.status)}">${safe(item.status)}</span></div>
        <p dir="auto">${safe(item.body)}</p>
        <small>${safe(group)} · ${safe(localTime(when))}</small>${stats}
        ${canCancel?`<button type="button" data-cancel="${index}">Cancel scheduled message</button>`:''}</article>`;
    }).join('')||'<p class="push-empty">No announcements yet.</p>';
    controls();
    if (prepared && !data.ready) send.disabled=true;
  }
  function guard(event) {
    if (pending || dirty && !confirm('Discard your unsent announcement?')) {
      event.preventDefault();event.stopPropagation();
    }
  }
  close.addEventListener('click',guard);
  dlg.addEventListener('cancel',guard);
  dlg.addEventListener('close',()=>{
    dlg.removeEventListener('cancel',guard);editor.remove();
  },{once:true});
  async function operation(run,fallback) {
    if (pending || !active()) return;
    pending=true; editor.inert=true; close.disabled=true; editor.setAttribute('aria-busy','true');
    const finish=globalThis.unsavedWork?.begin();
    try {
      await run();
    } catch(ex) {
      if (!active() || await staffAndroidDenied(ex)) return;
      feedback(ex.code==='22023'?ex.message:fallback,true);
    } finally {
      finish?.();pending=false;
      if (active()) { editor.inert=false; close.disabled=false; editor.removeAttribute('aria-busy'); }
    }
  }
  async function reload(note='') {
    const result=await rpc('android_push_centre',{});
    if (!active()) return;
    if (!Array.isArray(result?.history) || typeof result.ready!=='boolean') throw Error();
    data=result; render();feedback(note);
  }
  compose.onclick=()=>selectHistory(false);
  history.onclick=()=>selectHistory(true);
  find('[data-reload]').onclick=()=>operation(()=>reload(),'Could not refresh history. Please try again.');
  log.addEventListener('click',event=>{
    const button=event.target.closest('[data-cancel]');
    if (!button || !active() || pending) return;
    const item=data.history[Number(button.dataset.cancel)];
    if (!item || item.status!=='scheduled' || !confirm('Cancel the scheduled announcement “'+item.title+'”?')) return;
    void operation(async()=>{
      const result=await rpc('cancel_android_announcement',{p_id:item.id});
      if (!active()) return;
      if (result?.id!==item.id) throw Error();
      button.remove();
      await reload('Scheduled announcement cancelled.');
    },'Could not confirm cancellation. Refresh history to check its status.');
  });
  function edited(){
    dirty=true;prepared=null;requestId=null;send.disabled=true;feedback();controls();
  }
  form.addEventListener('input',edited);
  form.addEventListener('change',edited);
  form.addEventListener('submit',event=>{
    event.preventDefault();
    if (pending || !active() || !data.ready || fields.hidden || form.hidden) return;
    controls();
    if (!form.reportValidity()) return;
    const when=scheduled.disabled?null:new Date(scheduled.value);
    if (when && (!Number.isFinite(+when) || +when<=Date.now() || +when>Date.now()+90*utcDay)) {
      feedback('Choose a future time within 90 days.',true); return;
    }
    const params={p_audience:audience.value,p_email:email.disabled?null:email.value.trim()};
    const payload={...params,p_title:subject.value.trim(),p_body:message.value.trim(),p_when:when?.toISOString()||null};
    void operation(async()=>{
      const result=await rpc('preview_android_announcement',params);
      if (!active()) return;
      if (![result?.devices,result?.users].every(n=>Number.isSafeInteger(n)&&n>=0)) throw Error();
      prepared=payload;requestId??=crypto.randomUUID();
      find('.push-preview strong').textContent=payload.p_title;
      find('.push-preview p').textContent=payload.p_body;
      find('[data-group]').textContent=params.p_email||audiences[params.p_audience];
      find('[data-reach]').textContent=count(result.users,'account')+' · '+count(result.devices,'device');
      find('[data-time]').textContent=whenLabel(payload.p_when);
      send.disabled=!result.devices&&!when;
      send.textContent=when?'Schedule announcement':'Send now';
      find('[data-push-note]').textContent=send.disabled?'No opted-in devices match this audience. Choose another audience or schedule for later.':
        'Only opted-in devices receive announcements. The final audience is checked when sending.';
      feedback();fields.hidden=true;review.hidden=false;dlg.scrollTop=0;
    },'Could not check this audience. Please try again.');
  });
  find('[data-edit]').onclick=()=>{
    prepared=null;send.disabled=true;review.hidden=true;fields.hidden=false;feedback();dlg.scrollTop=0;
    audience.focus();
  };
  send.onclick=()=>{
    if (!prepared || !active() || pending || !data.ready || send.disabled || review.hidden || form.hidden) return;
    if (prepared.p_when && Date.parse(prepared.p_when)<=Date.now()) {
      send.disabled=true; feedback('The delivery time has passed. Edit your announcement to choose another time.',true);return;
    }
    const payload={...prepared,p_id:requestId};
    void operation(async()=>{
      const result=await rpc('post_android_announcement',payload);
      if (!active()) return;
      if (result?.id!==payload.p_id) throw Error();
      dirty=false;prepared=null;requestId=null;send.disabled=true;
      form.reset();fields.hidden=false;review.hidden=true;controls();selectHistory(true);
      const note=payload.p_when?'Announcement scheduled.':'Announcement queued.';
      try { await reload(note); }
      catch(e) {
        if (active() && !(await staffAndroidDenied(e))) feedback(note+' Refresh history for the latest status.');
      }
    },'Could not confirm submission. Check history before editing. Retrying this message uses the same request.');
  };
  render();
  if (!data.ready) feedback('Push delivery is not connected. You can draft a message or check history.');
}


// Keep the form state in this dialog only. Confirmation sends the reviewed
// request identifier. The server rechecks access, identity and workspace state.
(() => {
  const states=new WeakMap();
  const allowed=()=>loc()==='/admin' && adminData?.role==='Super Admin' &&
    !session?.appAccess?.staff_mfa_required && adminData.userId===session?.user?.id;
  const dayAfter=()=>new Date(Date.now()+86400000).toISOString().slice(0,10);
  const paid=value=>value ? new Date(Date.parse(value)-1).toISOString().slice(0,10) : 'No paid term';
  const heading=(email,kind)=>'<div class="grant-owner"><strong>'+safe(email)+'</strong><span>'+safe(kind)+'</span></div>';
  const change='<button type="button" data-grant-owner>Change owner or type</button>';
  function show(state,title,body,action) {
    if(!allowed())return;
    modal(title,form('grant',body,action));
    const f=dlg.querySelector('form');
    states.set(f,state);
    dlg.scrollTop=0;
    f.querySelector('input,select,textarea,[data-grant-edit]')?.focus({preventScroll:true});
    return f;
  }
  function lookup(email='',kind='Personal') {
    const s={stage:'lookup',user:session.user.id};
    const f=show(s,'Grant a workspace plan',
      '<p>Start with the verified email of the workspace owner.</p>'+
      field('Verified owner email','email','email','autocomplete="off" maxlength="254"')+
      select('Workspace type','kind',['Personal','Family','Business'],kind),'Find workspaces');
    if(f)f.elements.email.value=email;
  }
  function details(s) {
    const {owner,kind,values={}}=s;
    const rows=owner.workspaces.filter(w=>w.kind===kind);
    const create=kind!=='Personal' && owner.can_create!==false;
    const choices=rows.map(w=>'<option value="'+safe(w.id)+'"'+(w.eligible===false?' disabled':'')+'>'+
      safe(w.name)+' · '+safe(w.id.slice(0,8))+' · '+safe(w.eligible===false?(w.blocked_reason||'Unavailable'):paid(w.paid_through))+'</option>');
    if(create)choices.push('<option value="new">Create a new '+kind+' workspace</option>');
    const f=show({...s,stage:'details'},'Choose workspace',heading(owner.email,kind)+change+
      '<label>Workspace<select name="workspace" required><option value="">Select a workspace</option>'+choices.join('')+'</select></label>'+
      '<p data-grant-hint role="status"></p><div data-grant-fields hidden><div data-grant-new hidden>'+
      field('New workspace name','name','text','maxlength="100"')+'</div>'+
      field('Paid through (inclusive, UTC)','until','date','min="'+dayAfter()+'"')+
      (kind==='Personal'?'':field('Total places','seats','number','min="1" max="100" step="1"'))+
      '<label>Private reason<textarea name="reason" required minlength="5" maxlength="500" rows="3"></textarea></label>'+
      '<small>Recorded with your staff account for the audit. Customers cannot see this reason.</small></div>','Preview grant');
    if(!f)return;
    const el=f.elements, menu=el.workspace;
    menu.value=values.workspace||'';
    const update=()=>{
      const w=rows.find(row=>row.id===menu.value && row.eligible!==false);
      const isNew=create && menu.value==='new', chosen=!!w||isNew;
      f.querySelector('[data-grant-fields]').hidden=!chosen;
      f.querySelector('[data-grant-new]').hidden=!isNew;
      el.namedItem('name').disabled=!isNew;
      f.querySelector('[type=submit]').disabled=!chosen;
      if(el.seats)el.seats.value=w?.seats||5;
      f.querySelector('[data-grant-hint]').textContent=w ?
        w.name+' · '+w.plan+' · '+(w.paid_through?'Paid through '+paid(w.paid_through):'No paid term') :
        isNew?'This will create a separate workspace. Existing workspaces will stay unchanged.':
        rows.length?'Choose an existing workspace by name and ID.':create?'No matching workspace. Choose Create only for a new one.':'No eligible workspace. Check the owner and workspace type.';
    };
    menu.onchange=update;
    update();
    for (const key of ['name','until','seats','reason']) if(el.namedItem(key) && values[key]!=null)el.namedItem(key).value=values[key];
    f.querySelector('[data-grant-owner]').onclick=()=>lookup(owner.email,kind);
  }
  function confirmGrant(s,preview) {
    const info=(title,value)=>'<section><h3>'+title+'</h3>'+(value?
      '<b>'+safe(value.plan)+'</b><span>'+safe(value.paid_through?'Paid through '+paid(value.paid_through):'No paid term')+
      '</span>'+(s.kind==='Personal'?'':'<span>'+safe(String(value.seats))+' places</span>'):
      '<span>No workspace yet</span>')+'</section>';
    const f=show({...s,stage:'confirm',request:preview.request},'Review grant',
      heading(preview.email,preview.kind)+'<p><b>'+(preview.before?'Update':'Create')+' '+safe(preview.name)+'</b>'+
      (preview.before?'<br><small>Workspace ID '+safe(preview.workspace)+'</small>':'')+'</p>'+
      '<div class="grant-review">'+info('Current access',preview.before)+info('Proposed access',preview.after)+'</div>'+
      '<p>Private reason<br><b>'+safe(preview.reason)+'</b></p>'+
      '<small>This manual grant records no sale. The owner may receive an alert if subscribed. Review within 10 minutes.</small>'+
      '<button type="button" data-grant-edit>Edit details</button>','Confirm grant');
    if(f)f.querySelector('[data-grant-edit]').onclick=()=>details(s);
  }
  document.addEventListener('click',event=>{
    if(event.target.closest?.('button[data-grant]') && allowed() && !dlg.open)lookup();
  });
  pageForms.set('grant',async(_type,v,f)=>{
    const s=states.get(f);
    const current=()=>!!s && allowed() && s.user===session.user.id && dlg.open && dlg.contains(f);
    if(!current())throw Error('Reopen Workspaces as Super Admin.');
    const controls=Array.from(f.querySelectorAll('input,select,textarea,button:not([type=submit])')).filter(c=>!c.disabled);
    controls.forEach(c=>c.disabled=true);
    try {
      if(s.stage==='lookup'){
        const owner=await rpc('staff_grant_options',{p_email:v.email.trim()});
        if(!current())return;
        if(!owner?.owner || !Array.isArray(owner.workspaces))throw Error('Check the verified owner email.');
        details({...s,kind:v.kind,owner});
      } else if(s.stage==='details'){
        const isNew=v.workspace==='new';
        const row=s.owner.workspaces.find(w=>w.id===v.workspace && w.kind===s.kind && w.eligible!==false);
        if(!isNew && !row)throw Error('Select an eligible workspace.');
        if(v.reason.trim().length<5)throw Error('Enter a private reason of at least five characters.');
        const preview=await rpc('staff_grant_preview',{p_owner:s.owner.owner,p_email:s.owner.email,
          p_kind:s.kind,p_workspace:isNew?null:row.id,p_create:isNew,p_name:isNew?v.name.trim():row.name,
          p_until:v.until,p_seats:s.kind==='Personal'?1:Number(v.seats),p_reason:v.reason.trim()});
        if(!current())return;
        if(!preview?.request || !preview.after || preview.owner!==s.owner.owner || preview.kind!==s.kind ||
           (isNew?preview.before!=null:!preview.before||preview.workspace!==row.id))
          throw Error('The preview changed. Check the owner and workspace again.');
        confirmGrant({...s,values:v},preview);
      } else if(s.stage==='confirm'){
        const result=await rpc('staff_grant_apply',{p_request:s.request});
        if(!current())return;
        if(!result?.workspace)throw Error('Could not confirm the grant. Retry this confirmation.');
        dlg.close();
        dlg.replaceChildren();
        notify('Workspace access updated.');
        await adminPage();
      }
    } finally {controls.forEach(c=>c.disabled=false);}
  });
})();

// Subscription activity is reauthorised on every search and page change.
// Keep staff identity and reasons out of URLs, cached navigation and exports.
(() => {
  const labels={grant:'Manual grant',new:'New subscription',renew:'Renewal',seats:'Places changed',approval:'Payment approved'};
  function access() {
    return loc()==='/admin' && adminData?.role==='Super Admin' &&
      adminData.userId===session?.user?.id && !session?.appAccess?.staff_mfa_required;
  }
  function plan(value) {
    if (!value) return '<span class="muted">No earlier record</span>';
    const until=value.paid_through && new Date(value.paid_through);
    const through=until && Number.isFinite(until.getTime())?
      'Through '+staffRecordDate(new Date(until.getTime()-1).toISOString().slice(0,10)):'No recorded end date';
    return '<b>'+displayText(value.plan||'Unknown plan')+'</b>'+
      (value.plan!=='Personal' && value.plan!=='Free' && value.seats?
       '<span>'+safe(value.seats)+(value.seats===1?' place':' places')+'</span>':'')+
      '<span>'+through+'</span>';
  }
  function item(row) {
    const who=row.operator_email || row.operator_id || 'Operator not recorded';
    const title=Object.hasOwn(labels,row.kind)?labels[row.kind]:'Subscription change';
    return '<details class="sa-event"><summary><span class="sa-top"><b>'+safe(title)+'</b>'+
      '<small>'+staffRecordDate(row.occurred_at)+'</small></span>'+
      '<strong>'+displayText(row.workspace_name||row.workspace_id||'Workspace not recorded')+'</strong>'+
      '<span>By '+displayText(who)+'</span></summary><div class="sa-detail">'+
      '<div class="sa-plans"><section><h3>Before</h3>'+plan(row.before)+'</section>'+
      '<section><h3>After</h3>'+plan(row.after)+'</section></div>'+
      '<dl>'+staffFact('Owner',displayText(row.owner_email||row.owner_id||''))+
      staffFact('Workspace ID',displayText(row.workspace_id||''))+
      (row.operator_id?staffFact('Operator ID',displayText(row.operator_id)):'')+
      (row.kind==='grant'?staffFact('Private reason',displayText(row.reason||'')):'')+
      (row.invoice_id?staffFact('Invoice',displayText(row.invoice_id)):'')+
      (row.receipt?staffFact('Receipt',displayText(row.receipt)):'')+'</dl></div></details>';
  }
  function launch() {
    if (!access() || dlg.open) return;
    const view=adminData;
    modal('Subscription history','<div data-subscription-log><form data-filter-form role="search">'+
      '<label>Search activity<input type="search" name="query" autocomplete="off" maxlength="80" placeholder="Owner, operator or workspace"></label>'+
      '<button type="submit" class="primary">Search</button></form>'+
      '<div class="sa-toolbar"><p role="status"></p><button type="button" data-reset>Clear</button></div>'+
      '<div data-results></div><div class="sa-pages" hidden><button type="button" data-older>Older</button>'+
      '<button type="button" data-newer>Newer</button></div></div>');
    const panel=dlg.querySelector('[data-subscription-log]');
    const find=s=>panel.querySelector(s);
    const f=find('form'),input=f.elements.query,status=find('[role=status]'),results=find('[data-results]');
    let activeQuery='',page=0,request=0;
    const current=()=>dlg.open && panel.isConnected && view===adminData && access();
    async function load(query,offset) {
      const ticket=++request;
      if(!current())return;
      activeQuery=query;
      page=offset;
      results.replaceChildren();
      find('.sa-pages').hidden=true;
      status.textContent='Loading subscription history…';
      panel.setAttribute('aria-busy','true');
      dlg.scrollTop=0;
      try {
        const payload=await rpc('staff_subscription_activity',{p_query:query,p_offset:offset});
        if(ticket!==request || !current() || document.hidden)return;
        if(payload?.role!=='Super Admin' || !Array.isArray(payload.rows) || payload.rows.length>20 ||
          payload.offset!==offset || !Number.isSafeInteger(payload.total))throw Error();
        const count=payload.rows.length;
        status.textContent=count?(offset+1)+'–'+(offset+count)+' of '+payload.total+' · Times in UTC':
          query?'No matching changes.':'No subscription changes found.';
        results.innerHTML=payload.rows.map(item).join('');
        find('[data-older]').disabled=offset+count>=payload.total || count===0;
        find('[data-newer]').disabled=offset===0;
        find('.sa-pages').hidden=offset===0 && count>=payload.total;
      } catch(error) {
        if(ticket!==request || !current() || redirectSessionError(error))return;
        status.textContent='Could not load subscription history. Check your access and try again.';
      } finally {
        if(ticket===request)panel.removeAttribute('aria-busy');
      }
    }
    f.onsubmit=event=>{event.preventDefault();void load(input.value.trim(),0);};
    find('[data-reset]').onclick=()=>{input.value='';void load('',0);};
    find('[data-older]').onclick=()=>void load(activeQuery,page+20);
    find('[data-newer]').onclick=()=>void load(activeQuery,Math.max(0,page-20));
    function visibility() {
      if(document.hidden) {
        ++request;
        results.replaceChildren();
        status.textContent='';
      } else if(current())void load(activeQuery,page);
    }
    document.addEventListener('visibilitychange',visibility);
    dlg.addEventListener('close',()=>{
      ++request;
      document.removeEventListener('visibilitychange',visibility);
      panel.remove();
    },{once:true});
    void load('',0);
  }
  document.addEventListener('click',event=>{
    if(event.target.closest?.('[data-subscription-activity]'))launch();
  });
})();

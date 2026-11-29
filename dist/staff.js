'use strict';

const staffGroups = [
  {label:'Overview', tabs:['Dashboard','Analytics']},
  {label:'Management', tabs:['Workspaces','Users','Plans']},
  {label:'Operations', tabs:['Finance','Enquiries','Support']},
  {label:'Configuration', tabs:['Settings']}
];
const serviceSources = [
  {key:'enquiries',tab:'Enquiries',label:'Enquiries',queue:'New enquiries',status:'New',title:'topic',tone:'mint'},
  {key:'tickets',tab:'Support',label:'Tickets',queue:'Open tickets',status:'Open',title:'subject',tone:'blue'},
  {key:'invoices',tab:'Finance',label:'Invoices',queue:'Invoices in review',status:'In review',title:'plan',tone:'amber'}
];
const workspaceTones = {Personal:'#0fa974', Family:'#00338d', Business:'#e2a23e'};
const utcDay = 86400000;
const staffNumber = new Intl.NumberFormat(undefined,{maximumFractionDigits:0});
const staffUtcDate = new Intl.DateTimeFormat(undefined,{day:'numeric',month:'short',timeZone:'UTC'});
const staffPageSize = 250;
let adminData;
let staffRequest = 0;

function permittedStaffTabs(role) {
  if (role==='Super Admin') return staffGroups.flatMap(group=>group.tabs);
  if (role==='Support') return ['Dashboard','Enquiries','Support'];
  return role==='Finance' ? ['Dashboard','Finance'] : [];
}
function staffHref(tab) { return '/admin?tab='+encodeURIComponent(tab); }
function staffIcon(name) {
  return `<i class="staff-symbol" data-icon="${safe(name.toLowerCase())}" aria-hidden="true"></i>`;
}
function staffHeader(now=new Date()) {
  const date = new Intl.DateTimeFormat(undefined,{weekday:'short',day:'numeric',month:'long',year:'numeric'}).format(now);
  return `<a class="pub-skip" href="#staff-content">Skip to content</a>
    <header class="staff-header"><div class="staff-header-inner">
      <span class="staff-identity"><img class="compact-logo" src="/assets/mushavo-m-budget.png" alt="">
        <span><small>Mushavo Budget</small><strong>Platform Admin</strong></span></span>
      <div class="staff-header-actions"><time class="staff-today" datetime="${now.toISOString()}">${safe(date)}</time>
        <button type="button" data-signout>Sign out</button></div>
    </div></header>`;
}
function staffLayout(role, allowed, tab, body, now) {
  const nav=staffGroups.map(group=>{
    const tabs=group.tabs.filter(item=>allowed.includes(item));
    if(!tabs.length)return '';
    return `<div class="staff-nav-group"><span class="staff-nav-caption">${group.label}</span>${tabs.map(item=>
      `<a href="${staffHref(item)}"${item===tab?' aria-current="page"':''}>${staffIcon(item)}<span>${item}</span></a>`).join('')}</div>`;
  }).join('');
  return `<div class="staff-app">${staffHeader(now)}
    <div class="staff-layout"><aside class="staff-sidebar" aria-label="Platform administration">
      <div class="staff-sidebar-title"><h2>Navigation</h2>
        <button class="staff-menu-toggle" type="button" aria-expanded="false" aria-controls="staff-sections">Sections</button>
        <span class="staff-role">${safe(role)}</span></div>
      <nav id="staff-sections" aria-label="Admin sections">${nav}</nav></aside>
      <main class="staff-content" id="staff-content" tabindex="-1">
        <div class="staff-page-head"><div class="staff-page-info"><h1>${safe(tab)}</h1></div>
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

function staffQuery(resource, params) {
  return q(resource+'?'+new URLSearchParams(params));
}
async function staffCount(resource, column, filter) {
  const page=await api(staffQuery(resource,{select:column,...filter,limit:'0'}),{
    headers:{Prefer:'count=exact'}, withTotal:true
  });
  return page.total;
}
async function staffRows(resource, params) {
  const paramsFor = offset=>staffQuery(resource,{...params,offset,limit:staffPageSize});
  const {rows,total}=await api(paramsFor(0),{headers:{Prefer:'count=exact'},withTotal:true});
  while(rows.length<total){
    const page=await api(paramsFor(rows.length));
    if(!page.length)break;
    rows.push(...page);
  }
  return rows;
}
function firstUtcDay(now, days) {
  return Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),now.getUTCDate())-(days-1)*utcDay;
}
async function serviceOverview(source, now, includeTitles) {
  const fields=includeTitles?'id,created_at,'+source.title:'id,created_at';
  const [count,records]=await Promise.all([
    staffCount(source.key,'id',{status:'eq.'+source.status}),
    staffRows(source.key,{select:fields,created_at:'gte.'+new Date(firstUtcDay(now,30)).toISOString(),
      and:'(created_at.lte.'+now.toISOString()+')',order:'created_at.desc,id.desc'})
  ]);
  return {...source,count,records};
}
async function workspaceOverview() {
  const [mix,approved,pending,prices,directory]=await Promise.all([
    Promise.all(names.map(async kind=>({kind,count:await staffCount('rpc/platform_directory','wid',{kind:'eq.'+kind})}))),
    staffCount('rpc/customer_access_directory','user_id',{approved:'eq.true'}),
    staffCount('rpc/customer_access_directory','user_id',{approved:'eq.false'}),
    staffCount('prices','id',{active:'eq.true'}),
    api(staffQuery('rpc/platform_directory',{select:'wid,workspace,kind,plan',order:'workspace.asc,wid.asc',limit:'4'}))
  ]);
  return {mix,total:mix.reduce((n,row)=>n+row.count,0),approved,pending,prices,directory};
}
async function loadStaffOverview(allowed, tab, now) {
  const sources=serviceSources.filter(source=>allowed.includes(source.tab));
  const [services,workspaces]=await Promise.all([
    Promise.all(sources.map(source=>serviceOverview(source,now,tab==='Dashboard'))),
    tab==='Analytics'?workspaceOverview():null
  ]);
  return {now,services,workspaces};
}
function staffMetric(label,count,tab,tone,icon=tab,hash='') {
  return `<a class="card staff-metric" data-tone="${tone}" href="${staffHref(tab)+hash}">
    <span class="staff-metric-top"><span class="staff-metric-icon">${staffIcon(icon)}</span>
      <span class="staff-metric-label">${safe(label)}</span></span>
    <strong class="staff-value">${staffNumber.format(count)}</strong></a>`;
}
function overviewMetrics(data) {
  const w=data.workspaces;
  const cards=w ? [
    staffMetric('Total workspaces',w.total,'Workspaces','navy'),
    staffMetric('Approved customers',w.approved,'Users','mint','Users','#approved'),
    staffMetric('Awaiting approval',w.pending,'Users','amber','clock','#waiting'),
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
  const ring=bands.length?'conic-gradient('+bands.join(',')+')':'conic-gradient(#dfe9e5 0% 100%)';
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
function activityPeriod() { return new URLSearchParams(location.search).get('period')==='30'?30:7; }
function staffActivityBuckets(services, now, days) {
  const start=firstUtcDay(now,days);
  const span=days===30?5:1;
  const bins=Array.from({length:days/span},(_,i)=>({
    start:start+i*span*utcDay, end:start+((i+1)*span-1)*utcDay, counts:services.map(()=>0),total:0
  }));
  services.forEach(({records},sourceIndex)=>{
    for(const record of records){
      const date=Date.parse(record.created_at);
      const bin=bins[Math.floor((date-start)/(span*utcDay))];
      if(bin&&date<=now.getTime()){bin.counts[sourceIndex]++;bin.total++;}
    }
  });
  return bins;
}
function chartScale(max) {
  if(max<=4)return Math.max(2,Math.ceil(max/2)*2);
  const unit=10**Math.floor(Math.log10(max));
  const halfUnit=Math.max(2,unit);
  return Math.ceil(max/halfUnit)*halfUnit;
}
function activityChart(data,days) {
  const {services,now}=data;
  const bins=staffActivityBuckets(services,now,days);
  const total=bins.reduce((n,b)=>n+b.total,0);
  const scale=chartScale(Math.max(...bins.map(b=>b.total)));
  const span=staffUtcDate.format(bins[0].start)+' – '+staffUtcDate.format(now)+' UTC';
  const picker=`<label class="staff-period"><span class="pub-sr-only">Activity period</span>
    <select data-period>${[7,30].map(d=>`<option value="${d}"${d===days?' selected':''}>Last ${d} days</option>`).join('')}</select></label>`;
  const bars=bins.map(bin=>{
    const dates=staffUtcDate.format(bin.start)+(bin.start===bin.end?'':' – '+staffUtcDate.format(bin.end));
    const caption=dates+'. '+services.map((s,i)=>s.label+' '+bin.counts[i]).join(', ')+'.';
    return `<li class="staff-column" title="${safe(caption)}"><span class="pub-sr-only">${safe(caption)}</span>
      <div class="staff-stack" style="--height:${bin.total*100/scale}%" aria-hidden="true">
      ${services.map((s,i)=>bin.counts[i]?`<i data-series="${s.key}" style="--part:${bin.counts[i]*100/bin.total}%"></i>`:'').join('')}</div></li>`;
  }).join('');
  const ticks=bins.map(bin=>`<span>${staffUtcDate.format(bin.start)}</span>`).join('');
  return `<article class="staff-panel staff-activity" data-staff-chart aria-label="Service activity">
    ${staffPanelHead('Service activity',span+(days===30?' · 5-day totals':' · Daily totals'),picker)}
    <div class="staff-chart-top"><span class="staff-chart-total"><b>${staffNumber.format(total)}</b><span>${total===1?'new record':'new records'}</span></span>
      <div class="staff-legend">${services.map(s=>`<span><i data-series="${s.key}"></i>${s.label}</span>`).join('')}</div></div>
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
function directoryPreview(w) {
  const link=`<a class="staff-panel-link" href="${staffHref('Workspaces')}">View directory</a>`;
  const rows=w.directory.map(row=>`<tr><th scope="row" data-label="Workspace">${safe(row.workspace)}</th>
    <td data-label="Type">${safe(row.kind)}</td><td data-label="Plan"><span class="staff-plan">${safe(row.plan)}</span></td></tr>`).join('');
  return `<article class="staff-panel">${staffPanelHead('Workspace directory','',link)}
    ${rows?`<table class="staff-table"><thead><tr><th scope="col">Workspace</th><th scope="col">Type</th><th scope="col">Plan</th></tr></thead>
      <tbody>${rows}</tbody></table>`:'<p class="staff-empty">Workspaces will appear here when created.</p>'}</article>`;
}
function latestActivity(data) {
  const records=data.services.flatMap(s=>s.records.slice(0,5).map(record=>({
    tab:s.tab,tone:s.tone,kind:s.label,date:Date.parse(record.created_at),title:record[s.title]||s.label
  }))).filter(r=>Number.isFinite(r.date)).sort((a,b)=>b.date-a.date).slice(0,5);
  return `<article class="staff-panel">${staffPanelHead('Recent records','Latest entries from the past 30 days')}
    ${records.length?`<div class="staff-queue-list">${records.map(row=>`<a class="staff-queue" href="${staffHref(row.tab)}">
      <span class="staff-queue-icon" data-tone="${row.tone}">${staffIcon(row.tab)}</span>
      <span>${safe(row.title)}<small class="staff-record-type">${safe(row.kind)}</small></span>
      <time datetime="${new Date(row.date).toISOString()}">${safe(staffUtcDate.format(row.date))}</time></a>`).join('')}</div>`:
      '<p class="staff-empty">No records were created in the past 30 days.</p>'}</article>`;
}
function renderStaffOverview(data) {
  return overviewMetrics(data)+`<div class="staff-insights">${activityChart(data,activityPeriod())}
    ${data.workspaces?workspaceMix(data.workspaces):latestActivity(data)}</div>`
    +(data.workspaces?`<div class="staff-lower-grid">${workQueues(data.services)}${directoryPreview(data.workspaces)}</div>`:'');
}

function sectionRows(title,items,empty,button='') {
  return box(heading(title,button)+(items.join('')||`<p class="staff-empty">${safe(empty)}</p>`));
}
async function staffSection(tab,role,now) {
  switch(tab){
    case 'Dashboard':
    case 'Analytics': {
      const overview=await loadStaffOverview(permittedStaffTabs(role),tab,now);
      return {overview,body:renderStaffOverview(overview)};
    }
    case 'Workspaces': {
      const directory=await staffRows('rpc/platform_directory',{select:'wid,workspace,kind,plan,email',order:'workspace.asc,wid.asc'});
      return {body:sectionRows('Workspace directory',directory.map(w=>line(w.workspace,[w.kind,w.plan,w.email].join(' · '))),
        'No workspaces have been created.',action('Grant plan','grant'))};
    }
    case 'Users': {
      const users=await staffRows('rpc/customer_access_directory',{select:'user_id,email,approved,confirmed',order:'approved.asc,email.asc,user_id.asc'});
      const groups=[{id:'waiting',title:'Awaiting customer approval',approved:false,empty:'No accounts are waiting for approval.'},
        {id:'approved',title:'Approved customers',approved:true,empty:'No approved customers yet.'}];
      return {body:`<div class="staff-users-grid">${groups.map(group=>{
        const entries=users.filter(user=>user.approved===group.approved).map(user=>line(user.email,
          user.confirmed?'Email confirmed':'Email confirmation pending',group.approved?'':action('Approve customer','approve-customer',user.user_id)));
        return `<section class="panel section" id="${group.id}">${heading(group.title)}${entries.join('')||`<p class="staff-empty">${group.empty}</p>`}</section>`;
      }).join('')}</div>`};
    }
    case 'Plans': {
      const prices=await staffRows('prices',{select:'plan,cycle,currency,amount:amount::text',active:'eq.true',order:'plan.asc,cycle.asc,currency.asc'});
      return {body:sectionRows('Published prices',prices.map(p=>line(p.plan,p.cycle+' · '+money(p.amount,p.currency))),
        'No paid prices have been published.',action('Add price','price'))};
    }
    case 'Finance': {
      const invoices=await staffRows('invoices',{select:'id,plan,currency,amount:amount::text,status,reference',order:'created_at.desc,id.desc'});
      return {body:sectionRows('Subscription invoices',invoices.map(i=>line(i.plan+' · '+money(i.amount,i.currency),
        i.status+' · '+(i.reference||i.id),i.status==='In review'?action('Approve','approve-invoice',i.id)+action('Decline','decline-invoice',i.id):'')),
        'New subscription invoices will appear here.')};
    }
    case 'Enquiries': {
      const enquiries=await staffRows('enquiries',{select:'id,name,topic,email,country,status,message',order:'created_at.desc,id.desc'});
      return {body:sectionRows('Customer enquiries',enquiries.map(i=>line(i.name+' · '+i.topic,
        [i.email,i.country,i.status,i.message].join(' · '),i.status!=='Closed'?action('Close enquiry','close-enquiry',i.id):'')),
        'New contact enquiries will appear here.')};
    }
    case 'Support': {
      const tickets=await staffRows('tickets',{select:'id,subject,status,message',order:'created_at.desc,id.desc'});
      return {tickets,body:sectionRows('Support tickets',tickets.map(i=>line(i.subject,i.status,action('Open thread','thread',i.id))),
        'New support tickets will appear here.')};
    }
    case 'Settings': {
      const prices=await staffCount('prices','id',{active:'eq.true'});
      return {body:sectionRows('Platform settings',[line('Staff access',role),line('Version','1.0.0'),line('Published prices',staffNumber.format(prices))],'')};
    }
  }
}
async function adminPage(restoreFocus=false) {
  if(!session){location.replace('/app.html');return;}
  const request=++staffRequest;
  const userId=session.user.id;
  const current=()=>request===staffRequest&&session?.user?.id===userId;
  if(!restoreFocus) root.innerHTML=staffNotice();
  try {
    const {staff_role:role}=await checkAccess();
    if(!current())return;
    if(!role){location.replace('/workspace');return;}
    const tab=selectedTab()||'Dashboard';
    const allowed=permittedStaffTabs(role);
    if(!allowed.includes(tab))throw Error('Your staff role does not have access to this section.');
    const now=new Date();
    const result=await staffSection(tab,role,now);
    if(!current())return;
    adminData=result;
    root.innerHTML=staffLayout(role,allowed,tab,result.body,now);
    document.title=tab+' · Platform Admin | Mushavo Budget';
    if(restoreFocus)root.querySelector('[data-staff-refresh]')?.focus({preventScroll:true});
    else if(tab==='Users'&&['#waiting','#approved'].includes(location.hash)) {
      document.getElementById(location.hash.slice(1))?.scrollIntoView({block:'start'});
    }
  } catch(error) {
    if(!current()||redirectSessionError(error))return;
    adminData=null;
    root.innerHTML=staffNotice(error);
  }
}
document.addEventListener('click',event=>{
  const button=event.target.closest('button');
  if(!button)return;
  if(button.matches?.('.staff-menu-toggle')){
    button.setAttribute('aria-expanded',String(button.getAttribute('aria-expanded')!=='true'));
  }
  if('staffRefresh' in button.dataset){
    button.disabled=true;
    button.textContent='Refreshing…';
    document.getElementById('staff-content')?.setAttribute('aria-busy','true');
    adminPage(true);
  }
});
document.addEventListener('change',event=>{
  if(!event.target.matches?.('select[data-period]')||!adminData?.overview)return;
  const days=event.target.value==='30'?30:7;
  const query=new URLSearchParams(location.search);
  query.set('period',String(days));
  history.replaceState(null,'',location.pathname+'?'+query+location.hash);
  const chart=event.target.closest('[data-staff-chart]');
  chart.outerHTML=activityChart(adminData.overview,days);
  root.querySelector('select[data-period]')?.focus({preventScroll:true});
});

'use strict';

const staffGroups = [
  {label:'Overview', tabs:['Dashboard','Analytics']},
  {label:'Management', tabs:['Workspaces','Users','Plans']},
  {label:'Operations', tabs:['Finance','Enquiries','Support']},
  {label:'Configuration', tabs:['Settings']}
];
const serviceSources = [
  {key:'enquiries',tab:'Enquiries',label:'Enquiries',queue:'New enquiries',tone:'mint'},
  {key:'tickets',tab:'Support',label:'Tickets',queue:'Open tickets',tone:'blue'},
  {key:'invoices',tab:'Finance',label:'Invoices',queue:'Invoices in review',tone:'amber'}
];
const workspaceTones = {Personal:'#0fa974', Family:'#00338d', Business:'#e2a23e'};
const utcDay = 86400000;
const staffNumber = new Intl.NumberFormat(undefined,{maximumFractionDigits:0});
const staffUtcDate = new Intl.DateTimeFormat(undefined,{day:'numeric',month:'short',timeZone:'UTC'});
const staffPageSize = 50;
const staffCacheMs = 30000;
let staffRequest = 0;

function permittedStaffTabs(role) {
  if (role==='Super Admin') return staffGroups.flatMap(group=>group.tabs);
  if (role==='Support') return ['Dashboard','Enquiries','Support'];
  return role==='Finance' ? ['Dashboard','Finance'] : [];
}
function staffHref(tab) { return '/admin?tab='+encodeURIComponent(tab); }
function staffHeader(now=new Date()) {
  const date = new Intl.DateTimeFormat(undefined,{weekday:'short',day:'numeric',month:'long',year:'numeric'}).format(now);
  return `<a class="pub-skip" href="#staff-content">Skip to content</a>
    <header class="staff-header"><div class="staff-header-inner">
      <span class="staff-identity"><img src="/assets/mushavo-budget-wb2.png" width="180" height="180" alt="Mushavo Budget">
        <strong>Platform Admin</strong></span>
      <div class="staff-header-actions"><time class="staff-today" datetime="${now.toISOString()}">${safe(date)}</time>
        <button type="button" data-signout>Sign out</button></div>
    </div></header>`;
}
function staffLayout(role, allowed, tab, body, now) {
  const displayName=accountDisplayName(session.user);
  const nav=staffGroups.map(group=>{
    const tabs=group.tabs.filter(item=>allowed.includes(item));
    if(!tabs.length)return '';
    return `<div class="staff-nav-group"><span class="staff-nav-caption">${group.label}</span>${tabs.map(item=>
      `<a href="${staffHref(item)}"${item===tab?' aria-current="page"':''}>${staffIcon(item)}<span>${item}</span></a>`).join('')}</div>`;
  }).join('');
  return `<div class="staff-app">${staffHeader(now)}
    <div class="staff-layout"><aside class="staff-sidebar" aria-label="Platform administration">
      <div class="staff-sidebar-title"><h2>Navigation</h2>
        <button class="staff-menu-toggle" type="button" aria-label="Staff menu" aria-expanded="false" aria-controls="staff-sections">
          ${staffIcon('menu')}Menu<span class="staff-menu-section">${safe(tab)}</span></button></div>
      <nav id="staff-sections" aria-label="Admin sections">${nav}
        <div class="staff-account"><span class="staff-avatar" aria-hidden="true">${safe(accountInitials(displayName))}</span>
          <strong dir="auto">${displayText(displayName)}</strong><span class="staff-role">${safe(role)}</span>
          ${appVersionLabel()}</div>
        <button type="button" data-staff-authenticator>Sign-in security</button>
      </nav></aside>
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
  services.forEach(({buckets},sourceIndex)=>{
    for(const {day,count} of buckets){
      const date=Date.parse(day+'T00:00:00Z');
      const bin=bins[Math.floor((date-start)/(span*utcDay))];
      if(bin && date<=now.getTime()) {
        bin.counts[sourceIndex]+=count;
        bin.total+=count;
      }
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
  const rows=w.directory.map(row=>`<tr><th scope="row" data-label="Workspace"><span dir="auto">${displayText(row.workspace)}</span></th>
    <td data-label="Type">${safe(row.kind)}</td><td data-label="Plan"><span class="staff-plan">${safe(row.plan)}</span></td></tr>`).join('');
  return `<article class="staff-panel">${staffPanelHead('Workspace directory','',link)}
    ${rows?`<table class="staff-table"><thead><tr><th scope="col">Workspace</th><th scope="col">Type</th><th scope="col">Plan</th></tr></thead>
      <tbody>${rows}</tbody></table>`:'<p class="staff-empty">Workspaces will appear here when created.</p>'}</article>`;
}
function latestActivity(data) {
  const records=data.services.flatMap(s=>s.recent.map(record=>({
    tab:s.tab,tone:s.tone,kind:s.label,date:Date.parse(record.created_at),title:record.title||s.label
  }))).filter(r=>Number.isFinite(r.date)).sort((a,b)=>b.date-a.date).slice(0,5);
  return `<article class="staff-panel">${staffPanelHead('Recent records','Latest entries from the past 30 days')}
    ${records.length?`<div class="staff-queue-list">${records.map(row=>`<a class="staff-queue" href="${staffHref(row.tab)}">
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
function renderStaffPage(tab, role, payload, offset=0) {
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
  function list(title, renderRow, empty, button='') {
    const entries=rows.map(renderRow).join('');
    const message=offset>0 && total>0?'No records on this page.':empty;
    return box(heading(title,button)+(entries||'<p class="staff-empty">'+safe(message)+'</p>')+
      staffPagination(tab,offset,rows.length,total));
  }

  switch(tab) {
    case 'Workspaces':
      return {body:list('Workspace directory',w=>line(w.workspace,[w.kind,w.plan,w.email].join(' · ')),
        'No workspaces have been created.',action('Grant plan','grant'))};
    case 'Users':
      return {body:list('Customer accounts',user=>line(user.email,
        user.confirmed?'Email confirmed':'Email confirmation pending',action('Family ownership allowance','family-allowance',user.user_id)),
        'No customer accounts yet.')};
    case 'Plans':
      return {prices:rows,body:list('Published prices',p=>line(p.plan,p.cycle+' · '+money(p.amount,p.currency),action('Edit price','price',p.id)),
        'No paid prices have been published.',action('Add price','price'))};
    case 'Finance':
      return {invoices:rows,body:list('Subscription invoices',i=>line(i.plan+' · '+money(i.amount,i.currency),
        [i.workspace_name,i.status,i.reference || i.id].filter(Boolean).join(' · '),action(i.status==='In review'?'Review payment':'View invoice','staff-invoice',i.id)),
        'New subscription invoices will appear here.')};
    case 'Enquiries':
      return {body:list('Customer enquiries',i=>line([i.name,i.topic].filter(Boolean).join(' · '),[i.email,i.country,i.status,i.message].filter(Boolean).join(' · '),
        i.status!=='Closed'?action('Close enquiry','close-enquiry',i.id):''),'New contact enquiries will appear here.')};
    case 'Support':
      return {tickets:rows,body:list('Support tickets',i=>line(i.subject,i.status,action('Open thread','thread',i.id)),
        'New support tickets will appear here.')};
    case 'Settings': {
      const version=appVersion();
      return {body:box(heading('Platform settings')+line('Staff access',role)+(version?line('Version',version):'')+
        line('Published prices',staffNumber.format(total)))};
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
  main.querySelector('h1').textContent = tab;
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

function staffPageOffset() {
  const raw = new URLSearchParams(location.search).get('offset');
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 && value <= 2147483647
    ? value - value % staffPageSize : 0;
}

async function adminPage(mode = 'reload') {
  if (!session) { location.replace('/app.html'); return; }
  const request = ++staffRequest;
  const userId = session.user.id;
  const tab = selectedTab() || 'Dashboard';
  const offset = staffPageOffset();
  const key = tab + '/' + offset;
  const current = () => request === staffRequest && session?.user?.id === userId;
  const previous = adminData?.userId === userId ? adminData : null;
  const hasShell = previous && root.querySelector('.staff-layout');
  if (mode !== 'navigate') previous?.pages.clear();
  if (dlg.open) dlg.close();
  if (hasShell) {
    // Clear active record actions and visible private rows before checking this visit.
    adminData = {userId, role:previous.role, pages:previous.pages};
    beginStaffNavigation(tab, mode === 'refresh');
  } else root.innerHTML = staffNotice();

  let role, allowed;
  try {
    const now = new Date();
    let result = previous && cachedStaffSection(previous.pages,key,now);
    let access, payload;
    if (result) {
      const live = await rpc('app_access',{});
      if (!current()) return;
      if (live.staff_mfa_required) { await staffCodeGate(current); return; }
      access = live;
      if (live.staff_role !== previous.role) {
        previous.pages.clear();
        result = null;
      }
    }
    if (!result && (!access || permittedStaffTabs(access.staff_role).includes(tab))) {
      // The server verifies the current role before it selects this page.
      payload = await rpc('staff_navigation',{p_tab:tab,p_offset:offset});
      if (!current()) return;
      access = {customer:payload.customer,staff_role:payload.role};
    }
    role = access.staff_role;
    allowed = permittedStaffTabs(role);
    if (!allowed.length && access.customer !== true) throw sessionError(accountUnavailable,'account_unavailable');
    if (session.appAccess?.staff_role !== role || session.appAccess?.customer !== access.customer) {
      setSession({...session,appAccess:access});
    }
    if (!allowed.length) { clearStaffView(); location.replace('/workspace'); return; }
    if (!allowed.includes(tab)) throw Error('Your staff role does not have access to this section.');

    const pages = previous?.role === role ? previous.pages : new Map();
    if (!result) {
      result = renderStaffPage(tab,role,payload,offset);
      // Discard expired pages as the operator moves through long directories.
      for (const pageKey of pages.keys()) if (!cachedStaffSection(pages,pageKey,now)) pages.delete(pageKey);
      pages.set(key,{result,fetchedAt:now});
    }
    adminData = {...result,userId,role,pages};
    const body = result.overview ? renderStaffOverview(result.overview) : result.body;
    if (hasShell && previous.role === role) {
      const main = document.getElementById('staff-content');
      main.querySelector('.staff-dashboard-body').innerHTML = body;
      main.removeAttribute('aria-busy');
    } else {
      root.innerHTML = staffLayout(role,allowed,tab,body,now);
    }
    document.title = tab + ' · Platform Admin | Mushavo Budget';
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
    if (allowed?.length) {
      adminData = {userId,role,pages:new Map()};
      const message = '<p role="alert">'+safe(error.message)+'</p><button type="button" data-staff-refresh>Try again</button>';
      root.innerHTML = staffLayout(role,allowed,tab,message,new Date());
    } else {
      adminData = null;
      root.innerHTML = staffNotice(error);
    }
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
  if (target.href !== location.href) history.pushState(null, '', target.href);
  adminPage('navigate');
  window.scrollTo(0, 0);
}
function clearStaffView() {
  ++staffRequest;
  adminData = null;
  if (dlg.open) dlg.close();
  root.replaceChildren();
}

function syncStaffSession(restored = false) {
  if (loc() !== '/admin') return;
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
  if (restored || next.appAccess?.staff_role !== previous.appAccess?.staff_role) {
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
  if(button.hasAttribute('data-staff-offset') && !button.disabled) {
    const target = new URL(location.href);
    const offset = Number(button.dataset.staffOffset);
    if (offset) target.searchParams.set('offset',String(offset));
    else target.searchParams.delete('offset');
    history.pushState(null,'',target.href);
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
  const days=event.target.value==='30'?30:7;
  const query=new URLSearchParams(location.search);
  query.set('period',String(days));
  history.replaceState(null,'',location.pathname+'?'+query+location.hash);
  const chart=event.target.closest('[data-staff-chart]');
  chart.outerHTML=activityChart(adminData.overview,days);
  root.querySelector('select[data-period]')?.focus({preventScroll:true});
});


document.addEventListener('click',async event=>{
  const button=event.target.closest?.('[data-staff-invoice],[data-staff-invoice-proof]');
  if(!button || !['Finance','Super Admin'].includes(adminData?.role))return;
  const i=adminData.invoices?.find(row=>row.id===(button.dataset.staffInvoice || button.dataset.staffInvoiceProof));
  if(!i)return;
  if(button.hasAttribute('data-staff-invoice-proof')) {
    const popup=window.open('about:blank','_blank');
    if(!popup){notify('Allow a new tab to view the proof.');return;}
    popup.opener=null;
    try {
      const signed=await post('/storage/v1/object/sign/billing-proofs/'+i.proof_path.split('/').map(encodeURIComponent).join('/'),{expiresIn:60});
      popup.location.replace(backendUrl('/storage/v1'+signed.signedURL));
    } catch(error){popup.close();notify(error.message);}
    return;
  }
  const view=adminData;
  button.disabled=true;
  try {
    const [record]=await api(staffQuery('invoices',{select:'id,plan,workspace_name,currency,amount:amount::text,status,reference,purchase_type,seats,cycle,method,payment_date,notes,proof_path,term_start,term_end,review_reason,receipt',id:'eq.'+i.id,limit:1}));
    if(adminData!==view || !button.isConnected)return;
    if(!record)throw Error('This invoice is no longer available.');
    Object.assign(i,record);
  } catch(error){notify(error.message);return;}
  finally {button.disabled=false;}
  const facts=[['Invoice',i.id],['Workspace',i.workspace_name],['Plan',i.plan],['Purchase',i.purchase_type],
    ['Seats',i.seats],['Billing period',i.cycle],['Amount',money(i.amount,i.currency)],['Status',i.status],
    ['Method',i.method],['Payment date',i.payment_date],['Reference',i.reference],['Notes',i.notes],
    ['Term starts',i.term_start?.slice(0,10)],['Term ends',i.term_end?.slice(0,10)],['Review reason',i.review_reason],['Receipt',i.receipt]];
  const details=facts.filter(([,value])=>value!=null && value!=='').map(([label,value])=>line(label,value)).join('');
  modal('Subscription payment',details+(i.proof_path?action('View proof','staff-invoice-proof',i.id):'')+
    (i.status==='In review'?'<form class="fields" data-staff-payment-review="'+safe(i.id)+'"><label>Review reason<textarea name="reason" maxlength="1000"></textarea></label><p class="error" role="alert" hidden></p><div class="row"><button type="submit" class="primary" value="approve">Approve payment</button><button type="submit" value="decline">Decline payment</button></div></form>':''));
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
    '<label>Manual payment instructions<textarea name="payment_instructions" maxlength="5000">'+safe(price?.payment_instructions || '')+'</textarea></label>';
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
    monthly_seat_price:plan==='Personal'?null:decimal(values.monthly_seat_price),term_seat_price:plan==='Business'?decimal(values.term_seat_price):null,
    payment_instructions:values.payment_instructions.trim()};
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

'use strict';

const companyTabs = ['Overview','Accounts','Activity & Transactions','Bills & Recurring','Requests & Approvals','Budgets','Reports','Team','Settings','Subscription & Billing'];
const workspaceIcons = {
  Dashboard:'dashboard', Overview:'dashboard', Accounts:'finance', Payments:'finance', Cashbook:'finance', 'Family & Members':'users',
  Reports:'analytics', Subscription:'plans', Settings:'settings', Support:'support', Team:'users',
  'Activity & Transactions':'finance','Bills & Recurring':'clock','Requests & Approvals':'enquiries',
  Budgets:'plans','Subscription & Billing':'plans'
};

const featureAssets = new Map();
const loadedWorkspaceFeatures = new Set();
const workspaceFeatures = {
  'budget-planner': () => typeof budgetPlanner !== 'undefined',
  'payment-history': () => typeof paymentHistoryDetail === 'function',
  'command-center': () => typeof commandCenter === 'function',
  cashbook: () => typeof cashbook === 'function',
  'family-hub': () => typeof familyHubScreen === 'function',
  'workspace-billing': () => typeof readWorkspaceBilling === 'function',
  'business-ledger': () => typeof businessLedger !== 'undefined'
};

function ensureWorkspaceFeature(feature) {
  if (!feature) return Promise.resolve();
  const asset=(tag,path,properties)=>{
    if (!featureAssets.has(path)) {
      const request=new Promise((resolve,reject)=>{
        const element=Object.assign(document.createElement(tag),properties);
        element.onload=resolve;
        element.onerror=()=>{element.remove();reject(Error('This screen could not be downloaded. Please retry.'));};
        document.head.append(element);
      }).catch(error=>{featureAssets.delete(path);throw error;});
      featureAssets.set(path,request);
    }
    return featureAssets.get(path);
  };
  const style='/'+feature+'.css',script='/'+feature+'.js';
  const assets = [asset('link',style,{rel:'stylesheet',href:style})];
  if (feature==='workspace-billing' && typeof planComparison==='undefined') {
    assets.push(asset('script','/plan-comparison.js',{src:'/plan-comparison.js'}));
  }
  if (feature==='business-ledger' && typeof businessReceipts==='undefined') {
    assets.push(asset('script','/business-receipts.js',{src:'/business-receipts.js'}));
  }
  if (!workspaceFeatures[feature]()) assets.push(asset('script',script,{src:script}));
  return Promise.all(assets).then(()=>loadedWorkspaceFeatures.add(feature));
}

function workspaceFeature(section,kind) {
  if (section === 'Subscription' || section === 'Subscription & Billing') return 'workspace-billing';
  if (kind === 'Business') return section === 'Team' ? null : 'business-ledger';
  return {Dashboard:'command-center',Payments:'payment-history',Cashbook:'cashbook','Family & Members':'family-hub'}[section];
}

const workspaceLabel = space => space.kind === 'Personal' ? 'Personal budget' : space.name || space.kind;
const workspaceHome = kind => kind === 'Business' ? 'Overview' : 'Dashboard';
const workspaceUrl = (section,id = data?.w.id) => '/workspace?' +
  (id ? 'workspace='+encodeURIComponent(id)+'&' : '')+'tab='+encodeURIComponent(section);

function workspaceAccessLabel(space) {
  if (space.suspended) return 'Suspended';
  if (space.kind!=='Personal' && !space.paid_through || space.paid_through && Date.parse(space.paid_through)<=Date.now()) return 'Expired';
  return 'Active';
}

const workspaceLogo = '<img class="workspace-logo" src="/assets/mushavo-budget-wb2.png" width="180" height="180" alt="Mushavo Budget">';

function workspaceWordmark(w) {
  return '<a class="workspace-wordmark" href="'+workspaceUrl(workspaceHome(w.kind),w.id)+'" aria-label="Mushavo Budget home">'+
    workspaceLogo+'</a>';
}

function workspaceBell(full) {
  return '<button class="workspace-bell" type="button" data-workspace-bell aria-label="Notifications">'+
    '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M4 17h16c-2-2-2-4-2-7a6 6 0 0 0-12 0c0 3 0 5-2 7Zm6 3a2 2 0 0 0 4 0"/></svg>'+
    (full ? '<span>Notifications</span>' : '')+'<span data-notification-count hidden></span></button>';
}

function workspaceHeader(w) {
  if (!w) return '<div class="workspace-opening-brand">'+workspaceLogo+'</div>';
  const business = w.kind === 'Business';
  return '<a class="pub-skip" href="#workspace-content">Skip to content</a><header class="workspace-topbar">'+
    workspaceWordmark(w)+'<div class="workspace-top-name"><strong dir="auto" title="'+safe(workspaceLabel(w))+'">'+displayText(workspaceLabel(w))+
    '</strong><small>'+(business?'Business workspace':'Payment workspace')+'</small></div>'+
    (!business?workspaceBell(false):'')+workspaceMenuButton()+'</header>';
}

function workspaceMenuButton() {
  return '<button class="workspace-menu" type="button" data-workspace-menu aria-expanded="false" aria-controls="workspace-navigation">'+
    '<i aria-hidden="true">☰</i> Menu</button>';
}

function companyMark(w) {
  return '<span class="company-mark" aria-hidden="true">'+safe(accountInitials(workspaceLabel(w)))+'</span>';
}

function workspaceSidebar(w,current) {
  const business = w.kind === 'Business', userName = accountDisplayName(session.user);
  const spaces = [...data.spaces].filter(space => !business || space.kind==='Business');
  const ranks = {Personal:0,Family:1,Business:2};
  spaces.sort((a,b) => ranks[a.kind]-ranks[b.kind] || workspaceLabel(a).localeCompare(workspaceLabel(b)));
  const options = spaces.map(space => '<option value="'+safe(space.id)+'"'+(space.id===w.id?' selected':'')+'>'+
    (space.kind==='Business'&&!business?'Business · ':'')+safe(workspaceLabel(space))+'</option>').join('');
  const tabs = workspaceSections(w.kind,data.role);
  const links = names => names.filter(name=>tabs.includes(name)).map(name=>workspaceNavLink(name,current)).join('');
  const status = workspaceAccessLabel(w);
  const displayedRole = business && status==='Expired' ? data.businessBook?.read_role || data.businessReadRole || data.billing?.role || data.role : data.role;
  const managementStart=companyTabs.indexOf('Team');
  const profile = '<div class="workspace-profile"><span class="workspace-avatar" aria-hidden="true">'+safe(accountInitials(userName))+
    '</span><div><strong dir="auto">'+displayText(userName)+'</strong><small><bdi>'+displayText(workspaceLabel(w))+'</bdi> · '+safe(w.plan||w.kind)+'</small></div></div>';
  const personalId = spaces.length && data.spaces.find(space=>space.kind==='Personal' && space.owner_id===session.user.id)?.id;
  const branding = business ? '<div class="company-brand">'+companyMark(w)+'<div><strong dir="auto">'+displayText(workspaceLabel(w))+'</strong>'+
    '<small>Business workspace</small></div></div>' :
    '<span class="rail-eyebrow">Budget workspace</span><strong class="rail-title" dir="auto">'+displayText(workspaceLabel(w))+'</strong>';
  return '<button type="button" class="workspace-backdrop" aria-label="Close menu" tabindex="-1" data-workspace-dismiss></button>'+
    '<aside class="workspace-sidebar" id="workspace-navigation" aria-label="Workspace navigation">'+
    '<button type="button" class="drawer-close" data-workspace-dismiss>Close menu</button>'+workspaceWordmark(w)+branding+
    '<label class="workspace-switcher">'+(business?'Selected business':'Switch workspace')+'<select data-space>'+options+'</select></label>'+
    '<div class="rail-pills">'+(business?'<span>'+safe(displayedRole||'Member')+'</span>':'')+'<span>'+safe(business?status:(w.plan||'Free')+' - '+status)+'</span></div>'+
    '<nav aria-label="Workspace sections">'+(business?'<span class="rail-eyebrow">Workspace</span>'+links(companyTabs.slice(0,managementStart))+
    '<span class="rail-eyebrow">Management</span>'+links(companyTabs.slice(managementStart)):links(tabs))+'</nav>'+
    profile+(business?(personalId?'<a class="rail-action" href="'+workspaceUrl('Dashboard',personalId)+'">← Personal &amp; Family</a>':''):workspaceBell(true))+
    '<button type="button" class="rail-action" data-signout>Sign out</button>'+
    '<footer>'+(business?'':'<a href="'+workspaceUrl('Support')+'">Contact support</a>')+appVersionLabel()+'</footer></aside>';
}

function workspaceNavLink(name,current,label=name) {
  return '<a data-section="'+safe(name)+'" href="'+workspaceUrl(name)+'"'+
    (name===current?' aria-current="page"':'')+'>'+staffIcon(workspaceIcons[name])+'<span>'+safe(label)+'</span></a>';
}

function workspaceBottomBar(section) {
  const allowed=workspaceSections('Business',data.role);
  const item=(name,label)=>allowed.includes(name)?workspaceNavLink(name,section,label):'<span aria-disabled="true">'+label+'</span>';
  return '<nav class="business-bottom" aria-label="Company shortcuts">'+item('Overview','Overview')+
    item('Activity & Transactions','Activity')+'<button type="button" data-business-quick-add'+
    (workspaceAccessLabel(data.w)!=='Active' || data.role==='Viewer' || data.w.business_setup_complete===false?' disabled':'')+
    '><b aria-hidden="true">+</b>Add</button>'+item('Requests & Approvals','Approvals')+workspaceMenuButton()+'</nav>';
}

let workspaceMenuTrigger;
function setWorkspaceDrawer(open, trigger) {
  const frame=document.querySelector('.workspace-screen'), rail=document.getElementById('workspace-navigation');
  if (!frame || !rail) return;
  const wasOpen=frame.classList.contains('drawer-open');
  if (!open && !wasOpen) return;
  frame.classList.toggle('drawer-open',open);
  for (const button of frame.querySelectorAll('[data-workspace-menu]')) button.setAttribute('aria-expanded',String(open));
  for (const node of frame.querySelectorAll('.workspace-topbar, main, .business-bottom')) node.inert=open;
  document.body.classList.toggle('workspace-drawer-open',open);
  if (open) {
    workspaceMenuTrigger=trigger;
    rail.setAttribute('role','dialog');
    rail.setAttribute('aria-modal','true');
    rail.querySelector('.drawer-close').focus();
  } else {
    rail.removeAttribute('role');
    rail.removeAttribute('aria-modal');
    if (workspaceMenuTrigger?.isConnected) workspaceMenuTrigger.focus({preventScroll:true});
    workspaceMenuTrigger=null;
  }
  document.dispatchEvent(new Event('workspace-drawer-change'));
}
document.addEventListener('keydown',event=>{
  if (dlg.open || !workspaceMenuTrigger) return;
  if (event.key==='Escape') {event.preventDefault();setWorkspaceDrawer(false);return;}
  if (event.key!=='Tab') return;
  const controls=Array.from(document.querySelectorAll('#workspace-navigation :is(button,a,select):not([disabled])')).filter(el=>el.offsetWidth);
  const edge=event.shiftKey?controls[0]:controls.at(-1);
  if(edge===document.activeElement){event.preventDefault();(event.shiftKey?controls.at(-1):controls[0]).focus();}
});
for (const limit of [760,1180]) {
  const mobile=window.matchMedia?.('(max-width: '+limit+'px)');
  mobile?.addEventListener('change',()=>{
    const frame=document.querySelector('.workspace-screen.drawer-open');
    if (frame && !mobile.matches && limit===(frame.classList.contains('business-frame')?760:1180)) setWorkspaceDrawer(false);
  });
}
document.addEventListener('click',async event=>{
  const b=event.target.closest?.('button');
  if(!b)return;
  try {
    if(b.hasAttribute('data-workspace-menu'))setWorkspaceDrawer(true,b);
    if(b.hasAttribute('data-workspace-dismiss'))setWorkspaceDrawer(false);
    if(b.hasAttribute('data-workspace-bell')){
      setWorkspaceDrawer(false);
      const id=session.user.id;
      await ensureWorkspaceFeature('family-hub');
      if(id===session?.user?.id)await openFamilyNotifications();
    }
    if(b.hasAttribute('data-business-quick-add')){
      const scope=data;
      if(scope?.w.kind!=='Business')return;
      await ensureWorkspaceFeature('business-ledger');
      // A direct visit to Team or Billing has no account or approved purchase list yet.
      if(scope===data&&scope.businessBook===undefined)await loadWorkspaceResource('businessBook',scope);
      if(scope===data&&!dlg.open)businessLedger.add();
    }
  }catch(error){notify(error.message);}
});

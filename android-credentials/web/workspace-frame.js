'use strict';

const companyTabs = ['Overview','Accounts','Activity & Transactions','Bills & Recurring','Requests & Approvals','Budgets','Reports','Audit History','Team','Settings','Subscription & Billing'];
const workspaceIcons = {
  Dashboard:'dashboard', Overview:'dashboard', Accounts:'accounts', Payments:'finance', Cashbook:'book', 'Family & Members':'users',
  Reports:'analytics', Subscription:'plans', Settings:'settings', Support:'support', Team:'users',
  'Activity & Transactions':'activity','Bills & Recurring':'clock','Requests & Approvals':'enquiries',
  Budgets:'budget','Audit History':'history','Subscription & Billing':'plans'
};

// Local outline symbols keep the workspace navigation available offline.
const workspacePaths = {
  lock:'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3M12 14v3',
  dashboard:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  finance:'M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM3 9h18M7 15h4',
  accounts:'M3 9h18L12 3 3 9ZM6 12v6m6-6v6m6-6v6M3 21h18',
  activity:'M3 7h17l-4-4m5 14H4l4 4',
  book:'M5 19V6a3 3 0 0 1 3-3h11v14H7a2 2 0 0 0 0 4h12M9 8h6m-6 4h4',
  analytics:'M4 3v17h17M9 15v-5m5 5V5m5 10V8',
  budget:'M10 3a9 9 0 1 0 11 11H10ZM14 3v7h7a8 8 0 0 0-7-7Z',
  history:'M3 4v5h5M3 9a9 9 0 1 1 0 6m9-8v5l4 2',
  clock:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 7v5l3 2',
  plans:'M4 6h16v13H4zM8 6V4h8v2M4 11h16m-10 0v2h4v-2',
  users:'M12 8a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0ZM2 20a6.5 5.5 0 0 1 13 0m0-15a3.5 3.5 0 0 1 0 6.8M17 15a6 5 0 0 1 5 5',
  enquiries:'M8 5H5a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1h-3M8 3h8v4H8zM8 14l3 3 5-6',
  settings:'M4 6h8m4 0h4M4 12h3m4 0h9M4 18h10m4 0h2M16 6a2 2 0 1 1-4 0 2 2 0 1 1 4 0ZM11 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0ZM18 18a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z',
  support:'M3 13v-2a9 9 0 0 1 18 0v5a5 5 0 0 1-5 5h-3M3 11h4v6H5a2 2 0 0 1-2-2Zm18 0h-4v6h3',
  signout:'M10 4H4v16h6M9 12h12m-5-5 5 5-5 5',
  menu:'M4 6h16M4 12h16M4 18h16',
  close:'M5 5l14 14M19 5 5 19'
};
function workspaceIcon(name) {
  return '<svg class="workspace-icon" aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="'+workspacePaths[name]+'"/></svg>';
}

const featureAssets = new Map();
const loadedWorkspaceFeatures = new Set();
const workspaceFeatures = {
  'savings-goals': () => typeof savingsGoals !== 'undefined',
  'budget-planner': () => typeof budgetPlanner !== 'undefined',
  'payment-history': () => typeof paymentHistoryDetail === 'function',
  'command-center': () => typeof commandCenter === 'function',
  cashbook: () => typeof cashbook === 'function',
  'family-hub': () => typeof familyHubScreen === 'function',
  'workspace-billing': () => typeof readWorkspaceBilling === 'function',
  'business-ledger': () => typeof businessLedger !== 'undefined',
  'business-notices': () => typeof businessNotices !== 'undefined'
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
  if (section === 'Settings') return kind==='Business' && companyEditorOpen() ? 'business-ledger' : null;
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

function companyEditorOpen() {
  const w=data?.w,params=new URLSearchParams(location.search);
  return params.get('company')==='details' && params.get('workspace')===w?.id && w?.kind==='Business' &&
    data.userId===session?.user?.id && w.owner_id===data.userId && data.role==='Owner' &&
    workspaceAccessLabel(w)==='Active' && w.business_setup_complete!==false;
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

// Only the unread count is kept on the current workspace snapshot. An old
// account, role or workspace must not repaint a newer bell after navigation.
function updateWorkspaceBadge(scope,count) {
  if (!scope || scope!==data || scope.userId!==session?.user?.id || !Number.isInteger(count)) return;
  scope.noticeCount=count;
  scope.noticeChecked=Date.now();
  scope.noticeRequest=null;
  const total=count+(scope.w.kind==='Business'?0:scope.invitationCount||0);
  for(const node of document.querySelectorAll('[data-notification-count]')) {
    node.textContent=total>99?'99+':String(total);
    node.hidden=!total;
    node.closest('[data-workspace-bell]').setAttribute('aria-label',total?'Notifications ('+total+')':'Notifications');
  }
}
function checkWorkspaceBadge() {
  if (!data?.w || !session?.user?.id || data.userId!==session.user.id ||
      document.hidden || navigator.onLine===false || data.noticeRequest ||
      Date.now()-data.noticeChecked<30000 || !document.querySelector('[data-workspace-bell]'))return;
  const scope=data;
  if(session.workspaceProfile==='personal')return;
  const request=rpc('business_notice_count',{p_workspace:scope.w.kind==='Business'?scope.w.id:null},{priority:'low'});
  scope.noticeRequest=request;
  request.then(count=>{
    if(scope.noticeRequest===request)updateWorkspaceBadge(scope,count);
  }).catch(()=>{}).finally(()=>{
    if(scope.noticeRequest===request){scope.noticeRequest=null;scope.noticeChecked=Date.now();}
  });
}
document.addEventListener('visibilitychange',checkWorkspaceBadge);
window.addEventListener?.('focus',checkWorkspaceBadge);
window.addEventListener?.('online',checkWorkspaceBadge);

async function openWorkspaceNotifications(target,preference='') {
  const scope=data;
  const company=scope?.w?.kind==='Business';
  const invitations=preference==='invitations';
  const allowed=()=>{
    if(!preference)return true;
    if(tab()!=='Settings')return false;
    if(invitations)return scope.w?.kind==='Personal'&&scope.w.owner_id===scope.userId;
    return company && !scope.w.suspended && scope.w.paid_through &&
      (preference==='personal' || preference==='routing' && scope.w.owner_id===scope.userId &&
        scope.role==='Owner' && workspaceAccessLabel(scope.w)==='Active' && scope.w.business_setup_complete!==false);
  };
  const valid=()=>scope===data && scope?.userId && scope.userId===session?.user?.id &&
    (company?scope.w.id: 'private')===target && !dlg.open && !document.querySelector('#policy-dialog[open]') && allowed();
  if(!valid())return;
  setWorkspaceDrawer(false);
  try {
    await ensureWorkspaceFeature(company||invitations?'business-notices':'family-hub');
    if(!valid())return;
    if(invitations)await businessNotices.invitationSettings(scope);
    else if(preference)await businessNotices.openPreferences(scope,preference==='routing');
    else await (company?businessNotices.open(scope):openFamilyNotifications());
  } catch(error) {
    if(valid()&&!redirectSessionError(error))notify('Notifications could not be loaded. Please try again.');
  }
}

// The company always comes from the active, authorised workspace snapshot.
// Pick from fixed styles and render the display name as text.
const companyIdentity=(()=>{
  const shades={ocean:'Ocean',teal:'Teal',plum:'Plum',amber:'Amber',slate:'Slate'};
  const active=w=>w?.kind==='Business' && typeof userAccounts!=='undefined' &&
    userAccounts?.customer() && (session.workspaceProfile||session.accountType)==='business';
  const own=w=>active(w) && w.owner_id===session.user.id && data?.role==='Owner';
  const editable=w=>own(w) && session.accountType==='business' && w.business_setup_complete===true && workspaceAccessLabel(w)==='Active';
  function theme(w,brand=w.business_preferences?.brand) {
    const accent=Object.hasOwn(shades,brand?.accent)?brand.accent:'ocean';
    const initials=/^[A-Z0-9]{1,3}$/.test(brand?.initials||'')?brand.initials:accountInitials(workspaceLabel(w))||'B';
    return {accent,initials};
  }
  function mark(w,brand) {
    const {accent,initials}=theme(w,brand);
    return '<span class="company-monogram" data-accent="'+accent+'" aria-hidden="true">'+safe(initials)+'</span>';
  }
  function title(w) {
    const list=own(w)?data.spaces.filter(s=>s.kind==='Business' && s.owner_id===session.user.id)
      .sort((a,b)=>workspaceLabel(a).localeCompare(workspaceLabel(b))||a.id.localeCompare(b.id)):[];
    const options=list.length>1?list.map(space=>{
      const label=workspaceLabel(space);
      const duplicate=list.some(row=>row!==space && workspaceLabel(row)===label);
      const suffix=duplicate?' · '+space.id.slice(-6):'';
      return '<option value="'+safe(space.id)+'"'+(space.id===w.id?' selected':'')+'>'+safe(label+suffix)+'</option>';
    }).join(''):'';
    return '<div data-business-brand data-accent="'+theme(w).accent+'">'+mark(w)+
      '<div class="company-ident"><small>Mushavo Business</small>'+
      (options?'<label class="company-choose"><select aria-label="Switch company" title="'+safe(workspaceLabel(w))+
        '" data-company-picker>'+options+'</select>'+
        '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 6l5 5 5-5" fill="none" stroke="currentColor" stroke-width="2"/></svg></label>':
        '<strong dir="auto" title="'+safe(workspaceLabel(w))+'">'+displayText(workspaceLabel(w))+'</strong>')+
      '</div><span class="company-role">'+safe(data.role||'Member')+'</span></div>';
  }
  function settings(w) {
    if(!active(w))return '';
    return '<div class="company-settings-brand">'+mark(w)+'<div><strong>'+displayText(workspaceLabel(w))+
      '</strong><small>'+shades[theme(w).accent]+' · Business</small></div>'+
      (editable(w)?'<button type="button" data-brand-open>Company branding</button>':'')+'</div>';
  }
  function edit(scope){
    const w=scope?.w;
    if(!editable(w) || dlg.open || scope.userId!==session.user.id)return;
    const expected=w.business_preferences?.brand??null;
    const current=theme(w);
    const valid=()=>scope===data && editable(w) && scope.userId===session?.user?.id && scope.generation===loadGeneration;
    modal('Company branding','<form class="fields brand-editor" method="post" data-brand-form>'+
      '<p>Everyone in this company sees the same badge. Other companies keep their own colours.</p>'+
      '<div class="company-settings-brand" data-brand-preview>'+mark(w)+'<div><strong>'+displayText(workspaceLabel(w))+
      '</strong><small>Mushavo Business</small></div></div>'+
      '<label>Initials<input name="initials" value="'+safe(expected?.initials||'')+'" placeholder="'+
      safe(accountInitials(workspaceLabel(w)))+'" maxlength="3" pattern="[A-Za-z0-9]{0,3}" autocomplete="off" autocapitalize="characters">'+
      '<small>Use up to 3 letters or numbers. Leave blank for automatic initials.</small></label>'+
      '<fieldset><legend>Company colour</legend><div class="company-swatches">'+
      Object.entries(shades).map(([code,label])=>'<label data-accent="'+code+'"><input type="radio" name="accent" value="'+code+'"'+
        (current.accent===code?' checked':'')+' required><span>'+label+'</span></label>').join('')+
      '</div></fieldset><p role="alert" class="error" hidden></p><div class="brand-actions">'+
      '<button type="button" data-brand-reset>Use defaults</button><button type="submit" class="dark">Save branding</button></div></form>');
    const form=dlg.querySelector('[data-brand-form]'),fields=form.elements;
    const preview=()=>({accent:fields.accent.value,initials:fields.initials.value.trim().toUpperCase()});
    const paint=()=>{form.querySelector('.company-monogram').outerHTML=mark(w,preview());};
    form.addEventListener('input',paint);
    form.querySelector('[data-brand-reset]').addEventListener('click',()=>{
      fields.initials.value='';fields.accent.value='ocean';
      fields.initials.dispatchEvent(new Event('input',{bubbles:true}));
    });
    form.addEventListener('submit',async event=>{
      event.preventDefault();
      if(!valid() || !dlg.open || !form.isConnected || form.hasAttribute('aria-busy'))return;
      const values=preview(),alert=form.querySelector('[role=alert]');
      const changed=values.accent!=='ocean'||values.initials?values:null;
      alert.hidden=true;
      form.setAttribute('aria-busy','true');
      const finish=globalThis.unsavedWork?.begin(form);
      const buttons=[...form.querySelectorAll('button,input'),dlg.querySelector('[data-close]')];
      buttons.forEach(b=>b.disabled=true);
      const prevent=event=>event.preventDefault();
      dlg.addEventListener('cancel',prevent);
      try {
        await rpc('save_company_brand',{p_workspace:w.id,p_expected:expected,p_brand:changed});
        if(!valid()||!form.isConnected)return;
        finish?.(true);
        dlg.close();
        await workspace();
        if(data?.w?.id===w.id && data?.userId===scope.userId)notify('Company branding saved.');
      } catch(error) {
        if(!valid() || redirectSessionError(error) || !form.isConnected)return;
        alert.textContent=error.code==='MB409'?'Branding changed in another session. Close this window and refresh before editing.':
          error.code==='42501'?'Only the active company owner can change branding.':'Could not save the badge. Check your connection and refresh to confirm the current settings.';
        alert.hidden=false;
      } finally {
        dlg.removeEventListener('cancel',prevent);
        finish?.();
        form.removeAttribute('aria-busy');
        buttons.forEach(b=>b.disabled=false);
      }
    });
  }
  document.addEventListener('click',e=>{
    if(e.target.closest?.('[data-brand-open]'))edit(data);
  });
  document.addEventListener('change',e=>{
    const picker=e.target;
    if(!picker.matches?.('[data-company-picker]') || !picker.isConnected || !own(data?.w))return;
    const selected=picker.value,scope=data;
    picker.value=scope.w.id;
    if(selected===scope.w.id || !scope.spaces.some(w=>w.id===selected && w.kind==='Business' && w.owner_id===scope.userId))return;
    if(dlg.open || globalThis.unsavedWork?.hasPending?.() || globalThis.phoneLock?.blocked?.()) {
      notify('Finish your current work before switching companies.');
      return;
    }
    picker.disabled=true;
    void switchToWorkspaceScreen(selected,'Overview',{refresh:true,userNavigation:true});
  });
  return {active,title,settings,theme};
})();

function workspaceHeader(w) {
  if (!w) return '<div class="workspace-opening-brand">'+workspaceLogo+'</div>';
  const business = w.kind === 'Business';
  const userName = accountDisplayName(session.user);
  const menu=typeof userAccounts!=='undefined'&&userAccounts?.button();
  return '<a class="pub-skip" href="#workspace-content">Skip to content</a><header class="workspace-topbar">'+
    (companyIdentity.active(w)?companyIdentity.title(w):workspaceWordmark(w)+'<div class="workspace-top-name"><strong dir="auto" title="'+safe(workspaceLabel(w))+'">'+displayText(w.kind==='Personal'?'Personal':workspaceLabel(w))+
    '</strong><small>'+(business?'Business workspace':'Payment workspace')+'</small></div>')+
    workspaceBell(false)+
    (menu||'<div class="workspace-account"><strong dir="auto">'+displayText(userName)+'</strong>'+
    '<span class="workspace-avatar" aria-hidden="true">'+safe(accountInitials(userName))+'</span></div>')+
    workspaceMenuButton()+'</header>';
}

function workspaceMenuButton() {
  return '<button class="workspace-menu" type="button" data-workspace-menu aria-label="Menu" aria-expanded="false" aria-controls="workspace-navigation">'+
    workspaceIcon('menu')+' Menu</button>';
}

function companyMark(w) {
  return '<span class="company-mark" aria-hidden="true">'+safe(accountInitials(workspaceLabel(w)))+'</span>';
}

function workspaceSidebar(w,current) {
  const business = w.kind === 'Business', userName = accountDisplayName(session.user);
  const spaces = data.spaces.filter(space => business ? space.kind==='Business' :
    !session.workspaceProfile || ['Personal','Family'].includes(space.kind));
  const ranks = {Personal:0,Family:1,Business:2};
  spaces.sort((a,b) => ranks[a.kind]-ranks[b.kind] || workspaceLabel(a).localeCompare(workspaceLabel(b)));
  const options = spaces.map(space => '<option value="'+safe(space.id)+'"'+(space.id===w.id?' selected':'')+'>'+
    (space.kind==='Business'&&!business?'Business · ':'')+safe(workspaceLabel(space))+'</option>').join('');
  const tabs = workspaceSections(w.kind,data.role);
  const links = names => names.filter(name=>tabs.includes(name)).map(name=>workspaceNavLink(name,current)).join('');
  const status = workspaceAccessLabel(w);
  const displayedRole = business && status==='Expired' ? data.businessBook?.read_role || data.businessReadRole || data.billing?.role || data.role : data.role;
  const onboarding=business && globalThis.MUSHAVO_CONFIG?.dualAccounts===true &&
    globalThis.MUSHAVO_CONFIG?.businessOnboarding===true && session.accountType==='business';
  const owner=onboarding && w.owner_id===session.user.id;
  const setupLinks=onboarding?((owner?
    '<a class="rail-action" href="/workspace/?business=create">Add another company</a>'+
    '<a class="rail-action" href="/workspace/?business=orders">Company orders</a>':'')+
    '<a class="rail-action" href="/workspace/?business=join">Business invitations</a>'):'';
  const managementStart=companyTabs.indexOf('Team');
  const profile = '<div class="workspace-profile"><span class="workspace-avatar" aria-hidden="true">'+safe(accountInitials(userName))+
    '</span><div><strong dir="auto">'+displayText(userName)+'</strong><small><bdi>'+displayText(workspaceLabel(w))+'</bdi> · '+safe(w.plan||w.kind)+'</small></div></div>';
  const personalId = !session.workspaceProfile && spaces.length && data.spaces.find(space=>space.kind==='Personal' && space.owner_id===session.user.id)?.id;
  const branded=typeof companyIdentity!=='undefined' && companyIdentity.active(w);
  const branding = branded?'':business ? '<div class="company-brand">'+companyMark(w)+'<div><strong dir="auto">'+displayText(workspaceLabel(w))+'</strong>'+
    '<small>Business workspace</small></div></div>' :
    '<span class="rail-eyebrow">Budget workspace</span><strong class="rail-title" dir="auto">'+displayText(workspaceLabel(w))+'</strong>';
  return '<button type="button" class="workspace-backdrop" aria-label="Close menu" tabindex="-1" data-workspace-dismiss></button>'+
    '<aside class="workspace-sidebar" id="workspace-navigation" aria-label="Workspace navigation">'+
    '<button type="button" class="drawer-close" data-workspace-dismiss>'+workspaceIcon('close')+'Close menu</button>'+workspaceWordmark(w)+branding+
    (branded || onboarding && (!owner || spaces.length<2)?'':'<label class="workspace-switcher">'+(business?'Selected business':'Switch workspace')+'<select data-space>'+options+'</select></label>')+
    '<div class="rail-pills">'+(business?'<span>'+safe(displayedRole||'Member')+'</span>':'')+'<span data-access="'+safe(status)+'">'+safe(business?status:(w.plan||'Free')+' - '+status)+'</span></div>'+
    (data.staff?.length || data.staffMfaRequired ? accountSwitchLink(true) : '')+
    '<nav aria-label="Workspace sections">'+(business?'<span class="rail-eyebrow">Workspace</span>'+links(companyTabs.slice(0,managementStart))+
    '<span class="rail-eyebrow">Management</span>'+links(companyTabs.slice(managementStart)):links(tabs))+'</nav>'+
    setupLinks+(typeof userAccounts!=='undefined' && userAccounts?.customer()?
      '<button type="button" data-manage-accounts aria-haspopup="dialog" class="rail-action rail-accounts">'+
      workspaceIcon('users')+'Manage accounts</button>':profile)+workspaceBell(true)+(business&&personalId?'<a class="rail-action" href="'+workspaceUrl('Dashboard',personalId)+'">← Personal &amp; Family</a>':'')+
    (globalThis.mushavoTheme?.control()||'')+
    (window.androidPush?.link('menu')||'')+(window.phoneLock?.link('menu')||'')+
    '<button type="button" class="rail-action" data-signout>'+workspaceIcon('signout')+'Sign out</button>'+
    '<footer>'+(business?(personalId?'<a href="'+workspaceUrl('Support',personalId)+'">Private support</a>':''):
      '<a href="'+workspaceUrl('Support')+'">Contact support</a>')+appVersionLabel()+'</footer></aside>';
}

function workspaceNavLink(name,current,label=name) {
  const locked=name==='Reports' && globalThis.reportsTrial?.locked();
  return '<a '+(locked?'aria-label="Reports, locked" ':'')+'data-section="'+safe(name)+'" href="'+workspaceUrl(name)+'"'+
    (name===current?' aria-current="page"':'')+'>'+workspaceIcon(locked?'lock':workspaceIcons[name])+'<span>'+safe(label)+'</span></a>';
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
    if(b.hasAttribute('data-workspace-bell'))await openWorkspaceNotifications(data?.w?.kind==='Business'?data.w.id:'private');
    if(b.hasAttribute('data-invitation-settings'))await openWorkspaceNotifications('private','invitations');
    if(b.hasAttribute('data-alert-settings'))await openWorkspaceNotifications(data?.w?.id,b.dataset.alertSettings);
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

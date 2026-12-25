'use strict';

// The bell has no local history. A read or preference update returns a fresh
// permission-filtered snapshot. Only the ledger can approve or pay a record.
const businessNotices=(()=>{
  const current=(scope,panel)=>scope===data && scope.userId===session?.user?.id && dlg.open && panel.isConnected;
  const owner=scope=>scope.w.owner_id===scope.userId;
  const canRoute=scope=>owner(scope)&&workspaceAccessLabel(scope.w)==='Active';
  const tabs={all:'All',action:'Needs action',unread:'Unread',updates:'Updates'};
  const keys={account:'Accounts',request:'Requests & Approvals',bill:'Bills & Recurring',due:'Bills & Recurring',
    budget:'Budgets',payment:'Activity & Transactions',income:'Activity & Transactions',fee:'Activity & Transactions'};
  const labels={account:'View account',request:'View submission',bill:'View bill',due:'View bill',budget:'View budget',
    payment:'View payment',income:'View income',fee:'View fee'};
  const times=(stamp,zone)=>{
    const date=new Date(stamp);
    if(!Number.isFinite(+date))return '';
    const fmt={day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit',timeZone:zone||undefined,timeZoneName:'short'};
    return '<time datetime="'+date.toISOString()+'">'+safe(date.toLocaleString('en-GB',fmt))+'</time>';
  };
  function button(label,action,id='',attributes='') {
    return '<button type="button" data-notices="'+action+'" data-id="'+safe(id)+'" '+attributes+'>'+safe(label)+'</button>';
  }
  function destination(row) {
    const type=row.ref?.split('/')[0];
    if(!companyTabs.includes(row.tab))return '';
    if(!type)return 'Open '+row.tab;
    return keys[type]===row.tab?labels[type]:'';
  }
  function record(row,scope) {
    const label=scope&&destination(row);
    const content=(row.action?'<span class="bn-action">Needs action</span>':'')+
      times(row.created_at,scope?.w.business_preferences?.timezone)+
      '<strong dir="auto">'+(row.unread?'<span class="bn-dot" aria-label="Unread" role="img"></span>':'')+
      displayText(row.title)+'</strong><p dir="auto">'+displayText(row.body)+'</p>';
    const controls=(label?button(label,'open',row.id):'')+(row.unread?button('Mark as read','read',row.id):'');
    return '<article><div>'+content+'</div>'+(controls?'<div class="bn-controls">'+controls+'</div>':'')+'</article>';
  }
  function preferences(scope,info,view) {
    const v=info.preferences;
    const choice=(name,label,on)=>'<label class="bn-choice"><input type="checkbox" name="'+name+'"'+(on?' checked':'')+'>'+label+'</label>';
    const list=info.reviewers||[];
    const option=(id,label,selected)=>'<option value="'+safe(id)+'"'+(selected?' selected':'')+'>'+safe(label)+'</option>';
    const reviewerName=r=>{
      const name=r.name?.trim()||'Reviewer';
      const others=list.filter(p=>p.id!==r.id && (p.name?.trim()||'Reviewer')===name);
      if(!others.length)return name;
      let size=8;
      while(size<r.id.length && others.some(p=>p.id.slice(-size)===r.id.slice(-size)))size+=4;
      return name+' · ID '+r.id.slice(-size);
    };
    // A saved Reviewer may be temporarily absent from the eligible list.
    // Keep the saved selection so the browser cannot silently choose a default.
    const unavailable=key=>v[key]&&!list.some(r=>r.id===v[key]);
    const people=(key,first)=>option('',first,!v[key])+
      (unavailable(key)?option(v[key],'Unavailable Reviewer (saved)',true):'')+
      list.map(r=>option(r.id,reviewerName(r),r.id===v[key])).join('');
    const active=workspaceAccessLabel(scope.w)==='Active';
    const canSubmit=owner(scope)||active&&['Reviewer','Member'].includes(scope.role);
    const finance=owner(scope)||active&&scope.role==='Reviewer';
    const personal=
      '<fieldset><legend>My alerts</legend><p>Notifications stay in this company’s inbox. Adjust where else you receive them.</p>'+
      choice('push','Android push notifications',v.push)+
      '<small>Allow notifications on your phone. In Push notifications, enable Workspace invitations for access changes'+
      (canSubmit?', Payment updates for company activity':'')+(finance?' and Bill reminders for suppliers':'')+
      '. Quiet hours run from 20:00 to 08:00 company time.</small>'+
      (canSubmit?choice('email','Email alerts to my verified address',v.email):'')+
      (!active&&!canSubmit?'<small>Only push can be changed here while the plan is expired. Your email preferences are saved for renewal.</small>':'')+
      '<div data-email-options '+(!v.email?'hidden':'')+'>'+
      (canSubmit?choice('decisions','Email me decisions on my submissions',v.decisions):'')+
      (finance?choice('digest','Daily summary at 08:00 company time',v.digest):'')+'</div>'+
      '<small>Role and access changes are emailed separately.'+(owner(scope)?' Subscription alerts keep their own settings.':'')+'</small></fieldset>';
    const routing=canRoute(scope)&&view!=='personal'?'<fieldset data-routing><legend>Company routing</legend>'+
        '<label>Approval push notifications<select name="mode">'+
        option('primary','One primary Reviewer (default)',v.mode!=='all')+
        option('all','Everyone eligible',v.mode==='all')+'</select></label>'+
        '<small>Everyone eligible sees open reviews in the app. No one can approve their own submission.</small>'+
        '<label>Primary Reviewer<select name="primary">'+people('primary','Automatic · '+(list.length?reviewerName(list[0]):'Owner'))+'</select></label>'+
        '<small>If the chosen Reviewer cannot act, the Owner or another eligible Reviewer takes over. After 24 hours the Owner gets a reminder email, or a Reviewer if the Owner submitted it. Each person must enable their own alerts.</small>'+
        '<label>Supplier bill reminders<select name="bills">'+people('bills','Owner (default)')+'</select></label>'+
        (unavailable('primary')||unavailable('bills')?'<small>To change routing, replace each unavailable Reviewer or select the default.</small>':'')+'</fieldset>':'';
    return '<form data-form="biz-notices">'+(view==='routing'?'':personal)+routing+
      '<p class="error" role="alert" hidden></p>'+button('Reload latest settings','reload','','hidden')+
      '<div class="bn-tools">'+button('Cancel','cancel')+
      '<button type="submit" class="primary">'+(view==='routing'?'Save company routing':view==='personal'?'Save my alerts':'Save preferences')+'</button></div></form>';
  }

  // Advisory target only. Re-read the record and role before opening it, even
  // if the user was already on that screen. A stale reminder opens nothing.
  async function go(scope,row) {
    if(!destination(row) || !workspaceSections().includes(row.tab))return notify('That record is no longer available.');
    if(globalThis.unsavedWork?.hasPending())return notify('Finish editing your current form before opening a record.');
    const expected=workspaceVisit+1;
    await switchToWorkspaceScreen(scope.w.id,row.tab,{refresh:true});
    if(workspaceVisit!==expected || session?.user?.id!==scope.userId || dlg.open)return;
    if(data===scope || data?.w.id!==scope.w.id || data.userId!==scope.userId ||
       document.getElementById('workspace-content')?.dataset.workspacePage!==row.tab ||
       (row.ref && (!data.businessBook || !businessLedger.openNotification(row.ref)))) {
      notify('That record is no longer available. Check the latest notifications.');
    }
  }
  const saves=new WeakMap();
  pageForms.set('biz-notices',async(_,values,form)=>{
    const save=saves.get(form);
    if(!save)throw Error('Reopen your notification preferences.');
    await save(form);
  });
  async function open(scope,view='inbox') {
    if(scope!==data || scope.userId!==session?.user?.id || scope.w.kind!=='Business' || dlg.open)return;
    if(view==='routing'&&!canRoute(scope))return notify('Only the owner of an active company can change notification routing.');
    const direct=view!=='inbox';
    const title=view==='routing'?'Company routing':direct?'Notification preferences':'Notifications';
    modal(title,'<section class="bn-centre" aria-label="Business notifications"><p role="status">Checking notifications…</p></section>');
    const panel=dlg.querySelector('.bn-centre');
    let info,filter='all',busy=false;
    const valid=()=>current(scope,panel);
    const heading='<div class="bn-company" dir="auto">'+displayText(workspaceLabel(scope.w))+'</div>';
    function paint(message='') {
      const items=info.items.filter(row=>filter==='all'||(filter==='updates'?!row.action:row[filter]));
      const counts={action:info.actions,unread:info.unread};
      const choices=Object.entries(tabs).map(([key,label])=>button(label+(key in counts?' '+counts[key]:''),'filter',key,
        'aria-pressed="'+(key===filter)+'"')).join('');
      panel.innerHTML=heading+'<div class="bn-tools">'+button('Refresh','refresh')+button('Preferences','settings')+'</div>'+
        '<div class="bn-tabs" role="group" aria-label="Filter notifications">'+choices+'</div>'+
        '<div class="bn-tools"><span role="status">'+safe(message||items.length+(items.length===1?' item':' items'))+'</span>'+
        (info.unread?button('Mark all as read','clear'):'')+'</div>'+
        (items.map(row=>record(row,scope)).join('')||'<p class="bn-empty">'+
          ({all:'New notifications will appear here.',action:'Nothing needs your attention.',unread:'You’re up to date.',updates:'No updates yet.'})[filter]+'</p>');
    }
    async function load(args={}) {
      const next=await rpc('business_notifications',{p_workspace:scope.w.id,...args});
      if(!valid())return false;
      if(!Array.isArray(next?.items)||!next.preferences)throw Error('Refresh your notifications to check access.');
      info=next;
      updateWorkspaceBadge(scope,info.unread);
      return true;
    }
    function route(f) {
      return view!=='personal'&&f.mode?{mode:f.mode.value,primary:f.primary.value||null,bills:f.bills.value||null}:null;
    }
    function showPreferences(){
      if(view==='routing'&&(!canRoute(scope)||!info.preferences.mode))throw Error('Check company routing access.');
      panel.innerHTML=heading+preferences(scope,info,view);
      const form=panel.querySelector('form'),f=form.elements,original={...info.preferences};
      saves.set(form,()=>save(form,original));
      if(f.email)f.email.onchange=()=>{form.querySelector('[data-email-options]').hidden=!f.email.checked;};
      (f.push||f.mode).focus();
    }
    async function save(form,original) {
      if(!valid()||busy||panel.querySelector('form')!==form)throw Error('Reopen notifications for the current company.');
      const f=form.elements,routing=route(f),changes={},expected={};
      // Compare against the values shown when this form opened. A routing
      // edit must never carry a copy of the owner's alert preferences.
      if(routing&&Object.keys(routing).some(key=>routing[key]!==original[key])){
        if(!canRoute(scope))throw Error('Only the owner of an active company can change routing.');
        Object.assign(changes,routing);
        for(const key of Object.keys(routing))expected[key]=original[key];
      }
      for(const key of ['push','email','decisions','digest']){
        if(!f[key]||f[key].checked===original[key])continue;
        changes[key]=f[key].checked;
        expected[key]=original[key];
      }
      const changed=Object.keys(changes).length>0;
      setBusy(true);
      try {
        if(changed&&!await load({p_preferences:{changes,expected}}))return;
        setBusy(false);
        if(direct){
          dlg.close();
          notify(!changed?'No changes to save.':view==='routing'?'Company routing saved.':'Your alerts were saved.');
          return;
        }
        paint(changed?'Preferences saved.':'No changes to save.');
        panel.querySelector('[data-notices=settings]').focus();
      } catch(error) {
        if(valid()&&error.code==='MB409'){
          form.querySelector('[data-notices=reload]').hidden=false;
          throw Error('These settings changed elsewhere. Nothing was saved. Reload to discard your edits and review the latest settings.');
        }
        throw error;
      } finally {setBusy(false);}
    }
    function setBusy(value) {
      busy=value;
      panel.inert=value;
      panel.setAttribute('aria-busy',String(value));
    }
    async function act(action,id) {
      if(!valid()||busy)return;
      if(action==='reload'){
        const form=panel.querySelector('form');
        if(!form||form.querySelector('[data-notices=reload]').hidden||globalThis.unsavedWork?.canDismiss?.(dlg)===false)return;
        setBusy(true);
        try {
          if(!await load())return;
          setBusy(false);
          showPreferences();
        } catch(error){
          if(!valid()||redirectSessionError(error))return;
          const message=form.querySelector('.error');
          message.hidden=false;
          message.textContent='Couldn’t reload. Your edits are still here. Check your connection and company access, then try again.';
        } finally {setBusy(false);}
        return;
      }
      if(direct&&action!=='refresh'&&action!=='cancel')return;
      try {
        if(action==='settings')return showPreferences();
        if(action==='cancel' && globalThis.unsavedWork?.canDismiss?.(dlg)===false)return;
        if(action==='cancel'&&direct)return dlg.close();
        if(action==='filter'&&Object.hasOwn(tabs,id))filter=id;
        const read=action==='clear'?'all':action==='open'||action==='read'?id:null;
        if(read||action==='refresh') {
          setBusy(true);
          if(!await load(read?{p_read:read}:{}))return;
          setBusy(false);
          if(direct)return showPreferences();
        }
        if(action==='open') {
          const latest=info.items.find(row=>row.id===id);
          if(latest && destination(latest))return await go(scope,latest);
          paint('This item has changed. Check the latest list.');
        } else paint(read?'Marked as read.':'');
        if(action==='filter'||action==='cancel'||read)panel.querySelector('[aria-pressed=true]').focus();
      } catch(error) {
        if(!valid() || redirectSessionError(error))return;
        panel.innerHTML=heading+'<p role="alert">Couldn’t load notifications. Check your connection and company access.</p>'+button('Try again','refresh');
      } finally {setBusy(false);}
    }
    panel.onclick=e=>{
      const b=e.target.closest('[data-notices]');
      if(b)void act(b.dataset.notices,b.dataset.id);
    };
    await act('refresh');
  }

  // These notices belong to the recipient account, even after removal.
  // Never offer a link back to a company from this private history.
  async function privateAccess(scope,panel,updateEmpty) {
    if(!current(scope,panel)||scope.w.kind==='Business')return;
    panel.className='bn-centre bn-history';
    let busy=false;
    async function refresh(args={}) {
      if(!current(scope,panel)||busy)return;
      busy=true;
      panel.inert=true;
      try {
        const info=await rpc('business_access_notices',args);
        if(!current(scope,panel))return;
        if(!Array.isArray(info?.items))throw Error();
        updateWorkspaceBadge(scope,info.unread);
        panel.innerHTML=info.items.map(row=>record(row)).join('');
      } catch(error) {
        if(current(scope,panel) && !redirectSessionError(error))panel.innerHTML=
          '<p role="alert">Some notifications couldn’t load.</p>'+button('Retry','refresh');
      } finally {
        busy=false;
        panel.inert=false;
        if(current(scope,panel))updateEmpty();
      }
    }
    panel.onclick=e=>{
      const b=e.target.closest('[data-notices]');
      if(!b)return;
      const {notices,id}=b.dataset;
      if(notices==='read')void refresh({p_read:id});
      if(notices==='refresh')void refresh();
    };
    await refresh();
  }

  // This delivery choice belongs to the recipient, including people who
  // have not joined a company. Inspecting it never marks notices as read.
  async function invitationSettings(scope) {
    if(scope!==data||!scope?.userId||scope.userId!==session?.user?.id||scope.w.kind!=='Personal'||dlg.open)return;
    modal('Invitations','<section class="bn-centre" data-invite-settings><p role="status">Loading preferences…</p></section>');
    const panel=dlg.querySelector('[data-invite-settings]');
    let busy=false,selected;
    async function refresh(save=false){
      if(!current(scope,panel)||busy)return;
      busy=true;
      panel.inert=true;
      try {
        const info=await rpc('business_access_notices',save?{p_invite_push:!selected}:{});
        if(!current(scope,panel))return;
        if(typeof info?.invite_push!=='boolean'||(save&&info.invite_push===selected))throw Error();
        selected=info.invite_push;
        panel.innerHTML='<p role="status">Business invitations arrive by <strong>'+(selected?'Android push':'email')+'</strong> and appear in Notifications.</p>'+
          button(selected?'Use email':'Use Android push','invite')+
          '<small>For push, allow notifications and turn on Workspace invitations on your Android phone.</small>'+
          '<a href="/sign-in/?next=invitations">Find a missing invitation</a>';
      } catch(error){
        if(current(scope,panel)&&!redirectSessionError(error))panel.innerHTML=
          '<p role="alert">Couldn’t confirm your delivery choice. Please reload it.</p>'+button('Reload','refresh');
      } finally {busy=false;panel.inert=false;}
    }
    panel.onclick=e=>{
      const action=e.target.closest('[data-notices]')?.dataset.notices;
      if(action==='refresh'||(action==='invite'&&typeof selected==='boolean'))void refresh(action==='invite');
    };
    await refresh();
  }
  const openPreferences=(scope,routing=false)=>open(scope,routing?'routing':'personal');
  return {open,openPreferences,privateAccess,invitationSettings};
})();

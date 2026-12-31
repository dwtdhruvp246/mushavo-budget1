'use strict';

// The native bridge stores the installation, consent and account binding. Never
// put the FCM token in a URL, the page, browser storage, or a log.
window.androidPush = (() => {
  const bridge=window.Capacitor;
  const phone=bridge?.isNativePlatform?.() && bridge.Plugins?.MushavoPush;
  if (!phone || typeof phone.disable!=='function' || typeof phone.addListener!=='function' ||
      bridge.isPluginAvailable?.('MushavoPush')===false) return;
  const panel=document.createElement('dialog');
  panel.id='mb-push';
  panel.setAttribute('aria-labelledby','mb-push-heading');
  document.body.append(panel);
  const bell='<svg aria-hidden="true" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"><path d="M18 10a6 6 0 1 0-12 0c0 4-1.2 5.5-2 7h16c-.8-1.5-2-3-2-7M10 20a2.5 2.5 0 0 0 4 0M12 2v2"/></svg>';
  const defaults={enabled:false,bills:true,payments:true,subscription:true,grants:false,support:true,
    invitations:true,updates:true,admin:true,announcements:false};
  const zone=()=>Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const labels={bills:'Bill reminders',payments:'Payment updates',subscription:'Subscription reminders',grants:'Subscription grants',
    support:'Support replies',invitations:'Workspace invitations',updates:'App updates',
    admin:'Staff alerts for my role',announcements:'Promotions and announcements'};
  const crossPage='mb.push.open';
  let owner, busy=false, first=false, opening=false, tapBusy=false;
  let timer, pendingTap, cleanup=Promise.resolve(), lastSync=0, checkTest, testTimer;
  let syncing, generation=0, confirmTest, epoch=0, paused=false, previousTap, detached;
  let nativeQueue=Promise.resolve();
  // Native enable/remember may still be in flight when a session ends. A
  // final disable must run after those calls and before the next login.
  function serial(fn) {
    const task=nativeQueue.then(fn);
    nativeQueue=task.catch(()=>{});
    return task;
  }
  function mutate(method,args,active) {
    return serial(()=>{
      if(!active()) throw Error('The active account changed.');
      return phone[method](args);
    });
  }
  const valid=prefs=>prefs?.enabled===true && Object.keys(prefs).length===Object.keys(defaults).length &&
    Object.keys(defaults).every(k=>typeof prefs[k]==='boolean');
  const uuid=value=>typeof value==='string' && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
  function inboxButton(place) {
    if (!window.androidInbox?.open || place==='dialog' && !staffDocument && !data?.w) return '';
    const icon='<svg aria-hidden="true" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M6 4h12l4 10v6H2v-6L6 4ZM2 14h6l2 3h4l2-3h6"/></svg>';
    return '<button type="button" data-phone-inbox'+(place==='menu'?' class="rail-action"':'')+'>'+icon+'Notification inbox</button>';
  }
  function link(place) {
    const button=inboxButton(place)+'<button type="button" data-phone-push'+(place==='menu'?' class="rail-action"':'')+'>'+bell+'Push notifications</button>';
    if (place==='settings') return settingsCard('Phone alerts','settings',button);
    if (place==='panel') return '<section class="staff-panel push-personal"><h2>This phone</h2>'+button+'</section>';
    return button;
  }
  function current(id) {
    return !!id && !leaving && owner===id && session?.user?.id===id &&
      !session.appAccess?.staff_mfa_required && (staffDocument
        ? adminData?.userId===id && !!adminData?.role && adminData.role===session.appAccess?.staff_role
        : session.appAccess?.customer===true && (data?.userId===id && !!data.w ||
          !data && session.accountType==='business' && !!document.querySelector('.company-entry [data-entry-panel]')));
  }
  const unlocked=()=>!paused && !document.hidden && window.phoneLock?.blocked?.()===false;
  function request(action,{device,token},prefs=null) {
    return rpc('android_push_device',{p_action:action,p_device:device,p_token:token || null,
      p_version:appVersion(),p_zone:zone(),p_prefs:prefs},{signal:AbortSignal.timeout(12000)});
  }
  async function remove(token,forgetUser,active=()=>true) {
    // Rotate the device id and suppress late deliveries locally, even offline.
    const {device}=await mutate('disable',forgetUser?{userId:forgetUser,forget:true}:{},active);
    if (!device) return true;
    if (!uuid(device) || !token || !navigator.onLine) return false;
    try {
      await mobileTransport.requireNativeBuild();
      const response=await fetch(backendUrl('/rest/v1/rpc/android_push_device'),{
        method:'POST',credentials:'omit',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(2500),
        headers:{apikey:config.key,Authorization:'Bearer '+token,'Content-Type':'application/json'},
        body:JSON.stringify({p_action:'remove',p_device:device,p_token:null,p_version:null,p_zone:'UTC',p_prefs:null})
      });
      return response.ok && (await response.json())?.registered===false;
    } catch { return false; } // The native device was already unbound.
  }
  function pause() {
    paused=true;
    epoch++;
    clearTimeout(timer);
    pendingTap=null;
  }
  function unlink(token) {
    pause();
    generation++;
    // A late workspace refresh cannot re-arm the account that is leaving.
    detached=session?.user?.id;
    syncing=null;
    lastSync=0;
    clearTimeout(timer);
    stopTest();
    window.androidInbox?.clear?.();
    pendingTap=null;
    owner=null;
    previousTap=null;
    first=false;
    if (panel.open) panel.close();
    panel.replaceChildren();
    sessionStorage.removeItem(crossPage);
    cleanup=remove(token).catch(error=>{
      // A build with no push implementation has no native subscription.
      if(error?.code==='UNIMPLEMENTED')return true;
      throw error;
    });
    return cleanup;
  }
  function back() {
    if (window.androidInbox?.back?.()) return true;
    if (!panel.open) return false;
    if (!busy) {
      stopTest();
      const id=owner;
      if (first && current(id)) void mutate('decline',{userId:id},()=>current(id)).catch(()=>{});
      first=false;
      panel.close();
    }
    return true;
  }
  panel.addEventListener('cancel',event=>{event.preventDefault(); back();});
  const find=selector=>panel.querySelector(selector);
  function stopTest() {
    clearTimeout(testTimer);
    checkTest=confirmTest=null;
  }
  // Only the explicit button asks the server to send. Reading a test never
  // supplies a destination, payload, registration token or another account.
  function privateTest(id,form,device) {
    const send=find('[data-push-test]'),check=find('[data-check-test]'),line=find('[data-test-result]');
    const active=()=>current(id) && unlocked() && panel.open && form.isConnected && checkTest===refresh;
    const states={
      none:'Only this phone will receive the test.',
      waiting:'Test queued. Waiting for this phone to confirm delivery…',
      sending:'Sending your test to Firebase…',
      accepted:'Firebase accepted the test. This phone has not confirmed it yet.',
      shown:'Test notification shown on this phone.',
      skipped:'The test expired or was cancelled. Try again.',
      failed:'The test failed. Check your connection and try again.',
      unavailable:'Testing is unavailable. Reopen your settings and try again.',
      limited:'Test limit reached. You can send up to five tests per hour.'
    };
    let running=false,until=0,expected=null;
    // Native display can precede the first poll or even the send response.
    // Verify the exact requested test and binding without another network call.
    async function displayed() {
      if (!expected || !active() || busy || !form.elements.enabled.checked) return;
      const test=expected;
      const state=await phone.status({userId:id}).catch(()=>null);
      if (active() && !busy && form.elements.enabled.checked && expected===test &&
          state?.enabled && state.device===device && state.permission==='granted' && state.lastTest===test) {
        clearTimeout(testTimer);
        line.textContent=states.shown;
        line.dataset.result='shown';
        check.hidden=true;
        send.disabled=running;
      }
    }
    async function read(requestSend) {
      if (!active() || running || busy || document.hidden || !form.elements.enabled.checked) return;
      clearTimeout(testTimer);
      running=true;
      send.disabled=check.disabled=true;
      if (requestSend) { expected=null;line.textContent='Requesting your test…'; }
      try {
        if (!navigator.onLine) throw Error();
        await mobileTransport.requireNativeBuild();
        const state=await phone.status({userId:id});
        if (!active() || busy || document.hidden || !form.elements.enabled.checked) return;
        if (!state.enabled || state.permission!=='granted' || state.device!==device) {
          find('[data-registration]').textContent='Registration needs attention';
          line.textContent='Check Android permissions and reopen Push notifications.';
          send.hidden=true;
          find('[data-system]').hidden=false;
          return;
        }
        const result=await rpc('android_push_test',{p_device:device,p_send:requestSend},
          {signal:AbortSignal.timeout(12000)});
        if (!active()) return;
        if (!Object.hasOwn(states,result?.state) || result.state==='shown') throw Error();
        // An acknowledgement from Firebase alone does not establish local display.
        const shown=uuid(result.id) && result.id===state.lastTest;
        const status=shown?'shown':result.state;
        line.textContent=states[status];
        line.dataset.result=status;
        const pending=['waiting','sending','accepted'].includes(status);
        expected=pending && uuid(result.id)?result.id:null;
        if (requestSend) until=Date.now()+100000;
        if (pending && Date.now()<until && !document.hidden) testTimer=setTimeout(refresh,8000);
        check.hidden=!pending && status!=='unavailable';
        if (expected) void displayed();
      } catch {
        if (!active()) return;
        line.textContent='Could not confirm the test. Reconnect and check again.';
        line.dataset.result='unknown';
        check.hidden=false;
      } finally {
        running=false;
        if (active()) {
          send.disabled=['waiting','sending'].includes(line.dataset.result);
          check.disabled=false;
        }
      }
    }
    function refresh() {void read(false);}
    checkTest=refresh;
    confirmTest=displayed;
    send.onclick=()=>void read(true);
    check.onclick=refresh;
    refresh();
  }
  function error(message) {
    find('[role=alert]').textContent=message;
    find('[data-system]').hidden=false;
  }
  function render(id,settings,intro,blocked=false,unavailable=false,device=null) {
    stopTest();
    const prefs={...defaults,enabled:intro,...settings};
    const connected=uuid(device) && prefs.enabled && !blocked && !unavailable;
    const registration=blocked?'Blocked by Android':unavailable?'Registration unconfirmed':
      connected?'Registered on this phone':'Off on this phone';
    const options=Object.keys(labels).filter(k=>k==='admin' ? !!session.appAccess.staff_role :
      ['updates','announcements'].includes(k) || session.appAccess.customer);
    const option=(key,label)=>'<label><span>'+label+'</span><input type="checkbox" role="switch" name="'+key+'"'+
      (prefs[key]?' checked':'')+'></label>';
    panel.innerHTML='<form><header><span>'+bell+'</span><h2 id="mb-push-heading">'+
      (intro?'Get phone alerts?':'Push notifications')+'</h2></header>'+
      '<p>Phone alerts follow your active account. This phone remembers your choices for each login. Your email preferences and notification inbox stay separate.</p>'+
      '<fieldset>'+
      (intro?'':'<section class="mb-push-state"><strong data-registration>'+registration+'</strong>'+
        (connected?'<p role="status" data-test-result>Checking the last test…</p>'+
          '<div class="mb-test-actions"><button type="button" data-push-test disabled>Send test to this phone</button>'+
          '<button type="button" data-check-test hidden>Check status</button></div>':'')+
        inboxButton('dialog')+'</section>')+
      '<div class="mb-push-master">'+option('enabled','Allow push notifications')+'</div>'+
      '<div data-options>'+options.map(k=>option(k,labels[k])).join('')+
      (prefs.bills && session.appAccess.customer?'<small>Bill alerts use your reminder time or 9 am local time.</small>':'')+
      '<small>Google Firebase delivers these alerts. Android controls lock screen visibility. In-app update prompts stay separate.</small></div>'+
      '<p role="alert"></p><button type="button" data-system hidden>Open Android settings</button>'+
      '<div class="mb-push-actions"><button type="button" data-later>'+(intro?'Not now':'Cancel')+
      '</button><button type="submit" class="primary">Save</button></div></fieldset></form>';
    const form=find('form'),master=form.elements.enabled;
    const update=()=>{
      find('[data-options]').hidden=!master.checked || unavailable;
      if (connected) find('.mb-test-actions').hidden=!master.checked;
      find('[type=submit]').disabled=unavailable && master.checked;
      find('[type=submit]').textContent=master.checked?(intro?'Enable alerts':'Save settings'):'Turn off';
    };
    first=intro;
    update();
    if (blocked) error('Notifications are blocked. Allow them in Android settings, then enable alerts here.');
    if (unavailable) error('Could not load your choices. Reconnect and reopen to retry, or turn alerts off on this phone.');
    master.onchange=update;
    const inbox=find('[data-phone-inbox]');
    if (inbox) inbox.onclick=event=>{
      event.stopPropagation();
      if (busy || !current(id) || !unlocked()) return;
      if (window.unsavedWork?.hasPending() && !confirm('Leave without saving notification settings?')) return;
      back();
      void window.androidInbox.open();
    };
    find('[data-later]').onclick=back;
    find('[data-system]').onclick=()=>void phone.openSettings().catch(()=>error('Open Android settings and choose Mushavo Budget, then Notifications.'));
    form.onsubmit=async event=>{
      event.preventDefault();
      if (busy || !current(id) || !unlocked()) return;
      const turn=generation;
      const active=()=>turn===generation && panel.open && form.isConnected && current(id);
      busy=true;
      find('fieldset').disabled=true;
      let activated=false;
      try {
        if (master.checked) {
          if (!navigator.onLine || unavailable) throw Error();
          await mobileTransport.requireNativeBuild();
          if (!active()) return;
          const binding=await mutate('enable',{userId:id,interactive:true},active);
          activated=!device;
          if (!active()) return;
          const selected={...prefs,enabled:true};
          for (const k of options) selected[k]=form.elements[k].checked;
          const result=await request('save',binding,selected);
          if (!result?.registered || !valid(result.prefs)) throw Error();
          if (!active()) return;
          await mutate('remember',{userId:id,device:binding.device,prefs:result.prefs},active);
        } else {
          const removed=await remove(session.access_token,id,active);
          if(!removed && active()) {
            stopTest();
            first=false;
            panel.close();
            return notify('Alerts are off on this phone. Server removal could not be confirmed.');
          }
        }
        if (!active()) return;
        stopTest();
        first=false;
        panel.close();
        notify(master.checked?'Push notifications saved.':'Push notifications are off on this phone.');
      } catch {
        if (!active()) return;
        if (activated) await remove(session.access_token,undefined,active).catch(()=>{});
        if (!active()) return;
        const state=await phone.status({userId:id}).catch(()=>null);
        if (active()) error(state?.permission==='denied'
          ? 'Allow notifications in Android settings, then try again.'
          : 'Could not confirm your settings. Check your connection and try again.');
      } finally { busy=false; if (active()) find('fieldset').disabled=false; }
    };
    panel.showModal();
    panel.scrollTop=0;
    if (connected) privateTest(id,form,device);
  }

  async function open(id) {
    if (syncing) await syncing;
    if (!current(id) || !unlocked() || opening || busy || document.querySelector('dialog[open]')) return;
    if (staffDocument) document.querySelector('.staff-menu-toggle[aria-expanded="true"]')?.click();
    else setWorkspaceDrawer(false);
    opening=true;
    let state;
    const turn=generation;
    const active=()=>turn===generation && current(id) && unlocked() && !document.querySelector('dialog[open]');
    try {
      state=await phone.status({userId:id});
      if (!active()) return;
      if (!state.enabled || state.permission!=='granted') {
        const saved=valid(state.saved)?state.saved:null;
        return render(id,saved,false,state.permission==='denied',!!saved && !navigator.onLine);
      }
      if (!navigator.onLine) throw Error();
      await mobileTransport.requireNativeBuild();
      if (!active()) return;
      // A settings read does not need a token refresh or a permission prompt.
      const saved=await request('get',{device:state.device});
      if (!active()) return;
      if (!saved?.prefs) throw Error();
      render(id,saved.prefs,false,false,false,saved.registered?state.device:null);
    } catch {
      if (active()) {
        if (state?.enabled) render(id,{...defaults,enabled:true},false,false,true);
        else notify('Could not open phone alerts. Please try again.');
      }
    } finally {opening=false;}
  }

  const routes={
    updates:['test','update'],announcements:['announcement'],
    admin:['staff_review','staff_ticket','staff_instructions','staff_enquiry','staff_deletion','staff_signup',
      'staff_digest','staff_config','staff_mail'],
    payments:['payment_submitted','payment_approved','payment_declined','business_notice'],
    bills:['bill_due','business_notice'],support:['support_reply'],
    invitations:['invitation','business_access'],subscription:['expiring','expired','subscription_changed']
  };
  // Native takeTap already selects by user. Recheck the current installation,
  // grant, Auth session and preferences before touching any part of the UI.
  async function authorize(id,raw,active) {
    const {kind,route}=raw,ref=raw.reference??'';
    if(!uuid(raw.id) || raw.id===previousTap || typeof kind!=='string' || !Object.hasOwn(routes,kind) ||
        !routes[kind].includes(route) || (ref!==''&&!uuid(ref)) || !navigator.onLine)return;
    const state=await phone.status({userId:id});
    if(!active() || !state?.enabled || !uuid(state.device) || state.permission!=='granted' ||
        raw.device!==state.device)return;
    const device=state.device,type=session.accountType,profile=session.workspaceProfile;
    if(!['personal','business','legacy','staff'].includes(type))return;
    const call=(name,body={})=>rpc(name,body,{signal:AbortSignal.timeout(12000)});
    await mobileTransport.requireNativeBuild();
    if(!active())return;
    const identity=await call('account_context');
    if(!active() || identity?.user_id!==id || identity.account_type!==type)return;
    const grants=await call('app_access');
    if(!active() || !grants || grants.staff_mfa_required || (grants.staff_role??null)!==(session.appAccess.staff_role??null) ||
        (kind==='admin' ? type!=='staff' || !grants.staff_role :
          !['updates','announcements'].includes(kind) && grants.customer!==true))return;
    const registration=await request('get',{device});
    const key=route==='subscription_changed'?'grants':route==='test'?'enabled':kind;
    if(!active() || registration?.registered!==true || registration.prefs?.enabled!==true ||
        registration.prefs[key]!==true)return;
    const tap={id:raw.id,kind,route,reference:ref,device};
    const unscoped=['updates','admin','announcements'].includes(kind);
    let space;
    if(!unscoped && kind==='invitations' && ref==='') {
      if(type==='personal' || profile)return;
    } else if(!unscoped) {
      if(!uuid(ref) || route==='business_access')return;
      const all=await api(q('workspaces?select=id,kind,owner_id,suspended&order=id'),{signal:AbortSignal.timeout(12000)});
      if(!active() || !Array.isArray(all))return;
      const rows=profile==='business'?all.filter(w=>w.kind==='Business'):
        profile==='personal'?all.filter(w=>['Personal','Family'].includes(w.kind)):all;
      const matches=rows.filter(w=>w.id===ref);
      if(matches.length!==1)return;
      space=matches[0];
      if(space.suspended!==false || !uuid(space.owner_id) || !['Personal','Family','Business'].includes(space.kind))return;
      const owns=space.owner_id===id, business=space.kind==='Business';
      if((profile||type)==='business' && (!business || rows.some(w=>w.kind!=='Business') ||
          rows.length>1 && rows.some(w=>w.owner_id!==id)))return;
      if((profile||type)==='personal' && business || space.kind==='Personal' && !owns ||
          route==='business_notice' && !business || route==='bill_due' && business ||
          route==='invitation' && (space.kind!=='Family' || !owns))return;
      const billing=kind==='subscription' || kind==='payments' && route!=='business_notice';
      if(billing && !owns)return;
      const role=await call('member_role',{w:ref});
      if(!active() || (owns ? role!=='Owner' && !(role==='Viewer' && billing)
        : !['Reviewer','Member','Viewer'].includes(role)))return;
    }
    const fresh=await phone.status({userId:id});
    if(!active() || !fresh?.enabled || fresh.permission!=='granted' || fresh.device!==device)return;
    return {tap,space};
  }
  async function navigate(id,tap,space) {
    const {kind,route,reference}=tap;
    const ref=uuid(reference)?reference:'';
    if(session.accountType==='business') {
      if(kind==='invitations')return location.assign('/app.html?business=join');
      if(!data && kind==='payments' && route!=='business_notice')return location.assign('/app.html?business=orders');
    }
    if (kind==='updates' && route==='test') {
      if (checkTest) checkTest();
      else notify('Test notification opened on this phone.');
      return;
    }
    if (route!=='business_notice' && window.androidInbox?.open && (kind==='announcements' || kind==='payments' && session.appAccess.customer)) {
      // Refresh the workspace after the user closes the payment detail.
      // Never replace their inbox or an open draft when a notification arrives.
      if (kind==='payments') window.liveWorkspace?.paymentChanged?.();
      return window.androidInbox.open(tap);
    }
    if (kind==='updates') { void window.androidUpdates?.check(); return; }
    if (kind==='announcements') return;
    const staff=kind==='admin';
    if (staff ? !session.appAccess.staff_role : !session.appAccess.customer) return;
    if (staff!==staffDocument) {
      sessionStorage.setItem(crossPage,JSON.stringify({userId:id,...tap}));
      location.assign(staff?'/admin.html':'/workspace');
      return;
    }
    if (staff) {
      const tabs={staff_review:'Finance',staff_instructions:'Finance',staff_ticket:'Support',
        staff_enquiry:'Enquiries',staff_deletion:'Enquiries',staff_signup:'Users',staff_digest:'Finance',
        staff_config:'Settings',staff_mail:'Settings'};
      if (!Object.hasOwn(tabs,route) || !permittedStaffTabs(adminData.role).includes(tabs[route])) return;
      if (['staff_config','staff_mail','staff_digest'].includes(route)) {
        root.querySelector('[data-staff-bell]')?.click();
        return;
      }
      const records={staff_review:'invoice',staff_instructions:'instructions',staff_ticket:'ticket',staff_enquiry:'enquiry',staff_deletion:'deletion'};
      staffOpenAlert(ref && Object.hasOwn(records,route)
        ? staffAlertHref({kind:records[route],source:ref}) : staffHref(tabs[route]));
      return;
    }
    // Always resolve the signed-in account's live workspace. A notification
    // reference is never accepted as an arbitrary page or financial command.
    if (route==='invitation' && ref) return switchToWorkspaceScreen(ref,'Family & Members',{refresh:true});
    if (route==='business_notice' || route==='business_access' || route==='invitation') {
      const company=route==='business_notice';
      const target=company?space:data?.spaces?.find(w=>w.kind==='Personal' && w.owner_id===id);
      if (!target) return notify('This workspace is no longer available.');
      await switchToWorkspaceScreen(target.id,company?'Overview':'Dashboard',{refresh:true});
      if (!current(id) || data?.w?.id!==target.id || blocked()) return;
      await openWorkspaceNotifications(company?target.id:'private');
      return;
    }
    const w=space;
    if (!w) return notify('This workspace is no longer available.');
    if (route==='support_reply') return switchToWorkspaceScreen(ref,'Support',{refresh:true});
    if (route==='bill_due') return switchToWorkspaceScreen(ref,w.kind==='Business'?'Bills & Recurring':'Payments',{refresh:true});
    if (['payment_submitted','payment_approved','payment_declined','expiring','expired','subscription_changed'].includes(route))
      return switchToWorkspaceScreen(ref,w.kind==='Business'?'Subscription & Billing':'Subscription',{refresh:true});
  }
  function blocked() {
    // A hidden staff bell also refreshes its unread count during sign-in.
    // Its background read must not suppress the first permission prompt.
    return !unlocked() || document.querySelector('dialog[open],[data-staff-code-gate],main[aria-busy="true"]') ||
      window.unsavedWork?.hasPending() || document.activeElement?.matches('input,select,textarea,[contenteditable="true"]');
  }
  async function tap(id) {
    if (!current(id) || tapBusy || !unlocked()) return;
    const snapshot=epoch,turn=generation,profile=session.workspaceProfile;
    const active=()=>snapshot===epoch && turn===generation && current(id) && profile===session.workspaceProfile && unlocked();
    tapBusy=true;
    try {
      if (!pendingTap) {
        const stored=sessionStorage.getItem(crossPage);
        sessionStorage.removeItem(crossPage);
        if (stored) {
          const parsed=JSON.parse(stored);
          if (parsed.userId===id) pendingTap=parsed;
        }
      }
      if (!pendingTap) {
        // The production bridge returns only id, kind, route and reference.
        // Snapshot the binding now, including when a draft delays navigation.
        const before=await phone.status({userId:id});
        if(!active() || !before?.enabled || !uuid(before.device) || before.permission!=='granted')return;
        const raw=await phone.takeTap({userId:id});
        if(!active() || !raw?.route || raw.device!=null && raw.device!==before.device)return;
        pendingTap={id:raw.id,device:before.device,kind:raw.kind,route:raw.route,reference:raw.reference};
      }
      if (!active())return;
      const test=pendingTap.kind==='updates' && pendingTap.route==='test' && checkTest;
      if (blocked() && !test) return;
      const next=pendingTap;
      pendingTap=null;
      const verified=await authorize(id,next,active);
      if(!verified || !active())return;
      if(blocked() && !(test && checkTest)) {pendingTap=verified.tap;return;}
      previousTap=verified.tap.id;
      await navigate(id,verified.tap,verified.space);
    } catch { if (active()) notify('Could not open this alert. Please refresh.'); }
    finally {
      tapBusy=false;
      if (pendingTap && active()) {
        clearTimeout(timer);
        timer=setTimeout(()=>void tap(id),1000);
      }
    }
  }
  function sync(id,initial=false) {
    if (syncing || !current(id) || !unlocked() || opening || busy || panel.open) return;
    const turn=generation;
    syncing=refreshBinding(id,initial,turn).finally(()=>{ if (generation===turn) syncing=null; });
  }
  async function refreshBinding(id,initial,turn) {
    const active=()=>turn===generation && current(id) && unlocked();
    let restoring=false;
    try {
      await cleanup;
      if (!active()) return;
      let state=await phone.status({userId:id});
      if (!active()) return;
      if (state.bound && !state.enabled) {
        // An interrupted upgrade or earlier login may have left a different
        // binding behind. Never adopt that installation's consent or taps.
        await mutate('disable',{},active);
        if (!active()) return;
        state=await phone.status({userId:id});
        if(state.bound && !state.enabled)return;
      }
      if (!active()) return;
      if (state.enabled && state.permission!=='granted') return await remove(session.access_token,undefined,active);
      if (!state.enabled && !valid(state.saved)) {
        if (initial && !state.asked && !blocked() && !opening && !busy) render(id,null,true,state.permission==='denied');
        return;
      }
      if (state.permission!=='granted' || !navigator.onLine || !initial && Date.now()-lastSync<30000) return;
      await mobileTransport.requireNativeBuild();
      if (!active()) return;
      const binding=await mutate('enable',{userId:id},active);
      if (!active()) return;
      restoring=!state.enabled;
      const result=restoring?await request('save',binding,state.saved):await request('sync',binding);
      if (!active()) return;
      if (!result?.registered || !valid(result.prefs)) {
        await remove(session.access_token,restoring?undefined:id,active);
        if (!active()) return;
        notify('Open Push notifications in the menu to reconnect this phone.');
        return;
      }
      // Upgrade an existing approved installation from its server choices.
      if (!valid(state.saved) || Object.keys(defaults).some(k=>state.saved[k]!==result.prefs[k])) {
        await mutate('remember',{userId:id,device:binding.device,prefs:result.prefs},active);
      }
      if (active()) lastSync=Date.now();
    } catch {
      if (restoring && active()) await remove(session.access_token,undefined,active).catch(()=>{});
      // Retry on return or reconnect, never block sign-in.
    }
  }
  function ready() {
    if (!session?.user?.id || owner===session.user.id || detached===session.user.id || leaving ||
        document.hidden || window.phoneLock?.blocked?.()!==false) return;
    paused=false;
    owner=session.user.id;
    if (!current(owner)) { owner=null;return; }
    void tap(owner);
    void sync(owner,true);
  }
  function resume() {
    if(document.hidden || window.phoneLock?.blocked?.()!==false)return;
    paused=false;
    if(!owner)return ready();
    void tap(owner);
    void sync(owner);
    checkTest?.();
  }
  document.addEventListener('click',event=>{
    if(event.target.closest?.('[data-phone-push]')) void open(owner);
  });
  window.addEventListener('online',()=>{if(!paused)resume();});
  document.addEventListener('visibilitychange',()=>{
    if (document.hidden) pause();
    else if(!paused)void tap(owner);
  });
  void phone.addListener('pushTap',()=>void tap(owner));
  void phone.addListener('pushTestShown',()=>{if(unlocked())void confirmTest?.();});
  void phone.addListener('pushToken',()=>{if (!busy) void sync(owner,true);});
  return Object.freeze({ready,pause,resume,back,unlink,settled:()=>cleanup,link});
})();

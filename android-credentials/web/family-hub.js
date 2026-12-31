'use strict';

function familyButton(label, action, {id='', tone='', disabled=false}={}) {
  return '<button type="button" class="fh-button '+tone+'" data-family-action="'+action+'" data-id="'+safe(id)+'"'+(disabled?' disabled':'')+'>'+safe(label)+'</button>';
}
function familyDate(value) {
  if (!value) return 'Unavailable';
  const date=new Date(value);
  return Number.isFinite(+date) ? date.toLocaleDateString(undefined,{day:'numeric',month:'short',year:'numeric'}) : 'Unavailable';
}
function familyNotice(title,description,action='') {
  return '<aside class="fh-notice"><div><strong>'+safe(title)+'</strong><p>'+safe(description)+'</p></div>'+action+'</aside>';
}
function familyOwnerSummary(w,h) {
  const stats=[['Active members',h.active],['Paid places',h.paid],['Available',h.available],['Payments',h.payments],['Pending invites',h.pending]];
  const seatLabel=h.pending_seats?'Payment awaiting review':h.paid>=100?'Place limit reached':'Buy more places';
  return '<section class="fh-summary"><div class="fh-overview"><div><p class="fh-eyebrow">Selected family</p><h2>'+displayText(w.name)+'</h2><p>'+safe(h.active+h.pending)+' of '+safe(h.paid)+' places reserved · '+safe(h.owned)+' of '+safe(h.limit)+' family workspaces used</p><dl class="fh-dates"><div><dt>Subscription started</dt><dd>'+safe(familyDate(h.started))+'</dd></div><div><dt>Paid through</dt><dd>'+safe(familyDate(h.paid_through))+'</dd></div></dl></div>'+
    '<dl class="fh-metrics">'+stats.map(([label,count])=>'<div><dt>'+label+'</dt><dd>'+safe(count)+'</dd></div>').join('')+'</dl></div>'+
    '<div><div class="fh-actions fh-owner-actions">'+familyButton(seatLabel,'seats',{tone:'fh-green',disabled:!h.editable||h.pending_seats||h.paid>=100})+
    familyButton('Edit family name','rename',{disabled:!h.editable})+familyButton('Delete family','delete',{tone:'fh-danger',disabled:!h.editable})+
    '</div><p class="fh-small">Review ownership and financial records before scheduling deletion. You can cancel for 15 days.</p></div></section>';
}
function familyCreatePanel(w,h) {
  if (!h.can_create) {
    if (h.pending_new) return familyNotice('Family payment under review.',
      'Your family becomes available once the payment is approved.',familyButton('Payment review history','new-family'));
    if (h.family_offer!=='available') return familyNotice('Family subscriptions',
      h.family_offer==='coming_soon'?'Coming soon':'New Family subscriptions are unavailable.');
    return familyNotice(h.subscribed?'Family limit reached.':'Active subscription required.',
      h.subscribed ? 'You own '+h.owned+' of '+h.limit+' allowed families. An approved purchase creates a separate family.' :
      'Purchase a Family subscription. Your family becomes available once the payment is approved.',
      familyButton(h.owned?'Purchase another Family subscription':'Purchase Family subscription','new-family'));
  }
  const options=[...currencies].map(([code,entry])=>'<option value="'+safe(code)+'"'+(code===w.currency?' selected':'')+'>'+safe(code+' · '+entry.name)+'</option>').join('');
  return '<section class="fh-panel"><p class="fh-eyebrow">New family</p><h2>Create another family</h2><p>Your admin controls how many families your account may own.</p>'+
    form('family-create','<label>Family name<input name="name" required maxlength="100" placeholder="The Rivera family"></label><div class="fh-fields"><label>Monthly expected payments<input name="expected" type="number" min="0" max="99999999999999.99" step="0.01" required placeholder="2500"></label><label>Currency<select name="currency">'+options+'</select></label></div>','Create family')+'</section>';
}
function familyRosterRow(person, h) {
  const active=person.status==='Active';
  // Never display a former contact from an earlier cached roster response.
  const raw=String(person.name||'').trim();
  const name=active?raw:(!raw || raw.includes('@') || raw.replace(/\D/g,'').length>=7 || /^[\d\s+().-]+$/.test(raw)?'Former member':raw);
  const initials=name.split(/\s+/u).slice(0,2).map(part=>Array.from(part)[0]).join('').toLocaleUpperCase();
  const colour=active && /^#[a-f\d]{6}$/i.test(person.colour)?person.colour:'#245598';
  const actions=h.editable && active && person.role!=='Owner' ? familyButton('Remove from family','remove',{id:person.id}) : '';
  const detail=active?person.role+' · '+(person.email||'No email')+' · '+(person.phone||'No phone'):person.role;
  return '<article class="fh-record"><div class="fh-person"><span class="fh-avatar" style="background-color:'+colour+'" aria-hidden="true">'+safe(initials)+'</span><div><strong>'+displayText(name)+'</strong><p>'+displayText(detail)+'</p></div></div>'+
    '<div class="fh-tags"><span class="fh-chip '+(active?'fh-active':'')+'">'+safe(person.status)+'</span><span class="fh-chip">'+safe(person.assigned)+' assigned</span></div>'+
    (actions?'<div class="fh-row-actions">'+actions+'</div>':'')+'</article>';
}
function familyInviteRow(invite) {
  let actions='';
  if (invite.status==='Pending' && invite.incoming) {
    actions=familyButton('Accept','accept',{id:invite.id,tone:'fh-green',disabled:invite.can_accept===false})+
      familyButton('Reject','reject',{id:invite.id});
  } else if (invite.status==='Pending' && invite.can_cancel) {
    actions=familyButton('Cancel invitation','cancel-invite',{id:invite.id});
  }
  const detail=(invite.incoming?'You were invited':'Invited '+invite.email)+' · '+invite.role+' · '+familyDate(invite.created_at);
  const visibility=invite.incoming && invite.status==='Pending' && invite.kind!=='Business'
    ? '<p>If you join, Family members can see your name, email and phone number if provided.</p>':'';
  return '<article class="fh-record"><div><strong>'+displayText(invite.workspace_name)+'</strong><p>'+displayText(detail)+'</p>'+visibility+'</div>'+
    '<div class="fh-tags"><span class="fh-chip '+(invite.status==='Pending'?'fh-pending':'')+'">'+safe(invite.status)+'</span></div>'+
    (actions?'<div class="fh-row-actions">'+actions+'</div>':'')+'</article>';
}
function familyEmpty(title, detail) {
  return '<div class="fh-empty"><strong>'+title+'</strong><p>'+detail+'</p></div>';
}
function pendingFamilyNotice() {
  return familyNotice('You have a Family invitation',
    'Open the invitation to see the family name and respond.',
    '<a class="btn" href="/sign-in/?next=invitations">Review invitation</a>');
}
function familyNeedsVerification(rows) {
  return rows.some(row=>row.verification_required===true);
}
function pendingForCurrentSession() {
  return matchesFamilySession(familyNoticeCache) && familyNeedsVerification(familyNoticeCache.rows);
}
function familyInvitationList(h) {
  return h.invitations.map(familyInviteRow).join('') ||
    (pendingForCurrentSession()?'':familyEmpty('No family invitations','Invites you send or receive will appear here.'));
}
function syncFamilyInvitations(rows) {
  // The hub can be reused across page changes. Only replace pending incoming
  // Family rows. The bell also carries Business notices and private prompts.
  const scope=typeof data==='undefined'?null:data;
  const h=scope?.familyHub;
  if (!h || scope.userId!==session?.user?.id) return;
  const incoming=rows.filter(i=>i.incoming && i.status==='Pending' && i.kind!=='Business');
  const keep=h.invitations.filter(i=>!i.incoming || i.status!=='Pending');
  h.invitations=[...incoming,...keep].sort((a,b)=>String(b.created_at||'').localeCompare(String(a.created_at||'')));
  const list=document.querySelector('[data-family-invitations]');
  if (list) {
    const next=familyInvitationList(h);
    if (next!==list.innerHTML) list.innerHTML=next;
  }
}
function familyInvitationPanel(h) {
  return '<section class="fh-panel"><p class="fh-eyebrow">Invitations</p><h2>Join requests and invites</h2><p>Track invitations sent and received.</p>'+
    '<div class="fh-list" data-family-invitations>'+
    familyInvitationList(h)+'</div></section>';
}
// Use only the current customer's accessible workspaces. Invitation history can
// outlive a membership and the role in the current workspace is Personal.
function personalFamilies(scope) {
  if (scope.w.kind!=='Personal' || !scope.userId || scope.userId!==session?.user?.id) return [];
  return (scope.spaces||[]).filter(space=>space.kind==='Family' && space.id)
    .sort((a,b)=>workspaceLabel(a).localeCompare(workspaceLabel(b)));
}
function familyWorkspaceRow(space,userId) {
  const name=workspaceLabel(space);
  const relationship=space.owner_id===userId?'You’re the owner':'You’re a member';
  const status=workspaceAccessLabel(space);
  return '<article class="fh-record fh-workspace"><div class="fh-person">'+
    '<span class="fh-avatar" aria-hidden="true">'+safe(accountInitials(name))+'</span>'+
    '<div><strong dir="auto">'+displayText(name)+'</strong><p>'+relationship+
    (status==='Active'?'':' · '+safe(status)+' · Read only')+'</p></div></div>'+
    '<a class="fh-button fh-green" data-open-family="'+safe(space.id)+'" href="'+safe(workspaceUrl('Dashboard',space.id))+
    '" aria-label="Open workspace for '+safe(name)+'">Open workspace</a></article>';
}
function personalFamilyPage(scope,families,prompt) {
  const h=scope.familyHub;
  const create=!h.owned && !h.pending_new && !h.can_create && h.family_offer==='available'
    ? familyNotice('Start your own family workspace','A Family subscription lets you create a separate workspace and invite others.',
      familyButton('Purchase Family subscription','new-family'))
    : familyCreatePanel(scope.w,h);
  return '<div class="family-hub"><header class="fh-heading"><div><h1>Family &amp; Members</h1>'+
    '<p>Open a family workspace to see its shared budget and members.</p></div></header>'+
    '<section class="fh-panel" data-family-workspaces><h2>Your family workspaces</h2><div class="fh-list">'+
    families.map(space=>familyWorkspaceRow(space,scope.userId)).join('')+'</div></section>'+
    prompt+familyInvitationPanel(h)+create+'</div>';
}
function familyHubScreen(scope) {
  const w=scope.w,h=scope.familyHub;
  if (!h) return '<section class="fh-panel"><h1>Family &amp; Members</h1><p role="status">Loading family details…</p></section>';
  let availability='';
  if (!h.editable) {
    availability=h.owned ? familyNotice('Member management is locked.',w.kind==='Personal'?'Select an active Family you own to invite or remove members.':'Select an active Family you own to manage its members.') :
      familyNotice('Only a family owner can manage members.','You can respond to invitations sent to your account.');
  } else if (!h.available) {
    availability=familyNotice('All '+h.paid+' paid places are in use.','Buy additional places or cancel a pending invitation to free a place.');
  }
  if (h.pending_cleanup) void drainFamilyReceipts().catch(()=>{});
  const pending=pendingForCurrentSession();
  const families=personalFamilies(scope);
  const prompt=h.mailbox_verified===false?'<div data-family-pending role="status"'+(pending?'>'+pendingFamilyNotice():' hidden>')+'</div>':'';
  if (families.length) return personalFamilyPage(scope,families,prompt);
  return '<div class="family-hub"><header class="fh-heading"><div><p class="fh-eyebrow">Family workspace</p><h1>Family &amp; Members</h1><p>Manage the selected family, its people, and invitations.</p></div>'+
    familyButton('Invite member','invite',{tone:'fh-green',disabled:!h.editable||!h.available})+'</header>'+
    prompt+
    (h.owner?familyOwnerSummary(w,h):'')+familyCreatePanel(w,h)+availability+
    '<div class="fh-ledgers"><section class="fh-panel"><p class="fh-eyebrow">Roster</p><h2>Family members</h2><p>Current members can see one another’s email and phone number when provided. Former members appear without contact details.</p><div class="fh-list">'+
    (h.people.map(p=>familyRosterRow(p,h)).join('')||familyEmpty('No family members yet','Invite registered users and they will appear here after accepting.'))+
    '</div></section>'+familyInvitationPanel(h)+'</div></div>';
}

let familyNoticeCache, familyNoticeRequest, familyNoticeVersion=0;
function matchesFamilySession(entry) {
  return Boolean(entry && entry.user===session?.user?.id && entry.token===session?.access_token);
}
function restoreFamilyCount() {
  if (matchesFamilySession(familyNoticeCache)) applyFamilyCount(familyNoticeCache.rows.length);
}
function applyFamilyCount(count) {
  if (typeof data!=='undefined' && data?.w?.kind==='Business')return;
  if (typeof data!=='undefined' && data?.w && data.userId===session?.user?.id) {
    data.invitationCount=count;
    count+=data.noticeCount||0;
  }
  for (const node of document.querySelectorAll('[data-notification-count]')) {
    node.textContent=String(count);
    node.hidden=!count;
    node.closest?.('[data-workspace-bell]')?.setAttribute('aria-label',count?'Notifications ('+count+')':'Notifications');
  }
  const prompt=document.querySelector?.('[data-family-pending]');
  if (prompt) {
    const show=pendingForCurrentSession();
    if (Boolean(show)===prompt.hidden) {
      prompt.innerHTML=show?pendingFamilyNotice():'';
      prompt.hidden=!show;
    }
  }
  document.dispatchEvent(new CustomEvent('family-notifications-updated',{detail:{count}}));
}
async function refreshFamilyNotifications(force=false,retry=true) {
  const user=session?.user?.id;
  const token=session?.access_token;
  if (!user) {familyNoticeCache=null;applyFamilyCount(0);return [];}
  if (force) familyNoticeVersion++;
  const version=familyNoticeVersion;
  if (matchesFamilySession(familyNoticeRequest) && familyNoticeRequest.version===version) return familyNoticeRequest.promise;
  // Focus, visibility and navigation can all fire together. Share one read
  // without scheduling another call when this short window expires.
  if (!force && matchesFamilySession(familyNoticeCache) && Date.now()-familyNoticeCache.checked<3000) {
    restoreFamilyCount();
    return familyNoticeCache.rows;
  }
  const promise=rpc('family_notifications',{}).then(rows=>{
    if (user!==session?.user?.id || version!==familyNoticeVersion) return [];
    if (token!==session?.access_token) return retry?refreshFamilyNotifications(false,false):[];
    if(session.workspaceProfile==='personal')rows=rows.filter(row=>row.kind!=='Business');
    familyNoticeCache={user,token,rows,checked:Date.now()};
    applyFamilyCount(rows.length);
    syncFamilyInvitations(rows);
    const panel=document.querySelector?.('dialog[open] .fh-notifications');
    if (panel) {
      const next=familyNotificationContent(rows);
      if (panel.innerHTML!==next) panel.innerHTML=next;
      updatePrivateInboxEmpty();
    }
    return rows;
  }).finally(()=>{if (familyNoticeRequest?.promise===promise) familyNoticeRequest=null;});
  familyNoticeRequest={user,token,promise,version};
  return promise;
}
// No background polling. These events and completed visits share the same read.
function checkFamilyNotices() {
  if ((typeof data!=='undefined' && data?.w?.kind==='Business') || document.hidden || navigator.onLine===false || !session?.user?.id ||
      !document.querySelector('[data-workspace-bell]')) return;
  void refreshFamilyNotifications().catch(()=>{});
}
if (typeof window!=='undefined') {
  document.addEventListener('visibilitychange',checkFamilyNotices);
  window.addEventListener?.('focus',checkFamilyNotices);
  window.addEventListener?.('online',checkFamilyNotices);
  window.addEventListener?.('pageshow',event=>{if(event.persisted)checkFamilyNotices();});
}
function familyNotificationContent(rows) {
  // The server returns only invitations this session may see. A protected
  // Family invitation may arrive as a marker with no names or actions.
  if (familyNeedsVerification(rows)) return '<article class="fh-record"><strong>You have a Family invitation</strong>'+
    '<button type="button" data-review-family class="fh-button">View in Family &amp; Members</button></article>';
  return rows.map(familyInviteRow).join('');
}
function updatePrivateInboxEmpty() {
  const empty=dlg.querySelector?.('[data-inbox-empty]');
  if(empty)empty.hidden=Boolean(dlg.querySelector('.fh-notifications > *, [data-inbox-history] > *'));
}
async function openFamilyNotifications(retry=true) {
  try {
    const scope=typeof data==='undefined'?null:data;
    if (scope?.w?.kind==='Business')return;
    const user=session?.user?.id, token=session?.access_token;
    const rows=await refreshFamilyNotifications(!matchesFamilySession(familyNoticeRequest));
    if (!user || user!==session?.user?.id || (scope && scope!==data)) return;
    if (token!==session?.access_token) return retry?openFamilyNotifications(false):undefined;
    if (dlg.open || document.querySelector?.('#policy-dialog[open]')) return;
    modal('Notifications','<section class="fh-list fh-notifications">'+familyNotificationContent(rows)+'</section>'+
      '<section data-inbox-history><p role="status">Loading notifications…</p></section>'+
      '<div data-inbox-empty role="status" hidden><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round">'+
      '<path d="M4 17h16c-2-2-2-4-2-7a6 6 0 0 0-12 0c0 3 0 5-2 7Zm6 3a2 2 0 0 0 4 0"/></svg>No notifications</div>');
    const panel=dlg.querySelector?.('[data-inbox-history]');
    if (scope?.workspaceProfile==='personal' && panel) {
      panel.replaceChildren();
      updatePrivateInboxEmpty();
      return;
    }
    if (scope?.w && panel) {
      const current=()=>scope===data && user===session?.user?.id && panel.isConnected && dlg.open;
      async function loadHistory(){
        if(!current())return;
        try {
          await ensureWorkspaceFeature('business-notices');
          if(current())await businessNotices.privateAccess(scope,panel,updatePrivateInboxEmpty);
        } catch {
          if(!current())return;
          panel.innerHTML='<p role="alert">Some notifications couldn’t load.</p><button type="button">Retry</button>';
          panel.querySelector('button').onclick=loadHistory;
        }
      }
      await loadHistory();
    }
  } catch(error) {notify(error.message||'Notifications could not be loaded.');}
}

let familyCleanupTask;
function drainFamilyReceipts() {
  const user=session?.user?.id;
  if (!user) return Promise.resolve();
  if (familyCleanupTask?.user===user) return familyCleanupTask.promise;
  const finish=globalThis.unsavedWork?.begin();
  const promise=(async()=>{
    let previous='';
    while (user===session?.user?.id) {
      const paths=await rpc('family_cleanup_paths',{});
      if (!paths.length) break;
      if (paths[0]===previous) throw Error('Receipt cleanup is pending.');
      previous=paths[0];
      await api('/storage/v1/object/payment-proofs',{method:'DELETE',body:{prefixes:paths}});
    }
  })().finally(()=>{finish?.();if(familyCleanupTask?.promise===promise)familyCleanupTask=null;});
  familyCleanupTask={user,promise};
  return promise;
}
function familyDialog(title, subtitle, content, focus) {
  if (dlg.open) dlg.close();
  modal(displayText(title),'<div class="fh-dialog">'+(subtitle?'<p>'+safe(subtitle)+'</p>':'')+content+'</div>');
  if (focus) dlg.querySelector(focus)?.focus();
}
function familyDialogForm(key,body,submit,cancel='Cancel',danger=false,context='') {
  return '<form data-form="family-'+key+'" '+context+'>'+body+'<p class="error" role="alert" hidden></p><div class="fh-actions"><button class="fh-button '+(danger?'fh-danger':'fh-green')+'" type="submit">'+safe(submit)+'</button><button class="fh-button" type="button" data-close>'+safe(cancel)+'</button></div></form>';
}
async function familyUpdated(message) {
  if (dlg.open) dlg.close();
  void refreshFamilyNotifications(true).catch(()=>{});
  await workspace();
  notify(message);
}
document.addEventListener('click',async event=>{
  if(event.target.closest('dialog[open] [data-review-family]')){
    if(!data?.w||data.w.kind==='Business'||data.userId!==session?.user?.id)return;
    await switchToWorkspaceScreen(data.w.id,'Family & Members',{userNavigation:true});
    return;
  }
  const button=event.target.closest('[data-family-action]');
  if (!button || button.disabled) return;
  const action=button.dataset.familyAction, id=button.dataset.id;
  const w=data?.w, h=data?.familyHub;
  if (!w) return;
  const selected='data-workspace="'+safe(w.id)+'"';
  if (action==='invite') {
    if (!h?.editable || !h.available) return;
    familyDialog('Invite a registered user','The invited person gets an email and can accept or reject the invitation from the notification bell.',
      familyDialogForm('invite','<div class="fh-fields"><label>Family<input value="'+safe(w.name)+'" readonly></label>'+
        select('Role','role',['Adult','Child','Teen','Other'])+'</div>'+field('Registered email','email','email','autocomplete="off" maxlength="254"'),'Send invitation','Cancel',false,selected),'[name=email]');
    const eyebrow=document.createElement('p');
    eyebrow.className='fh-eyebrow';eyebrow.textContent='Invite member';
    dlg.insertBefore(eyebrow,dlg.firstChild);
  } else if (action==='rename') {
    familyDialog('Family details','',familyDialogForm('rename',field('Family name','name','text','maxlength="100" value="'+safe(w.name)+'"'),'Save family name','Close',false,selected),'[name=name]');
  } else if (action==='delete') {
    await accountClosure.open();
  } else if (action==='remove' || action==='cancel-invite') {
    const removing=action==='remove';
    familyDialog(removing?'Remove this member?':'Cancel this invitation?',
      removing?'This person will lose access to this family. Their assigned payments and membership history will be kept.':'This invitation will close and its reserved place will become available.',
      familyDialogForm(action,'',removing?'Remove from family':'Cancel invitation','Keep '+(removing?'member':'invitation'),true,selected+' data-id="'+safe(id)+'"'),'[data-close]');
  } else {
    button.disabled=true;
    const finish=action==='accept' || action==='reject' ? globalThis.unsavedWork?.begin() : undefined;
    try {
      if (action==='seats' || action==='new-family') {
        await ensureWorkspaceFeature('workspace-billing');
        await openWorkspaceBilling(action,w.id);
      } else if (action==='accept' || action==='reject') {
        const row=h?.invitations.find(i=>i.id===id) || familyNoticeCache?.rows.find(i=>i.id===id);
        if (!row) throw Error('Reopen the invitation and try again.');
        if (action==='accept') {
          await rpc('accept_invite',{p_id:id});
          if (dlg.open) dlg.close();
          void refreshFamilyNotifications(true).catch(()=>{});
          await switchToWorkspaceScreen(row.workspace_id,row.kind==='Business'?'Overview':'Family & Members',{refresh:true});
          notify('Invitation accepted.');
        } else {
          await rpc('manage_invite',{p_id:id,p_status:'Declined'});
          await familyUpdated('Invitation rejected.');
        }
      }
    } catch(error) {notify(error.message||'Try again.');}
    finally {finish?.();button.disabled=false;}
  }
});
for (const action of ['invite','create','remove','rename','cancel-invite']) {
  pageForms.set('family-'+action,async (_type,v,f)=>{
    const id=f.dataset.workspace, subject=f.dataset.id;
    if (id && id!==data?.w.id) throw Error('Your selected workspace changed. Reopen the form.');
    if (action==='create' || action==='invite') {
      const payload=JSON.stringify(v);
      if (f.dataset.payload!==payload) {f.dataset.payload=payload;f.dataset.requestId=crypto.randomUUID();}
    }
    if (action==='invite') {
      await rpc('family_invite',{p_workspace:id,p_id:f.dataset.requestId,p_email:v.email,p_role:v.role});
      await familyUpdated('Invitation sent. You can check the response in Family & Members.');
    } else if (action==='create') {
      const created=await rpc('family_create',{p_id:f.dataset.requestId,p_name:v.name,p_expected:v.expected,p_currency:v.currency});
      await switchToWorkspaceScreen(created,'Family & Members',{refresh:true});
      notify('Family created.');
    } else if (action==='remove') {
      await rpc('remove_member',{p_workspace:id,p_member:subject});
      await familyUpdated('Member removed.');
    } else if (action==='rename') {
      await rpc('family_rename',{p_workspace:id,p_name:v.name});
      await familyUpdated('Family name saved.');
    } else if (action==='cancel-invite') {
      await rpc('manage_invite',{p_id:subject,p_status:'Cancelled'});
      await familyUpdated('Invitation cancelled.');
    }
  });
}

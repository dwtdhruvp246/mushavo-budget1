'use strict';

// Invoked in each isolated browser frame by business_daily_browser.cjs.
module.exports=async function notices({check,select,change,flush}) {
  const office=data.w;
  const created_at='2026-12-23T12:00:00Z';
  const book={income:[],payments:[],bills:[],budgets:[],requests:[{id:'req',status:'Pending',title:'Travel claim',
    record_type:'Employee claim',creator:'member',currency:'USD',amount:'100.00',created_at}]};
  const entry=(id,action,unread,tab,ref)=>({id,action,unread,created_at,tab,ref,title:'Fixture '+id,body:'<b>Private</b> '+'X'.repeat(90)});
  const items=[entry('claim',true,true,'Requests & Approvals','request/req'),entry('bill',true,false,'Bills & Recurring','due/item/2026-12-22'),
    entry('budget',false,true,'Budgets','budget/example')];
  const personal=[],invitations=[];
  let verificationRequests=0;
  const writes=[];
  const defaults={mode:'primary',bills:null,primary:null};
  const same=(actual,expected)=>actual&&Object.keys(actual).length===Object.keys(expected).length&&
    Object.keys(expected).every(key=>actual[key]===expected[key]);
  let prefs;
  let invitePush=false,offline=false,retire=false,countReads=0,opened=0;
  const forRole=(name,w=office)=>{
    const userId=name==='Owner'?office.owner_id:name.toLowerCase();
    prefs={email:true,push:false,digest:false,decisions:false,...(name==='Owner'?defaults:{})};
    session={user:{id:userId},access_token:'fictional-'+userId};
    data={userId,w,role:name,spaces:[w],businessBook:book};
    root.innerHTML='<div class="workspace-screen '+(w.kind==='Business'?'business-frame':'')+'">'+
      workspaceHeader(w)+'<main id="workspace-content"></main></div>';
  };
  const fits=()=>check(document.documentElement.scrollWidth<=innerWidth+1 && dlg.scrollWidth<=dlg.clientWidth+1,
    'Notification layout overflowed');
  const control=(action,id)=>select('dialog[open] [data-notices="'+action+'"]'+(id?'[data-id="'+id+'"]':''));
  const click=async(action,id)=>{
    const b=control(action,id);
    check(b,'Missing '+action+' '+(id||'')+' in '+dlg.textContent.slice(0,130));
    b.click();await flush();
  };
  const bell=()=>select('[data-workspace-bell]');
  const count=()=>select('[data-notification-count]');
  const submit=async(changes,expected,conflict=false)=>{
    const form=select('dialog[open] [data-form=biz-notices]'),before=writes.length;
    form.requestSubmit();await flush();
    check(writes.length===before+(changes?1:0),'Unexpected number of notification writes');
    if(changes){
      const patch=writes.at(-1);
      check(Object.keys(patch).length===2&&same(patch.changes,changes)&&same(patch.expected,expected),
        'Expected only edited choices and their matching original values for '+data.role);
    }
    check((dlg.open&&form.isConnected)===conflict,'Incorrect form state after notification save');
  };
  ensureWorkspaceFeature=async name=>check(['family-hub','business-notices'].includes(name),'Unexpected feature '+name);
  switchToWorkspaceScreen=async(id,tab,opts)=>{
    check(id===office.id && opts.refresh,'Missing fresh record check');
    opened++;
    workspaceVisit++;
    dlg.close();
    data={...data,businessBook:{...book}};
    select('#workspace-content').dataset.workspacePage=tab;
  };
  window.fetch=async(url,opts)=>{
    const name=String(url).split('/').pop(),p=JSON.parse(opts.body);
    if(name==='business_notice_count'){
      countReads++;
      return Response.json(p.p_workspace?2:personal.filter(r=>r.unread).length);
    }
    if(name==='invitation_mailbox_verified'){
      verificationRequests++;
      throw Error('The bell must not request mailbox verification');
    }
    if(name==='family_notifications')return Response.json(invitations);
    const company=name==='business_notifications';
    check(company||name==='business_access_notices','Unexpected notice endpoint '+name);
    if(offline)throw Error('Fixture offline');
    check(!company||p.p_workspace===office.id,'Wrong company');
    const rows=company?items:personal;
    if(retire&&p.p_read==='claim')items.shift();
    if(p.p_read)for(const r of rows)if(p.p_read==='all'||p.p_read===r.id)r.unread=false;
    if(p.p_preferences){
      const {changes,expected}=p.p_preferences;
      writes.push(p.p_preferences);
      check(company&&changes&&expected&&!p.p_read,'Unexpected preference command');
      if(Object.keys(expected).some(key=>expected[key]!==prefs[key]))
        return Response.json({code:'MB409',message:'Notification settings changed.'},{status:400});
      Object.assign(prefs,changes);
    }
    if('p_invite_push' in p){
      check(!company&&!p.p_read&&typeof p.p_invite_push==='boolean','Invitation settings mixed with a read or company write');
      invitePush=p.p_invite_push;
    }
    const response={items:rows,actions:rows.filter(r=>r.action).length,unread:rows.filter(r=>r.unread).length};
    return Response.json(company?{...response,preferences:prefs,reviewers:[{name:'Same',id:'alice-00000001'},{name:'Same',id:'alice-00000002'}]}:
      {...response,invite_push:invitePush});
  };
  forRole('Owner');
  checkWorkspaceBadge();checkWorkspaceBadge();await flush();
  check(countReads===1&&count().textContent==='2'&&!count().hidden,'Overlapping visits did not share one count');
  bell().click();await flush();
  check(dlg.open&&control('filter','action')?.textContent==='Needs action 2','Missing action total');
  check(control('filter','unread').textContent==='Unread 2' && !select('dialog article b'),'Unsafe message or unread count');
  fits();
  await click('filter','action');
  check(!control('open','budget')&&control('open','bill'),'Read bill dropped from tasks');
  await click('clear');
  check(count().hidden&&control('open','claim')&&control('open','bill'),'Marking read resolved tasks');
  await click('filter','unread');
  check(select('dialog .bn-empty'),'Unread should now be empty');
  await click('filter','updates');
  check(control('open','budget')&&!control('open','bill'),'Updates mixed with tasks');
  await click('settings');
  let form=select('dialog form'),f=form.elements;
  check(f.mode.value==='primary'&&!f.push.checked&&f.email.checked,'Initial delivery defaults');
  check(f.primary.options[1].text!==f.primary.options[2].text,'Duplicate reviewers indistinguishable');
  fits();
  change(f.mode,'all');change(f.primary,'alice-00000001');change(f.bills,'alice-00000002');change(f.push,true);change(f.digest,true);
  const route={mode:'all',primary:'alice-00000001',bills:'alice-00000002'};
  await submit({...route,push:true,digest:true},{...defaults,push:false,digest:false});
  await click('settings');
  f=select('dialog form').elements;
  check(f.mode.value==='all'&&f.push.checked&&f.digest.checked,'Saved preferences not shown');
  // Two devices edit different settings while the owner has the bell open.
  prefs.email=false;
  change(f.mode,'primary');
  const primary={...route,mode:'primary'};
  await submit(primary,route);
  check(!prefs.email,'Changing routing restored an email choice disabled elsewhere');
  await click('settings');
  f=select('dialog form').elements;
  check(!f.email.checked,'Latest email preference not shown');
  prefs.bills=null;
  change(f.push,false);
  await submit({push:false},{push:true});
  check(prefs.bills===null,'Changing push restored the old bill handler');
  await click('settings');
  await submit();
  await click('settings');
  await click('cancel');await click('filter','all');
  check(!opened,'Opening the list triggered navigation');
  await click('open','claim');
  check(opened===1&&select('dialog [data-biz=decision]')&&dlg.textContent.includes('Travel claim'),'Did not open the fresh claim');
  dlg.close();
  await openWorkspaceNotifications(office.id);
  retire=true;await click('open','claim');
  check(opened===1&&!control('open','claim'),'Obsolete task reopened');
  dlg.close();
  // Direct Company routing protects the whole routing group, even when
  // the other device modified a different selector within the group.
  await businessNotices.openPreferences(data,true);
  form=select('dialog form');f=form.elements;
  check(!f.push&&f.bills.value==='','Routing shortcut did not load current settings');
  const original={...primary,bills:null};
  change(f.mode,'all');
  prefs.primary=null;
  await submit({...original,mode:'all'},original,true);
  check(control('reload')&&f.mode.value==='all'&&prefs.mode==='primary'&&prefs.primary===null,
    'A stale routing save lost the draft or changed the stored values');
  fits();
  const priorConfirm=window.confirm;
  let prompts=0;
  try {
    window.confirm=()=>++prompts===2;
    await click('reload');
    check(prompts===1&&form.isConnected&&f.mode.value==='all','Declining reload discarded the draft');
    await click('reload');
    check(prompts===2&&!form.isConnected,'Accepting reload did not replace old routing');
  } finally {window.confirm=priorConfirm;}
  f=select('dialog[open] form').elements;
  check(f.mode.value==='primary'&&!f.primary.value&&!f.bills.value,'Reloaded routing was stale');
  prefs.email=true;
  change(f.mode,'all');
  await submit({...defaults,mode:'all'},defaults);
  check(!dlg.open&&prefs.email,'Routing retry overwrote the new personal choice');
  await businessNotices.openPreferences(data);
  f=select('dialog form').elements;
  check(!f.mode&&f.email.checked,'Personal shortcut did not load current settings');
  prefs.mode='primary';
  change(f.decisions,true);
  await submit({decisions:true},{decisions:false});
  check(!dlg.open&&prefs.mode==='primary','Personal shortcut overwrote newer routing');
  prefs.primary='unavailable';prefs.bills='unavailable';
  await openWorkspaceNotifications(office.id);await click('settings');
  f=select('dialog form').elements;
  for(const key of ['primary','bills']){
    check(f[key].value==='unavailable'&&f[key].selectedOptions[0].text.includes('Unavailable Reviewer'),
      'An unavailable Reviewer appeared to be the default');
  }
  fits();
  change(f.push,true);
  await submit({push:true},{push:false});
  check(prefs.primary==='unavailable'&&prefs.bills==='unavailable','Push cleared an unavailable Reviewer');
  await click('settings');
  f=select('dialog form').elements;
  change(f.primary,'');change(f.bills,'');
  await submit(defaults,{...defaults,primary:'unavailable',bills:'unavailable'});
  dlg.close();
  for(const role of ['Reviewer','Member','Viewer']) {
    forRole(role);await openWorkspaceNotifications(office.id);await click('settings');
    form=select('dialog form');f=form.elements;
    check(!f.mode&&!f.primary&&!f.bills,'Owner routing exposed to '+role);
    check(!!f.digest===(role==='Reviewer')&&!!f.decisions===(role!=='Viewer'),'Wrong preferences for '+role);
    const key=role==='Reviewer'?'digest':role==='Member'?'decisions':'push';
    change(f[key],true);
    await submit({[key]:true},{[key]:false});
    await click('settings');
    check(select('dialog form').elements[key].checked,'Choice was not saved for '+role);
    dlg.close();
  }
  offline=true;await openWorkspaceNotifications(office.id);
  check(control('refresh')?.textContent==='Try again'&&!control('open','bill'),'Offline reload displayed stale data');
  offline=false;await click('refresh');
  check(control('open','bill'),'Retry failed');dlg.close();
  const home={kind:'Personal',owner_id:office.owner_id,id:'private-fixture'};
  const privateBell=empty=>{
    check(dlg.open&&!verificationRequests&&!control('invite')&&!select('dialog[open] [data-invitation-settings]'),
      'The bell requested verification or exposed invitation preferences');
    check(!/verify (your )?email|check for invitations|business access|use android push|use email|business invitations arrive/i.test(dlg.textContent),
      'The bell displayed invitation settings or an unrelated panel');
    const status=select('dialog[open] [data-inbox-empty]');
    check(Boolean(status?.getClientRects().length)===empty&&(!empty||status.textContent.includes('No notifications')),
      'The empty message must reflect both invitations and private access notices');
    fits();
  };
  forRole('Owner',home);
  await openWorkspaceNotifications(office.id);check(!dlg.open,'Company notification opened in Personal');
  await openWorkspaceNotifications('private');await flush();
  privateBell(true);
  check(count().hidden,'An empty bell showed an unread count');
  dlg.close();
  personal.push(entry('removed',false,true,'',''));
  await openWorkspaceNotifications('private');await flush();
  privateBell(false);
  check(count().textContent==='1'&&control('read','removed'),'Missing private access notice without invitations');
  dlg.close();
  invitations.push({id:'pending',kind:'Business',incoming:true,status:'Pending',role:'Member',created_at,workspace_name:'Invitation'});
  await openWorkspaceNotifications('private');await flush();
  privateBell(false);
  check(count().textContent==='2'&&select('[data-family-action=accept]')&&control('read','removed'),'Invitation and private access counts');
  check(!select('dialog[open] article a')&&!control('open','removed'),'Removed user retained a link');
  await click('read','removed');
  privateBell(false);
  check(count().textContent==='1'&&select('[data-family-action=accept]'),'Private read affected a pending invitation');
  dlg.close();
  forRole('Owner',{...home,kind:'Family',id:'family-fixture'});
  await openWorkspaceNotifications('private');await flush();
  privateBell(false);
  check(count().textContent==='1'&&select('[data-family-action=reject]'),'Family bell lost an invitation');
  dlg.close();

  forRole('Owner',home);
  await businessNotices.invitationSettings(data);await flush();
  check(control('invite')?.textContent.includes('Use Android push')&&!select('dialog[open] article'),
    'Personal invitation settings missing or showing private messages');
  fits();
  await click('invite');
  check(invitePush&&control('invite').textContent.includes('Use email'),'Invitation push opt-in');
  await click('invite');
  check(!invitePush&&control('invite').textContent.includes('Use Android push'),'Invitation email opt-in');
  dlg.close();
};

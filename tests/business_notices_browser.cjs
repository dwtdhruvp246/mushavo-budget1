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
  const personal=[entry('removed',false,true,'','')];
  const writes=[];
  let prefs={mode:'primary',bills:null,primary:null,email:true,push:false,digest:false,decisions:false};
  let invitePush=false,offline=false,retire=false,countReads=0,opened=0;
  const forRole=(name,w=office)=>{
    const userId=name==='Owner'?office.owner_id:name.toLowerCase();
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
    if(name==='business_notice_count'){countReads++;return Response.json(2);}
    if(name==='invitation_mailbox_verified')return Response.json(true);
    if(name==='family_notifications')return Response.json([{id:'pending',kind:'Business',incoming:true,status:'Pending',role:'Member',created_at,workspace_name:'Invitation'}]);
    const company=name==='business_notifications';
    check(company||name==='business_access_notices','Unexpected notice endpoint '+name);
    if(offline)throw Error('Fixture offline');
    check(!company||p.p_workspace===office.id,'Wrong company');
    const rows=company?items:personal;
    if(retire&&p.p_read==='claim')items.shift();
    if(p.p_read)for(const r of rows)if(p.p_read==='all'||p.p_read===r.id)r.unread=false;
    if(p.p_preferences){writes.push(p.p_preferences);prefs={...prefs,...p.p_preferences};}
    if('p_invite_push' in p)invitePush=p.p_invite_push;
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
  form.requestSubmit();await flush();
  check(writes.length===1&&writes[0].mode==='all'&&writes[0].bills==='alice-00000002'&&writes[0].push&&writes[0].digest,
    'Owner routing or opt-in did not save');
  await click('settings');
  check(select('dialog [name=mode]').value==='all','Saved routing not shown');
  await click('cancel');await click('filter','all');
  check(!opened,'Opening the list triggered navigation');
  await click('open','claim');
  check(opened===1&&select('dialog [data-biz=decision]')&&dlg.textContent.includes('Travel claim'),'Did not open the fresh claim');
  dlg.close();
  await openWorkspaceNotifications(office.id);
  retire=true;await click('open','claim');
  check(opened===1&&!control('open','claim'),'Obsolete task reopened');
  dlg.close();
  for(const role of ['Reviewer','Member','Viewer']) {
    forRole(role);await openWorkspaceNotifications(office.id);await click('settings');
    form=select('dialog form');f=form.elements;
    check(!f.mode&&!f.primary&&!f.bills,'Owner routing exposed to '+role);
    check(!!f.digest===(role==='Reviewer')&&!!f.decisions===(role!=='Viewer'),'Wrong preferences for '+role);
    form.requestSubmit();await flush();
    check(!('mode' in writes.at(-1))&&!('primary' in writes.at(-1))&&!('bills' in writes.at(-1)),'Personal save overwrote routing');
    dlg.close();
  }
  offline=true;await openWorkspaceNotifications(office.id);
  check(control('refresh')?.textContent==='Try again'&&!control('open','bill'),'Offline reload displayed stale data');
  offline=false;await click('refresh');
  check(control('open','bill'),'Retry failed');dlg.close();
  forRole('Owner',{kind:'Personal',owner_id:office.owner_id,id:'private-fixture'});
  await openWorkspaceNotifications(office.id);check(!dlg.open,'Company notification opened in Personal');
  await openWorkspaceNotifications('private');await flush();
  check(count().textContent==='2'&&select('[data-family-action=accept]')&&control('read','removed'),'Invitation and private access counts');
  check(!select('[data-business-access] a')&&!control('open','removed'),'Removed user retained a link');
  fits();await click('read','removed');
  check(count().textContent==='1'&&select('[data-family-action=accept]'),'Private read affected a pending invitation');
  await click('invite');
  check(invitePush&&control('invite').textContent.includes('email'),'Invitation push opt-in');
  dlg.close();
};

'use strict';

// Each role represents a separate fictional staff member. Only the loopback test server uses these rows.
function notificationFixture(ids,forbidden) {
  const id=n=>'27000000-0000-4000-a000-'+String(n).padStart(12,'0');
  const stamp=Date.now();
  // Revisions are decimal strings. A JS number would round some distinct versions together.
  let revision=9007199254740991n;
  const row=(kind,source,minutes,meta={},state='action')=>({
    kind,source,meta,state,at:new Date(stamp-60000*minutes).toISOString(),version:String(++revision)
  });
  const finance=[row('invoice',ids.legacy,16,{plan:'Family',purchase_type:'renew'}),
    row('instructions',id(1),10,{country:'ZW',plan:'Business'})];
  const support=[row('deletion',id(2),4),row('enquiry',id(4),1500),row('ticket',id(3),18,{reply:true})];
  const changes=row('plan',id(5),77,{plan:'Business',available:false},'info');
  const day=new Date(stamp-86400000).toISOString().slice(0,10);
  const delivery=row('payment_mail',day,90,{day,failed:1,unknown:2},'info');
  const digest=row('sales',day+':USD',110,{day,count:4,amount:'120.27',currency:'USD'},'info');
  const history=Array.from({length:21},(_,i)=>row('enquiry',id(100+i),3000+i,{},'resolved'));
  const readByRole=new Map();
  let preferences={changes:true,delivery:true,daily:true};
  return async (rpc,req,role,send)=>{
    const chunks=[];
    for await(const chunk of req) chunks.push(chunk);
    const args=JSON.parse(Buffer.concat(chunks).toString());
    const reply=(payload,code=200)=>send('application/json',JSON.stringify(payload),code);
    const deny=()=>{forbidden.push(role+' /'+rpc);return reply({},403);};
    if(!role || req.headers.authorization!=='Bearer fixture-access')return deny();
    const admin=role==='Super Admin';
    if(!readByRole.has(role))readByRole.set(role,new Set(history.map(i=>i.version)));
    const seen=readByRole.get(role);
    const items=[
      ...(admin || role==='Support'?support:[]),
      ...(admin || role==='Finance'?finance:[]),
      ...(admin && preferences.changes?[changes]:[]),
      ...(admin && preferences.delivery?[delivery]:[]),
      ...(admin && preferences.daily?[digest]:[]),
      ...(admin || role==='Support'?history:[])
    ].map(item=>({...item,read:seen.has(item.version)}));
    const watermark=items.reduce((max,item)=>BigInt(item.version)>BigInt(max)?item.version:max,'0');
    if(rpc==='save_staff_notification_preferences') {
      if(!admin)return deny();
      const {p_changes:changes,p_delivery:delivery,p_daily:daily}=args;
      if(![changes,delivery,daily].every(b=>typeof b==='boolean'))return reply({},400);
      preferences={changes,delivery,daily};
      return reply(null);
    }
    if(rpc==='read_staff_notifications') {
      const selected=args.p_all && args.p_version===watermark ? items :
        items.filter(i=>!args.p_all && i.version===args.p_version);
      if(!selected.length)return reply({},400);
      for(const item of selected)seen.add(item.version);
      return reply(null);
    }
    if(rpc==='staff_alert_detail') {
      const alert=items.find(i=>i.kind===args.p_kind && i.source===args.p_id);
      if(!alert || !['instructions','ticket','enquiry','deletion'].includes(alert.kind))return deny();
      const item={id:alert.source,created_at:alert.at};
      if(alert.kind==='instructions')Object.assign(item,{email:'instructions@example.invalid',plan:'Business',cycle:'Annual',country:'ZW',currency:'USD'});
      else if(alert.kind==='ticket')Object.assign(item,{subject:'Test ticket',message:'Private question',status:'Open'});
      else Object.assign(item,{name:'Test customer',email:'private@example.invalid',topic:'Test enquiry',message:'Private message',
        status:alert.state==='resolved'?'Closed':'New',country:'ZW'});
      return reply({role,customer:false,item});
    }
    const {p_filter:filter='All',p_offset:offset=0}=args;
    if(filter!=='Count' && /notification_failure=1/.test(req.headers.cookie||''))
      return reply({message:'Internal notification fixture error'},503);
    const filtered=items.filter(i=>filter==='All' || (filter==='Unread' && !i.read) ||
      (filter==='Needs action' && i.state==='action') || (filter==='Resolved' && i.state==='resolved'));
    return reply({role,watermark,unread:items.filter(i=>!i.read).length,preferences:admin?preferences:{},
      total:filter==='Count'?items.length:filtered.length,items:filtered.slice(offset,offset+25)});
  };
}

// Serialized and executed in the real DOM by staff_layout.cjs.
async function checkStaffNotifications({frame,doc,q,go,until,expect,resize,fits,widths,preview},ids) {
  const bell=()=>q('.staff-header [data-staff-bell]');
  const panel=()=>q('dialog[data-staff-notifications][open]');
  const rows=()=>[...doc().querySelectorAll('dialog[open] [data-alert-kind]')];
  const row=kind=>q('dialog[open] [data-alert-kind="'+kind+'"]');
  const ready=()=>q('dialog[open] [data-alert-list][aria-busy="false"]');
  const badge=()=>{
    const counter=q('.staff-bell-count');
    return counter && counter.getClientRects().length ? counter.textContent.trim() : '';
  };
  const login=async (role,count)=>{
    document.cookie='staff_fixture_role='+role+'; path=/';
    await go('/admin','Dashboard');
    await until(()=>bell() && badge()===String(count),'Missing or incorrect unread count for '+role);
    expect(!q('#staff-sections a[href*="Notifications"]'),'Notifications must open as a panel');
  };
  const open=async count=>{
    bell().focus();
    bell().click();
    await until(()=>ready() && rows().length===count,'Notification list should contain '+count+' items');
    expect(panel().contains(doc().activeElement),'Opening notifications left focus outside the dialog');
  };
  const filter=async (name,count)=>{
    q('[data-alert-filter="'+name+'"]').click();
    await until(()=>ready() && rows().length===count,'Incorrect '+name+' list length, expected '+count);
  };
  const close=async ()=>{
    q('[data-alert-close]').click();
    await until(()=>!panel() && doc().activeElement===bell(),'Closing notifications did not restore focus');
  };
  const pref=name=>q('[data-alert-pref="'+name+'"]');

  await login('SuperAdmin',8);
  await open(25);
  expect(row('deletion') && row('ticket') && row('invoice') && row('instructions') && row('plan'),
    'Admin missed a department or an optional alert');
  expect(!panel().textContent.includes('@example.invalid'),'Private account details appeared in a preview');
  expect(row('enquiry').textContent.includes('Over 24h') && row('sales')?.textContent.includes('120.27') &&
    row('payment_mail')?.textContent.includes('2 unconfirmed'),'Missing overdue flag, precise daily total or delivery warning');
  for(const width of widths) {
    await resize(width);
    const rect=panel().getBoundingClientRect();
    expect(fits(width) && rect.left>=-1 && rect.right<=width+1 && rect.top>=-1 &&
      rect.bottom<=frame.contentWindow.innerHeight+1 && panel().scrollWidth<=panel().clientWidth+1,
      'Notification panel clipped at '+width);
  }
  await preview('staff-notifications-desktop',1440,920);
  await preview('staff-notifications-mobile',375,900);
  q('[data-alert-more]').click();
  await until(()=>rows().length===29,'Notification history did not load its last four rows');
  // Returning to an unchanged, multi-page inbox should keep the current
  // scroll position and rows without requesting every history page again.
  const win=frame.contentWindow, clock=win.Date.now, send=win.fetch;
  let reads=0;
  try {
    win.Date.now=()=>clock()+4000;
    win.fetch=(url,options)=>{
      if(String(url).endsWith('/rest/v1/rpc/staff_notifications'))reads++;
      return send.call(win,url,options);
    };
    const last=rows().at(-1);
    doc().dispatchEvent(new win.Event('visibilitychange'));
    win.dispatchEvent(new win.Event('focus'));
    win.dispatchEvent(new win.Event('online'));
    await until(()=>reads && ready(),'Returning to the staff inbox did not check for alerts');
    expect(reads===1 && rows().length===29 && rows().at(-1)===last,
      'Returning to unchanged notifications reloaded history or lost older rows');
  } finally {
    win.Date.now=clock;
    win.fetch=send;
  }
  await filter('Resolved',21);
  expect(rows().every(el=>el.dataset.alertKind==='enquiry'),'Resolved filter included active alerts');
  await filter('Unread',8);
  row('ticket').querySelector('[data-alert-read]').click();
  await until(()=>rows().length===7 && !row('ticket') && badge()==='7','Single read did not update count and Unread');
  await filter('Needs action',5);
  await until(()=>row('ticket') && !row('plan'),'Reading a ticket resolved the underlying task');
  q('[data-alert-read-all]').click();
  await until(()=>!badge() && rows().length===5 && !q('[data-alert-read]'),'Read all changed pending work or missed unread items');
  await filter('Unread',0);
  q('[data-alert-settings]').click();
  await until(()=>pref('changes')?.checked && pref('daily')?.checked && pref('delivery')?.checked,'Missing Super Admin preferences');
  pref('changes').click();
  expect(frame.contentWindow.unsavedWork.hasPending(),'Edited preferences were not protected against accidental navigation');
  q('[data-alert-save]').click();
  await until(()=>q('[data-alert-preferences] [role=status]')?.textContent.includes('saved'),'Preferences were not saved');
  expect(!frame.contentWindow.unsavedWork.hasPending(),'Saved preferences still triggered an unsaved changes warning');
  await go('/admin?tab=Settings','Settings');
  await until(()=>pref('daily')?.checked && pref('delivery')?.checked && pref('changes') && !pref('changes').checked,
    'Independent preference choices were lost on reload');
  await open(25);
  expect(!row('plan') && row('invoice') && row('deletion') && !badge(),'Preferences hid required work or lost the read state');
  // Reduce access in another session while the privileged panel is still open.
  document.cookie='staff_fixture_role=Finance; path=/';
  q('[data-alert-refresh]').click();
  await until(()=>!panel() && !row('plan') && !pref('daily'),'Stale notifications or preferences after a role change');
  await login('Finance',2);
  await resize(320);
  await open(2);
  expect(row('invoice') && row('instructions') && q('[data-alert-settings]').hidden,'Finance received the wrong alerts or preferences');
  row('instructions').querySelector('[data-alert-open]').click();
  await until(()=>!panel() && q('[data-staff-answer-request="27000000-0000-4000-a000-000000000001"]') &&
    q('main')?.textContent.includes('instructions@example.invalid'),'Instruction link did not open its exact request');
  expect(fits(320),'Instruction notification destination overflowed the phone');
  await until(()=>badge()==='1','Opening the instruction did not mark only that alert read');
  await open(2);
  row('invoice').querySelector('[data-alert-open]').click();
  await until(()=>!panel() && q('[data-staff-detail]')?.textContent.includes('Older payment') &&
    doc().location.search.includes('record='+ids.legacy),'Invoice notification opened a different record');
  expect(q('[data-staff-start-payment-review]'),'Opening the invoice unexpectedly actioned the payment');

  await login('Support',3);
  await resize(1440);
  document.cookie='notification_failure=1; path=/';
  bell().focus();
  bell().click();
  await until(()=>ready() && q('.inbox-message[role=alert]')?.textContent,'Notification failure needs visible feedback');
  expect(!panel().textContent.includes('Internal notification fixture error'),'RPC error details leaked');
  document.cookie='notification_failure=; path=/; max-age=0';
  q('[data-alert-refresh]').click();
  await until(()=>rows().length===24,'Failed notification list did not recover');
  expect(row('ticket') && row('deletion') && row('enquiry') && !row('invoice') && !row('instructions') && !row('plan') && q('[data-alert-settings]').hidden,
    'Support saw another role’s notifications');
  await close();
  await open(24);
  row('deletion').querySelector('[data-alert-open]').click();
  await until(()=>!panel() && q('main')?.textContent.includes('Account deletion review') &&
    q('[data-close-enquiry="27000000-0000-4000-a000-000000000002"]'),'Deletion notice must lead to the original enquiry for review');
  document.cookie='staff_fixture_role=SuperAdmin; path=/';
}

module.exports={notificationFixture,checkStaffNotifications};

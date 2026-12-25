'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const file=fs.readFileSync(path.join(__dirname,'../dist/family-hub.js'),'utf8');
const pageForms=new Map(), indicators=[{},{}], calls=[];
const events={},timers=[];
const listen=(name,fn)=>{events[name]=fn;};
const timer=(fn,delay)=>timers.push(delay);
let reply, fixture=[{id:'i',workspace_id:'f',workspace_name:'Green family',incoming:true,role:'Teen',status:'Pending',created_at:'2026-09-10',can_accept:true}];
const c=vm.createContext({
  session:{user:{id:'member'}},pageForms,currencies:new Map([['USD',{name:'US dollar'}]]),
  safe:s=>String(s??'').replace(/[&<>"']/g,x=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x])),
  rpc:(name)=>{calls.push(name);return new Promise(resolve=>reply=resolve);},
  form:(name,inner,button)=>'<form data-form="'+name+'">'+inner+'<button>'+button+'</button></form>',
  window:{addEventListener:listen,setInterval:timer,setTimeout:timer},setInterval:timer,setTimeout:timer,
  document:{addEventListener:listen,querySelectorAll(){return indicators;},dispatchEvent(){}},CustomEvent:class {}
});
c.displayText=c.safe;
vm.runInContext(file,c);
const base={owner:true,editable:true,owned:1,limit:1,subscribed:true,can_create:false,family_offer:'available',paid:2,active:1,pending:1,available:0,
  payments:1,started:'2026-10-01',paid_through:'2027-01-01',pending_seats:true,pending_new:false,people:[
    {id:'owner',name:'Alicia Brown',role:'Owner',status:'Active',assigned:1,colour:'url(http://example.invalid)'},
    {id:'old',name:'<Retired>',role:'Teen',status:'Removed',assigned:0,colour:'#007866'}],
  invitations:[...fixture,{...fixture[0],id:'other',incoming:false,can_cancel:true,email:'fixture@example.invalid'}]};
const render=(w,h)=>c.familyHubScreen({w,familyHub:h});
const full=render({kind:'Family',name:'Green family'},base);
assert.match(full,/Selected family/);
assert.match(full,/Payment awaiting review/);
assert.match(full,/All 2 paid places are in use/);
assert.match(full,/data-family-action="invite"[^>]* disabled/);
assert.match(full,/&lt;Retired&gt;/);
assert.doesNotMatch(full,/http:|Remove from family/);
assert.match(full,/Cancel invitation/);
assert.match(full,/Accept/);
assert.match(full,/If you join, Family members can see your name, email and phone/);
assert.doesNotMatch(c.familyInviteRow({...fixture[0],kind:'Business'}),/Family members can see/);
// An old cached reply may contain former contact fields or an address used
// as the display name. Active roster entries and invitation records differ.
for(const owner of [true,false]){
  const page=render({kind:'Family',name:'Green family'},{...base,owner,editable:owner,invitations:[],people:[
    {...base.people[0],email:'active@example.invalid',phone:'+263 77 000 0101'},
    {...base.people[1],email:'old@example.invalid',phone:'+263 77 000 0202'},
    {...base.people[1],name:'former@example.invalid',email:'former@example.invalid'},
    {...base.people[1],name:'+263 77 000 0303',assigned:3},
  ]});
  assert.match(page,/active@example\.invalid/);
  assert.ok(page.includes('+263 77 000 0101'));
  assert.match(page,/&lt;Retired&gt;/);
  assert.match(page,/Former member/);
  assert.match(page,/3 assigned/);
  assert.doesNotMatch(page,/old@example|former@example|000 0202|000 0303|No email|No phone/);
}
const personal=render({kind:'Personal',name:'Personal',currency:'USD'},{...base,owner:false,editable:false,owned:0,limit:0,subscribed:false,people:[],invitations:fixture});
assert.match(personal,/Family workspace/);
assert.match(personal,/No family members yet/);
assert.match(personal,/Purchase Family subscription/);
assert.doesNotMatch(personal,/Selected family|Edit family name/);
for(const family_offer of ['unavailable','coming_soon',undefined]) {
  const closed=render({kind:'Personal'},{...base,family_offer});
  assert.doesNotMatch(closed,/data-family-action="new-family"|Purchase another Family/);
  assert.match(closed,family_offer==='coming_soon'?/Coming soon/:/unavailable/i);
  assert.match(render({kind:'Personal'},{...base,family_offer,pending_new:true}),/Payment review history/);
}
const granted=render({kind:'Family',name:'Green family',currency:'USD'},{...base,family_offer:'unavailable',can_create:true,available:1,pending:0});
assert.match(granted,/Create another family/); assert.match(granted,/US dollar/);
const member=render({kind:'Family',name:'Green family'},{...base,owner:false,editable:false,owned:0});
assert.match(member,/Only a family owner can manage members/);
// Workspace access, not invitation history, identifies current memberships.
// A personal role of Owner does not make the customer the owner of a family.
c.workspaceLabel=w=>w.name||w.kind;
c.workspaceUrl=(tab,id)=>'/workspace?workspace='+encodeURIComponent(id)+'&tab='+encodeURIComponent(tab);
c.workspaceAccessLabel=w=>w.suspended?'Suspended':w.expired?'Expired':'Active';
c.accountInitials=name=>name[0];
const home={kind:'Personal',id:'home',owner_id:'member',currency:'USD'};
const joined={kind:'Family',id:'joined',owner_id:'other',name:'Zola & <Friends>'};
const mine={kind:'Family',id:'mine',owner_id:'member',name:'A household'};
const company={kind:'Business',id:'company',owner_id:'member',name:'Private company'};
const memberScope={w:home,userId:'member',role:'Owner',spaces:[home,joined,company],
  familyHub:{...base,owner:false,owned:0,subscribed:false,editable:false,people:[],mailbox_verified:true,
    invitations:[{...fixture[0],id:'pending',status:'Pending'},{...fixture[0],id:'former',workspace_id:'old',status:'Accepted'}]}};
const joinedPage=c.familyHubScreen(memberScope);
assert.match(joinedPage,/data-family-workspaces/);
assert.match(joinedPage,/Zola &amp; &lt;Friends&gt;/);
assert.match(joinedPage,/You’re a member/);
assert.match(joinedPage,/href="\/workspace\?workspace=joined&amp;tab=Dashboard"/);
assert.match(joinedPage,/Open workspace/);
assert.match(joinedPage,/data-family-action="accept"/);
assert.doesNotMatch(joinedPage,/Private company|<Friends>|No family members yet|Active subscription required|management is locked|data-family-action="invite"|You’re the owner/);
assert.deepEqual([...joinedPage.matchAll(/data-open-family="([^"]+)"/g)].map(m=>m[1]),['joined']);
assert.ok(joinedPage.indexOf('data-open-family')<joinedPage.indexOf('data-family-action="new-family"'));
const combined=c.familyHubScreen({...memberScope,spaces:[home,joined,mine,company],familyHub:{...memberScope.familyHub,owned:1,subscribed:true}});
assert.deepEqual([...combined.matchAll(/data-open-family="([^"]+)"/g)].map(m=>m[1]),['mine','joined']);
assert.match(combined,/You’re the owner/);
assert.match(combined,/You’re a member/);
for (const [flag,label] of [['suspended','Suspended'],['expired','Expired']]) {
  assert.ok(c.familyHubScreen({...memberScope,spaces:[home,{...joined,[flag]:true}]}).includes(label));
}
assert.doesNotMatch(c.familyHubScreen({...memberScope,spaces:[home,company]}),/data-open-family|data-family-workspaces/);
assert.doesNotMatch(c.familyHubScreen({...memberScope,w:joined}),/data-open-family/);
assert.doesNotMatch(c.familyHubScreen({...memberScope,userId:'different'}),/data-open-family/);
assert.equal(calls.length,0,'The family list must not fetch a roster per workspace.');
assert.equal(pageForms.size,5);
assert.equal(pageForms.has('family-delete'),false);
assert.doesNotMatch(file,/rpc\('family_delete'/);
assert.match(file,/accountClosure\.open\(\)/);
(async()=>{
  const a=c.refreshFamilyNotifications(),b=c.refreshFamilyNotifications();
  assert.equal(calls.length,1);
  reply(fixture);await Promise.all([a,b]);
  await c.refreshFamilyNotifications();assert.equal(calls.length,1);
  assert.ok(indicators.every(i=>i.textContent==='1'&&!i.hidden));
  c.session={user:{id:'another'}};const next=c.refreshFamilyNotifications();
  assert.equal(calls.length,2);reply([]);await next;
  assert.ok(indicators.every(i=>i.hidden));
  const marker=[{verification_required:true}];
  const hub={...base,owner:false,editable:false,mailbox_verified:false,invitations:[],people:[]};
  const prompt={hidden:true},panel={},list={innerHTML:''};
  let html='',rows=[];
  c.dlg={open:false};
  c.modal=(title,body)=>{assert.equal(title,'Notifications');html=body;};
  c.navigator={onLine:true};
  c.document.querySelector=query=>({'[data-workspace-bell]':{},'[data-family-pending]':prompt,
    '[data-family-invitations]':list,'dialog[open] .fh-notifications':c.dlg.open?panel:null})[query];
  c.rpc=async name=>{
    calls.push(name);
    return name==='family_notifications'?rows:false;
  };
  // An empty bell on a session without mailbox proof once showed two setup panels.
  const before=calls.length;
  await c.openFamilyNotifications();
  assert.doesNotMatch(html,/Verify|Check for invitations|next=invitations|Business access|Android push/);
  assert.match(html,/No notifications/);
  assert.deepEqual(calls.slice(before),['family_notifications']);
  assert.doesNotMatch(render({kind:'Personal'},hub),/Verify email|next=invitations/);
  rows=marker;
  await c.openFamilyNotifications();
  for (const content of [prompt.innerHTML,render({kind:'Personal'},hub)]) {
    assert.match(content,/You have a Family invitation/);
    assert.match(content,/href="\/sign-in\/\?next=invitations"/);
    assert.doesNotMatch(content,/undefined|No family invitations|Green family|data-family-action="(accept|reject)"/);
  }
  for(const content of [html,c.familyNotificationContent(marker)]){
    assert.match(content,/You have a Family invitation/);
    assert.match(content,/data-review-family/);
    assert.doesNotMatch(content,/Verify|next=invitations|Green family|data-family-action="(accept|reject)"/);
  }
  assert.equal(prompt.hidden,false);
  assert.ok(indicators.every(i=>i.textContent==='1'&&!i.hidden));
  c.dlg.open=true;
  rows=[];
  const count=calls.length;
  vm.runInContext('familyNoticeCache.checked-=31000',c);
  c.document.hidden=true;
  c.checkFamilyNotices();
  assert.equal(calls.length,count);
  c.document.hidden=false;
  c.checkFamilyNotices();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls.length,count+1);
  assert.ok(prompt.hidden && indicators.every(i=>i.hidden));
  assert.doesNotMatch(panel.innerHTML,/You have a Family invitation/);
  const age=()=>vm.runInContext('familyNoticeCache.checked-=61000',c);
  const settle=()=>new Promise(resolve=>setImmediate(resolve));
  age();
  await settle();
  assert.deepEqual(timers,[],'An idle workspace must never schedule invitation reads');
  assert.equal(calls.length,count+1);
  const outgoing={...fixture[0],id:'sent',incoming:false,email:'outgoing@example.invalid',can_cancel:true};
  const old={...fixture[0],id:'past',status:'Accepted'};
  c.data={userId:'another',familyHub:{...hub,mailbox_verified:true,invitations:[outgoing,old]}};
  rows=[...fixture,{...fixture[0],kind:'Business',id:'office',workspace_name:'Sample company'}];
  events.visibilitychange();events.focus();events.online();events.pageshow({persisted:true});
  await settle();
  events.focus();await settle();
  assert.equal(calls.length,count+2,'Returning to a tab must share overlapping checks');
  assert.match(panel.innerHTML,/Sample company/);
  assert.match(list.innerHTML,/data-family-action="accept"/);
  assert.doesNotMatch(list.innerHTML,/Sample company/);
  assert.match(list.innerHTML,/Cancel invitation/);
  assert.match(list.innerHTML,/Accepted/);
  rows=[];age();
  c.navigator.onLine=false;events.focus();await settle();
  assert.equal(calls.length,count+2);
  c.navigator.onLine=true;events.online();await settle();
  assert.equal(calls.length,count+3);
  assert.doesNotMatch(list.innerHTML,/data-family-action="accept"/);
  assert.equal(c.data.familyHub.invitations.length,2);
  assert.deepEqual(timers,[]);
  c.dlg.open=false;
  rows=fixture;
  await c.openFamilyNotifications();
  assert.match(html,/Green family/);
  assert.match(html,/data-family-action="accept"/);
  assert.match(html,/data-family-action="reject"/);
  assert.doesNotMatch(html,/Verify email/);
  rows=[{...fixture[0],kind:'Business',workspace_name:'Sample company'}];
  await c.openFamilyNotifications();
  assert.match(html,/Sample company/);
  assert.doesNotMatch(html,/Verify|next=invitations/);
  rows=[];
  await c.openFamilyNotifications();
  assert.match(html,/No notifications/);
  assert.doesNotMatch(html,/Verify|next=invitations/);
  rows=fixture;
  const previous=c.rpc;
  c.rpc=async name=>{
    if (name==='family_notifications') {c.session.access_token='renewed';c.rpc=previous;}
    return previous(name);
  };
  html='';
  await c.openFamilyNotifications();
  assert.match(html,/Green family/);
  c.rpc=async name=>{c.session={user:{id:'different'}};return previous(name);};
  html='';
  await c.openFamilyNotifications();
  assert.equal(html,'');
  assert.doesNotMatch(render({kind:'Personal'},hub),/Green family|You have a Family invitation/);
  console.log('Personal and Family bell passed empty, protected and actionable invitations, live refresh and account isolation.');
})().catch(e=>{console.error(e);process.exitCode=1;});

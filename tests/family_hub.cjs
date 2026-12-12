'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const file=fs.readFileSync(path.join(__dirname,'../dist/family-hub.js'),'utf8');
const pageForms=new Map(), indicators=[{},{}], calls=[];
let reply, fixture=[{id:'i',workspace_id:'f',workspace_name:'Green family',incoming:true,role:'Teen',status:'Pending',created_at:'2026-09-10',can_accept:true}];
const c=vm.createContext({
  session:{user:{id:'member'}},pageForms,currencies:new Map([['USD',{name:'US dollar'}]]),
  safe:s=>String(s??'').replace(/[&<>"']/g,x=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x])),
  rpc:(name)=>{calls.push(name);return new Promise(resolve=>reply=resolve);},
  form:(name,inner,button)=>'<form data-form="'+name+'">'+inner+'<button>'+button+'</button></form>',
  document:{addEventListener(){},querySelectorAll(){return indicators;},dispatchEvent(){}},CustomEvent:class {}
});
c.displayText=c.safe;
vm.runInContext(file,c);
const base={owner:true,editable:true,owned:1,limit:1,subscribed:true,can_create:false,paid:2,active:1,pending:1,available:0,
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
const historical={...fixture[0],incoming:false,email:null,status:'Accepted',can_cancel:true};
const former=c.familyInviteRow(historical);
assert.ok(former.includes('Former member · Teen · '+c.familyDate(historical.created_at)));
assert.match(former,/Green family/);
assert.match(former,/>Accepted</);
assert.doesNotMatch(former,/null|undefined|data-family-action|@/);
assert.equal(c.familyInviteRow({...historical,incoming:null}),former);
assert.match(c.familyInviteRow({...historical,email:'active@example.invalid'}),/Invited active@example.invalid/);
assert.match(c.familyInviteRow({...historical,incoming:true}),/You were invited/);
const personal=render({kind:'Personal',name:'Personal',currency:'USD'},{...base,owner:false,editable:false,owned:0,limit:0,subscribed:false,people:[],invitations:fixture});
assert.match(personal,/Family workspace/);
assert.match(personal,/No family members yet/);
assert.match(personal,/Purchase Family subscription/);
assert.doesNotMatch(personal,/Selected family|Edit family name/);
const granted=render({kind:'Family',name:'Green family',currency:'USD'},{...base,can_create:true,available:1,pending:0});
assert.match(granted,/Create another family/); assert.match(granted,/US dollar/);
const member=render({kind:'Family',name:'Green family'},{...base,owner:false,editable:false,owned:0});
assert.match(member,/Only a family owner can manage members/);
assert.equal(pageForms.size,6);
(async()=>{
  const a=c.refreshFamilyNotifications(),b=c.refreshFamilyNotifications();
  assert.equal(calls.length,1);
  reply(fixture);await Promise.all([a,b]);
  await c.refreshFamilyNotifications();assert.equal(calls.length,1);
  assert.ok(indicators.every(i=>i.textContent==='1'&&!i.hidden));
  c.session={user:{id:'another'}};const next=c.refreshFamilyNotifications();
  assert.equal(calls.length,2);reply([]);await next;
  assert.ok(indicators.every(i=>i.hidden));
  console.log('Family page states, relationship records and shared notification reads passed.');
})().catch(e=>{console.error(e);process.exitCode=1;});

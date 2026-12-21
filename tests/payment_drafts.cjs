'use strict';
// Exercise the actual document handlers with fictional dialog forms, including
// cancellation while a save is pending and a save that fails.
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const document = Object.assign(new EventTarget(), {forms:[]});
const dialog = {id:'dialog', open:true, close(){this.open=false;}, querySelectorAll(){return this.forms;}};
const button = {dataset:{close:''}, closest:s=>s==='button'?button:null};
document.querySelector = s=>s==='#dialog' ? dialog : null;
let accepted=false, count=0;
const ctx = vm.createContext({
  document, window:new EventTarget(), queueMicrotask, Intl,
  localStorage:{getItem:()=>null}, getComputedStyle:()=>({visibility:'visible'}),
  confirm:msg=>{assert.match(msg,/without saving/i);count++;return accepted;}
});
for(const name of ['unsaved-work','runtime'])
  vm.runInContext(fs.readFileSync('dist/'+name+'.js','utf8'),ctx);
const guard=ctx.unsavedWork;
function fire(type,target){
  const event=new Event(type,{cancelable:true});
  Object.defineProperty(event,'target',{value:target});
  document.dispatchEvent(event);
  return event;
}
function edit(kind){
  const draft={isConnected:true,closest:()=>null,getClientRects:()=>[{}],
    dataset:kind==='subscription'?{billingPurchase:''}:{form:kind}};
  dialog.open=true;document.forms=dialog.forms=[draft];
  fire('change',{form:draft});
  return draft;
}
for(const kind of ['confirm-amount','cc-record','bill','cc-schedule','record','edit-payment','proof','cc-purchase',
  'purchase','cash-movement','cash-payment','cash-edit','biz-command','biz-record','biz-proof','bp-edit','subscription']) {
  count=0;accepted=false;
  const draft=edit(kind);
  fire('click',button);
  assert.ok(dialog.open && count===1,kind+' closed an edited dialog without permission');
  assert.ok(fire('cancel',dialog).defaultPrevented && count===2,kind+' ignored Escape');
  const failed=guard.begin(draft);
  accepted=true;
  fire('click',button);
  assert.ok(dialog.open && fire('cancel',dialog).defaultPrevented && count===2,'Closed during pending save');
  failed(false);
  accepted=false;
  fire('click',button);
  assert.ok(dialog.open && count===3,'Failed request lost unsaved protection');
  accepted=true;
  fire('click',button);
  assert.ok(!dialog.open && count===4,'Discard was not honored');
  const saved=edit(kind);
  guard.begin(saved)(true);
  accepted=false;
  fire('click',button);
  assert.ok(!dialog.open && count===4,'Already saved forms must close without prompting');
}
edit('staff-account');
assert.equal(fire('cancel',dialog).defaultPrevented,false,'Unrelated dialogs keep their own exit handling');
console.log('Payment and bill dialogs protect edited forms, proof selection, failed and in-flight saves, confirmed discard and successful close.');

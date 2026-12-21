'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'), path=require('node:path'), vm=require('node:vm');
const read=file=>fs.readFileSync(path.join(__dirname,file),'utf8');
const owner='10000000-0000-4000-b000-000000000001';
const tap='20000000-0000-4000-b000-000000000002';
const payment={
  id:'30000000-0000-4000-b000-000000000003', kind:'payments',route:'payment_approved',
  title:'Payment approved',status:'Approved',body:'Your payment was approved.',
  created_at:'2026-12-20T11:00:00Z',submitted_at:'2026-12-19T17:00:00Z',
  payment_date:'2026-12-18',method:'EFT',plan:'Personal',cycle:'Monthly',
  workspace_name:'<img src=x> House',amount:'123456789012345.78',currency:'USD',
  receipt:'40000000-0000-4000-b000-000000000004',review_reason:'stale reason'
};
const announcement={
  id:'50000000-0000-4000-b000-000000000005',kind:'announcements',route:'announcement',
  title:'Office <hours>',body:'We close at 4 pm.\n<script>fake()</script>',created_at:payment.created_at
};
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function fixture(role) {
  const requests=[], events={}, actions={};
  const panel={
    open:false,innerHTML:'',setAttribute(){},showModal(){this.open=true;},close(){this.open=false;},
    remove(){},replaceChildren(){this.innerHTML='';},querySelector(){return {focus(){}};},
    addEventListener(k,fn){actions[k]=fn;}
  };
  const ctx=vm.createContext({
    window:{Capacitor:{isNativePlatform:()=>true},addEventListener(k,fn){events[k]=fn;}},
    document:{hidden:false,createElement:()=>panel,body:{append(){}},querySelector:()=>null,
      addEventListener(k,fn){events[k]=fn;}},
    navigator:{language:'en-US',onLine:true},AbortSignal,
    setWorkspaceDrawer(){},redirectSessionError:()=>false,leaving:false,
    mobileTransport:{requireNativeBuild:async()=>{}},
    async rpc(name,args){
      requests.push({name,...args});
      return ctx.answer(args);
    },
    answer:()=>({items:[payment],has_more:false}),staffDocument:!!role,
    data:{userId:owner,w:{id:'fixture'}},adminData:{userId:owner,role},
    session:{user:{id:owner},access_token:'fictional',appAccess:{customer:!role,staff_role:role}}
  });
  const money=read('../dist/currency-data.js')+'\n'+read('../dist/currency-core.js')+
    '\nconst money=(v,c)=>formattedAmount(v,c);';
  const safe=read('../dist/runtime.js').split('\n').find(line=>line.startsWith('const safe='));
  vm.runInContext(money+'\n'+safe,ctx);
  vm.runInContext(read('inbox.js'),ctx);
  const click=async dataset=>{actions.click({target:{closest:()=>({dataset})}});await tick();};
  return {box:ctx.window.androidInbox,ctx,events,requests,click,panel};
}
test('Inbox • loading decisions by tap reads the current outcome and the exact receipt amount',async()=>{
  const {box,panel,ctx,requests,click}=fixture();
  await box.open({id:tap,kind:'payments',route:'payment_submitted',reference:'untrusted',title:'fake title'});
  assert.deepEqual(requests,[{name:'android_inbox',p_id:tap,p_offset:0}]);
  assert.match(panel.innerHTML,/Payment approved/);
  assert.match(panel.innerHTML,/123,456,789,012,345\.78/);
  assert.ok(panel.innerHTML.includes(payment.receipt));
  assert.doesNotMatch(panel.innerHTML,/<img |fake title|stale reason/);
  assert.ok(box.back()); await tick();
  assert.doesNotMatch(panel.innerHTML,new RegExp(payment.receipt));
  ctx.answer=()=>({items:[{...payment,status:'Declined',title:'Payment declined',review_reason:'Wrong <reference>'}]});
  await click({inboxId:payment.id});
  assert.equal(requests.at(-1).p_id,payment.id);
  assert.match(panel.innerHTML,/Wrong &lt;reference&gt;/);
  assert.doesNotMatch(panel.innerHTML,new RegExp(payment.receipt));
  box.clear();
  assert.equal(panel.innerHTML,'');
  assert.equal(box.back(),false);
});
test('Inbox • staff announcements, paging, offline retry and expired deliveries',async()=>{
  const {box,panel,ctx,requests,click}=fixture('Support');
  ctx.answer=()=>({items:[announcement],has_more:true});
  await box.open();
  assert.match(panel.innerHTML,/Office &lt;hours&gt;/);
  await click({inboxOlder:''});
  assert.equal(requests.at(-1).p_offset,20);
  await click({inboxId:announcement.id});
  assert.equal(requests.at(-1).p_offset,0);
  assert.match(panel.innerHTML,/We close at 4 pm/);
  assert.doesNotMatch(panel.innerHTML,/<script>/);
  assert.ok(box.back()); await tick();
  assert.equal(requests.at(-1).p_offset,20);
  ctx.answer=()=>({items:[]});
  await click({inboxId:announcement.id});
  assert.match(panel.innerHTML,/no longer available/);
  ctx.navigator.onLine=false;
  await click({inboxBack:''});
  assert.match(panel.innerHTML,/Try again/);
  ctx.navigator.onLine=true;
  ctx.answer=()=>({items:[payment]});
  await click({inboxRefresh:''});
  assert.doesNotMatch(panel.innerHTML,/Payment approved/,'Staff access cannot show customer details');
});
test('Inbox • delayed reads, account switches, MFA and backgrounding cannot leave stale details',async()=>{
  for (const change of [f=>f.box.clear(),f=>{f.ctx.session.user.id='other';},
    f=>{f.ctx.session.appAccess.staff_mfa_required=true;},f=>{f.ctx.data=null;}]){
    const f=fixture();
    let finish;
    f.ctx.answer=()=>new Promise(resolve=>{finish=resolve;});
    const pending=f.box.open({id:tap});await tick();
    change(f);
    finish({items:[payment]});await pending;
    assert.equal(f.panel.innerHTML,'');
    assert.equal(f.panel.open,false);
  }
  const f=fixture();
  f.ctx.session.appAccess.staff_mfa_required=true;
  await f.box.open();assert.equal(f.requests.length,0);
  f.ctx.session.appAccess.staff_mfa_required=false;
  await f.box.open({id:tap});
  f.ctx.document.hidden=true;f.events.visibilitychange();
  assert.equal(f.panel.innerHTML,'');
  f.ctx.answer=()=>({items:[]});
  f.ctx.document.hidden=false;f.events.visibilitychange();await tick();
  assert.equal(f.requests.length,2);
  assert.match(f.panel.innerHTML,/no longer available/);
});

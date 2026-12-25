'use strict';
// Controls 10–24, 58–59, 79–80, 119. Use the real role loader and fictional companies.
const fs=require('fs'),vm=require('node:vm'),path=require('path'),assert=require('node:assert/strict');
const dist=process.argv[2]||path.resolve(__dirname,'../dist');
const next=()=>new Promise(done=>setImmediate(done));
const read=file=>fs.readFileSync(path.join(dist,file+'.js'),'utf8');
const selected=read('shared');
const roleModule=selected.slice(selected.indexOf('function readWorkspaceResource'),selected.indexOf('function loadWorkspaceResource'));
async function fixture(priorRole,expired=false,enabled=true){
 const owner=priorRole==='Owner';
 const scope={userId:owner?'owner':'fictional',w:{id:'office',owner_id:'owner',kind:'Business',paid_through:(expired?'2021':'2098')+'-01-01'}};
 const prefs={push:false,email:enabled,decisions:enabled,digest:enabled&&(priorRole==='Reviewer'||owner)};
 const route={mode:'primary',primary:null,bills:null};
 const writes=[],calls=[],messages=[];
 const reload={hidden:true},error={hidden:true};
 const form={elements:{},querySelector:sel=>sel==='.error'?error:reload};
 const panel={isConnected:true,inert:false,setAttribute(){},querySelector:sel=>sel==='form'?form:{focus(){}},
   set innerHTML(html){
     this.value=html;form.elements={};reload.hidden=error.hidden=true;
     for(const field of html.matchAll(/<input type="checkbox" name="(\w+)"( checked)?>/g))
       form.elements[field[1]]={checked:!!field[2],focus(){}};
     for(const [,field,options] of html.matchAll(/<select name="(\w+)">([\s\S]*?)<\/select>/g))
       form.elements[field]={value:options.match(/<option value="([^"]*)" selected>/)?.[1]||'',focus(){}};
   }
 };
 const dlg={open:false,querySelector:()=>panel,close(){this.open=false;panel.isConnected=false;}};
 const ctx=vm.createContext({data:scope,session:{user:{id:scope.userId}},companyTabs:[],pageForms:new Map(),dlg,
   modal:()=>{dlg.open=true;},workspaceLabel:()=> 'Fictional business',safe:String,displayText:String,
   notify:m=>messages.push(m),unsavedWork:{canDismiss:()=>true},
   rpc:async(name,body)=>{
     if(name==='business_read_role'||name==='member_role')return priorRole;
     assert.equal(name,'business_notifications');
     assert.equal(body.p_workspace,'office');
     assert.ok(!('p_read' in body),'Preferences must leave every notification unread');
     calls.push(body);
     if(ctx.offline)throw Error('offline');
     if(body.p_preferences){
       ctx.atWrite?.();
       const request=JSON.parse(JSON.stringify(body.p_preferences));
       writes.push(request);
       const {changes,expected}=request;
       if(changes){
         assert.deepEqual(Object.keys(expected).sort(),Object.keys(changes).sort());
         const current={...prefs,...route};
         if(Object.keys(expected).some(k=>current[k]!==expected[k]&&current[k]!==changes[k]))
           throw Object.assign(Error('Routing changed'),{code:'MB409'});
         for(const [name,value] of Object.entries(changes))(name in route?route:prefs)[name]=value;
       }else Object.assign(prefs,request);
       if(ctx.lost)throw Error('Lost response');
     }
     return {items:[{id:'n',title:'Unread expense',unread:true}],preferences:{...prefs,...(owner?route:{})},actions:0,unread:1};
   },updateWorkspaceBadge(_,count){assert.equal(count,1);},redirectSessionError(e){if(e.message==='offline')return false;throw e;},
   workspaceAccessLabel:w=>Date.parse(w.paid_through)<=Date.now()?'Expired':'Active'});
 vm.runInContext(roleModule+'\n'+read('business-notices'),ctx);
 scope.role=await ctx.readWorkspaceResource('role',scope);
 const click=async notices=>{panel.onclick({target:{closest:()=>({dataset:{notices}})}});await next();};
 const open=async(which='personal')=>{
   if(which==='bell'){await vm.runInContext('businessNotices.open(data)',ctx);await click('settings');}
   else await vm.runInContext('businessNotices.openPreferences(data,'+(which==='routing')+')',ctx);
 };
 const save=()=>ctx.pageForms.get('biz-notices')(null,{},form);
 return {prefs,route,writes,calls,messages,scope,panel,form,dlg,ctx,click,open,save,reload,error};
}
async function test(role,expired,enabled,entry){
 const {prefs,writes,scope,form,dlg,open,save,panel}=await fixture(role,expired,enabled);
 await open(entry);
 const owner=role==='Owner',submitter=owner||!expired&&role!=='Viewer',finance=owner||!expired&&role==='Reviewer';
 assert.equal(scope.role,expired?'Viewer':role);
 assert.equal(!!form.elements.email,submitter);
 assert.equal(!!form.elements.decisions,submitter);
 assert.equal(!!form.elements.digest,finance);
 assert.equal(!!form.elements.mode,entry==='bell'&&owner&&!expired);
 if(entry!=='bell')assert.doesNotMatch(panel.value,/Unread expense|data-routing|Mark all as read/);
 form.elements.push.checked=true;
 await save();
 assert.deepEqual(writes,[{expected:{push:false},changes:{push:true}}],'Only Push changed');
 assert.equal(dlg.open,entry==='bell');
}
async function shortcuts(){
 for(const role of ['Owner','Reviewer','Member','Viewer'])for(const expired of [false,true]){
   const {prefs,writes,calls,form,dlg,panel,open,save}=await fixture(role,expired);
   await open('routing');
   if(role!=='Owner'||expired){
     assert.equal(dlg.open,false);assert.equal(calls.length,0);continue;
   }
   assert.ok(form.elements.mode&&form.elements.bills&&form.elements.primary);
   assert.doesNotMatch(panel.value,/My alerts|name="push"|Unread expense/);
   form.elements.mode.value='all';
   prefs.email=false; // Simulate the owner changing a personal choice elsewhere.
   await save();
   assert.deepEqual(writes,[{expected:{mode:'primary',primary:null,bills:null},changes:{mode:'all',primary:null,bills:null}}]);
   assert.equal(calls.length,2,'No intermediate read before writing');
   assert.equal(prefs.email,false);
   assert.equal(dlg.open,false);
 }
 for(const entry of ['bell','routing']){
   const stale=await fixture('Owner');
   await stale.open(entry);
   stale.form.elements.mode.value='all';
   stale.scope.w.paid_through='2021-01-01';
   await assert.rejects(stale.save(),/routing|active/i);
   assert.equal(stale.writes.length,0);
 }
 const other=await fixture('Reviewer');
 await other.open();
 other.ctx.data={...other.scope,w:{...other.scope.w,id:'other-company'}};
 await assert.rejects(other.save(),/current company/);
 assert.equal(other.writes.length,0);
 const retry=await fixture('Member');
 retry.ctx.offline=true;await retry.open();
 assert.match(retry.panel.value,/Try again/);
 retry.ctx.offline=false;await retry.click('refresh');
 assert.match(retry.panel.value,/My alerts/);
 const prior=retry.calls.length;
 await retry.click('clear');
 assert.equal(retry.calls.length,prior);
 retry.form.elements.push.checked=true;
 retry.ctx.offline=true;
 await assert.rejects(retry.save(),/offline/);
 assert.ok(retry.dlg.open&&retry.form.elements.push.checked&&!retry.panel.inert);
 retry.ctx.unsavedWork.canDismiss=()=>false;
 await retry.click('cancel');assert.ok(retry.dlg.open);
 retry.ctx.unsavedWork.canDismiss=()=>true;
 await retry.click('cancel');assert.equal(retry.dlg.open,false);
 assert.equal(retry.writes.length,0);
}
async function simultaneousEdits(){
 const absent=await fixture('Owner');
 absent.route.bills='saved-reviewer';
 await absent.open('bell');
 absent.form.elements.push.checked=true;
 await absent.save();
 assert.equal(absent.route.bills,'saved-reviewer','An unavailable Reviewer was silently replaced when saving Push');
 assert.deepEqual(absent.writes,[{expected:{push:false},changes:{push:true}}]);
 for(const entry of ['routing','bell']){
   const a=await fixture('Owner');
   await a.open(entry);
   a.form.elements.mode.value='all';
   a.ctx.atWrite=()=>{a.prefs.email=false;a.prefs.push=true;};
   await a.save();
   assert.equal(a.prefs.email,false,'Routing restored email after the owner disabled it on another device');
   assert.equal(a.prefs.push,true,'Routing disabled Push after the owner enabled it on another device');
   assert.equal(a.route.mode,'all');
   assert.deepEqual(Object.keys(a.writes[0].changes).sort(),['bills','mode','primary']);

   const b=await fixture('Owner');
   await b.open(entry);
   const other='another-reviewer';
   b.form.elements.mode.value='all';
   if(entry==='bell')b.form.elements.email.checked=false;
   b.route.bills=other;
   await assert.rejects(b.save(),/changed/i);
   assert.ok(b.dlg.open&&!b.panel.inert&&!b.reload.hidden);
   assert.equal(b.form.elements.mode.value,'all');
   assert.equal(b.route.mode,'primary');
   assert.equal(b.prefs.email,true);
   b.ctx.unsavedWork.canDismiss=()=>false;
   await b.click('reload');
   assert.equal(b.form.elements.mode.value,'all');
   b.ctx.unsavedWork.canDismiss=()=>true;
   b.ctx.offline=true;await b.click('reload');
   assert.ok(b.dlg.open&&!b.panel.inert&&!b.error.hidden);
   assert.equal(b.form.elements.mode.value,'all');
   b.ctx.offline=false;await b.click('reload');
   assert.equal(b.form.elements.bills.value,other);
   assert.equal(b.form.elements.mode.value,'primary');
   assert.equal(b.writes.length,1,'Reload must not write');
 }
 for(const entry of ['bell','personal']){
   const c=await fixture('Owner');
   await c.open(entry);
   c.form.elements.push.checked=true;
   c.ctx.atWrite=()=>{c.prefs.email=false;c.route.mode='all';};
   c.ctx.lost=true;
   await assert.rejects(c.save(),/Lost response/);
   assert.ok(c.dlg.open&&!c.panel.inert&&c.form.elements.push.checked);
   c.ctx.lost=false;await c.save();
   assert.deepEqual(c.writes,[0,1].map(()=>({expected:{push:false},changes:{push:true}})));
   assert.ok(!c.prefs.email&&c.prefs.push&&c.route.mode==='all');
 }
 for(const entry of ['personal','bell','routing']){
   const d=await fixture('Owner');
   await d.open(entry);await d.save();
   assert.equal(d.writes.length,0,'An unchanged form must not write');
 }
}
(async()=>{
 await simultaneousEdits();
 for(const role of ['Reviewer','Member','Viewer','Owner'])
   for(const expired of [false,true])
     for(const enabled of [false,true])
       for(const entry of ['personal','bell'])await test(role,expired,enabled,entry);
 await shortcuts();
 console.log('Business alert preferences survived push-only saves before and after expiry.');
 console.log('Business Settings isolated personal alerts from owner routing, preserved unread items and checked retries for every role.');
 console.log('Independent alert edits passed for Settings and the bell, including stale routing, offline reload and lost responses.');
})().catch(e=>{console.error(e);process.exitCode=1;});

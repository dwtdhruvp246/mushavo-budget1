'use strict';
// Exercise the real role loader before rendering the bell, including expired plans.
const fs=require('fs'),vm=require('node:vm'),path=require('path'),assert=require('node:assert/strict');
const dist=process.argv[2]||path.resolve(__dirname,'../dist');
async function test(priorRole,expired,enabled){
 const read=file=>fs.readFileSync(path.join(dist,file+'.js'),'utf8');
 const selected=read('shared');
 const roleModule=selected.slice(selected.indexOf('function readWorkspaceResource'),selected.indexOf('function loadWorkspaceResource'));
 const alertScope={userId:'fictional',w:{id:'office',owner_id:'owner',kind:'Business',paid_through:(expired?'2021':'2098')+'-01-01'}};
 const prefs={push:false,email:enabled,decisions:enabled,digest:enabled&&priorRole==='Reviewer'};
 let received;
 const form={elements:{}};
 const panel={isConnected:true,inert:false,setAttribute(){},querySelector:sel=>sel==='form'?form:{focus(){}},
   set innerHTML(html){this.value=html;for(const field of html.matchAll(/<input type="checkbox" name="(\w+)"( checked)?>/g)){
       form.elements[field[1]]={checked:!!field[2],focus(){}};
   }}
 };
 const dlg={open:false,querySelector:()=>panel};
 const ctx=vm.createContext({data:alertScope,session:{user:{id:alertScope.userId}},pageForms:new Map(),dlg,modal:()=>{dlg.open=true;},workspaceLabel:()=> 'Fictional business',safe:String,displayText:String,
   rpc:async(name,body)=>{
     if(name==='business_read_role'||name==='member_role')return priorRole;
     assert.equal(name,'business_notifications');
     if(body.p_preferences)received=body.p_preferences;
     return {items:[],preferences:prefs,actions:0,unread:0};
   },updateWorkspaceBadge(){},redirectSessionError(e){throw e},
   workspaceAccessLabel:w=>Date.parse(w.paid_through)<=Date.now()?'Expired':'Active'});
 vm.runInContext(roleModule+'\n'+read('business-notices'),ctx);
 alertScope.role=await ctx.readWorkspaceResource('role',alertScope);
 await vm.runInContext('businessNotices.open(data)',ctx);
 panel.onclick({target:{closest:()=>({dataset:{notices:'settings'}})}});
 await new Promise(done=>setImmediate(done));
 assert.equal(alertScope.role,expired?'Viewer':priorRole);
 assert.equal(!!form.elements.decisions,!expired);
 assert.equal(!!form.elements.digest,!expired&&priorRole==='Reviewer');
 form.elements.push.checked=true;
 await ctx.pageForms.get('biz-notices')(null,{},form);
 assert.deepEqual({...received},{...prefs,push:true},'Changing Push must preserve the other preferences');
}
(async()=>{
 for(const role of ['Reviewer','Member'])
   for(const expired of [false,true])
     for(const enabled of [false,true])await test(role,expired,enabled);
 console.log('Business alert preferences survived push-only saves before and after expiry.');
})().catch(e=>{console.error(e);process.exitCode=1;});

'use strict';
// Controls 5, 10–24, 31, 51, 61–63, 72–76, 94, 98–100, 104, 107–108, 112–113 and 119.
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const read=name=>fs.readFileSync(__dirname+'/../dist/'+name+'.js','utf8');
const src=read('shared'),start=src.indexOf('const accountClosure =');
assert.ok(start>0);
const handlers={},forms=new Map(),calls=[];
const session={user:{id:'owner',email:'owner@example.invalid'},access_token:'signed-in'};
const adminData={userId:'owner',role:'Finance'};
const close={disabled:false},status={},host={isConnected:true,contains:()=>true,querySelector:()=>null};
const dlg={open:false,querySelector:name=>name==='[data-close]'?close:host,addEventListener(){},removeEventListener(){}};
const escape=x=>String(x??'').replaceAll('<','&lt;').replaceAll('>','&gt;');
const payload={account:{signature:'account-bound',blockers:['Resolve a payment']},requests:[],workspaces:[
  {id:'family',name:'Example <script>',kind:'Family',signature:'family-bound',owned:true,members:[{id:'other',name:'Other'}]},
  {id:'member',name:'Customer',kind:'Business',signature:'member-only',owned:false,leave_blockers:[]}
]};
const ctx=vm.createContext({document:{addEventListener:(name,fn)=>handlers[name]=fn},session,adminData,pageForms:forms,dlg,
  safe:escape,form:(t,b)=>b,field:()=>'',q:path=>path,modal(){dlg.open=true;},
  rpc:async(name,body)=>{calls.push(name);if(name==='closure_admin')return [];return payload;},
  api:async(path,options)=>{calls.push(path);if(path.includes('token?')){session.user.id='changed';return {access_token:'extra',user:{id:'owner'}};}}});
vm.runInContext(src.slice(start)+'\nthis.openCentre=accountClosure.open',ctx);
const click=async(closure,key='')=>handlers.click({target:{closest:()=>({dataset:{closure,key}})}});
(async()=>{
  await ctx.openCentre(true);
  assert.equal(calls.length,0);
  await ctx.openCentre();
  assert.match(host.innerHTML,/Resolve a payment/);
  assert.doesNotMatch(host.innerHTML,/<script>|data-closure="account"/);
  assert.match(host.innerHTML,/data-closure="leave"/);
  await click('workspace','family');
  assert.match(host.innerHTML,/15 days/);
  assert.doesNotMatch(host.innerHTML,/Customer/);
  const f={elements:{password:{value:'example'}}};
  await assert.rejects(forms.get('closure-proof')('closure-proof',{reviewed:'on',password:'example'},f),/account changed/);
  assert.equal(f.elements.password.value,'');
  assert.equal(close.disabled,false);
  assert.deepEqual(calls,['closure_centre','/auth/v1/token?grant_type=password','/auth/v1/logout?scope=local']);
  assert.match(read('app'),/data-closure="open"/);
  assert.match(read('workspace-frame'),/data-closure="open"/);
  assert.match(read('family-hub'),/accountClosure.open/);
  assert.match(read('family-hub'),/cancel for 15 days/);
  assert.match(src,/Schedule deletion in 15 days/);
  assert.match(read('staff'),/data-closure="admin"/);
  if(process.argv.includes('--android')) {
    assert.match(read('transport'),/async function shareAccountData/);
    assert.match(read('transport'),/mushavo-data-/);
  } else assert.match(read('policy-content'),/manage=deletion/);
  console.log('Account closure controls passed for restricted staff, blockers, separate workspaces and stale confirmation.');
})().catch(e=>{console.error(e);process.exitCode=1;});

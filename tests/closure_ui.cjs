'use strict';
// Controls 5, 10–24, 31, 51, 61–63, 72–76, 94, 98–100, 104, 107–108, 112–113 and 119.
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const read=name=>fs.readFileSync(__dirname+'/../dist/'+name+'.js','utf8');
const src=read('shared'),start=src.indexOf('const accountClosure =');
assert.ok(start>0);
const handlers={},forms=new Map(),calls=[];
const session={user:{id:'owner',email:'owner@example.invalid'},access_token:'signed-in'};
const adminData={userId:'owner',role:'Finance'};
const close={disabled:false},status={focus(){}},host={isConnected:true,contains:()=>true,
  querySelector:name=>name==='[role=status]'?status:null};
const dlg={open:false,querySelector:name=>name==='[data-close]'?close:host,addEventListener(){},removeEventListener(){}};
const escape=x=>String(x??'').replaceAll('<','&lt;').replaceAll('>','&gt;');
const payload={account:{signature:'account-bound',blockers:['Resolve a payment']},requests:[],workspaces:[
  {id:'family',name:'Example <script>',kind:'Family',signature:'family-bound',owned:true,members:[{id:'other',name:'Other'}]},
  {id:'member',name:'Customer',kind:'Business',signature:'member-only',owned:false,leave_blockers:[]}
]};
const ctx=vm.createContext({document:{addEventListener:(name,fn)=>handlers[name]=fn},session,adminData,pageForms:forms,dlg,
  safe:escape,form:(t,b,label)=>b+'<button>'+label+'</button>',field:()=>'',q:path=>path,modal(){dlg.open=true;},
  rpc:async(name,body)=>{calls.push(name);if(name==='closure_admin')return [];return payload;},
  api:async(path,options)=>{calls.push(path);if(path.includes('token?')){session.user.id='changed';return {access_token:'extra',user:{id:'owner'}};}}});
vm.runInContext(src.slice(start)+'\nthis.openCentre=accountClosure.open',ctx);
const click=async(closure,key='')=>handlers.click({target:{closest:()=>({dataset:{closure,key}})}});
async function shortcuts(){
  const rpc=ctx.rpc, read=structuredClone(payload);
  const family={id:'family',kind:'Family',owner_id:'owner'},company={id:'member',kind:'Business',owner_id:'someone'};
  function visit(w){
    ctx.data={userId:'owner',w};ctx.workspaceVisit=(ctx.workspaceVisit||0)+1;
    dlg.open=false;host.innerHTML='';
  }
  let wait,release,shared=false;
  ctx.rpc=async name=>{
    calls.push(name);
    if(wait)await new Promise(resolve=>release=resolve);
    if(name==='closure_export')return {example:'my authorised data'};
    assert.equal(name,'closure_centre');
    return structuredClone(read);
  };
  visit({id:'private',kind:'Personal',owner_id:'owner'});
  await click('membership','private');
  assert.equal(dlg.open,false);
  await click('data');
  assert.deepEqual(calls,['closure_centre']);
  assert.match(host.innerHTML,/Save a private copy.*Download JSON/);
  assert.doesNotMatch(host.innerHTML,/Resolve a payment|data-closure="account"|Customer/);
  await click('back');assert.match(host.innerHTML,/Your requests.*Resolve a payment/);
  visit(family);await click('membership','member');await click('membership');
  assert.equal(dlg.open,false);
  await click('membership','family');
  assert.match(host.innerHTML,/Example &lt;script&gt;.*data-closure="transfer"/);
  assert.doesNotMatch(host.innerHTML,/Customer|data-closure="(workspace|account|leave)"/);
  await click('transfer','family');
  assert.match(host.innerHTML,/Choose a member.*Send verification code/);
  await click('back');assert.match(host.innerHTML,/Your requests/);
  read.requests=[{workspace_id:'family',kind:'transfer',status:'Awaiting acceptance'}];
  visit(family);await click('membership','family');
  assert.doesNotMatch(host.innerHTML,/data-closure="transfer"/);
  assert.match(host.innerHTML,/Back to requests/);
  read.requests=[];read.workspaces[0].members=[];
  visit(family);await click('membership','family');
  assert.match(host.innerHTML,/eligible member/);assert.doesNotMatch(host.innerHTML,/data-closure="transfer"/);
  visit(company);await click('membership','member');
  assert.match(host.innerHTML,/Customer.*data-closure="leave"/);
  assert.doesNotMatch(host.innerHTML,/Example|data-closure="(transfer|account|workspace)"/);
  await click('leave','member');assert.match(host.innerHTML,/lose access.*Send verification code/);
  read.workspaces[1].leave_blockers=['Resolve a reimbursement'];
  visit(company);await click('membership','member');
  assert.match(host.innerHTML,/Resolve a reimbursement/);assert.doesNotMatch(host.innerHTML,/data-closure="leave"/);
  await click('leave','member');assert.doesNotMatch(host.innerHTML,/Send verification code/);
  visit({...company,owner_id:'owner'});await click('membership','member');
  assert.doesNotMatch(host.innerHTML,/Customer|data-closure="(transfer|leave)"/);
  read.workspaces.pop();
  visit(company);await click('membership','member');
  assert.doesNotMatch(host.innerHTML,/Customer|Example|data-closure="(leave|transfer|account|workspace)"/);
  assert.match(host.innerHTML,/Back to requests/);
  wait=true;visit(family);const stale=click('membership','family');
  ctx.workspaceVisit++;release();await stale;
  assert.doesNotMatch(host.innerHTML,/Example|data-closure="transfer"/);
  visit(company);const changed=click('data');
  session.user.id='different';release();await changed;
  assert.doesNotMatch(host.innerHTML,/Save a private copy/);session.user.id='owner';
  assert.ok(calls.every(name=>name==='closure_centre'));
  wait=false;
  ctx.mobileTransport={shareAccountData:async(json,active)=>{assert.ok(active());shared=JSON.parse(json).example;}};
  visit(family);await click('data');
  assert.match(host.innerHTML,/Save or share JSON/);assert.equal(shared,false);
  await click('export');assert.equal(shared,'my authorised data');
  assert.equal(calls.filter(name=>name==='closure_export').length,1);
  delete ctx.mobileTransport;ctx.rpc=rpc;calls.length=0;dlg.open=false;host.innerHTML='';
}
(async()=>{
  await shortcuts();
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
  assert.match(read('app'),/params\.get\('manage'\)==='deletion'[^}]+return accountClosure\.open\(\)/);
  assert.match(read('family-hub'),/accountClosure.open/);
  assert.match(read('family-hub'),/cancel for 15 days/);
  assert.match(src,/Schedule deletion in 15 days/);
  assert.match(read('staff'),/data-closure="admin"/);
  if(process.argv.includes('--android')) {
    assert.match(read('transport'),/async function shareAccountData/);
    assert.match(read('transport'),/mushavo-data-/);
  } else assert.match(read('policy-content'),/manage=deletion/);
  console.log('Account closure controls passed for restricted staff, blockers, separate workspaces and stale confirmation.');
  console.log('Settings data review and membership shortcuts passed for fresh access, transfer, leave, blockers and stale requests.');
})().catch(e=>{console.error(e);process.exitCode=1;});

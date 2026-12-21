'use strict';
// Use the release scripts with a fictional workspace and an isolated network.
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const key='water/2026-11-12', requests=[];
const form={isConnected:true};
const dialog={open:false,innerHTML:'',showModal(){this.open=true;},close(){this.open=false;},
  querySelector:s=>s==='form'?form:{insertAdjacentHTML(){}},classList:{add(){}},addEventListener(){}};
const ctx=vm.createContext({
  navigator:{language:'en-GB'},Intl,Date,URL,URLSearchParams,
  document:{querySelector:s=>s==='#dialog'?dialog:{},addEventListener(){}},
  window:{MUSHAVO_CONFIG:{url:'https://mock.invalid',key:'mock'}},location:{pathname:'/workspace',search:'?tab=Dashboard'},
  localStorage:{getItem:()=>null},crypto:{randomUUID:()=>'fixture-id'},
  fetch:async(url,opt)=>{requests.push([new URL(url).pathname,JSON.parse(opt.body)]);return new Response(null,{status:204});}
});
const run=source=>vm.runInContext(source,ctx);
for(const file of ['currency-data','currency-core','runtime','currencies','workspace-frame','app','shared','exchange','command-center']) {
  run(fs.readFileSync('dist/'+file+'.js','utf8'));
}
const w={kind:'Personal',id:'home',owner_id:'person',currency:'USD',plan:'Personal'};
const water={id:'water',workspace_id:'home',name:'Water',currency:'USD',amount:'100',category:'Utilities',
  due_date:'2026-11-08',recurrence:'Once-off',plan_revision:2,installment_plan:{
    versions:[{starts:'2026-11-08',first_due:'2026-11-08',cadence:'Once-off',amount:'100'}],
    slots:[{nominal_due:'2026-11-08',effective_due:'2026-11-12',estimated:true,amount:'100'}]}};
const scope={w,userId:'person',spaces:[w],bills:[water],payments:[],role:'Owner'};
Object.assign(ctx,{fixture:scope,key,confirmation:form});
run("data=fixture;session={user:{id:'person'}};currency='USD';month='2026-11';notify=()=>{};");
const model="commandView=commandData(data,'person','2026-11','All statuses','2026-11-11')";
run(model);
const spotlight=run('commandSpotlight(commandView)');
assert.match(spotlight,/Estimate/);
assert.match(spotlight,/Confirm amount/);
assert.doesNotMatch(spotlight,/data-cc-record=/);
assert.match(run('commandDueDetails(commandView.next)'),/Confirm amount/);
ctx.location.search='?tab=Payments';
assert.match(run('paymentList()'),/Confirm amount/);
run("showDetail('water','2026-11-12')");
assert.match(dialog.innerHTML,/Confirm amount/);
assert.doesNotMatch(dialog.innerHTML,/data-form="record"/);
ctx.location.search='?tab=Dashboard';
run('commandRecord(commandView.next)');
assert.match(dialog.innerHTML,/Final amount/);
assert.doesNotMatch(dialog.innerHTML,/type="file"|Save payment/);
const submit=()=>run("pageForms.get('confirm-amount')('confirm-amount',{amount:'98.25'},confirmation)");
(async()=>{
  const revised=structuredClone(scope);
  const bill=revised.bills[0];
  bill.plan_revision++;
  Object.assign(bill.installment_plan.slots[0],{amount:'98.25',estimated:false});
  ctx.revised=revised;
  run('workspace=async()=>{workspaceVisit++;data=revised;'+model+';}');
  await submit();
  assert.equal(requests.length,1);
  assert.equal(requests[0][0],'/rest/v1/rpc/edit_installment');
  const edit=requests[0][1];
  assert.equal(edit.p_due,'2026-11-08');
  assert.equal(edit.p_action,'edit');
  assert.equal(edit.p_revision,2);
  assert.deepEqual(edit.p_values,{date:'2026-11-12',amount:'98.25',estimated:false});
  assert.match(dialog.innerHTML,/Save payment/);
  assert.match(dialog.innerHTML,/name="revision" value="3"/);
  assert.match(dialog.innerHTML,/98.25/);
  await assert.rejects(submit(),/current workspace|again/);
  assert.equal(requests.length,1);
  // The Payments tab also returns to a refreshed form, without a dashboard dependency.
  ctx.location.search='?tab=Payments';
  run("data=fixture;commandView=null;confirmInstallmentAmount(occurrence(data.bills[0],'2026-11-12'))");
  assert.doesNotMatch(dialog.innerHTML,/data-form="record"|type="file"/);
  await submit();
  assert.match(dialog.innerHTML,/data-form="record"/);
  assert.match(dialog.innerHTML,/name="due" value="2026-11-08"/);
  assert.match(dialog.innerHTML,/98.25/);
  // A competing refresh must never repopulate a payment form from stale data.
  run("data=fixture;confirmInstallmentAmount(occurrence(data.bills[0],'2026-11-12'));workspace=async()=>{workspaceVisit++;data=fixture;}");
  await submit();
  assert.equal(dialog.open,false);
  assert.ok(requests.every(([route])=>route.endsWith('/edit_installment')));
  ctx.location.search='?tab=Dashboard';
  const family={id:'family',kind:'Family',owner_id:'other',currency:'USD',paid_through:'2099-01-01'};
  ctx.house={...scope,w:family,role:'Viewer',bills:[{...water,workspace_id:'family',responsible:'other'}],roster:[]};
  run('data=house;'+model);
  assert.doesNotMatch(run('commandSpotlight(commandView)+commandDueDetails(commandView.next)'),/Confirm amount|data-cc-record=/);
  ctx.house.role='Owner';
  assert.match(run('commandWorkload(commandView)'),/Confirm amount/);
  run('commandRecord(commandView.next)');
  ctx.house.role='Viewer';
  await assert.rejects(submit(),/no longer have access/);
  assert.equal(requests.length,3);
  console.log('Estimated installments require a separate confirmation, preserve the original due date and reopen only the refreshed payment.');
})().catch(err=>{console.error(err);process.exitCode=1;});

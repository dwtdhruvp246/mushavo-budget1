'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const callbacks={};
const dialog={
  innerHTML:'',open:false,showModal(){this.open=true},close(){this.open=false},
  classList:{add(){},remove(){}},addEventListener(){},
  querySelector(){return {insertAdjacentHTML(){},textContent:''}}
};
const ctx=vm.createContext({navigator:{language:'en-GB'},Intl,Date,URL,URLSearchParams,
  document:{querySelector:selector=>selector==='#dialog'?dialog:{},addEventListener:(event,handler)=>{(callbacks[event]||=[]).push(handler)}},
  window:{MUSHAVO_CONFIG:{}},location:{pathname:'/workspace',search:''},
  localStorage:{getItem:()=>null},crypto:{randomUUID:()=>'fixture-key'}});
const run=source=>vm.runInContext(source,ctx);
for(const name of ['currency-data','currency-core','runtime','currencies','workspace-frame','app','shared','exchange','command-center']) {
  run(fs.readFileSync('dist/'+name+'.js','utf8'));
}
const w={id:'house',kind:'Family',name:'Home',owner_id:'mom',currency:'USD',paid_through:'2099-01-01'};
const home={id:'home1',kind:'Personal',owner_id:'me',currency:'USD'};
const schedule=(id,workspace_id,date,amount,extra={})=>({id,name:id,workspace_id,due_date:date,currency:'USD',
  category:'Housing',recurrence:'Once-off',interval_count:1,reminder:5,amount,...extra});
const pay=(bill_id,due_date,amount,extra={})=>({bill_id,due_date,amount,paid_date:due_date,method:'Cash',...extra});
const me={id:'me',name:'Liz',role:'Member',relationship:'Teen',colour:'#256d99'}, mom={id:'mom',name:'Liza',role:'Owner'};
const scope={w,spaces:[w,home],userId:'me',role:'Member',roster:[mom,me],
  bills:[schedule('rent','house','2026-10-01','10.50'),schedule('insurance','house','2026-11-05','7.50',{responsible:'me'}),
    schedule('next','house','2026-11-20','11.00',{responsible:'me'}),schedule('milk','house','2026-11-18','3.00'),
    schedule('January','house','2027-01-31','4.00',{recurrence:'Monthly'}),schedule('inactive','house','2026-11-18','400',{paused:true})],
  payments:[pay('insurance','2026-11-05','2.50'),pay('milk','2026-11-18','3',{payer_name:'Liza'})],
  commandPersonal:{w:home,bills:[schedule('toll','home1','2026-11-30','8.00'),
    schedule('foreign','different','2026-11-18','1000'),schedule('paused by plan','home1','2026-11-18','115',{plan_paused:true})],payments:[]}};
ctx.fixture=scope;
run("data=fixture;session={user:{id:'me',email:'liz@example.invalid'}};currency='USD';month='2026-11'");
const view=(status='All statuses')=>run("commandData(data,'me','2026-11',"+JSON.stringify(status)+",'2026-11-18')");
let model=view();
assert.deepEqual(Array.from(model.groups[0],o=>o.b.id),['insurance','next','toll','milk']);
assert.deepEqual(Array.from(model.previous,o=>o.b.id),['rent']);
assert.equal(model.groups.length,7);
assert.equal(model.groups[3][0].d,'2027-02-28');
assert.equal(model.workloads.get('mom').length,2);
assert.equal(model.workloads.get('me').length,2);
assert.equal(model.byId.has('foreign/2026-11-18'),false);
assert.equal(model.byId.has('paused by plan/2026-11-18'),false);
assert.equal(model.next.b.id,'rent','The oldest unpaid occurrence is the next bill, including previous months');
assert.equal(view('Partial').next.b.id,'insurance','The next bill respects the status filter');
assert.deepEqual(Array.from(view('Overdue').groups[0],o=>o.b.id),['insurance'],'A late part-payment belongs to Overdue too');
assert.equal(model.groups[0][0].overdue,true);
assert.equal(model.groups[0][0].left,'5.00');
assert.equal(view('Paid').next,null,'An unpaid bill must not be promoted under the Paid filter');
ctx.model=model;
const metrics=run('commandMetrics(model)');
assert.match(metrics,/19% paid this month/);
assert.match(metrics,/Overdue<\/span><strong>2</);
assert.match(metrics,/Assigned to me<\/span><strong>3</);
assert.equal(run("commandTotals(model.groups[0]).display('due')"),run("money('29.50','USD')"));
assert.equal(run("commandTotals(model.attention).display('remaining')"),run("money('34.50','USD')"));
assert.match(run("commandDueRow(model.groups[0].at(-1))"),/Paid by Liza/);
assert.match(run("commandDueDetails(model.groups[0][0])"),/Record payment/);
assert.ok(run("commandDueDetails(model.groups[0][0])").includes('<dt>Amount due</dt><dd>'+run("money('7.50','USD')")+'</dd>'));
assert.match(run("commandDueDetails(model.groups[0].at(-1))"),/Paid in full/);
const workload=run('commandWorkload(model)');
assert.match(run('commandDueRow(model.groups[0][0])'),/Partial · Overdue/);
assert.ok(run('commandDueRow(model.groups[0][0])').includes(run("money('5.00','USD')")+' left'));
assert.match(run('commandDueDetails(model.groups[0][0])'),/Partial · Overdue/);
assert.match(run("commandSpotlight(commandData(data,'me','2026-11','Partial','2026-11-18'))"),/Partial · Overdue/);
assert.match(workload,/insurance<\/b><small>2026-11-05 · Partial · Overdue/);
assert.ok(workload.includes(run("money('5.00','USD')")+' outstanding'));
assert.equal((workload.match(/1 overdue/g)||[]).length,2,'Each responsible member has one overdue bill');
assert.match(workload,/Next.*rent/);
assert.match(workload,/#256d99/);
assert.match(workload,/Teen/);
const familyDashboard=run('commandCenter()');
checkDashboardTools(familyDashboard);
assert.match(familyDashboard,/class="cc-schedule-head"[^>]*><h2>Bill schedule<\/h2><button[^>]*data-planner="targets"/);
assert.match(familyDashboard,/data-cc-member="mom"/);
assert.match(familyDashboard,/data-cc-record="rent\/2026-10-01"/);
run('data={...fixture,bills:[],payments:[],commandPersonal:null}');
const emptyFamily=run('commandCenter()');
run('data=fixture');
checkDashboardTools(emptyFamily);
assert.match(emptyFamily,/Schedule your first bill/);
assert.match(familyDashboard,/Totals include your Personal bills/);
const paidOnly=view('Paid');
assert.deepEqual(Array.from(paidOnly.groups[0],o=>o.b.id),['milk'],'The schedule narrows to paid bills');
assert.deepEqual(Array.from(paidOnly.previous,o=>o.b.id),['rent'],'Earlier unpaid bills remain separate');
assert.ok(paidOnly.byId.has('rent/2026-10-01'),'An earlier unpaid bill remains actionable');
assert.ok(paidOnly.byId.has('insurance/2026-11-05'),'Family assignments still resolve while the schedule is filtered');
for (const status of ['Paid','Overdue','Upcoming','Partial','Due soon']) {
  ctx.filtered=view(status);
  assert.equal(run('commandMetrics(filtered)'),metrics,status+' must preserve the unfiltered USD 29.50 due, 19% paid and USD 34.50 outstanding');
  assert.equal(run('commandWorkload(filtered)'),workload,status+' must preserve the full Family assignments');
}
const filteredFamily=run("filter='Paid';commandCenter()");
assert.match(filteredFamily,/status filter keeps totals and earlier unpaid bills unchanged/);
assert.match(filteredFamily,/No matching payments/);
run("filter='All statuses'");
assert.doesNotMatch(run("commandCenter()"),/status filter keeps/);
// This preference belongs only to the viewer and that particular Family.
assert.match(familyDashboard,/data-cc-scope="combined" aria-pressed="true"[^>]*>Family \+ my bills/);
assert.match(familyDashboard,/data-cc-scope="family" aria-pressed="false"[^>]*>Family only/);
assert.doesNotMatch(emptyFamily,/data-cc-scope/,'No personal workspace is available to combine');
const storedScopes=new Map();
ctx.sessionStorage={getItem:key=>storedScopes.get(key)??null,setItem:(key,val)=>storedScopes.set(key,val)};
run("const realRedraw=drawWorkspace;drawWorkspace=()=>commandCenter();filter='Paid';commandCenter()");
function chooseScope(value) {
  const btn={dataset:{ccScope:value}};
  callbacks.click.at(-1)({target:{closest:()=>btn}});
}
chooseScope('family');
assert.equal(storedScopes.size,1);
assert.equal(run('filter'),'Paid');
assert.equal(run('month'),'2026-11');
const familyOnly=run("commandCenter()");
assert.match(familyOnly,/data-cc-scope="family" aria-pressed="true"/);
assert.doesNotMatch(familyOnly,/Totals include your Personal bills|Next personal bill/);
assert.match(familyOnly,/26% paid this month/);
assert.ok(familyOnly.includes(run("money('21.50','USD')")));
assert.ok(familyOnly.includes(run("money('26.50','USD')")));
assert.match(familyOnly,/Assigned to me<\/span><strong>2</);
for (const status of ['All statuses','Paid','Overdue','Upcoming','Partial','Due soon']) {
  ctx.filtered=view(status);
  assert.match(run('commandMetrics(filtered)'),/26% paid this month/);
  assert.equal(ctx.filtered.byId.has('toll/2026-11-30'),false);
  assert.equal(run('commandWorkload(filtered)'),workload);
}
const extra=scope.commandPersonal;
extra.bills.push(schedule('early','home1','2026-09-01','1'),schedule('later','home1','2027-02-01','1'),
  schedule('retired','home1','2026-11-01','10',{paused:true}));
extra.payments.push(pay('retired','2026-11-01','3'));
const justFamily=view();
assert.deepEqual(Array.from(justFamily.previous,x=>x.b.id),['rent']);
assert.equal(justFamily.next.b.id,'rent');
assert.equal(justFamily.inactiveHistory.length,0);
assert.equal(justFamily.byId.has('later/2027-02-01'),false);
run("data={...fixture,bills:[],payments:[]};filter='All statuses'");
const emptyFamilyOnly=run('commandCenter()');
assert.match(emptyFamilyOnly,/Schedule your first bill/);
assert.match(emptyFamilyOnly,/data-cc-scope="combined" aria-pressed="false"/,'Empty Family must still allow switching back');
run("data={...fixture,w:{...fixture.w,id:'another-family'}}");
assert.match(run('commandCenter()'),/Next personal bill/,'A second Family starts with the combined view');
run("data={...fixture,userId:'guest',commandPersonal:{...fixture.commandPersonal,w:{...fixture.commandPersonal.w,owner_id:'guest'}}};session.user.id='guest'");
assert.match(run('commandCenter()'),/Next personal bill/,'Another account has its own preference');
run("data=fixture;session.user.id='me';commandCenter()");
assert.equal(run('commandView.next.b.id'),'rent','Reopening the first Family restores its own choice');
chooseScope('combined');
assert.equal(run('commandView.next.b.id'),'early');
assert.equal(run('commandView.inactiveHistory.length'),1);
assert.ok(run("commandView.byId.has('later/2027-02-01')"));
extra.bills.splice(-3);extra.payments.pop();
ctx.restored=view();assert.equal(run('commandMetrics(restored)'),metrics);
run('drawWorkspace=realRedraw');
scope.commandPersonal.w={...home,owner_id:'other'};
assert.doesNotMatch(run('commandCenter()'),/Totals include your Personal bills/);
assert.ok(run('commandCenter()').includes(run("money('21.50','USD')")),'Ignore a different owner’s Personal bill');
scope.commandPersonal.w=home;
scope.bills.push(schedule('later late','house','2026-11-12','20'));
assert.deepEqual(Array.from(view().groups[0].slice(0,2),o=>o.b.id),['insurance','later late'],'The oldest overdue balance comes first even when partly paid');
scope.bills.pop();
const retired=schedule('retired','house','2026-11-01','100',{paused:true,responsible:'me'});
scope.bills.push(retired);
scope.payments.push(pay('retired','2026-11-01','40'),pay('retired','2026-11-01','10',{voided_at:'2026-11-10'}));
const archivedView=view();
ctx.archivedView=archivedView;
const archivedMetrics=run('commandMetrics(archivedView)');
ctx.filtered=view('Paid');
assert.equal(run('commandMetrics(filtered)'),archivedMetrics,'Status filtering must preserve partial payment history for retired schedules');
assert.equal(archivedView.inactiveHistory[0].overdue,false,'A historical partial balance is outside active overdue status');
assert.equal(run('occurrenceStatusLabel(archivedView.inactiveHistory[0])'),'Partial · Schedule removed');
assert.ok(archivedMetrics.includes("title=\""+run("money('129.50','USD')")+"\""),'Monthly due includes the retired recorded installment once');
assert.match(archivedMetrics,/35% paid this month/,'Recorded partial payments contribute to the monthly progress');
assert.match(archivedMetrics,/Overdue<\/span><strong>2</,'Retired installments never raise overdue alerts');
assert.equal(archivedView.byId.has('retired/2026-11-01'),false,'No schedule action for retired installments');
assert.equal(archivedView.workloads.get('me').length,2);
assert.equal(view('Overdue').groups[0].length,1);
retired.paused=false;retired.plan_paused=true;
const pausedView=view();
ctx.pausedView=pausedView;
assert.equal(run('commandMetrics(pausedView)'),archivedMetrics,'Read-only plan pauses preserve only recorded dues and payments');
assert.equal(pausedView.inactiveHistory[0].overdue,false);
assert.equal(run('occurrenceStatusLabel(pausedView.inactiveHistory[0])'),'Partial · Paused by plan');
assert.equal(pausedView.byId.has('retired/2026-11-01'),false,'A plan pause keeps paid history outside active bills');
scope.bills.pop();scope.payments.splice(-2);
scope.payments.push(pay('rent','2026-10-01','10.50'));
assert.equal(view('Paid').previous.length,0,'Recording an installment clears the fully paid earlier occurrence');
scope.payments.push(pay('insurance','2026-11-05','5'),pay('next','2026-11-20','3'));
assert.equal(view('Overdue').groups[0].length,0,'Settling the late balance clears the overdue count');
assert.deepEqual(Array.from(view('Partial').groups[0],o=>o.b.id),['next'],'Future partial payments remain in Partial');
assert.equal(view('Partial').groups[0][0].overdue,false);
assert.equal(run("commandData(data,'me','2026-11','Partial','2026-11-20').next.overdue"),false,'A balance becomes late the day after it is due');
scope.payments.splice(-2);
w.paid_through=null;
assert.equal(run('commandCanWrite(data.w)'),false,'A shared workspace without a current term is read-only');
w.paid_through='2099-01-01';
scope.role='Viewer';
assert.doesNotMatch(run("commandDueDetails(model.groups[0][0])"),/data-cc-(edit|record)/);
assert.match(run("commandSpotlight(model)"),/data-cc-view="rent\/2026-10-01"/,'A Family viewer can inspect the highlighted bill without recording a payment');
assert.match(run("commandDueDetails(model.groups[0][2])"),/data-cc-record/,'Personal owner may still record their own payment');
scope.role='Member';
scope.commandPersonal.w={...home,owner_id:'other'};
assert.equal(view().byId.has('toll/2026-11-30'),false,'A foreign Personal workspace is discarded even if supplied accidentally');
scope.commandPersonal.w=home;
scope.roster=[me];
assert.ok(view().workloads.get('household'),'Removed owner falls back to household account');
scope.roster=[me,mom];
scope.bills.push(schedule('yen','house','2026-11-25','100',{currency:'JPY'}));
model=view();ctx.model=model;
assert.equal(run("commandTotals(model.groups[0]).remaining"),null);
assert.equal(run("commandTotals(model.groups[0]).percent"),20,'Missing mixed rates use the proportion of fully paid occurrences');
scope.rateSnapshot={base:'USD',as_of:'2024-01-01',rates:{JPY:'100'}};
assert.equal(run("commandTotals(model.groups[0]).display('due')"),run("money('30.50','USD')"));
scope.bills=[schedule('old','house','2023-01-31','10',{recurrence:'Every N months',interval_count:3})];
assert.equal(view().previous[0].d,'2023-01-31');
assert.ok(view().previous.some(item=>item.d==='2023-04-30'));
scope.w=home;scope.bills=[schedule('foo','home1','2026-11-18','20')];scope.payments=[];
model=view();ctx.model=model;
assert.equal(model.workloads.size,0);
assert.match(run('commandMetrics(model)'),/Bills left<\/span><strong>1/);
const checkedPersonal=run('commandCenter()');
assert.doesNotMatch(checkedPersonal,/Totals include your Personal bills|data-cc-scope/);
function checkDashboardTools(markup) {
  assert.doesNotMatch(markup,/Will I have enough until payday|Check forecast|data-planner="forecast"|cc-tools/i);
  assert.equal((markup.match(/data-planner="targets"/g)||[]).length,1,'Keep one entry to set-aside targets');
}
checkDashboardTools(checkedPersonal);
assert.doesNotMatch(checkedPersonal,/Member workload|cc-workload|No assigned dues|Command center/);
assert.ok(checkedPersonal.indexOf('cc-spotlight') < checkedPersonal.indexOf('class="cc-controls"'),'The next payment comes before filters in keyboard and reading order');
assert.match(checkedPersonal,/data-cc-record="foo\/2026-11-18"/);
const existingBills=scope.bills;
scope.bills=[schedule('paused','home1','2026-03-01','15',{paused:true})];
assert.doesNotMatch(run('commandCenter()'),/Schedule your first bill/,'A hidden schedule still counts as history');
scope.bills=[schedule('outside','home1','2031-03-01','15')];
assert.doesNotMatch(run('commandCenter()'),/Schedule your first bill/,'A future schedule outside the view still counts as history');
scope.bills=[];
const emptyPersonal=run('commandCenter()');
checkDashboardTools(emptyPersonal);
assert.match(emptyPersonal,/<button[^>]*data-cc-schedule[^>]*>Schedule your first bill<\/button>/);
assert.doesNotMatch(emptyPersonal,/class="cc-metrics"|data-cc-add|data-cc-future/,'A new account has one primary action and no redundant zero summaries');
scope.w={...home,suspended:true};
assert.doesNotMatch(run('commandCenter()'),/data-cc-(schedule|purchase|add)/,'A read-only empty workspace has no write actions');
scope.w=home;scope.bills=existingBills;
run('commandChoices()');
assert.match(dialog.innerHTML,/What would you like to record/);
assert.match(dialog.innerHTML,/data-cc-existing=""/);
assert.match(dialog.innerHTML,/Record a bill payment/);
assert.match(dialog.innerHTML,/Record a one-time purchase/);
run('commandSchedule()');
for(const label of ['Workspace','Bill name','Amount due','Schedule starts','Due day','Remind days before','Notes','Save bill']) assert.ok(dialog.innerHTML.includes(label));
assert.match(dialog.innerHTML,/href="\/workspace\?workspace=home1&amp;tab=Settings&amp;reminders=verify" target="_blank"/);
assert.match(dialog.innerHTML,/data-preferred="USD" data-budget-only/,'A default-only Personal budget must not show all currencies');
for (const key of ['recurrence','interval_count','reminder']) {
  assert.ok(dialog.innerHTML.includes('data-bill-help="'+key+'"'));
}
home.additional_currencies=['ZAR','USD','BWP'];
run('commandSchedule()');
assert.match(dialog.innerHTML,/data-preferred="USD,BWP,ZAR" data-budget-only/);
ctx.legacyBill={space:home,b:schedule('legacy','home1','2026-12-01','1000',{currency:'JPY'})};
run('commandSchedule(legacyBill)');
assert.match(dialog.innerHTML,/data-selected="JPY" data-preferred="USD,BWP,ZAR" data-budget-only/,'Editing preserves an existing bill without offering retired currencies to new schedules');
assert.match(run('billCurrencyPicker(fixture.w,"JPY")'),/data-selected="USD"/,'Switching to Personal resets a currency outside the budget');
assert.match(run('billCurrencyPicker(fixture.w,"ZAR")'),/data-selected="ZAR"/,'Switching to Personal preserves a compatible currency');
scope.w=w;
run('commandSchedule()');
assert.doesNotMatch(dialog.innerHTML,/data-budget-only/,'Family schedules retain the global picker');
scope.w=home;
delete home.additional_currencies;
run('commandPurchase()');
assert.doesNotMatch(dialog.innerHTML,/data-budget-only/,'Purchases retain the global picker');
for(const label of ['Record a one-time purchase','Purchase name','Paid by','Payment date','Receipt or proof (optional)','Save purchase']) assert.ok(dialog.innerHTML.includes(label));
run('commandRecord(model.groups[0][0])');
for(const label of ['Pay in full','Partial payment','Save payment','readonly data-money']) assert.ok(dialog.innerHTML.includes(label));
const apiCalls=[];
ctx.window.MUSHAVO_CONFIG.url='https://fixture.invalid';
ctx.window.MUSHAVO_CONFIG.key='public';
ctx.fetch=async(url,opts)=>{
  apiCalls.push([new URL(url).pathname,JSON.parse(opts.body)]);
  return new Response(null,{status:204});
};
run('commandView=model;workspace=async()=>{};notify=()=>{}');
const form={dataset:{},elements:{file:{files:[]}}};ctx.f=form;
async function submit(name,v){
  ctx.v=v; await run("commandSave("+JSON.stringify(name)+",v,f)");
}
(async()=>{
  let destination;
  ctx.navigate=(id,section,options)=>{destination=[id,section,options.userNavigation]};
  run('switchToWorkspaceScreen=navigate');
  await callbacks.click.at(-1)({target:{closest:()=>({dataset:{ccExisting:''}})}});
  assert.deepEqual(destination,[home.id,'Payments',true]);
  assert.equal(run('month'),'2026-11','Choosing a bill keeps the selected month');
  const record={key:'key',bill:'foo',due:'2026-11-18',workspace:home.id,date:'2026-11-18',amount:'1.00',notes:'train',method:'Card'};
  await submit('cc-record',record);
  assert.equal(apiCalls[0][0],'/rest/v1/rpc/record_payment');
  assert.equal(apiCalls[0][1].p_due,record.due);
  assert.equal(apiCalls[0][1].p_notes,'train');
  form.dataset={}; await submit('cc-purchase',{...record,name:'Fare',currency:'USD',category:'Transport'});
  assert.equal(apiCalls[1][0],'/rest/v1/rpc/record_purchase');
  assert.ok(apiCalls.every(([url])=>!url.includes('cash')),'Recording a purchase never writes a movement');
  form.dataset={};
  const scheduleInput={...record,edit:'no',name:'Fare',start:'2026-11',day:5,recurrence:'Monthly',reminder:3};
  await assert.rejects(submit('cc-schedule',scheduleInput),/current workspace/,'A schedule must be opened in the active workspace');
  const queryDialog=dialog.querySelector;
  dialog.querySelector=selector=>selector==='form'?form:queryDialog(selector);
  run('commandView=undefined; commandSchedule()');
  await submit('cc-schedule',scheduleInput);
  assert.equal(apiCalls[2][1].p_due,'2026-11-05');
  run('commandSchedule(legacyBill)');
  run('data={...fixture}');
  await assert.rejects(submit('cc-schedule',scheduleInput),/current workspace/,'Changing workspaces invalidates an open schedule');
  run('data=fixture');
  await assert.rejects(submit('cc-schedule',{...record,recurrence:'Every N days',start:'2026-02',day:31}),/starting month/);
  await submit('cc-schedule',{...record,recurrence:'Monthly',start:'2026-02',day:31});
  assert.equal(apiCalls.at(-1)[1].p_due,'2026-02-28');
  assert.equal(apiCalls.at(-1)[1].p_day,31);
  run('commandView=model');
  assert.equal(run("monthDates({due_date:'2026-02-28',schedule_day:31,recurrence:'Monthly'},'2026-03')[0]"),'2026-03-31');
  form.elements.file.files=[{size:10485761,type:'image/jpeg'}];form.dataset={};
  await assert.rejects(submit('cc-purchase',record),/10 MiB/);
  assert.equal(apiCalls.length,4,'An invalid receipt must not commit a payment');
  form.elements.file.files=[{size:15,type:'image/jpeg'}];form.dataset={};
  form.querySelectorAll=()=>[];
  form.querySelector=()=>({});
  const recovery=[];
  let attachFailures=1;
  ctx.fetch=async(url,opts)=>{
    const pathname=new URL(url).pathname;
    recovery.push(pathname);
    if(pathname.endsWith('/attach_proof') && attachFailures-->0)throw Error('Interrupted response');
    return new Response(null,{status:204});
  };
  await assert.rejects(submit('cc-purchase',record),/payment was saved/);
  await submit('cc-purchase',record);
  assert.deepEqual(recovery,['/rest/v1/rpc/record_purchase','/storage/v1/object/payment-proofs/key/fixture-key','/rest/v1/rpc/attach_proof','/rest/v1/rpc/attach_proof'],
    'A failed receipt link reuses the uploaded proof without repeating the financial write');
  const attempts=[];
  let uuid=0;
  ctx.crypto.randomUUID=()=>String(++uuid);
  ctx.f={};ctx.proof={size:20,type:'image/png'};
  ctx.fetch=async(url,opts)=>{
    const path=new URL(url).pathname;
    attempts.push([path,opts.method]);
    if(attempts.length===1)throw Error('Lost upload response');
    if(attempts.length===2)return Response.json({error:'Duplicate',message:'The resource already exists'},{status:400});
    return new Response(null,{status:204});
  };
  await assert.rejects(run("attachPaymentReceipt(f,'key',proof)"),/Lost upload response/);
  await run("attachPaymentReceipt(f,'key',proof)");
  assert.deepEqual(attempts.map(([path])=>path),['/storage/v1/object/payment-proofs/key/1','/storage/v1/object/payment-proofs/key/1','/rest/v1/rpc/attach_proof']);
  attempts.length=0;
  ctx.fetch=async(url,opts)=>{
    const path=new URL(url).pathname;
    attempts.push([path,opts.method,opts.body]);
    if(path.endsWith('attach_proof'))return Response.json({code:'MB409',message:'Another receipt is already attached.'},{status:400});
    return new Response(null,{status:204});
  };
  await assert.rejects(run("attachPaymentReceipt(f,'key',proof)"),err=>err.code==='MB409');
  assert.deepEqual(attempts.map(([path,method])=>[path,method]),[['/rest/v1/rpc/attach_proof','POST'],['/storage/v1/object/payment-proofs','DELETE']]);
  assert.deepEqual(JSON.parse(attempts[1][2]),{prefixes:['key/1']});
  await assert.rejects(run("uploadReceipt(f,'billing-proofs','buyer/request',{size:0,type:'application/pdf'})"),/10 MiB/);
  console.log('Dashboard months, multi-currency totals, Family privacy, workload, due statuses and payment form writes passed.');
})().catch(error=>{console.error(error);process.exitCode=1});

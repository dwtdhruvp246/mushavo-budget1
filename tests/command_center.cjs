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
for(const name of ['currency-data','currency-core','runtime','currencies','app','shared','exchange','command-center']) {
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
assert.equal(view('Paid').next,null,'An unpaid bill must not be promoted under the Paid filter');
ctx.model=model;
const metrics=run('commandMetrics(model)');
assert.match(metrics,/19% paid this month/);
assert.match(metrics,/Overdue<\/span><strong>1</);
assert.match(metrics,/Assigned to me<\/span><strong>3</);
assert.equal(run("commandTotals(model.groups[0]).display('due')"),run("money('29.50','USD')"));
assert.equal(run("commandTotals(model.attention).display('remaining')"),run("money('34.50','USD')"));
assert.match(run("commandDueRow(model.groups[0].at(-1))"),/Paid by Liza/);
assert.match(run("commandDueDetails(model.groups[0][0])"),/Record payment/);
assert.match(run("commandDueDetails(model.groups[0].at(-1))"),/Paid in full/);
const workload=run('commandWorkload(model)');
assert.match(workload,/Next.*rent/);
assert.match(workload,/#256d99/);
assert.match(workload,/Teen/);
assert.equal(view('Paid').attention.length,2,'A status filter leaves previous unpaid actionable');
scope.payments.push(pay('rent','2026-10-01','10.50'));
assert.equal(view('Paid').previous.length,0,'Recording an installment clears the fully paid earlier occurrence');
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
assert.doesNotMatch(checkedPersonal,/Member workload|cc-workload|No assigned dues|Command center/);
assert.ok(checkedPersonal.indexOf('cc-spotlight') < checkedPersonal.indexOf('class="cc-controls"'),'The next payment comes before filters in keyboard and reading order');
assert.match(checkedPersonal,/data-cc-record="foo\/2026-11-18"/);
const existingBills=scope.bills;
scope.bills=[schedule('paused','home1','2026-03-01','15',{paused:true})];
assert.doesNotMatch(run('commandCenter()'),/Schedule your first bill/,'A hidden schedule still counts as history');
scope.bills=[schedule('outside','home1','2031-03-01','15')];
assert.doesNotMatch(run('commandCenter()'),/Schedule your first bill/,'A future schedule outside the view still counts as history');
scope.bills=[];
assert.match(run('commandCenter()'),/<button[^>]*data-cc-schedule[^>]*>Schedule your first bill<\/button>/);
assert.doesNotMatch(run('commandCenter()'),/class="cc-metrics"|data-cc-add|data-cc-future/,'A new account has one primary action and no redundant zero summaries');
scope.w={...home,suspended:true};
assert.doesNotMatch(run('commandCenter()'),/data-cc-(schedule|purchase|add)/,'A read-only empty workspace has no write actions');
scope.w=home;scope.bills=existingBills;
run('commandChoices()');
assert.match(dialog.innerHTML,/What would you like to record/);
assert.equal((dialog.innerHTML.match(/>Continue<\/button>/g)||[]).length,2);
run('commandSchedule()');
for(const label of ['Workspace','Bill name','Amount due','Schedule starts','Due day','Remind days before','Notes','Save bill']) assert.ok(dialog.innerHTML.includes(label));
run('commandPurchase()');
for(const label of ['Payment name','Paid by','Payment date','Receipt or proof (optional)','Save completed payment']) assert.ok(dialog.innerHTML.includes(label));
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
  const record={key:'key',bill:'foo',due:'2026-11-18',workspace:home.id,date:'2026-11-18',amount:'1.00',notes:'train',method:'Card'};
  await submit('cc-record',record);
  assert.equal(apiCalls[0][0],'/rest/v1/rpc/record_payment');
  assert.equal(apiCalls[0][1].p_due,record.due);
  assert.equal(apiCalls[0][1].p_notes,'train');
  form.dataset={}; await submit('cc-purchase',{...record,name:'Fare',currency:'USD',category:'Transport'});
  assert.equal(apiCalls[1][0],'/rest/v1/rpc/record_purchase');
  assert.ok(apiCalls.every(([url])=>!url.includes('cash')),'Recording a purchase never writes a movement');
  form.dataset={}; await submit('cc-schedule',{...record,edit:'no',name:'Fare',start:'2026-11',day:5,recurrence:'Monthly',reminder:3});
  assert.equal(apiCalls[2][1].p_due,'2026-11-05');
  await assert.rejects(submit('cc-schedule',{...record,recurrence:'Every N days',start:'2026-02',day:31}),/starting month/);
  await submit('cc-schedule',{...record,recurrence:'Monthly',start:'2026-02',day:31});
  assert.equal(apiCalls.at(-1)[1].p_due,'2026-02-28');
  assert.equal(apiCalls.at(-1)[1].p_day,31);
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

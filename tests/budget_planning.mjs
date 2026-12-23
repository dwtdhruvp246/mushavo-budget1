import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {csvRows,mappedStatement,statementRequest} from '../workers/statement-import.mjs';
import {unsubscribe} from '../workers/reminder-unsubscribe.mjs';
import {runReminderJob} from '../supabase/functions/bill-reminders/delivery.mjs';

const realCsv='\ufeffDate;Description;Debit;Credit;Fee;Currency;ID\r\n31/01/2028;"Food; market";200,00;;5,00;ZAR;ABC\r\n01/02/2028;"Mobile ""credit""";;320,25;0,00;ZAR;DEF';
const map={date:0,description:1,debit:2,credit:3,fee:4,currency:5,provider:6};
const settings={separator:';',date:'DMY',decimal:',',fees:'separate',stableIds:true};
const rows=mappedStatement(csvRows(realCsv,';'),map,settings,'ZAR',2);
assert.deepEqual(rows.map(r=>[r.date,r.net,r.fee,r.provider_id]),[['2028-01-31','-205.00','5.00','ABC'],['2028-02-01','320.25','0.00','DEF']]);
assert.equal(rows[1].description,'Mobile "credit"');
assert.throws(()=>mappedStatement(csvRows(realCsv.replace('31/01','31/02'),';'),map,settings,'ZAR',2),/calendar date/);
assert.throws(()=>mappedStatement(csvRows(realCsv,';'),map,settings,'JPY',0),/precision/);
assert.throws(()=>csvRows('a,b\n"x,y'),/quoted/);
assert.equal(mappedStatement(csvRows('d,n,v\n2028-01-01,Exact,999999999999.123'),{date:0,description:1,net:2},{date:'YMD',decimal:'.'},'KWD',3)[0].net,'999999999999.123');

const uid='76500000-0000-4000-a000-000000000010',config={url:'https://project.fixture.invalid',key:'fixture-public'};
let staged;
const fileApi=async(url,opts)=>{
  assert.equal(opts.headers.Authorization,'Bearer owner');
  if(url.includes('/accounts?'))return Response.json([{id:uid,currency:'ZAR',archived:false}]);
  if(url.endsWith('/currency_scale'))return Response.json(2);
  assert.ok(url.endsWith('/stage_statement')); staged=JSON.parse(opts.body);return Response.json(uid);
};
const postFile=(body,bearer)=>new Request('https://fixture.invalid/api/statement-import',{method:'POST',headers:bearer?{Authorization:'Bearer owner'}:{},body:JSON.stringify(body)});
assert.equal((await statementRequest(postFile({},false),config,fileApi)).status,401);
assert.deepEqual(await (await statementRequest(postFile({account:uid,id:uid,source:'Test Wallet',map,settings,csv:realCsv},true),config,fileApi)).json(),{batch:uid});
let offCalls=0;
const off='https://fixture.invalid/api/reminders/unsubscribe?key='+uid;
const disable=async(url,opts)=>{offCalls++;assert.equal(JSON.parse(opts.body).p_key,uid);return new Response(null,{status:204});};
assert.equal((await unsubscribe(new Request(off),config,disable)).status,200);assert.equal(offCalls,0);
assert.equal((await unsubscribe(new Request(off,{method:'POST'}),config,disable)).status,200);assert.equal(offCalls,1);
assert.equal(staged.p_rows[0].net,'-205.00');assert.match(staged.p_digest,/^[\da-f]{64}$/);assert.equal(staged.csv,undefined);

const listeners={};
const context=vm.createContext({console,URL,URLSearchParams,Intl,Date,Map,Set,FormData,navigator:{language:'en-ZA'},document:{addEventListener:(type,fn)=>{(listeners[type]??=[]).push(fn);}},
  today:()=>'2028-01-10',pageForms:new Map(),defaultBudgetingCurrency:'ZAR',window:{},location:{search:''}});
for(const name of ['currency-data','currency-core','app','budget-planner']){
  const src=fs.readFileSync('dist/'+name+'.js','utf8');
  if(name==='app')vm.runInContext(src.split('function personalCurrencyWorkspace()')[0],context);
  else vm.runInContext(src,context);
}
const b={id:'bill',due_date:'2028-01-31',amount:'1000.00',currency:'ZAR',recurrence:'Monthly',interval_count:1,
  installment_plan:{versions:[{starts:'2028-01-31',first_due:'2028-01-31',anchor_day:31,cadence:'Monthly',interval_count:1,amount:'1000.00'},
    {starts:'2028-04-30',first_due:'2028-04-30',anchor_day:30,cadence:'Monthly',interval_count:1,amount:'1100.00'}],
    slots:[{nominal_due:'2028-01-31',effective_due:'2028-02-02',amount:'999999999999.99'},{nominal_due:'2028-03-31',effective_due:'2028-03-31',amount:'1000',skipped:true}]}};
context.bill=b;
assert.deepEqual([...vm.runInContext("monthDates(bill,'2028-01')",context)],[]);
assert.deepEqual([...vm.runInContext("monthDates(bill,'2028-02')",context)],['2028-02-02','2028-02-29']);
assert.deepEqual([...vm.runInContext("monthDates(bill,'2028-03')",context)],[]);
assert.equal(vm.runInContext("installmentSlot(bill,'2028-02-02').nominal",context),'2028-01-31');
assert.equal(vm.runInContext("occurrence(bill,'2028-02-02',[{amount:'0.01'},{amount:'15.00',voided_at:'2028-01-01'}]).left",context),'999999999999.98');
assert.equal(vm.runInContext("installmentSlot(bill,'2028-04-30').amount",context),'1100.00');
const suggestion=vm.runInContext("budgetPlanner.suggested(10000n,'2028-01-01','2028-01-15',7,'2028-01-01')",context);
const monthly=vm.runInContext("budgetPlanner.suggested(10000n,'2028-01-31','2028-03-31',7,'2028-02-01','monthly')",context);
assert.equal(monthly.count,2);assert.equal(monthly.dayAt(0),'2028-02-29');assert.equal(monthly.dayAt(1),'2028-03-31');
assert.equal(suggestion.count,3);assert.equal(suggestion.amount,3334n);assert.equal(suggestion.last,3333n);

const envs={SUPABASE_URL:config.url,SUPABASE_SERVICE_ROLE_KEY:'fixture-service',ZOHO_MAIL_ACCOUNT_ID:'123',ZOHO_CLIENT_ID:'client',ZOHO_CLIENT_SECRET:'secret',ZOHO_REFRESH_TOKEN:'refresh'};
const env=k=>envs[k], request=new Request(config.url+'/functions/v1/bill-reminders',{method:'POST',headers:{'X-Mushavo-Job':'x'.repeat(48)}});
async function deliver(status,ambiguous=false,kind='due'){
  let claimed=false,finished,sent;
  const billId='76500000-0000-4000-a000-000000000021';
  const unsubscribeKey='76500000-0000-4000-a000-000000000022';
  const mock=async(url,opts)=>{
    const path=new URL(url).pathname;
    if(path.endsWith('/reminder_job_authorized'))return Response.json(true);
    if(path.endsWith('/reminder_sender_online'))return new Response(null,{status:204});
    if(path.endsWith('/oauth/v2/token'))return Response.json({access_token:'fixture-token'});
    if(path.endsWith('/claim_subscription_mail')||path.endsWith('/claim_notice_mail'))return Response.json(null);
    if(path.endsWith('/claim_bill_reminder')){
      if(claimed)return Response.json(null);claimed=true;
      const item=kind==='verify'?{kind,code:'004261'}:{kind,bill:billId,nominal:'2028-02-29'};
      return Response.json({id:uid,lease:uid,to:'fictional@example.invalid',workspace:uid,unsubscribe:unsubscribeKey,...item});
    }
    if(path.endsWith('/messages')){
      sent=JSON.parse(opts.body);assert.equal(sent.fromAddress,'notifications@mushavobudget.com');
      assert.equal(opts.headers.Authorization,'Zoho-oauthtoken fixture-token');if(ambiguous)throw Error('lost acknowledgement');
      return Response.json({status:{code:status},data:{messageId:'fixture-receipt'}},{status});
    }
    if(path.endsWith('/finish_bill_reminder')){finished=JSON.parse(opts.body);return new Response(null,{status:204});}
    throw Error('Unexpected external path '+path);
  };
  assert.equal((await runReminderJob(request,env,mock)).status,200);
  assert.ok(sent);
  const links=sent.content.match(/https:\/\/\S+/g);
  const destination=kind==='verify' ? 'tab=Settings&reminders=verify' : 'tab=Payments&bill='+billId+'&installment=2028-02-29';
  assert.deepEqual(links,[
    'https://mushavobudget.com/workspace?workspace='+uid+'&'+destination,
    'https://mushavobudget.com/api/reminders/unsubscribe?key='+unsubscribeKey
  ]);
  if(kind==='verify')assert.match(sent.content,/\b004261\b/);
  return finished.p_state;
}
assert.equal(await deliver(200),'sent');assert.equal(await deliver(429),'retry');assert.equal(await deliver(200,true),'unknown');
assert.equal(await deliver(200,false,'verify'),'sent');
assert.equal((await runReminderJob(new Request(config.url,{method:'POST'}),env,()=>{throw Error('Unexpected fetch');})).status,403);
console.log('Statement normalization, isolated staging, installment continuity, exact reserves and closed-app Zoho dispatch fixtures passed.');

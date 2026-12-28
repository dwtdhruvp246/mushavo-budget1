'use strict';
// Run the actual supplier model, report generators, dialogs and command handlers
// against a fictional company, without contacting a backend.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const js=name=>fs.readFileSync(path.join(__dirname,'../dist',name+'.js'),'utf8');
class Clock extends Date {
  constructor(...a){super(...(a.length?a:[Clock.now()]));}
  static now(){return Date.parse('2026-12-28T22:30:00Z');}
}
const today='2026-12-29',stamp='2026-12-28T22:30:00Z';
const data={role:'Owner',userId:'owner',w:{id:'company',kind:'Business',name:'Fixture',currency:'USD',
  business_setup_complete:true,owner_id:'owner',paid_through:'2099-01-01',business_preferences:{timezone:'Africa/Harare'}}};
const session={user:{id:'owner'}},forms=new Map(),events=new Map(),commands=[];
let dialog='',sequence=0;
const safe=s=>String(s??'').replaceAll('<','&lt;').replaceAll('"','&quot;');
const ctx=vm.createContext({Date:Clock,Intl,URLSearchParams,location:{search:''},navigator:{language:'en-GB'},window:{},
  document:{addEventListener:(n,fn)=>events.set(n,fn)},data,session,pageForms:forms,safe,displayText:safe,
  dlg:{open:false},modal:(title,html)=>{dialog=title+' '+html;},form:(id,s,label)=>'<form data-form="'+id+'">'+s+label+'</form>',
  hidden:(name,value)=>'<input name="'+name+'" value="'+value+'">',workspaceUrl:String,workspace:async()=>{},drawWorkspace(){},
  currencyStep:()=>'.01',amountInput:(label,name,cc,v)=>'<input name="'+name+'" value="'+v.value+'">',
  rpc:async(name,args)=>commands.push([name,{...args}]),crypto:{randomUUID:()=>'new-'+(++sequence)},
  notify:message=>assert.match(message,/deleted|saved/)});
const run=s=>vm.runInContext(s,ctx);
for(const name of ['currency-data','currency-core','exchange'])run(js(name));
run('const money=formattedAmount;');
const app=js('app');
run(app.slice(app.indexOf('function datesFor'),app.indexOf('function groupRows')));
run(app.slice(app.indexOf('function dueBasisHint'),app.indexOf('function showBillHelp')));
run(js('business-ledger').replace('return {resources,read,render,','return {reportData,reportCSV,reportPrint,resources,read,render,'));
const ledger=run('businessLedger');
const click=async(biz,value)=>{dialog='';await events.get('click')({target:{closest:()=>({dataset:{biz,value}})}});return dialog;};
const supplier={id:'rent',name:'Office rent',supplier:'Example property',category:'Premises',currency:'USD',
  amount:'100.00',recurrence:'Monthly',due_date:'2026-10-29',due_basis:'scheduled',reminder:3};
const archived={...supplier,archived_at:stamp,archive_through:today,archive_cancel:false};
const pay=(id,due_date,amount)=>({id,bill_id:'rent',due_date,paid_date:today,amount,method:'Cash',created_at:stamp});
const payments=[pay('old',supplier.due_date,'100'),pay('part','2026-11-29','40'),pay('advance','2027-03-29','20'),
  pay('full','2027-06-29','100')];
const reversed={...pay('reverse','2027-05-29','10'),voided_at:stamp,void_reason:'Wrong amount'};
const account={id:'bank',currency:'USD',name:'Company current',opening:'400',opening_date:'2026-10-01',balance:'140'};
const cashbook={accounts:[account],checks:[],entries:[...payments,reversed].map(p=>({id:'entry-'+p.id,
  source_id:p.id,kind:'payment',amount:'-'+p.amount,value_date:p.paid_date,account_id:account.id,reversed_at:p.voided_at}))};
const budgets=['2026-10','2026-11','2026-12','2027-01','2027-03','2027-05','2027-06'].map(month=>({
  amount:'500',month:month+'-01',currency:'USD'}));
const rows={payments,reversed_payments:[reversed],cashbook,budgets,bills:[archived],requests:[],income:[]};
const model=(b=rows,day=today)=>ledger.model(b,day,'USD');
const set=(b=supplier,extra={})=>data.businessBook={...rows,bills:[b],...extra};
const bills=()=>ledger.render('Bills & Recurring');
const submit=extra=>forms.get('biz-delete-payment')('',{workspace:data.w.id,bill:'rent',through:today,balance:'keep',...extra});
async function test(){
  set(archived);
  const m=model(),long={from:'2026-10-01',to:'2031-02-01'};
  const due=[['2026-11-29',6000n],[today,10000n],['2027-03-29',8000n],['2027-05-29',10000n]];
  // An advance or reversal keeps just its own date. The elapsed months never accrue.
  for(const view of [m,model(rows,'2031-01-01')]){
    assert.deepEqual(Array.from(view.through(long),r=>[r.date,r.units]),due);
    assert.equal(view.reminders.length,0);
    assert.equal(view.expired.length,0);
  }
  assert.deepEqual(Array.from(m.budgets,b=>[b.paid,b.committed]),[
    [10000n,0n],[4000n,6000n],[0n,10000n],[0n,0n],[2000n,8000n],[0n,10000n],[10000n,0n]]);
  const report=ledger.reportData(m,long);
  assert.equal(report.totals[0].paid,26000n);assert.equal(report.totals[0].outstanding,16000n);
  assert.equal(report.totals[0].forecast,18000n); // Only balances tied to actual advances.
  assert.equal(report.statements[0].closing,14000n);
  for(const exported of [ledger.reportCSV(report),ledger.reportPrint(report)]) {
    assert.match(exported,/260\.00/);assert.match(exported,/140\.00/);
  }
  assert.equal(m.activity.find(r=>r.key==='payment/reverse').status,'Reversed');
  assert.equal(m.activity.find(r=>r.key==='bill/rent').status,'Deleted');
  assert.match(ledger.render('Activity & Transactions'),/data-value="payment\/old"/);
  assert.match(await click('view','payment/old'),/View deleted supplier bill.*Reverse payment record/s);
  assert.match(await click('view','payment/reverse'),/Wrong amount/);
  assert.match(await click('view','due/rent/2026-11-29'),/Record payment/);
  assert.doesNotMatch(bills(),/data-value="bill\/rent"/);
  assert.match(bills(),/data-value="due\/rent\/2026-11-29"/);
  await click('supplier-view','Deleted');
  assert.match(bills(),/data-value="bill\/rent"/);
  assert.match(await click('view','bill/rent'),/Restart as new payment.*Payment history/s);
  assert.doesNotMatch(dialog,/data-biz="end-schedule"|data-biz="delete-supplier"/);
  assert.equal(await click('delete-supplier','rent'),'');
  assert.equal(await click('end-schedule','rent'),'');
  await assert.rejects(submit(),/workspace/);
  set(archived,{bills:[archived,{...supplier,id:'other'}]});
  assert.doesNotMatch(bills(),/data-value="bill\/other"/);
  await click('supplier-view','All');assert.match(bills(),/data-value="bill\/other"/);assert.match(bills(),/data-value="bill\/rent"/);
  set(archived,{cashbook:{...cashbook,checks:[{account_id:account.id,status:'closed',as_of:today}]}});
  assert.doesNotMatch(await click('view','payment/old'),/Reverse payment record/);
  assert.equal(await click('reverse_settlement','payment/old'),'');
  const cancelled={...archived,archive_cancel:true,archive_reason:'Contract <closed>'};
  set(cancelled);
  const clear=model(data.businessBook),final=ledger.reportData(clear,long);
  assert.equal(clear.through(long).length,0);assert.ok(clear.budgets.every(b=>b.committed===0n));
  assert.equal(final.totals[0].paid,26000n);assert.equal(final.statements[0].closing,14000n);
  assert.match(await click('view','bill/rent'),/Contract &lt;closed>/);
  const once={...archived,recurrence:'Once-off',due_date:today};
  const single={...rows,bills:[once],payments:[],cashbook:null,reversed_payments:[]};
  assert.equal(model(single).liabilities.length,1);
  assert.equal(model({...single,bills:[{...once,due_date:'2026-12-30'}]}).liabilities.length,0);
  assert.equal(model({...single,bills:[{...archived,business_repeat_through:'2026-11-01'}]}).liabilities.length,1);
  const prepaid={...archived,due_basis:'payment',recurrence:'Every N days',interval_count:30};
  set(prepaid);
  const expired=model(data.businessBook);
  assert.equal(expired.expired.length+expired.liabilities.length,0);
  assert.equal(expired.settlements.length,payments.length);
  assert.ok(expired.budgets.every(b=>b.committed===0n));
  const restart=await click('restart-supplier','rent');
  assert.match(restart,/New first date.*value="" required min="2026-12-29"/);
  assert.match(restart,/Example property/);assert.match(restart,/selected>Every N days/);
  assert.match(restart,/name="interval" type="number" value="30"/);assert.match(restart,/value="payment" selected/);
  assert.doesNotMatch(restart,/setup_draft|approved_request|2026-10-29/);
  const key=restart.match(/name="key" value="([^"]+)"/)[1];
  const start=date=>forms.get('biz-record')('',{kind:'Supplier bill',key,date,restart_bill:'rent',restart_workspace:'company'});
  await assert.rejects(start('2026-12-28'),/today/);await start('2027-01-02');
  const [rpc,request]=commands.pop();assert.equal(rpc,'business_record');
  assert.notEqual(request.p_id,'rent');assert.deepEqual(Object.keys(request.p_values),['date']);
  assert.equal(request.p_values.date,'2027-01-02');assert.match(bills(),/data-value="Active" aria-pressed="true"/);
  set();assert.match(await click('view','bill/rent'),/End recurring schedule.*Delete payment/s);
  const confirm=await click('delete-supplier','rent');
  assert.match(confirm,/340\.00/);assert.match(confirm,/value="keep" checked/);assert.match(confirm,/Cancel outstanding balance/);
  const wrapper={},reason={closest:()=>wrapper};
  const change=value=>events.get('change')({target:{name:'balance',value,form:{dataset:{form:'biz-delete-payment'},elements:{reason}}}});
  change('cancel');assert.ok(reason.required&&!reason.disabled&&!wrapper.hidden);
  change('keep');assert.ok(!reason.required&&reason.disabled&&wrapper.hidden);
  await assert.rejects(submit({through:'2026-12-28'}),/workspace/);
  await assert.rejects(submit({workspace:'another'}),/workspace/);
  await assert.rejects(submit({balance:'cancel',reason:'  x   '}),/reason/);
  await assert.rejects(submit({balance:'cancel',reason:'x'.repeat(501)}),/reason/);
  for(const extra of [{read_only:true},{requests:[{bill_id:'rent',record_type:'Spending request'}]},
    {bills:[{...supplier,purchase:true}]},{bills:[{...supplier,paused:true}]}]) {
    set(supplier,extra);assert.equal(await click('delete-supplier','rent'),'');
    await assert.rejects(submit(),/workspace|read-only/);
  }
  set();session.user.id='staff';data.userId='staff';
  for(const role of ['Viewer','Member']){
    data.role=role;assert.equal(await click('delete-supplier','rent'),'');
    await assert.rejects(submit(),/workspace/);
  }
  assert.equal(commands.length,0);
  data.role='Reviewer';await submit({balance:'cancel',reason:'  Duplicate invoice  '});
  const saved={p_workspace:'company',p_bill:'rent',p_cancel:true,p_reason:'Duplicate invoice',p_through:today};
  assert.deepEqual(commands.pop(),['archive_payment_schedule',saved]);
  set({...once,archived_at:null},{payments:[pay('settled',today,'100')],reversed_payments:[]});
  assert.match(await click('delete-supplier','rent'),/Reversing a payment later can reopen/);
  await submit({reason:'Ignored'});
  assert.deepEqual(commands.pop(),['archive_payment_schedule',{...saved,p_cancel:false,p_reason:''}]);
  console.log('Business deletion passed for retained debt, advances, renewals, Cashbook, reports, restarts and role checks.');
}

// Exercise native validation, the three register tabs and fresh dates using an
// isolated HTML page. Only the two expected requests can reach the recorder.
async function browserTest(){
  const check=(value,message)=>{if(!value)throw Error(message);};
  const today=new Date().toISOString().slice(0,10);
  const supplier={id:'one',name:'Fixture rent',amount:'100.00',currency:'USD',category:'Rent',reminder:3,
    supplier:'Example supplier',recurrence:'Every N days',interval_count:30,due_date:today,due_basis:'scheduled'};
  const other={...supplier,id:'other',name:'Insurance'};
  const w={id:'company',kind:'Business',name:'Fixture',owner_id:'owner',currency:'USD',plan:'Business',
    paid_through:'2099-01-01',business_setup_complete:true,business_preferences:{timezone:'UTC'}};
  session={user:{id:'owner'},access_token:'fixture'};
  data={w,spaces:[w],userId:'owner',role:'Owner',businessBook:{bills:[supplier,other],income:[],requests:[],payments:[],budgets:[]}};
  const writes=[];
  window.fetch=async(url,opts={})=>{
    const route=new URL(url).pathname.split('/').pop();
    check(opts.method==='POST'&&['archive_payment_schedule','business_record'].includes(route),'Unexpected request');
    writes.push({route,body:JSON.parse(opts.body)});
    return new Response(null,{status:204});
  };
  drawWorkspace=()=>{root.innerHTML=businessLedger.render('Bills & Recurring');};
  workspace=async()=>{
    data.businessBook={...data.businessBook,bills:[other,{...supplier,archived_at:today,archive_through:today,archive_cancel:true}]};
    drawWorkspace();
  };
  const tap=(action,id)=>{
    const el=document.querySelector('[data-biz="'+action+'"]'+(id?'[data-value="'+id+'"]':''));
    check(el,'Missing '+action+' '+id);el.click();
  };
  const submit=async(f,route)=>{
    check(f.checkValidity(),'Invalid '+route+' '+f.querySelector(':invalid')?.name);
    check(dlg.scrollWidth<=dlg.clientWidth+1,'Wide form '+route);
    const count=writes.length;
    f.requestSubmit();
    await new Promise(done=>setTimeout(done,50));
    check(writes.length===count+1&&writes.at(-1).route===route&&!dlg.open,
      'Save failed '+route+' '+f.querySelector('.error')?.textContent);
    return writes.at(-1).body;
  };
  drawWorkspace();
  tap('view','bill/one');tap('delete-supplier');
  let f=dlg.querySelector('form');
  check(f.elements.balance.value==='keep'&&f.elements.reason.disabled&&!f.elements.reason.offsetWidth,'Keep default');
  f.querySelector('[name=balance][value=cancel]').click();
  check(f.elements.reason.required&&f.elements.reason.offsetWidth&&!f.checkValidity(),'Missing reason validation');
  f.elements.reason.value='Duplicate supply';
  const saved=await submit(f,'archive_payment_schedule');
  check(saved.p_cancel&&saved.p_reason==='Duplicate supply'&&saved.p_through===today,'Deletion payload');
  const visible=id=>!!root.querySelector('[data-value="bill/'+id+'"]');
  check(!visible('one')&&visible('other'),'Active register');
  tap('supplier-view','Deleted');check(visible('one')&&!visible('other'),'Deleted register');
  tap('supplier-view','All');check(visible('one')&&visible('other'),'All records');
  tap('supplier-view','Deleted');tap('view','bill/one');tap('restart-supplier');
  f=dlg.querySelector('form');
  check(f.elements.interval.value==='30'&&!f.elements.interval.disabled,'Lost original interval');
  check(!f.elements.date.value&&!f.checkValidity(),'Missing fresh date safeguard');
  f.elements.date.value=today;
  const record=await submit(f,'business_record');
  check(record.p_id!=='one'&&record.p_values.due_basis==='scheduled'&&record.p_values.party==='Example supplier'&&
    !record.p_values.restart_bill&&!visible('one')&&visible('other'),'New payment details or register');
}

function chromeCheck(){
  const {spawnSync}=require('node:child_process'),{pathToFileURL}=require('node:url');
  const chrome=[process.env.CHROME_BIN,'/usr/bin/google-chrome','/usr/bin/chromium'].find(p=>p&&fs.existsSync(p));
  assert.ok(chrome,'Set CHROME_BIN to Chrome or Chromium.');
  const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'supplier-archive-'));
  try {
    const file=path.join(dir,'index.html'),asset=name=>pathToFileURL(path.join(__dirname,'../dist',name)).href;
    fs.writeFileSync(file,'<!doctype html><meta charset="utf-8">'+
      '<meta http-equiv="Content-Security-Policy" content="connect-src \'none\'; form-action \'none\'">'+
      ['style','mushavo','business-ledger'].map(n=>'<link rel="stylesheet" href="'+asset(n+'.css')+'">').join('')+
      '<main id="app"></main><dialog id="dialog"></dialog><p id="toast"></p><output id="result">pending</output>'+
      '<script>window.MUSHAVO_CONFIG={url:"https://fixture.invalid",key:"fixture"}</script>'+
      ['currency-data','currency-core','currencies','runtime','workspace-frame','app','shared','command-center','business-ledger']
        .map(n=>'<script src="'+asset(n+'.js')+'"></script>').join('')+
      '<script>const done=s=>document.getElementById("result").textContent=s;('+
      browserTest.toString()+')().then(()=>done("passed"),e=>done(e.stack||String(e)))</script>');
    for(const width of [360,1280]){
      const result=spawnSync(chrome,['--headless=new','--no-sandbox','--disable-dev-shm-usage','--disable-gpu',
        '--disable-background-networking','--allow-file-access-from-files','--user-data-dir='+path.join(dir,'profile'+width),
        '--window-size='+width+',900','--virtual-time-budget=6000','--dump-dom',pathToFileURL(file).href],
        {encoding:'utf8',timeout:30000,maxBuffer:1024*1024});
      assert.equal(result.status,0,result.error?.message||'Could not run Chrome');
      const outcome=result.stdout.match(/<output id="result">([^<]*)<\/output>/)?.[1];
      assert.equal(outcome,'passed','Supplier deletion at '+width+'px, '+outcome);
    }
    console.log('Chrome verified the Business deletion dialog, register filters and new supplier schedule at 360 and 1280 px.');
  }finally{fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});}
}
test().then(()=>{if(process.env.GITHUB_ACTIONS==='true')chromeCheck();}).catch(e=>{console.error(e);process.exitCode=1;});

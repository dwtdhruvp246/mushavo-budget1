'use strict';

// Controls 23–28, 36, 38–40, 51–52, 60, 83–84. Use the shipped forms,
// native FormData and an isolated request recorder in a temporary Chrome profile.
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {pathToFileURL}=require('node:url');
const {spawnSync}=require('node:child_process');

async function exercise() {
  const check=(ok,label)=>{if(!ok)throw Error(label);};
  const change=(field,value)=>{
    field.value=value;
    check(field.value===value,'Missing '+value);
    for(const type of ['input','change'])field.dispatchEvent(new Event(type,{bubbles:true}));
  };
  const writes=[],pause=()=>new Promise(done=>setTimeout(done,25));
  window.fetch=async(url,opts={})=>{
    const route=new URL(url).pathname.split('/').pop();
    if(route==='bill_occurrences')return Response.json([]);
    check(opts.method==='POST','Unexpected read');
    writes.push({route,body:JSON.parse(opts.body)});
    return new Response(null,{status:204});
  };
  workspace=async()=>{};
  session={user:{id:'owner'},access_token:'fixture'};
  function open(kind) {
    const w={id:kind,kind,name:kind,owner_id:'owner',currency:'USD',plan:kind,
      paid_through:'2099-01-01',business_setup_complete:true};
    data={w,spaces:[w],userId:'owner',role:'Owner',roster:[{id:'owner',name:'Fixture',role:'Owner'}],
      bills:[],payments:[],businessBook:{requests:[],income:[],budgets:[],bills:[],payments:[]}};
  }
  async function submit(f,route) {
    check(f.checkValidity(),'Invalid '+route+' '+f.querySelector(':invalid')?.name);
    const count=writes.length;
    f.requestSubmit();
    await pause();
    check(writes.length===count+1 && writes.at(-1).route===route && !dlg.open,
      'Save failed for '+route+' '+f.querySelector('.error')?.textContent);
    return writes.at(-1).body;
  }
  ensureWorkspaceFeature=async()=>{};
  const day=today();
  for(const kind of ['Personal','Family']){
    open(kind);
    const bill={id:'rent',name:'Rent',workspace_id:kind,category:'Housing',currency:'USD',due_date:day,recurrence:'Monthly',
      reminder:3,due_basis:'scheduled',amount:'500',responsible:'owner'};
    const payment={id:'first',bill_id:'rent',paid_date:day,due_date:day,payer_name:'Owner',recorder_name:'Owner',
      method:'Cash',amount:'300',proof_path:'example-proof',reference:'Deposit'};
    data.bills=[bill];data.payments=[payment];
    const render=()=>{root.innerHTML=paymentHistoryDetail(bill.id,payment.id);};
    const click=attr=>{
      const el=root.querySelector('[data-'+attr+']');
      check(el && !el.disabled,'Missing '+attr+' for '+kind);
      el.click();
      const f=dlg.querySelector('form');
      check(dlg.open && f && dlg.scrollWidth<=dlg.clientWidth+1,'Dialog width '+attr);
      return f;
    };
    if(kind==='Family'){
      data.role='Member';render();
      check(!root.querySelector('[data-archive-payment],[data-reverse-payment]'),'Member may change records');
      data.role='Reviewer';
    }
    render();
    let f=click('archive-payment');
    check(f.elements.balance.value==='keep' && f.elements.reason.disabled && f.textContent.includes('200'),'Keep and total');
    const keep=await submit(f,'archive_payment_schedule');
    check(keep.p_cancel===false && keep.p_reason===null && keep.p_workspace===kind && keep.p_bill==='rent' && keep.p_through===day,'Keep write');
    f=click('archive-payment');
    change(f.elements.balance,'cancel');
    check(!f.checkValidity() && f.elements.reason.required && !f.elements.reason.disabled,'Missing cancellation reason');
    f.elements.reason.value='Waived by landlord';
    const cancel=await submit(f,'archive_payment_schedule');
    check(cancel.p_cancel && cancel.p_reason==='Waived by landlord','Cancel write');
    f=click('reverse-payment');
    check(!f.checkValidity(),'No reversal reason required');
    f.elements.reason.value='Duplicate payment';
    const reverse=await submit(f,'reverse_payment');
    check(reverse.p_workspace===kind && reverse.p_payment===payment.id && reverse.p_reason==='Duplicate payment','Reversal write');
    const archived={...bill,archived_at:new Date().toISOString(),archive_through:day,archive_cancel:false,
      installment_plan:{versions:[{starts:day,first_due:day,anchor_day:+day.slice(8),amount:'500',cadence:'Monthly',due_basis:'scheduled'}],
        slots:[{nominal_due:day,effective_due:day,has_history:true,amount:'500'}]}};
    data.bills=[archived];
    const totals=()=>monthlyTotals(monthOccurrences(day.slice(0,7),'USD'),'USD');
    check(+totals().paid===300 && +totals().remaining===200,'Kept partial in reports');
    check(!monthDates(archived,(+day.slice(0,4)+1)+day.slice(4,7)).length,'Still repeating');
    render();
    check(root.querySelector('[data-restart-payment]')&&root.querySelector('[data-proof]')&&!root.querySelector('[data-archive-payment]') && root.textContent.includes('Outstanding installments'),'Kept history missing');
    root.querySelector('[data-restart-payment]').click();
    await pause();f=dlg.querySelector('form');
    check(dlg.open && f?.dataset.restart==='yes' && !f.elements.start.value && f.elements.key.value!==bill.id && f.elements.edit.value==='no','Restart creates a separate bill');
    dlg.close();
    root.innerHTML=paymentViewPicker()+'<div id="bill-list">'+paymentList()+'</div>';
    check(!root.querySelector('#bill-list').textContent.includes('Rent'),'Deleted in active list');
    for(const choice of ['Deleted','All']){
      change(root.querySelector('[data-payment-view]'),choice);
      check(root.querySelector('#bill-list').textContent.includes('Rent'),'Missing in '+choice);
    }
    archived.archive_cancel=true;archived.archive_reason='Waived by landlord';
    render();
    check(!root.textContent.includes('Outstanding installments') && root.querySelector('[data-proof]') && +totals().paid===300 && +totals().remaining===0 && +totals().due===300,'Cancelled partial counted as debt');
    const closed=monthOccurrences(day.slice(0,7),'USD');
    check(closed[0].closedShort && occurrenceStatusLabel(closed[0]).includes('Balance cancelled') &&
      !monthOverview(closed,totals()).includes('Due dates paid in full'),'Cancelled balance marked paid in full');
    payment.voided_at=new Date().toISOString();payment.void_reason='Duplicate payment';
    render();
    check(root.textContent.includes('Reversed · Deleted')&&!root.querySelector('[data-reverse-payment]')&&root.textContent.includes('Duplicate payment') && +totals().paid===0 && +totals().remaining===0,'Reversed payment net');
  }
}

const chrome=[process.env.CHROME_BIN,'/usr/bin/google-chrome','/usr/bin/chromium'].find(p=>p&&fs.existsSync(p));
assert.ok(chrome,'Set CHROME_BIN to Chrome or Chromium.');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'delete-forms-'));
try {
  const file=path.join(dir,'index.html'),asset=name=>pathToFileURL(path.join(__dirname,'../dist',name)).href;
  const html='<!doctype html><meta charset="utf-8">'+
    '<meta http-equiv="Content-Security-Policy" content="connect-src \'none\'; form-action \'none\'">'+
    ['style','mushavo','command-center','budget-planner','payment-history','business-ledger'].map(n=>'<link rel="stylesheet" href="'+asset(n+'.css')+'">').join('')+
    '<main id="app"></main><dialog id="dialog"></dialog><p id="toast"></p><output id="result">pending</output>'+
    '<script>window.MUSHAVO_CONFIG={url:"https://fixture.invalid",key:"fixture"}</script>'+
    ['currency-data','currency-core','currencies','runtime','workspace-frame','app','shared','command-center','budget-planner','payment-history','business-ledger']
      .map(n=>'<script src="'+asset(n+'.js')+'"></script>').join('')+
    '<script>const done=s=>document.getElementById("result").textContent=s;('+exercise.toString()+')().then(()=>done("passed"),e=>done(e.stack||String(e)))</script>';
  fs.writeFileSync(file,html);
  for(const width of [360,1280]) {
    const result=spawnSync(chrome,['--headless=new','--no-sandbox','--disable-dev-shm-usage','--disable-gpu',
      '--disable-background-networking','--allow-file-access-from-files','--user-data-dir='+path.join(dir,'profile'+width),
      '--window-size='+width+',900','--virtual-time-budget=6000','--dump-dom',pathToFileURL(file).href+'?tab=Payments'],
      {encoding:'utf8',timeout:30000,maxBuffer:1024*1024});
    assert.equal(result.status,0,result.error?.message||'Could not run Chrome');
    const outcome=result.stdout.match(/<output id="result">([^<]*)<\/output>/)?.[1];
    assert.equal(outcome,'passed','Delete and reverse at '+width+'px, '+outcome);
  }
  console.log('Chrome verified deletion defaults, cancellation reasons, reversal, history, filters, reports, permissions and restart in Personal and Family.');
}finally{fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});}

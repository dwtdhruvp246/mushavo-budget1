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
  function checkOptions(f,expected='scheduled') {
    const basis=f.querySelector('select[name=due_basis]');
    check(basis && basis.offsetWidth && basis.value===expected,'Wrong basis in '+f.dataset.form);
    check(basis.labels[0].firstChild.textContent==='Calculate next due date from' &&
      [...basis.options].map(o=>o.text).join('/')==='Scheduled due date/Actual payment date','Wrong options');
    check(dlg.scrollWidth<=dlg.clientWidth+1,'Wide schedule in '+f.dataset.form);
    return basis;
  }
  function recurring(f) {
    const repeat=f.elements.recurrence;
    for(const cadence of ['Monthly','Quarterly','Yearly','Every N months','Every N days']) {
      change(repeat,cadence);
      checkOptions(f);
    }
    change(checkOptions(f),'payment');
    check(f.querySelector('#due-basis-hint').textContent.includes('finish paying'),'No payment explanation');
    change(repeat,'Once-off');
    check(!new FormData(f).has('due_basis') && !f.querySelector('[data-due-basis]').offsetWidth,'Once-off kept renewal');
    change(repeat,'Every N days');
    change(checkOptions(f,'payment'),'payment');
  }
  for(const kind of ['Personal','Family']) {
    open(kind);
    root.innerHTML='<button data-add>Schedule</button>';
    root.firstElementChild.click();
    let f=dlg.querySelector('form');
    check(f.elements.recurrence.value==='Once-off' && !new FormData(f).has('due_basis'),'Once-off on Payments');
    recurring(f);
    f.elements.interval_count.value='30';
    f.elements.amount.value='20';
    f.elements.name.value='Phone bundle';
    const bill=await submit(f,'bills');
    check(bill.workspace_id===kind && bill.interval_count==='30' && bill.due_basis==='payment','Payments write');
    commandSchedule();
    f=dlg.querySelector('form');
    checkOptions(f);
    recurring(f);
    f.elements.interval_count.value='30';
    f.elements.amount.value='20';
    f.elements.name.value='Phone bundle';
    const saved=await submit(f,'save_dashboard_schedule');
    check(saved.p_workspace===kind && saved.p_due_basis==='payment' && saved.p_interval===30,'Dashboard write');
    const b={...bill,id:'phone',due_date:'2027-01-02',plan_revision:0};
    data.bills=[b];
    delete b.due_basis;
    commandSchedule({b,space:data.w});
    f=dlg.querySelector('form');
    change(checkOptions(f),'payment');
    const edited=await submit(f,'save_dashboard_schedule');
    check(edited.p_edit && edited.p_due_basis==='payment','Existing bill opt-in');
    b.due_basis='payment';
    b.installment_plan={slots:[],versions:[{starts:b.due_date,first_due:b.due_date,cadence:'Once-off',
      renewal_cadence:'Every N days',due_basis:'payment',interval_count:30,amount:'20'}]};
    commandSchedule({b,space:data.w});
    check(!checkOptions(dlg.querySelector('form'),'payment').disabled,'Untouched renewal locked');
    dlg.close();
    data.payments=[{bill_id:b.id,due_date:b.due_date,amount:'10',paid_date:b.due_date}];
    commandSchedule({b,space:data.w});
    f=dlg.querySelector('form');
    check(checkOptions(f,'payment').disabled,'Historical bill unlocked');
    check((await submit(f,'save_dashboard_schedule')).p_due_basis==='payment','Locked save reset basis');
    data.payments=[];
    await budgetPlanner.open('installment',b.id,b.due_date);
    check(!dlg.querySelector('[data-plan-action=skip]'),'Renewal could be skipped');
    dlg.querySelector('[data-plan-action=edit-future]').click();
    f=dlg.querySelector('form');
    check(f.elements.cadence.value==='Every N days','Lost renewal cadence');
    change(checkOptions(f,'payment'),'scheduled');
    const update=await submit(f,'edit_installment');
    check(update.p_action==='future' && update.p_values.due_basis==='scheduled','Future schedule change');
  }
  open('Business');
  data.businessBook.bills=[{id:'approved',currency:'USD',category:'Supplies',amount:'20',name:'Approved',
    recurrence:'Once-off',due_date:'2027-01-02'}];
  data.businessBook.requests=[{id:'request',bill_id:'approved',status:'Approved',record_type:'Spending request',
    title:'Approved',creator:'owner',currency:'USD',amount:'20'}];
  root.innerHTML='<button data-biz="new" data-value="Supplier bill">Supplier</button>';
  root.firstElementChild.click();
  const f=dlg.querySelector('form');
  recurring(f);
  change(f.elements.approved_request,'request');
  check(!new FormData(f).has('due_basis') && !new FormData(f).has('interval'),'Approval became recurring');
  change(f.elements.approved_request,'');
  checkOptions(f,'payment');
  f.elements.interval.value='30';
  f.elements.party.value='Mobile service';
  const saved=await submit(f,'business_record');
  check(saved.p_action==='Supplier bill' && saved.p_values.interval==='30' &&
    saved.p_values.due_basis==='payment','Wrong supplier terms');
}

const chrome=[process.env.CHROME_BIN,'/usr/bin/google-chrome','/usr/bin/chromium'].find(p=>p&&fs.existsSync(p));
assert.ok(chrome,'Set CHROME_BIN to Chrome or Chromium.');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'renewal-forms-'));
try {
  const file=path.join(dir,'index.html'),asset=name=>pathToFileURL(path.join(__dirname,'../dist',name)).href;
  const html='<!doctype html><meta charset="utf-8">'+
    '<meta http-equiv="Content-Security-Policy" content="connect-src \'none\'; form-action \'none\'">'+
    ['style','mushavo','command-center','budget-planner','business-ledger'].map(n=>'<link rel="stylesheet" href="'+asset(n+'.css')+'">').join('')+
    '<main id="app"></main><dialog id="dialog"></dialog><p id="toast"></p><output id="result">pending</output>'+
    '<script>window.MUSHAVO_CONFIG={url:"https://fixture.invalid",key:"fixture"}</script>'+
    ['currency-data','currency-core','currencies','runtime','workspace-frame','app','shared','command-center','budget-planner','business-ledger']
      .map(n=>'<script src="'+asset(n+'.js')+'"></script>').join('')+
    '<script>const done=s=>document.getElementById("result").textContent=s;('+exercise.toString()+')().then(()=>done("passed"),e=>done(e.stack||String(e)))</script>';
  fs.writeFileSync(file,html);
  for(const width of [360,1280]) {
    const result=spawnSync(chrome,['--headless=new','--no-sandbox','--disable-dev-shm-usage','--disable-gpu',
      '--disable-background-networking','--allow-file-access-from-files','--user-data-dir='+path.join(dir,'profile'+width),
      '--window-size='+width+',900','--virtual-time-budget=6000','--dump-dom',pathToFileURL(file).href],
      {encoding:'utf8',timeout:30000,maxBuffer:1024*1024});
    assert.equal(result.status,0,result.error?.message||'Could not run Chrome');
    const outcome=result.stdout.match(/<output id="result">([^<]*)<\/output>/)?.[1];
    assert.equal(outcome,'passed','Recurring bill forms at '+width+'px, '+outcome);
  }
  console.log('Chrome verified the default, renewal basis, historical locks, future edits and supplier submissions in all workspaces.');
}finally{fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});}

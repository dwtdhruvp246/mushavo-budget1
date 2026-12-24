'use strict';

// The release runner loads only local workspace assets and fictional ledger data.
// Database suites exercise the same commands separately against an isolated DB.
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {pathToFileURL}=require('node:url');
const {spawnSync}=require('node:child_process');
const reports=require('./business_reports_browser.cjs');
const receipts=require('./business_receipts_browser.cjs');
const layout=require('./business_layout_browser.cjs');
const notices=require('./business_notices_browser.cjs');
const budgetRevisions=require('./business_budget_revisions_browser.cjs');

const audit=require('./business_audit_browser.cjs');
const setupLists=require('./business_setup_lists_browser.cjs');
const closureTests=require('./closure_browser.cjs');
async function exercise(width,reportTests,receiptTests,layoutTests,noticeTests,budgetRevisionsTests,auditTests,setupListTests,closureTests) {
  const check=(condition,message)=>{if(!condition)throw Error(message);};
  const select=selector=>document.querySelector(selector);
  const flush=()=>new Promise(done=>setTimeout(done,20));
  const change=(node,value)=>{
    check(node,'The control to edit is unavailable');
    if(node.type==='checkbox')node.checked=Boolean(value);
    else node.value=value;
    for(const type of ['input','change'])node.dispatchEvent(new Event(type,{bubbles:true}));
  };
  const clock=new Intl.DateTimeFormat('en-CA',{timeZone:'Africa/Harare'});
  const day=clock.format(new Date()),priorDay=clock.format(new Date(Date.now()-86400000));
  const company={id:'company',name:'Workshop',kind:'Business',plan:'Business',owner_id:'owner',
    currency:'USD',additional_currencies:['ZAR','KWD'],business_setup_complete:true,
    business_preferences:{period_start:1,timezone:'Africa/Harare'},paid_through:'2099-12-31T00:00:00Z'};
  const account=(id,name,balance,opening,currency='USD')=>({
    id,name,kind:'Private fixture',currency,balance,opening,opening_date:priorDay,archived:false
  });
  const accounts=[account('till','Counter','82.50','100.00'),account('bank','Main desk','448.70','448.70'),
    account('rand','Reserve','51.33','51.33','ZAR')];
  const bill=(id,name,amount,currency='USD',reporting_amount=amount)=>({
    id,name,amount,currency,reporting_amount,reporting_currency:'USD',due_date:priorDay,recurrence:'Once-off',supplier:'Example'
  });
  const entries=['8.50','9.00'].map((amount,index)=>({
    id:'item-'+index,account_id:'till',kind:'payment',amount:'-'+amount,value_date:priorDay,
    currency:'USD',label:'Parking '+index,reference:'R'+index,source_id:'payment-'+index,
    actor:'owner',actor_name:'Owner',created_at:priorDay+'T12:0'+index+':00Z'
  }));
  const payments=entries.map(e=>({id:e.source_id,paid_date:priorDay,due_date:priorDay,bill_id:'paid',
    amount:e.amount.slice(1),reference:e.reference,created_at:e.created_at,method:'Cash'}));
  const book={income:[],payments,requests:[],budgets:[],bills:[
    bill('paid','Parking','17.50'),bill('usd','Supplier','70.00'),bill('rand','Training','15.12','ZAR','0.90')],
    cashbook:{accounts,entries,checks:[],corrections:[]}};
  const role=name=>{
    session={user:{id:name.toLowerCase()},access_token:'fictional'};
    data={w:company,role:name,businessBook:book};
  };
  role('Owner');
  let screen='Overview';
  const paint=next=>{
    screen=next||screen;
    const main=select('main');
    main.dataset.workspacePage=screen;
    main.innerHTML=businessLedger.render(screen);
    return main;
  };
  drawWorkspace=()=>paint(screen);
  workspace=async()=>paint(screen);
  const calls=[];
  window.fetch=async (url,opts={})=>{
    const endpoint=String(url).split('/').pop();
    if(endpoint==='member_role'||endpoint==='business_read_role')return Response.json(data.role);
    if(endpoint==='workspace_writable')return Response.json(true);
    if(endpoint==='business_book')return Response.json(data.businessBook);
    if(endpoint!=='business_account_action')throw Error('Unexpected fixture request: '+url);
    calls.push(JSON.parse(opts.body));
    return Response.json(null);
  };
  const text=selector=>Array.from(document.querySelectorAll(selector),e=>e.textContent).join(' ').replaceAll(',','.');
  const fits=stage=>{
    check(innerWidth===width,'Expected frame width '+width+', got '+innerWidth);
    check(document.documentElement.scrollWidth<=innerWidth+1,stage+' overflowed the page');
    if(dlg.open)check(dlg.scrollWidth<=dlg.clientWidth+1,stage+' overflowed the dialog');
  };
  const field=name=>select('dialog[open] [name="'+name+'"]');
  const save=async()=>{
    const form=select('dialog[open] [data-form=biz-account]');
    check(form,'Missing account check form');
    form.requestSubmit();
    await flush();
  };
  const start=()=>{
    paint('Accounts');
    select('[data-biz="acct-list"]')?.click();
    const button=select('[data-biz="acct-view"][data-value="till"]');
    check(button,'Expected account card');
    button.click();
    select('[data-biz="acct-check"]').click();
    check(dlg.open,'Reconciliation dialog did not open');
    fits('Reconciliation');
  };
  const details=value=>Number(value).toFixed(2);
  paint('Overview');
  fits('Overview');
  const cash=text('[data-biz-cash]');
  check(cash.includes('461.20')&&cash.includes('36.21'),'Cash left after commitments must stay in the original currencies: '+cash);
  role('Reviewer');
  start();
  check(!field('close'),'Reviewer obtained sign-off permission');
  change(field('date'),priorDay);
  change(field('actual'),'80.00');
  change(field('notes'),'Till count reference');
  const preview=text('dialog[open]');
  check(/short by/i.test(preview)&&preview.includes('2.50'),'Expected a 2.50 shortfall: '+preview);
  await save();
  check(!dlg.open&&calls.length===1,'Reviewer could not submit a draft: '+text('dialog .error'));
  const draft=calls[0].p_values;
  check(draft.account==='till'&&draft.date===priorDay&&details(draft.basis)==='82.50'&&
    draft.items.length===2&&draft.items.every(i=>i.cleared===true)&&!draft.close,'Incorrect draft');
  const saved={id:'draft',status:'draft',account_id:'till',prior:null,as_of:priorDay,actual:'80.00',
    expected:'82.50',notes:draft.notes,carried:'0',items:draft.items,actor_name:'Reviewer',created_at:priorDay+'T13:00:00Z'};
  book.cashbook.checks=[saved];
  role('Owner');
  paint('Overview');
  fits('Outstanding difference');
  check(text('[data-biz-alerts]').includes('2.50'),'Owner should see draft shortfall on Overview');
  start();
  change(field('date'),priorDay);
  change(field('actual'),'80');
  change(field('notes'),'Statement ref');
  change(field('close'),true);
  await save();
  check(dlg.open&&calls.length===1,'Unexplained shortfall allowed sign-off');
  const id=entries[1].id;
  change(field('cleared/'+id),false);
  change(field('actual'),'91.50');
  await save();
  check(dlg.open&&calls.length===1,'Carried payment missing its reference was accepted');
  change(field('timing/'+id),'Delay at switch');
  fits('Carried transaction reference');
  await save();
  check(!dlg.open&&calls.length===2,'Matched sign-off failed: '+text('dialog .error'));
  const close=calls[1].p_values;
  check(close.close==='yes'&&details(close.actual)==='91.50'&&close.version==='draft'&&
    close.items.some(i=>i.entry===id&&i.cleared===false&&i.reference==='Delay at switch'),
    'Sign-off lost the pending payment or draft version');
  book.cashbook.checks.unshift({...saved,id:'close',status:'closed',items:close.items,expected:'91.50',
    actual:'91.50',carried:'-9.00',created_at:priorDay+'T14:00:00Z',actor_name:'Owner'});
  start();
  change(field('date'),day);
  check(field('cleared/'+id)&&!field('cleared/'+id).checked&&!field('cleared/'+entries[0].id),
    'Only the pending payment should reappear and require explicit clearing');
  change(field('cleared/'+id),true);
  change(field('actual'),'82.50');
  change(field('notes'),'Next statement');
  change(field('close'),true);
  await save();
  check(!dlg.open&&calls.length===3,'Second check could not close: '+text('dialog .error'));
  const next=calls[2].p_values;
  check(next.prior==='close'&&next.items.length===1&&next.items[0].entry===id&&next.items[0].cleared,
    'Previously cleared items must not be counted again');
  for(const name of ['Viewer','Member']) {
    role(name);
    paint('Overview');
    check(!select('[data-biz-cash],[data-biz-alerts]')&&!text('main').includes('Delay at switch'),
      'Company financial check became visible to '+name);
    paint('Accounts');
    check(!select('[data-biz="acct-view"]'),'Account card became visible to '+name);
  }
  role('Owner');
  dlg.replaceChildren();
  const page={width,paint,check,select,change,flush};
  await reportTests(page);
  await receiptTests(page);
  await layoutTests(page);
  await noticeTests(page);
  await budgetRevisionsTests(page);
  await auditTests(page);
  await setupListTests(page);
  await closureTests(page);
}

const chrome=[process.env.CHROME_BIN,'/usr/bin/google-chrome','/usr/bin/google-chrome-stable','/usr/bin/chromium']
  .find(p=>p&&fs.existsSync(p));
assert.ok(chrome,'Set CHROME_BIN to a locally installed Chrome executable.');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'business-checks-'));
try {
  const widths=[320,375,390,420,768,1241,1366];
  const file=name=>pathToFileURL(path.join(tmp,name)).href;
  const asset=name=>pathToFileURL(path.join(__dirname,'../dist',name)).href;
  const css=['style','exchange','workspace-content','workspace-nav','business-ledger','business-notices','family-hub']
    .map(name=>'<link rel="stylesheet" href="'+asset(name+'.css')+'">').join('');
  const js=['unsaved-work','runtime','currency-data','currency-core','currencies','workspace-frame',
    'app','exchange','shared','business-receipts','business-ledger','family-hub','business-notices'].map(name=>'<script src="'+asset(name+'.js')+'"></script>').join('');
  const frame='<!doctype html><html lang="en"><head><meta charset="utf-8">'+css+
    '<script>window.MUSHAVO_CONFIG={url:"https://fixture.invalid",key:"fictional"}</script></head>'+
    '<body><div id="app"><main class="workspace-content" id="workspace-content"></main></div>'+
    '<dialog id="dialog"></dialog><div id="toast"></div>'+js;
  let parent='<!doctype html><html><head><meta charset="utf-8"></head><body>'+
    '<script>window.addEventListener("message",event=>{const el=document.getElementById("result-"+event.data.width);'+
    'if(el)el.textContent=event.data.result;});</script>';
  for(const width of widths) {
    const name='test-'+width+'.html';
    const script='const done=result=>parent.postMessage({width:'+width+',result},"*");'+
      '('+exercise.toString()+')('+width+','+[reports,receipts,layout,notices,budgetRevisions,audit,setupLists,closureTests].map(fn=>'('+fn.toString()+')').join(',')+
      ').then(()=>done("passed")).catch(e=>done(e.stack||String(e)));';
    fs.writeFileSync(path.join(tmp,name),frame+'<script>'+script.replace(/<\/script/gi,'<\\/script')+'</script></body></html>');
    parent+='<output id="result-'+width+'">pending</output><iframe width="'+width+'" height="820" src="'+file(name)+'"></iframe>';
  }
  fs.writeFileSync(path.join(tmp,'index.html'),parent+'</body></html>');
  const result=spawnSync(chrome,['--headless=new','--no-sandbox','--disable-dev-shm-usage','--disable-gpu',
    '--disable-background-networking','--allow-file-access-from-files','--user-data-dir='+path.join(tmp,'profile'),
    '--window-size=1440,2700','--virtual-time-budget=9000','--dump-dom',file('index.html')],
    {encoding:'utf8',timeout:40000,maxBuffer:4*1024*1024});
  assert.equal(result.status,0,result.error?.message||result.stderr);
  for(const width of widths) {
    const output=new RegExp('<output id="result-'+width+'">([^<]*)</output>').exec(result.stdout)?.[1];
    assert.equal(output,'passed','Business checks at '+width+'px: '+output);
  }
  console.log('Business daily balances, check alerts, timing differences, role privacy, reports, receipts, setup lists, account management, notifications and layout passed at '+widths.join(', ')+' px in Chrome.');
} finally {
  fs.rmSync(tmp,{recursive:true,force:true,maxRetries:5,retryDelay:100});
}

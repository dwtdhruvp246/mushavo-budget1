'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {spawn}=require('node:child_process');
const {connectTab,until}=require('./release_update_browser.cjs');

async function scenario(){
  const space={id:'personal',owner_id:'owner',kind:'Personal',plan:'Personal',currency:'ZAR',name:'My budget',additional_currencies:[]};
  const account={id:'bank',workspace_id:'personal',name:'Everyday',currency:'ZAR',balance_date:'2028-01-01',opening:'2000'};
  const bill={id:'rent',workspace_id:'personal',currency:'ZAR',amount:'1000',due_date:'2028-01-31',recurrence:'Monthly',interval_count:1,name:'Rent',category:'Housing',plan_revision:0};
  session={user:{id:'owner'},access_token:'fictional'};data={w:space,spaces:[space],userId:'owner',role:'Owner',accounts:[account],bills:[bill],payments:[],movements:[]};
  loadedWorkspaceFeatures.add('budget-planner');featureAssets.set('/budget-planner.css',Promise.resolve());
  const controls=()=>root.innerHTML=installmentButton('Installment','installment',bill.id,bill.due_date)+installmentButton('Reminders','reminders')+
    installmentButton('Forecast','forecast')+installmentButton('Import','imports');
  workspace=async()=>{controls();};
  const calls=[], select=s=>document.querySelector(s),requireText=(text)=>{if(!dlg.textContent.includes(text))throw Error('Missing '+text+' in '+dlg.textContent+' · '+document.querySelector('#toast').textContent);};
  const tick=()=>new Promise(r=>setTimeout(r,20));
  async function waitFor(selector,previous=null){
    const deadline=Date.now()+3000;
    while(Date.now()<deadline){
      const element=select(selector);
      if(element&&element!==previous)return element;
      await tick();
    }
    const invalid=Array.from(dlg.querySelectorAll(':invalid')).filter(el=>el.name).map(el=>el.name+' '+el.validationMessage);
    throw Error('Missing '+selector+' · '+dlg.textContent+' · '+invalid.join(', ')+' · '+calls.map(c=>c.route).join(', '));
  }
  const click=async selector=>{const el=select(selector);if(!el)throw Error('Missing '+selector);el.click();await tick();};
  const timeZones=['UTC','Africa/Johannesburg','America/Argentina/Buenos_Aires','America/New_York','Asia/Kathmandu','US/Eastern','posix/Africa/Johannesburg'];
  const winterMinutes=[0,120,-180,-300,345,-300,120];
  let preference=null, zonesAvailable=false, senderAvailable=true, pending=false;
  window.fetch=async(url,opts={})=>{
    const address=new URL(url,'https://fictional.invalid'),route=address.pathname.split('/').pop(),body=opts.body?JSON.parse(opts.body):null;
    calls.push({route,body});
    if(route==='reminder_sender_available')return Response.json(senderAvailable);
    if(route==='reminder_zone_offsets')return zonesAvailable?
      Response.json(timeZones.map((zone,i)=>({zone,minutes:winterMinutes[i]}))):
      Response.json({message:'Temporary failure'},{status:503});
    if(route==='reminder_time_zones')return zonesAvailable?Response.json(timeZones):Response.json({message:'Temporary failure'},{status:503});
    if(route==='reminder_status')return Response.json({...preference,active:true,
      status:preference?.enabled?'enabled':pending?'pending':'disabled',retry_seconds:pending?120:0});
    if(route==='reminder_settings'){
      if(body.p_action==='request')preference={workspace_id:'personal',enabled:!!preference?.enabled,timezone:body.p_zone,local_time:body.p_time};
      if(body.p_action==='confirm')preference.enabled=body.p_code==='004261';
      if(body.p_action==='off'){
        pending=preference.enabled=false;
        return Response.json('disabled');
      }
      pending=!preference.enabled;
      return Response.json(preference.enabled?'enabled':'pending');
    }
    if(route==='edit_installment'||route==='manage_set_aside')return new Response(null,{status:204});
    if(route==='payday_forecast')return Response.json({state:'short',today:'2028-01-10',payday:'2028-01-14',issues:[],days:[
      {name:'Everyday',account:'bank',day:'2028-01-12',low:'-50',cash:'-50',held:'0',available:'-50',spending:'0',items:[]}]});
    if(route==='statement-import'){
      if(body.csv!=='Date,Description,Amount\n2028-01-31,Market,-30.00')throw Error('Read the wrong CSV contents');
      return Response.json(body.headersOnly?{headers:['Date','Description','Amount'],sample:['2028-01-31','Market','-30.00']}:{batch:'batch'});
    }
    if(route==='statement_imports'&&address.searchParams.has('id'))return Response.json([{id:'batch',workspace_id:'personal',account_id:'bank',currency:'ZAR',state:'draft'}]);
    if(route==='statement_lines'){
      const rows=address.searchParams.has('batch_id')?[{id:'line',batch_id:'batch',account_id:'bank',row_no:1,description:'Market',booked:'2028-01-31',net:'-30.00',fee:'0.00'}]:[];
      return Response.json(rows,{headers:{'Content-Range':rows.length?'0-0/1':'*/0'}});
    }
    if(route==='commit_statement')return new Response(null,{status:204});
    if(route==='statement_imports'||route==='bill_occurrences'||route==='payday_plans'||route==='payday_plan_accounts')return Response.json([],{headers:{'Content-Range':'*/0'}});
    throw Error('Unexpected request '+route);
  };
  controls();
  await click('[data-planner="installment"]');requireText('Rent');
  await click('[data-plan-action="edit-one"]');
  const change=select('[data-form="bp-edit"]');change.elements.date.value='2028-02-02';change.elements.amount.value='1200';change.elements.amount.dispatchEvent(new Event('input',{bubbles:true}));
  requireText('2028-02-02');change.requestSubmit();await tick();
  const edit=calls.find(c=>c.route==='edit_installment')?.body;if(edit?.p_due!=='2028-01-31'||edit?.p_values.date!=='2028-02-02'||edit?.p_values.amount!=='1200')throw Error('Installment lost its original key');
  await click('[data-planner="installment"]');await click('[data-plan-action="new-target"]');
  const target=select('[data-form="bp-create-target"]');if(!target||target.elements.account.value!=='bank')throw Error('Missing Personal funding account');dlg.close();
  await click('[data-planner="forecast"]');requireText('First shortfall');requireText('2028-01-12');dlg.close();
  await click('[data-planner="reminders"]');requireText('Time zones could not be loaded');
  if(select('[name="zone"]'))throw Error('Unavailable zones allowed a reminder edit');
  zonesAvailable=true;await click('[data-plan-action="reminders"]');
  const request=await waitFor('[data-form="bp-reminder-request"]'),zone=request.elements.zone;
  const device=Intl.DateTimeFormat().resolvedOptions().timeZone;
  if(!(zone instanceof HTMLSelectElement)||zone.labels[0]?.firstChild.textContent!=='Time zone'||zone.value!==(timeZones.includes(device)?device:'UTC'))throw Error('Missing accessible, preselected reminder time zone menu');
  if(zone.querySelector('optgroup[label="America"] option[value="America/New_York"]')?.text!=='New York (GMT-05:00)'||
     zone.querySelector('option[value="Africa/Johannesburg"]')?.text!=='Johannesburg (GMT+02:00)'||
     zone.querySelector('option[value="Asia/Kathmandu"]')?.text!=='Kathmandu (GMT+05:45)'||
     zone.querySelector('option[value="posix/Africa/Johannesburg"]'))throw Error('Invalid time zone grouping or label');
  zone.value='Mars/Olympus';request.requestSubmit();await tick();
  if(!zone.validity.valueMissing||calls.some(c=>c.route==='reminder_settings'))throw Error('Unlisted time zone submitted');
  zone.value='Africa/Johannesburg';request.elements.time.value='08:15';request.requestSubmit();
  const first=await waitFor('[data-form="bp-reminder-request"]',request);
  if(!first.querySelector('button[type=submit]').disabled||!first.textContent.includes('Request a new code in'))throw Error('Missing retry countdown');
  await click('[data-form="bp-reminder-off"] button[type=submit]');
  const cancelled=await waitFor('[data-form="bp-reminder-request"]',first);
  if(select('[data-form="bp-reminder-confirm"],[data-form="bp-reminder-off"]')||pending)throw Error('A cancelled code is still pending');
  cancelled.requestSubmit();
  const savedZone=await waitFor('[data-form="bp-reminder-request"]',cancelled);
  if(preference?.timezone!=='Africa/Johannesburg'||preference?.local_time!=='08:15'||savedZone.elements.zone.value!==preference.timezone||savedZone.elements.time.value!=='08:15')throw Error('Selected zone and delivery time did not round-trip');
  const confirm=await waitFor('[data-form="bp-reminder-confirm"]');
  const codeInput=confirm.elements.code;
  if(codeInput.type!=='text'||codeInput.inputMode!=='numeric'||codeInput.autocomplete!=='one-time-code'||!codeInput.labels[0]?.textContent.includes('6-digit'))throw Error('Missing six-digit reminder code entry');
  for(const invalid of ['12345','12A456','1234567']){
    codeInput.value=invalid;
    if(codeInput.validity.valid)throw Error('Invalid reminder code format accepted');
  }
  codeInput.value='a0b1c2d3e4';
  if(!codeInput.validity.valid||codeInput.maxLength<10)throw Error('Cannot paste an outstanding code from before the update');
  codeInput.value='004261';confirm.requestSubmit();
  const enabledForm=await waitFor('[data-form="bp-reminder-request"]',savedZone);
  requireText('enabled');dlg.close();
  preference.timezone='US/Eastern';await click('[data-planner="reminders"]');
  const existing=await waitFor('[data-form="bp-reminder-request"]',enabledForm);
  if(existing.elements.zone.value!=='US/Eastern'||existing.elements.zone.selectedOptions[0]?.text!=='US/Eastern (GMT-05:00)')
    throw Error('Saved time zone alias or offset was lost');
  existing.elements.time.value='10:30';existing.requestSubmit();
  await waitFor('[data-form="bp-reminder-request"]',existing);
  if(!preference.enabled||preference.timezone!=='US/Eastern'||preference.local_time!=='10:30')throw Error('Changing delivery time replaced the saved zone');
  dlg.close();senderAvailable=false;
  await click('[data-planner="reminders"]');requireText('email delivery is temporarily unavailable');
  if(select('[data-form="bp-reminder-request"]')||!select('[data-form="bp-reminder-off"]'))throw Error('Offline sender offered delivery changes or blocked opting out');
  await click('[data-form="bp-reminder-off"] button[type=submit]');
  if(select('[data-form="bp-reminder-confirm"],[data-form="bp-reminder-off"]')||pending)throw Error('Opt-out offered an invalid code field');
  requireText('Email reminders are off');
  dlg.close();
  await click('[data-planner="imports"]');requireText('Bank or mobile-money statement');if(select('input[type=file]').accept!=='.csv,text/csv')throw Error('Missing CSV selector');
  const upload=select('[data-form="bp-file"]'), transfer=new DataTransfer();
  transfer.items.add(new File(['Date,Description,Amount\n2028-01-31,Market,-30.00'],'wallet.csv',{type:'text/csv'}));upload.elements.file.files=transfer.files;upload.elements.source.value='Wallet';upload.requestSubmit();await tick();
  const mapping=await waitFor('[data-form="bp-map"]');
  mapping.elements.format.value='YMD';mapping.requestSubmit();await tick();
  const decision=await waitFor('[data-statement-row] select[name=choice]');
  decision.value='purchase';decision.dispatchEvent(new Event('change',{bubbles:true}));
  const post=select('[data-form="bp-commit"]');post.elements.reviewed.checked=true;post.requestSubmit();await tick();
  if(calls.find(c=>c.route==='commit_statement')?.body?.p_decisions.line.action!=='purchase')throw Error('The reviewed statement decision was not submitted: '+dlg.textContent);
  return 'budget-planning-passed';
}
async function run(){
  const chrome=[process.env.CHROME_BIN,'/usr/bin/google-chrome','/usr/bin/chromium'].find(p=>p&&fs.existsSync(p));
  assert.ok(chrome,'Set CHROME_BIN to Chrome or Chromium.');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'budget-planner-'));
  const files=['currency-data','currency-core','currencies','runtime','workspace-frame','app','shared','budget-planner'];
  // Like the Cashbook suite, collect an explicit result from the DOM. A
  // missing sendBeacon from headless Chrome used to hide the actual outcome.
  const asset=file=>pathToFileURL(path.join(__dirname,'../dist',file)).href;
  const html='<!doctype html><meta charset="utf-8"><main id="app"></main><dialog id="dialog"></dialog><p id="toast"></p>'+
    '<output id="test-result">pending</output><link rel="stylesheet" href="'+asset('budget-planner.css')+'">'+
    '<script>window.MUSHAVO_CONFIG={url:"https://fictional.invalid",key:"test"};</script>'+
    files.map(name=>'<script src="'+asset(name+'.js')+'"></script>').join('')+
    '<script>const reportTest=value=>document.getElementById("test-result").textContent=value;'+
    '('+scenario.toString()+')().then(reportTest).catch(e=>reportTest(e.stack||String(e)));</script>';
  try {
    const page=path.join(dir,'index.html');
    fs.writeFileSync(page,html);
    // File.text() uses real I/O. Chrome's virtual clock can exhaust a DOM
    // timeout before the file read completes. Run the same import in real time.
    const profile=path.join(dir,'profile');
    const child=spawn(chrome,['--headless=new','--no-sandbox','--disable-gpu','--disable-dev-shm-usage',
      '--disable-background-networking','--no-first-run','--allow-file-access-from-files',
      '--user-data-dir='+profile,'--remote-debugging-port=0','about:blank'],{stdio:'ignore'});
    const ended=new Promise(resolve=>child.once('close',resolve));
    let tab,output,launchError;
    child.once('error',e=>{launchError=e;});
    try {
      const port=await until(async()=>{
        if(launchError) throw launchError;
        if(child.exitCode!==null||child.signalCode)throw Error('Chrome stopped before the budgeting test');
        try{
          const file=await fs.promises.readFile(path.join(profile,'DevToolsActivePort'),'utf8');
          const [number,endpoint]=file.trim().split(/\r?\n/);
          if(!/^\d+$/.test(number)||!endpoint?.startsWith('/devtools/browser/'))return false;
          const browser=await fetch('http://127.0.0.1:'+number+'/json/version',{signal:AbortSignal.timeout(1500)});
          return browser.ok&&(await browser.json()).webSocketDebuggerUrl?.endsWith(endpoint)&&Number(number);
        }catch{return false;}
      },'budgeting browser startup',35000);
      tab=await connectTab(port,()=>false);
      await tab.command('Page.bringToFront');
      await tab.navigate(pathToFileURL(page).href);
      output=await tab.wait('(()=>{const v=document.getElementById("test-result")?.textContent;return v&&v!=="pending"&&v;})()',
        'budget planning with real file selection',35000);
    }finally{
      tab?.close();
      if(child.exitCode===null)child.kill();
      await ended;
    }
    assert.equal(output,'budget-planning-passed',output || 'No result from the budgeting scenario');
    console.log('Chrome exercised all five budgeting features, including file selection, column mapping, review and posting.');
  }finally{
    await fs.promises.rm(dir,{recursive:true,force:true,maxRetries:12,retryDelay:100});
  }
}
run().catch(error=>{console.error(error);process.exitCode=1;});

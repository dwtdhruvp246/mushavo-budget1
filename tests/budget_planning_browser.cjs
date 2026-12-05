'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const http=require('node:http');
const {spawn}=require('node:child_process');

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
  async function waitFor(selector){
    const deadline=Date.now()+3000;
    while(!select(selector)&&Date.now()<deadline)await tick();
    const element=select(selector);
    if(!element){
      const invalid=Array.from(dlg.querySelectorAll(':invalid')).filter(el=>el.name).map(el=>el.name+' '+el.validationMessage);
      throw Error('Missing '+selector+' · '+dlg.textContent+' · '+invalid.join(', ')+' · '+calls.map(c=>c.route).join(', '));
    }
    return element;
  }
  const click=async selector=>{const el=select(selector);if(!el)throw Error('Missing '+selector);el.click();await tick();};
  let enabled=false;
  window.fetch=async(url,opts={})=>{
    const address=new URL(url,'https://fictional.invalid'),route=address.pathname.split('/').pop(),body=opts.body?JSON.parse(opts.body):null;
    calls.push({route,body});
    if(route==='reminder_sender_available')return Response.json(true);
    if(route==='reminder_preferences')return Response.json([{workspace_id:'personal',enabled,timezone:'Africa/Johannesburg',local_time:'08:00'}]);
    if(route==='reminder_settings'){enabled=body.p_action==='confirm';return Response.json(enabled?'enabled':'pending');}
    if(route==='edit_installment'||route==='manage_set_aside')return new Response(null,{status:204});
    if(route==='payday_forecast')return Response.json({state:'short',today:'2028-01-10',payday:'2028-01-14',issues:[],days:[
      {name:'Everyday',account:'bank',day:'2028-01-12',low:'-50',cash:'-50',held:'0',available:'-50',spending:'0',items:[]}]});
    if(route==='statement-import')return Response.json(body.headersOnly?{headers:['Date','Description','Amount'],sample:['2028-01-31','Market','-30.00']}:{batch:'batch'});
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
  await click('[data-planner="reminders"]');const confirm=select('[data-form="bp-reminder-confirm"]');confirm.elements.code.value='EXAMPLECODE';confirm.requestSubmit();await tick();requireText('enabled');dlg.close();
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
  const assets=new Set([...files.map(name=>'/'+name+'.js'),'/budget-planner.css']);
  const html='<!doctype html><meta charset="utf-8"><main id="app"></main><dialog id="dialog"></dialog><p id="toast"></p>'+
    '<link rel="stylesheet" href="/budget-planner.css"><script>window.MUSHAVO_CONFIG={url:"https://fictional.invalid",key:"test"};</script>'+
    files.map(name=>'<script src="/'+name+'.js"></script>').join('')+
    '<script>('+scenario.toString()+')().then(v=>navigator.sendBeacon("/result",v)).catch(e=>navigator.sendBeacon("/result",e.stack));</script>';
  let finish,fail;
  const result=new Promise((resolve,reject)=>{finish=resolve;fail=reject;});
  const server=http.createServer((req,res)=>{
    if(req.method==='POST'&&req.url==='/result'){
      let body='';req.setEncoding('utf8');req.on('data',chunk=>{body+=chunk;});
      req.on('end',()=>{res.writeHead(204).end();finish(body);});return;
    }
    if(req.url==='/'){res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}).end(html);return;}
    if(assets.has(req.url)){
      const type=req.url.endsWith('.js')?'application/javascript':'text/css';
      res.writeHead(200,{'Content-Type':type}).end(fs.readFileSync(path.join('dist',req.url.slice(1))));return;
    }
    res.writeHead(404).end();
  });
  let proc,timer,closed;
  try{
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
    proc=spawn(chrome,['--headless=new','--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--disable-background-networking',
      '--user-data-dir='+path.join(dir,'profile'),'http://127.0.0.1:'+server.address().port+'/'],{stdio:'ignore',detached:true});
    closed=new Promise(resolve=>proc.once('close',code=>{fail(Error('Chrome closed before the scenario finished ('+code+').'));resolve();}));
    proc.once('error',fail);
    timer=setTimeout(()=>fail(Error('Timed out waiting for the Chrome budgeting scenario.')),25000);
    const output=await result;assert.equal(output,'budget-planning-passed',output);
    console.log('Chrome exercised all five budgeting features, including file selection, column mapping, review and posting.');
  }finally{
    clearTimeout(timer);
    if(proc){
      if(proc.pid){try{process.kill(-proc.pid,'SIGTERM');}catch(error){if(error.code!=='ESRCH')throw error;}}
      await closed;
    }
    server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
    await fs.promises.rm(dir,{recursive:true,force:true,maxRetries:12,retryDelay:100});
  }
}
run().catch(error=>{console.error(error);process.exitCode=1;});

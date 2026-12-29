'use strict';

// Controls 10–24, 36, 51–52, 58–59, 83–84, 107–108 and 119.
// Exercise the shipped Reports screen and click handlers in an isolated
// browser. The Android release check copies this file next to its own dist.
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {pathToFileURL}=require('node:url');
const {spawnSync}=require('node:child_process');

async function exercise(android) {
  const check=(ok,label)=>{if(!ok)throw Error(label);};
  const find=selector=>root.querySelector(selector);
  const day=today(),ms=86400000;
  const home={id:'home',kind:'Personal',plan:'Free',owner_id:'owner',currency:'USD',paid_through:null,
    reports_trial_ends_at:new Date(Date.now()+30*ms).toISOString()};
  const family={id:'family',kind:'Family',plan:'Family',owner_id:'other',currency:'USD',paid_through:'2099-01-01'};
  const records={
    bills:[{id:'bill',workspace_id:home.id,name:'Private bill',category:'Private category',
      currency:'USD',amount:'654.32',recurrence:'Monthly',due_date:day}],
    payments:[{id:'payment',bill_id:'bill',payer_name:'Private payer',recorder_name:'Owner',
      paid_date:day,due_date:day,method:'Cash',amount:'654.32'}],
    accounts:[],movements:[],free_payment_states:[]
  };
  session={user:{id:'owner'},access_token:'fixture',appAccess:{customer:true}};
  recordWorkspaceVisit=checkWorkspaceBadge=()=>{};
  if(typeof checkPageInvitations==='function')checkPageInvitations=async()=>{};
  if(android)ensureWorkspaceFeature=async()=>{};
  loadWorkspaceRates=()=>{data.ratesLoading=false;};
  let reason='expired',duration=0,checks=0,reads=0,duringCheck;
  const unexpected=[],delivered=[];
  window.fetch=async(url,opts={})=>{
    const route=new URL(url).pathname.split('/').pop();
    if(route==='app_access')return Response.json({customer:true});
    if(route==='business_notice_count')return Response.json(0);
    if(route==='workspaces')return Response.json([home,family]);
    if(route==='member_role')return Response.json('Owner');
    if(route==='reports_access' && opts.method==='POST' && JSON.parse(opts.body).p_workspace===home.id){
      checks++;
      duringCheck?.();
      if(reason==='error')throw Error('private connection detail');
      const now=Date.now(),allowed=['trial','personal'].includes(reason);
      return Response.json({reason,allowed,server_time:new Date(now).toISOString(),
        expires_at:new Date(now+duration).toISOString(),days_left:allowed?Math.ceil(duration/ms):0});
    }
    if(Object.hasOwn(records,route)){
      reads++;
      const rows=records[route];
      return Response.json(rows,{headers:{'Content-Range':'*/'+rows.length}});
    }
    unexpected.push(route);
    throw Error('Unexpected request');
  };
  // Record delivery without opening print dialogs, downloads or share sheets.
  HTMLAnchorElement.prototype.click=function(){delivered.push(this.download);};
  window.print=()=>delivered.push('print');
  if(android)window.Capacitor={isNativePlatform:()=>true,Plugins:{
    Filesystem:{async writeFile({path}){return {uri:'file:///cache/'+path};},async deleteFile(){}},
    Share:{async share({files}){delivered.push(files[0]);}},
    MushavoPrint:{async print(){delivered.push('print');}}
  }};
  const actions=['[data-export]','[data-pe-download]','[data-print]'];
  function hidden(label){
    check(!reportsTrial.allowed(data) && !find(actions.join(',')+',.month-overview,.spending-trends,.payment-export,#workspace-exchange'),
      label+' showed a report or export control');
    check(!/Private (bill|category|payer)|654[.,]32|private connection detail/.test(root.innerHTML),label+' exposed private data');
  }
  function open(label){
    check(reportsTrial.allowed(data) && !find('[data-reports-locked],[data-reports-error]') &&
      find('.month-bills')?.textContent.includes('Private bill') && find('[data-trend-month]') &&
      actions.every(s=>find(s) && !find(s).disabled),label+' missing report or controls');
  }
  async function click(selector,permitted){
    const before=checks,count=delivered.length,button=find(selector);
    check(button && !button.disabled,'Missing action '+selector);
    await new Promise(done=>{
      window.unsavedWork={begin:()=>done,hasPending:()=>false};
      button.click();
    });
    check(checks>before,selector+' skipped server check');
    check(delivered.length===count+Number(permitted),selector+' incorrect release decision');
  }
  // Even a still-future local trial date and paid Family membership must
  // yield to a server denial, before any report resources are requested.
  await workspace();
  hidden('Expired');
  check(checks===1 && reads===0 && find('[data-section="Reports"][aria-label*="locked"]') &&
    find('[data-reports-locked] a[href*="workspace=home"][href*="tab=Subscription"]'),'Locked preview or upgrade');
  if(android)check(find('[data-shortcut="Reports"] path')?.getAttribute('d')===workspacePaths.lock,'Phone Reports icon');
  reason='suspended';
  await workspace();
  hidden('Suspended');
  check(!reads && find('[data-reports-locked]')?.textContent.includes('suspended') &&
    !find('[data-reports-locked] a'),'Suspension offered upgrade');
  reason='error';
  await workspace();
  hidden('Unavailable');
  const retry=find('[data-reports-error] [data-retry]');
  check(!reads && retry,'Missing retry');
  reason='trial';duration=8*ms;
  retry.click();
  await new Promise(resolve=>setTimeout(resolve,50));
  open('Retry');
  check(!find('[data-reports-reminder]'),'Early reminder');
  duration=7*ms;
  await workspace();
  open('Final week');
  check(find('[data-reports-reminder]')?.textContent.includes('7 days left'),'Missing final week reminder');
  for(const selector of actions)await click(selector,true);
  check(delivered[0].includes('mushavo-'+month) && delivered[1].includes('mushavo-payments-') &&
    delivered[2]==='print','Wrong documents');

  duringCheck=()=>{data.role='Viewer';};
  await click('[data-pe-download]',false);
  check(!reportsTrial.allowed(data),'Permission changed while exporting');
  duringCheck=null;
  for(const selector of actions){
    reason='trial';duration=ms;
    await workspace();
    open('Before '+selector);
    reason='expired';duration=0;
    await click(selector,false);
    hidden('Expired during '+selector);
    check(find('[data-reports-locked]'),'Expired action left stale screen');
  }
  reason='trial';duration=250;
  await workspace();
  open('Before timeout');
  await click('[data-print]',true);
  await new Promise(resolve=>setTimeout(resolve,350));
  hidden('Timeout');
  check(find('[data-reports-locked]'),'Open screen did not expire');
  home.plan='Personal';home.paid_through=new Date(Date.now()+2*ms).toISOString();
  reason='personal';duration=2*ms;
  await workspace();
  open('Upgrade');
  check(!find('[data-reports-reminder],[data-section="Reports"][aria-label*="locked"]'),'Paid trial notice');
  check(!unexpected.length,'Unexpected routes '+unexpected);
}

const chrome=[process.env.CHROME_BIN,'/usr/bin/google-chrome','/usr/bin/chromium'].find(p=>p&&fs.existsSync(p));
assert.ok(chrome,'Set CHROME_BIN to Chrome or Chromium.');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'reports-trial-'));
try{
  const dist=path.join(__dirname,'../dist'),asset=name=>pathToFileURL(path.join(dist,name)).href;
  const android=fs.existsSync(path.join(dist,'transport.js'));
  // Mount only the two navigation functions from the packaged phone shell.
  const phone=android?fs.readFileSync(path.join(dist,'mobile.js'),'utf8'):'';
  const bar=android?phone.slice(phone.indexOf('function phoneBar('),phone.indexOf("document.addEventListener('workspace-drawer-change'")):'';
  if(android)assert.ok(bar.startsWith('function phoneBar(') && bar.includes('function updatePhoneBar('));
  const scripts=['currency-data','currency-core','currencies','runtime','workspace-frame','app','shared',
    'exchange','spending-trends','payment-export',...(android?['transport']:[])];
  const file=path.join(dir,'index.html');
  fs.writeFileSync(file,'<!doctype html><meta charset="utf-8">'+
    '<meta http-equiv="Content-Security-Policy" content="connect-src \'none\'; form-action \'none\'">'+
    ['style','mushavo','workspace-nav','workspace-content','exchange','spending-trends','payment-export']
      .map(n=>'<link rel="stylesheet" href="'+asset(n+'.css')+'">').join('')+
    '<div id="app"></div><dialog id="dialog"></dialog><p id="toast"></p><output id="result">pending</output>'+
    (android?'<script src="'+asset('config.js')+'"></script>':'<script>window.MUSHAVO_CONFIG={url:"https://fixture.invalid",key:"fixture"}</script>')+
    scripts.map(n=>'<script src="'+asset(n+'.js')+'"></script>').join('')+
    '<script>'+bar+'</script><script>const done=s=>document.getElementById("result").textContent=s;('+exercise.toString()+')('+android+').then(()=>done("passed"),e=>done(e.stack||String(e)))</script>');
  for(const width of [360,1280]){
    const result=spawnSync(chrome,['--headless=new','--no-sandbox','--disable-dev-shm-usage','--disable-gpu',
      '--disable-background-networking','--allow-file-access-from-files','--user-data-dir='+path.join(dir,'profile'+width),
      '--window-size='+width+',900','--virtual-time-budget=6000','--dump-dom',pathToFileURL(file).href+'?workspace=home&tab=Reports'],
      {encoding:'utf8',timeout:30000,maxBuffer:1024*1024});
    assert.equal(result.status,0,result.error?.message||'Could not run Chrome');
    const outcome=result.stdout.match(/<output id="result">([^<]*)<\/output>/)?.[1];
    assert.equal(outcome,'passed','Reports trial at '+width+'px, '+outcome);
  }
  console.log('Chrome verified Reports trial, access checks, export, print, expiry, retry and upgrade.');
}finally{fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});}

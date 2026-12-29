'use strict';

// Exercise the real Dashboard, navigation and verification dialog. Every
// backend call is fictional and the browser cannot connect to a mail service.
const assert=require('node:assert/strict');
const fs=require('node:fs'),http=require('node:http'),os=require('node:os'),path=require('node:path');
const run=require('node:util').promisify(require('node:child_process').execFile);

async function exercise(personalSetup) {
  const find=selector=>document.querySelector(selector);
  const check=(ok,message)=>{if(!ok)throw Error(message);};
  const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  async function until(condition,message) {
    for(let i=0;i<150;i++){if(condition())return;await wait(20);}
    throw Error(message+' · '+(find('[role=alert]')?.textContent||''));
  }
  const personal={id:'home',kind:'Personal',plan:'Free',owner_id:'recipient',currency:'USD'};
  const family={id:'family',name:'Household',kind:'Family',plan:'Family',owner_id:'other',
    currency:'USD',paid_through:'2099-01-01'};
  const enabled={...family,id:'enabled',name:'Second household'};
  const later=personalSetup?family:personal,setup=personalSetup?personal:family;
  let releasePolicy;
  const policy=new Promise(resolve=>{releasePolicy=resolve;});
  const seen=[],postponed=[],statusReads=[],unexpected=[];
  // Both feature scripts and styles are already included in this fixture.
  ensureWorkspaceFeature=async()=>{};
  checkWorkspaceBadge=()=>{};
  if(typeof checkPageInvitations==='function')checkPageInvitations=async()=>{};
  window.fetch=async(url,options={})=>{
    const name=new URL(url).pathname.split('/').pop(),args=JSON.parse(options.body||'{}');
    const id=args.p_workspace;
    if(name==='app_access')return Response.json({customer:true});
    if(name==='workspaces')return Response.json([personal,family,enabled]);
    if(name==='policy_acceptance_status'){
      await policy;
      return Response.json({user_id:'recipient',terms_version:'2026-12-24.1',privacy_version:'2026-12-26.1',
        accepted_at:'2026-12-27T09:00:00Z'});
    }
    if(name==='record_workspace_visit')return Response.json(null);
    if(name==='business_notice_count')return Response.json(0);
    if(name==='member_role')return Response.json(args.w===personal.id?'Owner':'Member');
    if(['bills','payments','command_roster','free_payment_states'].includes(name))
      return Response.json([],{headers:{'Content-Range':'*/0'}});
    if(name==='reminder_prompt' && [personal.id,family.id,enabled.id].includes(id)){
      seen.push(id);
      if(args.p_later===true)postponed.push(id);
      const now=Date.now(),delayed=postponed.includes(id);
      return Response.json({show:id!==enabled.id&&!delayed,status:id===enabled.id?'enabled':'disabled',
        server_time:new Date(now).toISOString(),remind_at:delayed?new Date(now+72*3600000).toISOString():null});
    }
    if(name==='reminder_status'){
      statusReads.push(id);
      return Response.json({active:true,status:'disabled',retry_seconds:0,local_time:null,timezone:null});
    }
    if(name==='reminder_sender_available')return Response.json(true);
    if(name==='reminder_zone_offsets')return Response.json([{zone:'UTC',minutes:0},{zone:'Africa/Harare',minutes:120}]);
    if(name==='reminder_time_zones')return Response.json(['UTC','Africa/Harare']);
    unexpected.push(name);
    throw Error('Unexpected request '+name);
  };
  async function dashboard(w) {
    history.replaceState(null,'',workspaceUrl('Dashboard',w.id));
    await workspace();
    check(data?.w.id===w.id && find('#command-center'),'Dashboard unavailable in '+w.id);
  }
  const prompt=()=>find('#dialog[open] [data-reminder-prompt]');
  await dashboard(later);
  check(!dlg.open && !seen.length,'Prompt raced policy review');
  releasePolicy();
  await until(prompt,'Missing reminder prompt');
  const button=prompt().querySelector('[data-reminder-later]');
  check(button && /remind me later/i.test(button.textContent),'Missing delay option');
  button.click();
  await until(()=>!dlg.open,'Delay did not close the prompt');
  check(postponed.length===1 && postponed[0]===later.id && tab()==='Dashboard','Delay wrote to the wrong workspace');
  await dashboard(later);
  await wait(100);
  check(!dlg.open,'A postponed workspace showed the prompt again');
  await dashboard(enabled);
  await until(()=>seen.includes(enabled.id),'No check for enabled workspace');
  await wait(100);
  check(!dlg.open,'Reminders were already enabled');
  await dashboard(setup);
  await until(prompt,'Delay leaked into another workspace');
  check(!statusReads.length && !unexpected.length,'Unexpected requests before setup '+unexpected);
  prompt().querySelector('[data-reminder-setup]').click();
  await until(()=>find('#dialog[open] form[data-form=bp-reminder-request]'),'Setup did not open Email reminders');
  check(tab()==='Settings' && data.w.id===setup.id && find('[data-workspace-page="Settings"] [data-planner="reminders"]'),
    'Setup did not open the correct Settings page');
  check(find('#dialog-title').textContent==='Email reminders' && !prompt(),'Wrong verification dialog');
  check(statusReads.length===1 && statusReads[0]===setup.id,'Settings read another workspace');
  check(postponed.length===1 && !unexpected.length,'Setup sent a code or changed a preference '+unexpected);
}

async function main() {
  const dist=process.argv[2]||path.resolve(__dirname,'../dist');
  const chrome=[process.env.CHROME_BIN,'/usr/bin/google-chrome','/usr/bin/chromium'].find(p=>p&&fs.existsSync(p));
  assert.ok(chrome,'Set CHROME_BIN to Chrome or Chromium.');
  const android=fs.existsSync(path.join(dist,'phone-policy.js'));
  const scripts=['currency-data','currency-core','currencies','runtime','workspace-frame','app','shared',
    'exchange','command-center','budget-planner',android?'phone-policy':'policy-review'];
  const styles=['style','mushavo','workspace-nav','workspace-content','command-center','budget-planner'];
  const assets=new Set([...scripts.map(s=>'/'+s+'.js'),...styles.map(s=>'/'+s+'.css')]);
  const phone=android?fs.readFileSync(path.join(dist,'mobile.js'),'utf8'):'';
  const bar=android?phone.slice(phone.indexOf('function phoneBar('),phone.indexOf("document.addEventListener('workspace-drawer-change'")):'';
  if(android)assert.ok(bar.startsWith('function phoneBar(')&&bar.includes('function updatePhoneBar('));
  const html='<!doctype html><meta charset="utf-8"><meta name="policy-versions" content="2026-12-24.1 2026-12-26.1">'+
    '<meta http-equiv="Content-Security-Policy" content="default-src \'self\'; script-src \'self\' \'unsafe-inline\'; connect-src \'none\'; form-action \'none\'">'+
    styles.map(n=>'<link rel="stylesheet" href="/'+n+'.css">').join('')+
    '<div id="app"></div><dialog id="dialog"></dialog><p id="toast"></p><output id="result">pending</output>'+
    '<script>window.MUSHAVO_CONFIG={url:"https://fixture.invalid",key:"fixture"};'+
    (android?'sessionStorage':'localStorage')+'.setItem("mb.session",JSON.stringify({user:{id:"recipient"},access_token:"fixture",appAccess:{customer:true}}));</script>'+
    scripts.map(n=>'<script src="/'+n+'.js"></script>').join('')+
    '<script>'+bar+'</script><script>const done=s=>document.getElementById("result").textContent=s;('+exercise.toString()+
    ')(location.hash==="#personal").then(()=>done("passed"),e=>done(e.stack||String(e)))</script>';
  // A loopback origin allows the shipped Settings link to use history.pushState.
  const server=http.createServer((req,res)=>{
    if(req.url==='/workspace'){res.setHeader('Content-Type','text/html');return res.end(html);}
    if(!assets.has(req.url))return res.writeHead(404).end();
    res.setHeader('Content-Type',req.url.endsWith('.js')?'text/javascript':'text/css');
    res.end(fs.readFileSync(path.join(dist,req.url)));
  });
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'reminder-prompt-'));
  try{
    await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
    for(const [width,setup] of [[360,'personal'],[1280,'family']]){
      const {stdout}=await run(chrome,['--headless=new','--no-sandbox','--disable-dev-shm-usage','--disable-gpu',
        '--disable-background-networking','--user-data-dir='+path.join(dir,'profile'+width),'--window-size='+width+',900',
        '--virtual-time-budget=13000','--dump-dom','http://127.0.0.1:'+server.address().port+'/workspace#'+setup],
        {timeout:30000,maxBuffer:1024*1024});
      const outcome=stdout.match(/<output id="result">([^<]*)<\/output>/)?.[1];
      assert.equal(outcome,'passed','Email reminder setup in '+setup+' at '+width+'px, '+outcome);
    }
    console.log('Chrome verified policy gating, separate reminder states, postponement and Settings navigation without sending email.');
  }finally{
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});

'use strict';
// Controls 10–24, 44–47, 58–59, 79–80 and 119. The confirmation tab is
// closed. Only an ordinary Business sign-in exists, without the emailed link.
// Exercise the production Business entry module from web and the signed APK.
const {chromium}=require('playwright');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const origin='https://employee-inbox.invalid';
const offer={id:'b1100000-1234-4000-8222-000000000001',workspace_id:'b1100000-1234-4000-8222-000000000002',
  workspace_name:'Thorn & <em>Oak</em>',role:'Member',revision:2,can_accept:true,expires_at:'2099-02-01T13:27:00Z'};
function mount(offer){
  const uid='employee',email='employee@example.invalid';
  const escape=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
  Object.assign(window,{
    root:document.querySelector('#app'),dlg:document.querySelector('#dialog'),userAccounts:null,
    workspaceVisit:1,data:null,calendarVisit:null,renderedGeneration:null,openingWorkspace:null,
    workspaceLogo:'Mushavo Budget',safe:escape,displayText:escape,redirectSessionError:()=>false,
    policyReview:{mount:(main,a,done)=>done(uid)},session:{accountType:'business',user:{id:uid,email}},
    mushavoAccounts:{isCurrent:v=>v===uid},MUSHAVO_CONFIG:{businessOnboarding:true,dualAccounts:true},
    workspaceUrl:(tab,id)=>'/workspace/?workspace='+id+'&tab='+tab,
    setWorkspaceDrawer:()=>{},isWorkspaceRoute:()=>true,showWorkspaceSection:()=>{},
    state:{offer,proof:true,consent:false,error:false,confirmed:true},
    confirm:msg=>{state.question=msg;return state.consent;},
    async rpc(name,body){
      if(name==='business_orders')return [];
      if(name==='business_onboarding')return {invitations:[],mode:'create',can_create:true,
        email_confirmed:true,mailbox_verified:state.confirmed,link_invitations:[state.offer]};
      if(name==='invitation_mailbox_verified')return state.proof;
      if(name!=='answer_company_inbox')throw Error('Unexpected request '+name);
      if(state.error)throw Object.assign(Error('Reauthenticate'),{code:'MB401'});
      const sent=JSON.parse(sessionStorage.getItem('calls')||'[]');
      sent.push(body);sessionStorage.setItem('calls',JSON.stringify(sent));
      return {workspace_id:body.p_workspace,status:body.p_accept?'Accepted':'Declined'};
    }
  });
}
async function run(browser,folder,phone){
  const src=fs.readFileSync(path.join(folder,'app.js'),'utf8');
  const entry=src.slice(src.indexOf('const businessEntry='),src.indexOf('function beginWorkspaceRead('));
  assert.ok(entry.includes('answer_company_inbox'));
  const page=await browser.newPage({viewport:{width:phone?320:1152,height:800},serviceWorkers:'block'});
  const errors=[];
  page.setDefaultTimeout(6000);
  page.on('pageerror',err=>errors.push(err.message));
  await page.route('**/*',r=>{
    const url=new URL(r.request().url());
    if(url.origin!==origin)return r.abort();
    return r.fulfill({contentType:'text/html',body:'<!doctype html><meta charset="utf-8"><div id="app"></div><dialog id="dialog"></dialog>'});
  });
  await page.goto(origin+'/workspace/');
  await page.evaluate(mount,offer);
  await page.addScriptTag({content:entry});
  const render=()=>page.evaluate(async()=>businessEntry.show({spaces:[],userId:'employee'},new URLSearchParams(),1));
  const calls=()=>page.evaluate(()=>JSON.parse(sessionStorage.getItem('calls')||'[]'));
  const join=page.getByRole('button',{name:'Join company',exact:true});
  await render();
  assert.equal(await page.locator('h1').innerText(),'Business invitations');
  assert.equal(await page.locator('[data-company-link] strong').textContent(),offer.workspace_name);
  assert.equal(await page.locator('em').count(),0);
  assert.match(await page.locator('[data-company-link]').innerText(),/Member[\s\S]*Expires/);
  assert.deepEqual(await calls(),[]);
  await join.click();
  assert.ok((await page.evaluate(()=>state.question)).includes(offer.workspace_name+' as Member'));
  assert.deepEqual(await calls(),[]);
  await page.evaluate(()=>{state.consent=true;state.offer.revision++;});
  await join.click();
  await page.getByRole('alert').waitFor();
  assert.deepEqual(await calls(),[]);
  await page.evaluate(()=>{state.offer.revision--;state.proof=false;});
  await render();
  await join.click();
  await page.getByRole('alert').waitFor();
  assert.deepEqual(await calls(),[]);
  await page.evaluate(()=>{state.proof=true;state.error=true;});
  await render();
  await join.click();
  await page.getByText(/sign out and sign in to Business again/i).waitFor();
  assert.deepEqual(await calls(),[]);
  await page.evaluate(()=>{state.error=false;});
  await render();
  await join.click();
  await page.waitForURL('**/workspace/?workspace='+offer.workspace_id+'&tab=Overview');
  assert.deepEqual(await calls(),[{p_id:offer.id,p_revision:2,p_workspace:offer.workspace_id,
    p_name:offer.workspace_name,p_role:'Member',p_accept:true,p_consent:true}]);
  assert.deepEqual(errors,[]);
  console.log((phone?'Signed Android':'Website')+' ordinary sign-in shows the verified invitation, blocks stale decisions and opens only the accepted company.');
  await page.close();
}
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN,args:['--disable-background-networking']});
  try{
    await run(browser,path.resolve(__dirname,'../dist'),false);
    await run(browser,process.env.ANDROID_ASSETS,true);
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});

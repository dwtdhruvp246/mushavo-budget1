'use strict';
// Controls 10–24, 44–47, 58–59, 65–73, 79–80, 119. No emailed link or saved
// invitation token. Exercise Business entry on a fresh verified session.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require('playwright');
const origin='https://direct-review.invalid';
const offer={id:'b1200000-1234-4000-8222-000000000001',workspace_id:'b1200000-1234-4000-8222-000000000002',
  workspace_name:'Willow & <em>Stone</em>',role:'Member',revision:2,can_accept:true,expires_at:'2099-02-01T13:27:00Z'};
const other={...offer,id:'b1200000-1234-4000-8222-000000000003',workspace_id:'b1200000-1234-4000-8222-000000000004',
  workspace_name:'Alder Trading',role:'Reviewer'};
function mount(offer){
  const uid='employee',email='employee@example.invalid';
  const escape=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
  Object.assign(window,{
    root:document.querySelector('#app'),dlg:document.querySelector('#dialog'),userAccounts:null,
    workspaceVisit:1,data:null,calendarVisit:null,renderedGeneration:null,openingWorkspace:null,
    workspaceLogo:'Mushavo Budget',safe:escape,displayText:escape,redirectSessionError:()=>false,
    policyReview:{mount:(main,a,done)=>done(uid)},session:{accountType:'business',user:{id:uid,email}},
    mushavoAccounts:{isCurrent:v=>v===uid},MUSHAVO_CONFIG:{businessOnboarding:true,dualAccounts:true},
    workspaceUrl:(tab,id)=>'/workspace/?workspace='+id+'&tab='+tab,workspaceLabel:w=>w.name,
    setWorkspaceDrawer:()=>{},isWorkspaceRoute:()=>true,showWorkspaceSection:()=>{},
    btn:(title,url)=>'<a href="'+url+'">'+title+'</a>',money:()=>'$1.00',
    api:async()=>({plans:[],prices:[]}),q:s=>s,
    state:{offer,proof:true,consent:false,prompts:[],unexpected:[]},
    confirm:msg=>{state.prompts.push(msg);return state.consent;},
    async rpc(name,body){
      if(name==='business_orders')return state.orders;
      if(name==='business_onboarding')return structuredClone(state.entry);
      if(name==='invitation_mailbox_verified')return state.proof;
      if(name!=='answer_company_inbox'){state.unexpected.push(name);throw Error('Unexpected request '+name);}
      const calls=JSON.parse(sessionStorage.getItem('calls')||'[]');
      calls.push(body);sessionStorage.setItem('calls',JSON.stringify(calls));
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
  page.setDefaultTimeout(5000);
  page.on('pageerror',err=>errors.push(err.message));
  await page.route('**/*',r=>{
    const url=new URL(r.request().url());
    if(url.origin!==origin || r.request().resourceType()!=='document')return r.abort();
    return r.fulfill({contentType:'text/html',body:'<!doctype html><meta charset="utf-8"><body data-surface="workspace"><div id="app"></div><dialog id="dialog"></dialog>'});
  });
  await page.goto(origin+'/workspace/');
  for(const file of ['style.css','workspace-content.css','workspace-nav.css','mushavo.css','theme.css'])
    await page.addStyleTag({path:path.join(folder,file)});
  await page.evaluate(mount,offer);
  await page.addScriptTag({content:entry});
  const render=(changes={},query='',orders=[],spaces=[])=>page.evaluate(async args=>{
    const [changes,query,orders,spaces]=args;
    history.replaceState(null,'','/workspace/'+(query?'?'+query:''));
    state.entry={invitations:[],mode:'create',can_create:true,email_confirmed:true,mailbox_verified:true,
      link_invitations:[state.offer],...changes};
    state.orders=orders;
    await businessEntry.show({spaces,userId:'employee'},new URLSearchParams(query),1);
    if(!document.querySelector('h1'))throw Error('Unexpected entry screen: '+document.body.innerText);
  },[changes,query,orders,spaces]);
  const calls=()=>page.evaluate(()=>JSON.parse(sessionStorage.getItem('calls')||'[]'));
  const direct=page.locator('[data-join-company]');
  const join=direct.getByRole('button',{name:'Join company',exact:true});
  const heading=()=>page.locator('h1').textContent();
  await render();
  assert.equal(await heading(),'Join '+offer.workspace_name);
  assert.equal(await direct.count(),1);
  assert.equal(await page.locator('.company-tabs,em').count(),0);
  assert.equal(await join.isVisible(),true);
  const text=await direct.textContent();
  for(const value of ['employee@example.invalid','Member','Expires'])assert.ok(text.includes(value),value);
  const inbox=await direct.getByRole('link',{name:'Not now',exact:true}).getAttribute('href');
  assert.equal(inbox,'/workspace/?business=join');
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  assert.deepEqual(await calls(),[]);
  assert.deepEqual(await page.evaluate(()=>state.prompts),[]);
  for(const query of [new URL(inbox,origin).search.slice(1),'invitations=1']){
    await render({},query);
    assert.equal(await heading(),'Business invitations');
    assert.equal(await direct.count(),0);
  }
  await render({link_invitations:[offer,other]});
  assert.equal(await heading(),'Business invitations');
  assert.equal(await page.locator('[data-company-link]').count(),2);
  await render({invitations:[other]});
  assert.equal(await heading(),'Business invitations');
  await render({link_invitations:[{...offer,can_accept:false}]});
  assert.equal(await direct.count(),0);
  assert.equal(await page.getByRole('button',{name:'Join company',exact:true}).count(),0);
  for(const changes of [{link_invitations:[]},{link_invitations:[{...offer,expires_at:'2000-01-01T00:00:00Z'}]},
      {email_confirmed:false},{mailbox_verified:false}]){
    await render({...changes,mode:'join'});
    assert.equal(await direct.count(),0);
    assert.ok(!(await page.locator('main').textContent()).includes(offer.workspace_name));
  }
  for(const status of ['In review','Awaiting payment']){
    await render({},'',[{status,workspace_name:'Alder Trading'}]);
    assert.equal(await direct.count(),0);
  }
  await render({},'business=orders');
  assert.equal(await heading(),'Company orders');
  await render({},'business=create');
  assert.equal(await heading(),'Create your company');
  await render({mode:'join'},'',[],[{id:other.workspace_id,name:other.workspace_name}]);
  assert.equal(await direct.count(),0);
  assert.deepEqual(await calls(),[]);
  assert.deepEqual(await page.evaluate(()=>state.prompts),[]);
  await render();
  await join.click();
  assert.ok((await page.evaluate(()=>state.prompts[0])).includes(offer.workspace_name+' as Member'));
  assert.deepEqual(await calls(),[]);
  await page.evaluate(()=>{state.consent=true;state.entry.link_invitations=[{...state.offer,revision:3}];});
  await join.click();
  await page.getByRole('alert').waitFor();
  assert.deepEqual(await calls(),[]);
  await render();
  await page.evaluate(()=>{state.proof=false;});
  await join.click();
  await page.getByRole('alert').waitFor();
  assert.deepEqual(await calls(),[]);
  await render();
  await page.evaluate(()=>{state.proof=true;});
  assert.deepEqual(await page.evaluate(()=>state.unexpected),[]);
  await join.click();
  await page.waitForURL('**/workspace/?workspace='+offer.workspace_id+'&tab=Overview');
  assert.deepEqual(await calls(),[{p_id:offer.id,p_revision:offer.revision,p_workspace:offer.workspace_id,
    p_name:offer.workspace_name,p_role:offer.role,p_accept:true,p_consent:true}]);
  assert.deepEqual(errors,[]);
  console.log((phone?'320px':'1152px')+' direct company review passed, including list fallback, explicit consent and fresh invitation checks.');
  await page.close();
}
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN,args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND']});
  try{
    const web=process.env.WEB_ASSETS||path.resolve(__dirname,'../dist');
    await run(browser,web,false);
    assert.ok(process.env.ANDROID_ASSETS,'Set ANDROID_ASSETS to the extracted Android asset directory');
    await run(browser,process.env.ANDROID_ASSETS,true);
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});

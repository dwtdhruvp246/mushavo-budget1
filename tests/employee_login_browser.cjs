'use strict';
// Isolated Business login test. Direct review controls 10–24, 44–47, 58–59, 65–73, 79–80, 119.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),{chromium}=require('playwright');
const root=path.resolve(process.argv[2]||path.join(__dirname,'../dist')), origin='https://join-budget.invalid';
const before=process.argv[3]==='before';
const id=n=>'e2000001-1111-4222-8333-'+String(n).padStart(12,'0');
const account={id:id(1),email:'tari@example.invalid',user_metadata:{name:'Tari Moyo'},email_confirmed_at:'2027-01-01T18:23:40Z'};
const company={workspace_id:id(2),workspace_name:'Acacia Trading',id:id(3),revision:1,can_accept:true,role:'Member',expires_at:'2099-01-09T15:42:18Z'};
const token='fictional-employee-session', signupHash='s'.repeat(64);
const versions=fs.readFileSync(path.join(root,'workspace/index.html'),'utf8').match(/name="policy-versions" content="(\S+) ([^"]+)"/);
const mime={'.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.woff2':'font/woff2','.png':'image/png','.html':'text/html; charset=utf-8','.webmanifest':'application/manifest+json','.svg':'image/svg+xml','.ico':'image/x-icon'};
async function run(browser,width,height,dark=false){
 const context=await browser.newContext({viewport:{width,height},serviceWorkers:'block',timezoneId:'Africa/Johannesburg',colorScheme:dark?'dark':'light'});
 const page=await context.newPage(),issues=[],calls=[];
 page.setDefaultTimeout(10000);
 let confirmed=false,accepted=false;
 page.on('pageerror',e=>issues.push(e.message));
 await context.route('**/*',route=>{
  const req=route.request(),url=new URL(req.url()),p=url.pathname;
  const deny=reason=>{issues.push([reason,req.method(),p]);return route.abort()};
  const send=value=>route.fulfill({json:value});
  const script=s=>route.fulfill({body:s,contentType:mime['.js']});
  if(url.origin!==origin)return deny('unexpected origin');
  if(p==='/config.js')return script('window.MUSHAVO_CONFIG='+JSON.stringify({url:origin,siteOrigin:origin,key:'sb_publishable_fixture',dualAccounts:true,businessOnboarding:true}));
  if(p==='/favicon.ico')return route.fulfill({status:204});
  if(!p.startsWith('/auth/')&&!p.startsWith('/rest/')){
   const asset=p.endsWith('/')?p+'index.html':p==='/workspace'?'/workspace/index.html':p;
   const file=path.join(root,asset),type=mime[path.extname(file)];
   if(!type||!file.startsWith(root+'/')||!fs.existsSync(file))return deny('unexpected asset');
   let body=fs.readFileSync(file);
   // Bind production origin checks to the isolated fixture; never contact those origins.
   if(asset==='/account-email.js')body=body.toString().replace('https://mushavobudget.com',origin).replace(/https:\/\/[a-z]+\.supabase\.co/,origin);
   if(asset.endsWith('.html'))body=body.toString().replace(/<link rel="preconnect"[^>]*>/g,'');
   return route.fulfill({body,contentType:type});
  }
  const rpc=p.replace('/rest/v1/rpc/',''),body=req.postDataJSON()||{};
  calls.push(rpc);
  if(p==='/auth/v1/verify'&&body.type==='signup'&&body.token_hash===signupHash&&!confirmed){
   confirmed=true;return send({user:account,access_token:'fictional-signup'});
  }
  if(p==='/auth/v1/token'&&url.searchParams.get('grant_type')==='password'&&confirmed&&body.email===account.email&&body.password==='OnlyForFixture-2027'){
   return send({user:account,access_token:token,refresh_token:'fictional-refresh',expires_at:Math.floor(Date.now()/1000)+3600});
  }
  if(req.headers().authorization!=='Bearer '+token)return deny('unexpected auth');
  if(rpc==='app_access')return send({customer:true});
  if(rpc==='account_context')return send({account_type:'business',user_id:account.id});
  if(rpc==='policy_acceptance_status')return send({user_id:account.id,terms_version:versions[1],privacy_version:versions[2],accepted_at:'2027-01-01T18:23:23Z'});
  if(rpc==='/rest/v1/workspaces')return send(accepted?[{id:company.workspace_id,name:company.workspace_name,kind:'Business',plan:'Business',owner_id:id(4),currency:'USD',paid_through:'2099-12-31T00:00:00Z',business_setup_complete:true,business_preferences:{},additional_currencies:[],seats:2}]:[]);
  if(rpc==='business_onboarding')return send({mode:'join',can_create:true,invitations:[],email_confirmed:confirmed,mailbox_verified:confirmed,link_invitations:accepted?[]:[company]});
  if(rpc==='business_orders')return send([]);
  if(rpc==='invitation_mailbox_verified')return send(confirmed);
  if(rpc==='answer_company_inbox'&&!accepted&&body.p_id===company.id&&body.p_workspace===company.workspace_id&&body.p_role===company.role&&body.p_revision===company.revision&&body.p_name===company.workspace_name&&body.p_accept===true&&body.p_consent===true){
   accepted=true;
   return send({workspace_id:company.workspace_id,status:'Accepted'});
  }
  if(accepted&&rpc==='member_role')return send(company.role);
  if(accepted&&rpc==='record_workspace_visit')return send(null);
  if(accepted&&rpc==='business_notice_count')return send(0);
  if(accepted&&rpc==='business_book')return send({bills:[],payments:[],requests:[],income:[],budgets:[],setup:{draft:{draft_title:'Acacia team'}}});
  return deny('unexpected api');
 });
 try {
  await page.goto(origin+'/email/confirm/#token_hash='+signupHash);
  await page.getByRole('button',{name:'Confirm email'}).click();
  await page.getByRole('heading',{name:'Email confirmed'}).waitFor();
  await page.getByRole('link',{name:/sign in/i}).first().click();
  await page.locator('label:has(input[name="workspace_profile"][value="business"])').click();
  await page.locator('form[data-form="login"] input[name=email]').fill(account.email);
  await page.locator('form[data-form="login"] input[name=password]').fill('OnlyForFixture-2027');
  await page.locator('form[data-form="login"] button[type=submit]').click();
  await page.locator('.company-entry h1').waitFor();
  const title=await page.locator('.company-entry h1').innerText();
  const panel=page.locator('[data-join-company]');
  assert.equal(title,before?'Business invitations':'Join '+company.workspace_name);
  assert.equal(await panel.count(),before?0:1);
  assert(!accepted&&!calls.includes('answer_company_inbox'));
  assert.equal(calls.filter(v=>v==='/auth/v1/token').length,1);
  assert.equal(calls.filter(v=>v==='/auth/v1/verify').length,1);
  if(!before){
   assert.match(await panel.innerText(),/Member/);
   assert.ok((await panel.innerText()).includes(account.email));
   assert(!new URL(page.url()).search);
   await page.evaluate(()=>document.fonts.ready);
   if(process.env.JOIN_SHOTS)await page.screenshot({path:path.join(process.env.JOIN_SHOTS,'join-'+width+(dark?'-dark':'')+'.png'),fullPage:true});
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
   const join=page.getByRole('button',{name:'Join company',exact:true});
   page.once('dialog',d=>d.dismiss());
   await join.click();
   assert.equal(accepted,false);
   page.once('dialog',d=>d.accept());
   await join.click();
   await page.waitForURL(u=>u.searchParams.get('workspace')===company.workspace_id&&u.searchParams.get('tab')==='Overview');
   await page.locator('main .biz-screen').waitFor();
   assert.equal(calls.filter(v=>v==='answer_company_inbox').length,1);
   assert.equal(accepted,true);
  }
  assert.deepEqual(issues,[]);
  console.log([width,height,dark?'dark':'light',title,before?'Old landing confirmed':'Join confirmed, Overview rendered, no unexpected requests'].join(' | '));
 }catch(e){console.log('Failure',issues,calls,page.url(),(await page.locator('body').innerText()).slice(0,660));throw e;}
 finally{await context.close();}
}
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROME_BIN,headless:true,args:['--disable-background-networking','--disable-component-update','--host-resolver-rules=MAP * ~NOTFOUND']});
 try{await run(browser,1366,854);if(!before){await run(browser,390,844);await run(browser,320,640,true);}}finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});

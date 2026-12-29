'use strict';

// Run after scripts/build-routes.cjs. Both revisions get the same date, sample
// records and screen sizes. No local server, live API keys or accounts required.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {chromium} = require('playwright');
const [root, directory, revision] = process.argv.slice(2);
assert(root && directory && ['before','after'].includes(revision),
  'Usage: node tests/brand-preview.cjs <built-dist> <output-directory> <before|after>');
const dist = fs.realpathSync(root);
assert(fs.existsSync(path.join(dist,'index.html')), 'Build the routes before capturing previews');
fs.mkdirSync(directory,{recursive:true});
const origin='https://budget.test';
const now='2026-12-14T10:00:00Z';
const dates=day=>'2026-12-'+String(day).padStart(2,'0');
const comparison=require(path.join(dist,'plan-comparison.js'));
const plans=['Free','Personal','Family','Business'];
const spaces=['Personal','Family','Business'].map((kind,i)=>({
  kind,id:['home','family','company'][i],name:['My budget','Household','Sample Studio'][i],
  owner_id:'owner',plan:kind,currency:'USD',additional_currencies:[],paid_through:'2027-01-01T00:00:00Z',billing_cycle:'Monthly',
  business_setup_complete:true,business_preferences:{period_start:1,timezone:'Africa/Harare'}
}));
const roster=[{id:'owner',name:'Sam Example',role:'Owner'},{id:'member',name:'Alex Example',role:'Member'}];
const catalog=plans.map(plan=>({plan,title:plan,available:true,...comparison.plans[plan]}));
const prices=plans.slice(1).flatMap((plan,i)=>['Monthly','Annual'].map((cycle,term)=>({
  plan,id:'offer'+i+'-'+term,cycle,currency:'USD',active:true,
  included_seats:comparison.plans[plan].included_seats,amount:(i+1)*(term?50:5)+'.00'
})));
function bills(id) {
  const values=id==='family'?[['School fees','240.00',17],['Home insurance','45.00',21]]:
    [['Electricity','45.00',6],['Home internet','60.00',15],['Transport','75.00',18],['Rent','480.00',28]];
  return values.map(([name,amount,day],i)=>({id:id+i,workspace_id:id,name,amount,decimal_value:amount,
    currency:'USD',category:'Household',due_date:dates(day),recurrence:'Monthly',responsible:'owner'}));
}
function fixture(url,role) {
  const id=(url.searchParams.get('workspace_id')||'eq.home').slice(3);
  switch(url.pathname.split('/').pop()) {
    case 'token': return {access_token:'demo',refresh_token:'demo-refresh',expires_at:4102444800,
      user:{id:'owner',email:'sam@example.invalid',user_metadata:{full_name:'Sam Example'}}};
    case 'cashbook_access':return {allowed:true,reason:'personal',days_left:0};
    case 'reports_access':return {allowed:true,reason:'personal',days_left:18,server_time:now,expires_at:spaces[0].paid_through};
    case 'app_access':return role?{customer:false,staff_role:role}:{customer:true};
    case 'workspaces':return spaces;
    case 'bills':return bills(id);
    case 'payments':return url.searchParams.get('bills.workspace_id')==='eq.home'?
      bills('home').slice(0,2).map((bill,i)=>({id:'p'+i,bill_id:bill.id,due_date:bill.due_date,
        paid_date:dates(i?12:6),amount:i?'25.00':'45.00',method:'EFT',payer:'owner'})):[];
    case 'member_role':return 'Owner';
    case 'command_roster':case 'roster':return roster;
    case 'public_plan_comparison':return {plans:catalog,prices};
    case 'prices':return prices;
    case 'billing_summary':return {catalog,role:'Owner',plan:'Personal',status:'Active',currency:'USD',
      started_at:dates(1),paid_through:spaces[0].paid_through,cycle:'Monthly',active_items:4,history:[]};
    case 'family_hub':return {owner:true,editable:true,active:2,paid:5,available:3,payments:2,pending:0,
      started:dates(1),paid_through:spaces[1].paid_through,owned:1,limit:1,subscribed:true,
      family_offer:'available',invitations:[],people:roster.map((person,i)=>({...person,
        email:(i?'alex':'sam')+'@example.invalid',assigned:i?0:2,status:'Active',colour:i?'#075E56':'#047857'}))};
    case 'accounts':return [{id:'everyday',workspace_id:'home',name:'Everyday account',
      kind:'Bank',currency:'USD',opening:'250.00',balance_date:dates(1)}];
    case 'movements':return [['Salary','950.00',2],['Electricity','-45.00',6],['Home internet','-25.00',12]]
      .map(([label,amount,day],i)=>({id:'txn'+i,account_id:'everyday',workspace_id:'home',
        label,amount,currency:'USD',value_date:dates(day),payment_id:i?'p'+(i-1):null}));
    case 'business_book':return {income:[],payments:[],requests:[],budgets:[],
      bills:[{id:'vendor',name:'Materials',amount:'85.00',currency:'USD',reporting_currency:'USD',
        reporting_amount:'85.00',due_date:dates(16),recurrence:'Once-off',supplier:'Example Supplies'}],
      cashbook:{entries:[],checks:[],corrections:[],accounts:[{id:'bank',name:'Trading account',kind:'Bank',
        currency:'USD',balance:'1250.00',opening:'1250.00',opening_date:dates(1),archived:false}]}};
    case 'staff_navigation':return {role,customer:false,overview:{now,workspaces:null,
      services:['enquiries','tickets','invoices'].filter(key=>role==='Super Admin'||
        (role==='Finance'?key==='invoices':key!=='invoices')).map((key,i)=>({key,count:i+3,recent:[],
        buckets:[3,2,1,5,4,2,3].map((count,n)=>({day:dates(8+n),count:(count+i*2)%6}))}))}};
    default:return [];
  }
}

// When axe-core is installed, keep automated violations and cases requiring
// human review separate. Compare matching rule + selector on the same screen.
// A changed selector is not evidence that the redesign introduced an issue.
let axeScript;
try { axeScript=require.resolve('axe-core/axe.min.js'); }
catch(error) { if(error.code!=='MODULE_NOT_FOUND')throw error; }
const baselineFile=process.env.BRAND_AXE_BASELINE || path.join(directory,'before-axe.json');
const baseline=revision==='after' && fs.existsSync(baselineFile)?
  JSON.parse(fs.readFileSync(baselineFile,'utf8')).scans:[];
const scans=[];
async function audit(page,device,screen) {
  if(!axeScript)return;
  if(!await page.evaluate(()=>Boolean(window.axe)))await page.addScriptTag({path:axeScript});
  const scan=await page.evaluate(async()=>{
    const result=await window.axe.run(document,{
      runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']},
      resultTypes:['violations','incomplete']
    });
    const list=rules=>rules.flatMap(({id,help,nodes})=>nodes.map(node=>({
      id,help,target:node.target.join(' > '),impact:node.impact,detail:node.failureSummary
    })));
    return {version:result.testEngine.version,passedRules:result.passes.length,
      violations:list(result.violations),needsReview:list(result.incomplete)};
  });
  const prior=baseline.find(x=>x.device===device && x.screen===screen && x.version===scan.version);
  for(const key of ['violations','needsReview']){
    for(const finding of scan[key]){
      finding.baseline=revision==='before'?'original':!prior?'not compared':
        prior[key].some(x=>x.id===finding.id && x.target===finding.target)?
          'also detected before':'no matching baseline selector';
    }
  }
  scans.push({device,screen,...scan});
}

const results=[], failures=[];
async function run(browser,device,width,height) {
  const context=await browser.newContext({viewport:{width,height},isMobile:device!=='desktop',
    hasTouch:device!=='desktop',locale:'en-US',timezoneId:'Africa/Johannesburg',
    reducedMotion:'reduce',serviceWorkers:'block'});
  const page=await context.newPage();
  page.setDefaultTimeout(4000);
  await page.clock.setFixedTime(new Date(now));
  let role=null, current='startup';
  const issue=message=>{
    const description=device+' / '+current+' / '+message;
    failures.push(description);
    console.error(description);
  };
  page.on('pageerror',err=>issue(err.message));
  await context.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin) {
      issue('External request blocked: '+url.origin);
      return route.abort();
    }
    const name=decodeURIComponent(url.pathname);
    if(name==='/config.js')return route.fulfill({contentType:'application/javascript',
      body:'window.MUSHAVO_CONFIG={url:location.origin,key:"demo",siteOrigin:location.origin};'});
    if(name==='/api/exchange-rates')return route.fulfill({json:{base:'USD',as_of:now,rates:{USD:'1'}}});
    if(/^\/(auth|rest)\/v1\//.test(name)){
      const json=fixture(url,role);
      const headers=Array.isArray(json)?{'content-range':json.length?'0-'+(json.length-1)+'/'+json.length:'*/0'}:{};
      return route.fulfill({json,headers});
    }
    let file=path.resolve(dist,'.'+name);
    if(!path.extname(file))file=path.join(file,'index.html');
    if(!file.startsWith(dist+path.sep)||!fs.existsSync(file)||!fs.realpathSync(file).startsWith(dist+path.sep)) {
      issue('Missing local asset '+name);
      return route.fulfill({status:404,body:'Missing asset'});
    }
    if(file.endsWith('.html'))return route.fulfill({contentType:'text/html',
      body:fs.readFileSync(file,'utf8').replace(/<link rel="preconnect"[^>]*>/g,'')});
    return route.fulfill({path:file});
  });
  const capture=async suffix=>{
    const file=[revision,device,current,suffix].filter(Boolean).join('-')+'.png';
    await page.screenshot({path:path.join(directory,file),animations:'disabled'});
  };
  async function check(name,open,ready,interact,save=true) {
    current=name;
    try {
      if(typeof open==='function')await open();
      else await page.goto(origin+open,{waitUntil:'load'});
      await page.locator(ready).first().waitFor({state:'visible'});
      const metrics=await page.evaluate(async()=>{
        await document.fonts.ready;
        await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
        const width=document.documentElement.clientWidth;
        return {width,overflow:Math.max(document.documentElement.scrollWidth,document.body.scrollWidth)-width,
          inter:[...document.fonts].some(face=>face.family==='Inter' && face.status==='loaded'),
          font:getComputedStyle(document.body).fontFamily,title:document.title,
          clipped:[...document.querySelectorAll('h1,h2,button,a.btn,input,select')].filter(node=>{
            const r=node.getBoundingClientRect();
            return r.width>0 && r.left<width && r.right>0 && (r.left < -1 || r.right > width+1);
          }).map(node=>node.outerHTML.slice(0,65)).slice(0,5)};
      });
      results.push({device,name,...metrics});
      if(metrics.width!==width || metrics.overflow>1)issue('Viewport mismatch or overflow '+JSON.stringify(metrics));
      if(revision==='after' && (!metrics.inter || !metrics.font.startsWith('Inter') || metrics.clipped.length))
        issue('Font or clipping error '+JSON.stringify(metrics));
      if(save){
        await capture();
        await audit(page,device,name);
      }
      if(interact)await interact();
    } catch(error) {
      const hint=await page.locator('body').innerText({timeout:500}).catch(()=>'');
      issue(error.message+' | '+hint.slice(0,220));
      await capture('failed').catch(()=>{});
    }
  }
  const login=nextRole=>async()=>{
    role=nextRole;
    await page.evaluate(()=>localStorage.clear());
    await page.goto(origin+'/sign-in/');
    const form=page.locator('form[data-form="login"]');
    await form.locator('input[name=email]').fill('sam@example.invalid');
    await form.locator('input[name=password]').fill('fictional-preview');
    await form.locator('button[type=submit]').click();
    await page.waitForURL(url=>url.pathname.replace(/\/$/,'')===(role?'/admin':'/workspace'));
  };
  try {
    await check('home','/','main h1',async()=>{
      if(revision==='after' && width<1024){
        const menu=page.locator('.pub-menu'), toggle=page.locator('.pub-menu-toggle');
        await toggle.press('ArrowDown');
        await menu.waitFor({state:'visible'});
        assert(await menu.locator('a').first().evaluate(link=>document.activeElement===link),
          'ArrowDown should focus the first navigation link');
        await capture('menu');
        await page.keyboard.press('Escape');
        assert.equal(await toggle.getAttribute('aria-expanded'),'false','Escape should dismiss the menu');
        assert(await toggle.evaluate(button=>button===document.activeElement),'Menu toggle should regain focus');
      }
      const paid=page.locator('[data-demo-paid]');
      const initial=await paid.textContent();
      await page.locator('[data-demo-next]').click(); // Schedule the example bill.
      await page.locator('[data-demo-next]').click(); // Record the first installment.
      assert.notEqual(await paid.textContent(),initial,'Bill example did not advance');
      if(revision==='after'){
        await page.evaluate(()=>window.scrollTo(0,document.documentElement.scrollHeight));
        const back=page.locator('.pub-footer .back-to-top[data-past-intro=true]');
        await back.waitFor({state:'visible'});
        await back.click();
        await page.waitForFunction(()=>window.scrollY===0);
      }
    });
    for(const route of ['about','pricing','contact','privacy','terms','forgot-password','resend','create-account']){
      await check(route,'/'+route+'/','h1',null,['pricing','create-account'].includes(route));
    }
    await check('sign-in','/sign-in/','form[data-form=login]');
    await check('dashboard',login(null),'#command-center #cc-next-title',async()=>{
      await page.locator('.cc-spotlight [data-cc-record]').click();
      await page.locator('dialog[open] [data-form=cc-record]').waitFor();
      await capture('payment');
      await audit(page,device,'record-payment');
      const fits=await page.locator('dialog[open]').evaluate(dialog=>{
        const bounds=dialog.getBoundingClientRect();
        return bounds.left>=-1 && bounds.right<=innerWidth+1 && bounds.top>=-1 && bounds.bottom<=innerHeight+1
          && dialog.scrollWidth<=dialog.clientWidth+1;
      });
      if(!fits)issue('Record payment dialog overflows the viewport or scrolls sideways');
      await page.locator('dialog[open] [data-close]').click();
      await page.locator('dialog[open]').waitFor({state:'hidden'});
    });
    await check('payments','/workspace?workspace=home&tab=Payments','[data-purchase]');
    await check('cashbook','/workspace?workspace=home&tab=Cashbook','#cashbook-ledger .cb-row',async()=>{
      await page.locator('[data-cb-search]').fill('Salary');
      assert.equal(await page.locator('.cb-row').count(),1,'Cashbook filter should match one entry');
    });
    await check('reports','/workspace?workspace=home&tab=Reports','.month-bills');
    await check('settings','/workspace?workspace=home&tab=Settings','.settings-card',null,false);
    await check('customer-support','/workspace?workspace=home&tab=Support','form[data-form=ticket]',null,false);
    await check('subscription','/workspace?workspace=home&tab=Subscription','.bl-plan-grid',async()=>{
      await page.locator('[data-billing-action=cycle][data-cycle=Annual]').click();
      await page.locator('[data-billing-action=cycle][data-cycle=Annual][aria-pressed=true]').waitFor();
    });
    await check('members','/workspace?workspace=family&tab=Family+%26+Members','.family-hub .fh-record');
    await check('family','/workspace?workspace=family&tab=Dashboard','#command-center #cc-next-title');
    await check('business','/workspace?workspace=company&tab=Overview','.biz-overview-grid');
    for(const staffRole of ['Super Admin','Support','Finance']){
      await check(staffRole==='Super Admin'?'staff':staffRole.toLowerCase(),login(staffRole),
        '#staff-content [data-staff-chart]',async()=>{
          assert.equal(await page.locator('.staff-role').first().textContent(),staffRole);
          const tabs=await page.locator('#staff-sections a').evaluateAll(links=>
            links.map(link=>new URL(link.href).searchParams.get('tab')).filter(Boolean));
          if(staffRole==='Super Admin')assert(tabs.includes('Users') && tabs.includes('Plans'),'Admin navigation missing');
          else assert.deepEqual(tabs.sort(),staffRole==='Finance'?['Dashboard','Finance']:['Dashboard','Enquiries','Support'],
            'Staff console navigation must respect '+staffRole+' permissions');
          await page.locator('select[data-period]').selectOption('30');
          assert.equal(await page.locator('.staff-column').count(),6,'Expected six five-day bars');
        },staffRole==='Super Admin');
    }
  } finally { await context.close(); }
}

(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,
    args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND']});
  try {
    await Promise.all([run(browser,'desktop',1440,1000),run(browser,'tablet',820,1080),run(browser,'mobile',390,844)]);
  } finally {
    await browser.close();
    const violations=scans.flatMap(x=>x.violations);
    const needsReview=scans.flatMap(x=>x.needsReview);
    const summary={screens:scans.length,violations:violations.length,
      alsoDetectedBefore:violations.filter(x=>x.baseline==='also detected before').length,
      needsReview:needsReview.length};
    console.log(revision+' accessibility:',axeScript?summary:'axe-core not installed, skipped');
    fs.writeFileSync(path.join(directory,revision+'-axe.json'),JSON.stringify({
      revision,enabled:Boolean(axeScript),summary,scans
    },null,2));
    fs.writeFileSync(path.join(directory,revision+'-checks.json'),JSON.stringify({revision,results,failures},null,2));
  }
  console.log(revision+': '+results.length+' screens measured, '+failures.length+' issues');
  if(revision==='after' && (failures.length || scans.some(scan=>scan.violations.length)))process.exitCode=1;
})().catch(error=>{console.error(error);process.exitCode=1;});

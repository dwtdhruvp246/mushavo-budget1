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
  owner_id:'owner',plan:kind,currency:'USD',additional_currencies:[],paid_through:'2099-12-31T00:00:00Z',
  business_setup_complete:true,business_preferences:{period_start:1,timezone:'Africa/Harare'}
}));
const roster=[{id:'owner',name:'Sam Example',role:'Owner'},{id:'member',name:'Alex Example',role:'Member'}];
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
    case 'app_access':return role?{customer:false,staff_role:role}:{customer:true};
    case 'workspaces':return spaces;
    case 'bills':return bills(id);
    case 'payments':return url.searchParams.get('bills.workspace_id')==='eq.home'?
      bills('home').slice(0,2).map((bill,i)=>({id:'p'+i,bill_id:bill.id,due_date:bill.due_date,
        paid_date:dates(i?12:6),amount:i?'25.00':'45.00',method:'EFT',payer:'owner'})):[];
    case 'member_role':return 'Owner';
    case 'command_roster':case 'roster':return roster;
    case 'public_plan_comparison':return {
      plans:plans.map(plan=>({plan,available:true,...comparison.plans[plan]})),
      prices:plans.slice(1).map((plan,i)=>({plan,id:'offer'+i,cycle:'Monthly',currency:'USD',active:true,amount:(i+1)*5+'.00'}))
    };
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
          font:getComputedStyle(document.body).fontFamily,title:document.title,
          clipped:[...document.querySelectorAll('h1,h2,button,a.btn,input,select')].filter(node=>{
            const r=node.getBoundingClientRect();
            return r.width>0 && r.left<width && r.right>0 && (r.left < -1 || r.right > width+1);
          }).map(node=>node.outerHTML.slice(0,65)).slice(0,5)};
      });
      results.push({device,name,...metrics});
      if(metrics.width!==width || metrics.overflow>1)issue('Viewport mismatch or overflow '+JSON.stringify(metrics));
      if(save)await capture();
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
      const paid=page.locator('[data-demo-paid]');
      const initial=await paid.textContent();
      await page.locator('[data-demo-next]').click(); // Schedule the example bill.
      await page.locator('[data-demo-next]').click(); // Record the first installment.
      assert.notEqual(await paid.textContent(),initial,'Bill example did not advance');
    });
    for(const route of ['about','pricing','contact','privacy','terms','forgot-password','resend','create-account']){
      await check(route,'/'+route+'/','h1',null,['pricing','create-account'].includes(route));
    }
    await check('sign-in','/sign-in/','form[data-form=login]');
    await check('dashboard',login(null),'#command-center #cc-next-title',async()=>{
      await page.locator('.cc-spotlight [data-cc-record]').click();
      await page.locator('dialog[open] [data-form=cc-record]').waitFor();
      await capture('payment');
      await page.locator('dialog[open] [data-close]').click();
      await page.locator('dialog[open]').waitFor({state:'hidden'});
    });
    await check('payments','/workspace?workspace=home&tab=Payments','[data-purchase]');
    await check('family','/workspace?workspace=family&tab=Dashboard','#command-center #cc-next-title');
    await check('business','/workspace?workspace=company&tab=Overview','.biz-overview-grid');
    for(const staffRole of ['Super Admin','Support','Finance']){
      await check(staffRole==='Super Admin'?'staff':staffRole.toLowerCase(),login(staffRole),
        '#staff-content [data-staff-chart]',async()=>{
          assert.equal(await page.locator('.staff-role').first().textContent(),staffRole);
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
    fs.writeFileSync(path.join(directory,revision+'-checks.json'),JSON.stringify({revision,results,failures},null,2));
  }
  console.log(revision+': '+results.length+' screens measured, '+failures.length+' issues');
  if(revision==='after' && failures.length)process.exitCode=1;
})().catch(error=>{console.error(error);process.exitCode=1;});

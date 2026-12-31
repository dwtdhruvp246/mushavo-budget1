'use strict';
// Offline Chromium test. The browser runs the checkout scripts against an in-memory API.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const origin='https://first-company.invalid';
const buyer='a0000000-0000-4000-8000-000000000001';
const other='a0000000-0000-4000-8000-000000000002';
const handoff='a0000000-0000-4000-8000-000000000003';
const request='a0000000-0000-4000-8000-000000000004';
const price={id:'a0000000-0000-4000-8000-000000000005',plan:'Business',cycle:'Annual',
  currency:'USD',amount:'120.00',included_seats:5,term_seat_price:'12.00',active:true};
const name='Sample Shop & Co';
const start={price:price.id,seats:6,name,country:'ZW'};
const startArgs={p_price:price.id,p_seats:6,p_name:name,p_country:'ZW'};
const order={business_order:true,buyer_id:buyer,workspace_id:null,plan:'Business',cycle:'Annual',
  currency:'USD',name,requested_seats:6,price_id:price.id,purchase_type:'new',payment_country:'ZW',
  invoice_id:null,status:null,request_id:request,amount:'132.00',prices:[price]};

async function fixture(browser,{actor=buyer,type='business',enabled=true}={}) {
  const ctx=await browser.newContext({serviceWorkers:'block'});
  ctx.setDefaultTimeout(7000);
  const page=await ctx.newPage(),failures=[],calls=[];
  page.on('pageerror',e=>failures.push(e.message));
  const expires=minutes=>new Date(Date.now()+minutes*60000).toISOString();
  const selection={...order,expires_at:expires(30)};
  const quote={business_order:true,buyer_id:buyer,workspace_id:null,plan:price.plan,cycle:price.cycle,currency:price.currency,
    price_id:price.id,purchase_type:'new',name,requested_seats:6,seats:6,included_seats:5,current_seats:0,
    base_amount:price.amount,amount:order.amount,term_seat_price:price.term_seat_price,
    term_start:expires(0),term_end:expires(365*24*60),quoted_at:expires(0),expires_at:expires(15),
    payment_country:'ZW',payment_methods:[{country:'ZW',key:'cash',label:'Cash',revision:1,
      details:{instructions:'Fictional payment destination'}}]};
  const scripts=['runtime','currency-data','currency-core','currencies','auth','shared','plan-comparison',
    'workspace-billing','policy-review','checkout'].map(s=>'/'+s+'.js');
  const files=new Map(scripts.map(file=>[file,fs.readFileSync(path.join(__dirname,'../dist',file),'utf8')]));
  await ctx.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url()),p=url.pathname;
    const deny=()=>{failures.push(req.method()+' '+url.href);return route.abort();};
    if(url.origin!==origin)return deny();
    if(req.resourceType()==='document' && ['/workspace/','/checkout/'].includes(p)) {
      const tags=(p==='/checkout/'?scripts:scripts.slice(0,-2)).map(f=>'<script src="'+f+'"></script>').join('');
      return route.fulfill({contentType:'text/html',body:'<!DOCTYPE html><meta name="policy-versions" content="terms privacy">'+
        '<body data-surface="workspace"><div id="app"></div><dialog id="dialog"></dialog><div id="toast"></div>'+
        '<script>window.MUSHAVO_CONFIG={url:location.origin,key:"fictional",dualAccounts:true,businessOnboarding:'+enabled+'}</script>'+tags});
    }
    if(files.has(p))return route.fulfill({contentType:'application/javascript',body:files.get(p)});
    if(['/assets/mushavo-m-budget.png','/favicon.ico'].includes(p))return route.fulfill({status:204});
    if(req.method()!=='POST'||!p.startsWith('/rest/v1/rpc/')||req.headers().authorization!=='Bearer fictitious-'+actor)return deny();
    const rpc=p.slice('/rest/v1/rpc/'.length),body=req.postDataJSON();
    calls.push({rpc,body});
    const json=value=>route.fulfill({json:value});
    if(rpc==='app_access')return json({customer:true});
    if(rpc==='account_context')return json({account_type:type,user_id:actor});
    if(rpc==='policy_acceptance_status')return json({user_id:actor,terms_version:'terms',
      privacy_version:'privacy',accepted_at:'2026-12-30T12:00:00Z'});
    if(rpc==='start_company_checkout')return json(handoff);
    // Deliberately return a different buyer's selection in the denial case. Even a
    // stale response must be rejected before any company or payment data is shown.
    if(rpc==='read_browser_checkout')return json(selection);
    if(rpc==='billing_quote')return json(quote);
    if(rpc==='billing_submit') {
      selection.status='In review';
      selection.invoice_id=request;
      return json(request);
    }
    return deny();
  });
  await page.goto(origin+'/workspace/');
  await page.evaluate(id=>checkAccess({user:{id,email:'buyer@example.invalid',email_confirmed_at:'2026-12-30T12:00:00Z'},
    access_token:'fictitious-'+id,refresh_token:'fictitious-refresh'}),actor);
  return {ctx,page,failures,quote,selection,requests:rpc=>calls.filter(c=>c.rpc===rpc).map(c=>c.body)};
}

async function enterPayment(page) {
  await page.locator('select[name=method]').selectOption('Cash');
  await page.getByText('Fictional payment destination',{exact:true}).waitFor();
  await page.locator('input[name=payerName]').fill(name);
  await page.locator('input[name=reference]').fill('SAMPLE-100');
  return page.locator('input[name=paymentDate]').inputValue();
}

test('First Business order in Chromium',{skip:!process.env.CHROME_BIN},async t=>{
  const browser=await require('playwright').chromium.launch({executablePath:process.env.CHROME_BIN,
    headless:true,args:['--disable-background-networking','--disable-component-update','--host-resolver-rules=MAP * ~NOTFOUND']});
  t.after(()=>browser.close());
  await t.test('quotes and submits a new company without a Personal or existing Business workspace',async sub=>{
    const {ctx,page,failures,quote,requests}=await fixture(browser);
    sub.after(()=>ctx.close());
    await page.evaluate(args=>workspaceBilling.startCompany(args),start);
    await page.waitForURL(origin+'/checkout/');
    assert.deepEqual(requests('start_company_checkout'),[startArgs]);
    await page.getByText('Review your quote',{exact:true}).waitFor();
    assert.equal(page.url(),origin+'/checkout/');
    assert.equal(await page.evaluate(()=>history.state.checkoutId),handoff);
    const visible=await page.locator('#checkout-content').innerText();
    assert.match(visible,/\bnew\b/i);
    assert.doesNotMatch(visible,/renew|personal/i);
    assert.ok(visible.includes(name));
    assert.match(visible,/Business/);
    assert.match(visible,/Annual/);
    assert.match(visible,/132\.00/);
    const expected={p_workspace:null,p_price:price.id,p_purchase:'new',p_name:name,p_seats:6};
    assert.deepEqual(requests('billing_quote'),[{...expected,p_country:'ZW'}]);
    assert.equal(requests('billing_submit').length,0);
    const paymentDate=await enterPayment(page);
    await page.locator('[data-web-checkout] [type=submit]').click();
    await page.getByText('Payment submitted for review',{exact:true}).waitFor();
    await page.waitForFunction(()=>data?.billing && !document.querySelector('[data-web-checkout]'));
    const submits=requests('billing_submit');
    assert.equal(submits.length,1);
    assert.deepEqual(submits[0],{...expected,p_id:request,p_quote:quote,p_method:'Cash',p_payer_name:name,
      p_date:paymentDate,p_ref:'SAMPLE-100',p_proof:null,p_notes:null});
    assert.deepEqual(requests('billing_quote'),Array(2).fill({...expected,p_country:'ZW'}));
    assert.ok(requests('read_browser_checkout').length>=3);
    for(const read of requests('read_browser_checkout'))assert.deepEqual(read,{p_id:handoff});
    await page.getByRole('button',{name:'View Business orders'}).click();
    await page.waitForURL(origin+'/workspace/?business=orders');
    assert.equal(requests('billing_submit').length,1);
    assert.deepEqual(failures,[]);
  });
  await t.test('refuses payment if the handoff buyer changes during checkout',async sub=>{
    const {ctx,page,failures,selection,requests}=await fixture(browser);
    sub.after(()=>ctx.close());
    await page.goto(origin+'/checkout/#handoff='+handoff);
    await enterPayment(page);
    selection.buyer_id=other;
    await page.locator('[data-web-checkout] [type=submit]').click();
    await page.getByText(/Checkout has changed/).waitFor();
    assert.equal(requests('read_browser_checkout').length,2);
    assert.equal(requests('billing_quote').length,1);
    assert.deepEqual(requests('billing_submit'),[]);
    assert.deepEqual(failures,[]);
  });
  await t.test('refuses a quote for another buyer before presenting payment methods',async sub=>{
    const {ctx,page,failures,quote,requests}=await fixture(browser);
    sub.after(()=>ctx.close());
    quote.buyer_id=other;
    await page.goto(origin+'/checkout/#handoff='+handoff);
    await page.getByText(/Check the selected Business offer/).waitFor();
    assert.equal(await page.locator('select[name=method]').count(),0);
    assert.equal(await page.locator('[data-web-checkout] [type=submit]').isVisible(),false);
    assert.deepEqual(requests('billing_submit'),[]);
    assert.deepEqual(failures,[]);
  });
  await t.test('native transport opens only the opaque ticket and never collects payment',async sub=>{
    const {ctx,page,failures,requests}=await fixture(browser);
    sub.after(()=>ctx.close());
    await page.evaluate(()=>{globalThis.Capacitor={isNativePlatform:()=>true};});
    await assert.rejects(page.evaluate(args=>workspaceBilling.startCompany(args),start),/open the browser/);
    assert.deepEqual(requests('start_company_checkout'),[]);
    const opened=await page.evaluate(async args=>{
      const tickets=[];
      globalThis.phoneCheckout={open:(...values)=>tickets.push(values)};
      await workspaceBilling.startCompany(args);
      return tickets;
    },start);
    assert.deepEqual(opened,[[handoff]]);
    assert.equal(page.url(),origin+'/workspace/');
    assert.deepEqual(requests('start_company_checkout'),[startArgs]);
    assert.deepEqual(requests('billing_quote'),[]);
    assert.deepEqual(requests('billing_submit'),[]);
    assert.deepEqual(failures,[]);
  });
  for(const [label,options] of [['wrong buyer',{actor:other}],['Personal account',{type:'personal'}],
    ['disabled Business pilot',{enabled:false}]]) {
    await t.test('rejects a '+label+' before showing company information',async sub=>{
      const {ctx,page,failures,requests}=await fixture(browser,options);
      sub.after(()=>ctx.close());
      if(options.type==='personal'||options.enabled===false) {
        await assert.rejects(page.evaluate(args=>workspaceBilling.startCompany(args),start),/Business account/);
        assert.deepEqual(requests('start_company_checkout'),[]);
      }
      await page.goto(origin+'/checkout/#handoff='+handoff);
      await page.getByText('Checkout unavailable',{exact:true}).waitFor();
      assert.deepEqual(requests('read_browser_checkout'),[{p_id:handoff}]);
      assert.equal((await page.locator('body').innerText()).includes(name),false);
      assert.equal(await page.locator('[data-web-checkout]').count(),0);
      assert.deepEqual(requests('billing_quote'),[]);
      assert.deepEqual(requests('billing_submit'),[]);
      assert.deepEqual(failures,[]);
    });
  }
});

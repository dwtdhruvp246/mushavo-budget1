'use strict';
// No credentials, external provider or live backend. Exercise the released JS
// at phone and desktop widths with the same fictional subscription choices.
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {pathToFileURL}=require('node:url'),{spawnSync}=require('node:child_process');
const dist=path.resolve(__dirname,'../dist'),phone=fs.existsSync(path.join(dist,'mobile.js'));

async function exercise(phone) {
  const check=(v,msg)=>{if(!v)throw Error(msg);},get=s=>document.querySelector(s);
  const change=(el,v)=>{el.value=v;el.dispatchEvent(new Event('change',{bubbles:true}));};
  const flush=()=>new Promise(ok=>setTimeout(ok,20));
  const fits=el=>check(el.clientWidth>0 && el.scrollWidth<=el.clientWidth+1 &&
      document.documentElement.scrollWidth<=innerWidth+1,'Overflow at '+innerWidth+' in '+el.tagName);
  session={user:{id:'owner'},appAccess:{customer:true},access_token:'fixture'};
  const id='345eadb1-21f1-4336-be2b-34481bf0aeee',request='ddf216eb-8627-474b-83ed-cc0c53bc1324';
  const rows=['Personal','Family','Business'].map((plan,k)=>({plan,id:'price-'+plan,currency:'USD',
    cycle:k?'Annual':'Monthly',included_seats:k?3:1,amount:'18.03',monthly_seat_price:'2.30',term_seat_price:'25.00'}));
  const catalog=rows.map(r=>({plan:r.plan,available:true,included_seats:r.included_seats}));
  const calls=[],opened=[];
  let previous,selection,lost=false,rejectLink=false;
  globalThis.phoneCheckout={open:async token=>{opened.push(token);}};
  function fixture(plan) {
    const w={kind:plan,id:'budget-'+plan,plan:plan==='Personal'?'Free':plan,name:'Test <b data-bad>budget</b>',owner_id:'owner',currency:'USD'};
    const b={role:'Owner',id:w.id,plan:w.plan,prices:rows,catalog,status:'Active',seats:4,used:3,
      cycle:plan==='Personal'?'Monthly':'Annual',currency:'USD',started_at:'2026-01-01',paid_through:'2099-12-31'};
    return data={w,billing:b,userId:'owner',spaces:[w],role:'Owner'};
  }
  api=async(path,opts)=>{
    check(path.startsWith('/rest/v1/rpc/'),'Unexpected data read');
    const name=path.split('/').at(-1),a=opts.body;
    calls.push({name,a});
    if(name==='start_browser_checkout') {
      previous=a;
      return id;
    }
    if(name==='read_browser_checkout') {
      if(rejectLink)throw Error('Checkout has expired.');
      check(a.p_id===id,'Read the wrong checkout');
      return selection;
    }
    if(name==='billing_submit'||name==='submit_invoice') {
      check(a.p_id===request,'Request identity changed');
      selection={...selection,status:'In review',invoice_id:request};
      if(lost){lost=false;throw Error('Simulated connection loss');}
      return request;
    }
    if(name!=='billing_quote')throw Error('Unexpected request '+name);
    const p=rows.find(p=>p.id===a.p_price);
    return {plan:p.plan,cycle:p.cycle,workspace_id:a.p_workspace,price_id:p.id,purchase_type:a.p_purchase,
      amount:'18.03',base_amount:'18.03',included_seats:p.included_seats,requested_seats:a.p_seats,
      current_seats:4,term_seat_price:'25.00',monthly_seat_price:'2.30',currency:p.currency,term_start:'2026-12-01',
      term_end:'2027-12-01',payment_country:a.p_country,expires_at:new Date(Date.now()+600000).toISOString(),
      payment_methods:a.p_country==='ZW'?[{key:'ecocash',country:'ZW',label:'EcoCash',details:{name:'Fixture',number:'Example wallet'}}]:[]};
  };
  const examples=[['Personal','Personal','choose'],['Personal','Family','choose'],['Personal','Business','choose'],
    ['Family','Family','renew'],['Business','Business','renew'],['Family','Family','seats'],['Business','Business','seats']];
  for(const [kind,plan,action] of examples) {
    fixture(kind);
    const price=rows.find(p=>p.plan===plan);
    await workspaceBilling.open(action,data.w.id,plan,price.id);
    const f=dlg.querySelector('[data-start-checkout]');
    check(f&&dlg.open&&!f.elements.reference&&!f.elements.payerName&&!f.elements.proof,'Payment fields in native client');
    check(!get('[data-bad]')&&f.textContent.includes('Continue in browser'),'Missing browser disclosure or unsafe text');
    if(f.elements.workspaceName)change(f.elements.workspaceName,'Test & Co.');
    if(f.elements.seats)change(f.elements.seats,action==='seats'?'2':'7');
    fits(dlg);
    f.requestSubmit();await flush();
    check(!dlg.open&&opened.at(-1)===id,'Handoff failed '+plan+' '+f.textContent);
    check(previous.p_price===price.id&&previous.p_purchase===(kind!==plan?'new':action==='seats'?'seats':'renew')&&
      previous.p_seats===(action==='seats'?2:plan==='Personal'?1:7),'Selection lost');
    if(kind!==plan)check(previous.p_name==='Test & Co.','Workspace name lost');
  }
  check(opened.length===examples.length&&calls.every(c=>c.name==='start_browser_checkout'),'Unexpected mobile payment');
  delete globalThis.phoneCheckout;
  if(phone){
    fixture('Personal');
    await workspaceBilling.open('choose',data.w.id,'Personal',rows[0].id);
    dlg.querySelector('form').requestSubmit();await flush();
    check(dlg.open&&dlg.querySelector('[data-billing-error]').textContent&&!dlg.querySelector('[name=reference]'),'Missing bridge should stop checkout');
    return;
  }
  globalThis.browserCheckout={refresh:()=>workspaceBilling.checkout(data,selection)};
  for(const [kind,plan,action] of examples){
    fixture(kind);
    const price=rows.find(p=>p.plan===plan);
    const purchase=kind!==plan?'new':action==='seats'?'seats':'renew';
    selection={id,request_id:request,workspace_id:data.w.id,plan,cycle:price.cycle,price_id:price.id,currency:'USD',purchase_type:purchase,
      name:kind!==plan?'Test & Co.':null,requested_seats:action==='seats'?2:plan==='Personal'?1:7,status:null};
    await browserCheckout.refresh();
    const f=get('[data-web-checkout]');
    check(f&&f.textContent.includes('18.03')&&f.elements.paymentCountry&&!f.elements.reference,'Incorrect initial quote');
    check(!get('[data-bad]')&&!f.elements.method,'Unsafe label or payment destination');
    change(f.elements.paymentCountry,'ZW');await flush();
    change(f.elements.method,'EcoCash');
    check(f.textContent.includes('Example wallet'),'Missing country-specific details');
    change(f.elements.payerName,'Fictional person');
    change(f.elements.reference,'TEST-ONLY');
    fits(f);fits(get('#checkout-content'));
    const before=calls.filter(c=>c.name==='billing_submit').length;
    if(kind==='Personal'&&plan==='Personal'){
      rejectLink=true;
      f.requestSubmit();await flush();
      check(f.querySelector('[data-billing-error]').textContent.includes('expired')&&!calls.some(c=>c.name==='billing_submit'),'Expired selection was submitted');
      rejectLink=false;lost=true;
    }
    f.requestSubmit();await flush();
    if(f.isConnected) {f.requestSubmit();await flush();}
    const writes=calls.filter(c=>c.name==='billing_submit');
    check(writes.length===before+1&&writes.at(-1).a.p_quote.payment_country==='ZW'&&writes.at(-1).a.p_method==='EcoCash'&&
      writes.at(-1).a.p_purchase===purchase,'Duplicate or incorrect submission');
    check(!get('[data-web-checkout]')&&get('#checkout-content').textContent.includes('submitted for review'),'Review not shown');
    check(data.w.plan===(kind==='Personal'?'Free':kind),'Access changed without approval');
    selection.status='Approved';
    get('[data-billing-action=checkout-refresh]').click();await flush();
    check(get('#checkout-content').textContent.includes('Payment approved'),'Approved status missing');
  }
  selection={...selection,status:'Awaiting payment',invoice_id:request,currency:'ZAR',amount:'22.00'};
  await browserCheckout.refresh();
  const form=get('[data-web-checkout]');
  change(form.elements.payerName,'Fictional payer');change(form.elements.reference,'DRAFT-ONLY');
  form.requestSubmit();await flush();
  check(calls.filter(c=>c.name==='submit_invoice').length===1&&!get('[data-web-checkout]'),'Draft must use existing invoice');
}

const chrome=[process.env.CHROME_BIN,'/usr/bin/google-chrome','/usr/bin/chromium'].find(p=>p&&fs.existsSync(p));
assert.ok(chrome);
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'checkout-controls-'));
try {
  const url=f=>pathToFileURL(path.join(dist,f)).href;
  const styles=['style','workspace-content','workspace-billing',...(phone?[]:['checkout']),'mushavo','theme'];
  const scripts=['unsaved-work','currency-data','currency-core','runtime','plan-comparison','workspace-billing'];
  fs.writeFileSync(path.join(dir,'view.html'),'<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="connect-src \'none\'; form-action \'none\'">'+
    styles.map(s=>'<link rel="stylesheet" href="'+url(s+'.css')+'">').join('')+
    '<body data-surface="workspace"><div id="app"><main id="workspace-content" class="wrap workspace-content"><div id="checkout-content"></div></main></div><dialog id="dialog"></dialog><div id="toast"></div>'+
    scripts.map(s=>'<script src="'+url(s+'.js')+'"></script>').join('')+
    '<script>const done=s=>parent.postMessage(s,"*");('+exercise.toString()+')('+phone+').then(()=>done("passed"),e=>done(e.stack||String(e)))</script>');
  for(const width of [320,1200]) {
    const file=path.join(dir,'index.html');
    fs.writeFileSync(file,'<!doctype html><output id="result">pending</output><script>onmessage=e=>document.getElementById("result").textContent=e.data;</script>'+
      '<iframe width="'+width+'" height="920" src="view.html?tab=Subscription"></iframe>');
    const run=spawnSync(chrome,['--headless=new','--no-sandbox','--disable-dev-shm-usage','--disable-gpu',
      '--disable-background-networking','--allow-file-access-from-files','--user-data-dir='+path.join(dir,'profile'+width),
      '--window-size=1360,1050','--virtual-time-budget=5000','--dump-dom',pathToFileURL(file).href],
      {encoding:'utf8',timeout:30000,maxBuffer:1024*1024});
    assert.equal(run.status,0,run.error?.message || 'Could not run Chrome');
    const result=run.stdout.match(/<output id="result">([^<]*)<\/output>/)?.[1];
    assert.equal(result,'passed','Checkout controls '+width+'px, '+result);
  }
  console.log('Chrome verified '+(phone?'packaged Android handoff':'browser checkout and manual review')+' across Personal, Family and Business.');
} finally {fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});}

'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {spawnSync} = require('node:child_process');

async function examples() {
  const check = (truth,message) => { if(!truth)throw Error(message); };
  const select = selector => document.querySelector(selector);
  const change = (node,value) => {node.value=value;node.dispatchEvent(new Event('change',{bubbles:true}));};
  const warnsOnLeave = () => !window.dispatchEvent(new Event('beforeunload',{cancelable:true}));
  const flush = () => new Promise(r=>setTimeout(r,20));
  const choose = plan => select('.bl-plan [data-plan="'+plan+'"]');
  const home={id:'personal',kind:'Personal',name:'My budget',plan:'Free',currency:'USD',owner_id:'alice'};
  const family={id:'family',kind:'Family',name:'Family fixture',plan:'Family',currency:'USD',billing_cycle:'Annual',owner_id:'alice',paid_through:'2099-02-01T00:00:00Z'};
  const company={...family,id:'business',kind:'Business',plan:'Business',name:'Business fixture'};
  const foreign={...family,id:'joined',owner_id:'bob',name:'Invited family'};
  const spaces=[home,family,foreign,company];
  const catalog=['Free','Personal','Family','Business'].map(plan=>({plan,title:plan,description:'Test offer',included_seats:plan==='Family'?4:1,item_limit:plan==='Free'?5:null,features:['Finance analytics'],available:plan!=='Business'}));
  const prices=[{id:'p',plan:'Personal',cycle:'Monthly',currency:'USD',amount:'11.21'},
    {id:'f',plan:'Family',cycle:'Annual',currency:'USD',amount:'90.00',included_seats:null,monthly_seat_price:'2.00'},
    {id:'fy',plan:'Family',cycle:'Annual',currency:'JPY',amount:'15000',included_seats:4,monthly_seat_price:'700'},
    {id:'b',plan:'Business',cycle:'Annual',currency:'USD',amount:'1000.00',included_seats:3,term_seat_price:'150.00',monthly_seat_price:null}];
  const bills=Array.from({length:6},(_,i)=>({id:'bill-'+i,name:'Payment '+i,active:i<5}));
  function scope(w) {
    return {w,spaces,billing:{catalog,prices,free_items:w===home?bills:[],plan:w.plan,status:'Active',cycle:w.billing_cycle,
      currency:'USD',seats:4,active:2,pending:1,used:3,history:[],active_items:5,pending_plans:[],paid_through:w.paid_through,
      started_at:w===home?null:'2098-02-01T00:00:00Z',role:w===foreign?'Member':'Owner',instructions:'Fixture payment instructions'}};
  }
  function paint(w) {data=scope(w);document.querySelector('main').innerHTML=renderWorkspaceBilling(data);}
  switchToWorkspaceScreen=async id=>paint(spaces.find(s=>s.id===id));
  const calls=[];
  let charged='1.00', instructions='Fixture payment destination', simulateLoss=false, rejectChanged=false, releaseFreeSave, paymentMethods;
  rpc=async (name,args)=>{
    calls.push({name,args});
    if(name==='save_free_payments')await new Promise(resolve=>{releaseFreeSave=resolve;});
    if(name==='billing_submit' && simulateLoss){simulateLoss=false;throw Error('Connection lost');}
    if(name==='billing_submit' && rejectChanged){
      rejectChanged=false;
      throw Object.assign(Error('Payment instructions changed. Refresh the quote before continuing.'),{status:400});
    }
    if(name!=='billing_quote')return;
    const price=prices.find(p=>p.id===args.p_price),extra=args.p_purchase==='seats';
    return {workspace_id:args.p_workspace,price_id:price.id,plan:price.plan,name:args.p_name || data.w.name,
      currency:price.currency,cycle:price.cycle,purchase_type:args.p_purchase,amount:extra?charged:price.amount,
      base_amount:price.amount,included_seats:price.included_seats || 4,seats:extra?4+args.p_seats:args.p_seats,
      current_seats:4,full_months:0,term_start:'2098-02-01T00:00:00Z',term_end:'2099-02-01T00:00:00Z',
      billing_month_start:'2098-03-01T00:00:00Z',billing_month_end:'2098-04-01T00:00:00Z',monthly_seat_price:price.monthly_seat_price,
      term_seat_price:price.term_seat_price,instructions,expires_at:'2098-03-01T00:15:00Z',
      ...(paymentMethods===undefined?{}:{payment_methods:extra && charged==='0.00'?[]:paymentMethods})};
  };
  api=async url=> {
    const params=new URL(url,'https://fixture.invalid').searchParams;
    check(params.get('user_id')==='eq.alice','Owner filter missing on billing history.');
    const page=Number(params.get('offset'));
    const invoices=Array.from({length:21},(_,idx)=>({id:'invoice-'+idx,status:'Approved',amount:'2.00',currency:'USD',receipt:'receipt-'+idx,plan:'Family',cycle:'Annual'}));
    return {rows:invoices.slice(page,page+20),total:21};
  };
  paint(home);
  check(select('[data-billing-root=personal]') && select('[data-billing-action=pay]'),'Owner should have billing controls.');
  const freeRows=[...choose('Free').closest('article').querySelectorAll('.bl-features li')];
  for (const feature of ['CSV export','Print and PDF reports']) {
    const row=freeRows.find(li=>li.textContent.includes(feature));
    check(row?.querySelector('[aria-label=Included]') && row.querySelector('small')?.textContent==='Monthly bill breakdown only',
      'Free must show the monthly scope directly in the '+feature+' row.');
  }
  const paidNote=document.getElementById(choose('Personal').getAttribute('aria-describedby'));
  check(paidNote && choose('Personal').closest('footer').contains(paidNote) && /payment reference.*approves the payment/.test(paidNote.textContent),
    'A paid choice must describe manual payment review before purchase.');
  const freeForm=select('[data-billing-free]');
  const boxes=freeForm.querySelectorAll('input');
  boxes[0].click();
  check(freeForm.querySelector('[type=submit]').disabled,'Four selections must not save.');
  boxes[5].click();
  const finishOtherOperation=globalThis.unsavedWork.begin();
  freeForm.requestSubmit();
  freeForm.hidden=true;
  finishOtherOperation();
  check(warnsOnLeave(),'The billing write must stay protected after another operation finishes.');
  freeForm.hidden=false;
  releaseFreeSave();
  await flush();
  check(!warnsOnLeave(),'The saved five-payment selection must clear its navigation warning.');
  check(calls.find(c=>c.name==='save_free_payments').args.p_bills.length===5,'Five-payment selector did not save exact selection.');
  function checkPaidQuote(amount,currency) {
    const summary=select('dialog .bl-quote'),reference=select('dialog [name=reference]');
    check(summary?.textContent.includes(money(amount,currency)) && summary.textContent.includes(instructions) &&
      reference && (summary.compareDocumentPosition(reference)&Node.DOCUMENT_POSITION_FOLLOWING),
      'The '+currency+' quote amount and destination must appear before customers enter a payment reference.');
  }
  check(choose('Personal').textContent.trim()==='Upgrade to Personal','The first Personal plan action must offer an upgrade.');
  choose('Personal').click();await flush();
  check(select('dialog [data-billing-title]')?.textContent==='Upgrade to Personal','First-time Personal purchase must use an upgrade heading.');
  checkPaidQuote('11.21','USD');
  check(!calls.some(c=>c.name==='billing_submit'),'Opening a first paid quote submitted a payment.');
  dlg.close();
  const configuredInstructions=instructions;
  instructions='   ';data.billing.instructions='';
  choose('Personal').click();await flush();
  const help=select('dialog .bl-quote a[href]');
  const destination=new URL(help?.getAttribute('href') || '', 'https://fixture.invalid');
  const offer={topic:'Sales',request:'payment-instructions',plan:'Personal',cycle:'Monthly',currency:'USD'};
  check(destination.pathname==='/contact' && Object.entries(offer).every(([key,value])=>destination.searchParams.get(key)===value) &&
    [...destination.searchParams].length===Object.keys(offer).length && help.target==='_blank' && help.relList.contains('noopener'),
    'A paid quote without instructions must open private help for the exact public offer while keeping the quote available.');
  check(!select('dialog [name=reference]') && select('dialog [type=submit]').hidden,'Missing instructions must offer help before requesting payment evidence.');
  select('dialog [data-billing-action=paid-reference]').click();await flush();
  check(document.activeElement===select('dialog [name=payerName]') && !select('dialog [type=submit]').hidden,
    'Customers who already paid must be taken to the payment evidence fields.');
  select('[name=payerName]').value='Personal fixture payer';
  select('[name=reference]').value='already-paid';
  select('dialog form').requestSubmit();await flush();
  const personalSubmission=calls.find(c=>c.name==='billing_submit');
  check(personalSubmission?.args.p_ref==='already-paid' && personalSubmission.args.p_quote.amount==='11.21' &&
    personalSubmission.args.p_purchase==='renew',
    'The customer who already paid must still be able to submit their Personal reference for review.');
  instructions=configuredInstructions;data.billing.instructions='Fixture payment instructions';
  select('[data-billing-action=cycle][data-cycle=Annual]').click();
  change(select('[data-billing-currency]'),'JPY');
  check(choose('Personal').disabled && !choose('Family').disabled,'Missing price must disable only the unavailable plan.');
  choose('Family').click();await flush();
  check(select('dialog [name=cycle]').value==='Annual' && select('dialog [name=currency]').value==='JPY','Catalogue filters must carry into the purchase.');
  check(select('[name=seats]').value==='4','Purchase default must use the catalogue seat allowance.');
  change(select('[name=workspaceName]'),'New family');await flush();
  check(!select('dialog [type=submit]').hidden,'A valid shared-workspace name should produce a quote.');
  checkPaidQuote('15000','JPY');
  check(select('[name=payerName]').required && !select('[name=payerName]').value,'The payer must be declared for a paid purchase.');
  select('[name=payerName]').value='Avery Fixture Ltd';
  select('[name=reference]').value='paid-123';
  simulateLoss=true;
  select('dialog form').requestSubmit();await flush();
  check(select('[data-billing-error]').textContent==='Connection lost','Lost response should keep the original purchase available for retry.');
  check(warnsOnLeave(),'The failed billing form must keep the edited quote protected.');
  select('dialog form').requestSubmit();await flush();
  check(!warnsOnLeave(),'The successful retry must release its form and operation protection.');
  const writes=calls.filter(c=>c.name==='billing_submit' && c.args.p_price==='fy');
  check(writes.length===2 && JSON.stringify(writes[0].args)===JSON.stringify(writes[1].args),'A lost response must replay the same request.');
  check(writes[0].args.p_payer_name==='Avery Fixture Ltd' && writes[0].args.p_workspace==='personal' && writes[0].args.p_purchase==='new','New Family must be a new shared workspace from Personal.');
  paint(foreign);
  check(!select('[data-billing-action=pay]') && !select('[data-billing-history]') && select('main').textContent.includes('Plan managed and paid for by the family owner'),'Member must see owner-managed summary and no private review history.');
  paint(family);await openWorkspaceBilling('seats','family');
  check(select('[name=seats]').value==='1' && !select('dialog [type=submit]').hidden,'Family seat quote must begin at one additional place.');
  check(select('[data-billing-details]').textContent.includes('4 → 5'),'Quote must show the actual prospective capacity.');
  charged='0.00';
  select('[name=payerName]').value='Avery Fixture';
  select('[name=reference]').value='changed';
  select('dialog form').requestSubmit();await flush();
  check(select('[data-billing-error]').textContent.includes('updated') && !select('[name=method]') && !select('[name=payerName]'),'Changed quote must ask for a second review, hiding payment details on zero.');
  check(select('dialog [type=submit]').textContent==='Request free remaining days','No-charge request label mismatch.');
  select('dialog form').requestSubmit();await flush();
  const seat=calls.filter(c=>c.name==='billing_submit').at(-1).args;
  check(seat.p_workspace==='family' && seat.p_seats===1 && seat.p_method===null && seat.p_ref===null && seat.p_payer_name===null,'A seat request must keep the selected Family and omit payment fields when free.');
  paint(company);await flush();
  check(!select('[data-billing-action=seats]').disabled,'A Business cycle-specific seat price must be available without a monthly rate.');
  check(select('[data-invoice-list]').textContent.includes('1–20 of 21'),'Business history did not page at 20 invoices.');
  select('[data-page="1"]').click();await flush();
  check(select('[data-invoice-list]').textContent.includes('21–21 of 21'),'Last invoice page is incorrect.');
  select('[data-billing-action=seats]').click();await flush();
  select('[data-billing-action=quote]').click();await flush();
  check(!select('[data-billing-error]').textContent && select('[data-billing-details]').textContent.includes('Full-term price per seat'),'Business must present cycle-specific quote details.');
  dlg.close();delete data.billing.invoices;data.billing.has_pending=true;
  select('main').innerHTML=renderWorkspaceBilling(data);
  check(select('[data-billing-action=renew]').disabled && select('[data-billing-action=seats]').disabled,'A pending review must lock overlapping changes.');
  await flush();
  const bank={key:'bank_transfer',label:'Bank transfer',details:{bank:'Fixture Bank',account_name:'Example & Co.',account_number:'0000112233',branch:'Central',note:'<img src=x>\nFirst line'}};
  const eco={key:'ecocash',label:'EcoCash',details:{name:'Wallet A',number:'0770000011'}};
  const inn={key:'innbucks',label:'InnBucks',details:{name:'Wallet B',number:'0770000022'}};
  const cash={key:'cash',label:'Cash',details:{instructions:'Visit the office'}};
  const other={key:'other',label:'Other',details:{instructions:'Talk to the team'}};
  paymentMethods=[bank,eco,inn,cash,other];
  const method=()=>select('dialog [name=method]');
  const details=()=>select('dialog [data-payment-destination]');
  const submitPaid=async()=>{
    select('dialog [name=payerName]').value='Test customer';
    select('dialog [name=reference]').value='fixture-ref';
    select('dialog form').requestSubmit();
    await flush();
  };
  for (const w of [home,family,company,foreign]) {
    data=scope(w);
    data.billing.payment_methods=paymentMethods.map(({key,label})=>({key,label}));
    select('main').innerHTML=renderWorkspaceBilling(data);
    const text=select('main').textContent;
    check(text.includes('EcoCash')===(w!==foreign) && !text.includes('0000112233') && !text.includes('Fixture payment instructions'),
      'The summary should show enabled method names only to the owner and never reuse old instructions.');
    await flush();
  }
  paint(home);
  await openWorkspaceBilling('renew',home.id);
  check(method()?.required && !method().value && !select('dialog form').checkValidity() &&
    [...method().options].filter(o=>o.value).map(o=>o.value).join('|')===paymentMethods.map(m=>m.label).join('|'),
    'A current quote must require an enabled payment method.');
  check(!dlg.textContent.includes(instructions),'The quote exposed obsolete payment instructions.');
  change(method(),'Bank transfer');
  for(const value of Object.values(bank.details))check(details().textContent.includes(value),'Missing bank detail '+value);
  check(!details().querySelector('img') && details().getAttribute('aria-live')==='polite','Payment details must be readable live text.');
  for(const m of [eco,inn,cash,other]){
    change(method(),m.label);
    check(Object.values(m.details).every(value=>details().textContent.includes(value)) &&
      !details().textContent.includes('0000112233'),'Wrong destination for '+m.label);
  }
  change(method(),'EcoCash');
  const priorWrites=calls.filter(c=>c.name==='billing_submit').length;
  paymentMethods=[inn,cash];
  await submitPaid();
  check(calls.filter(c=>c.name==='billing_submit').length===priorWrites && !method().value &&
    !dlg.textContent.includes('EcoCash') && !dlg.textContent.includes(eco.details.number) && select('[data-billing-error]').textContent.includes('updated'),
    'A disabled destination must be cleared when the quote refreshes.');
  change(method(),'InnBucks');
  await submitPaid();
  check(calls.at(-1).args.p_method==='InnBucks' && !dlg.open,'Personal payment method did not match the selected destination.');
  paint(family);
  paymentMethods=[];
  await openWorkspaceBilling('renew',family.id);
  check(!method() && !select('dialog [name=reference]') && select('dialog .bl-quote a[href*="payment-instructions"]') &&
    !dlg.textContent.includes(instructions),'A quote without enabled methods must refer to Finance.');
  select('[data-billing-action=paid-reference]').click();
  check(method().value==='Other' && !dlg.textContent.includes('Bank transfer'),'The offline arrangement must not propose a disabled method.');
  await submitPaid();
  check(calls.at(-1).args.p_method==='Other','An arranged payment must submit as Other.');
  paint(company);await flush();
  paymentMethods=[eco,bank];
  await openWorkspaceBilling('renew',company.id);
  select('dialog [data-billing-action=quote]').click();await flush();
  change(method(),'EcoCash');
  paymentMethods=[{...eco,details:{...eco.details,number:'0770000012'}},bank];
  await submitPaid();
  check(dlg.open && !method().value && !dlg.textContent.includes(eco.details.number),'The Business form must recheck even same-name destination changes.');
  change(method(),'EcoCash');
  check(details().textContent.includes('0770000012'),'Updated wallet details missing.');
  await submitPaid();
  check(calls.at(-1).args.p_method==='EcoCash' && !dlg.open,'Incorrect Business payment method.');
  data=scope(family);
  data.billing.payment_methods=[{key:'ecocash',label:'EcoCash'}];
  paymentMethods=[eco];
  data.billing.invoices=[{id:'old',user_id:'alice',workspace_id:family.id,status:'Awaiting payment',plan:'Family',purchase_type:'renew',currency:'USD',cycle:'Annual',amount:'90.00'}];
  data.billing.invoiceTotal=1;
  data.billing.invoicePage=0;
  select('main').innerHTML=renderWorkspaceBilling(data);
  check(!select('[data-invoice]') && select('[data-billing-action=requote]'),'Legacy USD invoices need a current quote when methods are enabled.');
  select('[data-billing-action=requote]').click();await flush();
  check(dlg.open && method()?.options[1]?.value==='EcoCash','Legacy invoice did not load current methods.');
  change(method(),'EcoCash');
  rejectChanged=true;
  await submitPaid();
  check(!details() && !method() && !select('dialog [data-billing-action=quote]').hidden && select('dialog [type=submit]').hidden,
    'A payment method disabled during submission must be cleared and require a new quote.');
  dlg.close();
  paymentMethods=undefined;
  paint(company);await flush();data.billing.has_pending=true;
  const renewal=w=>new URLSearchParams({workspace:w.id,renew:'1',expires:w.paid_through});
  const writesBefore=calls.filter(c=>c.name==='billing_submit').length;
  await workspaceBilling.showEmailLink(data,renewal(company));
  check(dlg.open && dlg.textContent.includes('awaiting review') && !select('[data-billing-purchase]'),'Pending renewal prompted another payment.');
  dlg.close();
  data.billing.has_pending=false;
  await workspaceBilling.showEmailLink(data,renewal(company));
  check(dlg.open && select('[data-billing-purchase]') && dlg.textContent.includes('Renew subscription'),'Business renewal link lost its billing action.');
  dlg.close();
  paint(foreign);
  await workspaceBilling.showEmailLink(data,renewal(foreign));
  check(!dlg.open && !await workspaceBilling.readReceipt(data,'private'),'A member opened an owner billing link.');
  paint(family);
  await workspaceBilling.showEmailLink(data,renewal({...family,paid_through:'2098-01-01T00:00:00Z'}));
  check(dlg.open && dlg.textContent.includes('changed') && !select('[data-billing-purchase]'),'An old renewal opened a new quote.');
  dlg.close();
  await workspaceBilling.showEmailLink(data,renewal(family));
  const quoteCall=calls.at(-1);
  check(dlg.open && quoteCall.name==='billing_quote' && quoteCall.args.p_workspace===family.id &&
    quoteCall.args.p_price==='f' && quoteCall.args.p_purchase==='renew','The owner renewal did not open the matching quote.');
  dlg.close();
  const receipt='82500000-0000-4000-a000-000000000002';
  const row={id:'historical',receipt,workspace_name:'Previous name',term_start:'2027-01-01T10:00:00Z',term_end:'2027-12-31T22:15:00Z',workspace_id:family.id,user_id:'alice',status:'Approved',purchase_type:'renew',amount:'90.00',currency:'USD',plan:'Family'};
  api=async url=>{
    const params=new URL(url,'https://fixture.invalid').searchParams;
    for(const key of ['workspace_id','user_id','status','receipt']) check(params.get(key)==='eq.'+row[key],'Missing receipt filter '+key);
    return [row];
  };
  data.billing.linkedReceipt=await workspaceBilling.readReceipt(data,receipt);
  await workspaceBilling.showEmailLink(data,new URLSearchParams({workspace:family.id,receipt}));
  check(dlg.textContent.includes('Previous name') && dlg.textContent.includes('Term (UTC)'),'The receipt must use the original workspace name and label UTC dates.');
  check(dlg.open && dlg.textContent.includes(receipt) && select('dialog [data-billing-action=receipt][data-id=historical]'),'The linked receipt must be printable even outside the first invoice page.');
  dlg.close();
  for(const purchase_type of ['seats','new']){
    api=async()=>[{...row,purchase_type}];
    check(await workspaceBilling.readReceipt(data,receipt),'An approved '+purchase_type+' receipt was inaccessible.');
  }
  for(const wrong of [{user_id:'other'},{workspace_id:'other'},{status:'In review'},{receipt:'other'}]) {
    api=async()=>[{...row,...wrong}];
    check(!await workspaceBilling.readReceipt(data,receipt),'A mismatched receipt was accepted.');
  }
  const declined={...row,id:'declined',status:'Declined',receipt:null,review_reason:'Please check <b>reference</b>.',method:'EFT'};
  api=async url=>{
    const params=new URL(url,'https://fixture.invalid').searchParams;
    check(params.get('status')==='eq.Declined' && params.get('user_id')==='eq.alice' && params.get('id')==='eq.declined',
      'Review lookup should target a declined invoice from the current owner.');
    return [declined];
  };
  data.billing.linkedReview=await workspaceBilling.readReview(data,declined.id);
  await workspaceBilling.showEmailLink(data,new URLSearchParams({workspace:family.id,review:declined.id}));
  check(dlg.open && dlg.textContent.includes(declined.review_reason) && !dlg.querySelector('b') &&
    dlg.textContent.includes('EFT') && !dlg.querySelector('[data-billing-purchase]'),'The payment decline reason should display without initiating another payment.');
  dlg.close();
  for(const wrong of [{user_id:'other'},{workspace_id:'other'},{status:'Approved'},{id:'other'}]){
    api=async()=>[{...declined,...wrong}];
    check(!await workspaceBilling.readReview(data,declined.id),'An unrelated payment decision was shown.');
  }
  api=async()=>[{...declined,workspace_id:null,source_workspace_id:home.id,purchase_type:'new'}];
  check(!await workspaceBilling.readReview(data,declined.id),'A new workspace decline was displayed outside the source workspace.');
  paint(home);
  check(await workspaceBilling.readReview(data,declined.id),'The original owner could not access a new workspace decline.');
  check(calls.filter(c=>c.name==='billing_submit').length===writesBefore,'An email link submitted a payment.');
  return 'billing-ui-passed';
}
const chrome=[process.env.CHROME_BIN,'/usr/bin/google-chrome','/usr/bin/chromium'].find(p=>p && fs.existsSync(p));
assert.ok(chrome,'Set CHROME_BIN to an installed Chrome or Chromium executable.');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'billing-ui-'));
try {
  const asset=filename=>pathToFileURL(path.join(__dirname,'../dist',filename)).href;
  const js=name=>'<script src="'+asset(name)+'"></script>';
  const css=name=>'<link rel="stylesheet" href="'+asset(name)+'">';
  const fixture=path.join(tmp,'index.html');
  fs.writeFileSync(fixture,'<!doctype html><html lang="en"><title>Billing fixture</title>'+css('style.css')+css('workspace-billing.css')+'<main></main><dialog id="dialog"></dialog><output id="result"></output>'+
    js('unsaved-work.js')+js('currency-data.js')+js('currency-core.js')+'<script>let data;const session={user:{id:"alice"}},dlg=document.querySelector("dialog"),money=formattedAmount;'+
    'const safe=s=>String(s??"").replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll(\'"\',"&quot;");'+
    'const displayText=safe,today=()=>new Date().toISOString().slice(0,10),q=x=>x,notify=()=>{},workspace=async()=>{};let rpc,api,switchToWorkspaceScreen;'+
    'function modal(title,body){dlg.innerHTML="<header><h2>"+title+"</h2><button data-close>Close</button></header>"+body;dlg.showModal();}'+
    'document.addEventListener("click",e=>{if(e.target.hasAttribute("data-close"))dlg.close()});</script>'+js('plan-comparison.js')+js('workspace-billing.js')+
    '<script>('+examples.toString()+')().then(r=>document.querySelector("#result").textContent=r).catch(e=>document.querySelector("#result").textContent="FAILED "+e.stack);</script></html>');
  const result=spawnSync(chrome,['--headless=new','--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--disable-background-networking','--allow-file-access-from-files',
    '--user-data-dir='+path.join(tmp,'profile'),'--virtual-time-budget=4000','--dump-dom',pathToFileURL(fixture).href],{encoding:'utf8',timeout:30000,maxBuffer:2*1024*1024});
  assert.equal(result.status,0,result.error?.message || result.stderr);
  const output=/<output id="result">([^<]*)<\/output>/.exec(result.stdout)?.[1];
  assert.equal(output,'billing-ui-passed',output);
  console.log('Billing catalogue, owner access, payment methods, quote refresh, retry, zero-charge capacity, receipts and declined reviews passed in Chrome.');
} finally {
  fs.rmSync(tmp,{recursive:true,force:true,maxRetries:5,retryDelay:100});
}

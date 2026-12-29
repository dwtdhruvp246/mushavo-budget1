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
  const choose = plan => select('.bl-plan [data-billing-action=choose][data-plan="'+plan+'"]');
  const country = () => select('dialog [name=paymentCountry]');
  const payFrom = async code => {change(country(),code);await flush();};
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
      payment_methods:[],payment_country_required:true,currency:'USD',seats:4,active:2,pending:1,used:3,history:[],active_items:5,pending_plans:[],paid_through:w.paid_through,
      started_at:w===home?null:'2098-02-01T00:00:00Z',role:w===foreign?'Member':'Owner',instructions:'Fixture payment instructions'}};
  }
  function paint(w) {data=scope(w);document.querySelector('main').innerHTML=renderWorkspaceBilling(data);}
  switchToWorkspaceScreen=async id=>paint(spaces.find(s=>s.id===id));
  const calls=[];
  const bank={key:'bank_transfer',label:'Bank transfer',country:'ZW',details:{bank:'Fixture Bank',account_name:'Example & Co.',account_number:'0000112233',branch:'Central',note:'<img src=x>\nFirst line'}};
  const eco={key:'ecocash',label:'EcoCash',country:'ZW',details:{name:'Wallet A',number:'0770000011'}};
  const inn={key:'innbucks',label:'InnBucks',country:'ZW',details:{name:'Wallet B',number:'0770000022'}};
  const cash={key:'cash',label:'Cash',country:'ZW',details:{instructions:'Visit the office'}};
  const other={key:'other',label:'Other',country:'ZW',details:{instructions:'Talk to the team'}};
  const zaBank={...bank,country:'ZA',details:{...bank.details,bank:'ZA Fixture',account_number:'1234500'}};
  const askFinance=()=>select('dialog [data-billing-action=request-instructions]');
  let holdRequest=false, releaseRequest, requestError;
  let legacy=false, holdQuote=false, releaseQuote, wrongCountry=false;
  let charged='1.00', instructions='Fixture payment destination', simulateLoss=false, rejectChanged=false, releaseFreeSave, paymentMethods=[eco];
  const mockRpc=async (name,args)=>{
    calls.push({name,args});
    if(name==='save_free_payments')await new Promise(resolve=>{releaseFreeSave=resolve;});
    if(name==='billing_submit' && simulateLoss){simulateLoss=false;throw Error('Connection lost');}
    if(name==='billing_submit' && rejectChanged){
      rejectChanged=false;
      throw Object.assign(Error('Payment instructions changed. Refresh the quote before continuing.'),{status:400});
    }
    if(name==='request_payment_instructions'){
      if(requestError)throw requestError;
      if(holdRequest)await new Promise(resolve=>{releaseRequest=resolve;});
      return {requested:true};
    }
    if(name!=='billing_quote')return;
    if(legacy && 'p_country' in args)throw Object.assign(Error('Missing billing_quote signature'),{code:'PGRST202',status:404});
    if(holdQuote){
      holdQuote=false;
      await new Promise(resolve=>{releaseQuote=resolve;});
    }
    const price=prices.find(p=>p.id===args.p_price),extra=args.p_purchase==='seats';
    return {workspace_id:args.p_workspace,price_id:price.id,plan:price.plan,name:args.p_name || data.w.name,
      currency:price.currency,cycle:price.cycle,purchase_type:args.p_purchase,amount:extra?charged:price.amount,
      base_amount:price.amount,included_seats:price.included_seats || 4,seats:extra?4+args.p_seats:args.p_seats,
      current_seats:4,full_months:0,term_start:'2098-02-01T00:00:00Z',term_end:'2099-02-01T00:00:00Z',
      billing_month_start:'2098-03-01T00:00:00Z',billing_month_end:'2098-04-01T00:00:00Z',monthly_seat_price:price.monthly_seat_price,
      term_seat_price:price.term_seat_price,instructions,expires_at:'2098-03-01T00:15:00Z',
      ...(legacy?{payment_methods:[eco]}:{
        payment_country:wrongCountry?'ZA':args.p_country,
        payment_methods:!args.p_country || price.currency!=='USD' || extra && charged==='0.00'?[]:
          args.p_country==='ZA'?[zaBank,eco]:args.p_country==='ZW'?paymentMethods:[]})};
  };
  api=async (path,opts)=>path.startsWith('/rest/v1/rpc/')?mockRpc(path.split('/').at(-1),opts.body):invoicesFor(path);
  let invoicesFor=async url=> {
    const params=new URL(url,'https://fixture.invalid').searchParams;
    check(params.get('user_id')==='eq.alice','Owner filter missing on billing history.');
    const page=Number(params.get('offset'));
    const invoices=Array.from({length:21},(_,idx)=>({id:'invoice-'+idx,status:'Approved',amount:'2.00',currency:'USD',receipt:'receipt-'+idx,plan:'Family',cycle:'Annual'}));
    return {rows:invoices.slice(page,page+20),total:21};
  };
  const [freePlan,personalPlan,familyPlan,businessPlan]=catalog;
  const payButton=()=>select('[data-billing-action=pay]');
  const blocked=async (...args)=>{
    let refused=false;
    const count=calls.length;
    try {await openWorkspaceBilling(...args);} catch {refused=true;}
    check(refused && !dlg.open && calls.length===count,'Unavailable purchase reached a payment form or quote via '+args.join(' / '));
  };
  for(const p of catalog)p.available=false;
  paint(home);
  check(choose('Free').textContent==='Current plan' && select('[data-billing-free]'),'An existing Free account must retain its allowance.');
  check(choose('Personal').disabled && !choose('Personal').getClientRects().length && choose('Personal').closest('article').querySelector('.bl-price').textContent==='Unavailable' && payButton().disabled,
    'A priced but disabled Personal upgrade must not be purchasable through Submit payment.');
  check(choose('Business').closest('article').querySelector('.bl-price').textContent==='Unavailable',
    'A paused Business offer with only an annual rate must remain unavailable on the monthly view.');
  check(!select('[data-billing-action=new-family]'),'A closed plan still offered a second Family purchase.');
  await blocked('choose',home.id,'Personal','p');
  await blocked('renew',home.id);
  await blocked('new-family',home.id);
  await blocked('choose',home.id,'Business','b');
  await blocked('pay',home.id);
  Object.assign(data.billing,{invoicePage:0,invoiceTotal:2,invoices:[
    {id:'old-usd',price_id:'p',status:'Awaiting payment',plan:'Personal',purchase_type:'renew',currency:'USD',cycle:'Monthly',amount:'11.21'},
    {id:'old-jpy',price_id:'fy',status:'Awaiting payment',plan:'Family',purchase_type:'new',currency:'JPY',cycle:'Annual',amount:'15000'}
  ]});
  select('main').innerHTML=renderWorkspaceBilling(data);
  check(select('[data-invoice-list]').textContent.includes('old-usd') && !select('[data-invoice]') && !select('[data-billing-action=requote]'),
    'Closed offers should keep draft history without sales actions.');
  data.billing.pending_new_family=true;
  select('main').innerHTML=renderWorkspaceBilling(data);
  check(select('[data-billing-action=new-family]')?.textContent==='Payment review history','A pending Family review must remain visible.');
  paint(family);
  check(!choose('Family').disabled && choose('Family').textContent==='Renew plan','An existing Family must still be renewable.');
  await openWorkspaceBilling('renew',family.id);
  check(dlg.open && calls.at(-1).args.p_price==='f','A closed Family offer prevented renewal.');
  dlg.close();
  for(const through of ['2099-01-01','2020-01-01']) {
    const paid={...home,plan:'Personal',paid_through:through,billing_cycle:'Monthly'};
    paint(paid);
    check(!choose('Personal').disabled && !payButton().disabled,'Paid Personal access lost its renewal option.');
    await openWorkspaceBilling('pay',paid.id);
    check(dlg.open && select('dialog [name=plan]')?.value==='Personal' && calls.at(-1).args.p_price==='p',
      'An existing Personal subscription must still renew at the correct price.');
    dlg.close();
  }
  businessPlan.available=true;
  function checkAnnualOnly() {
    const choice=choose('Business'),card=choice.closest('article');
    check(choice.disabled && !choice.getClientRects().length &&
      card.querySelector('.bl-price').textContent.includes('Annual only') &&
      card.querySelector('.bl-plan-limits dd').textContent==='3' &&
      card.textContent.includes('Available with an annual subscription only.') &&
      !card.textContent.includes('Coming soon'),
      'Monthly must explain annual-only Business billing without offering a monthly purchase.');
    const view=card.querySelector('[data-billing-action=view-annual]');
    check(view?.getClientRects().length && !view.disabled && view.textContent==='View annual pricing',
      'The published annual price should be easy to find from Monthly.');
    return view;
  }
  paint(home);
  checkAnnualOnly();
  // An older catalogue may still return a monthly row for Business.
  prices.push({...prices[3],id:'retired-price',cycle:'Monthly',amount:'100.00'});
  paint(home);
  await blocked('choose',home.id,'Business','retired-price');
  await openWorkspaceBilling('pay',home.id);
  check(select('dialog [name=plan]')?.value==='Business' && select('dialog [name=cycle]')?.value==='Annual' &&
    select('dialog [name=cycle]').options.length===1,
    'Submit payment from Monthly must only offer annual billing for a new Business workspace.');
  dlg.close();
  const viewAnnual=checkAnnualOnly();
  const before=calls.length;
  viewAnnual.click();await flush();
  check(select('[data-billing-action=cycle][data-cycle=Annual]').getAttribute('aria-pressed')==='true' &&
    !dlg.open && calls.length===before && !select('[data-billing-action=view-annual]'),
    'View annual pricing should switch the catalogue to Annual without opening a payment.');
  check(!choose('Business').disabled && !payButton().disabled,'An enabled Business price must be purchasable.');
  choose('Business').click();await flush();
  check(select('dialog [name=plan]')?.value==='Business' && select('dialog [name=plan]').options.length===1,
    'The plan menu included disabled sales.');
  change(select('dialog [name=workspaceName]'),'Business fixture');await flush();
  check(calls.at(-1).args.p_purchase==='new' && calls.at(-1).args.p_price==='b','The new Business purchase quoted the wrong offer.');
  dlg.close();
  await openWorkspaceBilling('pay',home.id);
  check(select('dialog [name=plan]')?.value==='Business','Submit payment opened a disabled Personal upgrade.');
  dlg.close();
  prices.pop();
  prices[3].active=false;
  paint(home);
  check(choose('Business').disabled && choose('Business').textContent==='Coming soon' && payButton().disabled,
    'An inactive price was treated as a live offer.');
  await blocked('choose',home.id,'Business','b');
  delete prices[3].active;
  for(const amount of [null,'','0.00']) {
    prices[3].amount=amount;
    paint(home);
    check(choose('Business').disabled && choose('Business').textContent==='Coming soon' && payButton().disabled,
      'A missing price must not be treated as a free purchase.');
  }
  prices[3].amount='1000.00';
  freePlan.available=personalPlan.available=familyPlan.available=true;
  businessPlan.available=false;
  select('[data-billing-action=cycle][data-cycle=Monthly]').click();
  paint(home);
  check(select('[data-billing-root=personal]') && payButton(),'Owner should have billing controls.');
  const freeRows=[...choose('Free').closest('article').querySelectorAll('.bl-features li')];
  check(freeRows.some(row=>row.textContent.includes('Personal Cashbook') && row.querySelector('small')?.textContent==='30-day trial from signup'),
    'The plan comparison must show the Cashbook trial separately from the Free payment limit.');
  check(select('.bl-catalog').textContent.includes('membership in an active Family workspace'),
    'The subscription page must explain Family access to a Personal Cashbook.');
  check(select('.bl-catalog').textContent.includes('30 days from the launch of the Reports trial') &&
    select('.bl-catalog').textContent.includes('A paid plan expiring does not restart the trial.'),
    'Existing Free users and expired subscribers need the Reports trial terms.');
  for (const feature of ['Advanced reports','CSV export','Print and PDF reports']) {
    const row=freeRows.find(li=>li.textContent.includes(feature));
    check(row?.querySelector('[aria-label=Included]') && row.querySelector('small')?.textContent==='30-day trial from signup',
      'Free must show the Reports trial directly in the '+feature+' row.');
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
    check(summary?.textContent.includes(money(amount,currency)) && !summary.textContent.includes(instructions) &&
      reference && (summary.compareDocumentPosition(reference)&Node.DOCUMENT_POSITION_FOLLOWING),
      'The '+currency+' quote amount and destination must appear before customers enter a payment reference.');
  }
  check(choose('Personal').textContent.trim()==='Upgrade to Personal','The first Personal plan action must offer an upgrade.');
  choose('Personal').click();await flush();
  check(select('dialog [data-billing-title]')?.textContent==='Upgrade to Personal','First-time Personal purchase must use an upgrade heading.');
  check(country()?.required && !country().value && country().labels[0].textContent.includes('Paying from') &&
    !select('dialog [name=method]') && !select('dialog [name=reference]') && !dlg.textContent.includes(instructions) &&
    select('dialog [type=submit]').hidden && calls.at(-1).args.p_country===null,
    'An initial quote must require a country and withhold every destination, including legacy instructions.');
  check(country().options.length===250 && country().querySelector('[value="ZW"]').textContent==='Zimbabwe',
    'The production country list must include all 249 choices plus an empty placeholder.');
  await payFrom('ZW');
  checkPaidQuote('11.21','USD');
  check(select('dialog [name=method]').options[1].value==='EcoCash','A configured country must show its available payment choices.');
  check(!calls.some(c=>c.name==='billing_submit'),'Opening a first paid quote submitted a payment.');
  dlg.close();
  legacy=true;
  choose('Personal').click();await flush();
  await payFrom('GB');
  check(!dlg.textContent.includes(instructions) && !dlg.textContent.includes('EcoCash'),'Legacy quotes must withhold all unscoped destinations.');
  check(askFinance() && !select('dialog .bl-quote a[href]'),'A missing destination must use the signed-in Finance request.');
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
  legacy=false;
  select('[data-billing-action=cycle][data-cycle=Annual]').click();
  change(select('[data-billing-currency]'),'JPY');
  check(choose('Personal').disabled && !choose('Family').disabled,'Missing price must disable only the unavailable plan.');
  choose('Family').click();await flush();
  check(select('dialog [name=cycle]').value==='Annual' && select('dialog [name=currency]').value==='JPY','Catalogue filters must carry into the purchase.');
  check(select('[name=seats]').value==='4','Purchase default must use the catalogue seat allowance.');
  change(select('[name=workspaceName]'),'New family');await flush();
  check(country()?.required && !country().value,'A new quote must ask for the payment country.');
  await payFrom('ZW');
  check(!select('dialog [name=method]') && askFinance(),
    'A non-USD quote must still ask for the country and offer help without USD destinations.');
  select('dialog [data-billing-action=paid-reference]').click();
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
  await payFrom('ZW');
  change(select('dialog [name=method]'),'EcoCash');
  check(select('[name=seats]').value==='1' && !select('dialog [type=submit]').hidden,'Family seat quote must begin at one additional place.');
  check(select('[data-billing-details]').textContent.includes('4 → 5'),'Quote must show the actual prospective capacity.');
  charged='0.00';
  select('[name=payerName]').value='Avery Fixture';
  select('[name=reference]').value='changed';
  select('dialog form').requestSubmit();await flush();
  check(select('[data-billing-error]').textContent.includes('updated') && !country() && !select('[name=method]') && !select('[name=payerName]'),'Changed quote must ask for a second review, hiding payment details on zero.');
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
    if(w===company)data.billing.payment_methods=paymentMethods.map(({key,label})=>({key,label}));
    select('main').innerHTML=renderWorkspaceBilling(data);
    const text=select('main').textContent;
    check(!text.includes('EcoCash') && text.includes('Manual payment and review')===(w!==foreign) && !text.includes('0000112233') && !text.includes('Fixture payment instructions'),
      'The owner summary must not reveal methods or reuse old instructions.');
    await flush();
  }
  paint(home);
  await openWorkspaceBilling('renew',home.id);
  await payFrom('ZW');
  check(method()?.required && !method().value && !select('dialog form').checkValidity() &&
    [...method().options].filter(o=>o.value).map(o=>o.value).join('|')===paymentMethods.map(m=>m.label).join('|'),
    'A current quote must require an enabled payment method.');
  check(!dlg.textContent.includes(instructions),'The quote exposed obsolete payment instructions.');
  change(method(),'Bank transfer');
  for(const value of Object.values(bank.details))check(details().textContent.includes(value),'Missing bank detail '+value);
  check(!details().querySelector('img') && details().getAttribute('aria-live')==='polite','Payment details must be readable live text.');
  holdQuote=true;
  change(country(),'GB');
  check(!method() && !details() && !select('dialog [name=reference]') && select('dialog [type=submit]').hidden,
    'Changing country must clear the old destination immediately.');
  await payFrom('ZA');
  releaseQuote();await flush();
  check(country().value==='ZA' && method()?.options.length===2 && !dlg.textContent.includes('EcoCash') && !method().value,
    'Out-of-order quotes or wrongly scoped entries must never override the latest country.');
  change(method(),'Bank transfer');
  check(details().textContent.includes('1234500') && !details().textContent.includes('0000112233'),
    'Two countries with the same method label showed the wrong bank account.');
  await payFrom('');
  check(!country().value && !details() && !method() && !select('dialog [name=reference]'),'Clearing the country left a destination visible.');
  wrongCountry=true;
  await payFrom('ZW');
  check(!method() && !details() && select('[data-billing-error]').textContent,'A response from the wrong country must be rejected.');
  wrongCountry=false;
  await payFrom('ZW');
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
  check(calls.at(-1).args.p_method==='InnBucks' && calls.at(-1).args.p_quote.payment_country==='ZW' && !('p_country' in calls.at(-1).args) && !dlg.open,'Personal payment method did not match the selected destination.');
  paint(family);
  paymentMethods=[];
  await openWorkspaceBilling('renew',family.id);
  await payFrom('GB');
  check(!method() && !select('dialog [name=reference]') && askFinance() && dlg.textContent.includes('how to pay from United Kingdom') &&
    !dlg.textContent.includes(instructions),'A quote without enabled methods must refer to Finance.');
  check(!calls.some(c=>c.name==='request_payment_instructions') && askFinance().textContent==='Request instructions from Finance' &&
    /account email/i.test(dlg.textContent) && /payment country/i.test(dlg.textContent) && /selected plan/i.test(dlg.textContent),
    'A Finance request must need an explicit click and explain what will be shared.');
  holdRequest=true;
  const original=calls.at(-1);
  askFinance().click();askFinance().click();
  check(askFinance().disabled && calls.filter(c=>c.name==='request_payment_instructions').length===1 &&
    original.name==='billing_quote' && JSON.stringify(calls.at(-1).args)===JSON.stringify(original.args),
    'A single in-flight Finance request should contain only the same country and offer as the quote.');
  await payFrom('ZA');
  releaseRequest();await flush();
  check(!dlg.textContent.includes('Finance received') && method()?.options[1]?.value==='Bank transfer','An old Finance response replaced the new country.');
  holdRequest=false;
  await payFrom('ZW');
  paymentMethods=[bank];
  requestError=Object.assign(Error('Refresh your quote to check the payment instructions.'),{code:'PT400'});
  askFinance().click();await flush();
  check(country().value==='ZW' && method()?.options[1]?.value==='Bank transfer' && !askFinance(),
    'A destination added while asking for instructions must refresh the selected country.');
  await payFrom('GB');
  for(const limit of [{code:'PT429'},{status:429}]) {
    requestError=Object.assign(Error('Rate limit'),limit);
    askFinance().click();await flush();
    check(dlg.textContent.includes('You can make four new requests per hour. Please try again later.') && !askFinance().disabled,
      'The Finance request limit must give useful retry guidance.');
  }
  requestError=Error('Transport failure');
  askFinance().click();await flush();
  check(!askFinance().disabled && !dlg.textContent.includes('Finance received') && dlg.textContent.includes('could not confirm'),
    'A failed Finance request must allow a retry and never claim success.');
  requestError=null;
  askFinance().click();await flush();
  check(dlg.textContent.includes('Finance received the request and can reply to your account email.') && (!askFinance() || askFinance().disabled),
    'A confirmed Finance request must show the reply channel and prevent duplicate clicks.');
  select('[data-billing-action=paid-reference]').click();
  check(method().value==='Other' && !dlg.textContent.includes('Bank transfer'),'The offline arrangement must not propose a disabled method.');
  await submitPaid();
  check(calls.at(-1).args.p_method==='Other' && calls.at(-1).args.p_quote.payment_country==='GB','An arranged payment must submit as Other.');
  paint(company);await flush();
  paymentMethods=[eco,bank];
  await openWorkspaceBilling('renew',company.id);
  select('dialog [data-billing-action=quote]').click();await flush();
  await payFrom('ZW');
  change(method(),'EcoCash');
  paymentMethods=[{...eco,details:{...eco.details,number:'0770000012'}},bank];
  await submitPaid();
  check(dlg.open && !method().value && !dlg.textContent.includes(eco.details.number),'The Business form must recheck even same-name destination changes.');
  change(method(),'EcoCash');
  check(details().textContent.includes('0770000012'),'Updated wallet details missing.');
  await submitPaid();
  check(calls.at(-1).args.p_method==='EcoCash' && !dlg.open,'Incorrect Business payment method.');
  data=scope(family);
  paymentMethods=[eco];
  data.billing.invoices=[{id:'old',user_id:'alice',workspace_id:family.id,status:'Awaiting payment',plan:'Family',purchase_type:'renew',currency:'USD',cycle:'Annual',amount:'90.00'}];
  data.billing.invoiceTotal=1;
  data.billing.invoicePage=0;
  select('main').innerHTML=renderWorkspaceBilling(data);
  check(!select('[data-invoice]') && select('[data-billing-action=requote]'),'Legacy USD invoices need a current quote when methods are enabled.');
  select('[data-billing-action=requote]').click();await flush();
  check(country()?.required && !country().value && !method(),'Old invoices must open a fresh country selection.');
  await payFrom('ZW');
  check(dlg.open && method()?.options[1]?.value==='EcoCash','Legacy invoice did not load current methods.');
  change(method(),'EcoCash');
  rejectChanged=true;
  await submitPaid();
  check(!details() && !method() && !select('dialog [data-billing-action=quote]').hidden && select('dialog [type=submit]').hidden,
    'A payment method disabled during submission must be cleared and require a new quote.');
  dlg.close();
  paymentMethods=[];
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
  invoicesFor=async url=>{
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
    invoicesFor=async()=>[{...row,purchase_type}];
    check(await workspaceBilling.readReceipt(data,receipt),'An approved '+purchase_type+' receipt was inaccessible.');
  }
  for(const wrong of [{user_id:'other'},{workspace_id:'other'},{status:'In review'},{receipt:'other'}]) {
    invoicesFor=async()=>[{...row,...wrong}];
    check(!await workspaceBilling.readReceipt(data,receipt),'A mismatched receipt was accepted.');
  }
  const declined={...row,id:'declined',status:'Declined',receipt:null,review_reason:'Please check <b>reference</b>.',method:'EFT'};
  invoicesFor=async url=>{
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
    invoicesFor=async()=>[{...declined,...wrong}];
    check(!await workspaceBilling.readReview(data,declined.id),'An unrelated payment decision was shown.');
  }
  invoicesFor=async()=>[{...declined,workspace_id:null,source_workspace_id:home.id,purchase_type:'new'}];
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
  fs.writeFileSync(fixture,'<!doctype html><html lang="en"><title>Billing fixture</title>'+css('style.css')+css('workspace-billing.css')+'<main id="app"></main><div id="toast"></div><dialog id="dialog"></dialog><output id="result"></output>'+
    js('unsaved-work.js')+js('currency-data.js')+js('currency-core.js')+js('runtime.js')+
    '<script>session={user:{id:"alice"}};let switchToWorkspaceScreen;const workspace=async()=>{};</script>'+
    js('plan-comparison.js')+js('workspace-billing.js')+
    '<script>('+examples.toString()+')().then(r=>document.querySelector("#result").textContent=r).catch(e=>document.querySelector("#result").textContent="FAILED "+e.stack);</script></html>');
  const result=spawnSync(chrome,['--headless=new','--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--disable-background-networking','--allow-file-access-from-files',
    '--user-data-dir='+path.join(tmp,'profile'),'--virtual-time-budget=4000','--dump-dom',pathToFileURL(fixture).href],{encoding:'utf8',timeout:30000,maxBuffer:2*1024*1024});
  assert.equal(result.status,0,result.error?.message || result.stderr);
  const output=/<output id="result">([^<]*)<\/output>/.exec(result.stdout)?.[1];
  assert.equal(output,'billing-ui-passed',output);
  console.log('Billing catalogue, owner access, payment countries, Finance requests, quote refresh, retry, zero-charge capacity, receipts and declined reviews passed in Chrome.');
} finally {
  fs.rmSync(tmp,{recursive:true,force:true,maxRetries:5,retryDelay:100});
}

const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
globalThis.MUSHAVO_CONFIG = require('../scripts/pages-config.cjs').buildConfig(require('../config/production.json'), process.env);
const publicSite = require('../dist/public-content.js');

for (const [route, page] of Object.entries(publicSite.pages)) {
  const html = fs.readFileSync(`dist${route === '/' ? '' : route}/index.html`, 'utf8');
  assert.ok(html.includes(`<title>${page.title}</title>`), route);
  assert.ok(html.includes(publicSite.render(route)), `Rebuild the static ${route} page`);
  assert.equal((html.match(/<h1>/g) || []).length, 1, route);
  const footer = html.slice(html.indexOf('<footer'), html.indexOf('</footer>'));
  for (const policy of ['/privacy', '/terms']) assert.ok(footer.includes('href="'+policy+'"'), route+' footer');
  assert.equal(html.includes('<script src="/policy-content.js"></script>'), ['/privacy','/terms'].includes(route),
    'Load policy copy only on its own pages');
}
assert.deepEqual(publicSite.demoSteps.map(step => publicSite.usd(publicSite.demoDue - step.recorded)),
  ['$120.00', '$120.00', '$70.00', '$0.00']);
assert.ok(!/R850|R350|R500/.test(publicSite.render('/')));
assert.match(publicSite.render('/contact', true), /workspace\?tab=Support/);
assert.match(publicSite.render('/contact'), /app\.html\?next=support/);

const root = {innerHTML: ''};
const store = new Map();
const storage = {getItem: key => store.get(key) || null, setItem: (key, value) => store.set(key, value), removeItem: key => store.delete(key)};
const ctx = vm.createContext({
  URL, URLSearchParams, Intl, Date, console, localStorage: storage, sessionStorage: storage, navigator: {},
  location: {pathname: '/app.html', search: '', hash: '', origin: 'https://fixture.invalid'},
  document: {querySelector: selector => selector === '#app' ? root : {}, getElementById: () => null, addEventListener() {}},
  window: {MUSHAVO_CONFIG: {}}, setTimeout:()=>0, clearTimeout,queueMicrotask
});
const evaluate = source => vm.runInContext(source, ctx);
for (const file of ['currency-data.js','currency-core.js','currencies.js','plan-comparison.js','public-content.js', 'runtime.js','auth.js','workspace-frame.js','app.js','payment-history.js','command-center.js','family-hub.js','workspace-billing.js', 'public-ui.js', 'cashbook.js', 'exchange.js','staff.js','shared.js','boot.js']) {
  vm.runInContext(fs.readFileSync('dist/' + file, 'utf8'), ctx);
}
for (const value of ['morgan472@gmail.com', 'accounts+east@departments.example.org',
  'Details https://example.org/receipts/long_reference?q=one&view=two', 'invoice_1234567890-region-A',
  '<fictional>@example.org & "north"', 'An ordinary name', 'KWD 123,456.789']) {
  ctx.textFixture = value;
  const html = evaluate('displayText(textFixture)');
  assert.equal(html.replaceAll('<wbr>', ''), evaluate('safe(textFixture)'));
}
assert.equal(evaluate("displayText('morgan472@gmail.com')"), 'morgan472<wbr>@gmail.com');
assert.equal(evaluate("displayText('KWD 123,456.789')"), 'KWD 123,456.789');
for (const path of ['/app.html', '/signup.html', '/forgot-password']) {
  ctx.location.pathname = path;
  evaluate('start()');
  assert.match(root.innerHTML, /<main/);
}

for (const [search, expected] of [['', 'USD'], ['?currency=unknown', 'USD'], ['?currency=ZAR', 'ZAR']]) {
  ctx.location.search = search;
  const signup = evaluate("authPage('signup')");
  assert.ok(signup.includes(`name="currency" value="${expected}"`), 'Signup default for ' + search);
  assert.ok(signup.includes(`name="selected_currencies" value="${expected}"`));
}
ctx.location.search = '';
const signupForm = evaluate("authPage('signup')").match(/<form[\s\S]*?<\/form>/)[0];
assert.match(signupForm,/Try Reports for 30 days from signup.*CSV and PDF exports.*upgrade to Personal.*payment history and receipts stay available/);
assert.match(publicSite.render('/pricing'),/Try Reports and Personal Cashbook for 30 days from signup/);
assert.match(publicSite.render('/pricing'),/Existing Free users get 30 days from the launch of the Reports trial.*export payment history to CSV.*paid plan expiring does not restart the trial/);
assert.match(signupForm,/Personal Cashbook is free for 30 days from signup.*no automatic charge.*view balances and history/);
assert.match(publicSite.render('/pricing'),/Existing Free users get 30 days.*run Cashbook reports.*active Family workspace/);
assert.match(publicSite.render('/about'),/Family bill assigned to you.*someone else paid.*for reference/);
assert.match(publicSite.render('/privacy'),/Cashbook accounts, balances and private notes stay in your Personal workspace/);
for(const plan of ['Free','Personal','Family','Business']) {
  const cashbook=evaluate(`planComparison.featureRows('${plan}',[]).find(row=>row.label==='Personal Cashbook')`);
  assert.equal(cashbook.available,plan!=='Business');
  assert.equal(cashbook.scope,({Free:'30-day trial from signup',Family:'Private for each member'})[plan]||'');
}
for (const route of ['/privacy','/terms']) {
  assert.ok(signupForm.indexOf('href="'+route+'"') >= 0 && signupForm.indexOf('href="'+route+'"') < signupForm.indexOf('type="submit"'));
}
evaluate(fs.readFileSync('dist/policy-content.js','utf8'));
assert.match(evaluate("publicSite.render('/privacy', true)"), /href="\/contact\?topic=Privacy"/);
const terms = evaluate("publicSite.render('/terms', false)");
assert.match(terms, /href="\/privacy#receipts"/);
const renewal = terms.match(/<section id="subscriptions"[^>]*>([\s\S]*?)<\/section>/)[1];
assert.match(renewal,/one 30-day Cashbook trial.*your 30 days start at launch.*other Free features continue/);
assert.match(renewal, /do not charge you automatically/);
assert.match(renewal, /Until we accept payments on this website, the workspace owner must renew each paid subscription manually/);
assert.match(renewal, /Pay outside Mushavo Budget[\s\S]*submit your payment reference/);
assert.match(renewal, /Finance team or a Super Admin must verify and approve your payment/);
assert.match(renewal, /After approval[\s\S]*generates a receipt[\s\S]*automatically extends your subscription/);

evaluate("publicPlanDetails=new Map(publicPlans.map(plan=>[plan,{plan,available:plan!=='Business'}]))");
ctx.prices = [
  {plan:'Business', cycle:'Annual', currency:'USD', amount:300, id:'business-fixture'},
  {plan:'Business', cycle:'Monthly', currency:'USD', amount:30, id:'legacy-business-monthly'},
  {plan:'Personal', cycle:'Monthly', currency:'USD', amount:4, id:'personal-fixture'},
  {plan:'Family', cycle:'Monthly', currency:'USD', amount:9, id:'monthly-fixture'},
  {plan:'Family', cycle:'Annual', currency:'USD', amount:96, id:'annual-fixture'}
];
const usdAnnual = evaluate("planOffer('Family',{cycle:'Annual',currency:'USD'},prices,false)");
assert.equal(usdAnnual.price, '$96');
assert.match(usdAnnual.term, /one year/);
assert.equal(new URL(usdAnnual.href, ctx.location.origin).searchParams.get('price'), 'annual-fixture');
assert.equal(new URL(usdAnnual.href, ctx.location.origin).searchParams.get('currency'), 'USD');
const unpublished = evaluate("planOffer('Family',{cycle:'Annual',currency:'ZAR'},prices,false)");
assert.equal(unpublished.price, 'Coming soon');
assert.equal(unpublished.href, null);
for (const name of ['Free','Personal','Family','Business']) {
  ctx.offerName = name;
  const cycle = name==='Business'?'Annual':'Monthly';
  const offer = (signedIn,period=cycle) => evaluate(`planOffer(offerName,{cycle:'${period}',currency:'USD'},prices,${signedIn})`);
  evaluate('publicPlanDetails.get(offerName).available=false');
  for (const signedIn of [false,true]) {
    assert.equal(offer(signedIn).price,'Unavailable',name+' is disabled');
    assert.equal(offer(signedIn).href,null,'Disabled '+name+' should have no purchase link');
  }
  evaluate('publicPlanDetails.get(offerName).available=true');
  if (name==='Business') {
    for (const signedIn of [false,true]) {
      const monthly=offer(signedIn,'Monthly');
      assert.equal(monthly.price,'Annual only');
      assert.equal(monthly.term,'Available with an annual subscription only.');
      assert.equal(monthly.href,null,'A legacy monthly price must never become a Business purchase link');
      assert.equal(monthly.annualPrice?.id,'business-fixture');
    }
    assert.equal(offer(false).price,'$300');
    assert.match(offer(false).term,/one year/);
    const missingCurrency=evaluate("planOffer('Business',{cycle:'Annual',currency:'ZAR'},prices,false)");
    assert.equal(missingCurrency.price,'Coming soon');
    assert.equal(missingCurrency.href,null);
    const fallback=evaluate("planOffer('Business',{cycle:'Monthly',currency:'ZAR'},prices,false)");
    assert.equal(fallback.annualPrice?.currency,'USD');
    assert.equal(fallback.href,null);
    const noAnnual=evaluate("planOffer('Business',{cycle:'Monthly',currency:'USD'},prices.filter(p=>p.cycle==='Monthly'),false)");
    assert.equal(noAnnual.price,'Annual only');
    assert.ok(!noAnnual.annualPrice && !noAnnual.href,'Do not offer an unpublished annual price');
  }
  const registration = new URL(offer(false).href,ctx.location.origin);
  assert.equal(registration.pathname,'/signup.html');
  assert.equal(registration.searchParams.get('plan'),name);
  assert.equal(registration.searchParams.get('cycle'),cycle);
  const account = new URL(offer(true).href,ctx.location.origin);
  assert.equal(account.pathname,'/workspace');
  if (name==='Free') {
    assert.equal(offer(false).price,'$0');
  } else {
    const id = ctx.prices.find(p=>p.plan===name && p.cycle===cycle).id;
    assert.equal(registration.searchParams.get('price'),id);
    assert.equal(account.searchParams.get('price'),id);
    assert.equal(account.searchParams.get('tab'),'Subscription');
    const noPrice = evaluate(`planOffer(offerName,{cycle:'${cycle}',currency:'USD'},[],false)`);
    assert.equal(noPrice.price,'Coming soon');
    assert.equal(noPrice.href,null);
  }
}
for (const row of [{active:false},{amount:null},{amount:0},{amount:''}]) {
  ctx.unpriced = [{...ctx.prices[0],...row}];
  const offer=evaluate("planOffer('Business',{cycle:'Annual',currency:'USD'},unpriced,false)");
  assert.equal(offer.price,'Coming soon');
  assert.equal(offer.href,null);
}
evaluate("publicPlanDetails.delete('Business')");
assert.equal(evaluate("planOffer('Business',{cycle:'Annual',currency:'USD'},prices,false).href"),null,
  'A price alone cannot open Business without its catalogue setting');

assert.equal(evaluate("datesFor({due_date:'2024-01-31',recurrence:'Monthly'},'2024-02')"), '2024-02-29');
assert.equal(evaluate("datesFor({due_date:'2024-01-31',recurrence:'Monthly'},'2024-03')"), '2024-03-31');
assert.equal(evaluate("monthDates({due_date:'2024-01-21',recurrence:'Every N days',interval_count:10},'2024-01').join(',')"), '2024-01-21,2024-01-31');
evaluate("session={user:{id:'actor',email:'fixture@example.invalid'}};data={w:{id:'fixture',owner_id:'actor',name:'Personal budget',kind:'Personal',plan:'Free',currency:'USD'},spaces:[],bills:[],payments:[],familyHub:{people:[],invitations:[]},billing:{plan:'Free',status:'Active',prices:[],catalog:[],history:[]},movements:[],tickets:[],accounts:[],staff:[],prices:[],invoices:[],invites:[],roster:[]}");
assert.match(evaluate('commandPaymentFields(data.w)'), /aria-describedby="receipt-audience"[\s\S]*Personal payment/);
assert.match(evaluate("commandPaymentFields({kind:'Family'})"), /aria-describedby="receipt-audience"[\s\S]*shared workspace can also open/);
for (const tab of ['Dashboard','Payments','Cashbook','Family & Members','Reports','Subscription','Settings','Support']) {
  ctx.location.search = '?tab=' + encodeURIComponent(tab);
  evaluate('drawWorkspace()');
  assert.match(root.innerHTML, /<main/);
}
assert.match(root.innerHTML, /You and Mushavo’s Support and Super Admin staff can read this ticket and its replies/);
evaluate("data.w.kind='Family';drawWorkspace()");
assert.match(root.innerHTML, /Everyone in this Family workspace, including viewers, can read this ticket and its replies/);
assert.match(root.innerHTML, /href="\/contact\?topic=Support">Contact support privately<\/a>/);
assert.match(root.innerHTML, /Family workspace tickets/);
assert.match(publicSite.render('/contact'), /Only Mushavo’s Support and Super Admin staff can read enquiries submitted here/);
assert.match(publicSite.render('/privacy'), /Family workspace members, including viewers, can read.*tickets and replies/);
evaluate("data.w.kind='Personal'");
ctx.location.search='?tab=Payments';
ctx.crypto={randomUUID:()=>'fictional-payment'};
const weekly={id:'weekly',name:'Weekly subscription',workspace_id:'fixture',currency:'USD',category:'Other',
  amount:'20.00',due_date:'2026-11-01',recurrence:'Every N days',interval_count:7};
ctx.testBills=[weekly,
  {...weekly,id:'moved',name:'Moved installment',due_date:'2026-10-14',recurrence:'Once-off',plan_revision:2,
    installment_plan:{versions:[{starts:'2026-10-14',first_due:'2026-10-14',cadence:'Once-off',anchor_day:14,amount:'20.00'}],
      slots:[{nominal_due:'2026-10-14',effective_due:'2026-11-14',amount:'26.00'}]}},
  {...weekly,id:'later',name:'December fee',due_date:'2026-12-04',recurrence:'Once-off'},
  {...weekly,id:'locked',name:'Paused by plan fixture',plan_paused:true}];
ctx.testPayments=[
  {id:'paid',bill_id:'weekly',due_date:'2026-11-01',paid_date:'2026-11-01',amount:'20.00'},
  {id:'moved-part',bill_id:'moved',due_date:'2026-10-14',paid_date:'2026-11-14',amount:'10.00'}];
evaluate("data.bills=testBills;data.payments=testPayments;month='2026-11';drawWorkspace()");
const list = evaluate('paymentList()');
assert.deepEqual([...list.matchAll(/data-detail="weekly" data-date="([^"]+)"/g)].map(match=>match[1]),
  ['2026-11-08','2026-11-15','2026-11-22','2026-11-29'],'Every unpaid weekly installment has its own action');
assert.equal((list.match(/data-bill-history="weekly"/g)||[]).length,5,'All five weekly installments link to bill history');
assert.match(list,/data-detail="moved" data-date="2026-11-14"/);
assert.match(list,/data-bill-history="later"/);
assert.doesNotMatch(list,/data-detail="later"/,'An unscheduled month should only link to history');
assert.equal((list.match(/data-bill-history="locked"/g)||[]).length,1,'A plan-paused bill offers history without projecting weekly installments');
assert.doesNotMatch(list,/data-detail="locked"/);
assert.match(root.innerHTML,/data-month value="2026-11"/,'Payments has a month picker');
evaluate("dlg.showModal=()=>{};showDetail('moved','2026-11-14')");
const paymentDialog=evaluate('dlg.innerHTML');
assert.match(paymentDialog,/name="due" value="2026-10-14"/,'Recording a moved installment uses its original identity');
assert.match(paymentDialog,/name="revision" value="2"/);
assert.match(paymentDialog,/max="16.00"/,'The form limits payment to the selected installment’s remaining amount');
evaluate("data.w.kind='Family';data.w.paid_through='2099-01-01';data.role='Viewer'");
assert.doesNotMatch(evaluate('paymentList()'),/data-detail=/,'Viewers get history links without recording actions');
console.log('Public HTML, USD installments, plan links, account views, workspace views and anchored schedule checks passed.');

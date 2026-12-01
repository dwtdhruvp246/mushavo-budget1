const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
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
for (const route of ['/privacy','/terms']) {
  assert.ok(signupForm.indexOf('href="'+route+'"') >= 0 && signupForm.indexOf('href="'+route+'"') < signupForm.indexOf('type="submit"'));
}
evaluate(fs.readFileSync('dist/policy-content.js','utf8'));
assert.match(evaluate("publicSite.render('/privacy', true)"), /href="\/contact\?topic=Privacy"/);
assert.match(evaluate("publicSite.render('/terms', false)"), /href="\/privacy#receipts"/);

ctx.prices = [
  {plan:'Family', cycle:'Monthly', currency:'USD', amount:9, id:'monthly-fixture'},
  {plan:'Family', cycle:'Annual', currency:'USD', amount:96, id:'annual-fixture'}
];
const usdAnnual = evaluate("planOffer('Family',{cycle:'Annual',currency:'USD'},prices,false)");
assert.equal(usdAnnual.price, '$96');
assert.match(usdAnnual.term, /one year/);
assert.equal(new URL(usdAnnual.href, ctx.location.origin).searchParams.get('price'), 'annual-fixture');
assert.equal(new URL(usdAnnual.href, ctx.location.origin).searchParams.get('currency'), 'USD');
const unpublished = evaluate("planOffer('Family',{cycle:'Annual',currency:'ZAR'},prices,false)");
assert.equal(unpublished.price, 'Price on request');
assert.equal(new URL(unpublished.href, ctx.location.origin).pathname, '/contact');
assert.equal(new URL(unpublished.href, ctx.location.origin).searchParams.get('cycle'), 'Annual');
assert.match(evaluate("planOffer('Business',{cycle:'Monthly',currency:'USD'},prices,false).href"), /^\/contact/);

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
console.log('Public HTML, USD installments, plan links, account views, workspace views and anchored schedule checks passed.');

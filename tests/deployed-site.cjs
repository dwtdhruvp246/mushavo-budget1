'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { setTimeout: delay } = require('node:timers/promises');
const { productionUrl } = require('../scripts/pages-config.cjs');

const production = process.env.GITHUB_REF_NAME === 'main';
const origin = production ? 'https://mushavobudget.com' : 'https://audit-development-checks.mushavo-budget1.pages.dev';
async function get(path) {
  const response = await fetch(origin + path, { signal: AbortSignal.timeout(12000), cache:'no-store' });
  assert.ok(response.ok, `Could not open ${path} on the deployment`);
  return response.text();
}
async function verifyStaticHeaders(site) {
  const routes = ['/', '/admin/', '/workspace/', '/v1/', '/account-link/', '/confirm-email/', '/checkout/'];
  await Promise.all(routes.map(async path => {
    const response = await fetch(site + path, {method:'HEAD', cache:'no-store', signal:AbortSignal.timeout(12000)});
    assert.ok(response.ok, 'Could not check headers for '+path);
    const headers = response.headers;
    assert.equal(headers.get('referrer-policy'), 'no-referrer', 'Referrer policy on '+path);
    assert.equal(headers.get('x-content-type-options'), 'nosniff', 'Content type handling on '+path);
    const csp = headers.get('content-security-policy') || '';
    for (const directive of ["base-uri 'none'", "object-src 'none'"]) {
      assert.ok(csp.split(/[;,]/).some(part => part.trim() === directive), 'Missing '+directive+' on '+path);
    }
    if (path !== '/') {
      assert.match(headers.get('x-robots-tag') || '', /\bnoindex\b/i, 'Search indexing on '+path);
      assert.equal(headers.get('x-frame-options')?.toUpperCase(), path==='/checkout/'?'DENY':'SAMEORIGIN', 'Framing policy on '+path);
    }
    if (path === '/account-link/' || path === '/confirm-email/' || path === '/checkout/') {
      assert.match(headers.get('cache-control') || '', /\bno-store\b/i, 'Private entry page cache setting for '+path);
    }
    if(path==='/checkout/') {
      assert.match(csp,/frame-ancestors 'none'/);
      assert.match(csp,/form-action 'none'/);
    }
  }));
}
async function verifyConfirmationRedirect() {
  const callback = new URL('/confirm-email/', require('../config/production.json').siteOrigin);
  const endpoint = new URL('/auth/v1/verify', productionUrl);
  endpoint.search = new URLSearchParams({
    type: 'signup', token: 'mushavo-release-check-invalid', redirect_to: callback.href
  });
  const response = await fetch(endpoint, {redirect:'manual', signal:AbortSignal.timeout(12000)});
  assert.ok([302,303].includes(response.status), 'Hosted Auth should return expired links to the app');
  const target = new URL(response.headers.get('location'));
  assert.equal(target.origin + target.pathname, callback.href, 'Hosted Auth returned to the wrong confirmation page');
  assert.ok(target.searchParams.has('error') || new URLSearchParams(target.hash.slice(1)).has('error'),
    'An invalid confirmation link must produce an error');
  console.log('Hosted Auth returns an invalid confirmation link to the production confirmation page.');
}
async function verifyAndroid(config) {
  const admin = await get('/admin?tab=Settings');
  assert.ok(admin.includes('<script src="/android-release.js"></script>'), 'Waiting for Android controls on Settings');
  const response = await fetch(new URL('/rest/v1/rpc/android_release_notice',config.url),{
    method:'POST',headers:{apikey:config.key,'Content-Type':'application/json'},body:'{}',
    signal:AbortSignal.timeout(12000)
  });
  assert.ok(response.ok, 'Android must be able to check for updates before sign-in');
  const notice = JSON.parse((await response.text()) || 'null');
  assert.ok(notice===null || ['optional','required'].includes(notice.mode),'Invalid Android notice');
  const versions = Object.keys(require('./android-releases.json'));
  for (const version of versions) {
    const path='/downloads/Mushavo-Budget-'+version+'.apk';
    const apk=await fetch(origin+path,{redirect:'error',cache:'no-store',signal:AbortSignal.timeout(30000)});
    assert.equal(apk.status,200,'Waiting for the signed APK '+version);
    assert.match(apk.headers.get('content-type') || '',/^application\/vnd\.android\.package-archive/i);
    assert.match(apk.headers.get('content-disposition') || '',/^attachment/i);
    assert.ok(Buffer.from(await apk.arrayBuffer()).equals(fs.readFileSync('dist'+path)),'Incorrect Android release '+version);
  }
  assert.ok((await get('/staff.js')).includes('Manage announcements'),'Missing announcement centre');
  const anonymous = await fetch(new URL('/rest/v1/rpc/android_push_centre',config.url),{
    method:'POST',headers:{apikey:config.key,'Content-Type':'application/json'},body:'{}',
    signal:AbortSignal.timeout(12000)
  });
  assert.ok([401,403].includes(anonymous.status),'The announcement centre must reject signed-out visitors');
  console.log('Verified Android update check, restricted announcement centre and exact signed APKs on production for '+versions.join(', ')+'.');
}
async function verify() {
  await verifyStaticHeaders(origin);
  const sources = fs.readdirSync('dist').filter(name => /\.(css|js)$/.test(name) && name !== 'config.js');
  await Promise.all(sources.map(async name => {
    assert.equal(await get('/' + name) === fs.readFileSync('dist/' + name, 'utf8'), true,
      'Waiting for the current ' + name);
  }));
  const assignment = await get('/config.js');
  const match = /^window\.MUSHAVO_CONFIG\s*=\s*(\{[^\n]+\});\s*$/.exec(assignment);
  assert.ok(match, 'Browser config is missing');
  const config = JSON.parse(match[1]);
  if (production) {
    assert.equal(config.url, productionUrl);
    const expected = require('../config/production.json');
    assert.equal(config.dualAccounts, expected.dualAccounts);
    assert.equal(config.businessOnboarding, expected.businessOnboarding);
    assert.equal(config.siteOrigin, require('../config/production.json').siteOrigin,
      'The published email return origin must match this release');
  } else assert.notEqual(config.url, productionUrl);
  if (config.url) assert.match(config.key, /^sb_publishable_/);
  else assert.equal(config.key, '');
  const homepage = await get('/');
  assert.match(homepage, /<h1>/);
  assert.match(homepage, /Mushavo Budget/i);
  await Promise.all(['/privacy','/terms'].map(async route => {
    assert.ok(homepage.includes('href="'+route+'"'), 'Missing public footer link to '+route);
    assert.equal(await get(route+'/'), fs.readFileSync('dist'+route+'/index.html','utf8'), 'Waiting for the current '+route+' notice');
  }));
  assert.ok(homepage.includes('<script src="/release-update.js"></script>'), 'The deployed home page must check for updates');
  const worker = await fetch(origin+'/sw.js', {cache:'no-store',signal:AbortSignal.timeout(12000)});
  assert.equal(worker.status,200);
  assert.match(worker.headers.get('Cache-Control') || '', /\b(?:no-cache|no-store|max-age=0)\b/i,
    'The release worker must revalidate');
  for (const route of ['create-account','sign-in']) {
    const shell = await get('/'+route+'/');
    assert.ok(shell===fs.readFileSync('dist/'+route+'/index.html','utf8'),'Waiting for Android website handoff to '+route);
  }
  console.log('Verified the Android signup and website sign-in destinations.');
  if(production){
    assert.equal(await get('/checkout/'),fs.readFileSync('dist/checkout/index.html','utf8'),'Waiting for browser checkout');
    console.log('Verified the browser checkout route, no-store headers, and restricted forms.');
  }
  const pricing = await get('/pricing/');
  assert.equal(pricing, fs.readFileSync('dist/pricing/index.html', 'utf8'), 'Waiting for the current pricing comparison');
  if (production) {
    const result = await fetch(new URL('/rest/v1/rpc/public_plan_comparison', config.url), {
      method:'POST', headers:{apikey:config.key,'Content-Type':'application/json'}, body:'{}',
      signal:AbortSignal.timeout(12000)
    });
    assert.ok(result.ok, 'A visitor must be able to compare plans before signup');
    const catalogue = await result.json();
    assert.deepEqual(catalogue.plans.map(plan=>plan.plan), ['Free','Personal','Family','Business']);
    assert.ok(catalogue.plans.every(p=>typeof p.available==='boolean'),'Public catalogue must report every plan switch');
  }
  const signIn = await get('/app.html');
  assert.match(signIn, /id="app"/);
  const fx = await fetch(origin+'/api/exchange-rates?currencies=USD', {redirect:'error'});
  assert.equal(fx.status,401,'Exchange rates require an authenticated customer');
  if (production) {
    const denied = await fetch(origin+'/api/exchange-rates?currencies=USD',{
      headers:{Authorization:'Bearer mushavo-release-check-invalid'},redirect:'error'
    });
    assert.ok([401,403].includes(denied.status),'Exchange rates must reach hosted Auth and reject an invalid session');
  }
  assert.match(await get('/confirm-email/'), /id="app"/, 'The direct confirmation link must open the app');
  const analytics = await get('/admin?tab=Analytics');
  const [versionTag, releaseVersion] = fs.readFileSync('dist/workspace/index.html','utf8').match(/<meta name="application-version" content="([\d.]+)">/);
  const {terms,privacy}=require('../dist/policy-content.js').versions;
  if (production) {
    for (const asset of ['staff.js','staff.css','policy-content.js']) {
      assert.ok(await get('/'+asset)===fs.readFileSync('dist/'+asset,'utf8'),'Waiting for the published '+asset);
    }
    assert.ok(await worker.text()===fs.readFileSync('dist/sw.js','utf8'),'Waiting for the current service worker');
    console.log('Verified the published staff console, Privacy content and update signal.');
    for (const asset of ['policy-review.js','policy-review.css']) {
      assert.equal(await get('/'+asset),fs.readFileSync('dist/'+asset,'utf8'),'Waiting for the policy dialog in '+asset);
    }
    console.log('Verified the published agreement dialog and styles.');
    const signupScript=await get('/auth.js');
    assert.equal(signupScript,fs.readFileSync('dist/auth.js','utf8'),'Waiting for the verification return link');
    for(const asset of ['family-hub.js','app.js']) {
      assert.equal(await get('/'+asset),fs.readFileSync('dist/'+asset,'utf8'),'Waiting for invitation changes in '+asset);
    }
    console.log('Verified the live invitation bell, Family page and verification return link.');
    for (const asset of ['command-center.js','budget-planner.js','payment-history.js','business-ledger.js']) {
      assert.ok(await get('/'+asset)===fs.readFileSync('dist/'+asset,'utf8'),'Waiting for the payment schedule in '+asset);
    }
    console.log('Verified the payment schedule, history and supplier screens on the live website.');
    assert.ok(signupScript.includes('By creating an account, you agree to our') &&
      signupScript.includes("signup_agreement:{action:'create_account',terms:'"+terms+"',privacy:'"+privacy+"'}"),
      'Waiting for the signup disclosure and matching agreement versions');
    console.log('Production verified Create account disclosure and current document versions.');
  }
  const workspaceShells = await Promise.all(['/workspace/','/v1/'].map(get));
  for (const html of [analytics, ...workspaceShells]) {
    assert.ok(html.includes('src="/policy-review.js"') &&
      html.includes('<meta name="policy-versions" content="'+terms+' '+privacy+'">'),'Waiting for signed-in policy review');
  }
  if (production) {
    const status=await fetch(new URL('/rest/v1/rpc/policy_acceptance_status',config.url),{
      method:'POST',headers:{apikey:config.key,'Content-Type':'application/json'},body:'{}',signal:AbortSignal.timeout(12000)
    });
    assert.ok([401,403].includes(status.status),'Agreement records must require a signed-in account');
    console.log('Production verified published Terms '+terms+', Privacy '+privacy+' and restricted policy records.');
  }
  for (const html of [homepage, pricing, signIn, analytics, ...workspaceShells]) {
    assert.ok(html.includes('src="/pwa-install.js"') && !html.includes('rel="manifest"'),
      'Waiting for the desktop-only install check on public, sign-in, staff and workspace pages');
  }
  assert.equal(await get('/manifest.webmanifest'),fs.readFileSync('dist/manifest.webmanifest','utf8'));
  console.log('Verified desktop-only install check on the served pages and the original Mushavo manifest.');
  assert.ok([analytics, ...workspaceShells].every(html => html.includes(versionTag)), 'Waiting for the release number on the signed-in menus');
  console.log('Verified '+(production?'production':'preview')+' version '+releaseVersion+' on /workspace/, /v1/ and /admin?tab=Analytics.');
  assert.match(analytics, /id="app"/, 'Analytics must open the signed-in app shell');
  assert.ok(analytics.includes('<script src="/staff.js"></script>') && analytics.includes('<script src="/shared.js"></script>'),
    'Analytics must load the staff console from a direct link');
  const plans = await get('/admin?tab=Plans');
  assert.ok(plans.includes('<script src="/plan-comparison.js"></script>'), 'Plans must load the shared feature comparison');
  for (const asset of ['mushavo-budget-wb2.png', 'mushavo-m-budget.png', 'inter-latin.woff2']) {
    const response = await fetch(origin + '/assets/' + asset, {cache:'no-store', signal:AbortSignal.timeout(12000)});
    assert.ok(response.ok, 'Missing ' + asset);
    assert.ok(Buffer.from(await response.arrayBuffer()).equals(fs.readFileSync('dist/assets/' + asset)),
      'Waiting for the optimized ' + asset);
    assert.match(response.headers.get('cache-control') || '', /max-age=86400\b/);
  }
  assert.ok(plans.includes('<script src="/plan-editor.js"></script>'), 'Waiting for plan editor');
  for (const page of [plans,...workspaceShells,homepage,pricing,signIn]) {
    assert.ok(page.includes('/section-headers.js') && page.includes('/section-headers.css'), 'Waiting for sticky section headings');
  }
  const features=['section-headers','plan-editor','theme','payment-export','savings-goals','spending-trends','staff','workspace-billing','checkout'];
  const assets=features.flatMap(feature=>[feature+'.js',feature+'.css'])
    .concat(['app.js','policy-review.js','workspace-frame.js','business-ledger.js','command-center.js','unsaved-work.js']);
  await Promise.all(assets.map(async file=>{
    const expected=fs.readFileSync('dist/'+file,'utf8');
    assert.ok(await get('/'+file)===expected,'Waiting for the current '+file);
  }));
  console.log('Verified deployed checkout, subscription billing, appearance, savings, spending, export and staff assets against the tested build.');
  if (production) {
    const assetPath='/.well-known/assetlinks.json';
    const statement=await fetch(origin+assetPath,{redirect:'error',cache:'no-store',signal:AbortSignal.timeout(12000)});
    assert.equal(statement.status,200);
    assert.match(statement.headers.get('content-type')||'',/^application\/json\b/i);
    assert.deepEqual(await statement.json(),require('../dist/.well-known/assetlinks.json'));
    for(const path of ['/email/confirm/','/email/reset/']){
      const response=await fetch(origin+path,{cache:'no-store',redirect:'error',signal:AbortSignal.timeout(12000)});
      assert.equal(response.status,200);
      assert.match(response.headers.get('cache-control')||'',/no-store/);
      assert.equal(response.headers.get('referrer-policy'),'no-referrer');
      assert.equal(response.headers.get('x-frame-options'),'DENY');
      assert.equal(await response.text(),fs.readFileSync('dist'+path+'index.html','utf8'));
    }
    for(const ext of ['css','js'])assert.equal(await get('/account-email.'+ext),fs.readFileSync('dist/account-email.'+ext,'utf8'));
    console.log('Verified the signed Android App Links association and both private browser fallback pages on production.');
    await verifyAndroid(config);
  }
  console.log(`${production ? 'Production' : 'Preview'} serves the current application, public home, sign-in shell, Analytics direct link and logo. Backend is ${production ? 'production' : config.url ? 'isolated' : 'disconnected'}.`);
}
(async () => {
  for (let attempt = 0; attempt < 24; attempt++) {
    try { await verify(); break; }
    catch (error) { if (attempt === 23) throw error; await delay(5000); }
  }
  if (production) await verifyConfirmationRedirect();
})().catch(error => { console.error(error.message); process.exitCode = 1; });

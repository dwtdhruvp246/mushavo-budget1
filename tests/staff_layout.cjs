'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const { mkdtemp, readFile, rm } = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const dist = path.resolve(__dirname, '../dist');
const types = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json'
};

// Run inside a normal page. Its same-origin frame uses the real app, CSS, links and assets.
async function exerciseConsole() {
  function expect(ok, message) { if (!ok) throw new Error(message); }
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  async function until(check, message) {
    const deadline = performance.now() + 7000;
    while (performance.now() < deadline) {
      if (check()) return;
      await pause(25);
    }
    throw new Error(message);
  }

  const widths = [320, 375, 760, 761, 1024, 1440, 1920];
  const frame = document.querySelector('iframe');
  const doc = () => frame.contentDocument;
  const q = selector => doc().querySelector(selector);
  const visible = el => Boolean(el && el.getClientRects().length);
  const hasBorder = el => {
    const style = frame.contentWindow.getComputedStyle(el);
    return style.borderTopStyle === 'solid' && parseFloat(style.borderTopWidth) >= 1 &&
      parseFloat(style.borderTopLeftRadius) >= 12;
  };
  const fits = width => frame.contentWindow.innerWidth === width &&
    Math.max(doc().documentElement.scrollWidth, doc().body.scrollWidth) <= width;
  const go = (url, title) => {
    frame.src = url;
    return until(() => doc()?.location.pathname === '/admin' && q('main h1')?.textContent === title,
      'Did not reach staff ' + title);
  };

  localStorage.setItem('mb.session', JSON.stringify({
    user:{id:'fixture-staff', email:'staff@example.invalid'}, access_token:'fixture-access', refresh_token:'fixture-refresh'
  }));
  document.cookie = 'staff_fixture_role=SuperAdmin; path=/';
  frame.style.width = widths[0] + 'px';
  await go('/admin', 'Dashboard');
  await until(() => q('.staff-identity img')?.naturalWidth > 0, 'Staff logo did not load');
  expect(q('.staff-identity img').getAttribute('src') === '/assets/mushavo-m-budget.png', 'Incorrect compact logo');
  expect(q('.staff-header [data-signout]')?.textContent === 'Sign out', 'Missing sign out');
  expect(!q('.staff-header a'), 'Staff header should have no public navigation or duplicate console link');
  expect(q('.staff-role')?.textContent === 'Super Admin', 'Missing role badge');

  for (const width of widths) {
    frame.style.width = width + 'px';
    await until(() => frame.contentWindow.innerWidth === width, 'Resize failed at ' + width);
    const menu = q('.staff-menu-toggle');
    const nav = q('nav[aria-label="Admin sections"]');
    if (width <= 760) {
      expect(visible(menu) && !visible(nav), 'Mobile menu should start collapsed at ' + width);
      expect(menu.tagName === 'BUTTON' && menu.getAttribute('aria-controls') === nav.id, 'Menu control semantics');
      menu.focus();
      expect(doc().activeElement === menu, 'Menu must be keyboard focusable');
      menu.click();
      expect(visible(nav) && menu.getAttribute('aria-expanded') === 'true', 'Mobile menu did not open');
    } else {
      expect(!visible(menu) && visible(nav), 'Desktop navigation should be visible at ' + width);
    }

    expect(nav.querySelectorAll('a').length === 9, 'Super Admin is missing a section');
    expect(nav.querySelector('[aria-current="page"]')?.textContent === 'Dashboard', 'Current page missing');
    const cards = [...doc().querySelectorAll('.staff-content .card')];
    expect(cards.length === 3 && [...cards,q('.staff-content'),q('.staff-sidebar')].every(hasBorder),
      'A card, main section or sidebar has no rounded border at ' + width);
    const side = q('.staff-sidebar').getBoundingClientRect();
    const content = q('.staff-content').getBoundingClientRect();
    expect(side.right <= content.left || side.bottom <= content.top, 'Sidebar overlaps content at ' + width);
    expect(fits(width), 'Dashboard overflow at ' + width);
    if (visible(menu)) menu.click();
  }

  frame.style.width = '320px';
  q('.staff-menu-toggle').click();
  q('a[href="/admin?tab=Users"]').click();
  await until(() => q('main h1')?.textContent === 'Users', 'Users navigation failed');
  expect(q('[data-approve-customer]')?.textContent === 'Approve customer', 'Missing customer approval');
  expect(fits(320), 'A long customer email overflows on mobile');
  expect([...doc().querySelectorAll('.staff-content .panel')].every(hasBorder), 'Users panels lost their borders');

  await go('/admin?tab=Plans','Plans');
  q('[data-price]').click();
  const billingInput=q('dialog .currency-query');
  function choosePlanUnit(code) {
    billingInput.focus();
    billingInput.value=code;
    billingInput.dispatchEvent(new frame.contentWindow.Event('input',{bubbles:true}));
    billingInput.dispatchEvent(new frame.contentWindow.KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
    return q('dialog input[data-money]');
  }
  let amount=choosePlanUnit('JPY');
  expect(amount.step==='1','Yen entry should use whole units');
  amount.value='10.5';
  expect(!amount.validity.valid,'A fractional yen price should be rejected');
  amount=choosePlanUnit('KWD');
  amount.value='10.005';
  expect(amount.step==='0.001' && amount.validity.valid,'Dinar entry should accept three places');
  q('[data-close]').click();
  for (const [role, sections] of [['Finance','Dashboard,Finance'],['Support','Dashboard,Enquiries,Support']]) {
    document.cookie = 'staff_fixture_role=' + role + '; path=/';
    await go('/admin', 'Dashboard');
    expect(q('.staff-role')?.textContent === role, 'Wrong role on ' + role + ' dashboard');
    const links = [...doc().querySelectorAll('#staff-sections a')].map(a => a.textContent).join(',');
    expect(links === sections, 'Incorrect sections for ' + role);
    // Changing pages makes the next navigation wait for a fresh document.
    if (role === 'Finance') await go('/admin?tab=Finance', 'Finance');
  }
  localStorage.removeItem('mb.session');
  frame.src = '/signup.html';
  await until(()=>q('form[data-form=signup] input[role=combobox]'),'Signup currency picker did not load');
  const input=q('.currency-query');
  const selectCountry = term => {
    input.focus();
    input.value=term;
    input.dispatchEvent(new frame.contentWindow.Event('input',{bubbles:true}));
    input.dispatchEvent(new frame.contentWindow.KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}));
    input.dispatchEvent(new frame.contentWindow.KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
    return q('input[name=currency]').value;
  };
  expect(selectCountry('Botswana')==='BWP','Search by country failed');
  expect(selectCountry('Kuwaiti dinar')==='KWD','Search by currency name failed');
  expect(selectCountry('JPY')==='JPY','Search by code failed');
  input.focus(); input.value='nonsense currency'; input.dispatchEvent(new frame.contentWindow.Event('input',{bubbles:true}));
  expect(q('input[name=currency]').value==='' && !input.validity.valid,'Invalid currency should block signup');
  expect(fits(320),'Currency picker overflows on mobile');
  document.cookie = 'pricing_fixture=on; path=/';
  frame.src='/pricing/?currency=KWD';
  await until(()=>q('[data-price-status]')?.textContent.includes('monthly prices in KWD'),'Published monthly price did not load');
  const billing=q('[data-billing-currency] select');
  expect([...billing.options].map(o=>o.value).join(',')==='KWD,USD','Billing offered an unpublished currency');
  expect(q('#family [data-price]').textContent.includes('9.995'),'Three-place plan price was rounded');
  q('.price-controls input[value=Annual]').click();
  await until(()=>q('[data-price-status]').textContent.includes('annual prices in JPY'),'Annual price selection failed');
  expect(billing.options.length===1 && billing.value==='JPY','Annual selection mixed currencies');
  expect(!q('#family [data-price]').textContent.match(/[.,]00$/),'Yen subscription showed fractions');
  document.cookie='pricing_fixture=off; path=/';
  frame.src='/pricing/?currency=KES';
  await until(()=>q('[data-price-status]')?.textContent.includes('Contact the team for monthly pricing.'),'Empty pricing state failed');
  expect(!visible(q('[data-billing-currency]')),'Unpublished billing picker should be hidden');
  expect(q('a[href="/about"]') && q('a[href="/contact"]'),'Public navigation lost ordinary links');
  return 'Published-price filtering, staff console and searchable currency picker passed at ' + widths.join(', ') + 'px with all three roles and the live markup for Users.';
}

async function run() {
  const chrome = [process.env.CHROME_BIN,'/usr/bin/google-chrome','/usr/bin/google-chrome-stable','/usr/bin/chromium']
    .find(candidate => candidate && fs.existsSync(candidate));
  assert.ok(chrome, 'Set CHROME_BIN to an installed Chrome or Chromium executable.');
  const profile = await mkdtemp(path.join(os.tmpdir(),'mushavo-staff-ui-'));
  let resolveResult;
  let rejectResult;
  const result = new Promise((resolve, reject) => { resolveResult = resolve; rejectResult = reject; });
  let origin;

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, origin);
      function send(type, body, status = 200) {
        res.writeHead(status, {'Content-Type':type,'Cache-Control':'no-store'});
        res.end(body);
      }
      if (url.pathname === '/check') {
        const harness = '(' + exerciseConsole.toString() + ')().then(message => ({message}), error => ({error:error.message})).then(report => fetch("/result",{method:"POST",body:JSON.stringify(report)}))';
        return send('text/html', '<!doctype html><meta charset="utf-8"><iframe style="border:0;height:850px"></iframe><script>'+harness+'</script>');
      }
      if (url.pathname === '/result' && req.method === 'POST') {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const report = JSON.parse(Buffer.concat(chunks).toString());
        send('text/plain','ok');
        if (report.error) rejectResult(new Error(report.error)); else resolveResult(report.message);
        return;
      }
      if (url.pathname === '/config.js') return send('text/javascript','window.MUSHAVO_CONFIG='+JSON.stringify({url:origin,key:'local-test'})+';');
      if (url.pathname === '/rest/v1/rpc/app_access') {
        const role = /staff_fixture_role=(Finance|Support)/.exec(req.headers.cookie || '')?.[1] || 'Super Admin';
        return send('application/json', JSON.stringify({customer:false,staff_role:role}));
      }
      if (url.pathname === '/rest/v1/rpc/customer_access_directory') {
        return send('application/json', JSON.stringify([{user_id:'fixture-pending',email:'customer'+'x'.repeat(65)+'@example.invalid',confirmed:true,approved:false}]));
      }
      if (url.pathname==='/rest/v1/prices' && /pricing_fixture=on/.test(req.headers.cookie || '')) {
        return send('application/json',JSON.stringify([
          {plan:'Family',cycle:'Monthly',currency:'KWD',amount:9.995,decimal_value:'9.995',id:'dinar'},
          {plan:'Personal',cycle:'Monthly',currency:'USD',amount:5,decimal_value:'5.00',id:'dollar'},
          {plan:'Family',cycle:'Annual',currency:'JPY',amount:500,decimal_value:'500',id:'yen'},
          {plan:'Business',cycle:'Monthly',currency:'GBP',amount:50,decimal_value:'50',id:'business'}
        ]));
      }
      if (url.pathname.startsWith('/rest/v1/')) return send('application/json','[]');
      if (url.pathname === '/sw.js') return send('text/plain','',404);
      const relative = url.pathname === '/admin' ? 'admin/index.html' : url.pathname.slice(1) + (url.pathname.endsWith('/')?'index.html':'');
      const file = path.resolve(dist, relative);
      if (!file.startsWith(dist + path.sep)) return send('text/plain','',404);
      return send(types[path.extname(file)] || 'application/octet-stream', await readFile(file));
    } catch { res.writeHead(404).end(); }
  });
  await new Promise((resolve, reject) => { server.once('error',reject); server.listen(0,'127.0.0.1',resolve); });
  origin = 'http://127.0.0.1:' + server.address().port;
  const child = spawn(chrome, ['--headless=new','--no-sandbox','--disable-dev-shm-usage','--disable-gpu','--disable-background-networking',
    '--no-first-run','--no-default-browser-check','--window-size=2048,1024','--user-data-dir='+profile, origin+'/check'], {stdio:'ignore'});
  child.once('error', rejectResult);
  const ended = new Promise(resolve => child.once('close', resolve));
  child.once('exit', code => rejectResult(new Error('Chrome exited before the staff layout checks completed ('+code+').')));
  const timer = setTimeout(() => rejectResult(new Error('Timed out waiting for the staff layout checks.')),55000);
  try {
    console.log(await result);
  } finally {
    clearTimeout(timer);
    child.kill();
    await ended;
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(profile, {recursive:true,force:true,maxRetries:3,retryDelay:100});
  }
}
run().catch(error => { console.error(error.message); process.exitCode=1; });

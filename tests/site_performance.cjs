'use strict';

// Runs inside a real Chrome tab against the loopback fixture. Only API responses are delayed.
module.exports = async function checkSitePerformance(compareOnly) {
  const frame = document.querySelector('iframe');
  frame.style.width = '1280px';
  const doc = () => frame.contentDocument;
  const find = selector => doc().querySelector(selector);
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  const paint = () => new Promise(resolve => requestAnimationFrame(resolve));
  const traffic = async () => (await fetch('/fixture/performance')).json();
  const results = [];
  function check(ok, message) {
    if (!ok) throw new Error(message);
  }
  async function wait(checkReady, message) {
    const deadline = performance.now() + 12000;
    while (!checkReady()) {
      if (performance.now() > deadline) throw new Error(message);
      await pause(5);
    }
  }
  async function measure(label, action, ready, sameDocument = false) {
    const startCount = (await traffic()).paths.length;
    const previous = doc();
    const started = performance.now();
    action();
    let loadingScreen = false;
    await wait(() => {
      loadingScreen ||= /(?:Loading|Opening) (?:workspace|staff console)/i.test(find('#app')?.textContent || '');
      return ready() && (sameDocument || doc() !== previous) && doc().readyState === 'complete';
    }, 'Timed out measuring '+label);
    await paint();
    const ms = Math.round(performance.now() - started);
    const paths = (await traffic()).paths.slice(startCount);
    const fullNavigation = doc() !== previous;
    const result = {label, ms, apiRequests:paths.length, fullNavigation, loadingScreen};
    if (fullNavigation) {
      const assets = frame.contentWindow.performance.getEntriesByType('resource')
        .filter(entry => /\.(?:js|css)$/.test(new URL(entry.name).pathname));
      result.codeAssets = assets.length;
      result.codeBodyBytes = assets.reduce((sum, entry) => sum + entry.encodedBodySize, 0);
    }
    results.push(result);
    if (!compareOnly && sameDocument) {
      check(!fullNavigation && !loadingScreen, label + ' replaced the page or showed the full-screen loader');
    }
    return {paths, ms};
  }

  const assetPaths = () => frame.contentWindow.performance.getEntriesByType('resource').map(entry => new URL(entry.name).pathname);
  const open = url => { frame.src = url; };
  const click = (root, name) => {
    const link = find(root+' a[href$="tab='+encodeURIComponent(name)+'"]');
    check(link, 'Missing navigation link for '+name);
    link.click();
  };
  const workspaceNav = tab => click('#workspace-navigation', tab);
  const staffNav = tab => click('#staff-sections', tab);
  function workspaceReady(tab, selector) {
    return find('#workspace-content h1')?.textContent.trim() === tab && find(selector);
  }
  function staffReady(tab, selector) {
    return find('#staff-content h1')?.textContent.trim() === tab &&
      !find('#staff-content[aria-busy=true]') && find(selector);
  }
  const dashboard = () => find('#command-center .cc-metric') || (compareOnly && workspaceReady('Dashboard','.exchange-totals'));
  const reports = () => workspaceReady('Reports', '.exchange-totals');
  const payments = () => workspaceReady('Payments', '#bill-list');
  const users = () => staffReady('Users', '.staff-dashboard-body .entry');

  const staff = {user:{id:'fixture-staff',email:'staff@example.invalid'},access_token:'fixture-access',refresh_token:'fixture-refresh'};
  const customer = {user:{id:'currency-owner',email:'owner@example.invalid'},access_token:'currency-customer',refresh_token:'fixture-refresh'};
  localStorage.clear();
  await measure('Public home, cold', () => open('/'), () => find('[data-demo-next]'));
  find('[data-demo-next]').click();
  await wait(() => find('[data-demo-status]')?.textContent === 'Scheduled', 'Public demo did not become interactive');
  if (!compareOnly) {
    const unnecessary = ['/staff.js','/cashbook.js','/exchange.js','/workspace-content.css','/workspace-nav.css'];
    check(!assetPaths().some(path => unnecessary.includes(path)), 'Public home loaded private workspace assets');
  }
  document.cookie = 'pricing_fixture=on; path=/';
  await measure('Pricing, published offers', () => open('/pricing/'), () =>
    find('[data-price-status]')?.textContent.includes('monthly prices'));
  document.cookie = 'pricing_fixture=off; path=/';
  await measure('Sign-in, cold', () => open('/sign-in/'), () => find('form[data-form=login]'));
  if (!compareOnly) check(!assetPaths().includes('/staff.js'), 'Sign-in downloaded the staff console');
  localStorage.setItem('mb.session', JSON.stringify(customer));
  await measure('Workspace Dashboard, cold', () => open('/workspace?tab=Dashboard'), dashboard);
  const first = await measure('First Dashboard to Reports', () => workspaceNav('Reports'), reports, true);
  await measure('First Reports to Payments', () => workspaceNav('Payments'), payments, true);
  const samples = [];
  for (let index = 0; index < 3; index++) {
    samples.push(await measure('Warm Payments to Reports '+(index+1), () => workspaceNav('Reports'), reports, true));
    await measure('Warm Reports to Payments '+(index+1), () => workspaceNav('Payments'), payments, true);
  }
  const median = values => [...values].sort((a,b) => a-b)[Math.floor(values.length/2)];
  results.push({label:'Warm Payments to Reports, median of 3', ms:median(samples.map(s => s.ms)),
    apiRequests:median(samples.map(s => s.paths.length))});
  if (!compareOnly) {
    check(samples.every(s => !s.paths.length), 'A warm workspace tab repeated backend reads');
    check(!first.paths.some(p => /\/(workspaces|bills|payments)$/.test(p)), 'Reports reloaded collection data already on Dashboard');
    const identity = doc();
    frame.contentWindow.history.back();
    await wait(reports, 'Back did not restore Reports');
    frame.contentWindow.history.forward();
    await wait(payments, 'Forward did not restore Payments');
    workspaceNav('Subscription');
    workspaceNav('Reports');
    await wait(reports, 'Rapid clicks did not open the last requested tab');
    // Let the deliberately delayed Subscription reads finish before checking the final view.
    const deadline = performance.now() + 5000;
    while ((await traffic()).pending > 0) {
      if (performance.now() > deadline) throw Error('Background section reads failed to settle');
      await pause(25);
    }
    await paint();
    check(doc() === identity && reports(), 'An older navigation replaced the active report');
  }

  const support = await measure('First workspace Support', () => workspaceNav('Support'), () =>
    workspaceReady('Support', 'form[data-form=ticket]'), true);
  if (!compareOnly) {
    check(support.paths.length === 1 && support.paths[0] === '/rest/v1/tickets',
      'Opening Support should load only its own ticket data');

    const picker = find('[data-space]');
    picker.value = 'design-business';
    picker.dispatchEvent(new frame.contentWindow.Event('change', {bubbles:true}));
    await wait(() => find('#workspace-content h1')?.textContent.trim()==='Business overview' && find('.workspace-profile')?.textContent.includes('Studio budget'),
      'Could not switch to the fictional Business workspace');
    document.cookie = 'personal_only=1; path=/';
    const wallTime = frame.contentWindow.Date.now;
    frame.contentWindow.Date.now = () => wallTime() + 31000;
    const expired = await measure('Expired workspace membership', () => workspaceNav('Budgets'), () =>
      dashboard() && !find('#workspace-navigation a[href$=Budgets]') &&
      find('.workspace-profile')?.textContent.includes('Personal'), true);
    check(expired.paths.includes('/rest/v1/rpc/app_access') && expired.paths.includes('/rest/v1/workspaces'),
      'Expired workspace navigation skipped the live access or membership check');
    check(!find('[data-space] option[value="design-business"]') && !find('[data-budget]'),
      'A removed workspace retained its navigation data');
    document.cookie = 'personal_only=; max-age=0; path=/';
  }

  // Switch the fixture identity only after leaving the authenticated customer document.
  open('about:blank');
  await wait(() => doc()?.location.href === 'about:blank', 'Could not leave the customer fixture');
  localStorage.setItem('mb.session', JSON.stringify(staff));
  document.cookie = 'staff_fixture_role=SuperAdmin; path=/';
  await measure('Staff Dashboard, cold', () => open('/admin'), () => staffReady('Dashboard', '.staff-metric'));
  await measure('First staff Users', () => staffNav('Users'), users, true);
  await measure('First staff Plans', () => staffNav('Plans'), () => staffReady('Plans', '[data-price]'), true);
  const staffReturn = await measure('Warm staff Users', () => staffNav('Users'), users, true);
  if (!compareOnly) {
    check(staffReturn.paths.length === 1 && staffReturn.paths[0] === '/rest/v1/rpc/app_access',
      'Returning to staff Users must recheck access without fetching the directory again');
    staffNav('Plans');
    await wait(() => staffReady('Plans','[data-price]'), 'Could not return to Plans');
    document.cookie = 'staff_fixture_role=Finance; path=/';
    staffNav('Users');
    check(!find('.staff-dashboard-body .entry'), 'Displayed cached directory while checking staff access');
    await wait(() => find('#staff-content [role=alert]') && find('.staff-role')?.textContent === 'Finance',
      'A staff role change should clear cached private content');
    check(!find('#staff-sections a[href$="tab=Users"]') && !find('.staff-dashboard-body .entry'),
      'Staff role change retained the old directory or navigation');
  }
  return ['Chrome navigation benchmark with 100ms simulated latency per API response.',
    ...results.map(result => 'PERF '+JSON.stringify(result))].join('\n');
};

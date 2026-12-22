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
    await action();
    let loadingScreen = false;
    await wait(() => {
      const status = find('#app main > [role=status]')?.textContent.trim() || '';
      loadingScreen ||= /^(?:Loading|Opening) (?:workspace|staff console)(?:…|\.{3})?$/i.test(status);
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
      check(!fullNavigation, label + ' replaced the document');
      check(!loadingScreen, label + ' showed the full-screen loader');
    }
    return {paths, ms};
  }

  const assetPaths = () => frame.contentWindow.performance.getEntriesByType('resource').map(entry => new URL(entry.name).pathname);
  const open = url => { frame.src = url; };
  const click = (root, name) => {
    const link = find(root+' a[href$="'+new URLSearchParams({tab:name})+'"]');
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
  const staffBody = {
    Dashboard:'.staff-metric',Analytics:'.staff-mix-key',Workspaces:'[data-grant]',Users:'[data-family-allowance]',Plans:'[data-price]',
    Finance:'[data-staff-invoice]',Enquiries:'[data-close-enquiry]',Support:'[data-thread]',Settings:'.staff-dashboard-body .entry'
  };
  const readyFor = tab => () => staffReady(tab,staffBody[tab]);
  const staffBodyRows = () => Array.from(doc().querySelectorAll('.staff-dashboard-body .entry'));
  const accessPath='/rest/v1/rpc/app_access', navigationPath='/rest/v1/rpc/staff_navigation';
  function oneRequest(sample,path) {
    if (!compareOnly) check(sample.paths.length===1 && sample.paths[0]===path,
      'Expected one '+path+' request, observed '+sample.paths.join(', '));
  }

  function planRequests(sample) {
    if (compareOnly) return;
    oneRequest(sample,navigationPath);
    check(doc().querySelectorAll('[data-staff-plan]').length===4,'Staff must see all plan switches');
  }

  const staff = {user:{id:'fixture-staff',email:'staff@example.invalid'},access_token:'fixture-access',refresh_token:'fixture-refresh'};
  const customer = {user:{id:'currency-owner',email:'owner@example.invalid'},access_token:'currency-customer',refresh_token:'fixture-refresh'};
  localStorage.clear();
  document.cookie = 'pricing_fixture=on; path=/';
  const home=await measure('Public home, cold', () => open('/'), () => find('[data-demo-next]') &&
    (compareOnly || find('[data-home-prices]')?.textContent.includes('Personal')));
  oneRequest(home,'/rest/v1/rpc/public_plan_comparison');
  if (!compareOnly) check(!find('[data-home-prices]').textContent.includes('Business'),'Disabled price visible on home page');
  find('[data-demo-next]').click();
  await wait(() => find('[data-demo-status]')?.textContent === 'Scheduled', 'Public demo did not become interactive');
  if (!compareOnly) {
    const unnecessary = ['/staff.js','/cashbook.js','/exchange.js','/workspace-content.css','/workspace-nav.css'];
    check(!assetPaths().some(path => unnecessary.includes(path)), 'Public home loaded private workspace assets');
  }
  const pricing=await measure('Pricing, published offers', () => open('/pricing/'), () =>
    find('[data-price-status]')?.textContent.includes('monthly prices'));
  oneRequest(pricing,'/rest/v1/rpc/public_plan_comparison');
  document.cookie = 'pricing_fixture=off; path=/';
  await measure('Sign-in, cold', () => open('/sign-in/'), () => find('form[data-form=login]'));
  if (!compareOnly) check(!assetPaths().includes('/staff.js'), 'Sign-in downloaded the staff console');
  localStorage.setItem('mb.session', JSON.stringify(customer));
  const openedWorkspace = await measure('Workspace Dashboard, cold', () => open('/workspace?tab=Dashboard'), dashboard);
  if (!compareOnly) check(openedWorkspace.paths.filter(path=>path==='/rest/v1/rpc/record_workspace_visit').length===1,
    'Opening the customer workspace must register one visit');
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

    // Keep the navigation cost checks above. Now space out deliberate visits
    // using the fixture clock and count only the invitation-list endpoint.
    const inboxReads=async()=> (await traffic()).paths.filter(p=>p==='/rest/v1/rpc/family_notifications').length;
    let offset=31000;
    frame.contentWindow.Date.now=()=>wallTime()+offset;
    const settle=async()=>{
      const end=performance.now()+6000;
      await paint();
      await pause(60);
      while ((await traffic()).pending) {
        if (performance.now()>end) throw Error('Workspace requests did not settle');
        await pause(20);
      }
    };
    await settle();
    const entryReads=await inboxReads();
    let reads=entryReads;
    check(reads>0,'Workspace entry did not check invitations');
    // Move over a customer link before, during and after the old snapshot
    // renewal window. Only choosing a page may start private data requests.
    const cashLink=find('#workspace-navigation a[data-section="Cashbook"]');
    check(cashLink,'Missing Personal Cashbook link');
    const beforeHover=(await traffic()).paths.length;
    for(const gap of [0,27500,32000]) {
      frame.contentWindow.Date.now=()=>wallTime()+offset+gap;
      for(const type of ['pointerover','focusin'])
        cashLink.dispatchEvent(new frame.contentWindow.Event(type,{bubbles:true}));
      await settle();
    }
    check((await traffic()).paths.length===beforeHover,'Customer link hover or focus read private data');
    results.push({label:'Customer hover and focus, fresh through expired',apiRequests:0});
    frame.contentWindow.Date.now=()=>wallTime()+offset;
    offset+=4000;
    find('[data-cc-add]').click();
    await wait(()=>find('dialog[open] [data-cc-existing]'),'Payment actions did not open');
    await settle();
    check(await inboxReads()===reads,'Opening a dialog checked invitations');
    find('dialog[open] [data-cc-existing]').click();
    await wait(payments,'Choose bill did not navigate to Payments');
    await settle();
    check(await inboxReads()===++reads,'Button navigation must check invitations once');
    offset+=4000;
    workspaceNav('Payments');
    await settle();
    check(await inboxReads()===reads,'Reselecting the same page checked invitations');
    find('#workspace-navigation a[data-section="Family & Members"]').click();
    await wait(()=>find('.family-hub'),'Could not enter Family & Members');
    await settle();
    check(await inboxReads()===++reads,'Family & Members must check invitations once');
    offset+=4000;
    frame.contentWindow.history.back();
    await wait(payments,'Back did not return to Payments');
    await settle();
    check(await inboxReads()===++reads,'History navigation must check invitations once');
    offset+=4000;
    doc().dispatchEvent(new frame.contentWindow.Event('visibilitychange'));
    frame.contentWindow.dispatchEvent(new frame.contentWindow.Event('focus'));
    frame.contentWindow.dispatchEvent(new frame.contentWindow.Event('online'));
    await settle();
    check(await inboxReads()===++reads,'Returning to a page sent duplicate invitation requests');
    find('.workspace-topbar [data-workspace-bell]').click();
    await wait(()=>find('dialog[open] .fh-notifications'),'Opening the bell failed');
    await settle();
    check(await inboxReads()===++reads,'Opening the bell must check invitations once');
    frame.contentWindow.Date.now=wallTime;
    results.push({label:'Invitation button, Family, history, return and bell',invitationReads:reads-entryReads});
  }

  // Switch the fixture identity only after leaving the authenticated customer document.
  open('about:blank');
  await wait(() => doc()?.location.href === 'about:blank', 'Could not leave the customer fixture');
  localStorage.setItem('mb.session', JSON.stringify(staff));
  document.cookie = 'staff_fixture_role=SuperAdmin; path=/';
  document.cookie = 'analytics_fixture=mixed; path=/';
  await measure('Staff Dashboard, cold', () => open('/admin'), readyFor('Dashboard'));

  // Control the age of the bell independently of runner speed. Timings still
  // use performance.now(), and every visit still has to check staff access.
  const staffTime=frame.contentWindow.Date.now;
  const rapidVisits=staffTime();
  if(!compareOnly)frame.contentWindow.Date.now=()=>rapidVisits;
  for(const name of ['Users','Plans','Analytics','Workspaces','Finance','Enquiries','Support','Settings']) {
    const sample=await measure('First staff '+name, () => staffNav(name), readyFor(name), true);
    if(name==='Plans') planRequests(sample);
    else oneRequest(sample,navigationPath);
    if(name==='Users') {
      const rows=staffBodyRows();
      results.push({label:'Staff Users, initial visible rows in a 551-account directory',rows:rows.length});
      if(!compareOnly) {
        check(rows.length===50,'Opening Users must render only the first 50 accounts');
        const original=rows[0].textContent;
        const next=await measure('Next 50 staff Users',()=>find('[data-staff-offset="50"]').click(),
          ()=>readyFor('Users')() && staffBodyRows()[0]?.textContent!==original,true);
        oneRequest(next,navigationPath);
        check(staffBodyRows().length===50,'A second directory page should contain 50 accounts');
        find('[data-staff-offset="0"]').click();
        await wait(()=>readyFor('Users')() && staffBodyRows()[0]?.textContent===original,'Previous did not restore the first directory page');
      }
    }
  }
  const staffSamples=[];
  for(const name of ['Dashboard','Analytics','Workspaces','Users','Plans','Finance','Enquiries','Support','Settings']) {
    const sample=await measure('Warm staff '+name,()=>staffNav(name),readyFor(name),true);
    if(name==='Plans') planRequests(sample);
    else oneRequest(sample,accessPath);
    staffSamples.push(sample);
  }
  results.push({label:'Warm staff tab, median across nine sections',ms:median(staffSamples.map(s=>s.ms)),
    apiRequests:median(staffSamples.map(s=>s.paths.length))});

  // Payment settings must never use a previous country's data or a cached authorization.
  const methods='Payment Methods';
  const country=()=>find('[data-staff-method-country]');
  const countryReady=code=>()=>staffReady(methods,'[data-staff-method="cash"]') && country()?.value===code;
  const firstMethods=await measure('First staff Payment Methods',()=>staffNav(methods),countryReady('ZW'),true);
  oneRequest(firstMethods,navigationPath);
  const changed=await measure('Staff Payment Methods, change country',()=>{
    const picker=country();
    picker.value='ZA';
    picker.dispatchEvent(new frame.contentWindow.Event('change',{bubbles:true}));
    if(!compareOnly) check(!find('[data-staff-method]'),'Previous payment instructions remained visible during validation');
  },countryReady('ZA'),true);
  oneRequest(changed,navigationPath);
  if(!compareOnly) check(!find('[data-staff-method="ecocash"]'),'Zimbabwe methods remained after switching to South Africa');
  const returnMethods=await measure('Warm staff Payment Methods',()=>staffNav(methods),countryReady('ZW'),true);
  oneRequest(returnMethods,navigationPath);
  if(!compareOnly) check(find('[data-staff-method="ecocash"]'),'Returning to Zimbabwe did not restore its methods');

  // Resume an idle console with an expired session and a cached directory.
  // An expired bearer must never be sent before renewing and checking access.
  const expiredSession={...JSON.parse(localStorage.getItem('mb.session')),access_token:'fixture-expired',expires_at:1};
  const resumed=frame.contentWindow;
  resumed.localStorage.setItem('mb.session',JSON.stringify(expiredSession));
  resumed.dispatchEvent(new resumed.StorageEvent('storage',{key:'mb.session'}));
  const afterIdle=await measure('Staff Dashboard after session expiry',()=>{
    staffNav('Dashboard');
    check(!find('.staff-metric'),'Dashboard was visible before live validation');
  },readyFor('Dashboard'),true);
  if(!compareOnly)check(afterIdle.paths.join(',')==='/auth/v1/token,'+accessPath,
    'Renew once before validating a cached page. Observed '+afterIdle.paths.join(', '));

  // Exercise pointer and keyboard focus separately from the timed direct-click benchmark.
  const identity=doc();
  const firstLink=find('#staff-sections a[href$="tab=Users"]');
  const firstCount=(await traffic()).paths.length;
  const target=firstLink.getBoundingClientRect(), box=frame.getBoundingClientRect();
  const pointer=new URLSearchParams({x:box.left+frame.clientLeft+target.left+target.width/2,
    y:box.top+frame.clientTop+target.top+target.height/2});
  async function input(endpoint) {
    const response=await fetch('/fixture/'+endpoint,{method:'POST'});
    check(response.ok,'Chrome could not apply '+endpoint);
  }
  await input('move-pointer?'+pointer);
  check(firstLink.matches(':hover'),'Pointer did not reach the Users link');
  find('#staff-sections a[href$="tab=Workspaces"]').focus();
  await input('key/Tab');
  check(doc().activeElement===firstLink,'Tab did not focus the Users link');
  await paint();
  if(!compareOnly) check((await traffic()).paths.length===firstCount,'Hovering or focusing an inactive link fetched private records');
  const keyboard=await measure('Keyboard Enter to staff Users',()=>input('key/Enter'),readyFor('Users'),true);
  oneRequest(keyboard,accessPath);

  frame.style.width='390px';
  await wait(()=>frame.contentWindow.getComputedStyle(find('.staff-menu-toggle')).display!=='none','Mobile admin menu did not appear');
  const toggle=find('.staff-menu-toggle');
  toggle.click();
  check(toggle.getAttribute('aria-expanded')==='true','Mobile staff menu did not open');
  const mobile=await measure('Mobile staff Support',()=>staffNav('Support'),readyFor('Support'),true);
  oneRequest(mobile,accessPath);
  if(!compareOnly) {
    check(toggle.getAttribute('aria-expanded')==='false','Staff menu stayed open after selecting Support');
    const back=await measure('Back to staff Users',()=>frame.contentWindow.history.back(),readyFor('Users'),true);
    oneRequest(back,accessPath);
    const forward=await measure('Forward to staff Support',()=>frame.contentWindow.history.forward(),readyFor('Support'),true);
    oneRequest(forward,accessPath);
    check(doc()===identity,'Back or Forward reloaded the staff console');

    // A delayed older response must not replace the newer destination.
    const win=frame.contentWindow, originalFetch=win.fetch;
    let superseded;
    win.fetch=function(url,options) {
      if(new URL(url,win.location.href).pathname===navigationPath) superseded=options.signal;
      return originalFetch.call(this,url,options);
    };
    staffNav('Plans');
    win.fetch=originalFetch;
    check(superseded && !superseded.aborted,'Plans did not start a cancellable read');
    staffNav('Settings');
    check(superseded.aborted,'An abandoned page read kept competing with Settings');
    await wait(readyFor('Settings'),'Rapid staff clicks did not reach Settings');
    const idleBy=performance.now()+5000;
    while((await traffic()).pending) {
      if(performance.now()>idleBy)throw Error('Staff section requests did not finish');
      await pause(10);
    }
    check(readyFor('Settings')(),'A late staff response replaced the selected screen');

    const badgeReads=async()=> (await traffic()).paths.filter(p=>p==='/rest/v1/rpc/staff_notifications').length;
    const beforeVisit=await badgeReads();
    frame.contentWindow.Date.now=()=>staffTime()+4000;
    staffNav('Support');
    await wait(readyFor('Support'),'New staff visit did not open Support');
    await paint();
    await pause(200);
    check(await badgeReads()===beforeVisit+1,'A spaced staff visit must refresh the badge once');
    results.push({label:'Staff notification reads on a spaced visit',apiRequests:1});
    frame.contentWindow.Date.now=staffTime;

    document.cookie = 'staff_fixture_role=Finance; path=/';
    staffNav('Users');
    check(!find('[data-family-allowance]'), 'Displayed cached directory while checking staff access');
    await wait(() => find('#staff-content [role=alert]') && find('.staff-role')?.textContent === 'Finance',
      'A staff role change should clear cached private content');
    check(!find('#staff-sections a[href$="tab=Users"]') && !find('[data-family-allowance]'),
      'Staff role change retained the old directory or navigation');

    staffNav('Finance');
    await wait(readyFor('Finance'),'Finance staff could not load its permitted section after downgrade');
    document.cookie='staff_fixture_role=Revoked; path=/';
    staffNav('Dashboard');
    check(!find('[data-staff-invoice]'),'Displayed billing records during staff revalidation');
    await wait(()=>find('form[data-form=login]'),'Revoked staff access should return to sign-in');
    check(!find('#staff-content') && !find('#staff-sections'),'Revoked staff retained console content');
    const denied=await (await fetch('/fixture/unauthorized-requests')).json();
    check(!denied.length,'The staff console requested records outside its role: '+denied.join(', '));
  }
  return ['Chrome navigation benchmark with 100ms simulated latency per API response.',
    ...results.map(result => 'PERF '+JSON.stringify(result))].join('\n');
};

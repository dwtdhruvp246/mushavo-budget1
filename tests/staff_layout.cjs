'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const { mkdir, mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const checkCustomerScreens = require('./customer_layout.cjs');
const {checkBillSchedule,checkPaymentEdits,personalEditFixture} = require('./personal_payments.cjs');
const {checkReminderJourney,reminderJourneyFixture}=require('./reminder_journey.cjs');
const {ids:recordIds,staffRecordLists,staffRecordReply,checkStaffRecordDetails}=require('./staff_record_details.cjs');
const {methodFixture,checkStaffMethods}=require('./staff_payment_methods.cjs');
const {notificationFixture,checkStaffNotifications}=require('./staff_notifications_browser.cjs');
const {searchFixture,checkStaffSearch}=require('./staff_search_browser.cjs');
const {financeFixture,checkStaffFinance}=require('./staff_finance_browser.cjs');
const {specimens,checkTextLayout} = require('./text_layout.cjs');
const {publishedPlans,livePlans,checkPublicPlans} = require('./public_pricing.cjs');

const checkSitePerformance = require('./site_performance.cjs');
const performanceRun = process.argv.includes('--performance');
const baseline = performanceRun && Boolean(process.env.PERFORMANCE_BASELINE_DIST);
const dist = baseline ? path.resolve(process.env.PERFORMANCE_BASELINE_DIST) : path.resolve(__dirname, '../dist');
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

  const widths = [320, 375, 760, 900, 901, 1024, 1440, 1920];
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
    const previous = doc();
    frame.src = url;
    return until(() => doc() !== previous && doc()?.location.pathname === '/admin' && q('main h1')?.textContent.trim() === title && !q('#staff-content[aria-busy=true]'),
      'Did not reach staff ' + title);
  };
  async function resize(width) {
    frame.style.width = width + 'px';
    await until(() => frame.contentWindow.innerWidth === width, 'Resize failed at ' + width);
    // The child closes its drawer on breakpoint changes. Let its media-query
    // listeners finish before a test opens and measures the new mobile menu.
    await new Promise(resolve => frame.contentWindow.requestAnimationFrame(resolve));
  }
  function checkMenuVersion(menu, account) {
    const release=q('meta[name="application-version"]')?.content;
    const labels=[...doc().querySelectorAll('.app-version')].filter(visible);
    const context=account+' menu at '+frame.contentWindow.innerWidth+'px';
    expect(release && labels.length===1 && menu.contains(labels[0]), 'Missing or duplicate version in '+context);
    const label=labels[0];
    expect(label.textContent.trim()==='Version '+release, 'Incorrect release in '+context);
    expect(!label.closest('[aria-hidden="true"],[inert]') &&
      frame.contentWindow.getComputedStyle(label).visibility==='visible', 'Version is concealed in '+context);
    const bounds=label.getBoundingClientRect();
    expect(bounds.width>0 && bounds.left>=0 && bounds.right<=frame.contentWindow.innerWidth+1,
      'Version is clipped in '+context);
  }
  async function checkBrand(container, account) {
    const image = q(container)?.querySelector('img[src="/assets/mushavo-budget-wb2.png"]');
    const label = account+' WB2 logo at '+frame.contentWindow.innerWidth+'px';
    expect(visible(image), label+' is missing or hidden');
    await image.decode();
    expect(image.naturalWidth===180 && image.naturalHeight===180, label+' did not load the full artwork');
    const bounds=image.getBoundingClientRect(), style=frame.contentWindow.getComputedStyle(image);
    expect(Math.min(bounds.width,bounds.height)>=40 && Math.abs(bounds.width-bounds.height)<=1 &&
      style.objectFit==='contain', label+' is too small, cropped or stretched: '+bounds.width+'×'+bounds.height+
      ', object-fit '+style.objectFit+', display '+style.display+', connected '+image.isConnected+
      ', drawer '+(q('[data-workspace-menu]')?.getAttribute('aria-expanded') ?? 'none'));
    expect(bounds.left>=0 && bounds.right<=frame.contentWindow.innerWidth+1, label+' exceeds the viewport');
    for (let el=image; el && el!==doc().body; el=el.parentElement) {
      const css=frame.contentWindow.getComputedStyle(el);
      expect(css.visibility==='visible' && Number(css.opacity)>0 && css.clipPath==='none',label+' is concealed');
      if (el===image) continue;
      const box=el.getBoundingClientRect();
      if (css.overflowX!=='visible') expect(bounds.left>=box.left-1 && bounds.right<=box.right+1,label+' is clipped horizontally');
      if (css.overflowY!=='visible') expect(bounds.top>=box.top-1 && bounds.bottom<=box.bottom+1,label+' is clipped vertically');
    }
  }
  async function preview(name,width,height) {
    if (!new URLSearchParams(location.search).has('previews')) return;
    await resize(width);
    frame.style.height=height+'px';
    frame.contentWindow.scrollTo(0,0);
    window.scrollTo(0,0);
    await doc().fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const response=await fetch('/fixture/capture/'+name,{method:'POST'});
    expect(response.ok,'Could not capture the '+name+' preview');
  }
  function checkCanvas(width, page) {
    const layout = q('.staff-layout').getBoundingClientRect();
    const side = q('.staff-sidebar').getBoundingClientRect();
    const content = q('.staff-content').getBoundingClientRect();
    expect(side.right <= content.left || side.bottom <= content.top, page+' sidebar overlaps the content at '+width);
    expect(fits(width), page+' overflows at '+width);
    const ticks=[...doc().querySelectorAll('.staff-chart-dates span')]
      .filter(el=>frame.contentWindow.getComputedStyle(el).visibility==='visible')
      .map(el=>{
        const range=doc().createRange();
        range.selectNodeContents(el);
        return range.getBoundingClientRect();
      });
    expect(ticks.every((tick,i)=>!i||tick.left>=ticks[i-1].right+2),page+' activity dates run together at '+width);
    if (width >= 1440) {
      expect(layout.width >= width*.95, page+' leaves excessive outer margins at '+width);
      expect(content.bottom >= frame.contentWindow.innerHeight-48, page+' does not use the available height');
    }
  }
  function checkCompactDashboard(width, role) {
    const context = role+' dashboard at '+width;
    const top = el => el.getBoundingClientRect().top + frame.contentWindow.scrollY;
    const records = q('.staff-insights > :last-child');
    expect(visible(records) && records.querySelector('h2')?.textContent === 'Recent records' &&
      top(records) <= (width >= 1440 ? 285 : 730), context+' pushes recent records too far down');
    const cards = [...doc().querySelectorAll('.staff-metric')];
    const targets = [q('.staff-refresh'),q('.staff-period select'),...cards,...doc().querySelectorAll('.staff-queue')];
    expect(targets.every(el => visible(el) && el.getBoundingClientRect().height >= 44), context+' has a missing or small control');
    expect(cards.length && cards.every(card => {
      const label = card.querySelector('.staff-metric-label'), count = card.querySelector('.staff-value');
      return visible(label) && visible(count) && card.scrollWidth <= card.clientWidth + 1 &&
        label.getBoundingClientRect().right < count.getBoundingClientRect().left;
    }), context+' has a clipped or stacked queue count');
  }
  function checkAnalyticsMetrics(expected) {
    const cards = [...doc().querySelectorAll('.staff-metric')];
    for (const [label,value] of Object.entries(expected)) {
      const card = cards.find(el => el.textContent.includes(label));
      expect(card?.querySelector('.staff-value')?.textContent.trim() === String(value), 'Incorrect total for '+label);
    }
  }
  function checkMix(expected) {
    for (const [kind,count] of Object.entries(expected)) {
      const key = q('.staff-mix-key [data-kind="'+kind+'"]')?.closest('li');
      const number = key?.querySelector('[data-count]');
      expect(number && Number(number.textContent.trim()) === count, 'Incorrect workspace mix for '+kind);
    }
  }
  // A correctly sized page can still have a narrow first cell. Check each
  // column against its heading, including the preview beside Work queues.
  async function checkDirectory(full) {
    const table=q('main table.staff-table');
    const rect=el=>el.getBoundingClientRect();
    const label=full?'Workspaces':'Analytics preview';
    const fields=['Workspace','Type','Plan'];
    expect(table?.tHead && table.tBodies.length===1,label+' needs a directory table');
    const heads=[...table.tHead.querySelectorAll('th')];
    const rows=[...table.tBodies[0].querySelectorAll('tr')];
    expect(rows.length===(full?5:4),label+' lost a directory record');
    if(full) {
      expect(rows.every(row=>row.matches('.entry')),'Workspace entries must still support list searches');
      expect(table.textContent.includes('communitybookkeepingcollectivereports@accounts.example.invalid'),
        'The full workspace directory lost its long owner email');
    } else expect(!table.querySelector('[data-label="Email"]'),'Analytics exposed account emails');
    await doc().fonts.ready;
    for(const width of [320,375,390,470,520,768,901,1024,1440,1920]) {
      await resize(width);
      const context=label+' at '+width+'px';
      expect(fits(width) && table.scrollWidth<=table.clientWidth+1,context+' overflowed');
      for(const [i,name] of fields.entries()) {
        const head=heads[i];
        expect(visible(head) && head.textContent.trim()===name && rect(head).width>1 &&
          rect(head).height>1,context+' missing '+name+' heading');
        for(const row of rows) {
          const cell=row.querySelector('[data-label="'+name+'"]');
          expect(visible(cell) && doc().defaultView.getComputedStyle(cell).borderBottomWidth==='0px',
            context+' has separate cell borders at different heights');
          expect(visible(cell) && Math.abs(rect(cell).left-rect(head).left)<=1 &&
            cell.scrollWidth<=cell.clientWidth+1,context+' misaligned or clipped '+name);
        }
      }
      for(const row of rows) {
        const link=row.querySelector('a[data-staff-record]');
        expect(visible(link) && new URL(link.href).searchParams.get('tab')==='Workspaces' &&
          new URL(link.href).searchParams.has('record'),context+' lost a workspace link');
        if(!full)continue;
        const email=row.querySelector('[data-label="Email"]');
        expect(visible(email) && email.scrollWidth<=email.clientWidth+1,context+' clipped an email');
        if(width<=520) {
          expect(rect(email).width>=rect(table).width*.9 &&
            rect(email).top>=rect(row.querySelector('[data-label="Workspace"]')).bottom-1,
            context+' must give the email its own line');
        } else if(width>=1024) {
          expect(visible(heads[3]) && Math.abs(rect(email).left-rect(heads[3]).left)<=1,
            context+' misaligned the email column');
        }
      }
    }
  }
  const activityTotal = () => Number(q('.staff-chart-total b')?.textContent.trim());
  const activityReads = () => frame.contentWindow.performance.getEntriesByType('resource')
    .filter(entry=>entry.name.includes('/rpc/staff_navigation')).length;
  function selectActivity(value,expected) {
    const select=q('select[data-period]');
    select.value=value;
    select.dispatchEvent(new frame.contentWindow.Event('change',{bubbles:true}));
    const current=q('select[data-period]');
    expect(current.value===value && doc().activeElement===current &&
      new URLSearchParams(doc().location.search).get('period')===value,'Lost activity period or focus for '+value);
    expect(activityTotal()===expected && q('.staff-activity .staff-panel-head').textContent.includes('UTC'),
      'Incorrect UTC total for '+value);
    const totals=[...doc().querySelectorAll('.staff-activity .staff-legend b')].map(el=>Number(el.textContent));
    expect(totals.length>0 && totals.reduce((a,b)=>a+b,0)===expected,'Service counts do not add up for '+value);
  }

  localStorage.setItem('mb.session', JSON.stringify({
    user:{id:'fixture-staff', email:'staff@example.invalid', user_metadata:{full_name:'Sam <Lane>'}},
    access_token:'fixture-access', refresh_token:'fixture-refresh'
  }));
  document.cookie = 'staff_fixture_role=SuperAdmin; path=/';
  frame.style.width = widths[0] + 'px';
  await go('/admin', 'Dashboard');
  expect(!q('#staff-sections a[href="/workspace"]'),'Staff-only login offered a budget workspace');
  expect(q('.staff-header [data-signout]')?.textContent === 'Sign out', 'Missing sign out');
  expect(!q('.staff-header a'), 'Staff header should have no public navigation or duplicate console link');
  expect(q('.staff-role')?.textContent === 'Super Admin', 'Missing role badge');
  expect(q('.staff-account strong')?.textContent === 'Sam <Lane>' && !q('.staff-account lane'),
    'Staff account footer must safely show the signed-in name');
  const picker=q('select[data-period]');
  expect(picker.value==='7' && [...picker.options].map(option=>option.textContent).join('|')===
    'Last 24 hours|Today|Yesterday|This week|Last 7 days|This month|Last month|Last 30 days|Last 90 days|This year',
    'Dashboard needs the full period selector with seven days as default');
  selectActivity('24h',0);
  expect(q('.staff-bars').children.length===6 && q('.staff-empty-chart'),'Expected six empty four-hour groups');
  const beforeRefresh=q('[data-staff-chart]');
  q('[data-staff-refresh]').click();
  await until(()=>q('[data-staff-chart]') && q('[data-staff-chart]')!==beforeRefresh &&
    q('select[data-period]')?.value==='24h','Dashboard refresh discarded the period');
  selectActivity('7',0);

  for (const width of widths) {
    await resize(width);
    await checkBrand('.staff-identity','Super Admin');
    const menu = q('.staff-menu-toggle');
    const nav = q('nav[aria-label="Admin sections"]');
    if (width <= 900) {
      expect(visible(menu) && !visible(nav), 'Mobile menu should start collapsed at ' + width);
      expect(menu.tagName === 'BUTTON' && menu.getAttribute('aria-controls') === nav.id, 'Menu control semantics');
      menu.focus();
      expect(doc().activeElement === menu, 'Menu must be keyboard focusable');
      menu.click();
      expect(visible(nav) && visible(q('.staff-account')) && menu.getAttribute('aria-expanded') === 'true', 'Mobile menu did not open');
      expect(q('.staff-menu-section').textContent.trim() === 'Dashboard', 'Mobile menu is missing the active section');
      menu.dispatchEvent(new frame.contentWindow.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
      expect(!visible(nav) && doc().activeElement === menu, 'Escape should collapse the staff menu and restore focus');
      menu.click();
    } else {
      expect(!visible(menu) && visible(nav), 'Desktop navigation should be visible at ' + width);
    }
    checkMenuVersion(nav,'Super Admin');
    expect(nav.querySelectorAll('a').length === 10 && nav.querySelector('a[href="/admin?tab=Payment+Methods"]'), 'Super Admin is missing a section');
    expect(nav.querySelector('[aria-current="page"]')?.textContent.trim() === 'Dashboard', 'Current page missing');
    const cards = [...doc().querySelectorAll('.staff-content .staff-metric')];
    expect(cards.length === 3 && [...cards,q('.staff-content'),q('.staff-sidebar')].every(hasBorder),
      'A card, main section or sidebar has no rounded border at ' + width);
    checkCanvas(width,'Dashboard');
    if (visible(menu)) menu.click();
    checkCompactDashboard(width,'Super Admin');
  }

  await go('/admin?tab=Analytics','Analytics');
  checkAnalyticsMetrics({'Total workspaces':1,'Customer accounts':1,'Published prices':0});
  checkMix({personal:1,family:0,business:0});
  expect(activityTotal() === 0, 'An empty service history must show zero activity');
  for (const heading of ['Service activity','Workspace mix','Work queues','Workspace directory']) {
    expect([...doc().querySelectorAll('main h2')].some(el=>el.textContent.trim()===heading),'Missing Analytics section '+heading);
  }
  expect(q('.staff-empty-chart') && visible(q('.staff-empty-chart')),'Empty service activity needs a visible explanation');
  for (const width of widths) {
    await resize(width);
    checkCanvas(width,'Analytics');
  }
  await preview('analytics-desktop',1536,924);

  document.cookie = 'analytics_fixture=mixed; path=/';
  await go('/admin?tab=Analytics','Analytics');
  checkAnalyticsMetrics({'Total workspaces':5,'Customer accounts':3,'Published prices':3});
  checkMix({personal:2,family:1,business:2});
  const period = q('select[data-period]');
  expect(period?.value==='7' && activityTotal()===3,'Incorrect seven-day activity window');
  const initialReads=activityReads();
  const fieldName = [period.getAttribute('aria-label'),...[...(period.labels||[])].map(el=>el.textContent)].join(' ');
  expect(fieldName.includes('Activity period'),'Activity period selector needs an accessible name');
  period.value='30';
  period.dispatchEvent(new frame.contentWindow.Event('change',{bubbles:true}));
  await until(()=>activityTotal()===7,'The 30-day window did not include older records or excluded the wrong dates');
  const panel=q('.staff-chart-total').closest('.staff-panel');
  const chartText=[panel.textContent,...[...panel.querySelectorAll('[aria-label]')].map(el=>el.getAttribute('aria-label'))].join(' ');
  expect(/enquir/i.test(chartText) && /ticket/i.test(chartText) && /invoice/i.test(chartText),
    'The service chart needs textual labels for every series');
  await resize(320);
  checkCanvas(320,'Analytics with 30 days of data');
  await preview('analytics-mobile',375,900);
  await resize(320);
  for (const [value,count] of [['24h',1],['today',0],['yesterday',1],['week',1],['7',3],
    ['month',7],['last-month',2],['30',7],['90',9],['year',9]]) {
    selectActivity(value,count);
    checkCanvas(320,'Analytics '+value);
  }
  expect(q('.staff-bars').children.length===12,'The yearly chart must include months without records');
  for(const width of widths) {
    await resize(width);
    checkCanvas(width,'Analytics year');
  }
  selectActivity('30',7);
  expect(activityReads()===initialReads,'Period changes requested another staff overview');
  await resize(1920);
  checkCanvas(1920,'Analytics with 30 days of data');
  await checkDirectory(false);
  await go('/admin?tab=Workspaces','Workspaces');
  await checkDirectory(true);
  await preview('directory-mobile',390,1380);
  await preview('directory-desktop',1440,900);
  await resize(1920);
  document.cookie = 'analytics_fixture=single; path=/';
  await go('/admin?tab=Settings','Settings');
  checkCanvas(1920,'Settings');
  await until(()=>q('[data-android-manage]') && q('.staff-android a[download]')?.getAttribute('href')?.endsWith('.apk'),
    'The Super Admin needs access to both the Android release and its notice');
  q('[data-android-manage]').click();
  await until(()=>q('[data-android-editor]'),'Missing Android update settings');
  expect(q('[data-android-status]')?.textContent==='Update notices are off.',
    'The Super Admin could not check Android update status');
  const androidSwitch=q('[data-android-editor] [name=noticeEnabled]');
  expect(!androidSwitch.checked,'An initial Android notice must be off');
  androidSwitch.click();
  const later=q('[data-android-editor] [name=allowLater]');
  expect(later.checked,'A newly enabled Android notice should be optional');
  later.click();
  expect(q('.android-preview span').textContent==='Update now','Required preview must only offer Update now');
  expect(q('[data-android-editor] [type=submit]').disabled,'Unverified APK can be posted');
  await preview('android-updates-desktop',1440,1080);
  await resize(320);
  const editor=q('[data-android-editor]');
  expect(editor.scrollWidth<=editor.clientWidth+1,'Android notice editor overflows at 320px');
  await preview('android-updates-mobile',375,920);
  q('#dialog').close();
  await until(()=>!q('[data-android-editor]'),'The Android notice draft did not close');
  // Android announcements use a loopback fixture. Never send real pushes.
  q('[data-push-centre]').click();
  await until(()=>q('[data-push-editor]'),'Missing announcement centre');
  const centre=q('[data-push-editor]'), push=selector=>centre.querySelector(selector);
  const setPush=(name,value)=>{
    const input=push('[name='+name+']');
    input.value=value;
    input.dispatchEvent(new frame.contentWindow.Event('input',{bubbles:true}));
  };
  expect([...push('[name=audience]').options].map(o=>o.value).join(',')===',all,Free,Personal,Family,Business,staff,individual',
    'The announcement audience must be chosen explicitly');
  setPush('audience','individual');
  setPush('email','owner@example.invalid');
  setPush('subject','<b>Budget news</b>');
  setPush('message','A new Cashbook view is available.');
  expect(push('[data-send]').disabled,'Announcements can be sent without review');
  push('[type=submit]').click();
  await until(()=>visible(push('[data-push-review]')),'Missing individual announcement review');
  expect(push('[data-group]').textContent==='owner@example.invalid' && push('[data-send]').disabled,
    'Sending now must be blocked for zero opted-in devices');
  push('[data-edit]').click();
  setPush('audience','Family');
  setPush('timing','later');
  const planned=new Date(Date.now()+86400000);
  setPush('scheduled',new Date(+planned-planned.getTimezoneOffset()*60000).toISOString().slice(0,16));
  await resize(320);
  expect(centre.scrollWidth<=centre.clientWidth+1,'Scheduled message overflows mobile width');
  await preview('announcements-mobile',375,920);
  push('[type=submit]').click();
  await until(()=>visible(push('[data-push-review]')),'Missing announcement review');
  expect(push('[data-reach]').textContent==='2 accounts · 3 devices' && !push('.push-preview b') &&
    push('.push-preview strong').textContent==='<b>Budget news</b>' && !push('[data-send]').disabled,
    'Review must show opted-in accounts, devices and literal announcement text');
  push('[data-send]').click(); push('[data-send]').click();
  await until(()=>push('[data-cancel]')&&!centre.inert,'Could not schedule an announcement');
  expect(centre.querySelectorAll('article').length===1&&!push('article b'),'Duplicate or unescaped announcement history');
  const oldConfirm=frame.contentWindow.confirm;
  try {
    frame.contentWindow.confirm=()=>false;
    push('[data-cancel]').click();
    expect(!centre.inert && push('[data-cancel]'),'Cancellation needs confirmation');
    frame.contentWindow.confirm=()=>true;
    push('[data-cancel]').click();
    await until(()=>push('[data-state=cancelled]')&&!centre.inert,'Could not cancel a scheduled message');
  } finally { frame.contentWindow.confirm=oldConfirm; }
  push('[data-compose]').click();
  setPush('audience','staff');
  setPush('subject','Weekend update');
  setPush('message','New help article available.');
  push('[type=submit]').click();
  await until(()=>visible(push('[data-push-review]')),'Missing send-now review');
  push('[data-send]').click();
  await until(()=>push('[data-state=queued]')&&!centre.inert,'Could not queue an announcement');
  expect(centre.querySelectorAll('article').length===2,'An immediate announcement should create one record');
  q('#dialog').close();
  await until(()=>!q('[data-push-editor]'),'Did not clear the announcement editor on close');
  const releaseRow=[...doc().querySelectorAll('main .entry')].find(row=>row.querySelector('b')?.textContent==='Version');
  expect(releaseRow?.querySelector('.muted')?.textContent===q('meta[name="application-version"]')?.content,
    'Platform settings and the staff menu must identify the same release');
  await resize(320);
  q('.staff-menu-toggle').click();
  q('a[href="/admin?tab=Users"]').click();
  await until(() => q('main h1')?.textContent === 'Users' && !q('#staff-content[aria-busy=true]'), 'Users navigation failed');
  expect(q('main h2')?.textContent === 'Customer accounts' && q('.panel .entry')?.textContent.includes('Email confirmation pending'),
    'An account awaiting email confirmation should appear in the customer directory');
  expect(!q('[data-approve-customer]') && !q('main').textContent.includes('Awaiting customer approval'),
    'The customer directory must not require staff approval');
  expect(fits(320), 'A long customer email overflows on mobile');
  expect([...doc().querySelectorAll('.staff-content .panel')].every(hasBorder), 'Users panels lost their borders');

  // Two households deliberately have the same name. The reviewed grant
  // must target the selected UUID and must never create a new workspace.
  {
    await go('/admin?tab=Workspaces','Workspaces');
    const dialog=()=>q('#dialog[open]');
    const field=name=>dialog()?.querySelector('[name="'+name+'"]');
    const submit=()=>dialog()?.querySelector('button[type=submit]');
    const enter=(name,value)=>{
      const input=field(name);
      input.value=value;
      for(const type of ['input','change'])input.dispatchEvent(new frame.contentWindow.Event(type,{bubbles:true}));
    };
    const writes=async()=> (await (await fetch('/fixture/grant-counts')).json()).writes;
    const email='owner@example.invalid', target='24000003-0000-4000-8000-000000000003';
    const reason='Approved household extension <em>verified</em>';
    const oldHistory=q('button[data-subscription-activity]');
    q('button[data-grant]').click();
    await until(()=>visible(field('email')),'Missing verified owner lookup');
    enter('email',email);
    async function findWorkspaces(kind) {
      enter('kind',kind);
      expect(submit().textContent.trim()==='Find workspaces','Grant must begin with a lookup');
      submit().click();
      await until(()=>visible(field('workspace')),'Workspace lookup did not return');
      expect(field('workspace').value==='' && submit().disabled,'Grant requires an explicit workspace selection');
    }
    await findWorkspaces('Personal');
    expect(field('workspace').options.length===2 && !field('workspace').querySelector('[value=new]'),
      'Personal must only offer the existing personal workspace');
    dialog().querySelector('[data-grant-owner]').click();
    expect(!field('workspace') && field('email').value===email,'Changing type must reset the workspace selection');
    await findWorkspaces('Family');
    const options=[...field('workspace').options];
    expect(options.length===5 && options.filter(o=>o.textContent.includes('Home')).length===2 &&
      options.some(o=>o.value===target && o.textContent.includes(target.slice(0,8))) &&
      options.some(o=>o.disabled && o.textContent.includes('Suspended')),
      'Show distinct IDs for duplicate household names and disable ineligible options');
    enter('workspace',target);
    expect(field('seats').value==='3' && !visible(field('name')),'Existing workspace details are incorrect');
    enter('until','2031-12-31');
    enter('seats','6');
    enter('reason','  '+reason+'  ');
    expect(submit().textContent.trim()==='Preview grant','Grant requires a preview before confirmation');
    submit().click();
    await until(()=>submit()?.textContent.trim()==='Confirm grant','Missing workspace grant review');
    for (const detail of [email,target,'Home',reason,'Current access','Proposed access','3 places','6 places','2029-12-31','2031-12-31'])
      expect(dialog().innerText.includes(detail),'Missing grant review detail '+detail);
    expect(fits(320) && dialog().scrollWidth<=dialog().clientWidth+1,'Grant review overflows at 320px');
    expect(await writes()===0,'Workspace access changed without confirmation');
    const confirm=submit();
    confirm.click(); confirm.click();
    await until(()=>!dialog(),'Workspace grant confirmation did not finish');
    expect(await writes()===1,'Double-clicking must apply exactly one reviewed grant');

    // Wait for the refreshed Workspaces view before opening the private log.
    const history=()=>q('button[data-subscription-activity]');
    await until(()=>visible(history()) && history()!==oldHistory,'Missing subscription history after grant');
    history().click();
    const log=()=>q('#dialog[open] [data-subscription-log]');
    const entries=()=>log()?.querySelectorAll('details') || [];
    const url=doc().location.href;
    await until(()=>entries().length===20,'Expected a first page of subscription changes');
    log().querySelector('[data-older]').click();
    await until(()=>entries().length===1 && entries()[0].textContent.includes('Operator not recorded'),
      'Older approvals must not invent a staff operator');
    entries()[0].querySelector('summary').click();
    expect(entries()[0].innerText.includes('Payment approved') && entries()[0].innerText.includes('Receipt') &&
      entries()[0].innerText.includes('No earlier record'),'Missing historical receipt or unknown prior access');
    enter('query','  '+email+'  ');
    submit().click();
    await until(()=>entries().length===1 && entries()[0].textContent.includes('Manual grant'),
      'Searching must restart on page one and return just the matching grant');
    const entry=entries()[0];
    entry.querySelector('summary').click();
    for(const text of [email,target,'Home','By <em>reviewer</em>@example.invalid','Private reason',reason])
      expect(entry.textContent.includes(text),'Missing literal subscription detail '+text);
    expect(!entry.querySelector('em'),'Operator or reason rendered as markup');
    const [before,after]=entry.querySelectorAll('section');
    expect(before.innerText.includes('Before') && before.innerText.includes('3 places') &&
      before.querySelector('time')?.dateTime==='2029-12-31' && after.innerText.includes('After') &&
      after.innerText.includes('6 places') && after.querySelector('time')?.dateTime==='2031-12-31',
      'Subscription history lost the prior or new inclusive term and places');
    expect(fits(320) && [dialog(),log(),entry].every(el=>el.scrollWidth<=el.clientWidth+1),
      'Expanded subscription history overflows at 320px');
    enter('query','no such owner');
    submit().click();
    await until(()=>log()?.innerText.includes('No matching changes.'),'Missing empty history search state');
    expect(!entries().length && !log().textContent.includes(reason),'Private details survived an empty search');
    log().querySelector('[data-reset]').click();
    await until(()=>entries().length===20 && field('query').value==='','Clearing search did not restore history');
    expect(doc().location.href===url && await writes()===1,'History changed the address or repeated a grant');
    dialog().close();
    await until(()=>!q('[data-subscription-log]'),'Closing the dialog must clear private history');
  }

  await checkStaffRecordDetails({frame,doc,q,go,until,expect,resize,fits,preview},recordIds);
  await checkStaffMethods({frame,doc,q,go,until,expect,resize,fits,widths,preview});
  await checkStaffNotifications({frame,doc,q,go,until,expect,resize,fits,widths,preview},recordIds);
  await checkStaffSearch({frame,doc,q,go,until,expect,resize,fits,widths,preview},recordIds);
  await checkStaffFinance({frame,doc,q,go,until,expect,resize,fits,widths,preview},recordIds);
  await go('/admin?tab=Plans','Plans');
  for (const width of [320,1440]) {
    await resize(width);
    for (const {plan,available} of livePlans) {
      const control=q('[data-staff-plan="'+plan+'"]');
      expect(visible(control) && control.getAttribute('role')==='switch' && control.getAttribute('aria-checked')===String(available),
        'Missing or incorrect '+plan+' switch at '+width);
    }
    expect(fits(width),'Plan switches overflow at '+width);
  }
  await resize(320);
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
    document.cookie = 'analytics_fixture=mixed; path=/';
    await go('/admin', 'Dashboard');
    document.cookie = 'analytics_fixture=single; path=/';
    expect(q('.staff-role')?.textContent === role, 'Wrong role on ' + role + ' dashboard');
    selectActivity('90',role==='Finance'?3:6);
    const series=[...doc().querySelectorAll('.staff-activity .staff-legend i')].map(el=>el.dataset.series);
    expect(series.join(',')===(role==='Finance'?'invoices':'enquiries,tickets'),'Wrong activity series for '+role);
    const links = [...doc().querySelectorAll('#staff-sections a')].map(a => a.textContent.trim()).join(',');
    expect(links === sections, 'Incorrect sections for ' + role);
    expect(!q('[data-subscription-activity]'),'Private history offered to '+role);
    const denied=doc().createElement('button');
    denied.dataset.subscriptionActivity='';
    doc().body.append(denied);
    denied.click();
    denied.remove();
    expect(!q('[data-subscription-log]'),'Subscription history opened for '+role);
    for (const width of [1440,320]) {
      await resize(width);
      await checkBrand('.staff-identity',role);
      const toggle=q('.staff-menu-toggle');
      if (visible(toggle)) toggle.click();
      checkMenuVersion(q('#staff-sections'),role);
      if (visible(toggle)) toggle.click();
      expect(fits(width),role+' header overflows at '+width);
      checkCompactDashboard(width,role);
    }
    // Changing pages makes the next navigation wait for a fresh document.
    if (role === 'Finance') await go('/admin?tab=Finance', 'Finance');
  }
  localStorage.removeItem('mb.session');
  await until(() => q('form[data-form=login]'), 'Signing out in another tab did not clear the staff view');
  frame.src = '/signup.html';
  await until(()=>q('form[data-form=signup] [data-add-currency]'),'Signup currency preferences did not load');
  const signup=q('form[data-form=signup]');
  const primary=signup.querySelector('[data-selected]');
  const additional=signup.querySelector('[data-add-currency]');
  const selected=()=>q('input[name=selected_currencies]').value;
  const inputEvent = () => new frame.contentWindow.Event('input',{bubbles:true});
  const key = (input, value) => input.dispatchEvent(new frame.contentWindow.KeyboardEvent('keydown',{key:value,bubbles:true,cancelable:true}));
  function searchCurrency(input, term) {
    input.focus(); input.value=term; input.dispatchEvent(inputEvent());
  }
  function selectCurrency(input, term) {
    searchCurrency(input,term); key(input,'ArrowDown'); key(input,'Enter');
  }
  expect(selected()==='USD' && additional.validity.valid && !additional.required,'The signup default should be valid with no additional currencies');
  selectCurrency(primary,'Botswana');
  expect(q('input[name=currency]').value==='BWP' && selected()==='BWP,USD','Search by country or retaining the previous default failed');
  selectCurrency(additional,'Kuwaiti dinar');
  expect(selected()==='BWP,KWD,USD' && !additional.value && additional.validity.valid,'Search by name should add once and leave the search ready for another currency');
  selectCurrency(primary,'JPY');
  expect(selected()==='JPY,BWP,KWD,USD' && !q('[data-remove-currency=JPY]'),'The chosen default must be included and permanent until another default is chosen');
  searchCurrency(additional,'JPY');
  expect(!additional.parentElement.querySelector('[role=option]') && additional.parentElement.textContent.includes('already selected'),'An already selected currency should not be added twice');
  key(additional,'Escape');
  q('[data-remove-currency=BWP]').click();
  expect(selected()==='JPY,KWD,USD' && doc().activeElement===q('[data-remove-currency=KWD]'),'Removing a currency should keep the keyboard in the list');
  searchCurrency(primary,'nonsense currency');
  expect(q('input[name=currency]').value==='' && !primary.validity.valid,'Invalid default currency should block signup');
  signup.reset();
  expect(primary.validity.valid && q('input[name=currency]').value==='USD' && selected()==='USD' && !q('[data-remove-currency]'),'Form reset should restore the original currency and chips');
  additional.focus();
  const availableCodes=[...additional.parentElement.querySelectorAll('[role=option]')].map(option=>option.dataset.code);
  expect(availableCodes.length===152,'Signup must offer all other currencies');
  for (const code of availableCodes) selectCurrency(additional,code);
  const chips=signup.querySelector('.currency-chips');
  expect(chips.children.length===153 && chips.scrollHeight>chips.clientHeight && chips.clientHeight<=200 && chips.scrollWidth===chips.clientWidth && fits(320),'All 153 currencies must fit in a bounded list at 320px');
  signup.reset();
  selectCurrency(additional,'EUR');
  signup.elements.namedItem('name').value='Customer Fixture';
  signup.elements.email.value='currency-fixture@example.invalid';
  signup.elements.password.value='fictional-test-password'; signup.elements.confirm.value=signup.elements.password.value;
  signup.requestSubmit();
  await until(()=>signup.textContent.includes('Check your inbox'),'Signup with additional currencies did not submit');
  const signupValues=await (await fetch('/fixture/signup-currencies')).json();
  expect(signupValues.currency==='USD' && signupValues.currencies?.join(',')==='USD,EUR','Signup metadata lost the selected currencies');
  document.cookie = 'pricing_fixture=on; path=/';
  frame.src='/pricing/?currency=KWD';
  await until(()=>q('[data-price-status]')?.textContent.includes('monthly prices in KWD'),'Published monthly price did not load');
  const noChoice = (plan,status) => {
    const card=q('[data-plan="'+plan+'"]');
    expect(card.querySelector('[data-price]').textContent===status && !card.querySelector('[data-plan-cta][href]'),
      plan+' must show '+status+' with no purchase link');
  };
  noChoice('Business','Unavailable');
  expect(!visible(q('#business [data-annual-pricing]')),'A disabled plan must not invite an annual purchase');
  noChoice('Personal','Coming soon');
  const billing=q('[data-billing-currency] select');
  expect([...billing.options].map(o=>o.value).join(',')==='KWD,USD','Billing offered an unpublished currency');
  const planCurrency=()=>new URL(q('#family [data-plan-cta]').href).searchParams.get('currency');
  expect(planCurrency()==='KWD','Signup should retain an explicitly requested currency');
  expect(q('#family [data-price]').textContent.includes('9.995'),'Three-place plan price was rounded');
  const staticPage = new DOMParser().parseFromString(await (await fetch('/pricing/')).text(),'text/html');
  checkPublicPlans(staticPage, publishedPlans, 5);
  expect(!staticPage.querySelector('[data-plan-cta][href]'),'Static markup must wait for live availability');
  for (const width of [320,768,1440]) {
    await resize(width);
    checkPublicPlans(doc(), livePlans, 4, true);
    expect(fits(width),'The public pricing comparison overflows at '+width);
  }
  billing.value='USD';
  billing.dispatchEvent(new frame.contentWindow.Event('change',{bubbles:true}));
  await until(()=>q('[data-price-status]').textContent.includes('monthly prices in USD'),'Monthly currency change failed');
  checkPublicPlans(doc(), livePlans, 5);
  noChoice('Family','Coming soon');
  expect(new URL(q('#personal [data-plan-cta]').href).searchParams.get('price')==='dollar','Personal should use the USD quote');
  q('.price-controls input[value=Annual]').click();
  await until(()=>q('[data-price-status]').textContent.includes('annual prices in JPY'),'Annual price selection failed');
  expect(billing.options.length===1 && billing.value==='JPY','Annual selection mixed currencies');
  expect(!planCurrency(),'An automatic billing fallback must leave signup at its own USD default');
  expect(!q('#family [data-price]').textContent.match(/[.,]00$/),'Yen subscription showed fractions');
  checkPublicPlans(doc(), livePlans, 8);
  noChoice('Personal','Coming soon');
  document.cookie='pricing_fixture=off; path=/';
  frame.src='/pricing/?currency=KES';
  await until(()=>q('[data-price-status]')?.textContent.includes('No monthly prices are available.'),'Empty pricing state failed');
  for (const plan of ['Personal','Family','Business']) noChoice(plan,'Coming soon');
  expect(q('#free [data-plan-cta][href]'),'Free should work without a price row');
  expect(!visible(q('[data-billing-currency]')),'Unpublished billing picker should be hidden');
  expect(q('a[href="/about"]') && q('a[href="/contact"]'),'Public navigation lost ordinary links');
  q('.price-controls input[value=Annual]').click();
  await until(()=>q('[data-price-status]')?.textContent.includes('No annual prices are available.'),'Missing annual pricing state failed');
  noChoice('Business','Coming soon');
  document.cookie='pricing_fixture=error; path=/';
  frame.src='/pricing/?currency=USD';
  // Wait for the API failure in the new frame. A layout box alone can
  // appear while the static page is loading, before the catalogue settles.
  await until(()=>q('[data-price-status]')?.textContent.includes('Plan prices and features couldn’t load.') &&
    visible(q('[data-retry-prices]:not([hidden])')), 'Failed public catalogue must show its error and retry control');
  checkPublicPlans(doc(), publishedPlans, 5);
  expect(!q('[data-plan-cta][href]'),'A failed catalogue must not offer stale signups');
  document.cookie='pricing_fixture=on; path=/';
  q('[data-retry-prices]').click();
  await until(()=>q('[data-price-status]')?.textContent.includes('monthly prices in USD'), 'Public comparison could not retry');
  checkPublicPlans(doc(), livePlans, 5);

  // A price can be prepared without opening sales, and a formerly closed plan
  // can become the sole published offer without changing the website.
  document.cookie='pricing_fixture=business; path=/';
  const restored=frame.contentWindow;
  restored.dispatchEvent(new restored.PageTransitionEvent('pageshow',{persisted:true}));
  expect(!q('[data-plan-cta][href]'),'Restoring a cached pricing page must immediately clear old links');
  await until(()=>visible(q('#business [data-annual-pricing]')),'Restored pricing did not show annual Business availability');
  const businessOnly=livePlans.map(row=>({...row,available:row.plan==='Business'}));
  noChoice('Business','Annual only');
  expect(q('#business [data-term]').textContent==='Available with an annual subscription only.' &&
    q('#business [data-annual-pricing]').textContent.trim()==='View annual pricing',
    'Monthly Business should explain the billing period and offer a way to switch');
  expect(!visible(q('[data-billing-currency]')),'A legacy monthly Business price contributed a currency');
  for (const width of [320,768,1440]) {
    await resize(width);
    checkPublicPlans(doc(),businessOnly,5,true);
    expect(fits(width) && visible(q('#business [data-annual-pricing]')),'Annual Business notice overflows at '+width);
  }
  q('#business [data-annual-pricing]').click();
  await until(()=>q('.price-controls input[value=Annual]').checked && q('#business [data-plan-cta][href]'),
    'View annual pricing must switch billing period and show the annual purchase link');
  expect(!visible(q('#business [data-annual-pricing]')),'Annual view retained the switch to annual pricing');
  const choice=q('[data-billing-currency] select');
  choice.value='GBP';
  choice.dispatchEvent(new restored.Event('change',{bubbles:true}));
  await until(()=>q('[data-price-status]')?.textContent.includes('annual prices in GBP'),'Business-only pricing did not load');
  checkPublicPlans(doc(),businessOnly,5);
  for (const plan of ['Free','Personal','Family']) noChoice(plan,'Unavailable');
  expect([...q('[data-billing-currency] select').options].map(o=>o.value).join(',')==='GBP,USD',
    'Switched-off plans must not contribute currencies');
  const offer=new URL(q('#business [data-plan-cta]').href);
  expect(offer.pathname==='/signup.html' && offer.searchParams.get('price')==='business' &&
    offer.searchParams.get('plan')==='Business' && offer.searchParams.get('currency')==='GBP' &&
    offer.searchParams.get('cycle')==='Annual',
    'Enabled Business must use its selected published price');
  q('.price-controls input[value=Monthly]').click();
  await until(()=>visible(q('#business [data-annual-pricing]')),'Monthly did not restore the annual-only notice');
  noChoice('Business','Annual only');
  expect(!visible(q('#business .plan-activation')),'Monthly retained Business payment instructions');
  frame.src='/';
  await until(()=>q('[data-home-prices]')?.textContent.includes('Business $600 USD per year'),'Annual Business price missing on home page');
  expect(!q('[data-home-prices]').textContent.includes('Personal') && !q('a[href^="/signup.html"]') &&
    q('[data-create-account]').getAttribute('href')==='/pricing','Home page advertised a disabled plan');
  document.cookie='pricing_fixture=off; path=/';

  await checkCustomerScreens({frame,doc,q,expect,visible,fits,resize,until,preview,checkBrand,checkMenuVersion});
  expect(!q('#workspace-navigation a[href="/admin"]'),'Customer-only login offered the admin console');
  // Reach the new destinations through the real shell, without posting a live request.
  const openSettings=async(id,control)=>{
    const previous=doc();
    frame.src='/workspace?workspace='+id+'&tab=Settings';
    await until(()=>doc()!==previous && q('.settings-layout '+control),'Missing Settings shortcut for '+id);
  };
  const action='button[data-alert-settings=personal]';
  await openSettings('design-business',action);
  const personalForm='form[data-form=account-currencies]';
  for(const width of [320,1440]) {
    await resize(width);
    expect(q('.settings-layout [data-theme-picker]')&&q(personalForm)&&!q('form[data-form=biz-setup],form[data-form=biz-company]')&&
      q('.settings-layout [data-closure=data]')&&fits(width),'Business account Settings overflow or missing shortcuts');
  }
  q(action).click();
  await until(()=>q('#dialog[open] form[data-form=biz-notices] [name=digest]'),'Personal Business preferences did not open');
  expect(!q('#dialog [data-routing]'),'Personal preferences included company routing');
  q('#dialog [data-notices=cancel]').click();
  await until(()=>!q('#dialog[open]'),'Closing preferences did not return to Settings');
  q('[data-alert-settings=routing]').click();
  await until(()=>q('#dialog[open] [data-routing]'),'Owner company routing did not open');
  expect(!q('#dialog [name=push]'),'Company routing showed personal choices');
  q('#dialog [data-notices=cancel]').click();
  await until(()=>!q('#dialog[open]'),'Closing routing did not return to Settings');
  q('.settings-layout a[href*="company=details"]').click();
  const directCompany=()=>q('form[data-form=biz-company]');
  await until(()=>directCompany()&&q('.settings-back'),'Company editor did not open');
  expect(!q(personalForm)&&!q('.biz-steps,form[data-form=biz-setup]'),'Company editing shared the onboarding or personal form');
  const companyForm=directCompany();
  for(const width of [320,390,760,1024,1440]){
    await resize(width);
    expect(fits(width)&&[...companyForm.querySelectorAll('select,input:not([type=hidden]),button')].every(el=>{
      const box=el.getBoundingClientRect();return box.width>=36&&box.left>=-1&&box.right<=width+1;
    }),'Company controls are clipped at '+width);
  }
  await preview('company-settings-desktop',1440,1200);
  await preview('company-settings-mobile',390,1450);
  await resize(390);
  const fields=companyForm.elements;
  expect(fields.namedItem('name').value==='Studio budget'&&fields.period_start.value==='1','Editor did not start with live company values');
  fields.period_start.value='29';
  expect(!companyForm.checkValidity(),'Invalid reporting period was accepted');
  fields.period_start.value='25';fields.period_start.dispatchEvent(inputEvent());
  const addCompanyChoice=(list,word)=>{
    const target=companyForm.querySelector('[data-setup-list='+list+']');
    const input=target.querySelector('[role=combobox]');
    searchCurrency(input,word);target.querySelector('[data-list-add]').click();
  };
  addCompanyChoice('categories','Studio supplies');
  addCompanyChoice('tags','Project West');
  addCompanyChoice('enabled','ZAR');
  expect(fields.tags.value==='Project West'&&fields.categories.value==='Studio supplies'&&fields.enabled.value==='ZAR',
    'Company list selections were mixed');
  const confirmCompany=()=>q('#dialog[open] form[data-form=biz-company-confirm]');
  companyForm.requestSubmit();
  await until(()=>confirmCompany(),'Company review did not open');
  const reviewBody=confirmCompany().textContent;
  expect(['Current','Proposed','Project West','Studio supplies','ZAR','25'].every(t=>reviewBody.includes(t)),
    'Company review omitted changed values');
  expect(q('#dialog').scrollWidth<=q('#dialog').clientWidth+1,'Review overflowed on mobile');
  await preview('company-review-mobile',390,940);
  confirmCompany().querySelector('[data-close]').click();
  await until(()=>!confirmCompany(),'Back to editing failed');
  expect(directCompany()===companyForm&&fields.tags.value==='Project West'&&frame.contentWindow.unsavedWork.hasPending(),
    'Closing the review lost the form draft or its navigation guard');
  companyForm.requestSubmit();
  await until(()=>confirmCompany(),'Reopening company review failed');
  confirmCompany().requestSubmit();
  await until(()=>directCompany()&&directCompany()!==companyForm,'The reviewed update did not refresh the company');
  expect(directCompany().elements.tags.value==='Project West'&&directCompany().elements.period_start.value==='25'&&
    directCompany().elements.enabled.value==='ZAR'&&directCompany().elements.categories.value==='Studio supplies'&&
    !frame.contentWindow.unsavedWork.hasPending(),'Company edits did not survive a fresh server read');
  q('.settings-back').click();
  await until(()=>q(action)&&!directCompany()&&!q('form[data-form=biz-setup]'),'Back to Settings failed');
  await openSettings('design-family','[data-closure=membership]');
  q('.settings-layout [data-closure=membership]').click();
  await until(()=>q('#dialog[open] [data-closure=leave]'),'Family membership review did not open');
  expect(!q('#dialog [data-closure=account]')&&!q('#dialog [data-closure=transfer]'),'Member received owner or account deletion controls');
  q('#dialog [data-close]').click();
  await until(()=>!q('#dialog[open]'),'Membership review did not close');
  q('.settings-layout [data-closure=data]').click();
  await until(()=>q('#dialog[open] [data-closure=export]'),'Missing private data review');
  expect(!q('#dialog [data-closure=leave]')&&!q('#dialog [data-closure=account]'),'Private download review mixed with deletion');
  q('#dialog [data-close]').click();
  const beforeSettings=doc();
  frame.src='/workspace?tab=Settings&workspace=currency-personal';
  const settingsSelector='form[data-form=account-currencies]';
  await until(()=>doc()!==beforeSettings && q(settingsSelector),'Customer could not open currency Settings');
  for(const width of [1440,320]) {
    await resize(width);
    const card=q(settingsSelector).closest('.settings-card');
    const danger=q('.settings-layout .closure-entry');
    expect(visible(danger) && danger===card.nextElementSibling && !danger.closest('form') &&
      danger.querySelector('button[type=button][data-closure=open]'),
      'Danger zone must follow the budgeting currencies card at '+width+'px');
    const a=card.getBoundingClientRect(), b=danger.getBoundingClientRect();
    expect(b.top>=a.bottom && Math.abs(b.left-a.left)<1 && fits(width),
      'Danger zone must sit below budgeting currencies without overflow at '+width+'px');
  }
  const settings=q(settingsSelector);
  expect(selected()==='USD,EUR','Settings did not load the persisted selections');
  selectCurrency(settings.querySelector('[data-selected]'),'Japan');
  selectCurrency(settings.querySelector('[data-add-currency]'),'South African Rand');
  q('[data-remove-currency=EUR]').click();
  settings.requestSubmit();
  await until(()=>q(settingsSelector) && q(settingsSelector)!==settings && selected()==='JPY,USD,ZAR','Saving currency Settings did not persist the new default and selections');
  const savedDocument=doc();
  frame.contentWindow.location.reload();
  await until(()=>doc()!==savedDocument && q(settingsSelector) && selected()==='JPY,USD,ZAR','Currency Settings did not survive a fresh page load');
  expect(fits(320),'Customer currency Settings overflows at 320px');
  q('[data-workspace-menu]').click();
  q('#workspace-navigation a[data-section=Payments]').click();
  await until(()=>q('#bill-list'),'Saved budgeting currencies could not be checked in Payments');
  await checkBillSchedule({frame,doc,q,expect,visible,resize,preview},'Payments',['JPY','USD','ZAR'],'EUR');
  q('[data-workspace-menu]').click();
  q('#workspace-navigation a[data-section=Reports]').click();
  await until(()=>q('#exchange-month-title')?.textContent.includes('JPY'),'Reports did not use the saved default for the monthly estimate');
  const month=q('[data-month]');
  month.value='2025-06'; month.dispatchEvent(new frame.contentWindow.Event('change',{bubbles:true}));
  const yen = value => new Intl.NumberFormat(frame.contentWindow.navigator.language,{style:'currency',currency:'JPY',currencyDisplay:'code'}).format(value);
  await until(()=>q('.exchange-totals dd')?.textContent===yen(2000),'Monthly due estimate did not combine USD and EUR at the supplied rates');
  const amounts=[...doc().querySelectorAll('.exchange-totals dd')].map(el=>el.textContent);
  expect(amounts.join('|')===[2000,225,1775].map(yen).join('|'),'Recorded and remaining estimates did not reconcile to original payments');
  const originalRows=[...doc().querySelectorAll('.exchange-breakdown tbody th')].map(el=>el.textContent.slice(0,3));
  expect(originalRows.join(',')==='JPY,USD,ZAR,EUR','Original amounts must include the selected currencies and the previously used EUR');
  const source=q('[data-exchange-source]');
  expect([...source.options].map(option=>option.value).join(',')==='JPY,USD,ZAR','Converter should use the saved account currencies');
  source.value='ZAR'; source.dispatchEvent(new frame.contentWindow.Event('change',{bubbles:true}));
  const calculatorAmount=q('[data-exchange-amount]');
  calculatorAmount.value='40'; calculatorAmount.dispatchEvent(inputEvent());
  expect(q('#exchange-result').textContent===yen(200) && fits(320),'The converter should show 40 ZAR in JPY and fit at 320px');
  await checkTextLayout({frame, doc, q, resize, until, fits, expect}, specimens);
  // One identity can have both grants. Opening the other app must leave the
  // directory and the customer's own workspace picker independent.
  document.cookie='staff_fixture_subject=currency-owner; path=/';
  document.cookie='staff_fixture_role=SuperAdmin; path=/';
  document.cookie='workspace_access=1; path=/';
  localStorage.setItem('mb.session',JSON.stringify({
    user:{id:'currency-owner',email:'owner@example.invalid'},access_token:'fixture-access',refresh_token:'fixture-refresh'
  }));
  const toWorkspace='#staff-sections a[href="/workspace"]', toAdmin='#workspace-navigation a[href="/admin"]';
  async function follow(selector,label,width) {
    const links=doc().querySelectorAll(selector),link=links[0];
    expect(links.length===1 && visible(link) && link.textContent.trim()===label,'Missing '+label+' at '+width+'px');
    link.scrollIntoView({block:'center',behavior:'instant'});
    link.focus();
    const rect=link.getBoundingClientRect();
    expect(doc().activeElement===link && fits(width) && rect.left>=0 && rect.right<=width+1 &&
      link.contains(doc().elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2)),
      label+' is clipped, covered or unreachable at '+width+'px');
    if(selector===toWorkspace && width===1440)await preview('switch-to-workspace-desktop',width,924);
    if(selector===toAdmin && width===320)await preview('switch-to-admin-mobile',width,900);
    link.click();
  }
  await go('/admin','Dashboard');
  for(const [width,space] of [[320,'currency-personal'],[1440,'design-family'],[375,'design-business']]) {
    await resize(width);
    localStorage.setItem('mb.workspace.currency-owner',space);
    if(visible(q('.staff-menu-toggle')))q('.staff-menu-toggle').click();
    expect(visible(q('#staff-sections a[href="/admin?tab=Workspaces"]')),'Workspace directory was replaced');
    await follow(toWorkspace,'My workspace',width);
    await until(()=>doc()?.location.pathname==='/workspace' && q('[data-space]')?.value===space &&
      q(space==='design-business'?'.biz-metrics':'#command-center'),'Did not restore '+space+' for the signed-in admin');
    expect(!q('[data-space] option[value="w1"]'),'Directory entry leaked into the customer picker');
    if(visible(q('[data-workspace-menu]')))q('[data-workspace-menu]').click();
    await follow(toAdmin,'Admin console',width);
    await until(()=>doc()?.location.pathname==='/admin' && q('.staff-role')?.textContent==='Super Admin' &&
      q('main h1')?.textContent==='Dashboard','Did not return to Admin from '+space);
  }
  document.cookie='workspace_access=0; path=/';
  q('[data-staff-refresh]').click();
  await until(()=>q('#staff-sections') && !q(toWorkspace),'Customer access was removed but the workspace link remained');
  document.cookie='workspace_access=1; path=/';
  document.cookie='staff_fixture_role=Revoked; path=/';
  frame.src='/workspace';
  await until(()=>q('#workspace-navigation'),'Revoking staff access also blocked the customer workspace');
  expect(!q(toAdmin),'Cached staff role exposed an admin link after revocation');
  document.cookie='staff_fixture_role=SuperAdmin; path=/';
  document.cookie='staff_verification=1; path=/';
  await resize(1440);
  const customerPage=doc();
  frame.src='/workspace';
  await until(()=>doc()!==customerPage && q('.biz-metrics'),'Staff verification should leave the customer workspace usable');
  await follow(toAdmin,'Admin console',1440);
  await until(()=>q('[data-staff-code-gate] form[data-staff-code] input[name=code]'),'Admin link bypassed staff verification');
  expect(!q('#staff-sections, [data-staff-bell], .staff-dashboard-body'),'Private staff content shown before verification');
  const blockedRequests=await (await fetch('/fixture/unauthorized-requests')).json();
  expect(blockedRequests.length===0,'A limited role requested private data outside its sections: '+blockedRequests.join(', '));
  return 'Customer and staff layouts, Finance reports and audit CSV, notifications, long names, addresses, references and prices, admin and workspace switching, public and account forms, currency selections, schedule help, Personal payment edits, monthly estimates and conversion passed. Layout checked at '+widths.join(', ')+'px.';
}

function staffFixtures(mixed) {
  const workspace = (wid,workspace,kind,plan) => ({wid,workspace,kind,plan});
  const customer = (user_id,email,confirmed) => ({user_id,email,confirmed});
  // Tuesday morning makes yesterday's noon record part of the last 24 hours.
  const activityNow='2024-12-31T06:30:00Z';
  const stamp = daysAgo => {
    const date = new Date(activityNow);
    date.setUTCDate(date.getUTCDate()-daysAgo);
    date.setUTCHours(12,0,0,0);
    return date.toISOString();
  };
  const event = (id,days,status,details) => ({id,created_at:stamp(days),status,...details});
  const price = (id,active) => ({id,plan:'Family',cycle:'Monthly',currency:'USD',amount:5,decimal_value:'5.00',active});
  const fixtures = {
    platform_directory: [workspace('w1','A personal workspace','Personal','Free')],
    customer_access_directory: [customer('customer1','customer'+'x'.repeat(65)+'@example.invalid',false)],
    billing_catalog:livePlans.map(({plan,available})=>({plan,available})),
    prices: [], tickets: [], invoices: [], enquiries: []
  };
  if (mixed) {
    fixtures.activityNow=activityNow;
    fixtures.platform_directory.push(workspace('w2','B personal workspace','Personal','Free'),
      workspace('w3','C family workspace','Family','Family'),workspace('w4','Chiedza & Partners CommunityBookkeepingCollective','Business','Business'),
      workspace('w5','E business workspace','Business','Business'));
    for (const row of fixtures.platform_directory) {
      row.email=row.wid==='w4'?'communitybookkeepingcollectivereports@accounts.example.invalid':row.wid+'@example.invalid';
    }
    fixtures.customer_access_directory.push(customer('customer2','two@example.invalid',true),customer('customer3','three@example.invalid',true));
    fixtures.prices.push(price('p1',true),price('p2',true),price('p3',true),price('p4',false));
    fixtures.enquiries.push(event('e1',1,'New',{topic:'Setup'}),event('e2',10,'Open',{topic:'Feedback'}),event('e3',44,'Closed',{topic:'Support'}));
    fixtures.tickets.push(event('t1',2,'Open',{subject:'Receipt question'}),event('t2',12,'Waiting for customer',{subject:'Family seats'}),event('t3',45,'Closed',{subject:'Help'}));
    fixtures.invoices.push(event('i1',4,'In review',{plan:'Family',amount:'5.00',currency:'USD'}),event('i2',8,'Approved',{plan:'Personal',amount:'4.00',currency:'USD'}),event('i3',28,'Awaiting payment',{plan:'Personal',amount:'4.00',currency:'USD'}));
  }
  return fixtures;
}

// Model the authorized navigation response using the same fictional rows as the older REST screens.
function staffNavigation(fixtures, role, tab, offset) {
  const payload={role,customer:false,rows:[],total:0};
  const admin=role==='Super Admin',finance=admin || role==='Finance',support=admin || role==='Support';
  if(!role)return payload;
  const prices=fixtures.prices.filter(p=>p.active);
  const lists={
    Users:admin && fixtures.customer_access_directory,Workspaces:admin && fixtures.platform_directory,
    Plans:admin && prices,Finance:finance && fixtures.invoices,Support:support && fixtures.tickets,
    Enquiries:support && fixtures.enquiries
  };
  if(lists[tab]) {
    payload.total=lists[tab].length;
    payload.rows=lists[tab].slice(offset,offset+50);
    return payload;
  }
  if(tab==='Settings' && admin)payload.total=prices.length;
  if(tab!=='Dashboard' && !(tab==='Analytics' && admin))return payload;
  const now=fixtures.activityNow?new Date(fixtures.activityNow):new Date();
  const start=new Date(now);
  start.setUTCHours(0,0,0,0);
  start.setUTCDate(start.getUTCDate()-29);
  const services=[];
  for(const [key,status,title,allowed] of [['enquiries','New','topic',support],['tickets','Open','subject',support],['invoices','In review','plan',finance]]) {
    if(!allowed)continue;
    const rows=fixtures[key];
    const activity=rows.filter(row=>Date.parse(row.created_at)>=start.getTime() && Date.parse(row.created_at)<=now.getTime())
      .sort((a,b)=>b.created_at.localeCompare(a.created_at));
    const days=new Map();
    for(const {created_at} of activity) {
      const day=created_at.slice(0,10);
      days.set(day,(days.get(day)||0)+1);
    }
    const extended={days:[],months:[],hours:[]};
    const add=(list,field,value)=>{
      const existing=list.find(row=>row[field]===value);
      if(existing)existing.count++;
      else list.push({[field]:value,count:1});
    };
    for (const row of rows) {
      const stamp=Date.parse(row.created_at);
      if (!Number.isFinite(stamp) || stamp>now.getTime()) continue;
      const iso=new Date(stamp).toISOString();
      if (stamp>=start.getTime()-60*86400000) add(extended.days,'day',iso.slice(0,10));
      if (stamp>=Date.UTC(now.getUTCFullYear(),0,1)) add(extended.months,'month',iso.slice(0,7)+'-01');
      const elapsed=stamp-(now.getTime()-86400000);
      if (elapsed>=0) add(extended.hours,'slot',Math.min(5,Math.floor(elapsed/14400000)));
    }
    services.push({key,count:rows.filter(row=>row.status===status).length,extended,buckets:[...days].map(([day,count])=>({day,count})),
      recent:tab==='Dashboard'?activity.slice(0,5).map(row=>({id:row.id,created_at:row.created_at,title:row[title]})):[]});
  }
  const directory=fixtures.platform_directory;
  payload.overview={now:now.toISOString(),services,workspaces:tab==='Analytics'?{
    mix:['Personal','Family','Business'].map(kind=>({kind,count:directory.filter(w=>w.kind===kind).length})),
    total:directory.length,customers:fixtures.customer_access_directory.length,prices:prices.length,
    directory:directory.slice(0,4).map(({wid,workspace,kind,plan})=>({wid,workspace,kind,plan}))
  }:null};
  return payload;
}

function sendStaffRows(req,res,url,rows) {
  const parameters=url.searchParams;
  let selected=rows.slice();
  for(const key of ['active','kind','status','created_at']) {
    for(const constraint of parameters.getAll(key)) {
      const dot=constraint.indexOf('.');
      const operator=constraint.slice(0,dot);
      const expected=constraint.slice(dot+1);
      selected=selected.filter(row=>{
        const actual=String(row[key]);
        if(operator==='eq'||operator==='is')return actual===expected;
        if (key==='created_at') {
          const time=Date.parse(actual),bound=Date.parse(expected);
          if(operator==='gte')return time>=bound;
          if(operator==='gt')return time>bound;
          if(operator==='lt')return time<bound;
          if(operator==='lte')return time<=bound;
        }
        throw new Error('Unsupported fixture condition '+key+'='+constraint);
      });
    }
  }
  const order=parameters.get('order')?.split(',') || [];
  selected.sort((a,b)=>{
    for (const field of order) {
      const [key,direction]=field.split('.');
      const diff=String(a[key]??'').localeCompare(String(b[key]??''));
      if(diff)return direction==='desc'?-diff:diff;
    }
    return 0;
  });
  const total=selected.length;
  const offset=Number(parameters.get('offset') || 0);
  const limit=Number(parameters.get('limit') ?? total);
  const page=selected.slice(offset,offset+limit);
  const bounds=page.length ? offset+'-'+(offset+page.length-1) : '*';
  const count=String(req.headers.prefer||'').includes('count=exact') ? total : '*';
  res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store','Range-Unit':'items','Content-Range':bounds+'/'+count});
  res.end(req.method==='HEAD' ? '' : JSON.stringify(page));
}

// Capture the same tested frame with its synthetic records. The test server binds only to loopback.
const previewSizes = {
  'android-updates-desktop':[1440,1080], 'android-updates-mobile':[375,920],
  'announcements-mobile':[375,920],
  'personal-payment-details-desktop':[1440,1050], 'personal-payment-details-mobile':[375,1280],
  'personal-edit-desktop':[1440,950], 'personal-edit-mobile':[375,900],
  'personal-schedule-desktop':[1440,950], 'personal-schedule-mobile':[375,900],
  'staff-search-desktop':[1440,950], 'staff-search-mobile':[375,1460], 'staff-search-narrow':[320,1650],
  'switch-to-workspace-desktop':[1440,924], 'switch-to-admin-mobile':[320,900],
  'staff-notifications-desktop':[1440,920], 'staff-notifications-mobile':[375,900],
  'staff-methods-desktop':[1440,920], 'staff-methods-mobile':[375,900], 'staff-bank-mobile':[375,900],
  'staff-requests-desktop':[1440,920], 'staff-requests-mobile':[375,900],
  'analytics-desktop':[1536,924], 'analytics-mobile':[375,900],
  'directory-desktop':[1440,900], 'directory-mobile':[390,1380],
  'finance-desktop':[1536,924], 'finance-mobile':[390,930], 'finance-analytics-desktop':[1536,1160],
  'cashbook-desktop':[1440,1000], 'cashbook-mobile':[390,900],
  'customer-settings-desktop':[1440,900], 'customer-settings-mobile':[390,900],
  'customer-inbox-mobile':[390,844],
  'company-settings-desktop':[1440,1200], 'company-settings-mobile':[390,1450], 'company-review-mobile':[390,940],
  'company-overview-desktop':[1440,924], 'company-overview-mobile':[390,900],
  'personal-family-workspaces-mobile':[360,924],
  'family-members-desktop':[1440,924], 'family-members-mobile':[390,900], 'family-subscription-desktop':[1440,924],
  'public-home-desktop':[1536,924], 'customer-dashboard-desktop':[1536,924],
  'customer-dashboard-mobile':[390,900], 'customer-menu-mobile':[390,900], 'customer-reports-desktop':[1536,924]
};
async function chromeCommand(profile, pageUrl, method, params) {
  const port=(await readFile(path.join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0];
  const targets=await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();
  const target=targets.find(tab=>tab.url===pageUrl);
  assert.ok(target,'Could not find the test page in Chrome');
  const socket=new WebSocket(target.webSocketDebuggerUrl);
  try {
    return await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(new Error('Chrome timed out: '+method)),12000);
      socket.addEventListener('open',()=>socket.send(JSON.stringify({id:1,method,params})));
      socket.addEventListener('error',()=>{clearTimeout(timer); reject(new Error('Chrome connection failed'));});
      socket.addEventListener('message',event=>{
        const reply=JSON.parse(event.data);
        if(reply.id!==1)return;
        clearTimeout(timer);
        if(reply.error)reject(new Error(reply.error.message)); else resolve(reply.result);
      });
    });
  } finally { socket.close(); }
}

async function captureLayout(profile, origin, name) {
  const [width,height]=previewSizes[name];
  const {data}=await chromeCommand(profile,origin+'/check?previews','Page.captureScreenshot',{
    format:'png',fromSurface:true,captureBeyondViewport:true,clip:{x:0,y:0,width,height,scale:1}
  });
  const directory=process.env.STAFF_PREVIEW_DIR;
  await mkdir(directory,{recursive:true});
  await writeFile(path.join(directory,name+'.png'),Buffer.from(data,'base64'));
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
  const forbiddenRequests=[];
  const methods=methodFixture();
  const notifications=notificationFixture(recordIds,forbiddenRequests);
  const announcements=[];
  let grantPreview, grantWrites=0;
  const search=searchFixture(recordIds,forbiddenRequests);
  const finance=financeFixture(recordIds);
  const paymentRequests=[{id:'fixture-request',email:'fixture+request@example.invalid',country:'ZA',plan:'Family',
    cycle:'Annual',currency:'USD',created_at:'2026-12-07T09:14:00Z'}];
  const apiTraffic={paths:[],pending:0};
  const single=staffFixtures(false),mixed=staffFixtures(true);
  const longTextRows={...single,enquiries:[{id:'text-enquiry',topic:'Payment enquiry',name:'Example customer',
    status:'New',country:'NZ',email:'sender@example.invalid',message:specimens.message}]};
  if(performanceRun) {
    for(let n=mixed.customer_access_directory.length+1;n<=551;n++) {
      const id='directory-'+String(n).padStart(4,'0');
      mixed.customer_access_directory.push({user_id:id,email:id+'@example.invalid',confirmed:true});
    }
    mixed.customer_access_directory.sort((a,b)=>a.email.localeCompare(b.email));
  }
  let signupCurrencies;
  const personal={id:'currency-personal',owner_id:'currency-owner',kind:'Personal',name:'Personal workspace',plan:'Free',currency:'USD',additional_currencies:['EUR'],
    reports_trial_ends_at:new Date(Date.now()+30*86400000).toISOString()};
  const business={id:'design-business',owner_id:'currency-owner',kind:'Business',name:'Studio budget',business_setup_complete:true,paid_through:'2099-12-31T00:00:00Z',plan:'Business',currency:'USD',additional_currencies:[]};
  const family={id:'design-family',owner_id:'family-head',kind:'Family',name:'Mokoena household',plan:'Family',currency:'USD',paid_through:'2099-12-31T00:00:00Z'};
  const ownedFamily={...family,id:'owned-family',name:'Mokoena family',owner_id:personal.owner_id};
  const reminder=reminderJourneyFixture(family);
  const bill={workspace_id:personal.id,recurrence:'Once-off',category:'Other',due_date:'2025-06-12'};
  const customerRecords={
    accounts:[
      {id:'ledger-wallet',workspace_id:personal.id,name:'Everyday wallet',kind:'Cash',currency:'USD',decimal_value:'500.00',balance_date:'2026-10-01'},
      {id:'ledger-savings',workspace_id:personal.id,name:'Savings account',kind:'Bank',currency:'USD',decimal_value:'0.00',balance_date:'2026-10-01'}
    ],
    movements:[
      {id:'ledger-in',account_id:'ledger-wallet',workspace_id:personal.id,currency:'USD',label:'Market-day earnings',category:'Income',notes:'Weekend stall',decimal_value:'50.00',value_date:'2026-11-03',created_at:'2026-11-03T12:30:00Z'},
      {id:'ledger-out',account_id:'ledger-wallet',workspace_id:personal.id,currency:'USD',label:'Electricity',category:'Utilities',payment_id:'electricity-1',source_name:'Electricity',source_due_date:'2026-11-16',decimal_value:'-40.00',value_date:'2026-11-10',created_at:'2026-11-10T09:25:00Z'},
      {id:'ledger-send',account_id:'ledger-wallet',workspace_id:personal.id,currency:'USD',label:'Move to savings',transfer_id:'ledger-pair',decimal_value:'-100.00',value_date:'2026-11-12',created_at:'2026-11-12T15:10:00Z'},
      {id:'ledger-receive',account_id:'ledger-savings',workspace_id:personal.id,currency:'USD',label:'Move to savings',transfer_id:'ledger-pair',decimal_value:'100.00',value_date:'2026-11-12',created_at:'2026-11-12T15:10:00Z'}
    ],
    bills:[{...bill,id:'dollar-bill',name:'USD bill',currency:'USD',decimal_value:'10.00'},
      {...bill,id:'euro-bill',name:'EUR bill',currency:'EUR',decimal_value:'8.00'},
      {...bill,id:'rent',name:'Apartment rent',category:'Housing',due_date:'2026-11-01',currency:'USD',decimal_value:'950.00'},
      {...bill,id:'electricity',name:'Electricity',category:'Utilities',due_date:'2026-11-16',currency:'USD',decimal_value:'85.00'},
      {...bill,id:'insurance',name:'Home insurance',category:'Insurance',due_date:'2026-11-28',currency:'USD',decimal_value:'65.00'}],
    payments:[{id:'dollar-payment',bill_id:'dollar-bill',due_date:bill.due_date,paid_date:bill.due_date,decimal_value:'2.25'},
      {id:'rent-1',bill_id:'rent',due_date:'2026-11-01',paid_date:'2026-11-01',decimal_value:'950.00'},
      {id:'electricity-1',bill_id:'electricity',due_date:'2026-11-16',paid_date:'2026-11-10',decimal_value:'40.00'}]
  };

  const edits=personalEditFixture(customerRecords,forbiddenRequests);
  const installmentRows={
    bills:[
      {...bill,id:'weekly',name:'Weekly groceries',currency:'USD',decimal_value:'20.00',due_date:'2025-11-01',recurrence:'Every N days',interval_count:7},
      {...bill,id:'retired',name:'Retired subscription',currency:'USD',decimal_value:'100.00',due_date:'2025-11-03',recurrence:'Monthly',paused:true},
      {...bill,id:'free-locked',name:'Free-plan paused subscription',currency:'USD',decimal_value:'15.00',due_date:'2025-11-05',recurrence:'Monthly',paused:false}
    ],
    payments:[
      {id:'weekly-first',bill_id:'weekly',due_date:'2025-11-01',paid_date:'2025-11-01',decimal_value:'20.00'},
      {id:'weekly-partial',bill_id:'weekly',due_date:'2025-11-08',paid_date:'2025-11-08',decimal_value:'5.00'},
      {id:'retired-paid',bill_id:'retired',due_date:'2025-11-03',paid_date:'2025-11-04',decimal_value:'100.00'},
      {id:'free-locked-paid',bill_id:'free-locked',due_date:'2025-11-05',paid_date:'2025-11-06',decimal_value:'15.00'}
    ]
  };

  // Exercise paid, partial and legacy Family entries without changing other screen fixtures.
  const familyBill={...bill,workspace_id:family.id,id:'school-fees',name:'School fees',category:'School',
    currency:'KWD',decimal_value:'60.005',due_date:'2026-10-05',recurrence:'Monthly',
    responsible:'assigned-family',responsible_name:'Nandi Mokoena'};
  const familyPayments=[
    {id:'school-oct',due_date:'2026-10-05',paid_date:'2026-10-03',created_at:'2026-10-04T15:20:00Z',decimal_value:'60.005',
      reference:'OCT-HIST',payer:null,payer_name:null,recorder_name:null,responsible_name:null},
    {id:'school-first',due_date:'2026-11-05',paid_date:'2026-11-01',created_at:'2026-11-02T09:20:00Z',decimal_value:'10.005',
      reference:'NOV-A',payer:'former-member',payer_name:'Thandi Khumalo',recorder_name:'Owen Dube',responsible_name:'Gugu Dube'},
    {id:'school-second',due_date:'2026-11-05',paid_date:'2026-11-10',created_at:'2026-11-11T10:20:00Z',decimal_value:'15.000',
      reference:'NOV-B',payer:'former-member',payer_name:'Thandi Khumalo',recorder_name:'Owen Dube',responsible_name:'Gugu Dube',
      notes:'Mid-month contribution',proof_path:'school-second/receipt.pdf'}
  ].map(p=>({...p,bill_id:familyBill.id,method:'EFT',bills:{workspace_id:family.id}}));
  const familyTicket={id:'family-reminder-query',workspace_id:family.id,user_id:family.owner_id,
    subject:'Household reminder question',message:'Can we change the reminder date?',status:'Open'};
  const familyHistoryRows={bills:[familyBill],payments:familyPayments,tickets:[familyTicket]};
  const assignedMember={id:'assigned-family',name:'Nandi Mokoena',role:'Member'};
  let invitationStep='pending';
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, origin);
      const familyHistory=/\bhistory_fixture=1\b/.test(req.headers.cookie || '');
      const ticketClosed=familyHistory && /\bticket_closed=1\b/.test(req.headers.cookie || '');
      if (ticketClosed && req.method==='POST' && url.pathname==='/rest/v1/ticket_messages') {
        res.writeHead(400,{'Content-Type':'application/json'});
        return res.end(JSON.stringify({code:'MB410',message:'This ticket is closed.'}));
      }
      const reminderFixture=/\breminder_fixture=1\b/.test(req.headers.cookie || '');
      const invitationFixture=/\binvitation_fixture=1\b/.test(req.headers.cookie || '');
      const reminderAccess=reminderFixture && !/\breminder_access=revoked\b/.test(req.headers.cookie || '');
      const editing=/\bpersonal_edit_fixture=1\b/.test(req.headers.cookie || '');
      const installmentFixture=/\binstallment_fixture=1\b/.test(req.headers.cookie || '');
      const leftFamily=familyHistory && /\bhistory_family_left=1\b/.test(req.headers.cookie || '');
      // Match the workspace access policy. An invitation alone is not a membership.
      const hideFamily=leftFamily || (invitationFixture && invitationStep!=='accepted');
      const textLayout=/\btext_layout=1\b/.test(req.headers.cookie || '');
      function send(type, body, status = 200) {
        res.writeHead(status, {'Content-Type':type,'Cache-Control':'no-store'});
        res.end(body);
      }
      if (performanceRun) {
        if (req.method==='POST' && req.headers.origin===origin && url.pathname==='/fixture/move-pointer') {
          const x=Number(url.searchParams.get('x')),y=Number(url.searchParams.get('y'));
          if(!Number.isFinite(x)||!Number.isFinite(y))return send('text/plain','Invalid point',400);
          await chromeCommand(profile,origin+'/check','Input.dispatchMouseEvent',{type:'mouseMoved',x,y});
          return send('text/plain','ok');
        }
        if (req.method==='POST' && req.headers.origin===origin && ['/fixture/key/Tab','/fixture/key/Enter'].includes(url.pathname)) {
          const key=url.pathname.split('/').pop();
          const keyCode=key==='Enter'?13:9;
          for (const type of ['rawKeyDown','keyUp']) {
            await chromeCommand(profile,origin+'/check','Input.dispatchKeyEvent',{
              type,key,code:key,windowsVirtualKeyCode:keyCode,nativeVirtualKeyCode:keyCode
            });
          }
          return send('text/plain','ok');
        }
        if (url.pathname === '/fixture/performance') return send('application/json', JSON.stringify(apiTraffic));
        if (/^\/(?:rest|auth)\/v1\/|^\/api\//.test(url.pathname)) {
          apiTraffic.paths.push(url.pathname);
          apiTraffic.pending++;
          res.once('close', () => apiTraffic.pending--);
          await new Promise(resolve => setTimeout(resolve, 100));
          if (req.headers.authorization==='Bearer fixture-expired')
            return send('application/json',JSON.stringify({message:'Expired fixture token'}),401);
          if (url.pathname==='/auth/v1/token' && url.searchParams.get('grant_type')==='refresh_token') {
            const chunks=[];
            for await(const chunk of req) chunks.push(chunk);
            if (JSON.parse(Buffer.concat(chunks).toString()).refresh_token!=='fixture-refresh')
              return send('application/json','{}',400);
            return send('application/json',JSON.stringify({user:{id:'fixture-staff',email:'staff@example.invalid'},
              access_token:'fixture-access',refresh_token:'fixture-refresh',expires_at:Math.floor(Date.now()/1000)+3600}));
          }
        }
      }
      if (url.pathname === '/check') {
        if (performanceRun) {
          const harness = '('+checkSitePerformance.toString()+')('+baseline+').then(message => ({message}), error => ({error:error.stack || error.message})).then(report => fetch("/result",{method:"POST",body:JSON.stringify(report)}))';
          return send('text/html', '<!doctype html><meta charset="utf-8"><iframe title="Mushavo performance fixture" style="width:1280px;height:850px"></iframe><script>'+harness+'</script>');
        }
        const harness = 'const checkCustomerScreens='+checkCustomerScreens.toString()+
          ';const checkBillSchedule='+checkBillSchedule.toString()+
          ';const checkPaymentEdits='+checkPaymentEdits.toString()+
          ';const checkReminderJourney='+checkReminderJourney.toString()+
          ';const checkStaffRecordDetails='+checkStaffRecordDetails.toString()+';const recordIds='+JSON.stringify(recordIds)+
          ';const checkStaffMethods='+checkStaffMethods.toString()+
          ';const checkStaffNotifications='+checkStaffNotifications.toString()+
          ';const checkStaffSearch='+checkStaffSearch.toString()+
          ';const checkStaffFinance='+checkStaffFinance.toString()+
          ';const checkTextLayout='+checkTextLayout.toString()+';const specimens='+JSON.stringify(specimens)+
          ';const checkPublicPlans='+checkPublicPlans.toString()+';const publishedPlans='+JSON.stringify(publishedPlans)+
          ';const livePlans='+JSON.stringify(livePlans)+';('+
          exerciseConsole.toString()+')().then(message => ({message}), error => ({error:error.stack || error.message})).then(report => fetch("/result",{method:"POST",body:JSON.stringify(report)}))';
        return send('text/html', '<!doctype html><meta charset="utf-8"><style>body{margin:0}iframe{display:block;border:0;height:850px}</style><iframe></iframe><script>'+harness+'</script>');
      }
      if (process.env.STAFF_PREVIEW_DIR && req.method==='POST' && url.pathname.startsWith('/fixture/capture/') && Object.hasOwn(previewSizes,url.pathname.slice('/fixture/capture/'.length))) {
        try { await captureLayout(profile,origin,url.pathname.split('/').pop()); return send('text/plain','ok'); }
        catch (error) { console.error(error.message); return send('text/plain','Preview failed',500); }
      }
      if (url.pathname === '/result' && req.method === 'POST') {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const report = JSON.parse(Buffer.concat(chunks).toString());
        send('text/plain','ok');
        if (report.error) rejectResult(new Error(report.error)); else resolveResult(report.message);
        return;
      }
      if (url.pathname==='/fixture/unauthorized-requests') return send('application/json',JSON.stringify(forbiddenRequests));
      if (url.pathname==='/fixture/grant-counts') return send('application/json',JSON.stringify({writes:grantWrites}));
      if (invitationFixture && req.method==='POST' && url.pathname.startsWith('/auth/v1/')) {
        if (url.pathname==='/auth/v1/otp' && invitationStep==='pending') {
          invitationStep='requested';
          return send('application/json','{}');
        }
        if (url.pathname==='/auth/v1/token' && invitationStep==='requested' && url.searchParams.get('grant_type')==='pkce') {
          invitationStep='exchanged';
          return send('application/json',JSON.stringify({user:{id:personal.owner_id,email:'owner@example.invalid',
            user_metadata:{full_name:'Jamie Mokoena'}},access_token:'currency-customer',refresh_token:'fixture-refresh'}));
        }
        return send('application/json','{}',400);
      }
      if (reminderFixture && url.pathname==='/fixture/reminder-inbox') return send('application/json',JSON.stringify(await reminder.inbox()));
      if (url.pathname==='/fixture/signup-currencies') return send('application/json',JSON.stringify(signupCurrencies||{}));
      if (url.pathname === '/config.js') return send('text/javascript','window.MUSHAVO_CONFIG='+JSON.stringify({url:origin,key:'local-test'})+';');
      if (url.pathname==='/auth/v1/settings') return send('application/json',JSON.stringify({mailer_autoconfirm:false}));
      if (reminderFixture && url.pathname==='/auth/v1/token' && url.searchParams.get('grant_type')==='password' && req.method==='POST') {
        const chunks=[];
        for await(const chunk of req)chunks.push(chunk);
        const {email,password}=JSON.parse(Buffer.concat(chunks).toString());
        if(email!=='owner@example.invalid' || password!=='fictional-reminder-password')return send('application/json','{}',400);
        return send('application/json',JSON.stringify({user:{id:personal.owner_id,email},access_token:'currency-customer',refresh_token:'fixture-refresh'}));
      }
      if (reminderFixture && url.pathname==='/auth/v1/logout' && req.method==='POST') return send('application/json','{}');
      if (url.pathname==='/auth/v1/signup' && req.method==='POST') {
        const chunks=[];
        for await (const chunk of req) chunks.push(chunk);
        const {data}=JSON.parse(Buffer.concat(chunks).toString());
        signupCurrencies={currency:data.currency,currencies:data.currencies};
        return send('application/json',JSON.stringify({user:{id:'signup-fixture'}}));
      }
      if (url.pathname==='/rest/v1/rpc/policy_acceptance_status') {
        const versions=require('../dist/policy-content.js').versions;
        // This test uses the staff token for two fictional users. The
        // dual-role owner keeps the same identity when either grant changes.
        const dualOwner=req.headers.authorization==='Bearer fixture-access' &&
          /(?:^|;\s*)staff_fixture_subject=currency-owner(?:;|$)/.test(req.headers.cookie||'');
        const owner=req.headers.authorization==='Bearer currency-customer'||dualOwner ? personal.owner_id : 'fixture-staff';
        return send('application/json',JSON.stringify({user_id:owner,terms_version:versions.terms,
          privacy_version:versions.privacy,accepted_at:'2026-12-24T09:00:00Z'}));
      }
      const fixtureRole=/staff_fixture_role=(Finance|Support|Revoked)/.exec(req.headers.cookie||'')?.[1];
      const role=fixtureRole==='Revoked'?null:fixtureRole || 'Super Admin';
      const dual=req.headers.authorization==='Bearer fixture-access' && /workspace_access=1/.test(req.headers.cookie || '');
      if(dual && /staff_verification=1/.test(req.headers.cookie || '')) {
        if(url.pathname==='/rest/v1/rpc/app_access')return send('application/json',JSON.stringify({customer:true,staff_role:null,staff_mfa_required:true}));
        if(url.pathname==='/auth/v1/user')return send('application/json',JSON.stringify({factors:[{id:'fixture-factor',status:'verified',factor_type:'totp'}]}));
        if(url.pathname.startsWith('/rest/v1/rpc/staff_')) {
          if(url.pathname!=='/rest/v1/rpc/staff_navigation')forbiddenRequests.push('unverified '+url.pathname);
          return send('application/json',JSON.stringify({details:'staff_mfa_required'}),403);
        }
      }
      if (req.headers.authorization==='Bearer currency-customer' || dual && !url.pathname.startsWith('/rest/v1/rpc/staff_')) {
        if (url.pathname==='/rest/v1/rpc/app_access') return send('application/json',JSON.stringify({customer:true,staff_role:dual?role:null}));
        if (url.pathname.startsWith('/rest/v1/rpc/')) {
          const chunks=[];
          for await(const chunk of req) chunks.push(chunk);
          const params=JSON.parse(Buffer.concat(chunks).toString() || '{}');
          const selected=[personal,family,ownedFamily,business,reminder.workspace].find(w=>w.id===(params.p_workspace || params.w)) || personal;
          const owner=selected.owner_id===personal.owner_id;
          const role=owner?'Owner':hideFamily && selected.id===family.id?null:familyHistory && selected.id===family.id?'Viewer':'Member';
          const replies={
            cashbook_access:{allowed:true,reason:'family',days_left:30,server_time:new Date().toISOString(),expires_at:null},
            reports_access:{allowed:true,reason:'trial',days_left:30,server_time:new Date().toISOString(),expires_at:personal.reports_trial_ends_at},
            cashbook_payments:{paid:[{id:'rent-paid',bill_id:'rent',name:'Apartment rent',category:'Housing',currency:'USD',
              amount:'50.00',due_date:'2026-11-01',paid_date:'2026-11-01',method:'EFT',payer_name:'Owner',can_link:true,revision:0}],unpaid:[]},
            reminder_zone_offsets:[{zone:'UTC',minutes:0},{zone:'Africa/Johannesburg',minutes:120}],
            reminder_sender_available:true,reminder_time_zones:['UTC','Africa/Johannesburg'],
            reminder_prompt:{show:false,status:'enabled',server_time:new Date().toISOString(),remind_at:null},
            reminder_status:{active:true,status:'disabled',timezone:null,local_time:null,retry_seconds:0},
            record_workspace_visit:null,member_role:role,business_notice_count:0,
            business_access_notices:{items:[],unread:0,invite_push:false},
            business_notifications:{items:[],unread:0,reviewers:[],preferences:{mode:'primary',primary:null,bills:null,
              email:true,push:false,decisions:true,digest:true}},
            closure_centre:{account:{blockers:[]},requests:[],workspaces:[
              {id:family.id,name:family.name,kind:'Family',signature:'fictional-workspace',owned:false,leave_blockers:[]}]},
            free_payment_states:installmentFixture && selected.id===personal.id?[{id:'free-locked',active:false}]:[],
            command_roster:familyHistory && selected.id===family.id?[assignedMember]:[],roster:[],family_notifications:[],family_cleanup_paths:[],
            family_hub:{owned:1,limit:1,subscribed:true,editable:selected.id===ownedFamily.id,owner:selected.id===ownedFamily.id,
              people:selected.kind==='Family'?[{id:selected.owner_id,name:'Jamie Mokoena',role:'Owner',status:'Active',assigned:1},
                {id:'m2',name:'Alex Mokoena',role:'Member',status:'Active',assigned:0}]:[],invitations:[],active:2,pending:1,paid:4,available:1,payments:1,started:'2026-11-01',paid_through:selected.paid_through},
            billing_summary:{status:'Active',plan:selected.plan,owner,role,active:2,pending:1,seats:4,used:3,
              active_items:0,history:[],catalog:[{plan:'Free',item_limit:5}],paid_through:selected.paid_through},
            business_book:{bills:[],payments:[],requests:[],income:[{id:'design-income',title:'Design services',currency:'USD',amount:'125.00',
              value_date:'2026-11-16',party:'Example customer',source:'Bank transfer'}],budgets:[],setup:null}
          };
          const method=url.pathname.split('/').pop();
          if(method==='save_company_settings'){
            const values=params.p_values;
            if(selected!==business||params.p_expected?.name!==business.name||business.business_preferences||
              Object.keys(values).sort().join()!=='categories,currency,enabled,period_start,tags'||values.currency!=='USD'||
              values.period_start!=='25'||values.tags!=='Project West'||values.categories!=='Studio supplies'||values.enabled!=='ZAR')
              return send('application/json','{"message":"Unexpected company change"}',400);
            business.additional_currencies=values.enabled.split(',');
            business.business_preferences={categories:values.categories,tags:values.tags,period_start:values.period_start};
            return send('application/json','null');
          }
          if (invitationFixture) {
            if (method==='verify_invitation_mailbox' && invitationStep==='exchanged') {
              invitationStep='verified';
              return send('application/json','true');
            }
            const proven=['verified','accepted'].includes(invitationStep);
            replies.invitation_mailbox_verified=proven;
            replies.family_hub.mailbox_verified=proven;
            replies.family_notifications=invitationStep==='accepted'?[]:!proven?[{verification_required:true}]:[
              {id:'pending-family',workspace_id:family.id,workspace_name:family.name,incoming:true,status:'Pending',
                role:'Adult',created_at:'2026-11-03',can_accept:true}];
            if (method==='accept_invite' && invitationStep==='verified' && params.p_id==='pending-family') {
              invitationStep='accepted';
              return send('application/json','null');
            }
          }
          if (['personal_payment_edit_info','edit_personal_payment','save_dashboard_schedule'].includes(method))
            return edits.reply(method,params,editing && req.method==='POST',send);
          if (reminderFixture && method==='reminder_status') {
            const [p]=reminder.rows('reminder_preferences');
            return send('application/json',JSON.stringify(reminderAccess && params.p_workspace===reminder.workspace.id?
              {...p,active:true,status:!p?'disabled':p.enabled?'enabled':'pending',retry_seconds:p&&!p.enabled?120:0}:null));
          }
          if (reminderFixture && method==='reminder_settings') return send('application/json',JSON.stringify(reminder.settings(params)));
          if (installmentFixture && method==='record_payment') {
            installmentRows.payments.push({id:params.p_id,bill_id:params.p_bill,due_date:params.p_due,
              paid_date:params.p_date,decimal_value:params.p_amount,method:params.p_method});
            return send('application/json','null');
          }
          if(Object.hasOwn(replies,method)) return send('application/json',JSON.stringify(replies[method]));
        }
        if (url.pathname==='/rest/v1/workspaces') {
          if (req.method==='PATCH') {
            const query=url.searchParams;
            if (query.get('owner_id')!=='eq.'+personal.owner_id || query.get('kind')!=='eq.Personal' || (query.has('id') && query.get('id')!=='eq.'+personal.id)) {
              return send('application/json','[]');
            }
            const chunks=[];
            for await (const chunk of req) chunks.push(chunk);
            const body=JSON.parse(Buffer.concat(chunks).toString());
            if (!Array.isArray(body.additional_currencies) || body.additional_currencies.includes(body.currency)) {
              return send('application/json',JSON.stringify({message:'Invalid budgeting currencies'}),400);
            }
            personal.currency=body.currency;
            personal.additional_currencies=body.additional_currencies;
          }
          const accounts = req.method === 'PATCH' || /personal_only=1/.test(req.headers.cookie || '') ? [personal] : [personal,family,ownedFamily,business];
          if(reminderAccess)accounts.push(reminder.workspace);
          return send('application/json', JSON.stringify(hideFamily?accounts.filter(w=>w.id!==family.id):accounts));
        }
        if (url.pathname==='/api/exchange-rates') {
          const requested=url.searchParams.get('currencies')?.split(',') || [];
          const allRates={USD:'1',EUR:'0.8',JPY:'100',ZAR:'20'};
          const rates=Object.fromEntries(Object.entries(allRates).filter(([code])=>requested.includes(code)));
          return send('application/json',JSON.stringify({base:'USD',as_of:new Date(Date.now()-60000).toISOString(),rates}));
        }
        if (url.pathname.startsWith('/rest/v1/') && req.method==='GET') {
          const scope=url.searchParams.get('workspace_id') || url.searchParams.get('bills.workspace_id');
          const table=url.pathname.split('/').pop();
          let rows=scope && scope!=='eq.'+personal.id ? [] : (customerRecords[table]||[]);
          if (editing && scope==='eq.'+personal.id && edits.rows[table]) rows=edits.rows[table];
          if (installmentFixture && scope==='eq.'+personal.id && installmentRows[table]) rows=installmentRows[table];
          if(reminderAccess && scope==='eq.'+reminder.workspace.id)rows=reminder.rows(table);
          if (familyHistory && !leftFamily && scope==='eq.'+family.id) rows=familyHistoryRows[table] || [];
          if (ticketClosed && table==='tickets' && url.searchParams.get('id')==='eq.'+familyTicket.id)
            rows=rows.map(row=>({...row,status:'Closed'}));
          if (familyHistory && !leftFamily && table==='ticket_messages' && url.searchParams.get('ticket_id')==='eq.'+familyTicket.id)
            rows=[{id:'reminder-reply',body:'The reminder is shared with this household.',created_at:'2026-11-28T12:00:00Z'}];
          if (textLayout && table==='accounts') rows=rows.map(row=>row.id==='ledger-savings'
            ? {...row,name:specimens.account,decimal_value:specimens.amount} : row);
          return sendStaffRows(req,res,url,rows);
        }
      }
      const staffRowsFixture=/staff_details_fixture=1/.test(req.headers.cookie||'')?staffRecordLists(single):textLayout?longTextRows:/analytics_fixture=mixed/.test(req.headers.cookie||'')?mixed:single;
      const staffRpc=url.pathname.split('/').pop();
      if (['staff_grant_options','staff_grant_preview','staff_grant_apply','staff_subscription_activity'].includes(staffRpc) && req.method==='POST') {
        if (role!=='Super Admin'||req.headers.authorization!=='Bearer fixture-access') {
          forbiddenRequests.push(role+' /'+staffRpc);
          return send('application/json','{}',403);
        }
        const chunks=[];
        for await (const chunk of req) chunks.push(chunk);
        const args=JSON.parse(Buffer.concat(chunks).toString());
        const reply=payload=>send('application/json',JSON.stringify(payload));
        const owner='24000001-0000-4000-8000-000000000001', email='owner@example.invalid';
        const workspace='24000003-0000-4000-8000-000000000003', kind='Family', name='Home';
        const before={plan:kind,paid_through:'2030-01-01T00:00:00Z',seats:3,currency:'USD'};
        const row={...before,kind,name,eligible:true,blocked_reason:null};
        if(staffRpc==='staff_subscription_activity') {
          assert.equal(grantWrites,1);
          const {p_query:query,p_offset:offset}=args;
          assert.deepEqual(args,{p_query:query,p_offset:offset});
          assert.ok(query===''?[0,20].includes(offset):[email,'no such owner'].includes(query) && offset===0);
          const grant={id:'grant:1',kind:'grant',occurred_at:'2029-01-03T14:00:00Z',
            owner_id:owner,owner_email:email,workspace_id:workspace,workspace_name:name,
            operator_id:'24000008-0000-4000-8000-000000000008',operator_email:'<em>reviewer</em>@example.invalid',
            before,after:grantPreview.after,reason:grantPreview.reason,invoice_id:null,receipt:null};
          const approvals=Array.from({length:20},(_,i)=>({
            id:'invoice:'+i,kind:'approval',operator_id:null,operator_email:null,before:null,
            after:{plan:'Personal',seats:1},owner_email:'earlier@example.invalid',
            workspace_name:'Earlier budget',invoice_id:'invoice-'+i,receipt:'receipt-'+i
          }));
          const rows=[grant,...approvals].filter(item=>item.owner_email.includes(query));
          return reply({role,offset,total:rows.length,rows:rows.slice(offset,offset+20)});
        }
        if(staffRpc==='staff_grant_options') {
          assert.deepEqual(args,{p_email:email});
          return reply({owner,email,can_create:true,workspaces:[
            {...row,id:'24000002-0000-4000-8000-000000000002',seats:2},
            {...row,id:workspace},
            {...row,id:'24000004-0000-4000-8000-000000000004',name:'Other',eligible:false,blocked_reason:'Suspended'},
            {...row,id:'24000005-0000-4000-8000-000000000005',name:'My budget',kind:'Personal',plan:'Personal',seats:1}
          ]});
        }
        if(staffRpc==='staff_grant_preview') {
          const reason='Approved household extension <em>verified</em>',until='2031-12-31';
          assert.deepEqual(args,{p_email:email,p_owner:owner,p_kind:kind,p_workspace:workspace,p_create:false,
            p_name:name,p_reason:reason,p_until:until,p_seats:6});
          grantPreview={request:'24000006-0000-4000-8000-000000000006',owner,email,workspace,kind,name,reason,
            before,after:{...before,paid_through:'2032-01-01T00:00:00Z',seats:6},create:false,until,
            expires_at:new Date(Date.now()+600000).toISOString()};
          return reply(grantPreview);
        }
        ++grantWrites;
        assert.deepEqual(args,{p_request:grantPreview.request});
        return reply({...grantPreview,applied_at:new Date().toISOString()});
      }
      if (['android_push_centre','preview_android_announcement','post_android_announcement','cancel_android_announcement'].includes(staffRpc) && req.method==='POST') {
        if (role!=='Super Admin'||req.headers.authorization!=='Bearer fixture-access') {
          forbiddenRequests.push(role+' /'+staffRpc);
          return send('application/json','{}',403);
        }
        const chunks=[];
        for await (const chunk of req) chunks.push(chunk);
        const args=JSON.parse(Buffer.concat(chunks).toString());
        const reply=payload=>send('application/json',JSON.stringify(payload));
        if (staffRpc==='android_push_centre') return reply({devices:3,ready:true,history:announcements});
        if (staffRpc==='preview_android_announcement')
          return reply(args.p_audience==='individual'?{devices:0,users:0}:{devices:3,users:2});
        const id=args.p_id;
        if (staffRpc==='post_android_announcement') {
          if (!id || args.p_email!==null || (args.p_when?args.p_audience!=='Family':args.p_audience!=='staff'))
            return send('application/json','{}',400);
          announcements.unshift({id,audience:args.p_audience,title:args.p_title,body:args.p_body,created_at:new Date().toISOString(),
            scheduled_at:args.p_when,status:args.p_when?'scheduled':'queued',pending:3});
        } else {
          announcements.find(x=>x.id===id).status='cancelled';
        }
        return reply({id});
      }
      if (staffRpc==='android_release_settings' && req.method==='POST') {
        if (role!=='Super Admin') {
          forbiddenRequests.push(role+' /'+staffRpc);
          return send('application/json','{}',403);
        }
        return send('application/json',JSON.stringify({revision:0,version:'',mode:'off',message:'',url:''}));
      }
      if (['staff_notifications','read_staff_notifications','save_staff_notification_preferences','staff_alert_detail'].includes(staffRpc) && req.method==='POST')
        return notifications(staffRpc,req,role,send);
      if (staffRpc==='close_payment_request' && req.method==='POST') {
        if (!['Finance','Super Admin'].includes(role)) {
          forbiddenRequests.push(role+' /'+staffRpc);
          return send('application/json','{}',403);
        }
        const chunks=[];
        for await (const chunk of req) chunks.push(chunk);
        const {p_id}=JSON.parse(Buffer.concat(chunks).toString());
        if (/staff_search_fixture=1/.test(req.headers.cookie || ''))
          return send('application/json','null',search.answer(p_id)?200:400);
        if (p_id!==paymentRequests[0]?.id) return send('application/json','{}',400);
        paymentRequests.shift();
        return send('application/json','null');
      }
      if (['staff_payment_methods','save_payment_method'].includes(staffRpc) && req.method==='POST') {
        if (role!=='Super Admin') {
          forbiddenRequests.push(role+' /'+staffRpc);
          return send('application/json','{}',403);
        }
        return methods.request(staffRpc,req,send);
      }
      if (['staff_invoice_detail','staff_directory_detail','staff_price_detail'].includes(staffRpc) && req.method==='POST') {
        const chunks=[];
        for await (const chunk of req) chunks.push(chunk);
        const params=JSON.parse(Buffer.concat(chunks).toString());
        if (staffRpc==='staff_invoice_detail' && !['Finance','Super Admin'].includes(role))
          return send('application/json',JSON.stringify({message:'Finance or Super Admin access required'}),403);
        const payload=staffRecordReply(staffRpc,params,role);
        return payload?send('application/json',JSON.stringify(payload)):
          send('application/json',JSON.stringify({message:'Invoice unavailable'}),404);
      }
      if (staffRpc==='staff_finance_report' && req.method==='POST') {
        const chunks=[];
        for await(const chunk of req)chunks.push(chunk);
        const request=JSON.parse(Buffer.concat(chunks).toString());
        if(req.headers.authorization!=='Bearer fixture-access' || !['Super Admin','Finance'].includes(role) ||
           request.p_detail && role!=='Super Admin') {
          forbiddenRequests.push(role+' /'+staffRpc);
          return send('application/json','{}',403);
        }
        return send('application/json',JSON.stringify(finance.report(role,request)));
      }
      if (url.pathname === '/rest/v1/rpc/staff_navigation' && req.method==='POST') {
        const chunks=[];
        for await (const chunk of req)chunks.push(chunk);
        const request=JSON.parse(Buffer.concat(chunks).toString());
        const reporting=/finance_fixture=1/.test(req.headers.cookie||'');
        const rows=reporting?{...staffRowsFixture,invoices:finance.invoices}:staffRowsFixture;
        const searching=/staff_search_fixture=1/.test(req.headers.cookie||'');
        // Keep the previous Plans endpoint available to the comparison build.
        if (['Plans','Payment Methods'].includes(request.p_tab) && (!baseline || Object.hasOwn(request,'p_country'))) {
          const {p_country:country,p_tab:tab,p_offset:offset}=request;
          if(req.headers.authorization!=='Bearer fixture-access' ||
              Object.keys(request).sort().join()!=='p_country,p_offset,p_tab' ||
              !Number.isInteger(offset) || offset<0 || (tab==='Plans' ? country!==null : offset!==0))
            return send('application/json',JSON.stringify({message:'Invalid staff navigation arguments'}),400);
          const access={role,customer:dual};
          if(role!=='Super Admin') return send('application/json',JSON.stringify(access));
          if(tab==='Payment Methods') {
            const list=methods.list(country);
            if(!list) return send('application/json','{}',400);
            const summaries=list.map(({country,key,label,enabled})=>({country,key,label,enabled}));
            return send('application/json',JSON.stringify({...access,country,methods:summaries}));
          }
          const page=staffNavigation(rows,role,tab,offset);
          const plans=rows.billing_catalog.map(row=>({...row,
            priced:rows.prices.some(price=>price.plan===row.plan && price.active)}));
          return send('application/json',JSON.stringify({...page,...access,plans}));
        }
        const response=searching?search.page(request,role,req.headers.authorization):
          staffNavigation(rows,role,request.p_tab,request.p_offset || 0);
        response.customer=dual;
        if (request.p_finance && !request.p_offset && (request.p_tab==='Finance' && ['Super Admin','Finance'].includes(role)
            || request.p_tab==='Analytics' && role==='Super Admin'))
          response.finance=finance.report(role,{p_detail:request.p_tab==='Analytics'},reporting);
        if (!searching && request.p_tab==='Finance' && !request.p_offset && ['Super Admin','Finance'].includes(role))
          Object.assign(response,{payment_requests:paymentRequests,payment_request_count:paymentRequests.length});
        return send('application/json',JSON.stringify(response));
      }
      if (url.pathname === '/rest/v1/rpc/app_access') {
        return send('application/json', JSON.stringify({customer:false,staff_role:role}));
      }
      const publicComparison = url.pathname==='/rest/v1/rpc/public_plan_comparison';
      if (publicComparison || url.pathname==='/rest/v1/prices' && /pricing_fixture=on/.test(req.headers.cookie || '')) {
        if (publicComparison && (!['Bearer local-test',undefined].includes(req.headers.authorization) || req.method!=='POST'))
          return send('application/json',JSON.stringify({message:'Expected a public catalogue request'}),403);
        if (publicComparison && /pricing_fixture=error/.test(req.headers.cookie || ''))
          return send('application/json',JSON.stringify({message:'Catalogue temporarily unavailable'}),503);
        const businessOnly=/pricing_fixture=business/.test(req.headers.cookie || '');
        const plans=businessOnly?livePlans.map(row=>({...row,available:row.plan==='Business'})):livePlans;
        const prices=businessOnly || /pricing_fixture=on/.test(req.headers.cookie || '')?[
          {plan:'Family',cycle:'Monthly',currency:'KWD',amount:9.995,decimal_value:'9.995',id:'dinar',included_seats:4},
          {plan:'Personal',cycle:'Monthly',currency:'USD',amount:textLayout?Number(specimens.amount):5,decimal_value:textLayout?specimens.amount:'5.00',id:'dollar'},
          {plan:'Family',cycle:'Annual',currency:'JPY',amount:500,decimal_value:'500',id:'yen',included_seats:8},
          {plan:'Business',cycle:'Monthly',currency:'USD',amount:60,decimal_value:'60',id:'legacy-business-monthly'},
          {plan:'Business',cycle:'Annual',currency:'GBP',amount:500,decimal_value:'500',id:'business'},
          {plan:'Business',cycle:'Annual',currency:'USD',amount:600,decimal_value:'600',id:'business-usd'}
        ]:[];
        return send('application/json',JSON.stringify(publicComparison?{plans,prices}:prices));
      }
      if (url.pathname.startsWith('/rest/v1/')) {
        const resource=url.pathname.split('/').pop();
        const forbidden = role==='Finance' ? ['tickets','enquiries','platform_directory','customer_access_directory']
          : role==='Support' ? ['invoices','platform_directory','customer_access_directory'] : [];
        if(forbidden.includes(resource) || resource==='billing_catalog' && role!=='Super Admin') {
          forbiddenRequests.push(role+' /'+resource);
          return send('application/json',JSON.stringify({message:'Role does not have access to this resource'}),403);
        }
        if (resource==='tickets' && req.method==='GET' && /staff_search_fixture=1/.test(req.headers.cookie || '')) {
          const page=search.page({p_tab:'Support',p_offset:0},role,req.headers.authorization);
          return sendStaffRows(req,res,url,page.rows.filter(row=>url.searchParams.get('id')==='eq.'+row.id));
        }
        const rows=staffRowsFixture[resource];
        if(rows)return sendStaffRows(req,res,url,rows);
      }
      if (url.pathname.startsWith('/rest/v1/')) return send('application/json','[]');
      if (url.pathname === '/sw.js') return send('text/plain','',404);
      const relative = ['/admin','/workspace','/contact'].includes(url.pathname) ? url.pathname.slice(1)+'/index.html' : url.pathname.slice(1) + (url.pathname.endsWith('/')?'index.html':'');
      const file = path.resolve(dist, relative);
      if (!file.startsWith(dist + path.sep)) return send('text/plain','',404);
      let contents=await readFile(file);
      if (file.endsWith('.html')) contents=contents.toString().replace(/<link rel="preconnect"[^>]*>/g,'');
      return send(types[path.extname(file)] || 'application/octet-stream', contents);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise((resolve, reject) => { server.once('error',reject); server.listen(0,'127.0.0.1',resolve); });
  origin = 'http://127.0.0.1:' + server.address().port;
  const child = spawn(chrome, ['--headless=new','--no-sandbox','--disable-dev-shm-usage','--disable-gpu','--disable-background-networking',
    '--no-first-run','--no-default-browser-check','--window-size=2048,1024','--user-data-dir='+profile,
    ...(process.env.STAFF_PREVIEW_DIR || performanceRun?['--remote-debugging-port=0']:[]),
    process.env.STAFF_PREVIEW_DIR && !performanceRun?origin+'/check?previews':origin+'/check'], {stdio:'ignore'});
  child.once('error', rejectResult);
  const ended = new Promise(resolve => child.once('close', resolve));
  child.once('exit', code => rejectResult(new Error('Chrome exited before the staff layout checks completed ('+code+').')));
  const timer = setTimeout(() => rejectResult(new Error('Timed out waiting for the site layout checks.')),90000);
  try {
    if(performanceRun) console.log(baseline ? 'BASELINE' : 'CANDIDATE');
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

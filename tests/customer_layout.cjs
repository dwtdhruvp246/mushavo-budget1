'use strict';

// Runs in the loopback Chrome fixture alongside the staff and currency checks.
module.exports = async function checkCustomerScreens({frame,doc,q,expect,visible,fits,resize,until,preview}) {
  const customerWidths = [320, 390, 768, 1180, 1181, 1440, 1920];
  async function open(url,selector) {
    const previous=doc();
    frame.src=url;
    await until(()=>doc()!==previous && q(selector),'Could not open '+url);
  }
  function checkBorder(element,label) {
    expect(element,label+' is missing');
    const css=frame.contentWindow.getComputedStyle(element);
    expect(css.borderTopStyle==='solid' && parseFloat(css.borderTopWidth)>=1 &&
      css.borderTopColor!=='transparent' && css.borderTopColor!=='rgba(0, 0, 0, 0)',label+' needs a visible border');
  }
  function checkFit(label,width) {
    if (fits(width)) return;
    const overflowing=[...doc().body.querySelectorAll('*')].find(el=>visible(el) && el.getBoundingClientRect().right>width+1);
    throw new Error(label+' overflows at '+width+'px near '+(overflowing?.className || overflowing?.tagName || 'page'));
  }
  function change(select,value) {
    select.value=value;
    select.dispatchEvent(new frame.contentWindow.Event('change',{bubbles:true}));
  }
  function profileIncludes(text) {
    return q('.workspace-profile')?.textContent.includes(text);
  }
  function menuOpen() {
    return q('[data-workspace-menu]').getAttribute('aria-expanded')==='true';
  }
  function chooseMonth() {
    change(q('[data-month]'),'2026-11');
  }

  for (const [url,panel] of [
    ['/', '.demo-receipt'], ['/about/', '.history-card'], ['/pricing/', '.plan-card'], ['/contact/', '.contact-form-card'],
    ['/app.html', '.auth .panel'], ['/signup.html', '.auth .panel'], ['/forgot-password/', '.auth .panel']
  ]) {
    await open(url,panel);
    for (const width of [320,768,1440]) {
      await resize(width);
      checkBorder(q(panel),url+' content');
      checkFit(url,width);
    }
    if(url==='/') await preview('public-home-desktop',1536,924);
  }

  localStorage.setItem('mb.session',JSON.stringify({
    user:{id:'currency-owner',email:'owner@example.invalid',user_metadata:{full_name:'Jamie Mokoena'}},
    access_token:'currency-customer',refresh_token:'fixture-refresh'
  }));
  await open('/workspace?tab=Dashboard','#command-center');
  chooseMonth();
  await until(()=>q('.cc-metric') && q('.cc-item'),'November bills and estimates did not render');
  for (const width of customerWidths) {
    await resize(width);
    const menu=q('[data-workspace-menu]'), nav=q('#workspace-navigation');
    const mobile=width<=1180;
    expect(visible(menu)===mobile && visible(nav)!==mobile,'Wrong initial workspace navigation at '+width);
    if (mobile) {
      menu.focus();
      menu.click();
      expect(menuOpen() && visible(nav),'Customer menu did not open at '+width);
      expect(menu.getAttribute('aria-controls')===nav.id,'Menu references the wrong panel');
    }
    expect(profileIncludes('Jamie Mokoena') && profileIncludes('Personal') && profileIncludes('Free'),
      'Workspace profile lost the signed-in name or selected account');
    const support=nav.querySelector('a[href$="Support"]');
    const profile=q('.workspace-profile').getBoundingClientRect();
    expect(support && profile.top>=support.getBoundingClientRect().bottom-1,'Profile should sit below Support');
    expect(nav.querySelector('[aria-current=page]')?.textContent.trim()==='Dashboard','Dashboard is missing its current-page indicator');
    checkFit('Expanded workspace navigation',width);
    if (mobile) {
      nav.querySelector('a').focus();
      doc().activeElement.dispatchEvent(new frame.contentWindow.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
      expect(!menuOpen() && !visible(nav) && doc().activeElement===menu,'Escape should close the menu and return focus');
    } else {
      expect(q('.workspace-sidebar').getBoundingClientRect().right<=q('#workspace-content').getBoundingClientRect().left+1,
        'Desktop sidebar overlaps workspace content at '+width);
    }
    for (const selector of ['.workspace-sidebar','#command-center','.cc-panel']) {
      checkBorder(q(selector),selector+' at '+width);
    }
    const metrics=q('.cc-metrics')?.querySelectorAll('.cc-metric');
    expect(metrics?.length===4,'Missing monthly summary cards');
    for (const metric of metrics) checkBorder(metric,'Monthly summary card');
    const first=metrics[0].getBoundingClientRect(), third=metrics[2].getBoundingClientRect();
    expect(mobile ? third.top>=first.bottom : third.top===first.top,'Incorrect summary card columns at '+width);
    const panels=[...doc().querySelectorAll('.cc-panel')].map(p=>p.getBoundingClientRect());
    expect(mobile ? panels[1].top>=panels[0].bottom : panels[0].top===panels[1].top,'Incorrect dashboard panel layout at '+width);
    checkFit('Dashboard',width);
  }

  await preview('customer-dashboard-desktop',1536,924);
  await resize(390);
  await preview('customer-dashboard-mobile',390,900);
  q('[data-workspace-menu]').click();
  await preview('customer-menu-mobile',390,900);
  q('#workspace-navigation a[href$=Reports]').click();
  await until(()=>q('#workspace-content h1')?.textContent.trim()==='Reports' && q('.month-bills'),'Menu did not navigate to Reports');
  expect(!menuOpen() && !visible(q('#workspace-navigation')),'The mobile menu should close after navigation');
  chooseMonth();
  await preview('customer-reports-desktop',1536,924);

  for (const [section,selector] of [['Payments','#bill-list'],['Cashbook','#cashbook-ledger'],['Family & Members','.family-hub'],
    ['Reports','.month-bills'],['Subscription','[data-billing-root]'],['Settings','form[data-form=account-currencies]'],['Support','form[data-form=ticket]']]) {
    await open('/workspace?workspace=currency-personal&tab='+encodeURIComponent(section),selector);
    for(const width of [320,768,1440]) {
      await resize(width);
      checkFit(section,width);
    }
  }

  await resize(390);
  q('[data-workspace-menu]').click();
  const previous=doc();
  change(q('[data-space]'),'design-business');
  const companyOverview=()=>q('#workspace-content h1')?.textContent==='Business overview';
  await until(()=>doc()===previous && companyOverview() && profileIncludes('Studio budget'),'Switching companies should preserve the document');
  expect(q('.biz-metrics')?.textContent.includes('125.00'),'Company income missing from overview');
  await preview('company-overview-desktop',1440,924);
  await preview('company-overview-mobile',390,900);
  expect(visible(q('.business-bottom')),'Business shortcuts should be visible on a phone');
  q('.business-bottom a[data-section="Activity & Transactions"]').click();
  await until(()=>q('#workspace-content h1')?.textContent==='Activity & Transactions','Mobile Activity shortcut failed');
  q('.business-bottom a[data-section=Overview]').click();
  await until(companyOverview,'Mobile Overview shortcut failed');
  q('.business-bottom [data-workspace-menu]').click();
  q('#workspace-navigation a[data-section="Subscription & Billing"]').click();
  await until(()=>q('[data-billing-root=design-business]'),'Company billing did not open in the selected business');
  for(const width of [320,900,1440]) {
    await resize(width);
    checkFit('Business billing',width);
  }
  q('#workspace-navigation a.rail-action').click();
  await until(()=>q('#command-center') && profileIncludes('Personal'),'Returning to Personal failed');
  q('#workspace-navigation a[data-section=Cashbook]').click();
  await until(()=>q('#cashbook-ledger'),'Cashbook did not open');
  change(q('[data-space]'),'design-family');
  await until(()=>q('#command-center') && profileIncludes('Mokoena household'),'Family Cashbook fallback failed');
  expect(!q('#workspace-navigation a[data-section=Cashbook]'),'Family lists a Personal-only Cashbook');
  frame.contentWindow.history.back();
  await until(()=>q('#cashbook-ledger') && profileIncludes('Personal'),'Back lost the Personal workspace or Cashbook');
  q('#workspace-navigation a[data-section=Subscription]').click();
  await until(()=>q('[data-billing-root=currency-personal]'),'Personal subscription did not open');
  change(q('[data-space]'),'design-family');
  await until(()=>q('[data-billing-root=design-family]'),'Shared Subscription tab was lost on switching to Family');
  expect(!q('[data-billing-history]'),'Invited member saw an owner history');
  change(q('[data-space]'),'owned-family');
  await until(()=>q('[data-billing-root=owned-family]') && q('[data-billing-history]'),'Family owner cannot see their own payment history');
  q('#workspace-navigation a[data-section="Family & Members"]').click();
  await until(()=>q('.fh-summary'),'Owner roster summary did not open');
  expect(q('.fh-summary').textContent.includes('3 of 4 places reserved') && q('.fh-metrics').textContent.includes('Available1'),
    'The pending family invitation was not counted as a reserved place');
  await preview('family-members-desktop',1440,924);
  await preview('family-members-mobile',390,900);
  await resize(1440);
  q('#workspace-navigation a[data-section=Subscription]').click();
  await until(()=>q('[data-billing-root=owned-family]'),'Owner plan did not open');
  await preview('family-subscription-desktop',1440,924);
  change(q('[data-space]'),'currency-personal');
  await until(()=>q('[data-billing-root=currency-personal]'),'Switch back lost the Personal plan');
  await resize(320);
};

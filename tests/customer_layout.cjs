'use strict';

// Runs in the loopback Chrome fixture alongside the staff and currency checks.
module.exports = async function checkCustomerScreens({frame,doc,q,expect,visible,fits,resize,until,preview}) {
  const customerWidths = [320, 390, 768, 900, 901, 1440, 1920];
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
  await open('/workspace?tab=Dashboard','.month-overview');
  chooseMonth();
  await until(()=>q('.exchange-totals') && q('.month-bills [data-detail]'),'November bills and estimates did not render');
  for (const width of customerWidths) {
    await resize(width);
    const menu=q('[data-workspace-menu]'), nav=q('#workspace-navigation');
    const mobile=width<=900;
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
    for (const selector of ['.workspace-sidebar','.month-overview','.month-bills','.exchange-panel']) {
      checkBorder(q(selector),selector+' at '+width);
    }
    const metrics=q('.month-metrics')?.querySelectorAll('.month-metric');
    expect(metrics?.length===3,'Missing monthly summary cards');
    for (const metric of metrics) checkBorder(metric,'Monthly summary card');
    checkFit('Dashboard',width);
  }

  await preview('customer-dashboard-desktop',1536,924);
  await resize(390);
  await preview('customer-dashboard-mobile',390,900);
  q('[data-workspace-menu]').click();
  await preview('customer-menu-mobile',390,900);
  q('#workspace-navigation a[href$=Reports]').click();
  await until(()=>q('#workspace-content h1')?.textContent.trim()==='Reports','Menu did not navigate to Reports');
  expect(!menuOpen() && !visible(q('#workspace-navigation')),'The mobile menu should close after navigation');
  chooseMonth();
  await preview('customer-reports-desktop',1536,924);

  for (const section of ['Payments','Cashbook','Family & Members','Reports','Subscription','Settings','Support']) {
    await open('/workspace?tab='+encodeURIComponent(section),'#workspace-content h1');
    expect(q('#workspace-content h1').textContent.trim()===section,'Incorrect heading for '+section);
    for(const width of [320,768,1440]) {
      await resize(width);
      checkFit(section,width);
    }
  }

  await resize(390);
  q('[data-workspace-menu]').click();
  const previous=doc();
  change(q('[data-space]'),'design-business');
  await until(()=>doc()!==previous && q('.month-overview') && profileIncludes('Business'),'Active account did not update after switching workspaces');
  q('[data-workspace-menu]').click();
  expect(profileIncludes('Jamie Mokoena') && profileIncludes('Studio budget') && visible(q('#workspace-navigation a[href$=Budgets]')),
    'Switching workspaces should preserve the person and show business navigation');
  for(const section of ['Budgets','Requests & Approvals','Team']) {
    await open('/workspace?tab='+encodeURIComponent(section),'#workspace-content h1');
    for(const width of [320,900,1440]) {
      await resize(width);
      checkFit(section,width);
    }
  }
  change(q('[data-space]'),'currency-personal');
  await until(()=>q('.month-overview') && profileIncludes('Personal'),'Switching back to Personal failed');
  await resize(320);
};

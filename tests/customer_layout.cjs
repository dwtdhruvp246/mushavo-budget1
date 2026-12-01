'use strict';

// Runs in the loopback Chrome fixture alongside the staff and currency checks.
module.exports = async function checkCustomerScreens({frame,doc,q,expect,visible,fits,resize,until,preview,checkBrand,checkMenuVersion}) {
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
  async function checkWorkspaceBrand(account) {
    const initialWidth=frame.contentWindow.innerWidth;
    for (const width of [320,1440]) {
      await resize(width);
      if (width===320) {
        await checkBrand('.workspace-topbar',account+' top bar');
        q('[data-workspace-menu]').click();
      }
      await checkBrand('.workspace-sidebar',account+' navigation');
      checkMenuVersion(q('#workspace-navigation'),account);
      checkFit(account+' navigation',width);
      if (width===320) q('.drawer-close').click();
    }
    await resize(initialWidth);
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
      await checkBrand('.workspace-topbar','Personal top bar');
      menu.focus();
      menu.click();
      expect(menuOpen() && visible(nav),'Customer menu did not open at '+width);
      expect(menu.getAttribute('aria-controls')===nav.id,'Menu references the wrong panel');
    }
    await checkBrand('.workspace-sidebar','Personal navigation');
    checkMenuVersion(nav,'Personal');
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
    const next=q('.cc-spotlight'), nextAction=next?.querySelector('[data-cc-record]');
    expect(visible(nextAction) && next.getBoundingClientRect().bottom<=q('.cc-controls').getBoundingClientRect().top+1,
      'Next bill and payment action should appear above filters at '+width);
    for(const selector of ['.cc-panel .cc-group','.cc-panel .cc-item']) {
      const css=frame.contentWindow.getComputedStyle(q(selector));
      expect(parseFloat(css.borderTopWidth)>=1 && parseFloat(css.borderInlineStartWidth)===0,
        'Bill groups and rows need a divider inside the main panel at '+width);
    }
    const metrics=q('.cc-metrics')?.querySelectorAll('.cc-metric');
    expect(metrics?.length===4,'Missing monthly summary cards');
    for (const metric of metrics) checkBorder(metric,'Monthly summary card');
    if (width<=390) {
      for (const card of [...metrics].slice(0,2)) {
        const value=card.querySelector('strong'), text=value.firstChild;
        const amount=/[0-9]+(?:,[0-9]{3})*\.[0-9]{2}/.exec(text.textContent);
        expect(amount,'Missing a formatted monetary total at '+width);
        const range=doc().createRange();
        range.setStart(text,amount.index);
        range.setEnd(text,amount.index+amount[0].length);
        const rects=range.getClientRects(), box=value.getBoundingClientRect();
        expect(rects.length===1 && rects[0].left>=box.left-1 && rects[0].right<=box.right+1,
          'Dashboard split or clipped '+amount[0]+' at '+width);
      }
      const picker=q('.cc-controls input[type=month]'), probe=picker.cloneNode();
      probe.removeAttribute('data-month');
      probe.style.cssText='position:fixed;visibility:hidden;width:max-content;max-width:none;min-width:0';
      picker.parentElement.append(probe);
      const intrinsic=probe.getBoundingClientRect().width;
      probe.remove();
      expect(picker.getBoundingClientRect().width>=intrinsic-1,'Native month and year cannot fit at '+width);
    }
    const first=metrics[0].getBoundingClientRect(), third=metrics[2].getBoundingClientRect();
    expect(mobile ? third.top>=first.bottom : third.top===first.top,'Incorrect summary card columns at '+width);
    const columns=q('.cc-columns'), panel=columns.querySelector('.cc-panel');
    expect(columns.children.length===1 && Math.abs(panel.getBoundingClientRect().width-columns.getBoundingClientRect().width)<2,
      'Personal bill schedule should use the full width at '+width);
    checkFit('Dashboard',width);
  }

  await preview('customer-dashboard-desktop',1536,924);
  await resize(390);
  const nextName=q('#cc-next-title').textContent;
  q('.cc-spotlight [data-cc-record]').click();
  await until(()=>q('#dialog[open] form[data-form=cc-record]'),'Next bill action did not open the payment form');
  expect(q('#dialog[open]').textContent.includes(nextName),'Next bill action opened another bill');
  q('#dialog [data-close]').click();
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
    if(section==='Cashbook') {
      change(q('[data-cb-account]'),'ledger-wallet');
      const rect=selector=>q(selector).getBoundingClientRect();
      const cb='.cb-row',income='[data-cash="Cash In"]',expense='[data-cash="Cash Out"]';
      expect(doc().querySelectorAll(cb).length===3,'Cashbook fixture entries were lost');
      for(const width of [320,390,480,620,720,721,850,1440]) {
        await resize(width);
        const picker=rect('.cb-picker'),balance=rect('.cb-balance'),i=rect(income),o=rect(expense);
        expect(width<=720 ? balance.top>=picker.bottom-1 : balance.left>=picker.right-1,'Cashbook account/balance layout at '+width);
        expect(i.top===o.top && o.left>=i.right-1,'Cashbook entry controls separated at '+width);
        if(width<=480) {
          const details=rect('.cb-row .cb-details'), row=q('.cb-row');
          for(const [selector,label] of [['.cb-in','Cash In'],['.cb-out','Cash Out']]) {
            const cell=row.querySelector(selector), caption=cell.querySelector('.cb-amount-label');
            expect(cell.getBoundingClientRect().top>=details.bottom-1 && visible(caption) && caption.textContent===label &&
              cell.scrollWidth<=cell.clientWidth+1,'Cashbook '+label+' does not fit below its details at '+width+'px');
          }
          expect(details.left<=rect('.cb-row .cb-in').left+1 && details.right>=rect('.cb-row .cb-out').right-1,
            'Cashbook details do not get the full row at '+width+'px');
        }
        const available=Math.min(1180,rect('#workspace-content').width);
        expect(rect('#cashbook-ledger').width>=available-2,'Cashbook only filled part of its workspace at '+width);
        for(const tab of doc().querySelectorAll('[data-cb-section]')) {
          expect(tab.scrollWidth<=tab.clientWidth+1 && frame.contentWindow.getComputedStyle(tab).whiteSpace==='nowrap',
            'Cashbook section label wrapped or overflowed at '+width);
        }
        checkFit('Populated Cashbook',width);
      }
      await preview('cashbook-desktop',1440,1000);
      await preview('cashbook-mobile',390,900);
      await resize(390);
      const search=q('[data-cb-search]');
      search.value='weekend';
      search.dispatchEvent(new frame.contentWindow.Event('input',{bubbles:true}));
      expect(doc().querySelectorAll(cb).length===1 && q('.cb-row .cb-details').textContent.includes('Market-day earnings'),'Cashbook notes search failed');
      expect(q('.cb-totals').textContent.includes('410'),'Search changed Cashbook totals');
      search.value='';
      search.dispatchEvent(new frame.contentWindow.Event('input',{bubbles:true}));
      q(income).click();
      expect(q('form[data-form=cash-movement] [name=amount]') && q('#dialog[open]'),'Cash In dialog did not open');
      checkFit('Cashbook entry dialog',390);
      q('[data-cb-mode="Cash Out"]').click();
      expect(q('[name=payment]') && ![...q('[name=payment]').options].some(o=>o.value==='electricity-1'),'Cash Out offered an already-linked payment');
      q('#dialog [data-close]').click();
      q('[data-cb-section=Accounts]').click();
      for(const width of [620,850,851]) {
        await resize(width);
        const cards=[...doc().querySelectorAll('.cb-account')].map(e=>e.getBoundingClientRect());
        expect(cards.length===2 && (width<=850 ? cards[1].top>=cards[0].bottom-1 : cards[1].top===cards[0].top),'Cashbook account columns at '+width);
      }
      q('[data-cb-section=Reports]').click();
      const report=q('form[data-form=cash-report]');
      report.elements.from.value='2026-11-01';
      report.elements.to.value='2026-11-30';
      report.requestSubmit();
      await until(()=>q('.cb-report'),'Cashbook report did not render');
      expect(doc().querySelectorAll('.cb-report').length===2 && q('.cb-report').textContent.includes('410'),'Cashbook report omitted an account or miscalculated closing');
      q('[data-cb-section=Ledger]').click();
      q('[data-cb-history="electricity-1"]').click();
      await until(()=>q('#dialog[open] #dialog-title')?.textContent==='Electricity','Cashbook history did not open the original bill');
      expect(doc().location.search.includes('tab=Payments') && q('#dialog').textContent.includes('2026-11-16'),'Cashbook history lost the due period');
      q('#dialog [data-close]').click();
      frame.contentWindow.history.back();
      await until(()=>q('#cashbook-ledger'),'Back from Cashbook payment history failed');
    }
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
  await checkWorkspaceBrand('Business');
  expect(q('.company-brand strong')?.textContent==='Studio budget','The logo displaced the company name');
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
  const familyPanels=[...doc().querySelectorAll('.cc-columns>.cc-panel')];
  expect(familyPanels.length===2 && familyPanels[1].querySelector('h2')?.textContent==='Who’s looking after each bill?',
    'Family dashboard lost the household responsibility panel');
  frame.contentWindow.history.back();
  await until(()=>q('#cashbook-ledger') && profileIncludes('Personal'),'Back lost the Personal workspace or Cashbook');
  q('#workspace-navigation a[data-section=Subscription]').click();
  await until(()=>q('[data-billing-root=currency-personal]'),'Personal subscription did not open');
  change(q('[data-space]'),'design-family');
  await until(()=>q('[data-billing-root=design-family]'),'Shared Subscription tab was lost on switching to Family');
  expect(!q('[data-billing-history]'),'Invited member saw an owner history');
  await checkWorkspaceBrand('Family member');
  change(q('[data-space]'),'owned-family');
  await until(()=>q('[data-billing-root=owned-family]') && q('[data-billing-history]'),'Family owner cannot see their own payment history');
  await checkWorkspaceBrand('Family owner');
  q('#workspace-navigation a[data-section="Family & Members"]').click();
  await until(()=>q('.fh-summary'),'Owner roster summary did not open');
  expect(q('.fh-summary').textContent.includes('3 of 4 places reserved') && q('.fh-metrics').textContent.includes('Available1'),
    'The pending family invitation was not counted as a reserved place');
  await resize(1440);
  const wide=selector=>q(selector).getBoundingClientRect().width>=q('#workspace-content').getBoundingClientRect().width-2;
  expect(wide('.family-hub'),'Family hub lost its desktop content width');
  const inviteStyle=frame.contentWindow.getComputedStyle(q('[data-family-action=invite]'));
  expect(inviteStyle.color==='rgb(255, 255, 255)' && inviteStyle.backgroundColor!=='rgb(255, 255, 255)','Primary family invitation action lost its colour');
  await preview('family-members-desktop',1440,924);
  await preview('family-members-mobile',390,900);
  await resize(1440);
  q('#workspace-navigation a[data-section=Subscription]').click();
  await until(()=>q('[data-billing-root=owned-family]'),'Owner plan did not open');
  expect(wide('[data-billing-root]'),'Subscription lost its desktop content width');
  await preview('family-subscription-desktop',1440,924);
  change(q('[data-space]'),'currency-personal');
  await until(()=>q('[data-billing-root=currency-personal]'),'Switch back lost the Personal plan');
  await resize(320);
};

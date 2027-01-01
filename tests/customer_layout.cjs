'use strict';

// Runs in the loopback Chrome fixture alongside the staff and currency checks.
module.exports = async function checkCustomerScreens({frame,doc,q,expect,visible,fits,resize,until,preview,checkBrand,checkMenuVersion}) {
  const customerWidths = [320, 390, 768, 1180, 1181, 1440, 1920];
  async function open(url,selector) {
    const previous=doc();
    frame.src=url;
    await until(()=>doc()!==previous && q(selector),'Could not open '+url);
  }
  function checkBorder(element,label,sides=['Top']) {
    expect(element,label+' is missing');
    const css=frame.contentWindow.getComputedStyle(element);
    for (const side of sides) {
      const border='border'+side, color=css[border+'Color'];
      expect(css[border+'Style']==='solid' && parseFloat(css[border+'Width'])>=1 &&
        color!=='transparent' && color!=='rgba(0, 0, 0, 0)',label+' needs a visible '+side.toLowerCase()+' border');
    }
  }
  function checkMonthGroups(panel,width) {
    expect(panel.querySelector('[data-cc-group-total="0"]') && panel.querySelector('[data-cc-future]'),'Missing selected or upcoming month');
    let previous;
    for (const group of panel.querySelectorAll(':scope > .cc-group')) {
      checkBorder(group,'Month group at '+width,['Top','Right','Bottom','Left']);
      const box=group.getBoundingClientRect(), heading=group.firstElementChild.getBoundingClientRect();
      expect(Math.min(heading.left-box.left,box.right-heading.right,heading.top-box.top)>=5,'Month heading needs an inset at '+width);
      if (previous) expect(box.top-previous.bottom>=8,'Month groups need space between their borders at '+width);
      previous=box;
    }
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
  async function checkSettings() {
    const account=q('#workspace-content [data-signout]').closest('.panel');
    const reminders=q('[data-planner="reminders"]').closest('.panel');
    const form=q('form[data-form=account-currencies]'), currency=form.closest('.panel');
    const input=form.querySelector('[data-add-currency]'), measure=doc().createElement('canvas').getContext('2d');
    expect(account.querySelector('a[href="/privacy#requests"]') && account.querySelector('a[href="/terms"]') &&
      !account.querySelector('a[href="/admin"]'),'Account links do not match the customer role');
    for(const width of [320,390,768,1024,1180,1181,1280,1440,1920]) {
      await resize(width);
      const [a,r,c]=[account,reminders,currency].map(el=>el.getBoundingClientRect());
      const gap=r.top-a.bottom;
      expect(Math.abs(a.left-r.left)<2 && gap>=8 && gap<=25,'Bill reminders separated from account settings by '+Math.round(gap)+'px at '+width);
      if(width>=1024) {
        expect(Math.abs(a.top-c.top)<2 && c.left>a.right && c.width>a.width,'Currency settings need their own wider column at '+width);
      } else {
        expect(c.top>=r.bottom && Math.abs(c.left-a.left)<2,'Settings cards did not stack at '+width);
      }
      const reset=account.querySelector('a[href="/forgot-password"]').getBoundingClientRect();
      const signout=account.querySelector('[data-signout]').getBoundingClientRect();
      expect(signout.left>=reset.right+4 || signout.top>=reset.bottom+4,'Account actions touch at '+width);
      if(width>=1440)expect(Math.abs(signout.top-reset.top)<2,'Desktop account actions need one row at '+width);
      const [first,second]=[...form.querySelectorAll('.currency-query')].map(input=>input.getBoundingClientRect());
      if(width>=1440)expect(Math.abs(first.top-second.top)<2 && second.left>first.right,'Currency inputs did not align at '+width);
      if(width<=390)expect(second.top>first.bottom,'Phone currency inputs did not stack');
      const fieldStyle=frame.contentWindow.getComputedStyle(input), hintStyle=frame.contentWindow.getComputedStyle(input,'::placeholder');
      measure.font=hintStyle.fontWeight+' '+hintStyle.fontSize+' '+hintStyle.fontFamily;
      expect(measure.measureText(input.placeholder).width<=input.clientWidth-parseFloat(fieldStyle.paddingLeft)-parseFloat(fieldStyle.paddingRight)+1,
        'Currency search placeholder is clipped at '+width);
      checkFit('Settings',width);
    }
    await resize(390);
    q('.workspace-topbar [data-workspace-bell]').click();
    await until(()=>visible(q('#dialog[open] [data-inbox-empty]')),'Empty inbox did not settle');
    expect(!/Verify email|Verify your email|Check for invitations|Business access|Use Android push/i.test(q('#dialog').textContent) &&
      !q('#dialog a, #dialog button:not([data-close])'),'Empty inbox included setup or delivery controls');
    await preview('customer-inbox-mobile',390,844);
    q('#dialog [data-close]').click();
    q('[data-invitation-settings]').click();
    await until(()=>q('#dialog[open] [data-invite-settings] [data-notices=invite]'),'Invitation delivery is missing from Settings');
    expect(q('#dialog a[href="/sign-in/?next=invitations"]')&&!q('#dialog article'),'Invitation recovery missing or private messages leaked into Settings');
    q('#dialog [data-close]').click();
    await resize(1440);
    input.focus();
    const list=doc().getElementById(input.getAttribute('aria-controls')), bounds=list.getBoundingClientRect();
    expect(visible(list) && bounds.top>=input.getBoundingClientRect().bottom-1 &&
      list.contains(doc().elementFromPoint(bounds.left+12,bounds.top+15)),'Currency choices are clipped or obscured');
    input.dispatchEvent(new frame.contentWindow.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
    q('[data-planner="reminders"]').click();
    await until(()=>q('#dialog[open] select[name=zone]'),'Bill reminders did not open the time zone menu from Settings');
    q('#dialog [data-close]').click();
    await open('/workspace?workspace=design-family&tab=Settings','[data-planner="reminders"]');
    expect(q('#workspace-content').textContent.includes('Workspace default · USD') && !q('form[data-form=workspace-currency]'),
      'Family member cannot read the shared currency or is offered an owner edit');
    await open('/workspace?workspace=owned-family&tab=Settings','form[data-form=workspace-currency]');
    const shared=q('form[data-form=workspace-currency]').closest('.panel').getBoundingClientRect();
    const personal=q('form[data-form=account-currencies]').closest('.panel').getBoundingClientRect();
    expect(shared.top>=personal.bottom && Math.abs(shared.left-personal.left)<2,'Family currency forms are separated across columns');
    await open('/workspace?workspace=currency-personal&tab=Settings','form[data-form=account-currencies]');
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

  async function checkFamilySupport() {
    const url='/workspace?workspace=';
    const compose='form[data-form=ticket]', reply='form[data-form=reply]';
    document.cookie='history_fixture=1; path=/';
    await open(url+'design-family&tab=Support',compose);
    expect(q('#workspace-content').textContent.includes('Family workspace tickets'),'Family ticket list must identify the shared workspace.');
    function checkFamilyNotice(form) {
      const field=form.querySelector('textarea');
      const notice=doc().getElementById(field.getAttribute('aria-describedby'));
      const link=notice?.querySelector('a[href]');
      expect(visible(notice) && /family/i.test(notice.textContent) && /viewers/i.test(notice.textContent) &&
        /support and super admin/i.test(notice.textContent) &&
        (notice.compareDocumentPosition(field)&frame.contentWindow.Node.DOCUMENT_POSITION_FOLLOWING),
        'Family members must see who can read the ticket and replies before typing.');
      expect(visible(link) && /private/i.test(link.textContent),'Family support must offer a visible private contact route.');
      const target=new URL(link.href);
      expect(target.pathname==='/contact' && target.searchParams.get('topic')==='Support' && [...target.searchParams].length===1,
        'Private support must avoid attaching the workspace, ticket or message.');
      return link;
    }
    checkFamilyNotice(q(compose));
    q('[data-thread="family-reminder-query"]').click();
    await until(()=>q(reply),'A family member could not open a shared support thread');
    checkFamilyNotice(q(reply));
    expect(q('#dialog').textContent.includes('The reminder is shared with this household.'),'Existing family replies disappeared.');
    // Support closes the ticket while a customer still has the old reply box open.
    const draft='Please also check Tuesday.';
    q(reply).elements.body.value=draft;
    document.cookie='ticket_closed=1; path=/';
    q(reply).requestSubmit();
    await until(()=>q(reply+' .error:not([hidden])'),'A rejected draft needs a visible error');
    expect(q(reply).elements.body.readOnly && q(reply).elements.body.value===draft &&
      !q(reply+' button[type=submit]') && /closed/i.test(q(reply+' .error').textContent),
      'Keep the unsent draft available to copy without allowing a second send.');
    q('#dialog').close();
    q('[data-thread="family-reminder-query"]').click();
    await until(()=>q('#dialog[open]'),'Could not view a closed ticket');
    expect(!q(reply) && /closed/i.test(q('#dialog').textContent) &&
      q('#dialog').textContent.includes('The reminder is shared with this household.'),
      'A closed thread should show its history without a reply box.');
    q('#dialog').close();
    document.cookie='ticket_closed=; path=/; max-age=0';
    q('[data-thread="family-reminder-query"]').click();
    await until(()=>q('#dialog[open] '+reply),'A reopened ticket should accept replies');
    const privateLink=checkFamilyNotice(q(reply));
    privateLink.click();
    await until(()=>q('form[data-form=contact]'),'Private family support did not open the separate contact form');
    expect(q('form[data-form=contact]').elements.topic.value==='Support' && !q('form[data-form=contact]').elements.message.value,
      'The private contact form must open as a fresh Support enquiry.');
    document.cookie='history_fixture=; path=/; max-age=0';
    await open(url+'currency-personal&tab=Support',compose);
    expect(!q('[data-thread="family-reminder-query"]') && !/family workspace tickets/i.test(q('#workspace-content').textContent),
      'Returning to Personal Support retained the shared Family ticket or its audience.');
    expect(/you and.*support and super admin/i.test(q('#ticket-audience')?.textContent) &&
      !/viewers/i.test(q('#ticket-audience').textContent),'Personal Support needs its own audience disclosure.');
  }

  async function exportedReport() {
    // Capture the same blob the Export CSV button gives the browser.
    const win=frame.contentWindow, linkPrototype=win.HTMLAnchorElement.prototype;
    const click=linkPrototype.click;
    let csv,filename;
    linkPrototype.click=function() {
      if (!this.download) return click.call(this);
      filename=this.download;
      csv=win.fetch(this.href).then(response=>response.text());
    };
    try {
      q('[data-export]').click();
      await until(()=>csv,'Report export did not download after checking access');
    } finally { linkPrototype.click=click; }
    const rows=(await csv).split('\r\n');
    return {filename,rows};
  }

  async function checkRecurringPayments() {
    document.cookie='installment_fixture=1; path=/';
    const url='/workspace?workspace=currency-personal&tab=';
    const month='2025-11', due=month+'-15';
    await open(url+'Reports','.month-bills');
    change(q('[data-month]'),month);
    const retired=[...doc().querySelectorAll('.month-bills .bill-row')].find(row=>row.textContent.includes('Retired subscription'));
    expect(retired?.querySelector('time')?.dateTime===month+'-03' && retired.textContent.includes('Paid') &&
      q('.month-metric-recorded').textContent.includes('140.00'),'Reports lost a recorded payment on a retired or Free-plan paused schedule');
    const {filename,rows}=await exportedReport();
    expect(filename==='mushavo-2025-11.csv' && rows.filter(row=>row.includes('Retired subscription')).length===1 &&
      rows.includes('"Retired subscription","2025-11-03","USD","100.00","100.00","0.00"') &&
      rows.includes('"Free-plan paused subscription","2025-11-05","USD","15.00","15.00","0.00"'),
      'CSV should include the recorded installments on retired and Free-plan paused schedules');
    retired.querySelector('[data-payment-history]').click();
    const receipt='[data-history-installment="retired-paid"][aria-current="true"]';
    await until(()=>q(receipt),'The report did not open the retired installment receipt');
    expect(!q('[data-edit-bill],[data-edit-payment]'),'A retired schedule allowed editing');
    expect(q(receipt).textContent.includes('100.00') && !q('form[data-form=record]'),'A retired receipt lost its payment or allowed another recording');
    frame.contentWindow.history.back();
    await until(()=>q('.month-bills'),'Browser Back lost the historical report');
    change(q('[data-month]'),'2025-12');
    expect(!/Retired subscription|Free-plan paused subscription/.test(q('.month-bills').textContent),
      'Inactive schedules created another month of bills');
    change(q('[data-month]'),month);
    q('#workspace-navigation a[href$=Dashboard]').click();
    const partial='[data-cc-body="weekly/2025-11-08"]';
    await until(()=>q(partial),'Dashboard lost the selected month');
    const overdue=[...doc().querySelectorAll('.cc-metric')].find(card=>card.querySelector('span')?.textContent==='Overdue');
    expect(overdue?.querySelector('strong').textContent==='4','Overdue count must include the partially paid November installment');
    for (const filter of ['Partial','Overdue']) {
      change(q('select[name=status]'),filter);
      const summary=q(partial)?.closest('details')?.querySelector('summary')?.textContent || '';
      expect(/partial/i.test(summary) && /overdue/i.test(summary),'Partial overdue installment missing from '+filter+' filter');
    }
    change(q('select[name=status]'),'All statuses');
    q('#workspace-navigation a[href$=Payments]').click();
    const dates=()=>[...doc().querySelectorAll('#bill-list [data-bill-history="weekly"]')].map(link=>link.closest('.bill-row').querySelector('time').dateTime);
    const weeklyAction=day=>'#bill-list [data-detail="weekly"][data-date="'+day+'"]';
    await until(()=>q('#bill-list'),'Could not open the installment list');
    expect(!q('#bill-list [data-detail="free-locked"]') && q('[data-payment-history="free-locked-paid"]'),
      'The Free-plan paused bill must keep its receipt without offering a payment');
    change(q('[data-month]'),'2025-10');
    expect(!q('#bill-list [data-detail="weekly"]'),'Payments offered a date before the weekly schedule began');
    change(q('[data-month]'),month);
    const weeks=['01','08','15','22','29'].map(day=>month+'-'+day).join(',');
    expect(dates().join(',')===weeks,'Payments must show all five weekly dates once in calendar order');
    expect(!q(weeklyAction(month+'-01')),'A fully paid installment offered another recording action');
    q(weeklyAction(due)).click();
    const form=q('#dialog form[data-form=record]');
    expect(form?.elements.id.value==='weekly' && form.elements.due.value===due && Number(form.elements.amount.value)===20,
      'The later installment payment form selected the wrong bill, date or balance');
    form.elements.paid.value=due;
    const key=form.elements.key.value;
    form.querySelector('button[type=submit]').click();
    await until(()=>q('[data-payment-history="'+key+'"]'),'Submitting the later installment did not add it to Payment history');
    const later=q('#bill-list time[datetime="'+due+'"]').closest('.bill-row');
    expect(dates().join(',')===weeks && later.textContent.includes('Paid') && !q(weeklyAction(due)) &&
      q(weeklyAction(month+'-22')) && doc().querySelectorAll('[data-payment-history="'+key+'"]').length===1,
      'Recording one installment duplicated a payment, left it payable, or affected another due date');
    document.cookie='installment_fixture=; path=/; max-age=0';
    await open(url+'Payments','#bill-list');
  }

  async function checkFamilyDashboard() {
    await open('/workspace?workspace=design-family&tab=Dashboard','#command-center');
    chooseMonth();
    await until(()=>q('.cc-member') && q('#command-center h1')?.textContent==='November 2026','Missing Family assignments');
    const schedule=q('.cc-columns .cc-panel');
    const targets=schedule.querySelector('[data-planner="targets"]');
    const member=q('.cc-member');
    expect(member.textContent.includes('Nandi Mokoena') && member.textContent.includes('35.000'),
      'Family amount or responsible member changed');
    expect(!q('[data-cc-add]') && !member.querySelector('[data-cc-record]'),'Family viewer can edit shared bills');
    for (const width of [320,390,768,1181,1536]) {
      await resize(width);
      checkFit('Family dashboard',width);
      const bounds=targets?.getBoundingClientRect();
      const title=schedule.querySelector('h2').getBoundingClientRect();
      expect(visible(targets) && bounds.height>=44 && bounds.height<60 && bounds.left>=title.right &&
        bounds.top<=title.bottom && bounds.bottom>=title.top,'Set-aside targets should fit beside the Family schedule at '+width);
      const offset=title.top+frame.contentWindow.scrollY;
      if (width===1536 || width===390) expect(offset<=(width===1536?555:700),'Family schedule starts too low at '+width);
      expect(q('.cc-metrics').textContent.includes('Assigned to me') && q('.cc-metrics').textContent.includes('60.005'),
        'Family summary lost assignments or currency precision');
      if (width===390 || width===1536) {
        const amounts=[...doc().querySelectorAll('.cc-metric-money>span')];
        expect(amounts.length>=2 && amounts.every(el=>el.offsetHeight<=Math.ceil(parseFloat(frame.contentWindow.getComputedStyle(el).lineHeight)) &&
          el.scrollWidth<=el.clientWidth+1),'Split or clipped Family currency at '+width);
      }
    }
    // Background exchange-rate updates replace the member list.
    q('.cc-member summary').click();
    await until(()=>visible(q('.cc-member-item')) && q('.cc-member-item').textContent.includes('School fees'),
      'Family payment details did not expand');
    targets.click();
    await until(()=>q('#dialog[open] h2')?.textContent==='Set-aside targets','Family targets failed to open');
    q('#dialog [data-close]').click();
  }

  async function checkPaymentHistory() {
    const detail='[data-payment-history-detail]';
    const installment=id=>'[data-history-installment="'+id+'"]';
    const personalUrl='/workspace?workspace=currency-personal&tab=Payments';
    const familyUrl='/workspace?workspace=design-family&tab=Payments';
    function activate(selector) {
      const link=q(selector);
      expect(link?.matches('a[href]'),'Payment history needs a link: '+selector);
      link.focus();
      expect(doc().activeElement===link,'Payment history link must accept keyboard focus');
      link.click();
    }
    activate('#bill-list [data-bill-history="insurance"]');
    await until(()=>q(detail) && q(detail).textContent.includes('Home insurance'),'Unpaid schedule did not open');
    expect(!q('[data-history-installment]') && /no .*payment|no .*instal/i.test(q(detail).textContent),
      'An unpaid schedule needs an empty history');
    q('[data-history-back]').click();
    await until(()=>q('#bill-list [data-bill-history="electricity"]'),'Back to payments did not restore schedules');
    activate('[data-payment-history="electricity-1"]');
    await until(()=>q(installment('electricity-1'))?.getAttribute('aria-current')==='true','Personal payment did not open its installment');
    const personalRecord=q(installment('electricity-1')).textContent;
    expect(personalRecord.includes('40.00') && !q(detail).textContent.includes('NOV-B'),'Personal history included an incorrect amount or workspace');

    document.cookie='history_fixture=1; path=/';
    await checkFamilyDashboard();
    await resize(320);
    await open(familyUrl,'#bill-list [data-bill-history="school-fees"]');
    const listDocument=doc();
    activate('#bill-list [data-bill-history="school-fees"]');
    await until(()=>q(detail)?.textContent.includes('School fees'),'Family schedule did not open');
    const oct='details[data-history-due="2026-10-05"]', nov='details[data-history-due="2026-11-05"]';
    expect(q(detail).textContent.includes('Nandi Mokoena') && q(oct) && q(nov),'Missing current responsibility or recurring due periods');
    if (!q(oct).open) q(oct+' summary').click();
    await until(()=>q(installment('school-oct')),'Opening the earlier due period did not reveal its payment history');
    expect(q(oct).querySelectorAll('[data-history-installment]').length===1 &&
      q(nov).querySelectorAll('[data-history-installment]').length===2,'Installments from different due dates were mixed');
    expect(q(nov).textContent.includes('25.005') && q(nov).textContent.includes('35.000'),'Partial installment totals lost exact KWD precision');
    expect(!q('[data-edit-bill],[data-edit-payment]'),'Family viewer offered Personal editing actions');
    expect(!q(detail).querySelector('form[data-form=record]'),'Read-only history offered the viewer an installment form');
    frame.contentWindow.history.back();
    await until(()=>q('#bill-list') && !q(detail),'Browser Back did not return to Payments');
    expect(doc()===listDocument,'Opening payment history reloaded the whole workspace');
    activate('[data-payment-history="school-second"]');
    await until(()=>q(installment('school-second'))?.getAttribute('aria-current')==='true','Recorded payment did not select its installment');
    const selected=q(installment('school-second'));
    expect(visible(selected) && q(nov).open,'Selected installment was hidden inside a closed due period');
    for(const value of ['Thandi Khumalo','Owen Dube','Gugu Dube','NOV-B','EFT','Mid-month contribution','15.000']) {
      expect(selected.textContent.includes(value),'Selected Family payment missing '+value);
    }
    const fact=(record,label)=>[...record.querySelectorAll('dt')].find(dt=>dt.textContent===label)?.nextElementSibling?.textContent;
    for (const [label,value] of [['Paid by','Thandi Khumalo'],['Recorded by','Owen Dube'],['Responsible when recorded','Gugu Dube']]) {
      expect(fact(selected,label)===value,'Family history attributed the wrong person to '+label);
    }
    expect(fact(q(detail),'Currently responsible')==='Nandi Mokoena' && selected.querySelector('[data-proof="school-second"]'),
      'Current bill assignment or proof link was lost');
    const dates=[...selected.querySelectorAll('time[datetime]')].map(t=>t.dateTime);
    expect(dates.includes('2026-11-10') && dates.some(value=>value.startsWith('2026-11-11')),
      'Family payment lost its paid or recorded date');
    if (!q(oct).open) q(oct+' summary').click();
    await until(()=>q(installment('school-oct')),'Earlier installment failed to open');
    const legacy=q(installment('school-oct')).textContent;
    expect(fact(q(installment('school-oct')),'Responsible when recorded')==='Not recorded' &&
      !legacy.includes('Nandi Mokoena') && !legacy.includes('Gugu Dube') && !legacy.includes('Thandi Khumalo'),
      'Historical Family records inferred an unrecorded person');
    checkFit('Family payment history',320);
    await resize(1440);
    checkFit('Family payment history',1440);
    const url=new URL(doc().location.href);
    expect(url.searchParams.get('workspace')==='design-family' && url.searchParams.get('bill')==='school-fees' &&
      url.searchParams.get('payment')==='school-second','Selected installment URL lost its workspace or record');
    await open(url.pathname+url.search,installment('school-second')+'[aria-current="true"]');
    q('[data-history-back]').click();
    await until(()=>q('[data-payment-history="school-second"]'),'Recent payment list was not restored');
    document.cookie='history_family_left=1; path=/';
    activate('[data-payment-history="school-second"]');
    await until(()=>q('[role=status]') && /unavailable/i.test(q('#app').textContent) && !q(detail),
      'Reopening a cached payment after membership ended displayed its old history');
    expect(!q('#app').textContent.includes('Thandi Khumalo'),'Cached payer survived removal from the Family workspace');
    document.cookie='history_family_left=; path=/; max-age=0';
    url.searchParams.set('workspace','currency-personal');
    await open(url.pathname+url.search,'[data-history-back]');
    expect(!q('[data-edit-bill],[data-edit-payment]') && !q(installment('school-second')) && !q('#workspace-content').textContent.includes('Thandi Khumalo'),
      'Following an out-of-workspace link exposed the Family installment');
    document.cookie='history_fixture=; path=/; max-age=0';
    await open(personalUrl,'#bill-list');
  }

  for (const [url,panel] of [
    ['/', '.demo-receipt'], ['/about/', '.history-card'], ['/pricing/', '.plan-card'], ['/contact/', '.contact-form-card'],
    ['/app.html', '.auth'], ['/signup.html', '.auth'], ['/forgot-password/', '.auth']
  ]) {
    await open(url,panel);
    for (const width of [320,768,1440]) {
      await resize(width);
      checkBorder(q(panel),url+' content');
      checkFit(url,width);
    }
    if(url==='/') await preview('public-home-desktop',1536,924);
  }
  await open('/contact?topic=Sales&request=payment-instructions&plan=Personal&cycle=Monthly&currency=USD','form[data-form=contact]');
  const helpFields=q('form[data-form=contact]').elements;
  await until(()=>helpFields.topic.value==='Sales' && /payment instructions/i.test(helpFields.message.value),
    'Requesting instructions for an existing quote must open a private Sales enquiry about how to pay.');
  expect(/Personal/.test(helpFields.message.value) && /monthly/i.test(helpFields.message.value) && /USD/.test(helpFields.message.value),
    'Payment-instruction enquiry lost the quoted offer.');

  localStorage.setItem('mb.session',JSON.stringify({
    user:{id:'currency-owner',email:'owner@example.invalid',user_metadata:{full_name:'Jamie Mokoena'}},
    access_token:'currency-customer',refresh_token:'fixture-refresh'
  }));
  // Simulate the recipient's one-time link entirely inside the local test server.
  document.cookie='invitation_fixture=1; path=/';
  await resize(360);
  const personalFamilies='/workspace?workspace=currency-personal&tab=Family+%26+Members';
  const joinedFamily='[data-family-workspaces] a[data-open-family="design-family"]';
  await open(personalFamilies,'[data-family-pending] a');
  const bell='.workspace-topbar [data-workspace-bell]';
  expect(!q(joinedFamily) && !q('.family-hub').textContent.includes('Mokoena household'),
    'A pending invitation appeared as a joined family');
  expect(q(bell+' [data-notification-count]').textContent==='1' && !q('.family-hub').textContent.includes('No family invitations'),
    'The pending invitation was hidden before verification');
  q(bell).click();
  const link='dialog[open] [data-review-family]';
  await until(()=>q(link),'Pending invitation missing from the bell');
  const panel=q('dialog[open]');
  expect(panel.textContent.includes('You have a Family invitation') && !panel.querySelector('[data-family-action]') &&
    !panel.querySelector('a[href*="next=invitations"]') && !/Mokoena household|Verify email|Business access/.test(panel.textContent) &&
    panel.scrollWidth<=panel.clientWidth+1,'Invitation prompt exposed details or overflowed');
  q(link).click();
  await until(()=>!q('dialog[open]')&&q('[data-family-pending] a[href="/sign-in/?next=invitations"]'),'Family invitation could not be reviewed from Family & Members');
  q('[data-family-pending] a').click();
  await until(()=>q('form[data-form=invitation-verification]'),'Invitation verification form missing');
  q('form[data-form=invitation-verification]').requestSubmit();
  await until(()=>q('form[data-form=invitation-verification] [role=status]'),'No verification link requested');
  localStorage.setItem('mb.workspace.currency-owner','design-business');
  await open('/account-link/?code=fixture-invitation','a[href="/workspace?invitations=1"]');
  q('a[href="/workspace?invitations=1"]').click();
  const accept='dialog[open] [data-family-action=accept]';
  await until(()=>q(accept) && q('dialog[open] [data-family-action=reject]'),'Verified recipient did not see both actions');
  expect(doc().location.search.includes('workspace=currency-personal'),'Invitation link opened the wrong workspace');
  await resize(1440);
  q(accept).click();
  await until(()=>doc().location.search.includes('workspace=design-family') && q('.family-hub') &&
    q(bell+' [data-notification-count]')?.textContent==='0','Accept did not open the family and clear the bell');
  await resize(360);
  await open(personalFamilies,'.family-hub');
  const families=q('[data-family-workspaces]');
  expect(visible(families) && families.querySelectorAll('a[data-open-family]').length===2 &&
    visible(q(joinedFamily)) && visible(q('[data-family-workspaces] a[data-open-family="owned-family"]')),
    'Personal did not show both joined and owned families');
  expect(['Mokoena household','You’re a member','Mokoena family','You’re the owner'].every(t=>families.textContent.includes(t)) &&
    !families.textContent.includes('Studio budget'),'Family membership names or roles do not match the available workspaces');
  expect(!q('.family-hub [data-family-action=invite]') && !q('.family-hub').textContent.includes('No family members yet'),
    'Personal offers misleading roster controls for an existing family');
  const familyLink=q(joinedFamily);
  expect(familyLink.textContent.includes('Open workspace') && familyLink.getBoundingClientRect().height>=44 &&
    families.scrollWidth<=families.clientWidth+1,'Family workspace action is missing, cramped or clipped on a phone');
  checkFit('Personal Family & Members',360);
  await preview('personal-family-workspaces-mobile',360,924);
  familyLink.click();
  await until(()=>q('#command-center') && profileIncludes('Mokoena household') &&
    localStorage.getItem('mb.workspace.currency-owner')==='design-family','Open workspace did not switch to the joined family dashboard');
  frame.contentWindow.history.back();
  await until(()=>q(joinedFamily) && profileIncludes('Personal'),'Back did not return to Family & Members in Personal');
  await resize(1440);
  document.cookie='invitation_fixture=; path=/; Max-Age=0';
  localStorage.setItem('mb.workspace.currency-owner','currency-personal');
  await open('/workspace?tab=Dashboard','#command-center');
  chooseMonth();
  await until(()=>q('#command-center h1')?.textContent==='November 2026' && q('.cc-item'),'November bills and estimates did not render');
  const upcoming=q('[data-cc-future="1"]');
  upcoming.querySelector('summary').click();
  await until(()=>upcoming.open && upcoming.querySelector('.cc-rows').childElementCount,'Upcoming month did not show its bills');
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
    const rowStyle=frame.contentWindow.getComputedStyle(q('.cc-panel .cc-item'));
    expect(parseFloat(rowStyle.borderTopWidth)>=1 && parseFloat(rowStyle.borderInlineStartWidth)===0,'Bills need row dividers at '+width);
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
    const [first,second,third]=[...metrics].map(card=>card.getBoundingClientRect());
    expect(second.top===first.top && second.left>=first.right && (mobile ? third.top>=first.bottom : third.top===first.top),
      'Incorrect summary card columns at '+width);
    const columns=q('.cc-columns'), panel=columns.querySelector('.cc-panel');
    expect(columns.children.length===1 && Math.abs(panel.getBoundingClientRect().width-columns.getBoundingClientRect().width)<2,
      'Personal bill schedule should use the full width at '+width);
    const heading=panel.querySelector('h2'), targets=panel.querySelector('button[data-planner="targets"]');
    expect(visible(targets) && targets.textContent.trim()==='Set-aside targets' && !targets.disabled,
      'Set-aside targets must remain accessible with the bill schedule at '+width);
    const scheduleTop=heading.getBoundingClientRect().top+frame.contentWindow.scrollY;
    if (width>=1440 || width===390) expect(scheduleTop<=(width===390?640:465),
      'Bill schedule starts too low at '+width+'px (heading at '+Math.round(scheduleTop)+'px)');
    checkMonthGroups(panel,width);
    checkFit('Dashboard',width);
  }
  upcoming.querySelector('summary').click();
  expect(!upcoming.open,'Upcoming month did not collapse');
  q('.cc-personal-bills [data-planner="targets"]').click();
  await until(()=>q('#dialog[open] h2')?.textContent==='Set-aside targets','Could not open set-aside targets from the schedule');
  q('#dialog [data-close]').click();

  await checkBillSchedule({frame,doc,q,expect,visible,resize,preview},'Dashboard');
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
    if(section==='Payments') {
      await checkBillSchedule({frame,doc,q,expect,visible,resize,preview},'Payments');
      await checkRecurringPayments();
      await checkPaymentHistory();
      await checkPaymentEdits({frame,doc,q,open,change,resize,expect,until,visible,checkFit,preview,exportedReport});
    }
    if(section==='Support') await checkFamilySupport();
    if(section==='Settings') {
      await checkSettings();
      await checkReminderJourney({frame,doc,q,open,until,expect});
      await preview('customer-settings-desktop',1440,900);
      await preview('customer-settings-mobile',390,900);
    }
    if(section==='Cashbook') {
      change(q('[data-cb-account]'),'ledger-wallet');
      const rect=selector=>q(selector).getBoundingClientRect();
      const cb='.cb-row',income='[data-cash="Cash In"]',expense='[data-cash="Cash Out"]';
      expect(doc().querySelectorAll(cb).length===3,'Cashbook fixture entries were lost');
      for(const width of [320,390,480,620,720,721,850,1440]) {
        await resize(width);
        const picker=rect('.cb-selection label'),balance=rect('.cb-balance'),i=rect(income),o=rect(expense);
        expect(balance.left>=picker.right-1 || balance.top>=picker.bottom-1,'Cashbook account overlaps balance at '+width);
        expect(q('.cb-selection').contains(q('.cb-balance')) && q('.cb-selection').textContent.includes('Balance today'),
          'Cashbook account and balance must share one summary');
        expect(i.top===o.top && o.left>=i.right-1 && i.bottom<=rect(cb).top,'Cashbook entry controls misplaced at '+width);
        if(width<=480) {
          // Each transaction now has one visible movement and a separate running balance.
          const labels=['Transfer out','Cash Out','Cash In'];
          for(const [index,row] of [...doc().querySelectorAll(cb)].entries()) {
            const details=row.querySelector('.cb-details').getBoundingClientRect();
            const cells=[...row.querySelectorAll('.cb-in,.cb-out,.cb-transfer')].filter(visible);
            expect(cells.length===1 && cells[0].classList.contains('cb-value'),'Missing or duplicate movement at '+width);
            const running=row.querySelector('.cb-running');
            for(const [cell,label] of [[cells[0],labels[index]],[running,'Balance after']]) {
              const caption=cell.querySelector('.cb-amount-label'), box=cell.getBoundingClientRect();
              expect(visible(cell) && visible(caption) && caption.textContent===label &&
                cell.scrollWidth<=cell.clientWidth+1 && (box.top>=details.bottom-1 || box.left>=details.right-1),
                'Cashbook '+label+' is missing or overlaps details at '+width+'px');
            }
            expect(running.getBoundingClientRect().top>=cells[0].getBoundingClientRect().bottom-1,
              'Balance and movement overlap at '+width);
          }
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
      q('.cb-search-toggle').click();
      const search=q('[data-cb-search]');
      expect(visible(search),'Cashbook search did not open');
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
      await until(()=>q('form[data-form=cash-payment] [name=payment]'),'Paid payment choices did not load');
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
  expect(visible(q('#command-center [data-planner="targets"]')),'Family dashboard lost set-aside targets');
  expect(familyPanels.length===2 && familyPanels[1].querySelector('h2')?.textContent==='Who’s looking after each bill?',
    'Family dashboard lost the household responsibility panel');
  checkMonthGroups(familyPanels[0],frame.contentWindow.innerWidth);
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

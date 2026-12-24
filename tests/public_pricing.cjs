'use strict';

const features = ['Finance analytics','Recurring payment schedules','Receipt and proof uploads','Advanced reports',
  'CSV export','Print and PDF reports','Member invitations','Approval controls','Full audit history'];
const publishedPlans = ['Free','Personal','Family','Business'].map((plan, i) => ({
  plan, available:plan!=='Business', features:features.slice(0,[3,6,7,9][i]), included_seats:i<2?1:5, item_limit:i===0?5:null
}));
// A changed entitlement distinguishes a real catalogue refresh from the pre-rendered defaults.
const livePlans = publishedPlans.map(row => row.plan==='Family'
  ? {...row,features:row.features.filter(feature => feature!=='CSV export')} : row);

function checkPublicPlans(page, plans, familySeats, measureLayout = false) {
  function expect(ok, msg) { if (!ok) throw Error(msg); }
  const cards = [...page.querySelectorAll('article[data-plan]')];
  expect(cards.length===plans.length, 'The public comparison should show four plan cards');
  for (const plan of plans) {
    const card = cards.find(el=>el.dataset.plan===plan.plan);
    const rows = [...(card?.querySelectorAll('[data-plan-features] [data-feature]') || [])];
    const waiting = page.defaultView===null || !page.querySelector('[data-retry-prices]').hidden;
    const allFeatures = waiting ? [] : [...plans.find(p=>p.plan==='Business').features,'Personal Cashbook'];
    expect(rows.length===allFeatures.length, plan.plan+' has incorrect feature visibility while loading or after refresh');
    for (const name of allFeatures) {
      const row = rows.find(el=>el.dataset.feature===name);
      const monthlyOnly = plan.plan==='Free' && !plan.features.includes(name) && ['CSV export','Print and PDF reports'].includes(name);
      const cashbook = name==='Personal Cashbook';
      const included = cashbook ? plan.plan!=='Business' : plan.features.includes(name) || monthlyOnly;
      expect(row?.dataset.included===String(included), 'Wrong public availability for '+name+' on '+plan.plan);
      const label = row.querySelector('.plan-feature-label');
      expect(label?.textContent.trim()===name, 'Missing visible feature label for '+name);
      const status = row.querySelector('.pub-sr-only');
      expect(status?.textContent.trim().replace(/^—\s*/,'')===(included?'Included':'Not included') &&
        !status.closest('[hidden],[aria-hidden=true]'), 'Missing accessible status for '+name);
      const scope = row.querySelector('.plan-scope');
      const expectedScope = monthlyOnly ? 'Monthly bill breakdown only' :
        cashbook && plan.plan==='Free' ? '30-day trial from signup' :
        cashbook && plan.plan==='Family' ? 'Private for each member' : '';
      expect(expectedScope ? scope?.textContent===expectedScope && !scope.closest('[hidden],[aria-hidden=true]') : !scope,
        'Wrong feature scope for '+name+' on '+plan.plan);
      if (measureLayout) {
        const range=page.createRange();
        const box=card.getBoundingClientRect();
        for (const text of [label,scope].filter(Boolean)) {
          range.selectNodeContents(text);
          const lines=[...range.getClientRects()];
          expect(lines.length>0 && lines.every(rect=>rect.width>0 && rect.left>=box.left-1 && rect.right<=box.right+1 &&
            rect.top>=box.top-1 && rect.bottom<=box.bottom+1), name+' is clipped on '+plan.plan);
        }
      }
    }
    const seats = plan.plan==='Family'?familySeats:plan.included_seats;
    const people=card.querySelector('[data-plan-seats]')?.textContent;
    if(plan.plan==='Business' && (page.defaultView===null || !page.querySelector('[data-retry-prices]').hidden)) {
      expect(['—','Unavailable'].includes(people),'An unverified Business allowance was displayed');
    } else expect(people?.match(/\d+/)?.[0]===String(seats), 'Wrong included people on '+plan.plan);
    const limit=card.querySelector('[data-plan-limit]')?.textContent || '';
    expect(plan.item_limit===null?/unlimited/i.test(limit):limit.includes(String(plan.item_limit)), 'Wrong payment limit on '+plan.plan);
    const choice=card.querySelector('[data-plan-cta]');
    expect(choice, 'Missing public plan action on '+plan.plan);
    if (!choice.hasAttribute('href')) {
      expect(choice.getAttribute('aria-disabled')==='true' && !card.querySelector('.plan-activation:not([hidden])'),
        'Inactive '+plan.plan+' must disable its action and hide payment instructions');
    } else if (plan.plan!=='Free') {
      expect(plan.available && choice.getAttribute('aria-disabled')!=='true','Unexpected purchase link on '+plan.plan);
      const instructionId = choice.getAttribute('aria-describedby');
      const copy = page.getElementById(instructionId);
      expect(copy && card.contains(copy) && !copy.closest('[hidden]') && /invoice summary.*outside Mushavo.*payment reference.*approves the payment/i.test(copy.textContent),
        'Missing paid activation steps beside the '+plan.plan+' choice');
    }
  }
}
module.exports = {publishedPlans,livePlans,checkPublicPlans};

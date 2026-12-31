'use strict';

// Missing display overrides use catalogue defaults. An empty array intentionally shows no features.
const planComparison = (() => {
  const labels = [
    'Finance analytics', 'Recurring payment schedules', 'Receipt and proof uploads',
    'Advanced reports', 'CSV export', 'Print and PDF reports', 'Member invitations',
    'Approval controls', 'Full audit history'
  ];
  const plans = {
    Free:     {features:labels.slice(0,3), item_limit:5,    included_seats:1},
    Personal: {features:labels.slice(0,6), item_limit:null, included_seats:1},
    Family:   {features:labels.slice(0,7), item_limit:null, included_seats:5},
    Business: {features:labels.slice(),    item_limit:null, included_seats:5}
  };
  // Cashbook access follows the individual, independently of the catalogue's
  // workspace feature flags. A Business seat alone does not grant it.
  const cashbook = 'Personal Cashbook';
  labels.push(cashbook);
  const reportFeatures = new Set(['Advanced reports', 'CSV export', 'Print and PDF reports']);
  const reportsTrial = 'Free includes 30 days of Reports from signup. Existing Free users get 30 days from the launch of the Reports trial. View spending trends, export payment history to CSV, print or save reports as PDFs. After the trial, upgrade to Personal to keep using Reports in your Personal workspace. Your Dashboard, payment history and receipts stay available. A paid plan expiring does not restart the trial.';
  const cashbookTrial = 'Free includes 30 days of Cashbook from signup. Existing Free users get 30 days from the launch of the trial. There’s no automatic charge. After the trial, you can still view balances and history. To make changes or run Cashbook reports, you need a paid Personal plan or membership in an active Family workspace.';
  function featureRows(plan, features, display) {
    if (Array.isArray(display)) return display.filter(row => row.visible !== false);
    const standard = defaultRows(plan, features);
    for (const label of new Set(features)) {
      if (label && !labels.includes(label)) standard.push({label, available:true, scope:''});
    }
    return standard;
  }
  function defaultRows(plan, features) {
    const included = new Set(features);
    return labels.map(label => {
      if (label === cashbook) {
        const scope = plan === 'Free' ? '30-day trial from signup' : plan === 'Family' ? 'Private for each member' : '';
        return {label, available:['Free','Personal','Family'].includes(plan), scope};
      }
      if (plan === 'Free' && reportFeatures.has(label)) {
        return {label, available:true, scope:'30-day trial from signup'};
      }
      return {label, available:included.has(label), scope:''};
    });
  }
  function paymentInstructionsUrl(plan, cycle, currency) {
    const params = new URLSearchParams({topic:'Sales', request:'payment-instructions'});
    if (plan) params.set('plan',plan);
    if (cycle) params.set('cycle',cycle);
    if (currency) params.set('currency',currency);
    return '/contact?' + params;
  }
  const paidActivation = 'Review your invoice summary and get payment instructions before you pay outside Mushavo. Submit your payment reference. Paid access starts when the team approves the payment.';
  const annualNotice = {price:'Annual only',term:'Available with an annual subscription only.',action:'View annual pricing'};
  function escapeText(value) {
    return String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
      .replaceAll('"','&quot;').replaceAll("'",'&#39;');
  }
  function planFeatures(name, features, display) {
    return featureRows(name, features, display).map(({label, available, scope}) => {
      return `<li data-feature="${escapeText(label)}" data-included="${available}">
        <span class="feature-symbol" aria-hidden="true">${available ? '✓' : '×'}</span>
        <span><span class="plan-feature-label">${escapeText(label)}</span><span class="pub-sr-only"> — ${available ? 'Included' : 'Not included'}</span>${scope ? `<small class="plan-scope">${escapeText(scope)}</small>` : ''}</span>
      </li>`;
    }).join('');
  }

  function planLimit(limit) {
    return limit === null ? 'Unlimited' : String(limit);
  }

  function planCard(name, description) {
    const plan = plans[name];
    const free = name === 'Free';
    return `<article class="plan-card${free ? ' plan-free' : ''}" id="${name.toLowerCase()}" data-plan="${name}" aria-labelledby="plan-title-${name}">
      <header><h2 id="plan-title-${name}">${name}</h2><p class="plan-description">${description}</p></header>
      <div class="plan-quote"><div class="plan-amount" data-price>Check availability</div><p class="plan-term" data-term></p></div>
      <div class="plan-choice">${!free ? `<p id="activation-${name}" class="plan-activation" hidden>${paidActivation}</p>` : ''}
        <a class="btn ${free ? 'dark' : ''}" data-plan-cta hidden aria-disabled="true"${!free ? ` aria-describedby="activation-${name}"` : ''}></a>${name==='Business' ? `<button type="button" class="btn" data-annual-pricing hidden>${annualNotice.action}</button>` : ''}</div>
      <dl class="plan-limits">
        <div><dt>Active schedules</dt><dd data-plan-limit>${planLimit(plan.item_limit)}</dd></div>
        <div><dt>Included people</dt><dd data-plan-seats>${name==='Business'?'—':plan.included_seats}</dd></div>
      </dl>
      <ul class="plan-features" aria-label="${name} plan features" data-plan-features="${name}"></ul>
    </article>`;
  }

  function grid() {
    return `<section aria-label="Plan prices and features">
      <div class="price-controls"><div class="period-choices"><fieldset><legend>Billing period</legend>
        <div class="segmented"><label><input type="radio" name="cycle" value="Monthly" checked><span>Monthly</span></label>
        <label><input type="radio" name="cycle" value="Annual"><span>Annual</span></label></div></fieldset></div>
        <label data-billing-currency hidden>Billing currency<select name="currency" disabled></select></label>
      </div>
      <div class="plan-comparison-tools">
        <div class="price-feedback"><span role="status" data-price-status></span><button type="button" data-retry-prices hidden>Retry prices</button></div>
        <div class="feature-key" role="group" aria-label="Feature symbols"><span><i class="feature-symbol" aria-hidden="true">✓</i> Included</span><span><i class="feature-symbol" data-excluded aria-hidden="true">×</i> Not included</span></div>
      </div>
      <noscript>Enable JavaScript to check current plans and prices, or <a href="/contact?topic=Sales">ask the team</a>.</noscript>
      <div class="plan-grid" id="plans">
        ${planCard('Free', 'Track bills, record payments and keep receipts. Try Reports and Personal Cashbook for 30 days from signup.')}
        ${planCard('Personal', 'Track a longer list of bills, review spending in your Cashbook and prepare reports for your records.')}
        ${planCard('Family', 'Assign household bills to family members and record who paid. Each person keeps a separate Personal Cashbook.')}
        ${planCard('Business', 'Manage supplier bills, review team spending requests and follow each approval through to payment.')}
      </div>
    </section>`;
  }

  function hasPublishedPrice(row) {
    if (!row.id || !row.plan || row.plan==='Free' || annualOnly(row.plan,row.cycle) || row.active===false || !currencies.has(row.currency)) return false;
    try { return minorUnits(row.amount,row.currency)>0n; }
    catch { return false; }
  }

  function selectedPricing(document, rows, publicPlanDetails, preferredBillingCurrency) {
    const cycle = document.querySelector('input[name="cycle"]:checked').value;
    const select = document.querySelector('.price-controls select[name="currency"]');
    const codes = [...new Set(rows.filter(p=>publicPlanDetails.get(p.plan)?.available === true && p.cycle===cycle && hasPublishedPrice(p)).map(p=>p.currency))].sort();
    const chosen = codes.includes(preferredBillingCurrency) ? preferredBillingCurrency : codes.includes('USD') ? 'USD' : codes[0];
    const options = codes.map(code=>`<option value="${code}"${code===chosen?' selected':''}>${safe(currencyLabel(code))}</option>`).join('');
    if (select.dataset.codes !== codes.join(' ')) {
      select.innerHTML = options;
      select.dataset.codes = codes.join(' ');
    }
    if (chosen) select.value = chosen;
    select.disabled = !chosen;
    select.closest('label').hidden = !chosen;
    return {cycle,currency:chosen||'USD',available:Boolean(chosen),billingFallback:chosen!==preferredBillingCurrency};
  }
  function priceText(amount, currency) {
    return formattedAmount(amount,currency,'symbol',true,currency==='USD'?'en-US':currencyLocale);
  }

  function planOffer(plan, selection, catalogue, signedIn, publicPlanDetails, preferredBillingCurrency, publicPriceState) {
    const unavailable = (price,term='') => ({price,term,label:price,href:null});
    if (!publicPlanDetails.has(plan)) {
      return unavailable(publicPriceState === 'loading' ? 'Checking…' : 'Unavailable');
    }
    const prices = catalogue.filter(row=>row.plan===plan && hasPublishedPrice(row));
    if (publicPlanDetails.get(plan)?.available !== true) {
      return plan !== 'Free' && !prices.length ? unavailable('Coming soon')
        : unavailable('Unavailable','Closed to new signups.');
    }
    if (annualOnly(plan,selection.cycle)) {
      const {price,term} = planComparison.annualNotice;
      const annual = prices.filter(row=>row.cycle==='Annual');
      const currency = selection.billingFallback ? preferredBillingCurrency : selection.currency;
      const annualPrice = annual.find(row=>row.currency===currency) ||
        annual.find(row=>row.currency===selection.currency) || annual[0];
      return {...unavailable(price,term),annualPrice};
    }
    const pilot=globalThis.MUSHAVO_CONFIG?.dualAccounts===true && globalThis.MUSHAVO_CONFIG?.businessOnboarding===true;
    const separateBusiness=pilot && signedIn && typeof session!=='undefined' && session?.accountType==='business';
    const signupParams = new URLSearchParams({plan, cycle:selection.cycle});
    if (selection.available!==false && !selection.billingFallback) signupParams.set('currency',selection.currency);
    if (plan === 'Free') {
      return {
        price: priceText(0, selection.currency),
        term: 'No subscription payment',
        label: separateBusiness?'Use a Personal account':signedIn ? 'Open my workspace' : 'Start tracking for free',
        href: signedIn && !separateBusiness ? '/workspace' : '/signup.html?' + signupParams
      };
    }
    const listed = prices.find(row=>row.cycle===selection.cycle && row.currency===selection.currency);
    if (!listed) {
      return unavailable('Coming soon', prices.length ? 'Try a different billing period or currency.' : '');
    }
    signupParams.set('price', listed.id);
    let label='Choose '+plan, href;
    if(pilot && plan==='Business') {
      signupParams.set('business','create');
      label=separateBusiness?'Start a company':'Create Business account';
      href=separateBusiness?'/workspace/?business=create&price='+encodeURIComponent(listed.id):'/signup.html?'+signupParams;
    } else if(separateBusiness) {
      label='Use a Personal account';
      href='/signup.html?'+signupParams;
    } else href=signedIn?'/workspace?tab=Subscription&price='+encodeURIComponent(listed.id):'/signup.html?'+signupParams;
    const term = selection.cycle === 'Annual' ? 'total for one year' : 'for one month';
    return {
      price: priceText(listed.amount, selection.currency),
      term: `${selection.currency} · ${term}`,
      label,href
    };
  }

  function renderPricing(document, rows, publicPlanDetails, preferredBillingCurrency, publicPriceState, signedIn, preview=false) {
    const selection = selectedPricing(document, rows, publicPlanDetails, preferredBillingCurrency);
    document.querySelectorAll('[data-plan]').forEach(card => {
      const name = card.dataset.plan;
      const detail = publicPlanDetails.get(name);
      const list = card.querySelector('[data-plan-features]');
      if (detail) {
        list.innerHTML = planFeatures(name, detail.features, detail.display_features);
        card.querySelector('[data-plan-limit]').textContent = planLimit(detail.item_limit);
      } else list.innerHTML = '';
      const offer = planOffer(name, selection, rows, signedIn, publicPlanDetails, preferredBillingCurrency, publicPriceState);
      if (!detail && name==='Business') {
        card.querySelector('[data-plan-seats]').textContent = publicPriceState==='loading'?'Checking…':'Unavailable';
      } else if (detail) {
        const price = offer.annualPrice || rows.find(p=>p.plan===name && p.cycle===selection.cycle && p.currency===selection.currency);
        card.querySelector('[data-plan-seats]').textContent = String(price?.included_seats ?? detail.included_seats);
      }
      const annual = card.querySelector('[data-annual-pricing]');
      if (annual) {
        annual.hidden = !offer.annualPrice;
        annual.dataset.currency = offer.annualPrice?.currency || '';
      }
      const price = card.querySelector('[data-price]');
      price.textContent = offer.price;
      price.style.setProperty('--price-characters', String(offer.price.length));
      card.querySelector('[data-term]').textContent = offer.term;
      const link = card.querySelector('[data-plan-cta]');
      if (offer.href && !preview) link.href = offer.href;
      else link.removeAttribute('href');
      if (preview) link.setAttribute('inert','');
      else link.removeAttribute('inert');
      if (offer.href) link.removeAttribute('aria-disabled');
      else link.setAttribute('aria-disabled','true');
      link.hidden = !offer.href;
      link.textContent = offer.label;
      const activation = card.querySelector('.plan-activation');
      if (activation) activation.hidden = !offer.href;
    });
    const feedback = document.querySelector('[data-price-status]');
    document.querySelector('[data-retry-prices]').hidden = publicPriceState !== 'error';
    if (publicPriceState === 'loading') {
      feedback.textContent = 'Checking published prices…';
    } else if (publicPriceState === 'error') {
      feedback.textContent = 'Plan prices and features couldn’t load. Please retry.';
    } else {
      feedback.textContent = selection.available
        ? `Showing ${selection.cycle.toLowerCase()} prices in ${selection.currency}.`
        : `No ${selection.cycle.toLowerCase()} prices are available.`;
    }
  }

  return {labels, plans, featureRows, planFeatures, planLimit, grid, planOffer, renderPricing, hasPublishedPrice, priceText,
    paidActivation, paymentInstructionsUrl, annualNotice, cashbookTrial, reportsTrial};
})();

if (typeof module !== 'undefined' && module.exports) module.exports = planComparison;

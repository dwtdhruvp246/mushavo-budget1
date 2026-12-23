'use strict';

const publicPlans = ['Free', 'Personal', 'Family', 'Business'];
let publicCatalogue = null;
let publicPlanDetails = new Map();
let publicPriceState = 'idle';
let preferredBillingCurrency = 'USD';
let demoStep = 0;

function publicPlanOpen(name) {
  return publicPlanDetails.get(name)?.available === true;
}

function hasPublishedPrice(row) {
  if (!row.id || !row.plan || row.plan==='Free' || annualOnly(row.plan,row.cycle) || row.active===false || !currencies.has(row.currency)) return false;
  try { return minorUnits(row.amount,row.currency)>0n; }
  catch { return false; }
}

function selectedPricing(rows) {
  const cycle = document.querySelector('input[name="cycle"]:checked').value;
  const select = document.querySelector('.price-controls select[name="currency"]');
  const codes = [...new Set(rows.filter(p=>publicPlanOpen(p.plan) && p.cycle===cycle && hasPublishedPrice(p)).map(p=>p.currency))].sort();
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

function planOffer(plan, selection, catalogue, signedIn) {
  const unavailable = (price,term='') => ({price,term,label:price,href:null});
  if (!publicPlanDetails.has(plan)) {
    return unavailable(publicPriceState === 'loading' ? 'Checking…' : 'Unavailable');
  }
  const prices = catalogue.filter(row=>row.plan===plan && hasPublishedPrice(row));
  if (!publicPlanOpen(plan)) {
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
  const signupParams = new URLSearchParams({plan, cycle:selection.cycle});
  if (selection.available!==false && !selection.billingFallback) signupParams.set('currency',selection.currency);
  if (plan === 'Free') {
    return {
      price: priceText(0, selection.currency),
      term: 'No subscription payment',
      label: signedIn ? 'Open my workspace' : 'Start tracking for free',
      href: signedIn ? '/workspace' : '/signup.html?' + signupParams
    };
  }
  const listed = prices.find(row=>row.cycle===selection.cycle && row.currency===selection.currency);
  if (!listed) {
    return unavailable('Coming soon', prices.length ? 'Try a different billing period or currency.' : '');
  }
  signupParams.set('price', listed.id);
  const term = selection.cycle === 'Annual' ? 'total for one year' : 'for one month';
  return {
    price: priceText(listed.amount, selection.currency),
    term: `${selection.currency} · ${term}`,
    label: 'Choose ' + plan,
    href: signedIn ? '/workspace?tab=Subscription&price=' + encodeURIComponent(listed.id) : '/signup.html?' + signupParams
  };
}

function updatePricingView() {
  const rows = publicCatalogue || [];
  const selection = selectedPricing(rows);
  document.querySelectorAll('[data-plan]').forEach(card => {
    const name = card.dataset.plan;
    const detail = publicPlanDetails.get(name);
    const offer = planOffer(name, selection, rows, Boolean(session));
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
    if (offer.href) {
      link.href = offer.href;
      link.removeAttribute('aria-disabled');
    } else {
      link.removeAttribute('href');
      link.setAttribute('aria-disabled','true');
    }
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
    feedback.textContent = 'Showing standard plan features. Live prices and limits couldn’t load.';
  } else {
    feedback.textContent = selection.available
      ? `Showing ${selection.cycle.toLowerCase()} prices in ${selection.currency}.`
      : `No ${selection.cycle.toLowerCase()} prices are available.`;
  }
}

function updateHomePrices(rows) {
  const quotes = [];
  for (const plan of publicPlans) {
    if (plan==='Free' || !publicPlanOpen(plan)) continue;
    const offered = rows.filter(row=>row.currency==='USD' && row.plan===plan && hasPublishedPrice(row));
    const price = offered.find(row=>row.cycle==='Monthly') || offered[0];
    if (price) {
      const unit = price.cycle === 'Annual' ? 'year' : 'month';
      quotes.push(`${plan} ${priceText(price.amount, 'USD')} USD per ${unit}`);
    }
  }
  document.querySelector('[data-home-prices]').textContent = quotes.join(' · ');
  const free = publicPlanOpen('Free');
  document.querySelector('[data-free-note]').hidden = !free;
  for (const link of document.querySelectorAll('[data-home-start]')) {
    const demo = link.hasAttribute('data-pointer-effect');
    link.href = free ? '/signup.html?plan=Free' : demo ? '#bill-example' : '/pricing?currency=USD';
    link.querySelector('span').textContent = free ? 'Start tracking for free' : demo ? 'Try a sample bill' : 'Choose a plan';
  }
}

function renderPublicOffers() {
  const header = document.querySelector('[data-create-account]');
  if (header) {
    const free = publicPlanOpen('Free');
    header.href = free ? '/signup.html' : loc()==='/pricing' ? '#plans' : '/pricing';
    header.textContent = free ? 'Create account' : 'Choose a plan';
  }
  if (loc()==='/pricing') updatePricingView();
  if (loc()==='/') updateHomePrices(publicCatalogue || []);
}

async function loadPublicCatalogue() {
  if (publicPriceState === 'loading') return;
  publicPriceState = 'loading';
  publicCatalogue = null;
  publicPlanDetails.clear();
  renderPublicOffers();
  try {
    const catalogue = await api(q('rpc/public_plan_comparison'), {method:'POST', token:null, body:{}});
    const details = new Map(catalogue.plans.map(plan=>[plan.plan,plan]));
    if (!publicPlans.every(name=>typeof details.get(name)?.available==='boolean')) throw Error('Incomplete catalogue');
    const rows = catalogue.prices.map(price=>({...price,amount:price.decimal_value ?? price.amount})).filter(hasPublishedPrice);
    for (const card of document.querySelectorAll('[data-plan]')) {
      const plan = details.get(card.dataset.plan);
      card.querySelector('[data-plan-features]').innerHTML = publicSite.planFeatures(plan.plan, plan.features);
      card.querySelector('[data-plan-limit]').textContent = publicSite.planLimit(plan.item_limit);
    }
    publicPlanDetails = details;
    publicCatalogue = rows;
    publicPriceState = 'ready';
  } catch {
    publicPriceState = 'error';
  }
  // Read the controls again in case the visitor changed the period while waiting.
  renderPublicOffers();
}

// A restored history page can contain links from before the admin switched a plan off.
globalThis.addEventListener?.('pageshow', event=>{
  if (event.persisted && ['/', '/pricing'].includes(loc())) loadPublicCatalogue();
});

function setDemoStep(nextStep) {
  demoStep = nextStep;
  const state = publicSite.demoSteps[demoStep];
  const remaining = publicSite.demoDue - state.recorded;
  const demo = document.getElementById('bill-example');
  demo.querySelector('[data-demo-status]').textContent = state.status;
  demo.querySelector('[data-demo-status]').dataset.state = String(demoStep);
  demo.querySelector('[data-demo-paid]').textContent = publicSite.usd(state.recorded);
  demo.querySelector('[data-demo-balance]').textContent = publicSite.usd(remaining);
  demo.querySelector('.demo-progress').value = state.recorded;
  demo.querySelector('#demo-hint').textContent = state.hint;
  demo.querySelector('[data-demo-next]').textContent = state.button;
  demo.querySelector('[data-demo-announcement]').textContent =
    `${state.status}. Recorded ${publicSite.usd(state.recorded)}. Remaining ${publicSite.usd(remaining)} USD.`;
}

function showContactTopic(fields) {
  const needsCountry = fields.topic.value === 'Country availability';
  fields.country.disabled = !needsCountry;
  fields.country.required = needsCountry;
  fields.country.closest('label').hidden = !needsCountry;
  document.getElementById('topic-hint').textContent = publicSite.topics[fields.topic.value];
}

function initialiseContact(params) {
  const form = document.querySelector('[data-form="contact"]');
  const fields = form.elements;
  const topic = params.get('topic');
  if (Object.hasOwn(publicSite.topics, topic)) fields.topic.value = topic;
  showContactTopic(fields);
  const plan = params.get('plan');
  if (topic === 'Sales' && !fields.message.value) {
    const cycle = params.get('cycle');
    const currency = params.get('currency');
    const terms = ['Monthly', 'Annual'].includes(cycle) ? ' with ' + cycle.toLowerCase() + ' billing' : '';
    const units = currencies.has(currency) ? ' in ' + currency : '';
    if (params.get('request') === 'payment-instructions') {
      const offer = publicPlans.includes(plan) ? 'the ' + plan + ' plan' + terms + units : 'my subscription quote';
      fields.message.value = 'Please send me the payment instructions for ' + offer + '.';
    } else if (publicPlans.includes(plan)) {
      fields.message.value = plan === 'Business'
        ? 'I’d like to ask about Business availability for my team' + terms + units + '.'
        : `Could you quote the ${plan} plan${terms}${units}?`;
    }
  }
  document.getElementById('count').textContent = fields.message.value.length + ' / 5,000';
}

function confirmEnquiry(form, values) {
  const card = form.closest('.contact-form-card');
  card.innerHTML = `<h2 id="enquiry-title" tabindex="-1">Enquiry received</h2>
    <p>Your <strong>${safe(values.topic.toLowerCase())}</strong> enquiry has reached the Mushavo team.
    Any follow-up will go to <strong>${displayText(values.email)}</strong>.</p>
    <div class="pub-actions"><a class="btn dark" href="/">Return home</a><a class="pub-link" href="/contact">Send another enquiry</a></div>`;
  card.querySelector('h2').focus();
}

async function showPublicPage(path) {
  const prerendered = document.getElementById('public-content');
  if (prerendered?.dataset.publicPage !== path || session) {
    root.innerHTML = publicSite.render(path, Boolean(session), Boolean(session?.appAccess?.staff_role));
  }
  document.title = publicSite.pages[path].title;
  if (path==='/terms' || path==='/privacy') globalThis.policyReview?.mount(document.querySelector('.policy-body'),true);
  if (typeof initialisePublicMotion === 'function') initialisePublicMotion();
  const params = new URLSearchParams(location.search);
  if (path === '/contact') initialiseContact(params);
  if (path === '/pricing') {
    const currency = params.get('currency');
    const cycle = params.get('cycle');
    preferredBillingCurrency = currencies.has(currency) ? currency : 'USD';
    if (['Monthly', 'Annual'].includes(cycle)) document.querySelector(`.price-controls input[value="${cycle}"]`).checked = true;
  }
  if (location.hash && !location.hash.includes('=')) document.getElementById(location.hash.slice(1))?.scrollIntoView();
  if (path === '/pricing' || path === '/') await loadPublicCatalogue();
}

document.addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!button) return;
  if (button.hasAttribute('data-demo-next')) setDemoStep((demoStep + 1) % publicSite.demoSteps.length);
  if (button.hasAttribute('data-retry-prices')) loadPublicCatalogue();
  if (button.hasAttribute('data-annual-pricing') && !button.hidden) {
    preferredBillingCurrency = button.dataset.currency;
    document.querySelector('.price-controls input[value="Annual"]').checked = true;
    updatePricingView();
    document.querySelector('#business [data-plan-cta][href]')?.focus({preventScroll:true});
  }
});

document.addEventListener('change', event => {
  const target = event.target;
  if (target.closest('.price-controls')) {
    if (target.name==='currency') preferredBillingCurrency=target.value;
    updatePricingView();
  }
  if (target.name === 'topic' && target.closest('[data-form="contact"]')) {
    showContactTopic(target.form.elements);
  }
});

document.addEventListener('input', event => {
  if (event.target.name !== 'message') return;
  const counter = document.querySelector('#count');
  if (counter) counter.textContent = event.target.value.length + ' / 5,000';
});
const contactAttempts = new WeakMap();
pageForms.set('contact', async (_type, values, contactForm) => {
  const enquiry = {
    email:values.email.trim(), message:values.message.trim(), topic:values.topic || 'Support',
    name:values.name?.trim() || null,
    country:values.topic==='Country availability' ? values.country?.trim() : null
  };
  if (enquiry.topic==='Country availability' && !enquiry.country) throw Error('Enter your country or region.');
  if (enquiry.message.length < 10) throw Error('Please describe your question in at least 10 characters.');
  // Keep a lost response from creating another message while this form is open.
  const draft = JSON.stringify(enquiry);
  let attempt = contactAttempts.get(contactForm);
  if (!attempt || attempt.draft !== draft) {
    attempt = {draft, id:crypto.randomUUID()};
    contactAttempts.set(contactForm,attempt);
  }
  try {
    await api(q('rpc/submit_contact'), {method:'POST', token:null, body:{
      p_request_id:attempt.id, p_email:enquiry.email, p_message:enquiry.message,
      p_topic:enquiry.topic, p_name:enquiry.name, p_country:enquiry.country
    }});
  } catch (error) {
    if ([400,413,429].includes(error.status)) throw error;
    throw Error('We couldn’t confirm delivery. Your message is still here. Please try again.');
  }
  confirmEnquiry(contactForm, enquiry);
});

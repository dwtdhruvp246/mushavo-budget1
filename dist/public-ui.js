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

function hasPublishedPrice(row) { return planComparison.hasPublishedPrice(row); }
function priceText(amount, currency) { return planComparison.priceText(amount,currency); }
function planOffer(plan, selection, catalogue, signedIn) {
  return planComparison.planOffer(plan,selection,catalogue,signedIn,publicPlanDetails,preferredBillingCurrency,publicPriceState);
}
function updatePricingView() {
  planComparison.renderPricing(document,publicCatalogue || [],publicPlanDetails,preferredBillingCurrency,publicPriceState,Boolean(session));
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
    const free = publicPlanOpen('Free') || (globalThis.MUSHAVO_CONFIG?.dualAccounts===true &&
      globalThis.MUSHAVO_CONFIG?.businessOnboarding===true);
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
    // On a phone the earlier plans grow when the live feature lists arrive.
    // Resolve the destination against the final layout unless the visitor
    // has already taken over navigation while the catalogue was loading.
    const hash=location.hash;
    if (!hash || hash.includes('=')) return loadPublicCatalogue();
    const input=new AbortController();
    const cancel=()=>input.abort();
    for (const type of ['wheel','touchstart','keydown','pointerdown'])
      window.addEventListener(type,cancel,{signal:input.signal,passive:true});
    try {
      await loadPublicCatalogue();
      if (!input.signal.aborted && location.hash===hash) {
        document.getElementById(hash.slice(1))?.scrollIntoView({block:'start',behavior:'instant'});
      }
    } finally { cancel(); }
    return;
  }
  if (location.hash && !location.hash.includes('=')) document.getElementById(location.hash.slice(1))?.scrollIntoView();
  if (path === '/') await loadPublicCatalogue();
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

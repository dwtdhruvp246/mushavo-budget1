'use strict';

const publicPlans = ['Free', 'Personal', 'Family', 'Business'];
let publicCatalogue = null;
let publicPriceState = 'idle';
let demoStep = 0;

function selectedPricing() {
  return {
    cycle: document.querySelector('input[name="cycle"]:checked').value,
    currency: document.querySelector('.price-controls select[name="currency"]').value
  };
}

function priceText(amount, currency) {
  return new Intl.NumberFormat(currency === 'USD' ? 'en-US' : 'en-ZA', {
    style: 'currency', currency,
    minimumFractionDigits: Number.isInteger(Number(amount)) ? 0 : 2,
    maximumFractionDigits: 2
  }).format(amount);
}

function planOffer(plan, selection, catalogue, signedIn) {
  const params = new URLSearchParams({plan, cycle: selection.cycle, currency: selection.currency});
  if (plan === 'Free') {
    return {
      price: priceText(0, selection.currency),
      term: `${selection.currency} · No subscription payment`,
      label: signedIn ? 'Open my workspace' : 'Start tracking for free',
      href: signedIn ? '/workspace' : '/signup.html?' + params
    };
  }
  const listed = catalogue.find(row => row.plan === plan && row.cycle === selection.cycle && row.currency === selection.currency);
  if (plan === 'Business' || !listed) {
    params.set('topic', 'Sales');
    return {
      price: 'Price on request',
      term: `${selection.currency} · ${selection.cycle} billing`,
      label: 'Ask about ' + plan,
      href: '/contact?' + params
    };
  }
  params.set('price', listed.id);
  const term = selection.cycle === 'Annual' ? 'total for one year' : 'for one month';
  return {
    price: priceText(listed.amount, selection.currency),
    term: `${selection.currency} · ${term}`,
    label: 'Choose ' + plan,
    href: signedIn ? '/workspace?tab=Subscription&price=' + encodeURIComponent(listed.id) : '/signup.html?' + params
  };
}

function updatePricingView() {
  const selection = selectedPricing();
  const rows = publicCatalogue || [];
  document.querySelectorAll('[data-plan]').forEach(card => {
    const offer = planOffer(card.dataset.plan, selection, rows, Boolean(session));
    if (card.dataset.plan !== 'Business') {
      card.querySelector('[data-price]').textContent = offer.price;
      card.querySelector('[data-term]').textContent = offer.term;
    }
    const link = card.querySelector('[data-plan-cta]');
    link.href = offer.href;
    link.textContent = offer.label;
  });
  const feedback = document.querySelector('[data-price-status]');
  document.querySelector('[data-retry-prices]').hidden = publicPriceState !== 'error';
  if (publicPriceState === 'loading') {
    feedback.textContent = 'Checking published prices…';
  } else if (publicPriceState === 'error') {
    feedback.textContent = 'Prices couldn’t load. Retry or ask the team for a quote.';
  } else {
    const published = rows.some(row => row.plan !== 'Business' && row.currency === selection.currency && row.cycle === selection.cycle);
    feedback.textContent = published
      ? `Showing ${selection.cycle.toLowerCase()} prices in ${selection.currency}.`
      : `Ask for a quote for ${selection.cycle.toLowerCase()} billing in ${selection.currency}.`;
  }
}

function updateHomePrices(rows) {
  const quotes = [];
  for (const plan of ['Personal', 'Family']) {
    const offered = rows.filter(row => row.currency === 'USD' && row.plan === plan);
    const price = offered.find(row => row.cycle === 'Monthly') || offered[0];
    if (price) {
      const unit = price.cycle === 'Annual' ? 'year' : 'month';
      quotes.push(`${plan} ${priceText(price.amount, 'USD')} USD per ${unit}`);
    }
  }
  const preview = document.querySelector('[data-home-prices]');
  if (preview && quotes.length) preview.textContent = quotes.join(' · ');
}

async function loadPublicCatalogue() {
  if (publicPriceState === 'loading') return;
  publicPriceState = 'loading';
  if (loc() === '/pricing') updatePricingView();
  try {
    publicCatalogue = await read('prices', '&active=eq.true');
    publicPriceState = 'ready';
  } catch {
    publicPriceState = 'error';
  }
  // Read the controls after the request in case the visitor has changed currency.
  if (loc() === '/pricing') updatePricingView();
  if (loc() === '/' && publicCatalogue) updateHomePrices(publicCatalogue);
}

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

function initialiseContact(params) {
  const form = document.querySelector('[data-form="contact"]');
  const fields = form.elements;
  const topic = params.get('topic');
  if (Object.hasOwn(publicSite.topics, topic)) fields.topic.value = topic;
  document.getElementById('topic-hint').textContent = publicSite.topics[fields.topic.value];
  const plan = params.get('plan');
  if (topic === 'Sales' && publicPlans.includes(plan) && !fields.message.value) {
    const cycle = params.get('cycle');
    const currency = params.get('currency');
    const terms = ['Monthly', 'Annual'].includes(cycle) ? ' with ' + cycle.toLowerCase() + ' billing' : '';
    const units = ['USD', 'ZAR'].includes(currency) ? ' in ' + currency : '';
    fields.message.value = plan === 'Business'
      ? 'I’d like to ask about Business availability for my team' + terms + units + '.'
      : `Could you quote the ${plan} plan${terms}${units}?`;
  }
  document.getElementById('count').textContent = fields.message.value.length + ' / 5,000';
}

function confirmEnquiry(form, values) {
  const card = form.closest('.contact-form-card');
  card.innerHTML = `<h2 tabindex="-1">Enquiry received</h2>
    <p>Your <strong>${safe(values.topic.toLowerCase())}</strong> enquiry has reached the Mushavo team.
    Any follow-up will go to <strong>${safe(values.email)}</strong>.</p>
    <div class="pub-actions"><a class="btn dark" href="/">Return home</a><a class="pub-link" href="/contact">Send another enquiry</a></div>`;
  card.querySelector('h2').focus();
}

async function showPublicPage(path) {
  const prerendered = document.getElementById('public-content');
  if (prerendered?.dataset.publicPage !== path || session) {
    root.innerHTML = publicSite.render(path, Boolean(session), Boolean(session?.appAccess?.staff_role));
  }
  document.title = publicSite.pages[path].title;
  const params = new URLSearchParams(location.search);
  if (path === '/contact') initialiseContact(params);
  if (path === '/pricing') {
    const currency = params.get('currency');
    const cycle = params.get('cycle');
    if (['USD', 'ZAR'].includes(currency)) document.querySelector('.price-controls select').value = currency;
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
});

document.addEventListener('change', event => {
  const target = event.target;
  if (target.closest('.price-controls')) updatePricingView();
  if (target.name === 'topic' && target.closest('[data-form="contact"]')) {
    document.getElementById('topic-hint').textContent = publicSite.topics[target.value];
  }
});

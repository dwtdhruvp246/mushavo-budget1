'use strict';

// Shared by the Cloudflare build and the browser so each public URL has readable HTML on first load.
const publicSite = (() => {
  const pages = {
    '/': {
      label: 'Home',
      title: 'Mushavo Budget | Track bills and record payments',
      description: 'Try a bill in US dollars, record a partial payment and see the balance change. Compare plans for your own bills, household or company.',
      content: home
    },
    '/about': {
      label: 'About',
      title: 'About Mushavo Budget | How bill tracking works',
      description: 'Follow a school fee from its due date to two recorded payments. See how receipts, household responsibilities and monthly reports fit together.',
      content: about
    },
    '/pricing': {
      label: 'Pricing',
      title: 'Plans and pricing | Mushavo Budget',
      description: 'Compare the features, schedule limits and included people on Free, Personal, Family and Business plans. See monthly and annual prices in your billing currency.',
      content: pricing
    },
    '/contact': {
      label: 'Contact',
      title: 'Contact the Mushavo Budget team',
      description: 'Ask about plans, setup, availability or renewals. Find workspace support, reset your password or send the team an enquiry.',
      content: contact
    },
    '/privacy': {
      label: 'Privacy', footerOnly: true,
      title: 'Privacy policy | Mushavo Budget',
      description: 'See who can access a receipt, how Mushavo Budget uses workspace data and how to ask for access, corrections or account deletion.',
      content: signedIn => policies().privacy(signedIn)
    },
    '/terms': {
      label: 'Terms', footerOnly: true,
      title: 'Terms of use | Mushavo Budget',
      description: 'Read the terms for recording bills, sharing workspace records, and purchasing or renewing a Mushavo Budget subscription.',
      content: () => policies().terms()
    }
  };

  const logo = '<a class="brand pub-brand" href="/" aria-label="Mushavo Budget home"><span class="pub-brand-mark" aria-hidden="true"><img src="/assets/mushavo-budget.png" width="60" height="60" alt=""></span><span>Mushavo <strong>Budget</strong></span></a>';
  const icons = {
    bill: '<path d="M5 3h14v18l-3-2-4 2-4-2-3 2zM8 8h8M8 12h5"/>',
    user: '<circle cx="12" cy="7" r="4"/><path d="M4 21v-2a8 8 0 0 1 16 0v2"/>',
    family: '<circle cx="9" cy="8" r="3"/><path d="M2 20v-2a7 7 0 0 1 14 0v2M16 5a3 3 0 0 1 0 6m1 3a6 6 0 0 1 5 6"/>',
    business: '<rect x="2" y="7" width="20" height="14" rx="3"/><path d="M8 7V4h8v3M2 12q10 6 20 0m-10 0v4"/>',
    bolt: '<path d="m13 2-9 12h7l-1 8 10-13h-7z"/>'
  };
  const topics = {
    'Support': 'What can we help you with? If something went wrong, tell us which page you were on.',
    'Sales': 'For a quote or payment instructions, include the plan, billing period and currency. For a shared plan, tell us how many people need access.',
    'Subscription renewal': 'Tell us your plan and the term you want to renew. An invoice reference is helpful if you have one.',
    'Setup help': 'What would you like to track first? A bill name and how often it comes due are enough to start.',
    'Country availability': 'Tell us which currencies or local features you would like to use.',
    'Partnership': 'Tell us about your organisation, who you work with and what you would like to do together.',
    'Privacy': 'Tell us what you would like to know or request about your information. Please leave out passwords, payment details and receipts.'
  };
  const demoDue = 120;
  const firstInstallment = 50;
  const lastInstallment = demoDue - firstInstallment;
  const usd = value => new Intl.NumberFormat('en-US', {style: 'currency', currency: 'USD'}).format(value);
  const demoSteps = [
    {recorded: 0, status: 'Preview', hint: 'Start by adding this fictional bill to the example.', button: 'Add example bill'},
    {recorded: 0, status: 'Scheduled', hint: `Imagine you paid $${firstInstallment} through your bank on June 12. Record that installment here.`, button: `Record $${firstInstallment} paid`},
    {recorded: firstInstallment, status: 'Partly paid', hint: `On June 15 you pay the other $${lastInstallment}. Add the second installment to the same bill.`, button: `Record $${lastInstallment} paid`},
    {recorded: demoDue, status: 'Paid in full', hint: 'Two installments cover the bill. Both payment dates stay in its history.', button: 'Reset example'}
  ];

  function icon(name) {
    return `<span class="pub-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${icons[name]}</svg></span>`;
  }

  function policies() {
    return typeof module !== 'undefined' && module.exports ? require('./policy-content.js') : policyContent;
  }

  function header(path, signedIn = false, staff = false) {
    const links = Object.entries(pages).filter(([,page]) => !page.footerOnly).map(([href, page]) =>
      `<a href="${href}"${href === path ? ' aria-current="page"' : ''}>${page.label}</a>`
    ).join('');
    return `<header class="top pub-header" data-public-nav><div class="wrap nav">${logo}
      <button type="button" class="pub-menu-toggle" aria-expanded="false" aria-controls="pub-menu">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M3 6h18M3 12h18M3 18h18"/><path d="M6 6l12 12M6 18L18 6"/></svg>
        Menu
      </button>
      <nav class="pub-menu" id="pub-menu" aria-label="Main navigation">
        <div class="links">${links}</div>
        <div class="actions">${staff ? '<a class="btn dark" href="/admin">Staff console</a><button data-signout>Sign out</button>' : signedIn ? '<a class="btn dark" href="/workspace">My workspace</a>' :
        '<a class="btn" href="/app.html">Sign in</a><a class="btn dark" data-create-account href="/pricing">Choose a plan</a>'}</div>
      </nav>
    </div></header>`;
  }

  function footer(withReturn = false) {
    return `<footer class="pub-footer"><div class="wrap foot">${logo}
      <nav class="links" aria-label="Footer"><a href="/about">About</a><a href="/pricing">Pricing</a><a href="/contact">Contact us</a><a href="/privacy">Privacy</a><a href="/terms">Terms</a></nav>
      </div>
      ${withReturn ? '<a class="back-to-top" href="#public-content" title="Back to top"><span>Back to top</span></a>' : ''}
    </footer>`;
  }

  function startButton(signedIn, style = 'dark') {
    const demo = style === 'mint';
    const href = signedIn ? '/workspace' : demo ? '#bill-example' : '/pricing?currency=USD';
    const label = signedIn ? 'Open my workspace' : demo ? 'Try a sample bill' : 'Choose a plan';
    const magnetic = demo ? ' data-pointer-effect="magnetic"' : '';
    return `<a class="btn ${style}" href="${href}"${magnetic}${signedIn ? '' : ' data-home-start'}><span>${label}</span></a>`;
  }

  function demoCard() {
    const first = demoSteps[0];
    return `<div data-pointer-effect="tilt"><div class="pub-preview">
    <article class="demo-receipt" id="bill-example" aria-labelledby="demo-bill-name">
      <header class="receipt-top"><div><p>Try a sample bill · USD</p><h2 id="demo-bill-name">Electricity bill</h2></div>
        <span class="demo-status" data-demo-status>${first.status}</span>
      </header>
      <dl class="receipt-amounts">
        <div><dt>Amount due</dt><dd>${usd(demoDue)}</dd></div>
        <div><dt>Recorded payments</dt><dd data-demo-paid>${usd(first.recorded)}</dd></div>
        <div class="receipt-balance" data-pointer-effect="spotlight">
          <dt>Remaining</dt><dd data-demo-balance>${usd(demoDue)}</dd>
          <dd class="receipt-due">${icon('bolt')}Due June 15</dd>
          <dd class="receipt-progress"><progress class="demo-progress" aria-label="Amount recorded against the bill" max="${demoDue}" value="0"></progress></dd>
        </div>
      </dl>
      <p class="demo-hint" id="demo-hint">${first.hint}</p>
      <button class="dark full" type="button" data-demo-next aria-describedby="demo-hint">${first.button}</button>
      <span class="pub-sr-only" role="status" data-demo-announcement></span>
    </article></div></div>`;
  }

  function home(signedIn) {
    return `<section class="home-intro">
      <div class="home-copy">
        <p class="pub-kicker">Bill tracking and payment history</p>
        <h1>Track your bills.<br><em>See what’s left.</em></h1>
        <p>A bank receipt tells you what you paid. Mushavo shows which bill it covered, what’s still due and when the next one comes around.</p>
        <ul class="pub-categories" aria-label="Workspace types">
          <li>${icon('user')}Personal</li><li>${icon('family')}Family</li><li>${icon('business')}Business</li>
        </ul>
        <div class="pub-actions">${startButton(signedIn, 'mint')}<a class="btn" href="/pricing?currency=USD">Compare plans</a></div>
        <p class="hero-note" data-free-note hidden>Personal Free includes up to five active bill schedules. No card needed to sign up.</p>
      </div>
      ${demoCard()}
    </section>
    <section class="pub-section month-feature" aria-labelledby="month-heading" data-reveal>
      <div class="feature-copy"><p class="section-label">Monthly overview</p><h2 id="month-heading">What still needs paying this month?</h2>
        <p>Rent might be paid in full while a school fee is only partly covered. Your dashboard shows the remaining amount on each bill. Earlier unpaid bills stay under <strong>Previous unpaid</strong>.</p>
        <p>When someone asks for proof, open the installment to find its date, payment method and any receipt you attached.</p>
        <a class="pub-link" href="/about#payment-history">See how payment history works</a>
      </div>
      <div data-pointer-effect="tilt"><figure class="month-list"><figcaption><strong>June bill check</strong><span>Example · USD</span></figcaption>
        <ul>
          <li><span class="date-tile"><small>Jun</small>08</span><div><b>Internet</b><small>Paid in full</small></div><strong>$0.00 left</strong></li>
          <li><span class="date-tile"><small>Jun</small>12</span><div><b>School fee</b><small>Partly paid</small></div><strong>$35.00 left</strong></li>
          <li><span class="date-tile"><small>Jun</small>20</span><div><b>Insurance</b><small>Upcoming</small></div><strong>$60.00 left</strong></li>
        </ul>
        <div class="month-total"><span>Remaining across these bills</span><strong>$95.00</strong></div>
      </figure></div>
    </section>
    <section class="pub-section" aria-labelledby="workspace-heading" data-reveal>
      <p class="section-label">Workspaces</p><h2 id="workspace-heading">Who looks after the bills?</h2>
      <div class="workspace-cards">
        <article>${icon('user')}<h3>Just you</h3><p>Schedule rent once, record a cash purchase when it happens and keep your receipts in your Personal workspace.</p><a class="pub-link" href="/pricing?currency=USD#personal">Explore Personal</a></article>
        <article>${icon('family')}<h3>Your household</h3><p>Give a shared bill a person responsible. If someone else pays it, credit the right family member on that payment.</p><a class="pub-link" href="/pricing?currency=USD#family">Explore Family</a></article>
        <article>${icon('business')}<h3>Your business</h3><p>Follow a team spending request through approval, a supplier bill and the amounts settled.</p><a class="pub-link" href="/pricing?currency=USD#business">Check Business availability</a></article>
      </div>
    </section>
    <section class="pub-section start-panel" aria-labelledby="start-heading" data-pointer-effect="spotlight" data-reveal>
      <div><h2 id="start-heading">Start with the next bill on your desk.</h2><p>Enter its name, due date and amount.</p>
      <p class="home-prices" data-home-prices></p></div>
      ${startButton(signedIn)}
    </section>`;
  }

  function about() {
    return `<section class="about-intro pub-section">
      <div class="about-story"><p class="section-label">About Mushavo Budget</p>
        <h1>One bill can have more than one payment date.</h1>
        <p class="pub-lede">A school fee is due on June 30. You pay part in cash before the deadline and the rest by transfer in July. A month later, which receipt belongs to which payment?</p>
        <p>Mushavo Budget keeps the original bill, each installment and its receipt together. You can look back at what happened without piecing the story together from messages and bank statements.</p>
      </div>
      <div data-pointer-effect="tilt"><figure class="history-card" id="payment-history"><figcaption>${icon('bill')}<div><strong>School fee</strong><small>Worked example · USD</small></div></figcaption>
        <dl class="history-dates">
          <div><dt>Due June 30</dt><dd><strong>$90.00 scheduled</strong><span>The full fee belongs to the June report.</span></dd></div>
          <div><dt>Paid June 28</dt><dd><strong>$30.00 in cash</strong><span>$60.00 still to pay.</span></dd></div>
          <div><dt>Paid July 3</dt><dd><strong>$60.00 by transfer</strong><span>June’s balance reaches $0.00. The transfer keeps its July date in payment history.</span></dd></div>
        </dl>
      </figure></div>
    </section>
    <section class="pub-section about-workspaces" aria-labelledby="people-heading" data-reveal>
      <div class="feature-copy"><p class="section-label">Workspace access</p><h2 id="people-heading">Who sees which bills?</h2><p>One account can open several workspaces. Each one has its own bills, people and payment history.</p></div>
      <dl class="detail-list">
        <div><dt>Your Personal workspace</dt><dd>Keep your rent and purchases here. In Cashbook you can record a payment for a Family bill assigned to you or link one you’ve already paid. If someone else paid it, you can see the payment for reference. Only your own payments reduce your balance.</dd></div>
        <div><dt>A shared Family bill</dt><dd>For example, Lebo looks after the school fee, Amina pays it and Joel enters the receipt. The bill has a responsible member. The payment records both the payer and the person who entered it.</dd></div>
        <div><dt>A Business workspace</dt><dd>A team member can request spending and an eligible colleague can review it. An approved request becomes a bill, so the company can follow the outstanding amount as it records settlements.</dd></div>
      </dl>
    </section>
    <section class="pub-section faq-layout" aria-labelledby="about-questions" data-reveal><div><p class="section-label">Common questions</p><h2 id="about-questions">Using Mushavo day to day</h2>
      <a class="pub-link" href="/#bill-example">Try the sample electricity bill</a></div>
      <div class="question-list">
        <details><summary>Where do I actually pay the bill?</summary><p>Use your usual bank, card, mobile-money provider or cash arrangement. Then choose <strong>Record payment</strong> in Mushavo and enter the amount and date. You can attach a receipt to that installment.</p></details>
        <details><summary>How do I spot a bill that’s nearly due?</summary><p>Open Dashboard, choose the month and filter by <strong>Due soon</strong> or <strong>Overdue</strong>. A partially paid bill keeps its remaining balance visible.</p></details>
        <details><summary>Can I track bills in more than one currency?</summary><p>Choose a default and as many additional currencies as you use from our 153 budgeting currencies. You can change your selection in Settings. Dashboard and Reports estimate your monthly bills in your default currency when exchange rates are available. Each bill and CSV export keeps its original currency.</p></details>
        <details><summary>Where can I ask about access?</summary><p><a href="/pricing">Compare the plans</a> for Personal and shared workspaces. For a question about your household or business, <a href="/contact?topic=Setup+help">ask the team about setup</a>.</p></details>
      </div>
    </section>`;
  }

  function comparisonData() {
    return typeof module !== 'undefined' && module.exports ? require('./plan-comparison.js') : planComparison;
  }

  function planFeatures(name, features) {
    return comparisonData().featureRows(name, features).map(({label, available, scope}) => {
      return `<li data-feature="${label}" data-included="${available}">
        <span class="feature-symbol" aria-hidden="true">${available ? '✓' : '×'}</span>
        <span><span class="plan-feature-label">${label}</span><span class="pub-sr-only"> — ${available ? 'Included' : 'Not included'}</span>${scope ? `<small class="plan-scope">${scope}</small>` : ''}</span>
      </li>`;
    }).join('');
  }

  function planLimit(limit) {
    return limit === null ? 'Unlimited' : String(limit);
  }

  function planCard(name, description) {
    const plan = comparisonData().plans[name];
    const free = name === 'Free';
    return `<article class="plan-card${free ? ' plan-free' : ''}" id="${name.toLowerCase()}" data-plan="${name}" aria-labelledby="plan-title-${name}">
      <header><h2 id="plan-title-${name}">${name}</h2><p class="plan-description">${description}</p></header>
      <div class="plan-quote"><div class="plan-amount" data-price>Check availability</div><p class="plan-term" data-term></p></div>
      <div class="plan-choice">${!free ? `<p id="activation-${name}" class="plan-activation" hidden>${comparisonData().paidActivation}</p>` : ''}
        <a class="btn ${free ? 'dark' : ''}" data-plan-cta hidden aria-disabled="true"${!free ? ` aria-describedby="activation-${name}"` : ''}></a>${name==='Business' ? `<button type="button" class="btn" data-annual-pricing hidden>${comparisonData().annualNotice.action}</button>` : ''}</div>
      <dl class="plan-limits">
        <div><dt>Active schedules</dt><dd data-plan-limit>${planLimit(plan.item_limit)}</dd></div>
        <div><dt>Included people</dt><dd data-plan-seats>${name==='Business'?'—':plan.included_seats}</dd></div>
      </dl>
      <ul class="plan-features" aria-label="${name} plan features" data-plan-features="${name}">${planFeatures(name, plan.features)}</ul>
    </article>`;
  }

  function pricing() {
    return `<header class="public-heading"><p class="section-label">Subscriptions</p><h1>Plans and pricing</h1>
      <p class="pub-lede">Choose a workspace for your own bills, a shared household budget or company spending.</p>
    </header>
    <section aria-label="Plan prices and features">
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
        ${planCard('Free', 'Track bills, record payments and keep receipts. Try Personal Cashbook for 30 days from signup.')}
        ${planCard('Personal', 'Track a longer list of bills, review spending in your Cashbook and prepare reports for your records.')}
        ${planCard('Family', 'Assign household bills to family members and record who paid. Each person keeps a separate Personal Cashbook.')}
        ${planCard('Business', 'Manage supplier bills, review team spending requests and follow each approval through to payment.')}
      </div>
    </section>
    <section class="pub-section faq-layout" data-reveal><div><p class="section-label">Common questions</p><h2>Before you choose a plan</h2><a class="pub-link" href="/contact?topic=Sales">Ask a pricing question</a></div>
      <div class="question-list">
        <details open><summary>What counts as an active schedule?</summary><p>Monthly rent counts as one active schedule even though it comes due each month. A one-off bill counts while it is open. A purchase you enter as already paid goes into history and uses zero active schedule slots.</p></details>
        <details><summary>What happens after my Cashbook trial?</summary><p>${comparisonData().cashbookTrial}</p></details>
        <details><summary>When does a paid plan start?</summary><p>In <strong>Subscription</strong>, open your quote to see the amount due. Follow the payment instructions or use the link on the quote to request them. Paid access starts when the team approves your payment. Your receipt appears in invoice history.</p></details>
        <details><summary>How many people can join my Family?</summary><p>The owner, active members and pending invitations each use a place. Include your household size in a <a href="/contact?topic=Sales&amp;plan=Family">Family pricing enquiry</a> so the team can confirm the places in your quote.</p></details>
      </div>
    </section>`;
  }

  function contact(signedIn) {
    return `<header class="public-heading"><p class="section-label">Help and enquiries</p><h1>Contact the Mushavo team</h1>
      <p class="pub-lede">Ask about tracking your first bill, choosing a plan or setting up a shared workspace. You can send an enquiry here before you have an account.</p>
    </header>
    <div class="contact-layout">
      <section class="contact-form-card" aria-labelledby="enquiry-title"><h2 id="enquiry-title">Send an enquiry</h2>
        <form class="fields" method="post" action="/contact" data-form="contact">
          <p class="form-intro">Only Mushavo’s Support and Super Admin staff can read enquiries submitted here. Enter the email address where we can reply.</p>
          <div class="form-pair"><label>Reply email<input name="email" type="email" autocomplete="email" required maxlength="254"></label>
          <label>Your name (optional)<input name="name" autocomplete="name" maxlength="120"></label></div>
          <div class="form-pair"><label>What’s your question about?<select name="topic">${Object.keys(topics).map(topic => `<option>${topic}</option>`).join('')}</select></label>
          <label hidden>Country or region<input name="country" autocomplete="country-name" maxlength="100" disabled></label></div>
          <div class="message-field"><label for="enquiry-message">Your message</label><p class="field-hint" id="topic-hint">${topics.Support}</p>
            <textarea id="enquiry-message" name="message" required minlength="10" maxlength="5000" aria-describedby="topic-hint message-limit"></textarea></div>
          <div class="message-limits"><span id="message-limit">10–5,000 characters</span><span id="count">0 / 5,000</span></div>
          <p role="alert" class="error" hidden></p>
          <button class="dark" type="submit">Send enquiry</button>
        </form>
      </section>
      <aside class="contact-help" aria-label="Other ways to get help">
        <section><h2>Help with an existing bill?</h2><p>Open Support inside the workspace that holds the bill. In a Family workspace, all members and viewers can read the ticket and its replies.</p>
          <a class="pub-link" href="${signedIn ? '/workspace?tab=Support' : '/app.html?next=support'}">${signedIn ? 'Open workspace Support' : 'Sign in for workspace support'}</a></section>
        <section><h2>Trouble signing in?</h2><p>If you’ve forgotten your password or your confirmation link has expired, you can request a fresh email.</p>
          <div class="help-links"><a href="/forgot-password">Reset password</a><a href="/resend">Resend confirmation</a></div></section>
        <section><h2>After you send your message</h2><p>You’ll see a confirmation when your enquiry reaches the team. Any follow-up on this form goes to the email address you entered.</p></section>
      </aside>
    </div>`;
  }

  function render(path, signedIn = false, staff = false) {
    return `<a class="pub-skip" href="#public-content">Skip to content</a>${header(path, signedIn, staff)}
      <main class="wrap public-page" id="public-content" data-public-page="${path}" tabindex="-1">${pages[path].content(signedIn)}</main>${footer(true)}`;
  }

  return {pages, header, footer, render, planFeatures, planLimit, demoDue, demoSteps, usd, topics};
})();

if (typeof module !== 'undefined' && module.exports) module.exports = publicSite;

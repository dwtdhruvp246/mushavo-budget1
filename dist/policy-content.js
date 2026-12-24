'use strict';

// The build renders these notices as HTML. Only their own pages load this script.
const policyContent = (() => {
  const versions = Object.freeze({terms:'2026-12-21.2', privacy:'2026-12-21.3'});
  function section(id, title, content) {
    return `<section id="${id}" class="policy-section" aria-labelledby="${id}-title">
      <h2 id="${id}-title">${title}</h2>${content}</section>`;
  }
  function page(version, title, intro, sections) {
    return `<header class="public-heading" data-policy-version="${version}"><h1>${title}</h1><p class="pub-lede">${intro}</p>
      <p class="policy-date">Version ${version} · Updated <time datetime="2026-12-21">21 December 2026</time></p></header>
      <div class="policy-body">${sections.join('')}</div>`;
  }
  function operator() {
    return section('operator', 'About Mushavo Budget', `
      <p>Mushavo Budget operates from Zimbabwe. Our website is <a href="https://mushavobudget.com/">mushavobudget.com</a>. Use the <a href="/contact?topic=Privacy">privacy form</a> for data requests or <a href="/contact?topic=Support">contact Support</a> for help with a purchase. Both forms are available without signing in.</p>`);
  }
  function privacy(signedIn) {
    const review = signedIn
      ? '<p><a class="pub-link" href="/workspace/?manage=deletion">Manage account and workspace deletion, ownership transfers and data downloads</a></p>'+
        '<p>For a separate support review, use the form below. A support review alone never schedules deletion.</p>'+
        '<div data-account-deletion><button type="button" class="dark" data-privacy-action="open">Review account deletion</button><p role="status" data-privacy-feedback></p></div>'
      : '<p><a class="pub-link" href="/sign-in?next=privacy">Sign in to review account deletion</a></p>';
    return page(versions.privacy, 'Privacy policy', 'How Mushavo Budget handles information on the website and in the Android app. You can <a href="#requests">request your data or account deletion</a> and <a href="#changes">review what changed</a>.', [
      operator(),
      section('information', 'What you share with Mushavo', `
        <p>We use your name, email address and sign-in details to set up and protect your account. You choose your currencies and decide which bills, purchases, amounts, dates, cash movements, names, notes and receipt files to enter.</p>
        <p>You need an email address and sign-in details to create and access an account. We need the details of a bill or payment to record it. You can use the service without importing statements, enabling App Lock or opting into promotional alerts. If you skip an optional feature, we cannot provide that feature.</p>
        <p>We use these records to show balances, payment history, spending trends and reports. When you edit a Personal payment or Cashbook entry, we keep previous values, including amounts, notes and any payment reference, in a private history so we can check corrections. Reversals also leave a record.</p>`),
      section('receipts', 'Who can see a receipt?', `
        <dl class="policy-facts">
          <div><dt>Personal payments</dt><dd>Receipts you attach to a Personal payment stay in that workspace. Joining a Family or Business keeps your Personal bills and receipts separate.</dd></div>
          <div><dt>Shared payments</dt><dd>A receipt follows the payment it belongs to. People whose workspace role lets them open that payment can also open its receipt. Check the workspace and cover unrelated personal details before you upload.</dd></div>
          <div><dt>Subscription payments</dt><dd>You can open proof you submit for your subscription. Staff with the Finance or Super Admin role can view it when it is attached to your invoice.</dd></div>
        </dl>
        <p>Receipt files use private storage. Opening one in the app creates a temporary access link. Anyone you share that link with can use it until it expires.</p>`),
      section('exports', 'Payment reports and sharing', `
        <p><strong>In an active Family workspace, all current members, including Viewers, can export the Payment history CSV.</strong> It can include the names of the payer and the person who recorded the payment, bill or purchase details, amounts, dates, methods, references and reversals. Your Personal payment history stays separate.</p>
        <p>Check the recipient and destination before sharing, including when choosing another app on Android. Downloaded receipts, CSV exports and printed reports stay wherever you save or share them. Removing a member or deleting an account cannot recall those copies.</p>`),
      section('planning', 'Cashbook, statements and savings', `
        <p>Your Cashbook accounts, balances and private notes stay in your Personal workspace. When you record a Family payment from Cashbook, people with access to that payment can see its payment details and receipt. You keep the Cashbook entry in your Personal history even if you leave the Family.</p>
        <p>We process bank and mobile-money CSV files to preview your import, then discard the original file. We keep the converted rows and your posting decisions in your Personal workspace. We clear unposted drafts after seven days. Posted matches support your Cashbook and corrections.</p>
        <p>Only the owner can see Personal savings goals, forecasts and amounts set aside. Current Family members, including Viewers, can see Family goals, targets, totals and recent changes with dates and amounts. Recent progress shows “You” or “Another member”. Archiving a goal keeps its history.</p>`),
      section('billing', 'Subscription payments and staff access', `
        <p>We keep the payment country you select when requesting payment instructions. Finance and Super Admin staff can review your account, invoice, payer name, payment reference and proof to verify a subscription payment.</p>
        <p>To check changes to paid access, verified Super Admins can review subscription history. It can show the workspace owner, staff member, previous and new plan details, dates, places and the reason for a staff grant.</p>`),
      section('services', 'Sign-in, storage and service providers', `
        <p>Cloudflare hosts mushavobudget.com. Supabase handles account sign-in, the database and private file storage. To help with enquiries, Super Admin staff can see when an account joined and last signed in. We also record the latest visit to each account and workspace.</p>
        <p>Some processing takes place outside Zimbabwe. Our main Supabase database is in Germany. Hosting, email and notification providers may process data in other countries when they deliver these services. You can ask us about the providers and safeguards relevant to your information.</p>
        <p>Your browser keeps a sign-in session and can save appearance preferences and site files on your device. The Android app saves your user ID and a sign-in credential in an encrypted file on your device so you can stay signed in. It does not save your password. Sign out before sharing a device.</p>
        <p><strong>App Lock is optional.</strong> Android checks your fingerprint or supported face scan on the phone. Mushavo learns whether the check succeeded. Your biometric data stays on the phone. Anyone with a supported fingerprint or face enrolled on that phone can unlock the app. Signing out turns App Lock off.</p>`),
      section('email', 'Account emails and bill reminders', `
        <p>Zoho Mail processes your email address and message to deliver account confirmations, password resets, subscription notices and receipts. One-time confirmation and reset links can open the Android app or a browser. Keep these links private. Subscription emails may include a workspace name, plan, amount, dates and receipt reference.</p>
        <p>If you verify and enable bill reminders, Zoho Mail also delivers them. Turn reminders off in Settings or from a reminder email. This leaves account and subscription emails in place. We normally clear reminder and subscription email delivery records after 30 days.</p>`),
      section('notifications', 'Android alerts and notification inbox', `
        <p>If you enable push notifications, we link your account to this installation and store a device identifier, delivery token, app version, time zone and notification choices. We use your account access and role to select relevant notices. Google Firebase Cloud Messaging uses an installation identifier and token to deliver a short message and details for opening the relevant screen. Automatic alerts omit names, amounts and bill descriptions. Your phone may display an alert on its lock screen.</p>
        <p>Promotions and announcements are off until you opt in. Messages can be for your plan, role or individual account. Change your choices under Push notifications or block alerts in Android settings. Signing out stops alerts for that installation. Email settings are separate.</p>
        <p>The signed-in notification inbox can show your subscription payment decisions, receipts and decline reasons even with push turned off. Announcements sent to you can appear for up to 90 days from the scheduled send date.</p>
        <p>We keep delivery records to troubleshoot alerts. During normal operation, the sender clears completed delivery records for other alerts after 35 days, announcements 90 days after their scheduled send date and device registrations after 90 days without an update. Invoices and receipts follow the retention rules below.</p>`),
      section('contact', 'When you contact us', `
        <p>Family workspace members, including viewers, can read that workspace’s support tickets and replies. In a Personal workspace, only the owner has customer access to those threads. Mushavo’s Support and Super Admin staff can read and reply to workspace tickets.</p>
        <p>To contact staff privately, use the <a href="/contact?topic=Support">contact form</a>. Enquiries go to Support and Super Admin staff outside the workspace. We use the message, topic, reply email and any name or country you provide to handle your question. The form uses hourly identifiers derived from the reply email and network address to limit repeated submissions.</p>`),
      section('retention', 'How long we keep records', `
        <p>We keep account and workspace records while needed to provide your budget, reports and shared history. We may need to retain particular billing, correction, security or support records to verify transactions, resolve disputes, protect accounts or meet legal obligations. Recovery copies can remain until the relevant backup expires.</p>
        <p>Removing a member from a Family ends their workspace access. The Family keeps its existing payment history, including attached receipts and any saved names of the person responsible, the payer and the person who recorded the payment.</p>`),
      section('changes', 'Policy updates and your choices', `
        <p>This version identifies Zimbabwe as our country of operation and explains overseas processing, privacy rights, App Lock, saved sign-in, Android alerts, savings goals, shared exports and the records kept when payments or subscriptions change.</p>
        <p>When you accept the <a href="/terms">Terms of use</a> and acknowledge this Privacy policy, we record your account ID, both version numbers and the time you confirmed. This helps us identify which documents you reviewed and when to ask you to review changes. Confirmation leaves your marketing, notification and reminder choices unchanged.</p>`),
      section('requests', 'Access, objections, corrections and deletion', `
        <p>You can ask how we use your information, object to its use and request correction or deletion of inaccurate or misleading information. You can object to direct marketing at any time, free of charge. Use the privacy form or switch off promotions in Push notifications.</p>
        <p>You can also raise a complaint with Zimbabwe’s Data Protection Authority, <a href="https://www.potraz.gov.zw/">POTRAZ</a>.</p>
        <p>To ask for a copy of your information, correct a record or request deletion, use the contact form with your account email and tell us what you need. You can reach it while signed out. Keep passwords, receipts and identity documents out of the message.</p>
        <p>We verify account ownership and review shared workspaces, other members’ payment history and any billing or support records. Ask us which records and backup copies can be removed, what we need to keep and for how long.</p>
        <p><a class="pub-link" href="/contact?topic=Privacy">Send a privacy request</a></p>
        <p>For account deletion, sign in to see which workspaces are affected. You can confirm a request for review, check its status or cancel a pending request. Closing the review alone does not confirm deletion.</p>${review}`)
    ]);
  }
  function terms() {
    return page(versions.terms, 'Terms of use', 'Using Mushavo Budget on the website and Android. You can <a href="#subscriptions">check plan and renewal rules</a>, <a href="#refunds">ask about a refund</a> or <a href="#changes">review what changed</a>.', [
      operator(),
      section('recording', 'Recording bills, payments and savings', `
        <p>Mushavo Budget helps you plan and record your finances. We do not hold your funds, make payments for you or provide financial advice. Pay the person or supplier through your usual bank, card, mobile-money service or cash arrangement. Then enter the payment and any receipt in Mushavo.</p>
        <p>Check records against the original bill or payment confirmation. Editing or reversing a record in Mushavo does not change the payment you made outside the app. Converted totals and forecasts are estimates. Check what you owe in the original currency.</p>
        <p>You enter savings goal progress manually. Recording progress does not transfer money, reserve funds, pay a bill or change your Cashbook balance.</p>`),
      section('workspaces', 'Your account and shared records', `
        <p>Use your own sign-in and keep passwords, codes and recovery links private. Sign out before sharing a device. If you enable App Lock, anyone with a supported fingerprint or face enrolled on that phone can unlock the app. Contact us promptly if you suspect someone else has access.</p>
        <p>Workspace owners manage invitations and roles. Only add records and files you have permission to share. In a Family or Business, check who has access before recording a payment, attaching a file or sharing a report. Family Viewers can export detailed Family payment records. Protect copies you save or share. Read the <a class="pub-link" href="/privacy#receipts">receipt privacy information</a> before uploading proof.</p>`),
      section('subscriptions', 'Plans, payment and renewal', `
        <p>You can start with Personal Free. The <a class="pub-link" href="/pricing">pricing page</a> shows the available plans, schedule limits and included people. Business is available with an annual subscription only. Check the plan, workspace, term, currency and total on the quote in Subscription before paying. You can change your selection or leave without paying. Save a copy of your quote and receipt for your records. You can print or save these terms from your browser.</p>
        <p>Personal Free includes one 30-day Cashbook trial starting at signup. If you already had a Free account when the trial launched, your 30 days start at launch. After the trial, you can still see your balances and history. Adding or editing entries, managing accounts and running Cashbook reports require a paid Personal plan or membership in an active Family workspace. Your other Free features continue.</p>
        <p><strong>We do not charge you automatically.</strong> Until we accept payments on this website, the workspace owner must renew each paid subscription manually. To renew, choose your next term in Subscription.</p>
        <p>Pay outside Mushavo Budget using the instructions on your quote. If the quote has no instructions, use its enquiry link to request them before paying. After you pay, submit your payment reference in Subscription.</p>
        <p>A member of our Finance team or a Super Admin must verify and approve your payment. After approval, Mushavo Budget applies the purchase to the quoted workspace and generates a receipt. For renewals, it automatically extends your subscription for the term shown on your quote. You can check the review status, paid-through date and receipt in Subscription.</p>
        <p>If paid Personal access expires, up to five bill schedules stay active on Free. Extra schedules keep their history and pause. An expired paid shared workspace becomes read-only until renewal. When choosing places for a shared workspace, count the owner, current members and pending invitations.</p>`),
      section('refunds', 'Cancellations and refunds', `
        <p>To stop at the end of your paid term, simply do not renew. For a cancellation during a paid term, a duplicate or incorrect payment, or another refund request, <a href="/contact?topic=Support">contact support privately</a> with the invoice reference and a short explanation. Keep passwords and bank details out of your message.</p>
        <p><strong>Zimbabwean consumer rights.</strong> Where section 53 of Zimbabwe’s Consumer Protection Act applies to an electronic subscription agreement, you may cancel within seven days after entering that agreement. You need no reason and pay no penalty. If you have paid, you are entitled to a full refund within 14 days of cancellation. You can use the support form above to tell us you are cancelling.</p>
        <p>We review other requests individually against the quote, payment and access provided. Letting a plan expire does not trigger an automatic refund. Nothing in these terms limits rights or remedies you have under applicable law.</p>`),
      section('availability', 'Reminders, updates and interruptions', `
        <p>You remain responsible for payment deadlines. Email and phone alerts may arrive late or fail to arrive. Check your bills and payment status directly, especially before paying again.</p>
        <p>Maintenance, network problems or outages may temporarily interrupt access. Keep copies of important records. Some Android updates are optional. If you see a required update, install it from the official download link to continue using the app. Required updates still apply if you turn off push notifications.</p>`),
      section('access', 'Acceptable use and access restrictions', `
        <p>Do not submit false payment proof, access another person’s records without permission, bypass access controls, send abusive messages or disrupt the service.</p>
        <p>We may restrict or suspend access to protect accounts, investigate suspected fraud or address misuse. Serious or repeated misuse may lead to termination. If you think a restriction is a mistake, <a href="/contact?topic=Support">contact support</a> for review. You can <a href="/privacy#requests">request account deletion</a> separately.</p>`),
      section('changes', 'Changes to these terms', `
        <p>This version explains Zimbabwean consumer rights, annual Business billing, savings goals, shared reports, cancellations and refunds, Android updates and account restrictions.</p>
        <p>We identify each revision by version and date. We will highlight material changes and ask you to review the updated documents. When you accept these terms and acknowledge the <a href="/privacy">Privacy policy</a>, we record your account ID, both version numbers and the time you confirmed. Promotions and alerts are separate choices.</p>`),
      section('support', 'Getting help', `
        <p>Use Support in your Personal or Family workspace for a question about a bill. Family tickets and replies are shared with everyone in that workspace. You can read a closed ticket, but you cannot reply to it. Open a new ticket if you still need help.</p>
        <p>For sign-in trouble, billing, a Business workspace or a private question, use the contact form. Support and Super Admin staff receive your enquiry outside the workspace.</p>
        <p><a class="pub-link" href="/contact?topic=Support">Contact the Mushavo Budget team</a></p>`)
    ]);
  }
  return {privacy,terms,versions};
})();

if (typeof module !== 'undefined' && module.exports) module.exports = policyContent;

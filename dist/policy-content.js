'use strict';

// The build renders these notices as HTML. Only their own pages load this script.
const policyContent = (() => {
  function section(id, title, content) {
    return `<section id="${id}" class="policy-section" aria-labelledby="${id}-title">
      <h2 id="${id}-title">${title}</h2>${content}</section>`;
  }
  function page(title, intro, sections, date, displayDate) {
    return `<header class="public-heading"><h1>${title}</h1><p class="pub-lede">${intro}</p></header>
      <div class="policy-body">${sections.join('')}
      <p class="policy-date">Updated <time datetime="${date}">${displayDate}</time></p></div>`;
  }
  function privacy(signedIn) {
    const review = signedIn
      ? '<div data-account-deletion><button type="button" class="dark" data-privacy-action="open">Review account deletion</button><p role="status" data-privacy-feedback></p></div>'
      : '<p><a class="pub-link" href="/sign-in?next=privacy">Sign in to review account deletion</a></p>';
    return page('Privacy policy', 'How Mushavo Budget uses your information, who can see a receipt and how to ask about your data.', [
      section('information', 'What you share with Mushavo', `
        <p>When you create an account, we use your name, email address and sign-in details to give you access. Your currency choices help us display your budget. You decide which bills, amounts, due dates, cash movements, names, notes and receipt files to enter.</p>
        <p>We use those records to show balances, payment history and reports. For a subscription, Finance and Super Admin staff can see the submitting account, the payer name you enter, the invoice, the payment reference and any proof you submit to review the payment.</p>`),
      section('receipts', 'Who can see a receipt?', `
        <dl class="policy-facts">
          <div><dt>Personal payments</dt><dd>Receipts you attach to a Personal payment stay in that workspace. Joining a Family or Business keeps your Personal bills and receipts separate.</dd></div>
          <div><dt>Shared payments</dt><dd>A receipt follows the payment it belongs to. People whose workspace role lets them open that payment can also open its receipt. Check the workspace and cover unrelated personal details before you upload.</dd></div>
          <div><dt>Subscription payments</dt><dd>You can open proof you submit for your subscription. Staff with the Finance or Super Admin role can view it when it is attached to your invoice.</dd></div>
        </dl>
        <p>Receipt files use private storage. Opening one in the app creates a temporary access link. Anyone you share that link with can use it until it expires. Downloaded receipts, CSV exports and printed reports stay wherever you save or share them.</p>`),
      section('planning', 'Statements, targets and reminders', `
        <p>Your Cashbook accounts, balances and private notes stay in your Personal workspace. When you record a Family payment from Cashbook, people with access to that payment can see its payment details and receipt. You keep the Cashbook entry in your Personal history even if you leave the Family.</p>
        <p>Bank and mobile-money CSV files are processed to preview your import. Mushavo keeps the normalized rows and your posting decisions in your Personal workspace. The original file is discarded after processing. Unposted drafts are cleared after seven days. Posted matches support your Cashbook and corrections.</p>
        <p>Personal forecasts and account earmarks are visible to the account owner. Family targets share reported contributions with current workspace members. If you verify and enable bill reminders, Zoho Mail receives your email address to deliver them. You can turn reminders off in Settings or from a reminder email. Delivery diagnostics are cleared after thirty days.</p>`),
      section('services', 'How the service runs', `
        <p>If you allow Android push notifications, Mushavo links your app installation to your signed-in account and stores your notification choices. Google Firebase Cloud Messaging uses an installation identifier to deliver notices. We send a short message and routing details so the app can open the relevant screen. Automatic notices omit amounts, names and bill descriptions. Your phone may show a notice on its lock screen.</p>
        <p>Announcements are off until you opt in. Change your choices under Push notifications in the app or block alerts in Android settings. Signing out stops notifications for that installation. We keep a record of sending attempts for troubleshooting. Your email choices are separate.</p>
        <p>Cloudflare hosts mushavobudget.com. Supabase handles account sign-in, the database and private file storage. To help with account and workspace enquiries, Super Admin staff can see when an account joined and last signed in. We also keep the latest recorded visit time for each account and each workspace. Account emails, such as a requested password reset, go to your sign-in address. Your browser keeps a sign-in session so you can move between pages. Sign out after using a shared device.</p>`),
      section('contact', 'When you contact us', `
        <p>Family workspace members, including viewers, can read that workspace’s support tickets and replies. In a Personal workspace, only the owner has customer access to those threads. Mushavo’s Support and Super Admin staff can read and reply to workspace tickets.</p>
        <p>To contact staff privately, use the <a href="/contact?topic=Support">contact form</a>. Enquiries go to Support and Super Admin staff outside the workspace. We use the message, topic and reply email you provide to handle your question. The form uses hourly identifiers derived from the reply email and network address to limit repeated submissions.</p>`),
      section('requests', 'Access, corrections and deletion', `
        <p>To ask for a copy of your information, correct a record or get help with a deletion request, use the contact form with your account email and tell us what you need. You can reach it while signed out. Keep passwords, receipts and identity documents out of the message.</p>
        <p>Removing a member from a Family ends their workspace access. The Family keeps its existing payment history, including attached receipts and any saved names of the person responsible, the payer and the person who recorded the payment.</p>
        <p>The team needs to confirm account ownership before acting on a request. A request involving a shared workspace also needs a review of its owner, other members’ payment history, and any billing or support records. You can ask which records and backup copies can be removed and how long they are kept.</p>
        <p><a class="pub-link" href="/contact?topic=Privacy">Send a privacy request</a></p>
        <p>For account deletion, sign in to see which workspaces are affected. You can confirm a request for review, check its status or cancel a pending request.</p>${review}`)
    ], '2026-12-21', '21 December 2026');
  }
  function terms() {
    return page('Terms of use', 'Using your workspace, recording payments and choosing a Mushavo Budget subscription.', [
      section('recording', 'Recording bills and payments', `
        <p>Mushavo Budget keeps a record of bills you schedule and payments you make. Pay the person or supplier through your usual bank, card, mobile-money service or cash arrangement. Then enter the amount, date and any receipt in Mushavo. Check your records against the original bill or payment confirmation.</p>
        <p>Converted totals are estimates. Use the original amount and currency on a bill when checking what you owe.</p>`),
      section('workspaces', 'Using your account and sharing records', `
        <p>Use your own sign-in and keep it private. Add records and files you have permission to share. In a Family or Business, check the workspace and the people who have access before recording a shared payment or attaching a file.</p>
        <p>Workspace owners manage invitations and roles. Read the <a class="pub-link" href="/privacy#receipts">receipt privacy information</a> before uploading proof.</p>`),
      section('subscriptions', 'Plans, payment and renewal', `
        <p>You can start with Personal Free. The <a class="pub-link" href="/pricing">pricing page</a> shows the available plans, schedule limits and included people. Check the plan, workspace, term, currency and total on the quote in Subscription before paying.</p>
        <p>Personal Free includes one 30-day Cashbook trial starting at signup. If you already had a Free account when the trial launched, your 30 days start at launch. After the trial, you can still see your balances and history. Adding or editing entries, managing accounts and running Cashbook reports require a paid Personal plan or membership in an active Family workspace. Your other Free features continue.</p>
        <p><strong>We do not charge you automatically.</strong> Until we accept payments on this website, the workspace owner must renew each paid subscription manually. To renew, choose your next term in Subscription.</p>
        <p>Pay outside Mushavo Budget using the instructions on your quote. If the quote has no instructions, use its enquiry link to request them before paying. After you pay, submit your payment reference in Subscription.</p>
        <p>A member of our Finance team or a Super Admin must verify and approve your payment. After approval, Mushavo Budget applies the purchase to the quoted workspace and generates a receipt. For renewals, it automatically extends your subscription for the term shown on your quote. You can check the review status, paid-through date and receipt in Subscription.</p>
        <p>If paid Personal access expires, up to five bill schedules stay active on Free. Extra schedules keep their history and pause. An expired paid shared workspace becomes read-only until renewal. When choosing places for a shared workspace, count the owner, current members and pending invitations.</p>
        <p>For a question about a charge, cancellation or refund, contact the team with your invoice reference. Include only the details needed to identify the invoice.</p>`),
      section('support', 'Getting help', `
        <p>Use workspace Support for a question about a bill. Family tickets and replies are shared with everyone in that workspace. For sign-in trouble, a billing question or a question about these terms, you can contact Mushavo’s Support and Super Admin staff privately using the contact form.</p>
        <p><a class="pub-link" href="/contact?topic=Support">Contact the Mushavo Budget team</a></p>`)
    ], '2026-12-19', '19 December 2026');
  }
  return {privacy,terms};
})();

if (typeof module !== 'undefined' && module.exports) module.exports = policyContent;

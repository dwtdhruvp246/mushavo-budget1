// The worker receives one authorized, rechecked delivery. Never interpolate the
// recipient, payment reference, proof, or delivery credentials into the message.
const subjects = {
  three_days:'Your Mushavo Budget subscription expires in 3 days',
  one_day:'Your subscription expires tomorrow',
  expired:'Your subscription has expired',
  approved:'Subscription renewed successfully – Payment receipt',
  purchase:'Payment approved – Your subscription receipt',
  places:'Payment approved – Additional places receipt'
};
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
function required(valid) {
  if (!valid) throw Error('Invalid subscription email details');
}
function escape(text) {
  return text.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,'')
    .replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
    .replaceAll('"','&quot;').replaceAll("'",'&#39;');
}

// Match public.currency_scale rather than the runtime's cash rounding rules.
// A test compares every code against the app catalogue. Only decimal strings
// are accepted because JSON numbers can lose minor units on large invoices.
const zeroDigits = new Set('BIF CLP DJF GNF ISK JPY KMF KRW PYG RWF UGX VND VUV XAF XOF XPF'.split(' '));
const threeDigits = new Set('BHD IQD JOD KWD LYD OMR TND'.split(' '));
function money(amount,currency) {
  required(typeof currency==='string' && /^[A-Z]{3}$/.test(currency));
  required(typeof amount==='string' && /^\d{1,14}(?:\.\d+)?$/.test(amount));
  const digits = zeroDigits.has(currency) ? 0 : threeDigits.has(currency) ? 3 : 2;
  const [integer,fraction=''] = amount.split('.');
  required(!/[1-9]/.test(fraction.slice(digits)));
  const whole = BigInt(integer).toLocaleString('en-GB');
  return currency+' '+whole+(digits ? '.'+fraction.slice(0,digits).padEnd(digits,'0') : '');
}

function stamp(iso,format) {
  required(typeof iso==='string' && /(?:Z|[+-]\d\d:\d\d)$/.test(iso) && Number.isFinite(Date.parse(iso)));
  return format.format(new Date(iso));
}

function detail(label,value) {
  return `<tr><th align="left" scope="row" valign="top" style="width:34%;padding:10px 10px 10px 0;color:#455c66;font-size:14px;line-height:21px;font-weight:400">${label}</th>
    <td valign="top" style="padding:10px 0;color:#142c41;font-size:15px;line-height:21px;font-weight:600;word-wrap:break-word;overflow-wrap:anywhere;word-break:break-word">${escape(value)}</td></tr>`;
}

// No customer-supplied text or staff decision text belongs in these alerts.
// Sign-in and current permissions are required to view the record.
function reviewNotice({kind,workspace,invoice,no_charge}) {
  const staff=kind==='review';
  required(uuid.test(invoice) && (staff || uuid.test(workspace)));
  const url=new URL(staff ? 'https://mushavobudget.com/admin' : 'https://mushavobudget.com/workspace');
  url.search=new URLSearchParams(staff ? {tab:'Finance',record:invoice}
    : {workspace,tab:'Subscription',review:invoice}).toString();
  const subject=staff ? (no_charge ? 'Subscription request awaiting review' : 'Payment awaiting review')
    : (no_charge ? 'Your request was declined' : 'Your payment was declined');
  return render({subject,heading:subject,url,staff,button:staff ? 'Review request' : 'View decision',
    intro:staff ? 'Sign in to Finance to check the latest status and review the submission.'
      : 'Sign in and open Subscription to see the reason for this decision.',
    action:staff || no_charge ? '' : 'If you’ve already paid, check the decision before making another payment.'});
}

export function subscriptionMail(item) {
  const {kind,workspace,name,plan,cycle,amount,currency,receipt,paid_through,approved_at} = item;
  if (kind==='review' || kind==='declined') return reviewNotice(item);
  const purchase = kind==='purchase' || kind==='places';
  const approved = kind==='approved' || purchase;
  required(Object.hasOwn(subjects,kind) && typeof kind==='string');
  required(uuid.test(workspace) && (purchase || (typeof name==='string' && name.trim())));
  required(['Personal','Family','Business'].includes(plan));
  required(['Monthly','Annual'].includes(cycle) || (!approved && cycle==null));
  if (approved) required(uuid.test(receipt) && amount!=null);
  if (purchase) required(/[1-9]/.test(amount));
  // PostgreSQL can expose time zone aliases that the mail runtime lacks.
  // Fall back to a clearly labelled UTC timestamp instead of dropping a receipt.
  let zone = item.timezone || 'UTC';
  const clock = timeZone=>new Intl.DateTimeFormat('en-GB',{timeZone,day:'numeric',month:'short',
    year:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23',timeZoneName:'shortOffset'});
  let format;
  try { format=clock(zone); }
  catch (error) {
    if (!(error instanceof RangeError)) throw error;
    zone='UTC';
    format=clock(zone);
  }
  const expiry = stamp(paid_through,format);
  const total = amount==null ? 'Check Subscription for pricing' : money(amount,currency);
  const url = new URL('https://mushavobudget.com/workspace');
  url.searchParams.set('workspace',workspace);
  url.searchParams.set('tab','Subscription');
  if (approved) {
    url.searchParams.set('receipt',receipt);
  } else {
    url.searchParams.set('renew','1');
    url.searchParams.set('expires',paid_through);
  }

  const heading = kind==='places' ? 'Additional places approved'
    : kind==='purchase' ? 'Your subscription is approved'
    : kind==='three_days' ? 'Your subscription expires in 3 days'
    : approved ? 'Your renewal is approved' : subjects[kind];
  const intro = purchase ? 'We’ve approved your payment. Keep this email as your receipt.'
    : approved ? 'We’ve extended your subscription. Keep this email as your payment receipt.'
    : kind==='expired' ? (plan==='Personal' ? 'Your workspace is now on Personal Free.'
      : 'Your workspace is read-only until you renew.')
    : 'Please renew manually to keep your paid access. We won’t charge you automatically.';
  const details = [
    purchase ? '' : detail('Workspace',name),
    detail('Plan',cycle ? plan+' · '+cycle : plan),
    detail(approved ? 'Amount paid' : 'Renewal amount',total),
    approved ? detail('Approved on',stamp(approved_at,format)) : '',
    detail(approved ? 'Paid through' : kind==='expired' ? 'Expired on' : 'Expires on',expiry),
    approved ? detail('Receipt ID',receipt) : ''
  ].join('');
  const action = approved ? 'Sign in to view, print or save your receipt.'
    : amount==null ? 'Sign in and check Subscription for a quote. If the price or instructions are missing, contact us before paying. After you pay, submit your payment reference for review.'
    : 'Sign in and check the latest quote in Subscription. Pay outside Mushavo Budget using the instructions on your quote, then submit your payment reference for review.';
  return render({subject:subjects[kind],heading,intro,details,zone,action,url,button:approved ? 'View receipt' : 'Renew Now'});
}

function render({subject,heading,intro,details,zone,action,url,button,staff=false}) {
  const content = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${subject}</title></head>
<body style="margin:0;padding:0;background-color:#eef3f5;font-family:Arial,Helvetica,sans-serif;color:#142c41">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#eef3f5"><tr><td align="center" style="padding:20px 10px">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:564px;background-color:#ffffff;border-radius:12px;table-layout:fixed">
    <tr><td style="padding:20px 22px;background-color:#163347;color:#ffffff;border-radius:12px 12px 0 0;font-size:21px;letter-spacing:-0.5px">Mushavo <strong style="color:#96e5c4">Budget</strong></td></tr>
    <tr><td style="padding:24px 22px">
      <h1 style="margin:0 0 12px;font-size:25px;line-height:31px;color:#173849">${heading}</h1>
      <p style="margin:0 0 18px;font-size:16px;line-height:24px">${intro}</p>
      ${details ? `<table width="100%" cellpadding="0" cellspacing="0" style="table-layout:fixed;border-top:1px solid #afbec4;border-bottom:1px solid #afbec4">${details}</table>
      <p style="margin:10px 0 18px;font-size:13px;line-height:20px;color:#455c66;overflow-wrap:anywhere">Time zone · ${escape(zone)}</p>` : ''}
      ${action ? `<p style="margin:0 0 18px;font-size:16px;line-height:24px">${action}</p>` : ''}
      <a href="${escape(url.href)}" style="display:inline-block;background-color:#006653;color:#ffffff;text-decoration:none;font-size:16px;font-weight:bold;line-height:22px;padding:13px 26px;border-radius:8px">${button}</a>
    </td></tr>
    <tr><td style="padding:16px 22px;background-color:#e5f1ee;color:#455c66;font-size:13px;line-height:20px;border-radius:0 0 12px 12px">${staff ? 'You received this email because you can review Mushavo Budget payments.' : 'You received this email because you own this Mushavo Budget workspace.'}</td></tr>
  </table>
</td></tr></table></body></html>`;
  return {subject,content,mailFormat:'html'};
}

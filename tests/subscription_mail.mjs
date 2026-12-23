import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {runReminderJob} from '../supabase/functions/bill-reminders/delivery.mjs';
import {subscriptionMail} from '../supabase/functions/bill-reminders/subscription-mail.mjs';

const base = {
  workspace:'4bb822b5-b357-44e0-b138-ebd0d730aee5',
  name:'Taylor & Patel', plan:'Family', cycle:'Annual',
  paid_through:'2027-12-31T22:15:03.745921+00:00', timezone:'Africa/Johannesburg',
  amount:'249.5', currency:'ZAR', kind:'three_days', receipt:null,
  // These fields may be present on the delivery record but must stay out of the email.
  to:'fixture@example.invalid', lease:'secret-lease', provider:'private-provider-id'
};
const approved = {...base,kind:'approved',receipt:'8355394d-2131-4d62-b3f9-f1a5badce997',
  approved_at:'2027-02-10T13:18:53Z'};
const subjects = {
  three_days:'Your Mushavo Budget subscription expires in 3 days',
  one_day:'Your subscription expires tomorrow',
  expired:'Your subscription has expired',
  approved:'Subscription renewed successfully – Payment receipt'
};
for (const [kind,subject] of Object.entries(subjects)) {
  const receipt = kind==='approved';
  const mail = subscriptionMail(receipt ? approved : {...base,kind});
  assert.equal(mail.subject,subject);
  assert.equal(mail.mailFormat,'html');
  const {content} = mail;
  assert.match(content,/Taylor &amp; Patel/);
  assert.match(content,/Family/);
  assert.match(content,/Annual/);
  assert.match(content,/ZAR 249\.50/);
  assert.match(content,/1 Jan 2028.*00:15/);
  assert.match(content,/Africa\/Johannesburg/);
  assert.doesNotMatch(content,/<(?:script|img|iframe|style|form)\b|secret-lease|fixture@|private-provider-id/i);
  const [,href,button] = content.match(/<a [^>]*href="([^"]+)"[^>]*>([^<]+)<\/a>/);
  const url = new URL(href.replaceAll('&amp;','&'));
  assert.equal(url.origin+url.pathname,'https://mushavobudget.com/workspace');
  assert.deepEqual(Object.fromEntries(url.searchParams),{workspace:base.workspace,tab:'Subscription',
    ...(receipt ? {receipt:approved.receipt} : {renew:'1',expires:base.paid_through})});
  if (receipt) {
    assert.equal(button,'View receipt');
    assert.match(content,/10 Feb 2027.*15:18/);
    assert.match(content,/Amount paid/);
    assert.ok(content.includes(approved.receipt));
    assert.doesNotMatch(content,/Renew Now|renew=1|payment reference/i);
  } else {
    assert.equal(button,'Renew Now');
    assert.match(content,/payment reference/);
    assert.match(content,/quote/);
    assert.doesNotMatch(content,/Amount paid|receipt=/);
  }
}

const mail = overrides=>subscriptionMail({...base,...overrides}).content;
const unpriced = mail({cycle:null,amount:null,currency:null});
assert.match(unpriced,/Check Subscription/);
assert.match(unpriced,/contact us before paying/);
assert.doesNotMatch(unpriced,/\b(null|undefined|0\.00|NaN)\b/);
assert.match(mail({timezone:'Unsupported/Zone'}),/31 Dec 2027.*22:15[\s\S]*Time zone · UTC/);
assert.match(mail({kind:'expired',plan:'Personal'}),/Personal Free/);
assert.match(mail({kind:'expired',plan:'Business'}),/read-only until you renew/);
assert.match(mail({amount:'99999999999999.123',currency:'IQD'}),/IQD 99,999,999,999,999\.123/);
assert.match(mail({amount:'12.000',currency:'JPY'}),/JPY 12</);
const catalogue = runInNewContext(readFileSync(new URL('../dist/currency-data.js',import.meta.url),'utf8')+'\ncurrencyCatalogue');
for (const [currency,digits] of catalogue) {
  const amount = digits ? '1.'+'7'.repeat(digits) : '1';
  assert.ok(mail({amount,currency}).includes(currency+' '+amount+'<'),currency);
}
const injection = mail({name:'<a href="invalid">Pat\u202e&amp; Jo</a>'});
assert.match(injection,/&lt;a href=&quot;invalid&quot;&gt;Pat&amp;amp; Jo&lt;\/a&gt;/);
assert.doesNotMatch(injection,/\u202e|<a href="invalid"/);
for (const malformed of [{kind:'unknown'},{kind:'toString'},{plan:'Free'},{workspace:'invalid'},
  {amount:'-1'},{amount:1.1},{amount:'0.001'},{currency:'<b>'},{paid_through:'invalid'},
  {kind:'approved'}, {...approved,amount:null}, {...approved,approved_at:null},
  {...approved,receipt:'invalid'}]) {
  assert.throws(()=>mail(malformed));
}
console.log('Four owner emails, exact billing amounts, local dates, opaque receipt links and safe HTML passed.');

// Queue failures must not block unrelated bill reminders or resubmit uncertain mail.
const config={SUPABASE_URL:'https://db.invalid',SUPABASE_SERVICE_ROLE_KEY:'mock',
  ZOHO_MAIL_ACCOUNT_ID:'1',ZOHO_CLIENT_ID:'mock',ZOHO_CLIENT_SECRET:'mock',ZOHO_REFRESH_TOKEN:'mock'};
for(const failure of ['claim','finish','timeout','rate','invalid']){
  let billCount=0, claims=0, sent=0, states=[];
  const job=new Request(config.SUPABASE_URL,{method:'POST',headers:{'X-Mushavo-Job':'x'.repeat(50)}});
  const response=await runReminderJob(job,k=>config[k],async (url,opts)=>{
    const action=new URL(url).pathname.split('/').at(-1);
    if(action==='reminder_job_authorized')return Response.json(true);
    if(action==='token')return Response.json({access_token:'fixture'});
    if(action==='reminder_sender_online'||action==='claim_notice_mail')return new Response(null,{status:204});
    if(action==='claim_bill_reminder')return Response.json(billCount<2?
      {...base,id:'bill-'+billCount,kind:'verify',unsubscribe:'test',code:'000111'}:null);
    if(action==='finish_bill_reminder'){
      assert.equal(JSON.parse(opts.body).p_state,'sent');billCount++;
      return Response.json(null);
    }
    if(action==='claim_subscription_mail'){
      if(claims++)return Response.json(null);
      if(failure==='claim')return new Response(null,{status:503});
      return Response.json({...approved,id:'mail',to:failure==='invalid'?'a@example.invalid,b@example.invalid':base.to});
    }
    if(action==='messages'){
      const email=JSON.parse(opts.body);
      if(email.mailFormat==='html'){
        sent++;
        if(failure==='timeout')throw Error('Lost response');
        if(failure==='rate')return new Response(null,{status:429});
      }
      return Response.json({status:{code:200},data:{messageId:'fixture'}});
    }
    if(action==='finish_subscription_mail'){
      states.push(JSON.parse(opts.body).p_state);
      return new Response(null,{status:failure==='finish'?503:204});
    }
    throw Error('Unexpected fixture endpoint');
  });
  assert.equal(billCount,2);
  assert.equal(response.status,['claim','finish'].includes(failure)?503:200);
  assert.equal(sent,['claim','invalid'].includes(failure)?0:1);
  assert.deepEqual(states,{claim:[],finish:['sent'],timeout:['unknown'],rate:['retry'],invalid:['failed']}[failure]);
}
console.log('Separate queues, invalid recipient, throttling and uncertain handoff checks passed.');

import assert from 'node:assert/strict';
import {subscriptionMail} from '../supabase/functions/bill-reminders/subscription-mail.mjs';
import {runReminderJob} from '../supabase/functions/bill-reminders/delivery.mjs';

const invoice='dc771ca7-1e75-464a-86f7-6871967e6155',workspace='ee11f25b-409f-495d-a457-90283e7f8180';
const receipt='23e0ffa3-d0a5-4d24-ab2e-e55b54048d98';
const payload={invoice,workspace,receipt,amount:'123.457',currency:'KWD',plan:'Family',cycle:'Monthly',
  approved_at:'2031-03-01T22:08:00+00:00',paid_through:'2031-04-01T22:08:00+00:00',timezone:'Africa/Johannesburg',
  reference:'Private reference',name:'Private workspace',payer_name:'Private payer',review_reason:'<script>Private</script>',
  proof_path:'Private proof',to:'fixture@example.invalid',method:'Private instructions'};
const cases=[
  ['review','Payment awaiting review',{tab:'Finance',record:invoice}],
  ['declined','Your payment was declined',{workspace,tab:'Subscription',review:invoice}],
  ['purchase','Payment approved – Your subscription receipt',{workspace,tab:'Subscription',receipt}],
  ['places','Payment approved – Additional places receipt',{workspace,tab:'Subscription',receipt}]
];
for (const [kind,subject,params] of cases) {
  const mail=subscriptionMail({...payload,kind});
  assert.equal(mail.subject,subject);
  assert.equal(mail.mailFormat,'html');
  assert.doesNotMatch(mail.content,/Private|fixture@|<script|<form|<img|Renew Now|<iframe/i);
  const links=[...mail.content.matchAll(/href="([^"]+)"/g)];
  assert.equal(links.length,1);
  const link=new URL(links[0][1].replaceAll('&amp;','&'));
  assert.equal(link.origin+link.pathname,'https://mushavobudget.com'+(kind==='review'?'/admin':'/workspace'));
  assert.deepEqual(Object.fromEntries(link.searchParams),params);
  if(params.receipt) {
    assert.match(mail.content,/KWD 123\.457/);
    assert.match(mail.content,/2 Mar 2031.*00:08/);
    assert.ok(mail.content.includes(receipt));
    assert.doesNotMatch(mail.content,/renewed|extended/i);
  } else {
    assert.doesNotMatch(mail.content,/Family|KWD|123\.457|Monthly/);
    assert.ok(!mail.content.includes(receipt));
  }
}
for(const item of [{kind:'review',invoice:'x&admin=true'},{kind:'declined',workspace:'x&admin=true'},
  {kind:'places',receipt:null},{kind:'purchase',amount:null},{kind:'purchase',amount:'0.00'}]){
  assert.throws(()=>subscriptionMail({...payload,...item}));
}
assert.equal(subscriptionMail({kind:'declined',invoice,workspace,no_charge:true}).subject,'Your request was declined');

// No real connections. The new kinds must use the shared sender, one recipient
// per call, and the same leased acknowledgement as the existing renewal queue.
const env={SUPABASE_URL:'https://db.invalid',SUPABASE_SERVICE_ROLE_KEY:'fixture',ZOHO_CLIENT_ID:'fixture',
  ZOHO_CLIENT_SECRET:'fixture',ZOHO_REFRESH_TOKEN:'fixture',ZOHO_MAIL_ACCOUNT_ID:'1'};
const finished=[],sent=[],queue=cases.map(([kind])=>({...payload,kind,id:kind,lease:kind+'-lease'}));
const request=new Request(env.SUPABASE_URL,{method:'POST',headers:{'X-Mushavo-Job':'x'.repeat(40)}});
const response=await runReminderJob(request,key=>env[key],async(url,opts)=>{
  const action=new URL(url).pathname.split('/').at(-1);
  if(action==='reminder_job_authorized')return Response.json(true);
  if(action==='token')return Response.json({access_token:'fixture'});
  if(action==='reminder_sender_online'||action==='claim_bill_reminder'||action==='claim_notice_mail')return Response.json(null);
  if(action==='claim_subscription_mail')return Response.json(queue.shift()||null);
  if(action==='messages'){
    sent.push(JSON.parse(opts.body));
    return Response.json({status:{code:200},data:{messageId:'fixture'}});
  }
  if(action==='finish_subscription_mail'){
    finished.push(JSON.parse(opts.body));
    return Response.json(null);
  }
  throw Error('Unexpected fixture request');
});
assert.equal(response.status,200);
assert.deepEqual(sent.map(m=>m.subject),cases.map(([,subject])=>subject));
for(const mail of sent){
  assert.equal(mail.toAddress,payload.to);
  assert.equal(mail.fromAddress,'notifications@mushavobudget.com');
  assert.ok(!mail.ccAddress&&!mail.bccAddress);
}
assert.deepEqual(finished,cases.map(([kind])=>({p_id:kind,p_lease:kind+'-lease',p_state:'sent',p_provider:'fixture'})));
console.log('Payment alerts, private decline links, purchase and extra place receipts passed using the isolated sender.');

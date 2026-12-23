import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {noticeMail} from '../supabase/functions/bill-reminders/notice-mail.mjs';
import {runReminderJob} from '../supabase/functions/bill-reminders/delivery.mjs';

// No real HTTP. The same worker that sends transactional notices is handed
// fictional queue leases and a fake, single-recipient mail provider.
const workspace=randomUUID();
const shared={kind:'business',workspace,to:'staff-member@example.invalid',total:3,
  title:'Private sample',body:'<script>private</script>',name:'Private Person',amount:'1234.56',
  reason:'Private reason',reference:'SECRET-94',receipt:'https://private.invalid'};
const events=['review','decision','reimbursement_due','reimbursed','reversal','supplier_due','budget_warning',
  'account_difference','account_signoff','schedule_ended','payment_reversed','income_voided','fee_corrected',
  'blocked','capacity','business_digest','access','removed'];
const items=events.map(event=>({...shared,event}));
items.push({...shared,kind:'business_invite'});
for (const item of items) {
  const mail=noticeMail(item);
  assert.equal(mail.mailFormat,'html');
  assert.doesNotMatch(mail.subject+' '+mail.content,/private sample|Private Person|private reason|1234\.56|SECRET-94|example.invalid|private.invalid|script>|[?&]token=/i);
  const links=[...mail.content.matchAll(/href="([^"]+)"/g)];
  assert.equal(links.length,1);
  const url=new URL(links[0][1].replaceAll('&amp;','&'));
  assert.equal(url.origin,'https://mushavobudget.com');
  if(item.kind==='business_invite')assert.equal(url.pathname+url.search,'/sign-in/?next=invitations');
  else if(['removed','access'].includes(item.event))assert.equal(url.pathname+url.search,'/workspace?invitations=1');
  else {
    assert.equal(url.pathname,'/workspace');
    assert.deepEqual(Object.fromEntries(url.searchParams),{workspace,tab:'Overview',notices:'1'});
  }
  if(item.event==='reimbursed')assert.match(mail.content,/recorded in Mushavo.*confirm receipt/);
  if(item.event==='business_digest')assert.match(mail.content,/3 Business items/);
}
for(const event of [undefined,{},null,'constructor','__proto__','other'])assert.throws(()=>noticeMail({...shared,event}));
for(const total of [0,-1,1.1,'3',null,undefined])assert.throws(()=>noticeMail({...shared,event:'business_digest',total}));
assert.throws(()=>noticeMail({...shared,event:'decision',workspace:'https://other.invalid'}));
assert.match(noticeMail({...shared,event:'business_digest',total:1}).content,/one Business item/);

const env={SUPABASE_URL:'https://test.invalid',SUPABASE_SERVICE_ROLE_KEY:'fake',
  ZOHO_CLIENT_ID:'fake',ZOHO_CLIENT_SECRET:'fake',ZOHO_REFRESH_TOKEN:'fake',ZOHO_MAIL_ACCOUNT_ID:'1'};
const queue=items.map(i=>({...i,id:randomUUID(),lease:randomUUID()}));
const done=[],sent=[];
const res=await runReminderJob(new Request(env.SUPABASE_URL,{method:'POST',headers:{'X-Mushavo-Job':'x'.repeat(48)}}),
  key=>env[key],async(url,options)=>{
    const name=new URL(url).pathname.split('/').at(-1);
    if(name==='reminder_job_authorized')return Response.json(true);
    if(name==='token')return Response.json({access_token:'fixture'});
    if(name==='reminder_sender_online')return Response.json(null);
    if(name.startsWith('claim_'))return Response.json(name==='claim_notice_mail'?(queue.shift()??null):null);
    if(name==='messages'){
      assert.equal(url,'https://mail.zoho.com/api/accounts/1/messages');
      sent.push(JSON.parse(options.body));
      return Response.json({status:{code:200},data:{messageId:'fixture'}});
    }
    if(name==='finish_notice_mail'){
      done.push(JSON.parse(options.body));
      return new Response(null,{status:204});
    }
    throw Error('Unexpected request');
  });
assert.equal(res.status,200);
assert.equal(queue.length,0);
assert.equal(done.length,items.length);
assert.ok(done.every(q=>q.p_state==='sent'));
assert.deepEqual(sent,items.map(item=>({fromAddress:'notifications@mushavobudget.com',toAddress:shared.to,...noticeMail(item)})));
assert.doesNotMatch(await res.text(),/example.invalid|fixture|staff-member/);
console.log('Business invitation and 18 event templates, private routes, digest validation and isolated delivery passed.');

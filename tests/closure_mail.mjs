import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {noticeMail} from '../supabase/functions/bill-reminders/notice-mail.mjs';
import {runReminderJob} from '../supabase/functions/bill-reminders/delivery.mjs';

const row={kind:'closure',id:randomUUID(),lease:randomUUID(),to:'fictional@example.invalid',
  workspace:randomUUID(),name:'Private team',reason:'Private reason',expires_at:'2027-03-11T10:00:00+02:00'};
const cases=[];
for (const action of ['account','workspace','transfer','accept','leave'])
  cases.push({...row,event:'verification',code:'00987654',action});
for (const event of ['scheduled','week','day','cancelled','blocked','completed','offered','accepted','declined','left'])
  for (const audience of ['owner','member','account']) {
    if (audience==='account' && ['completed','offered','accepted','declined','left'].includes(event))continue;
    cases.push({...row,event,audience,code:'00987654'});
  }
for(const item of cases) {
  const mail=noticeMail(item);
  assert.equal(mail.mailFormat,'html');
  assert.equal(mail.content.includes('00987654'),item.event==='verification');
  assert.doesNotMatch(mail.subject,/00987654|@/);
  assert.doesNotMatch(mail.content,/Private|example.invalid|undefined|<script|[?&]token/i);
  for(const id of [row.workspace,row.id,row.lease])assert.ok(!mail.content.includes(id));
  const links=[...mail.content.matchAll(/href="([^"]+)"/g)].map(m=>m[1]);
  assert.equal(links.length,1);
  assert.ok(['https://mushavobudget.com/privacy#requests','https://mushavobudget.com/contact?topic=Support'].includes(links[0]));
  if(item.event==='verification')assert.match(mail.content,/15 minutes/);
  if(['scheduled','week','day','offered'].includes(item.event))assert.match(mail.content,/11 March 2027.*08:00 UTC/);
  if(item.event==='week')assert.match(mail.subject,/7-day/);
  if(item.event==='day')assert.match(mail.subject,/1-day/);
  if(item.event==='scheduled'&&item.audience==='member')assert.doesNotMatch(mail.content,/cancel this request|account deletion/i);
}
for(const bad of [{event:'constructor'},{action:'constructor'},{code:'12345'},{code:'<script>'},{code:12345678}])
  assert.throws(()=>noticeMail({...cases[0],...bad}));
assert.throws(()=>noticeMail({...row,audience:'account',event:'completed'}));
assert.throws(()=>noticeMail({...row,audience:'owner',event:'scheduled',expires_at:'later'}));

// Use an isolated mock provider. Reject a stale scheduler before requesting a code.
const env={SUPABASE_URL:'https://fixture.invalid',SUPABASE_SERVICE_ROLE_KEY:'fixture',
  ZOHO_CLIENT_ID:'fixture',ZOHO_CLIENT_SECRET:'fixture',ZOHO_REFRESH_TOKEN:'fixture',ZOHO_MAIL_ACCOUNT_ID:'1'};
for(const scenario of ['sent','retry','unknown','unauthorized']){
  let sends=0,finished=0;
  const res=await runReminderJob(new Request(env.SUPABASE_URL,{method:'POST',headers:{'X-Mushavo-Job':'z'.repeat(48)}}),
    name=>env[name],async(url,options)=>{
      const action=new URL(url).pathname.split('/').at(-1);
      if(action==='reminder_job_authorized')return Response.json(scenario!=='unauthorized');
      assert.notEqual(scenario,'unauthorized');
      if(action==='token')return Response.json({access_token:'mock'});
      if(action==='reminder_sender_online')return Response.json(null);
      if(action.startsWith('claim_'))return Response.json(action==='claim_notice_mail'&&!sends?cases[0]:null);
      if(action==='messages'){
        const body=JSON.parse(options.body);sends++;
        assert.equal(body.toAddress,row.to);assert.match(body.content,/00987654/);
        assert.ok(!body.bccAddress&&!body.ccAddress);
        if(scenario==='unknown')throw Error('Ambiguous response');
        if(scenario==='retry')return new Response(null,{status:429});
        return Response.json({status:{code:200},data:{messageId:'fixture'}});
      }
      if(action==='finish_notice_mail'){
        assert.equal(JSON.parse(options.body).p_state,scenario);finished++;
        return new Response(null,{status:204});
      }
      throw Error('Unexpected fixture route');
    });
  assert.equal(sends,scenario==='unauthorized'?0:1);
  assert.equal(finished,sends);
  assert.equal(res.status,scenario==='unauthorized'?403:200);
  assert.doesNotMatch(await res.text(),/00987654|fixture|@/);
}
console.log('Closure emails passed for code delivery, reminder audiences, private destinations and provider outcomes.');

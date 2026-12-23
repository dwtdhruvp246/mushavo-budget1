import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {noticeMail} from '../supabase/functions/bill-reminders/notice-mail.mjs';
import {runReminderJob} from '../supabase/functions/bill-reminders/delivery.mjs';

const workspace=randomUUID(), sample={id:randomUUID(),workspace,lease:randomUUID(),
  to:'user@example.invalid',name:'Kuda',expires_at:'2027-02-07T10:30:00+02:00',
  body:'Ticket text must stay private',email:'other@example.invalid'};
const cases={
  welcome:['Welcome to Mushavo Budget','/workspace'],
  cashbook_ending:['Your Personal Cashbook trial is ending soon','Cashbook'],
  cashbook_expired:['Your Personal Cashbook trial has ended','Cashbook'],
  family_invite:['You’ve been invited to a Family workspace','/sign-in/?next=invitations'],
  family_accepted:['Family invitation accepted','Family & Members'],
  family_rejected:['Family invitation rejected','Family & Members'],
  ticket_submitted:['We received your support ticket','Support'],
  ticket_closed:['Your Mushavo Budget support ticket is closed','Support'],
  support_reply:['New reply from Mushavo Budget Support','Support'],
  deletion_completed:['Your Mushavo Budget account has been deleted','/contact?topic=Support']
};
const messages=Object.keys(cases).map(kind=>({...sample,kind,id:randomUUID(),lease:randomUUID()}));
for(const row of messages){
  const mail=noticeMail(row), [subject,path]=cases[row.kind];
  assert.equal(mail.subject,subject);
  assert.equal(mail.mailFormat,'html');
  assert.doesNotMatch(mail.content,/Ticket text must|example.invalid|<script|<img|undefined|[?&]token/i);
  assert.ok(!mail.content.includes(row.id)&&!mail.content.includes(row.lease));
  const links=[...mail.content.matchAll(/href="([^"]+)"/g)];
  assert.equal(links.length,1);
  const u=new URL(links[0][1].replaceAll('&amp;','&'));
  assert.equal(u.origin,'https://mushavobudget.com');
  if(path.startsWith('/'))assert.equal(u.pathname+u.search,path);
  else {assert.equal(u.pathname,'/workspace');assert.deepEqual(Object.fromEntries(u.searchParams),{workspace,tab:path});}
  if(row.kind==='cashbook_ending')assert.match(mail.content,/7 February 2027.*08:30 UTC/);
  if(row.kind==='welcome')assert.match(mail.content,/Welcome, Kuda!/);
}
for(const kind of ['overdue','payment','constructor','__proto__',''])assert.throws(()=>noticeMail({...sample,kind}));
assert.throws(()=>noticeMail({...sample,kind:'support_reply',workspace:'https://wrong.invalid'}));
assert.throws(()=>noticeMail({...sample,kind:'cashbook_ending',expires_at:'soon'}));
for(const name of [null,'<img>','x&y','https://wrong.invalid','\u202eBill']){
  assert.match(noticeMail({...sample,name,kind:'welcome'}).content,/>Welcome!</);
}

const env={SUPABASE_URL:'https://test.invalid',SUPABASE_SERVICE_ROLE_KEY:'fixture',ZOHO_CLIENT_ID:'fixture',
  ZOHO_CLIENT_SECRET:'fixture',ZOHO_REFRESH_TOKEN:'fixture',ZOHO_MAIL_ACCOUNT_ID:'1'};
for (const scenario of ['normal','badAddress','throttled','unknown','notMigrated','backendDown','finishFailed','noToken']) {
  const input=scenario==='normal'?[...messages]:[{...messages[0],to:scenario==='badAddress'?'a@example.invalid,b@example.invalid':sample.to}];
  const finished=[],sent=[],claims=[];
  const req=new Request(env.SUPABASE_URL,{method:'POST',headers:scenario==='noToken'?{}:{'X-Mushavo-Job':'x'.repeat(48)}});
  const result=await runReminderJob(req,key=>env[key],async(url,options)=>{
    const act=new URL(url).pathname.split('/').at(-1);
    if(act==='reminder_job_authorized')return Response.json(true);
    if(act==='token')return Response.json({access_token:'mock'});
    if(act==='reminder_sender_online')return Response.json(null);
    if(act.startsWith('claim_')){
      claims.push(act);
      if(act!=='claim_notice_mail')return Response.json(null);
      if(scenario==='notMigrated')return new Response(null,{status:404});
      if(scenario==='backendDown')return new Response(null,{status:503});
      return Response.json(input.shift()??null);
    }
    if(act==='messages'){
      sent.push(JSON.parse(options.body));
      if(scenario==='throttled')return new Response(null,{status:429});
      if(scenario==='unknown')throw Error('Uncertain handoff');
      return Response.json({status:{code:200},data:{messageId:'accepted'}});
    }
    if(act==='finish_notice_mail'){
      finished.push(JSON.parse(options.body));
      return new Response(null,{status:scenario==='finishFailed'?500:204});
    }
    throw Error('Unexpected call');
  });
  assert.equal(result.status,scenario==='noToken'?403:['backendDown','finishFailed'].includes(scenario)?503:200);
  assert.doesNotMatch(await result.text(),/user@|Ticket|fixture|lease/i);
  if(scenario==='normal'){
    assert.deepEqual(sent.map(m=>m.subject),Object.values(cases).map(q=>q[0]));
    for(const mail of sent){
      assert.equal(mail.fromAddress,'notifications@mushavobudget.com');assert.equal(mail.toAddress,sample.to);
      assert.ok(!mail.ccAddress&&!mail.bccAddress);
    }
    assert.deepEqual(finished,messages.map(m=>({p_id:m.id,p_lease:m.lease,p_state:'sent',p_provider:'accepted'})));
    for(const name of ['claim_bill_reminder','claim_subscription_mail'])assert.equal(claims.filter(a=>a===name).length,1);
  }else {
    for(const [kind,state] of Object.entries({badAddress:'failed',unknown:'unknown',throttled:'retry',finishFailed:'sent'}))
      if(scenario===kind)assert.deepEqual(finished.map(f=>f.p_state),[state]);
    assert.equal(sent.length,['unknown','throttled','finishFailed'].includes(scenario)?1:0);
  }
}
console.log('All ten customer notice variants, signed-in destinations, queue isolation and safe provider failures passed.');

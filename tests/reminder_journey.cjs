'use strict';

const assert=require('node:assert/strict');

// Stand in for the database and mail provider. The actual delivery worker renders both messages.
function reminderJourneyFixture(family) {
  const workspace={...family,id:'82500000-0000-4000-a000-000000000001',name:'Reminder household'};
  const nominal='2026-11-29', effective='2026-12-02', first='2026-10-29';
  const bill={id:'82500000-0000-4000-a000-000000000002',workspace_id:workspace.id,name:'Weekend transport',
    recurrence:'Monthly',category:'Transport',due_date:first,currency:'USD',decimal_value:'25.00',installment_plan:{
      versions:[{starts:first,first_due:first,anchor_day:29,cadence:'Monthly',amount:'25.00'}],
      slots:[{nominal_due:nominal,effective_due:effective,amount:'46.25'}]}};
  const code='004261', jobs=[], messages=[];
  let preference;
  function settings(body) {
    assert.equal(body.p_workspace,workspace.id);
    if (body.p_action==='request') {
      assert.equal(body.p_zone,'Africa/Johannesburg');
      assert.equal(body.p_time,'09:15');
      preference={enabled:false,timezone:body.p_zone,local_time:body.p_time};
      jobs.push({kind:'verify',code});
      return 'pending';
    }
    assert.equal(body.p_action,'confirm');
    if(body.p_code!==code)return 'incorrect';
    assert.ok(preference);
    preference.enabled=true;
    jobs.push({kind:'due',bill:bill.id,nominal});
    return 'enabled';
  }
  function rows(table) {
    if(table==='reminder_preferences')return preference?[preference]:[];
    if(table==='bills')return [bill];
    if(table==='payments')return [{id:'prior-transport',bill_id:bill.id,due_date:first,paid_date:first,decimal_value:'25.00'}];
    return [];
  }
  async function inbox() {
    const {runReminderJob}=await import('../supabase/functions/bill-reminders/delivery.mjs');
    const env={SUPABASE_URL:'https://db.invalid',SUPABASE_SERVICE_ROLE_KEY:'fixture-service',ZOHO_REGION:'US',
      ZOHO_MAIL_ACCOUNT_ID:'123',ZOHO_CLIENT_ID:'fixture',ZOHO_CLIENT_SECRET:'fixture',ZOHO_REFRESH_TOKEN:'fixture'};
    const token='fixture-scheduler-key-for-local-tests';
    async function fetcher(address,options) {
      const path=new URL(address).pathname;
      if(path.endsWith('/reminder_job_authorized'))return Response.json(true);
      if(path.endsWith('/oauth/v2/token'))return Response.json({access_token:'fixture'});
      if(path.endsWith('/reminder_sender_online'))return new Response(null,{status:204});
      if(path.endsWith('/claim_subscription_mail')||path.endsWith('/claim_notice_mail'))return Response.json(null);
      if(path.endsWith('/claim_bill_reminder')){
        const next=jobs.shift();
        return Response.json(next?{id:'fake-job',lease:'fake-lease',to:'owner@example.invalid',workspace:workspace.id,unsubscribe:'fake-unsubscribe',...next}:null);
      }
      if(path.endsWith('/messages')){
        const message=JSON.parse(options.body);
        assert.equal(message.toAddress,'owner@example.invalid');
        messages.push(message.content);
        return Response.json({status:{code:200},data:{messageId:'test-receipt'}});
      }
      if(path.endsWith('/finish_bill_reminder')){
        assert.equal(JSON.parse(options.body).p_state,'sent');
        return new Response(null,{status:204});
      }
      throw Error('Unexpected request from the reminder fixture: '+path);
    }
    const result=await runReminderJob(new Request(env.SUPABASE_URL,{method:'POST',headers:{'X-Mushavo-Job':token}}),k=>env[k],fetcher);
    assert.equal(result.status,200);
    return messages;
  }
  return {workspace,settings,rows,inbox};
}

async function checkReminderJourney({frame,doc,q,open,until,expect}) {
  document.cookie='reminder_fixture=1; path=/';
  const scope='82500000-0000-4000-a000-000000000001';
  const bill='82500000-0000-4000-a000-000000000002';
  const settings='[data-planner="reminders"]', confirm='form[data-form=bp-reminder-confirm]';
  const messages=async()=>await (await fetch('/fixture/reminder-inbox')).json();
  async function followFromSignedOut(message) {
    const link=message.split(/\s+/).map(text=>URL.canParse(text)?new URL(text):null)
      .find(url=>url?.origin==='https://mushavobudget.com' && url.pathname==='/workspace');
    expect(link,'The reminder did not include a workspace link.');
    if(q('#dialog[open]'))q('#dialog [data-close]').click();
    q('#workspace-content [data-signout]').click();
    await until(()=>!localStorage.getItem('mb.session') && doc().location.pathname==='/','Sign-out did not clear the account.');
    await open(link.pathname+link.search,'form[data-form=login]');
    expect(!q('[data-payment-history-detail]'),'A signed-out reminder disclosed payment details.');
    const login=q('form[data-form=login]');
    login.elements.email.value='owner@example.invalid';
    login.elements.password.value='fictional-reminder-password';
    login.requestSubmit();
    await until(()=>doc().location.pathname.replace(/\/$/,'')==='/workspace' && q('#workspace-content'),
      'Password sign-in from the reminder failed.');
    expect(new URL(doc().location.href).searchParams.get('workspace')===scope,
      'Sign-in lost the reminder’s original workspace.');
    return link.pathname+link.search;
  }
  await open('/workspace?workspace='+scope+'&tab=Settings',settings);
  q(settings).click();
  const request='form[data-form=bp-reminder-request]';
  await until(()=>q(request),'Reminder settings did not open.');
  q(request).elements.zone.value='Africa/Johannesburg';
  q(request).elements.time.value='09:15';
  q(request).requestSubmit();
  await until(()=>q(confirm),'Requesting reminder verification did not reveal the code entry.');
  const [verification]=await messages();
  const code=/\b\d{6}\b/.exec(verification)?.[0];
  expect(code==='004261','Verification email lost the leading zeros in its six-digit code.');
  const verificationPath=await followFromSignedOut(verification);
  await until(()=>q(settings) && q(confirm),'The emailed verification link did not reopen the code form after signing in.');
  q(confirm).elements.code.value=code;
  q(confirm).requestSubmit();
  await until(()=>q('#dialog')?.textContent.includes('enabled for this workspace'),'The emailed code did not enable reminders.');
  const [,reminder]=await messages();
  expect(reminder && !reminder.includes('Weekend transport') && !reminder.includes('46.25'),'The due reminder exposed private bill details.');
  const duePath=await followFromSignedOut(reminder);
  const selected='[data-history-bill="'+bill+'"] [data-planner="installment"][data-day="2026-12-02"]';
  await until(()=>q(selected),'The reminder did not select the rescheduled installment.');
  if(!q('#dialog[open]'))q(selected).click();
  await until(()=>q('#dialog[open] .bp-facts'),'The installment details did not open.');
  const facts=Object.fromEntries([...doc().querySelectorAll('#dialog .bp-facts dt')].map(dt=>[dt.textContent,dt.nextElementSibling.textContent]));
  expect(facts['Due date']==='2026-12-02' && facts.Remaining?.includes('46.25') && facts.Recorded?.includes('0.00'),
    'The reminder opened a different date, amount or payment from the linked installment.');
  document.cookie='reminder_access=revoked; path=/';
  for (const path of [verificationPath,duePath]) {
    await open(path,'#workspace-content > a');
    expect(q('#workspace-content').textContent.includes('unavailable') && !q(settings) && !q('#dialog[open]') &&
      !q('[data-payment-history-detail]'),'A reminder revealed information or opened settings for an inaccessible workspace.');
  }
  document.cookie='reminder_access=; path=/; max-age=0';
  document.cookie='reminder_fixture=; path=/; max-age=0';
  await open('/workspace?workspace=currency-personal&tab=Settings',settings);
}

module.exports={reminderJourneyFixture,checkReminderJourney};

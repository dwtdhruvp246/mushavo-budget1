import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {runReminderJob} from '../supabase/functions/bill-reminders/delivery.mjs';

const [statusFile,project]=process.argv.slice(2);
assert.match(project,/^mb-audit-src-[a-zA-Z0-9]+$/);
const status=JSON.parse(readFileSync(statusFile,'utf8'));
function loopback(address) {
  const url=new URL(address);
  assert.ok(url.protocol==='http:' && ['localhost','127.0.0.1'].includes(url.hostname));
  return url.origin;
}
const db=loopback(status.API_URL);
const inbox=loopback(status.MAILPIT_URL || status.INBUCKET_URL || 'http://127.0.0.1:54324');
function sql(statement) {
  return execFileSync('docker',['exec','-i','supabase_db_'+project,'sh','-c',
    'export PGPASSWORD="$POSTGRES_PASSWORD"; exec psql -XqAt -v ON_ERROR_STOP=1 -h 127.0.0.1 -U supabase_admin -d postgres'],
    {input:statement,encoding:'utf8'}).trim();
}
assert.equal(sql("select count(*) from vault.secrets where name='mushavo_reminder_endpoint'"),'0');
assert.equal(sql('select enabled_at is null from mushavo_internal.subscription_mail_config where singleton'),'t');
const token=sql("select decrypted_secret from vault.decrypted_secrets where name='mushavo_reminder_cron_token'");
assert.ok(token.length>=32);
const env={SUPABASE_URL:db,SUPABASE_SERVICE_ROLE_KEY:status.SERVICE_ROLE_KEY,
  ZOHO_CLIENT_ID:'fixture',ZOHO_CLIENT_SECRET:'fixture',ZOHO_REFRESH_TOKEN:'fixture',ZOHO_MAIL_ACCOUNT_ID:'1'};
assert.equal(sql('select enabled_at is null from mushavo_internal.payment_mail_config where singleton'),'t');
const owner=randomUUID(), admin=randomUUID(), finance=randomUUID(), support=randomUUID();
const pending=randomUUID(), banned=randomUUID(), familyPrice=randomUUID(), personalPrice=randomUUID();
const users=[owner,admin,finance,support,pending,banned];
const email=id=>'payment-'+id+'@example.invalid';
const sender='notifications@mushavobudget.com';
const attempts=[], received=new Set();
async function mailbox(path,body) {
  const res=await fetch(inbox+'/api/v1/'+path,{method:body?'POST':'GET',redirect:'error',
    headers:{'Content-Type':'application/json'},body:body && JSON.stringify(body)});
  assert.ok(res.ok,'Isolated inbox returned '+res.status);
  if(!body)return res.json();
}
// Only PostgREST and the local inbox can receive requests. No live Zoho credentials or HTTP calls.
async function localDelivery(input,options) {
  const url=new URL(input);
  if(url.origin===db && url.pathname.startsWith('/rest/v1/rpc/'))return fetch(url,{...options,redirect:'error'});
  if(url.href==='https://accounts.zoho.com/oauth/v2/token')return Response.json({access_token:'fixture'});
  assert.equal(url.href,'https://mail.zoho.com/api/accounts/1/messages');
  const mail=JSON.parse(options.body);
  attempts.push(mail.toAddress);
  assert.ok(users.some(id=>email(id)===mail.toAddress));
  assert.equal(mail.fromAddress,sender);
  assert.equal(mail.mailFormat,'html');
  assert.ok(!mail.ccAddress && !mail.bccAddress);
  await mailbox('send',{From:{Email:mail.fromAddress},To:[{Email:mail.toAddress}],Subject:mail.subject,HTML:mail.content});
  return Response.json({status:{code:200},data:{messageId:randomUUID()}});
}
async function deliver() {
  const req=new Request(db+'/functions/v1/bill-reminders',{method:'POST',headers:{'X-Mushavo-Job':token}});
  assert.equal((await runReminderJob(req,k=>env[k],localDelivery)).status,200);
}
// Check provider attempts and inbox contents independently. The worker catches
// transport failures, so an invalid outbound request must also fail this test.
async function check(recipients,subject,path,params,amount=null) {
  sql('select mushavo_internal.reminder_tick()');
  await Promise.all([deliver(),deliver()]);
  sql('select mushavo_internal.reminder_tick()');
  await deliver();
  const expected=recipients.map(email).sort();
  assert.deepEqual(attempts.splice(0).sort(),expected,subject);
  const messages=(await mailbox('messages?limit=100')).messages.filter(m=>
    !received.has(m.ID) && m.To.some(to=>users.some(id=>to.Address===email(id))));
  assert.deepEqual(messages.map(m=>m.To[0].Address).sort(),expected);
  for(const message of messages) {
    received.add(message.ID);
    const item=await mailbox('message/'+message.ID);
    assert.equal(item.Subject,subject);
    assert.equal(item.To.length,1);
    assert.equal(item.From.Address,sender);
    assert.doesNotMatch(item.HTML,/Test reference|Private note|Private decision|Fixture payer|Cash desk/);
    if(amount)assert.ok(item.HTML.includes(amount),'Receipt must show the approved invoice amount');
    else assert.doesNotMatch(item.HTML,/USD|Household fixture/);
    const link=new URL(item.HTML.match(/<a [^>]*href="([^"]+)"/)[1].replaceAll('&amp;','&'));
    assert.equal(link.origin+link.pathname,'https://mushavobudget.com'+path);
    assert.deepEqual(Object.fromEntries(link.searchParams),params);
  }
}
const session=id=>`set local role authenticated;
  set local request.jwt.claims='{"sub":"${id}","aal":"${id===owner?'aal1':'aal2'}"}';`;

sql(`begin;
  set constraints all immediate;
  insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data,banned_until) values
    ${users.map(id=>`('${id}','${email(id)}',${id===pending?'null':'now()'},
      '${id===owner?'{}':'{"staff_only":true}'}',${id===banned?"now()+interval '1 day'":'null'})`).join(',')};
  insert into public.staff(user_id,role) values
    ('${admin}','Super Admin'),('${finance}','Finance'),('${support}','Support'),
    ('${pending}','Finance'),('${banned}','Finance');
  insert into auth.mfa_factors(user_id,id,factor_type,status,created_at,updated_at) values
    ('${admin}',gen_random_uuid(),'totp','verified',now(),now()),
    ('${finance}',gen_random_uuid(),'totp','verified',now(),now());
  insert into public.prices(id,plan,cycle,currency,amount,included_seats,monthly_seat_price) values
    ('${familyPrice}','Family','Monthly','USD',25.75,3,4.75),
    ('${personalPrice}','Personal','Monthly','USD',12.50,1,null);
  update mushavo_internal.subscription_mail_config set enabled_at=now() where singleton;
  update mushavo_internal.payment_mail_config set enabled_at=now() where singleton;
  ${session(admin)}
  select public.save_payment_method('cash','{"instructions":"Cash desk at the fictional office."}'::jsonb,true,0,'ZW');
  commit;`);

try {
  const personal=sql(`select id from public.workspaces where owner_id='${owner}' and kind='Personal'`);
  assert.match(personal,/^[0-9a-f-]{36}$/);
  async function purchase(args,subject,amount) {
    const decline=subject==='Your payment was declined';
    const id=randomUUID(), reviewer=decline?admin:finance;
    // Retry with the same quote and request ID, as after losing a response.
    sql(`begin;
      ${session(owner)}
      do $$declare q jsonb; begin
        q:=public.billing_quote(${args},'ZW');
        for n in 1..2 loop
          perform public.billing_submit('${id}',${args},q,'Cash',current_date,
            'Test reference ${id}','Private note',null,'Fixture payer');
        end loop;
      end$$;
      commit;`);
    assert.equal(sql(`select quote_snapshot->>'payment_country' from public.invoices where id='${id}'`),'ZW');
    await check([finance],'Payment awaiting review','/admin',{tab:'Finance',record:id});
    assert.equal(sql(`select count(*) from mushavo_internal.payment_mail
      where invoice_id='${id}' and recipient='${admin}'`),'0','No Super Admin email should be queued');
    sql(`begin;
      ${session(reviewer)}
      select public.billing_review('${id}',${!decline},'Private decision');
      select public.billing_review('${id}',${!decline},'Private decision');
      commit;`);
    if(decline) {
      await check([owner],subject,'/workspace',{workspace:personal,tab:'Subscription',review:id});
      assert.equal(sql(`select count(*) from public.workspaces where owner_id='${owner}' and kind='Family'`),'0');
      return;
    }
    const [workspace,receipt]=sql(`select i.workspace_id,i.receipt from public.invoices i
      join public.workspaces w on w.id=i.workspace_id and w.owner_id=i.user_id
      where i.id='${id}' and i.status='Approved' and i.user_id='${owner}' and w.paid_through=i.term_end`).split('|');
    assert.match(receipt,/^[0-9a-f-]{36}$/);
    assert.match(workspace,/^[0-9a-f-]{36}$/);
    await check([owner],subject,'/workspace',{workspace,tab:'Subscription',receipt},amount);
    return workspace;
  }
  const createFamily=`'${personal}','${familyPrice}','new',3,'Household fixture'`;
  const payPersonal=`'${personal}','${personalPrice}','renew',1,null`;
  const newReceipt='Payment approved – Your subscription receipt';
  await purchase(createFamily,'Your payment was declined');
  const family=await purchase(createFamily,newReceipt,'USD 25.75');
  assert.notEqual(family,personal);
  // Family charges half the monthly rate in the first half of this billing month.
  assert.equal(await purchase(`'${family}','${familyPrice}','seats',1,null`,
    'Payment approved – Additional places receipt','USD 2.38'),family);
  // Both first Personal and subsequent renewal use the same 'renew' RPC action.
  assert.equal(await purchase(payPersonal,newReceipt,'USD 12.50'),personal);
  assert.equal(await purchase(payPersonal,'Subscription renewed successfully – Payment receipt','USD 12.50'),personal);
  assert.equal(received.size,10);
  // Only the genuine renewal is handled by the pre-existing subscription queue.
  assert.equal(sql(`select count(*),count(*) filter(where state='sent' and attempts=1)
    from mushavo_internal.payment_mail where invoice_id in
    (select id from public.invoices where user_id='${owner}')`),'9|9');
  assert.equal(sql(`select count(*),count(*) filter(where kind='approved' and state='sent' and attempts=1)
    from mushavo_internal.subscription_mail where owner_id='${owner}'`),'1|1');
} finally {
  // Restore both queues and the Cash option before the other inbox and restore tests.
  sql(`begin;
    ${session(admin)}
    select public.save_payment_method('cash','{}'::jsonb,false,1,'ZW');
    reset role;
    update mushavo_internal.payment_mail_config set enabled_at=null where singleton;
    update mushavo_internal.subscription_mail_config set enabled_at=null where singleton;
    delete from mushavo_internal.billing_history where invoice_id in (select id from public.invoices where user_id='${owner}');
    delete from public.invoices where user_id='${owner}';
    delete from public.prices where id in ('${familyPrice}','${personalPrice}');
    delete from public.workspaces where owner_id='${owner}';
    delete from public.staff where user_id in ('${admin}','${finance}','${support}','${pending}','${banned}');
    delete from auth.mfa_factors where user_id in ('${admin}','${finance}');
    delete from auth.users where id in (${users.map(id=>`'${id}'`).join(',')});
    commit;`);
}
assert.equal(sql(`select not enabled and details='{}'::jsonb from mushavo_internal.payment_methods where country='ZW' and key='cash'`),'t');
assert.equal(sql(`select count(*) from mushavo_internal.payment_method_changes where changed_by='${admin}'`),'0');
console.log('Isolated inbox verified 5 Finance alerts, no Super Admin email and 5 owner decisions, including extra places, first Personal approval and a single renewal receipt.');

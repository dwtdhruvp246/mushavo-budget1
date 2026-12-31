'use strict';
// Disposable PostgreSQL only. Transactions must commit for the competing
// connection to observe the outcome. All data goes away with the test cluster.
const assert = require('node:assert/strict');
const id = n => '122d0000-0000-4000-8000-' + String(n).padStart(12, '0');
const address = n => 'company-race-' + n + '@example.invalid';

async function login(client, buyer, session) {
  await client.query('begin; set local role authenticated; set local timezone=\'UTC\'');
  await client.query("select set_config('request.jwt.claim.sub',$1,true), set_config('request.jwt.claims',$2,true)", [
    id(buyer), JSON.stringify({sub:id(buyer), role:'authenticated', email:address(buyer), session_id:id(session)})
  ]);
}

async function seed(admin) {
  await admin.query(`
    begin;
    set constraints all immediate;
    do $$begin
      if inet_server_addr() is distinct from '127.0.0.1'::inet or not mushavo_internal.separated()
        or exists(select from mushavo_internal.notice_mail_config where enabled_at is not null)
        or exists(select from mushavo_internal.payment_mail_config where enabled_at is not null)
        or exists(select from mushavo_internal.subscription_mail_config where enabled_at is not null)
      then raise exception 'Use a local isolated database with mail disabled'; end if;
    end$$;
    update public.billing_catalog set available=true where plan='Business';
    insert into public.prices(id,plan,cycle,currency,amount,included_seats,term_seat_price)
      values('${id(50)}','Business','Annual','USD',120,3,24);
    insert into auth.users(id,email,email_confirmed_at,confirmation_sent_at,raw_app_meta_data,raw_user_meta_data)
      values('${id(1)}','${address(1)}',now(),now()-interval '1 minute','{"provider":"email","account_type":"business"}','{}'),
            ('${id(2)}','${address(2)}',now(),now()-interval '1 minute','{"provider":"email"}','{"business_signup":"join"}'),
            ('${id(3)}','${address(3)}',now(),now()-interval '1 minute','{"provider":"email"}','{"business_signup":"create"}');
    insert into auth.sessions(id,user_id,created_at) values
      ('${id(11)}','${id(1)}',now()), ('${id(12)}','${id(2)}',now()), ('${id(13)}','${id(3)}',now()),
      ('${id(22)}','${id(2)}',now()), ('${id(23)}','${id(3)}',now());
    insert into public.workspaces(id,owner_id,name,kind,plan,paid_through,seats,business_setup_complete)
      values('${id(40)}','${id(1)}','Race employer','Business','Business',now()+interval '1 year',4,true);
    commit;`);
  await login(admin,1,11);
  await admin.query(`insert into public.invites(workspace_id,email,role)
    values($1,$2,'Member'),($1,$3,'Reviewer')`,[id(40), address(2), address(3)]);
  await admin.query('commit');
}

async function race(admin, checkout, invitation, buyer, payFirst) {
  const name = 'Race buyer ' + buyer;
  const offer = (await admin.query('select id from public.invites where workspace_id=$1 and recipient_id=$2',
    [id(40),id(buyer)])).rows[0].id;
  // The browser already has a real order and quote before either tap.
  await login(checkout,buyer,10+buyer);
  const state = (await checkout.query('select public.business_onboarding() as initial')).rows[0].initial;
  assert.equal(state.can_create,true);
  assert.equal(state.invitations[0].id,offer);
  assert.equal(state.invitations[0].can_accept,true);
  const link = (await checkout.query("select public.start_company_checkout($1,3,$2,'ZW') as link",
    [id(50),name])).rows[0].link;
  const request = (await checkout.query("select public.read_browser_checkout($1)->>'request_id' as id",[link])).rows[0].id;
  const quote = (await checkout.query("select public.billing_quote(null,$1,'new',3,$2,'ZW') as value",
    [id(50),name])).rows[0].value;
  assert.equal(quote.business_order,true);
  assert.equal(quote.buyer_id,id(buyer));
  await checkout.query('commit');

  await login(checkout,buyer,10+buyer);
  await login(invitation,buyer,20+buyer);
  const submit = () => checkout.query(`select public.billing_submit($1,null,$2,'new',3,$3,$4,
    'Other',current_date,'Fictional race payment',null,null,'Fixture buyer')`,[request,id(50),name,quote]);
  const accept = () => invitation.query('select public.accept_invite($1)',[offer]);
  const [winner,loser,first,second] = payFirst ?
    [checkout,invitation,submit,accept] : [invitation,checkout,accept,submit];
  await first();
  const contender = second().then(()=>null, error=>error);
  let overlapped = false;
  for (let i=0;i<150;i++) {
    const result = await admin.query('select $1 = any(pg_blocking_pids($2)) as blocked',[winner.processID,loser.processID]);
    if (result.rows[0].blocked) { overlapped = true; break; }
    await new Promise(resolve=>setTimeout(resolve,10));
  }
  await winner.query('commit');
  const error = await contender;
  await loser.query('rollback');
  assert.equal(overlapped,true,'The two requests must overlap on separate connections');
  assert.equal(error?.code,'42501','Only the first role choice may succeed');
  const result = (await admin.query(`select
    (select count(*)::int from public.members where user_id=$1) as seats,
    (select status from public.invites where id=$2) as invitation,
    (select count(*)::int from public.invoices where user_id=$1) as invoices,
    (select count(*)::int from public.workspaces where owner_id=$1) as owned,
    exists(select from public.invoices where id=$3 and user_id=$1 and status='In review'
      and amount=120 and currency='USD' and workspace_id is null and source_workspace_id is null
      and plan='Business' and purchase_type='new') as pending`,[id(buyer),offer,request])).rows[0];
  assert.deepEqual(result,payFirst
    ? {seats:0,invitation:'Pending',invoices:1,owned:0,pending:true}
    : {seats:1,invitation:'Accepted',invoices:0,owned:0,pending:false});
  await login(invitation,buyer,20+buyer);
  const after = (await invitation.query('select public.business_onboarding() as state, public.member_role($1) as role',
    [id(40)])).rows[0];
  assert.equal(after.state.can_create,false);
  assert.equal(after.role,payFirst ? null : 'Member');
  if (payFirst) {
    assert.equal(after.state.invitations[0].id,offer);
    assert.equal(after.state.invitations[0].can_accept,false);
  } else assert.deepEqual(after.state.invitations,[]);
  await invitation.query('rollback');
  console.log('PASS simultaneous Business checkout and invitation, '+(payFirst?'payment':'membership')+' committed first');
}

module.exports = async function companyRace(connect) {
  const admin=await connect(), checkout=await connect(), invitation=await connect();
  try {
    await seed(admin);
    await race(admin,checkout,invitation,2,false);
    await race(admin,checkout,invitation,3,true);
  } finally {
    await Promise.all([admin.end(),checkout.end(),invitation.end()]);
  }
};

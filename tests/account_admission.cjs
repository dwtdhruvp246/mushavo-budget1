'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createHash, randomBytes } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');

const status = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
function localUrl(address) {
  const url = new URL(address);
  assert.ok(['127.0.0.1', 'localhost'].includes(url.hostname) && url.protocol === 'http:',
    'Account fixtures require a disposable local service');
  return url;
}
const origin = localUrl(status.API_URL);
const anon = status.ANON_KEY;
const service = status.SERVICE_ROLE_KEY;
assert.ok(anon && service);
async function call(route, {token, method = 'GET', body} = {}) {
  const response = await fetch(new URL(route, origin), {
    method, redirect:'error', headers:{apikey:token === service ? service : anon,
      ...(token && {Authorization:'Bearer '+token}), 'Content-Type':'application/json'},
    ...(body && {body:JSON.stringify(body)})
  });
  const raw = await response.text();
  const value = raw ? JSON.parse(raw) : null;
  // Limit release log output to stable codes and diagnostic categories.
  const code = String(value?.error_code || response.headers.get('x-sb-error-code') || value?.code || '');
  const detail = String(value?.msg || value?.message || value?.error_description || '');
  const reasons = [[/signing method|algorithm/i,'algorithm'],[/signature/i,'signature'],[/token is expired|expired token/i,'expired token'],
    [/missing.*claim|required.*claim/i,'missing claim'],[/not allowed|not authorized|unauthorized/i,'not authorized']];
  return {status:response.status, value, code:/^[a-z0-9_]{1,48}$/i.test(code)?code:'',
    reason:reasons.find(([pattern])=>pattern.test(detail))?.[1] || ''};
}
function success(result, label) {
  assert.ok(result.status >= 200 && result.status < 300, [label,'returned',result.status,result.code,result.reason].filter(Boolean).join(' '));
  return result.value;
}
const credentials = name => ({email:`admission-${name}@example.com`,password:randomBytes(24).toString('base64url')});
const callbackUrl = 'http://127.0.0.1:3000/confirm-email/';
function confirmationRequest() {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return {verifier, body:{code_challenge:challenge,code_challenge_method:'s256'}};
}
function sendSignup(user, flow, data) {
  return call('/auth/v1/signup?redirect_to=' + encodeURIComponent(callbackUrl), {
    method:'POST',body:{...user,data,...flow.body}
  });
}
const exchange = (authCode, verifier) => call('/auth/v1/token?grant_type=pkce', {
  method:'POST',body:{auth_code:authCode,code_verifier:verifier}
});
const login = user => call('/auth/v1/token?grant_type=password', {method:'POST',body:user});
const grant = (table, row) => call('/rest/v1/' + table, {token:service,method:'POST',body:row});
const rpc = (fn, token, body = {}) => call('/rest/v1/rpc/' + fn, {token,method:'POST',body});
async function confirmed(user) {
  return success(await call('/auth/v1/admin/users', {token:service,method:'POST',body:{...user,email_confirm:true}}), 'Create confirmed fixture');
}
function denied(result, label) {
  assert.ok(result.status >= 400 && !result.value?.access_token, `${label} must issue no session (${result.status})`);
  assert.match(String(result.value?.msg || result.value?.message || result.value?.error_description), /waiting for access approval/i, label);
}
async function confirmationLink(email, previousMail) {
  const mailbox = localUrl(status.MAILPIT_URL || status.INBUCKET_URL || 'http://127.0.0.1:54324');
  for (let attempt = 0; attempt < 20; attempt++) {
    const list = await (await fetch(new URL('/api/v1/messages', mailbox))).json();
    const mail = list.messages?.find(message => message.ID !== previousMail && message.To.some(to => to.Address === email));
    if (!mail) { await delay(300); continue; }
    const details = await (await fetch(new URL('/api/v1/message/' + mail.ID, mailbox))).json();
    const source = details.HTML || details.Text;
    const link = source.match(/https?:\/\/[^"'\s<>]+\/auth\/v1\/verify\?[^"'\s<>]+/);
    assert.ok(link, 'Local confirmation email contains an Auth link');
    const url = localUrl(link[0].replaceAll('&amp;', '&'));
    assert.equal(url.port, origin.port);
    return {url, mailId:mail.ID};
  }
  throw Error('Local confirmation email did not arrive');
}
async function verifyConfirmation(link, expired = false) {
  const response = await fetch(link, {redirect:'manual'});
  assert.ok(response.status >= 300 && response.status < 400, 'Email link redirects to Mushavo');
  const destination = new URL(response.headers.get('Location'));
  assert.equal(destination.origin + destination.pathname, callbackUrl, 'Email link returns to the confirmation page');
  const fragment = new URLSearchParams(destination.hash.slice(1));
  assert.ok(!fragment.has('access_token') && !fragment.has('refresh_token'), 'Email verification does not issue a session');
  const code = destination.searchParams.get('code');
  assert.equal(Boolean(code), !expired, 'Only a fresh confirmation returns an authorization code');
  const error = destination.searchParams.get('error') || fragment.get('error');
  assert.equal(Boolean(error), expired, 'Repeated verification must identify the used link');
  return code;
}
async function staffCount(path, token) {
  const response=await fetch(new URL('/rest/v1/'+path,origin),{
    headers:{apikey:anon,Authorization:'Bearer '+token,Prefer:'count=exact'}
  });
  assert.equal(response.ok,true,'Staff count must use an approved read route: '+response.status);
  const range=/\/(\d+)$/.exec(response.headers.get('Content-Range')||'');
  assert.ok(range,'Exact staff count missing');
  assert.deepEqual(await response.json(),[],'Counting must not return customer records');
  return Number(range[1]);
}
async function run() {
  const consoleUser = credentials('staff');
  const staff = await confirmed(consoleUser);
  denied(await login(consoleUser), 'Confirmed Auth-only identity');
  assert.equal(success(await call('/rest/v1/workspaces?select=id&owner_id=eq.' + staff.id, {token:service}), 'Read fixture workspaces').length, 0);
  success(await grant('staff', {user_id:staff.id,role:'Super Admin'}), 'Assign staff');
  const staffSession = success(await login(consoleUser), 'Staff sign-in');
  const admin = staffSession.access_token;
  assert.deepEqual(success(await rpc('app_access', admin), 'Staff role'), {customer:false,staff_role:'Super Admin'});
  assert.equal((await call('/rest/v1/workspaces?select=id', {token:admin})).status, 403, 'Staff-only account uses the staff console');

  const customer = credentials('customer');
  const approvedFlow = confirmationRequest();
  const signup = success(await sendSignup(customer, approvedFlow, {currency:'KWD',currencies:['KWD','EUR','JPY']}), 'Public sign-up');
  assert.ok(signup.id && !signup.access_token, 'Sign-up is pending');
  const directory = success(await rpc('customer_access_directory', admin), 'Pending list');
  assert.ok(directory.some(u => u.user_id === signup.id && !u.approved), 'Super Admin can find the pending customer');
  assert.equal(await staffCount('rpc/customer_access_directory?select=user_id&approved=eq.false&limit=0',admin),
    directory.filter(u=>!u.approved).length,'Analytics pending total agrees with the directory');
  const workspaces=success(await rpc('platform_directory',admin),'Staff workspace directory');
  for(const kind of ['Personal','Family','Business']){
    assert.equal(await staffCount('rpc/platform_directory?select=wid&kind=eq.'+kind+'&limit=0',admin),
      workspaces.filter(w=>w.kind===kind).length,'Analytics count for '+kind);
  }
  const windowStart=new Date(Date.now()-29*86400000).toISOString();
  const until=new Date().toISOString();
  const activity=new URLSearchParams({select:'id,created_at',created_at:'gte.'+windowStart,
    and:'(created_at.lte.'+until+')',order:'created_at.desc,id.desc',limit:'250',offset:'0'});
  success(await call('/rest/v1/tickets?'+activity,{token:admin}),'Staff activity date window');
  assert.equal(success(await call('/rest/v1/workspaces?select=id&owner_id=eq.' + signup.id, {token:service}), 'Pending workspaces').length, 0);

  for (const role of ['Finance','Support']) {
    const account = credentials(role.toLowerCase());
    const identity = await confirmed(account);
    success(await grant('staff', {user_id:identity.id,role}), 'Assign limited staff');
    const session = success(await login(account), 'Limited staff login');
    assert.deepEqual(success(await rpc('app_access',session.access_token), 'Limited staff role'), {customer:false,staff_role:role});
    assert.equal((await rpc('approve_customer',session.access_token,{p_user_id:signup.id})).status, 403, 'Customer approval belongs to Super Admin');
    assert.equal((await rpc('customer_access_directory',session.access_token)).status, 403);
  }
  success(await rpc('approve_customer',admin,{p_user_id:signup.id}), 'Customer approval');
  success(await rpc('approve_customer',admin,{p_user_id:signup.id}), 'Repeat approval');
  const approvedCode = await verifyConfirmation((await confirmationLink(customer.email)).url);
  const approvedSession = success(await exchange(approvedCode,approvedFlow.verifier), 'Redeem approved confirmation');
  assert.equal(approvedSession.user.id, signup.id);
  const session = success(await login(customer), 'Approved customer login');
  const access = session.access_token;
  assert.deepEqual(success(await rpc('app_access',access), 'Customer access'), {customer:true,staff_role:null});
  const spaces = success(await call('/rest/v1/workspaces?select=id,currency,additional_currencies', {token:access}), 'Personal workspace');
  assert.equal(spaces.length, 1);
  assert.equal(spaces[0].currency, 'KWD');
  assert.deepEqual(spaces[0].additional_currencies,['EUR','JPY'], 'Confirmation and approval must preserve signup currencies');
  success(await call('/rest/v1/workspaces?id=eq.'+spaces[0].id,{
    token:access,method:'PATCH',body:{currency:'USD',additional_currencies:['KWD','JPY']}
  }), 'Update my budgeting currencies');
  const savedSettings=success(await call('/rest/v1/workspaces?id=eq.'+spaces[0].id+'&select=currency,additional_currencies',{token:access}), 'Reopen budgeting settings');
  assert.deepEqual(savedSettings,[{currency:'USD',additional_currencies:['KWD','JPY']}]);
  success(await call('/rest/v1/accounts',{token:access,method:'POST',body:{
    workspace_id:spaces[0].id,name:'Exact dinar account',kind:'Bank',currency:'KWD',
    opening:'99999999999999.999',balance_date:'2026-01-01'
  }}),'Save exact currency amount');
  const exact = success(await call('/rest/v1/accounts?select=*,decimal_value:opening::text',{token:access}),'Read amount as decimal text');
  assert.equal(exact[0].decimal_value,'99999999999999.999','API must retain all digits at the ledger limit');
  assert.equal((await rpc('customer_access_directory',access)).status, 403, 'Customer cannot list other identities');
  assert.equal((await call('/rest/v1/users', {token:access,method:'POST',body:{user_id:staff.id}})).status, 403, 'Customer cannot approve another account');
  success(await call('/rest/v1/users?user_id=eq.'+signup.id, {token:service,method:'DELETE'}), 'Remove approval');
  denied(await login(customer), 'Password after approval removal');
  denied(await call('/auth/v1/token?grant_type=refresh_token',{method:'POST',body:{refresh_token:session.refresh_token}}), 'Refresh after approval removal');
  denied(await call('/rest/v1/workspaces?select=id',{token:access}), 'Previously issued access token');
  success(await rpc('approve_customer',admin,{p_user_id:signup.id}), 'Restore approval');
  const again = success(await login(customer), 'Reapproved customer');
  assert.equal(success(await call('/rest/v1/workspaces?select=id',{token:again.access_token}), 'Existing workspace')[0].id, spaces[0].id);

  const early = credentials('early-confirmation');
  const pendingFlow = confirmationRequest();
  const earlyUser = success(await sendSignup(early,pendingFlow), 'Second public signup');
  const earlyLink = await confirmationLink(early.email);
  const earlyCode = await verifyConfirmation(earlyLink.url);
  denied(await exchange(earlyCode,pendingFlow.verifier), 'Email verified before approval');
  const state = success(await call('/auth/v1/admin/users/'+earlyUser.id,{token:service}), 'Check verified email status');
  assert.ok(state.email_confirmed_at, 'The first confirmation persists before approval, even after a denied exchange');
  denied(await login(early), 'Confirmed account still requires staff approval');
  await verifyConfirmation(earlyLink.url, true);
  success(await rpc('approve_customer', admin, {p_user_id:earlyUser.id}), 'Approve following an early email click');
  success(await login(early), 'Sign in after an early confirmation and explicit approval');

  const existing = credentials('resend');
  const initial = success(await call('/auth/v1/signup',{method:'POST',body:existing}), 'Existing unconfirmed signup');
  const originalMail = await confirmationLink(existing.email);
  await delay(1100);
  const resendFlow = confirmationRequest();
  success(await call('/auth/v1/resend?redirect_to='+encodeURIComponent(callbackUrl), {
    method:'POST',body:{email:existing.email,type:'signup',...resendFlow.body}
  }), 'Request a fresh confirmation');
  const replacement = await confirmationLink(existing.email,originalMail.mailId);
  const replacementCode = await verifyConfirmation(replacement.url);
  denied(await exchange(replacementCode,resendFlow.verifier), 'Resent link still needs customer approval');
  const updated = success(await call('/auth/v1/admin/users/'+initial.id,{token:service}), 'Check resent confirmation');
  assert.ok(updated.email_confirmed_at, 'A fresh email must confirm an earlier signup before approval');
  success(await rpc('approve_customer',admin,{p_user_id:initial.id}), 'Approve a confirmed resend');
  success(await login(existing), 'Sign in with original credentials after a resent confirmation');

  success(await grant('users',{user_id:staff.id}), 'Explicit dual membership');
  assert.deepEqual(success(await rpc('app_access',admin),'Current dual membership'), {customer:true,staff_role:'Super Admin'});
  console.log('First and resent email links verified the address before approval and returned to the confirmation page. Pending accounts received no session. Approved users could sign in.');
  console.log('Auth-only login denied. Public signup, explicit approval, email confirmation, all staff roles, stale sessions, revocation and reapproval passed.');
}
run().catch(error => { console.error(error.message); process.exitCode = 1; });

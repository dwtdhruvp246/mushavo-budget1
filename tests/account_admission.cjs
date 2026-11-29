'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { randomBytes } = require('node:crypto');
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
  return {status:response.status, value:raw ? JSON.parse(raw) : null};
}
function success(result, label) {
  assert.ok(result.status >= 200 && result.status < 300, `${label} returned ${result.status} ${result.value?.code || ''}`);
  return result.value;
}
const credentials = name => ({email:`admission-${name}@example.com`,password:randomBytes(24).toString('base64url')});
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
async function checkConfirmation(email, approved = true) {
  const mailbox = localUrl(status.MAILPIT_URL || status.INBUCKET_URL || 'http://127.0.0.1:54324');
  for (let attempt = 0; attempt < 20; attempt++) {
    const list = await (await fetch(new URL('/api/v1/messages', mailbox))).json();
    const mail = list.messages?.find(message => message.To.some(to => to.Address === email));
    if (!mail) { await delay(300); continue; }
    const details = await (await fetch(new URL('/api/v1/message/' + mail.ID, mailbox))).json();
    const source = details.HTML || details.Text;
    const link = source.match(/https?:\/\/[^"'\s<>]+\/auth\/v1\/verify\?[^"'\s<>]+/);
    assert.ok(link, 'Local confirmation email contains an Auth link');
    const url = localUrl(link[0].replaceAll('&amp;', '&'));
    assert.equal(url.port, origin.port);
    const response = await fetch(url, {redirect:'manual'});
    const destination = response.headers.get('Location');
    if (destination) {
      const params = new URLSearchParams(new URL(destination).hash.slice(1));
      assert.equal(params.has('access_token'), approved, 'A confirmation grants a session only to an approved account');
    } else {
      assert.ok(!approved && response.status >= 400, 'Approved confirmation redirects to the application');
    }
    return;
  }
  throw Error('Local confirmation email did not arrive');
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
  const signup = success(await call('/auth/v1/signup', {method:'POST',body:{...customer,data:{currency:'KWD'}}}), 'Public sign-up');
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
  await checkConfirmation(customer.email);
  const session = success(await login(customer), 'Approved customer login');
  const access = session.access_token;
  assert.deepEqual(success(await rpc('app_access',access), 'Customer access'), {customer:true,staff_role:null});
  const spaces = success(await call('/rest/v1/workspaces?select=id,currency', {token:access}), 'Personal workspace');
  assert.equal(spaces.length, 1);
  assert.equal(spaces[0].currency, 'KWD');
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
  const earlyUser = success(await call('/auth/v1/signup',{method:'POST',body:early}), 'Second public signup');
  await checkConfirmation(early.email,false);
  success(await rpc('approve_customer', admin, {p_user_id:earlyUser.id}), 'Approve following an early email click');
  const state = success(await call('/auth/v1/admin/users/'+earlyUser.id,{token:service}), 'Check verified email status');
  if (!state.email_confirmed_at) await checkConfirmation(early.email);
  success(await login(early), 'Sign in after an early confirmation and explicit approval');

  success(await grant('users',{user_id:staff.id}), 'Explicit dual membership');
  assert.deepEqual(success(await rpc('app_access',admin),'Current dual membership'), {customer:true,staff_role:'Super Admin'});
  console.log('Auth-only login denied. Public signup, explicit approval, email confirmation, all staff roles, stale sessions, revocation and reapproval passed.');
}
run().catch(error => { console.error(error.message); process.exitCode = 1; });

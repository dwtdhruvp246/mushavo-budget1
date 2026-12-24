'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createHash, createHmac, randomBytes } = require('node:crypto');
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
async function createStaffIdentity(user) {
  return success(await call('/auth/v1/admin/users', {token:service,method:'POST',body:{...user,email_confirm:true,app_metadata:{staff_only:true}}}), 'Create confirmed fixture');
}
function denied(result, label) {
  assert.ok(result.status >= 400 && !result.value?.access_token, `${label} must issue no session (${result.status})`);
  assert.match(String(result.value?.msg || result.value?.message || result.value?.error_description), /access to this account is unavailable/i, label);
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
async function verifyConfirmation(link, expired = false, destinationUrl = callbackUrl) {
  const response = await fetch(link, {redirect:'manual'});
  assert.ok(response.status >= 300 && response.status < 400, 'Email link redirects to Mushavo');
  const destination = new URL(response.headers.get('Location'));
  assert.equal(destination.origin + destination.pathname, destinationUrl, 'Email link returns to the requested app callback');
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
  assert.equal(response.ok,true,'Staff count failed: '+response.status);
  const range=/\/(\d+)$/.exec(response.headers.get('Content-Range')||'');
  assert.ok(range,'Exact staff count missing');
  assert.deepEqual(await response.json(),[],'Counting must not return customer records');
  return Number(range[1]);
}
async function signupForMode(customer, data, immediate) {
  const settings = success(await call('/auth/v1/settings'), 'Read signup settings');
  assert.equal(settings.mailer_autoconfirm, immediate, 'Local email confirmation configuration');
  const flow = immediate ? {body:{}} : confirmationRequest();
  const signup = success(await sendSignup(customer, flow, data), 'Public signup');
  if (immediate) {
    assert.ok(signup.access_token && signup.user.id, 'Public signup must immediately return a usable session');
    return signup;
  }
  assert.ok(signup.id && !signup.access_token, 'An unconfirmed email has no session');
  const before = await login(customer);
  assert.equal(before.code,'email_not_confirmed', 'Email verification is still enforced when enabled');
  const mail = await confirmationLink(customer.email);
  const code = await verifyConfirmation(mail.url);
  const session = success(await exchange(code, flow.verifier), 'Sign in from the confirmation link');
  assert.equal(session.user.id, signup.id);
  await verifyConfirmation(mail.url, true);
  return session;
}

async function checkCustomer(immediate) {
  const customer = credentials(immediate ? 'immediate' : 'customer');
  const agreement={action:'create_account',...require('../dist/policy-content.js').versions};
  const data = {currency:'KWD',currencies:['KWD','EUR','JPY'],staff_only:true,role:'Super Admin',signup_agreement:agreement};
  const signup = await signupForMode(customer, data, immediate);
  const access = signup.access_token;
  const id = signup.user.id;
  const policy=success(await rpc('policy_acceptance_status',access),'Customer signup agreement');
  assert.equal(policy.user_id,id);
  assert.equal(policy.terms_version,agreement.terms);
  assert.equal(policy.privacy_version,agreement.privacy);
  assert.ok(policy.accepted_at && Number.isFinite(Date.parse(policy.accepted_at)),'Verified signup has an agreement timestamp');
  const stale=await rpc('accept_policies',access,{p_terms:'2026-12-21.2',p_privacy:'2026-12-21.3'});
  assert.equal(stale.status,400,'A stale release must be asked to refresh');
  assert.equal(stale.code,'22023','Reject stale versions even after acceptance of the current pair');
  assert.deepEqual(success(await rpc('accept_policies',access,{p_terms:agreement.terms,p_privacy:agreement.privacy}),'Idempotent agreement'),policy);
  console.log('Verified Create account agreement for '+(immediate?'immediate access':'confirmed email')+'.');
  assert.deepEqual(success(await rpc('app_access',access), 'Customer access'), {customer:true,staff_role:null});
  const spaces = success(await call('/rest/v1/workspaces?select=id,owner_id,kind,currency,additional_currencies',
    {token:access}), 'Personal workspace from signup');
  assert.equal(spaces.length, 1);
  assert.equal(spaces[0].owner_id, id);
  assert.equal(spaces[0].kind, 'Personal');
  assert.equal(spaces[0].currency, 'KWD');
  assert.deepEqual(spaces[0].additional_currencies,['EUR','JPY']);
  assert.equal((await rpc('customer_access_directory',access)).status, 403, 'Customer cannot read the staff directory');
  assert.equal((await call('/rest/v1/users', {token:access,method:'POST',body:{user_id:id}})).status, 403,
    'Customers cannot change membership directly');
  success(await call('/rest/v1/workspaces?id=eq.'+spaces[0].id,{
    token:access,method:'PATCH',body:{currency:'USD',additional_currencies:['KWD','JPY']}
  }), 'Update my budgeting currencies');
  success(await call('/rest/v1/accounts',{token:access,method:'POST',body:{
    workspace_id:spaces[0].id,name:'Exact dinar account',kind:'Bank',currency:'KWD',
    opening:'99999999999999.999',balance_date:'2026-01-01'
  }}),'Save exact currency amount');
  const exact = success(await call('/rest/v1/accounts?select=*,decimal_value:opening::text',{token:access}),'Read own account');
  assert.equal(exact.length,1);
  assert.equal(exact[0].decimal_value,'99999999999999.999','API must retain all digits at the ledger limit');
  const session = success(await login(customer), 'Password sign-in with no staff intervention');
  // Exercise the real Auth timestamps, including a new password session that
  // did not itself open the signup email. Auto-confirm is not proof.
  const hub=success(await rpc('family_hub',session.access_token,{p_workspace:spaces[0].id}),'Check Family signup proof');
  assert.equal(hub.mailbox_verified,!immediate,'Family access should reuse only a confirmed email signup');
  for (const token of [access,session.access_token]) {
    assert.equal(success(await rpc('invitation_mailbox_verified',token),'Check an empty invitation bell'),!immediate,
      'The bell should remember a confirmed signup before and after signing in again');
    assert.deepEqual(success(await rpc('family_notifications',token),'Read an empty invitation bell'),[]);
  }
  console.log(immediate ? 'Immediate signup retained separate Family verification.' :
    'Confirmed signup reused for Family access on a fresh password sign-in.');
  const saved = success(await call('/rest/v1/workspaces?select=id,currency,additional_currencies',
    {token:session.access_token}), 'Open original workspace again');
  assert.deepEqual(saved,[{id:spaces[0].id,currency:'USD',additional_currencies:['KWD','JPY']}]);
  return {customer,id,session,workspace:spaces[0].id};
}


// Generate the same six-digit code as an independently restored authenticator.
// Only the disposable loopback Auth service above ever receives these fixtures.
function authenticatorCode(secret) {
  const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bits=[...secret.replace(/=+$/, '').toUpperCase()].map(ch=>{
    const digit=alphabet.indexOf(ch);
    assert.notEqual(digit,-1,'Invalid TOTP setup key format');
    return digit.toString(2).padStart(5,'0');
  }).join('');
  const key=Buffer.from(bits.match(/.{8}/g).map(byte=>parseInt(byte,2)));
  const counter=Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now()/30000)));
  const hash=createHmac('sha1',key).update(counter).digest();
  const n=hash.readUInt32BE(hash[hash.length-1]&15)&0x7fffffff;
  return String(n%1000000).padStart(6,'0');
}
async function checkStaffAuthenticator(account,token) {
  const factor=success(await call('/auth/v1/factors',{token,method:'POST',
    body:{factor_type:'totp',issuer:'Mushavo test',friendly_name:'Fictional test authenticator'}}),'Enroll fictional authenticator');
  const backup=String(factor.totp.secret);
  const factorPath='/auth/v1/factors/'+factor.id;
  async function verifyCode(access) {
    const challenge=success(await call(factorPath+'/challenge',{token:access,method:'POST',body:{}}),'Get TOTP challenge');
    return success(await call(factorPath+'/verify',{token:access,method:'POST',body:{challenge_id:challenge.id,code:authenticatorCode(backup)}}),'Verify with authenticator').access_token;
  }
  const enrolled=await verifyCode(token);
  assert.equal(success(await rpc('app_access',enrolled),'Enrolled staff access').staff_role,'Super Admin');
  const fresh=success(await login(account),'New password session').access_token;
  const limited=success(await rpc('app_access',fresh),'MFA challenge state');
  assert.deepEqual(limited,{customer:true,staff_role:null,staff_mfa_required:true});
  const own=success(await call('/rest/v1/workspaces?select=kind',{token:fresh}),'Own customer workspace while waiting for staff verification');
  assert.ok(own.some(w=>w.kind==='Personal'));
  assert.equal((await rpc('staff_navigation',fresh,{p_tab:'Users'})).status,403);
  assert.equal((await rpc('staff_navigation',fresh,{p_tab:'Payment Methods',p_offset:0,p_country:'ZW'})).status,403);
  assert.equal((await rpc('staff_navigation',fresh,
    {p_tab:'Users',p_offset:0,p_query:'example',p_filter:'Confirmed',p_plan:''})).status,403);
  assert.equal((await rpc('customer_access_directory',fresh)).status,403);
  const user=success(await call('/auth/v1/user',{token:fresh}),'List verified TOTP factors');
  assert.ok(user.factors.some(f=>f.id===factor.id && f.factor_type==='totp' && f.status==='verified'));
  const removal=await call(factorPath,{token:fresh,method:'DELETE'});
  assert.ok(removal.status>=400 && removal.status<500 && removal.code==='insufficient_aal',
    'Verified factors require strong authentication to remove');
  await delay(30200-Date.now()%30000);
  const restored=await verifyCode(fresh);
  assert.equal(success(await rpc('staff_navigation',restored,{p_tab:'Users'}),'Recovered staff access').role,'Super Admin');
  console.log('Staff enrollment, fresh sign-in and recovery with the fictional backup authenticator passed.');
}

async function checkStaff(id) {
  const consoleUser = credentials('staff');
  const staff = await createStaffIdentity(consoleUser);
  denied(await login(consoleUser), 'Unassigned staff-only identity');
  const own = success(await call('/rest/v1/workspaces?select=id&owner_id=eq.' + staff.id,
    {token:service}), 'Staff personal workspaces');
  assert.equal(own.length, 0);
  success(await grant('staff', {user_id:staff.id,role:'Super Admin'}), 'Assign staff');
  const admin = success(await login(consoleUser), 'Staff sign-in').access_token;
  assert.deepEqual(success(await rpc('app_access', admin), 'Staff role'), {customer:false,staff_role:'Super Admin'});
  assert.equal((await call('/rest/v1/workspaces?select=id', {token:admin})).status, 403);
  const directory = success(await rpc('customer_access_directory',admin), 'Customer directory');
  assert.ok(directory.some(u=>u.user_id===id && u.approved && u.confirmed), 'New customer appears in the staff directory');
  const usersPage = success(await rpc('staff_navigation',admin,{p_tab:'Users',p_offset:0}), 'Open Users from the staff console');
  assert.equal(usersPage.role,'Super Admin');
  assert.equal(usersPage.total,directory.length);
  assert.equal(usersPage.rows.length,Math.min(50,directory.length));
  const controls={p_tab:'Plans',p_offset:0,p_country:null};
  const plans=success(await rpc('staff_navigation',admin,controls),'Read verified plan settings');
  assert.deepEqual(plans.plans.map(p=>p.plan),['Free','Personal','Family','Business']);
  const paymentTab={...controls,p_tab:'Payment Methods',p_country:'ZW'};
  const methods=success(await rpc('staff_navigation',admin,paymentTab),'Read verified payment method summaries');
  assert.equal(methods.methods.length,5);
  for(const row of methods.methods) assert.deepEqual(Object.keys(row).sort(),['country','enabled','key','label']);
  // Check PostgREST routing for the new five-argument call as well as the
  // two-argument call above. No live account or mailbox is used here.
  const search={p_tab:'Users',p_offset:0,p_query:id,p_filter:'Confirmed',p_plan:''};
  const matched=success(await rpc('staff_navigation',admin,search),'Find the confirmed account by ID');
  assert.equal(matched.total,1);
  assert.deepEqual(matched.rows.map(row=>row.user_id),[id]);
  assert.equal(await staffCount('rpc/customer_access_directory?select=user_id&limit=0',admin),directory.length);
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
  for (const role of ['Finance','Support']) {
    const account = credentials(role.toLowerCase());
    const identity = await createStaffIdentity(account);
    success(await grant('staff', {user_id:identity.id,role}), 'Assign limited staff');
    const session = success(await login(account), 'Limited staff login');
    assert.deepEqual(success(await rpc('app_access',session.access_token), 'Limited staff role'), {customer:false,staff_role:role});
    const restricted = success(await rpc('staff_navigation',session.access_token,{p_tab:'Users'}), 'Check restricted section');
    assert.deepEqual(restricted,{customer:false,role,rows:[],total:0});
    for(const page of [controls,paymentTab]) {
      assert.deepEqual(success(await rpc('staff_navigation',session.access_token,page),'Restricted controls'),{customer:false,role});
    }
    assert.deepEqual(success(await rpc('staff_navigation',session.access_token,search),'Restricted directory search'),restricted);
    const allowed=success(await rpc('staff_navigation',session.access_token,{
      ...search,p_tab:role==='Finance'?'Finance':'Support',p_filter:role==='Finance'?'In review':'Open'
    }),'Search within the assigned staff role');
    assert.equal(allowed.role,role);
    assert.equal(allowed.total,0);
    const dashboard = success(await rpc('staff_navigation',session.access_token,{p_tab:'Dashboard'}), 'Open permitted dashboard');
    assert.deepEqual(dashboard.overview.services.map(source=>source.key).sort(),
      role==='Finance'?['invoices']:['enquiries','tickets']);
    assert.equal((await rpc('customer_access_directory',session.access_token)).status, 403);
  }
  success(await grant('users',{user_id:staff.id}), 'Explicit dual membership');
  assert.deepEqual(success(await rpc('app_access',admin),'Current dual membership'), {customer:true,staff_role:'Super Admin'});
  await checkStaffAuthenticator(consoleUser,admin);
}

async function checkRevocation({customer,id,session,workspace}) {
  success(await call('/rest/v1/users?user_id=eq.'+id, {token:service,method:'DELETE'}), 'Revoke account access');
  denied(await login(customer), 'Password after revocation');
  denied(await call('/auth/v1/token?grant_type=refresh_token',{method:'POST',body:{refresh_token:session.refresh_token}}),
    'Refresh after revocation');
  denied(await call('/rest/v1/workspaces?select=id',{token:session.access_token}), 'Previously issued access token');
  success(await grant('users',{user_id:id}), 'Restore customer access');
  const again = success(await login(customer), 'Restored customer login');
  assert.deepEqual(success(await call('/rest/v1/workspaces?select=id',{token:again.access_token}), 'Retained workspace'), [{id:workspace}]);
}

async function checkResend() {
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
  const confirmed = success(await exchange(replacementCode,resendFlow.verifier), 'Sign in from a resent confirmation link');
  assert.equal(confirmed.user.id,initial.id);
  assert.ok(confirmed.user.email_confirmed_at);
  const owned = success(await call('/rest/v1/workspaces?select=owner_id',{token:confirmed.access_token}),'Use a resent confirmation');
  assert.deepEqual(owned,[{owner_id:initial.id}]);
}

async function checkWaitingUpgrade(mode, fixtureFile) {
  if (mode === 'before-upgrade') {
    const customer = credentials('waiting-before-upgrade');
    const identity = success(await call('/auth/v1/admin/users',{token:service,method:'POST',
      body:{...customer,email_confirm:true,user_metadata:{currency:'EUR'}}}), 'Prepare a previously waiting customer');
    const blocked = await login(customer);
    assert.ok(blocked.status >= 400 && !blocked.value?.access_token, 'Previously waiting customer has no session yet');
    fs.writeFileSync(fixtureFile,JSON.stringify({customer,id:identity.id}),{mode:0o600});
    return;
  }
  const {customer,id} = JSON.parse(fs.readFileSync(fixtureFile,'utf8'));
  const {access_token:access,user} = success(await login(customer), 'Original password works after upgrade');
  assert.equal(user.id,id);
  assert.deepEqual(success(await rpc('app_access',access), 'Previously waiting customer'),{customer:true,staff_role:null});
  assert.deepEqual(success(await call('/rest/v1/workspaces?select=owner_id,currency',{token:access}),
    'Previously waiting customer opens workspace'),[{owner_id:id,currency:'EUR'}]);
  fs.unlinkSync(fixtureFile);
}

async function checkMailbox({customer,session}) {
  const token=session.access_token;
  assert.equal(success(await rpc('invitation_mailbox_verified',token),'Read initial verification state'),false);
  assert.equal((await rpc('verify_invitation_mailbox',token)).status,403,'Password signup cannot prove control of the mailbox');
  const destination='http://127.0.0.1:3000/account-link/';
  const flow=confirmationRequest();
  success(await call('/auth/v1/otp?redirect_to='+encodeURIComponent(destination),{method:'POST',
    body:{email:customer.email,create_user:false,...flow.body}}),'Send an email magic link without creating an account');
  const mail=await confirmationLink(customer.email);
  const code=await verifyConfirmation(mail.url,false,destination);
  const verified=success(await exchange(code,flow.verifier),'Exchange the mailbox link');
  assert.equal(success(await rpc('verify_invitation_mailbox',verified.access_token),'Verify the mailbox'),true);
  assert.equal(success(await rpc('invitation_mailbox_verified',verified.access_token),'Read verified state'),true);
  assert.equal(success(await rpc('invitation_mailbox_verified',token),'Other password session remains independent'),false);
}

async function run() {
  const mode = process.argv[3];
  if (mode === 'before-upgrade' || mode === 'after-upgrade') return checkWaitingUpgrade(mode,process.argv[4]);
  assert.ok(['confirm-email','immediate'].includes(mode), 'Pass the email confirmation test mode');
  const immediate = mode === 'immediate';
  const customer = await checkCustomer(immediate);
  if (immediate) await checkMailbox(customer);
  if (!immediate) {
    await checkStaff(customer.id);
    await checkRevocation(customer);
    await checkResend();
  }
  console.log(immediate ? 'With email confirmation disabled, public signup immediately opened its own workspace.'
    : 'Signup confirmation, resend, isolated customer workspaces, staff permissions and revocation passed.');
}
run().catch(error => { console.error(error.message); process.exitCode = 1; });

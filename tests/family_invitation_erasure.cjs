'use strict';

// Synthetic, loopback-only fixture. The manifest contains temporary sessions. Keep
// it private and outside source control. The isolated supervisor invokes each phase.
const assert = require('node:assert/strict');
const { createHash, randomBytes, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const [statusPath, manifestPath, phase] = process.argv.slice(2);
const status = JSON.parse(fs.readFileSync(statusPath, 'utf8'));
const receipt = fs.readFileSync(path.join(__dirname, 'fixtures/receipt.pdf'));
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

function loopback(value) {
  const url = new URL(value);
  assert.ok(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname));
  assert.ok(!url.username && !url.password);
  return url;
}

const api = loopback(status.API_URL);
const inbox = loopback(status.MAILPIT_URL || status.INBUCKET_URL || 'http://127.0.0.1:54324');
const service = status.SERVICE_ROLE_KEY;
assert.ok(service && status.ANON_KEY);

async function call(route, { token, method = 'GET', body, binary = false } = {}) {
  const url = new URL(route, api);
  assert.equal(url.origin, api.origin);
  const isBuffer = Buffer.isBuffer(body);
  const response = await fetch(url, {
    method, redirect: 'error',
    headers: {
      apikey: token === service ? service : status.ANON_KEY,
      ...(token && { Authorization: 'Bearer ' + token }),
      ...(body && { 'Content-Type': isBuffer ? 'application/pdf' : 'application/json' })
    },
    ...(body && { body: isBuffer ? body : JSON.stringify(body) })
  });
  const value = binary && response.ok
    ? Buffer.from(await response.arrayBuffer())
    : await response.json().catch(() => null);
  return { status: response.status, value };
}
const post = (route, token, body) => call(route, { method: 'POST', token, body });
const rpc = (name, token, body = {}) => post('/rest/v1/rpc/' + name, token, body);
const login = credentials => post('/auth/v1/token?grant_type=password', null, credentials);

function ok(result, label) {
  const code = String(result.value?.code || result.value?.error_code || '');
  const reason = /^[a-z0-9_]{1,30}$/i.test(code) ? ' ' + code : '';
  assert.ok(result.status >= 200 && result.status < 300, label + ' (' + result.status + reason + ')');
  return result.value;
}
function denied(result, label) {
  assert.ok(result.status >= 400 && result.status < 500, label + ' (' + result.status + ')');
}

function unavailable(result, label) {
  assert.equal(result.status, 404, label);
  assert.equal(result.value?.code, 'PT404');
  assert.match(result.value.message, /^This (invitation|workspace) is unavailable\./);
  assert.equal(result.value.details, null);
  assert.equal(result.value.hint, null);
}

async function createActor(name) {
  const credentials = {
    email: 'family-review-' + randomUUID() + '@example.com',
    password: randomBytes(24).toString('base64url')
  };
  const actor = ok(await post('/auth/v1/admin/users', service, {
    ...credentials, email_confirm: true, user_metadata: { full_name: 'Fictional ' + name }
  }), 'Provision fictional ' + name);
  const session = ok(await login(credentials), 'Sign in ' + name);
  assert.equal(session.user.id, actor.id);
  return { id: actor.id, credentials, token: session.access_token };
}

async function mailboxLink(email) {
  for (let attempt = 0; attempt < 30; attempt++) {
    const list = await (await fetch(new URL('/api/v1/messages', inbox), { redirect: 'error' })).json();
    const mail = list.messages?.find(message => message.To.some(to => to.Address === email));
    if (mail) {
      const source = new URL('/api/v1/message/' + encodeURIComponent(mail.ID), inbox);
      const content = await (await fetch(source, { redirect: 'error' })).json();
      const match = (content.HTML || content.Text).match(/https?:\/\/[^"'\s<>]+\/auth\/v1\/verify\?[^"'\s<>]+/);
      assert.ok(match, 'Local inbox contains a verification link');
      const link = loopback(match[0].replaceAll('&amp;', '&'));
      assert.equal(link.origin, api.origin);
      return link;
    }
    await delay(200);
  }
  throw new Error('No local mail received');
}

async function verifiedSession(member) {
  const callback = 'http://127.0.0.1:3000/account-link/';
  const verifier = randomBytes(32).toString('base64url');
  ok(await post('/auth/v1/otp?redirect_to=' + encodeURIComponent(callback), null, {
    email: member.credentials.email, create_user: false, code_challenge_method: 's256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url')
  }), 'Request isolated mailbox proof');
  const response = await fetch(await mailboxLink(member.credentials.email), { redirect: 'manual' });
  assert.ok(response.status >= 300 && response.status < 400);
  const callbackURL = loopback(response.headers.get('location'));
  assert.equal(callbackURL.origin + callbackURL.pathname, callback);
  const session = ok(await post('/auth/v1/token?grant_type=pkce', null, {
    auth_code: callbackURL.searchParams.get('code'), code_verifier: verifier
  }), 'Exchange fictional mailbox link');
  assert.equal(session.user.id, member.id);
  assert.equal(ok(await rpc('verify_invitation_mailbox', session.access_token), 'Verify mailbox session'), true);
  return session.access_token;
}

async function row(table, filter, token) {
  const rows = ok(await call('/rest/v1/' + table + '?select=*&' + filter, { token }), 'Read ' + table);
  assert.equal(rows.length, 1, 'Only the expected record may be returned for ' + table);
  return rows[0];
}

async function history(actor) {
  const token = actor.owner.token;
  const match = 'id=eq.' + actor.payment;
  const bill = await row('bills', match, token);
  const payment = await row('payments', match, token);
  const workspace = await row('workspaces', 'id=eq.' + actor.workspace, token);
  const account = await row('accounts', 'workspace_id=eq.' + actor.personal, token);
  const movement = await row('movements', 'account_id=eq.' + account.id, token);
  const other = await row('invites', 'id=eq.' + actor.otherInvite, token);
  const signed = ok(await post('/storage/v1/object/sign/payment-proofs/' + payment.proof_path, token,
    { expiresIn: 30 }), 'Owner gets a fresh receipt URL');
  const file = ok(await call('/storage/v1' + signed.signedURL, { binary: true }), 'Owner opens the receipt');
  assert.equal(digest(file), digest(receipt));
  return { workspace, bill, payment, account, movement, other, hash: digest(file) };
}

async function seed() {
  const owner = await createActor('owner');
  const member = await createActor('member');
  const other = await createActor('unrelated');
  const actor = { owner, member, other, workspace: randomUUID(), invite: randomUUID(),
    otherInvite: randomUUID(), payment: randomUUID(), request: randomUUID() };
  const workspace = actor.workspace;
  actor.personal = (await row('workspaces', 'kind=eq.Personal', owner.token)).id;
  ok(await post('/rest/v1/workspaces', service, {
    id: workspace, owner_id: owner.id, name: 'Fictional Family', kind: 'Family',
    plan: 'Family', currency: 'USD', seats: 4, paid_through: '2099-01-01T00:00:00Z'
  }), 'Create owner workspace');
  for (const [id, recipient] of [[actor.invite, member], [actor.otherInvite, other]]) {
    ok(await rpc('family_invite', owner.token, {
      p_workspace: workspace, p_id: id, p_email: recipient.credentials.email, p_role: 'Adult'
    }), 'Send fictional Family invitation');
  }
  const accept = token => rpc('accept_invite', token, { p_id: actor.invite });
  const unverified = await accept(member.token);
  unavailable(unverified, 'A password session alone cannot accept a Family invitation');
  const unknown = await rpc('accept_invite', member.token, { p_id: randomUUID() });
  assert.deepEqual(unverified, unknown, 'Inaccessible and unknown invitations have the same response');
  unavailable(await rpc('manage_invite', member.token, { p_id: actor.invite, p_status: 'Declined' }),
    'An unverified user cannot decline the invitation');
  assert.equal((await row('invites', 'id=eq.' + actor.invite, owner.token)).status, 'Pending');
  member.verified = await verifiedSession(member);
  ok(await accept(member.verified), 'Accept invitation');
  ok(await accept(member.verified), 'Retry acceptance');
  const preview = ok(await rpc('account_deletion_preview', member.verified), 'Review joined workspaces');
  assert.equal(preview.scope.restricted, false);
  assert.ok(preview.scope.joined.some(w => w.id === workspace));
  const blind = ok(await rpc('account_deletion_preview', member.token), 'Check unverified view');
  assert.equal(blind.scope.restricted, true);
  assert.equal(blind.scope.signature, null);
  const confirmed = ok(await login(member.credentials), 'Reconfirm fictional password');
  const body = { p_id: actor.request, p_signature: preview.scope.signature };
  denied(await rpc('request_account_deletion', confirmed.access_token, body), 'Require the verified review session');
  body.p_review_session = preview.scope.review_session;
  ok(await rpc('request_account_deletion', confirmed.access_token, body), 'Submit the reviewed request');
  ok(await rpc('request_account_deletion', confirmed.access_token, body), 'Repeat the same request');
  ok(await rpc('record_purchase', member.verified, {
    p_id: actor.payment, p_workspace: workspace, p_name: 'Fixture groceries', p_amount: 12.34,
    p_currency: 'USD', p_category: 'Groceries', p_date: '2026-01-01', p_method: 'Cash',
    p_ref: 'Fixture receipt', p_notes: '', p_payer: null
  }), 'Record a shared payment from the invited member');
  const proof = actor.payment + '/shared.pdf';
  ok(await post('/storage/v1/object/payment-proofs/' + proof, member.verified, receipt), 'Attach a real PDF');
  ok(await rpc('attach_proof', member.verified, { p_id: actor.payment, p_path: proof }), 'Link the shared receipt');
  ok(await post('/rest/v1/accounts', owner.token, {
    workspace_id: actor.personal, name: 'Fixture bank account', kind: 'Bank', currency: 'USD',
    opening: 250, balance_date: '2026-01-01'
  }), 'Owner creates a private Cashbook account');
  const account = await row('accounts', 'workspace_id=eq.' + actor.personal, owner.token);
  ok(await rpc('cash_entry', owner.token, {
    p_account: account.id, p_kind: 'Cash In', p_amount: 23.45, p_date: '2026-01-02',
    p_label: 'Deposit', p_payment: null, p_target: null, p_received: null
  }), 'Owner records a private movement');
  actor.initial = await history(actor);
  actor.accepted = await row('invites', 'id=eq.' + actor.invite, owner.token);
  assert.equal(actor.accepted.status, 'Accepted');
  assert.equal(actor.accepted.recipient_id, member.id);
  assert.equal(actor.accepted.email, member.credentials.email);
  assert.ok(actor.accepted.created_at);
  fs.writeFileSync(manifestPath, JSON.stringify(actor), { flag: 'wx', mode: 0o600 });
  console.log('Owner invite, real PKCE mailbox proof, acceptance retry, restricted preview and password-confirmed request passed.');
}

async function verify(actor, detached) {
  const { owner, member, workspace } = actor;
  assert.deepEqual(await history(actor), actor.initial, 'Family, private account, movement, unrelated invite, payment and receipt remain intact');
  const current = await row('invites', 'id=eq.' + actor.invite, owner.token);
  assert.deepEqual(current, detached ? { ...actor.accepted, email: null, recipient_id: null } : actor.accepted);
  const hub = ok(await rpc('family_hub', owner.token, { p_workspace: workspace }), 'Check owner history');
  const item = hub.invitations.find(i => i.id === actor.invite);
  assert.equal(item.status, 'Accepted');
  assert.equal(item.role, actor.accepted.relationship_role);
  assert.equal(Date.parse(item.created_at), Date.parse(actor.accepted.created_at));
  if (detached) {
    assert.equal(item.email, null);
    assert.equal(item.can_accept, false);
    assert.equal(item.can_cancel, false);
    for (const token of [member.verified, actor.other.token]) {
      const rows = ok(await call('/rest/v1/invites?select=id&id=eq.' + actor.invite, { token }), 'Check former recipient and unrelated actor');
      assert.deepEqual(rows, []);
    }
    assert.equal(ok(await rpc('member_role', member.verified, { w: workspace }), 'Independent membership'), 'Member');
  }
  console.log('Matched owner records, original invitation history, unrelated invite and receipt SHA-256.');
}

async function remove(actor) {
  const { owner, member, workspace } = actor;
  ok(await rpc('remove_member', owner.token, { p_workspace: workspace, p_member: member.id }), 'Owner separately removes membership');
  const removed = await rpc('family_hub', member.verified, { p_workspace: workspace });
  unavailable(removed, 'Removed member loses Family access');
  assert.deepEqual(removed, await rpc('family_hub', member.verified, { p_workspace: randomUUID() }),
    'An inaccessible Family and an unknown workspace have the same response');
  denied(await post('/storage/v1/object/sign/payment-proofs/' + actor.initial.payment.proof_path,
    member.verified, { expiresIn: 30 }), 'Removed member cannot sign a fresh receipt URL');
  assert.deepEqual(await history(actor), actor.initial);
  console.log('Owner-initiated removal ended access while preserving the saved financial history.');
}

async function run() {
  if (phase === 'seed') return seed();
  const actor = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (phase === 'remove') return remove(actor);
  assert.ok(['before', 'after'].includes(phase));
  return verify(actor, phase === 'after');
}
run().catch(error => {
  // Assertion details may contain fixture identities and are for the private local run only.
  console.error(error);
  process.exitCode = 1;
});

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes, createHash } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');

const [mode, directory, statusFile] = process.argv.slice(2);
const status = JSON.parse(fs.readFileSync(statusFile, 'utf8'));
const origin = new URL(status.API_URL);
assert.ok(['127.0.0.1', 'localhost'].includes(origin.hostname) && origin.protocol === 'http:',
  'The receipt rehearsal requires a local Supabase stack');
const key = status.PUBLISHABLE_KEY || status.ANON_KEY;
assert.ok(key, 'A local public API key is required');
const manifest = path.join(directory, 'fixture.json');
const objectBackup = path.join(directory, 'receipt.pdf');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const receipt = fs.readFileSync(path.join(__dirname, 'fixtures/receipt.pdf'));
let token;

async function request(route, { method = 'GET', body, bytes = false } = {}) {
  const url = new URL(route, origin);
  assert.equal(url.origin, origin.origin);
  const file = Buffer.isBuffer(body);
  const response = await fetch(url, {
    method, redirect: 'error',
    headers: { apikey: key, ...(token && {Authorization:'Bearer ' + token}),
      ...(body && {'Content-Type': file ? 'application/pdf' : 'application/json'}) },
    body: file ? body : (body && JSON.stringify(body))
  });
  if (!response.ok) {
    const details = await response.json().catch(() => ({}));
    const code = String(details.code || details.error_code || '').replace(/[^A-Za-z0-9_-]/g, '');
    throw Error(`Local ${method} ${url.pathname.split('/').slice(0, 4).join('/')} returned ${response.status} ${code}`);
  }
  if (bytes) return Buffer.from(await response.arrayBuffer());
  const text = await response.text();
  return text ? JSON.parse(text) : null;
}
async function ready() {
  for (let i = 0; i < 30; i++) {
    try { await request('/rest/v1/prices?select=id&limit=0'); return; }
    catch (error) { if (i === 29) throw error; await delay(500); }
  }
}
async function receiptAsOwner(payment) {
  const rows = await request('/rest/v1/payments?select=id,amount,proof_path&id=eq.' + payment);
  assert.equal(rows.length, 1);
  assert.equal(Number(rows[0].amount), 12.34);
  assert.equal(rows[0].proof_path, payment + '/fixture.pdf');
  const signed = await request('/storage/v1/object/sign/payment-proofs/' + rows[0].proof_path,
    { method:'POST', body:{expiresIn:60} });
  const bytes = await request('/storage/v1' + signed.signedURL, {bytes:true});
  assert.equal(hash(bytes), hash(receipt));
  return bytes;
}
async function run() {
  await ready();
  if (mode === 'backup') {
    const credentials = { email:'fixture-owner@example.com', password:randomBytes(24).toString('base64url') };
    const adminKey = status.SERVICE_ROLE_KEY;
    assert.ok(adminKey, 'The disposable Auth admin key is required to create an email-confirmed recovery owner');
    async function provision(route, body) {
      const result = await fetch(new URL(route, origin), {
        method:'POST', redirect:'error',
        headers:{apikey:adminKey, Authorization:'Bearer '+adminKey, 'Content-Type':'application/json'},
        body:JSON.stringify(body)
      });
      assert.ok(result.ok, 'Local recovery fixture provisioning failed');
      const raw = await result.text();
      return raw ? JSON.parse(raw) : null;
    }
    await provision('/auth/v1/admin/users', {...credentials,email_confirm:true});
    const signedIn = await request('/auth/v1/token?grant_type=password', {method:'POST', body:credentials});
    token = signedIn.access_token;
    assert.ok(token, 'The fixture owner can sign in');
    const spaces = await request('/rest/v1/workspaces?select=id&kind=eq.Personal');
    assert.equal(spaces.length, 1);
    const payment = randomUUID();
    await request('/rest/v1/rpc/record_purchase', { method:'POST', body:{
      p_id:payment, p_workspace:spaces[0].id, p_name:'Fixture purchase', p_amount:12.34,
      p_currency:'USD', p_category:'Other', p_date:'2024-02-29', p_method:'Cash', p_ref:'', p_notes:'', p_payer:null
    } });
    const proof = payment + '/fixture.pdf', otherProof=payment+'/second.pdf';
    const sign=path=>request('/storage/v1/object/sign/payment-proofs/'+path,{method:'POST',body:{expiresIn:60}});
    const discard=path=>request('/storage/v1/object/payment-proofs',{method:'DELETE',body:{prefixes:[path]}});
    async function deniedDiscard(path) {
      // Depending on the Storage version, filtered objects return [] or an access error.
      try { await discard(path); } catch(error) { assert.match(error.message,/returned (400|403|404)\b/); }
    }
    await request('/storage/v1/object/payment-proofs/' + proof, {method:'POST', body:receipt});
    await request('/storage/v1/object/payment-proofs/' + otherProof, {method:'POST', body:receipt});
    // No object is eligible for disposal until a different permanent path exists.
    await deniedDiscard(otherProof);
    await sign(otherProof);
    await request('/rest/v1/rpc/attach_proof', {method:'POST', body:{p_id:payment, p_path:proof}});
    await request('/rest/v1/rpc/attach_proof', {method:'POST', body:{p_id:payment, p_path:proof}});
    await assert.rejects(request('/rest/v1/rpc/attach_proof', {method:'POST',body:{p_id:payment,p_path:otherProof}}), /MB409/);
    await deniedDiscard(proof);
    await sign(proof);
    const otherCredentials={email:'fixture-other@example.com',password:randomBytes(24).toString('base64url')};
    await provision('/auth/v1/admin/users',{...otherCredentials,email_confirm:true});
    const second=await request('/auth/v1/token?grant_type=password',{method:'POST',body:otherCredentials});
    token=second.access_token;
    await assert.rejects(sign(proof), /returned 4\d\d/);
    await assert.rejects(sign(otherProof), /returned 4\d\d/);
    await deniedDiscard(otherProof);
    token=signedIn.access_token;
    await sign(otherProof);
    await discard(otherProof);
    await assert.rejects(sign(otherProof),/returned 4\d\d/);
    const family=randomUUID(),sharedPayment=randomUUID(),familyProof=sharedPayment+'/sample.pdf';
    await provision('/rest/v1/workspaces',{id:family,owner_id:signedIn.user.id,name:'Receipt rehearsal',kind:'Family',plan:'Family',
      currency:'USD',seats:3,paid_through:'2099-01-01T00:00:00Z'});
    await provision('/rest/v1/members',{workspace_id:family,user_id:second.user.id,role:'Member'});
    await request('/rest/v1/rpc/record_purchase',{method:'POST',body:{p_id:sharedPayment,p_workspace:family,p_name:'Receipt rehearsal',
      p_amount:1,p_currency:'USD',p_category:'Other',p_date:'2024-02-29',p_method:'Cash',p_ref:'',p_notes:'',p_payer:null}});
    await request('/storage/v1/object/payment-proofs/'+familyProof,{method:'POST',body:receipt});
    token=second.access_token;
    const familyBillsPath='/rest/v1/bills?select=*,decimal_value:amount::text,responsible_name&workspace_id=eq.'+family+'&order=due_date,id&limit=500';
    const familyBills=await request(familyBillsPath);
    assert.equal(familyBills[0].id,sharedPayment);
    assert.equal(familyBills[0].responsible_name,credentials.email,'A Family member can read the assigned name with the normal bill projection');
    const installments=await request('/rest/v1/payments?select=id,responsible_name&id=eq.'+sharedPayment);
    assert.deepEqual(installments,[{id:sharedPayment,responsible_name:credentials.email}]);
    await assert.rejects(sign(familyProof),/returned 4\d\d/,'Another member cannot open an unlinked receipt');
    token=signedIn.access_token;
    await request('/rest/v1/rpc/attach_proof',{method:'POST',body:{p_id:sharedPayment,p_path:familyProof}});
    token=second.access_token;
    await sign(familyProof);
    const shortLink=await request('/storage/v1/object/sign/payment-proofs/'+familyProof,{method:'POST',body:{expiresIn:2}});
    const shortRoute='/storage/v1'+shortLink.signedURL;
    assert.equal(hash(await request(shortRoute,{bytes:true})),hash(receipt));
    token=signedIn.access_token;
    await request('/rest/v1/rpc/remove_member',{method:'POST',body:{p_workspace:family,p_member:second.user.id}});
    token=second.access_token;
    assert.deepEqual(await request(familyBillsPath),[],'The former member no longer sees Family history');
    await assert.rejects(sign(familyProof),/returned 4\d\d/,'A removed member cannot mint a new receipt link');
    await delay(3200);
    await assert.rejects(request(shortRoute,{bytes:true}),/returned 4\d\d/,'An already-issued link expires even when the object still exists');
    token=signedIn.access_token;
    await request('/rest/v1/rpc/family_delete',{method:'POST',body:{p_workspace:family,p_name:'Receipt rehearsal'}});
    await discard(familyProof);
    assert.deepEqual(await request('/rest/v1/rpc/family_cleanup_paths',{method:'POST',body:{}}),[]);
    const original = await receiptAsOwner(payment);
    await require('./cash_retries.cjs')(request, spaces[0].id, payment);
    await require('./budget_races.cjs')(request, spaces[0].id);
    fs.writeFileSync(objectBackup, original, {mode:0o600});
    fs.writeFileSync(manifest, JSON.stringify({credentials, payment, digest:hash(original)}), {mode:0o600});
    console.log('Synthetic payment and owner-readable receipt captured.');
  } else if (mode === 'restore') {
    const fixture = JSON.parse(fs.readFileSync(manifest, 'utf8'));
    const login = await request('/auth/v1/token?grant_type=password', {method:'POST', body:fixture.credentials});
    assert.ok(login.access_token, 'The restored owner must be able to sign in again');
    token = login.access_token;
    const bytes = fs.readFileSync(objectBackup);
    assert.equal(hash(bytes), fixture.digest);
    await request('/storage/v1/object/payment-proofs/' + fixture.payment + '/fixture.pdf', {method:'POST', body:bytes});
    const restored = await receiptAsOwner(fixture.payment);
    assert.equal(hash(restored), fixture.digest);
    console.log('Restored owner signed in, opened the linked USD 12.34 receipt and matched its SHA-256 checksum.');
  } else throw Error('Expected backup or restore mode');
}
run().catch(error => { console.error(error.message); process.exitCode = 1; });

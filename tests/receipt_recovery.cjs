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
const objectBackup = path.join(directory, 'receipt.png');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a50sAAAAASUVORK5CYII=', 'base64');
let token;

async function request(route, { method = 'GET', body, bytes = false } = {}) {
  const url = new URL(route, origin);
  assert.equal(url.origin, origin.origin);
  const image = Buffer.isBuffer(body);
  const response = await fetch(url, {
    method, redirect: 'error',
    headers: { apikey: key, ...(token && {Authorization:'Bearer ' + token}),
      ...(body && {'Content-Type': image ? 'image/png' : 'application/json'}) },
    body: image ? body : (body && JSON.stringify(body))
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
  assert.equal(rows[0].proof_path, payment + '/fixture.png');
  const signed = await request('/storage/v1/object/sign/payment-proofs/' + rows[0].proof_path,
    { method:'POST', body:{expiresIn:60} });
  const bytes = await request('/storage/v1' + signed.signedURL, {bytes:true});
  assert.equal(hash(bytes), hash(png));
  return bytes;
}
async function run() {
  await ready();
  if (mode === 'backup') {
    const credentials = { email:'fixture-owner@example.com', password:randomBytes(24).toString('base64url') };
    const signup = await request('/auth/v1/signup', {method:'POST', body:credentials});
    assert.ok(signup.access_token, 'Local fixture signup must issue a session');
    token = signup.access_token;
    const spaces = await request('/rest/v1/workspaces?select=id&kind=eq.Personal');
    assert.equal(spaces.length, 1);
    const payment = randomUUID();
    await request('/rest/v1/rpc/record_purchase', { method:'POST', body:{
      p_id:payment, p_workspace:spaces[0].id, p_name:'Fixture purchase', p_amount:12.34,
      p_currency:'USD', p_category:'Other', p_date:'2024-02-29', p_method:'Cash', p_ref:'', p_notes:'', p_payer:null
    } });
    const proof = payment + '/fixture.png';
    await request('/storage/v1/object/payment-proofs/' + proof, {method:'POST', body:png});
    await request('/rest/v1/rpc/attach_proof', {method:'POST', body:{p_id:payment, p_path:proof}});
    const original = await receiptAsOwner(payment);
    await require('./cash_retries.cjs')(request, spaces[0].id, payment);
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
    await request('/storage/v1/object/payment-proofs/' + fixture.payment + '/fixture.png', {method:'POST', body:bytes});
    const restored = await receiptAsOwner(fixture.payment);
    assert.equal(hash(restored), fixture.digest);
    console.log('Restored owner signed in, opened the linked USD 12.34 receipt and matched its SHA-256 checksum.');
  } else throw Error('Expected backup or restore mode');
}
run().catch(error => { console.error(error.message); process.exitCode = 1; });

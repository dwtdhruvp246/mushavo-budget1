'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes, createHash } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const budget = require('./budget_recovery.cjs');

const [mode, directory, statusFile] = process.argv.slice(2);
const status = JSON.parse(fs.readFileSync(statusFile, 'utf8'));
const origin = new URL(status.API_URL);
assert.ok(['127.0.0.1', 'localhost'].includes(origin.hostname) && origin.protocol === 'http:',
  'The receipt rehearsal requires a local Supabase stack');
const key = status.PUBLISHABLE_KEY || status.ANON_KEY;
assert.ok(key, 'A local public API key is required');
const manifest = path.join(directory, 'fixture.json');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const receipt = fs.readFileSync(path.join(__dirname, 'fixtures/receipt.pdf'));
// Equal-length replacements keep the fixture PDF's object offsets and stream length intact.
const familyReceipt = Buffer.from(receipt.toString('latin1').replace('Fixture purchase','Family utilities').replace('USD 12.34','USD 35.00'),'latin1');
const billingReceipt = Buffer.from(receipt.toString('latin1').replace('Fixture purchase','Subscription fee').replace('USD 12.34','USD 12.50'),'latin1');
const companyReceipt = Buffer.from(receipt.toString('latin1').replace('Fixture purchase','Company supplies').replace('USD 12.34','USD 30.00'),'latin1');
assert.equal(companyReceipt.length,receipt.length);
assert.equal(familyReceipt.length,receipt.length);
assert.equal(billingReceipt.length,receipt.length);
let token;
const sessions=new Map();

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
async function readReceipt(proof) {
  const invoice=proof.bucket==='billing-proofs';
  const rows = await request('/rest/v1/'+(invoice?'invoices?select=id,amount,proof_path,user_id':'payments?select=id,amount,proof_path,recorder')+'&id=eq.'+proof.record);
  assert.equal(rows.length, 1);
  assert.equal(Number(rows[0].amount), proof.amount);
  assert.equal(rows[0].proof_path, proof.objectPath);
  assert.equal(invoice?rows[0].user_id:rows[0].recorder,proof.owner);
  const signed = await request('/storage/v1/object/sign/'+proof.bucket+'/'+proof.objectPath,
    { method:'POST', body:{expiresIn:60} });
  const bytes = await request('/storage/v1' + signed.signedURL, {bytes:true});
  assert.equal(hash(bytes), proof.digest);
  return bytes;
}
async function signIn(credentials,expectedId) {
  if(!sessions.has(credentials.email)) {
    const session=await request('/auth/v1/token?grant_type=password',{method:'POST',body:credentials});
    sessions.set(credentials.email,session);
  }
  const session=sessions.get(credentials.email);
  if(expectedId) assert.equal(session.user.id,expectedId);
  token=session.access_token;
  assert.ok(token);
  return session;
}
async function seedBilling(provision,credentials,owner,personal) {
  const financeCredentials={email:'recovery-finance@example.com',password:randomBytes(24).toString('base64url')};
  const finance=await provision('/auth/v1/admin/users',{...financeCredentials,email_confirm:true,app_metadata:{staff_only:true}});
  await provision('/rest/v1/staff',{user_id:finance.id,role:'Finance'});
  const price=randomUUID(),invoice=randomUUID(),objectPath=owner+'/'+invoice+'/subscription.pdf';
  await provision('/rest/v1/prices',{id:price,plan:'Personal',cycle:'Monthly',currency:'USD',amount:12.50});
  const args={p_workspace:personal,p_price:price,p_purchase:'renew',p_seats:1,p_name:null};
  const quote=await request('/rest/v1/rpc/billing_quote',{method:'POST',body:args});
  await request('/storage/v1/object/billing-proofs/'+objectPath,{method:'POST',body:billingReceipt});
  await request('/rest/v1/rpc/billing_submit',{method:'POST',body:{...args,p_id:invoice,p_quote:quote,p_method:'EFT',p_date:'2024-02-29',
    p_ref:'Personal upgrade fixture',p_notes:null,p_proof:objectPath,p_payer_name:'Fixture owner'}});
  await signIn(financeCredentials,finance.id);
  await request('/rest/v1/rpc/billing_review',{method:'POST',body:{p_id:invoice,p_approve:true,p_reason:null}});
  await signIn(credentials,owner);
  const [record]=await request('/rest/v1/invoices?select=receipt&id=eq.'+invoice);
  assert.ok(record?.receipt);
  return {invoice,price,objectPath,receipt:record.receipt,termEnd:quote.term_end,finance:finance.id,financeCredentials};
}
async function checkBilling(f) {
  const b=f.billing;
  const [invoice]=await request('/rest/v1/invoices?select=id,user_id,status,workspace_id,price_id,receipt,reviewed_by,term_end&id=eq.'+b.invoice);
  assert.deepEqual(invoice,{id:b.invoice,user_id:f.budget.owner,status:'Approved',workspace_id:f.budget.personal,price_id:b.price,
    receipt:b.receipt,reviewed_by:b.finance,term_end:b.termEnd});
  const [price]=await request('/rest/v1/prices?select=plan,cycle,currency,amount&id=eq.'+b.price);
  assert.deepEqual(price,{plan:'Personal',cycle:'Monthly',currency:'USD',amount:12.5});
}
async function checkRecoverableBudget(fixture) {
  const f=fixture.budget;
  await signIn(fixture.credentials,f.owner);
  await budget.checkOwner(request,f);
  assert.deepEqual(await request('/rest/v1/payments?select=edit_revision,reference&id=eq.'+f.personalPayment),
    [{edit_revision:1,reference:'Updated receipt'}]);
  await checkBilling(fixture);
  const summary=await request('/rest/v1/rpc/billing_summary',{method:'POST',body:{p_workspace:f.personal}});
  assert.equal(summary.plan,'Personal');
  assert.deepEqual(summary.history.map(row=>[row.invoice_id,Number(row.amount),row.currency]),[[fixture.billing.invoice,12.50,'USD']]);
  await Promise.all(fixture.proofs.map(readReceipt));
  await signIn(fixture.viewerCredentials,f.viewer);
  await budget.checkViewer(request,f);
  await readReceipt(fixture.proofs[1]);
  const sign=proof=>request('/storage/v1/object/sign/'+proof.bucket+'/'+proof.objectPath,{method:'POST',body:{expiresIn:30}});
  await assert.rejects(sign(fixture.proofs[3]),/returned 4\d\d/);
  await assert.rejects(sign(fixture.proofs[0]),/returned 4\d\d/);
  await assert.rejects(sign(fixture.proofs[2]),/returned 4\d\d/);
  await signIn(fixture.outsiderCredentials,fixture.outsider);
  assert.deepEqual(await request('/rest/v1/bills?select=id&workspace_id=eq.'+f.family),[]);
  assert.deepEqual(await request('/rest/v1/payments?select=id&id=eq.'+f.payment),[]);
  for(const proof of fixture.proofs) await assert.rejects(sign(proof),/returned 4\d\d/);
  await signIn(fixture.billing.financeCredentials,fixture.billing.finance);
  await checkBilling(fixture);
  await readReceipt(fixture.proofs[2]);
  await assert.rejects(sign(fixture.proofs[3]),/returned 4\d\d/);
  await assert.rejects(sign(fixture.proofs[0]),/returned 4\d\d/);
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
    const signedIn = await signIn(credentials);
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
    // Simulate two submissions of one edit after the proof is attached.
    const edit={p_payment:payment,p_revision:0,p_request:randomUUID(),p_amount:12.34,p_date:'2024-02-29',
      p_method:'Cash',p_reference:'Updated receipt',p_notes:'',p_name:'Fixture purchase',p_category:'Other'};
    const saveEdit=()=>request('/rest/v1/rpc/edit_personal_payment',{method:'POST',body:edit});
    await Promise.all([saveEdit(),saveEdit()]);
    await deniedDiscard(proof);
    await sign(proof);
    const otherCredentials={email:'fixture-other@example.com',password:randomBytes(24).toString('base64url')};
    await provision('/auth/v1/admin/users',{...otherCredentials,email_confirm:true});
    const second=await signIn(otherCredentials);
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
    await assert.rejects(request('/rest/v1/rpc/family_delete',{method:'POST',body:{p_workspace:family,p_name:'Receipt rehearsal'}}),
      /returned 409/,'Old clients cannot delete a Family immediately');
    await sign(familyProof);
    assert.deepEqual(await request('/rest/v1/rpc/family_cleanup_paths',{method:'POST',body:{}}),[]);
    const recovered=await budget.seed(request,provision,spaces[0].id,signedIn.user.id,second.user.id,payment);
    const companyPath='business/payment/'+recovered.corrected+'/'+randomUUID()+'.pdf';
    await request('/storage/v1/object/payment-proofs/'+companyPath,{method:'POST',body:companyReceipt});
    const link={p_workspace:recovered.company,p_kind:'payment',p_id:recovered.corrected,p_path:companyPath};
    await request('/rest/v1/rpc/attach_business_proof',{method:'POST',body:link});
    await request('/rest/v1/rpc/attach_business_proof',{method:'POST',body:link});
    const sharedPath=recovered.payment+'/family.pdf';
    await request('/storage/v1/object/payment-proofs/'+sharedPath,{method:'POST',body:familyReceipt});
    await request('/rest/v1/rpc/attach_proof',{method:'POST',body:{p_id:recovered.payment,p_path:sharedPath}});
    const outsiderCredentials={email:'budget-outsider@example.com',password:randomBytes(24).toString('base64url')};
    const outsider=await provision('/auth/v1/admin/users',{...outsiderCredentials,email_confirm:true});
    const billing=await seedBilling(provision,credentials,recovered.owner,recovered.personal);
    const proofs=[
      {bucket:'payment-proofs',record:payment,objectPath:proof,file:'personal.pdf',amount:12.34,digest:hash(receipt),owner:recovered.owner},
      {bucket:'payment-proofs',record:recovered.payment,objectPath:sharedPath,file:'family.pdf',amount:35,digest:hash(familyReceipt),owner:recovered.owner},
      {bucket:'billing-proofs',record:billing.invoice,objectPath:billing.objectPath,file:'subscription.pdf',amount:12.50,digest:hash(billingReceipt),owner:recovered.owner},
      {bucket:'payment-proofs',record:recovered.corrected,objectPath:companyPath,file:'business.pdf',amount:30,digest:hash(companyReceipt),owner:recovered.owner}
    ];
    for(const entry of proofs) fs.writeFileSync(path.join(directory,entry.file),await readReceipt(entry),{mode:0o600});
    const fixture={budget:recovered,billing,credentials,viewerCredentials:otherCredentials,outsider:outsider.id,outsiderCredentials,proofs};
    await checkRecoverableBudget(fixture);
    fs.writeFileSync(manifest,JSON.stringify(fixture),{mode:0o600});
    console.log('Reconciled the fictional source budget and captured four private objects from both proof buckets.');
  } else if (mode === 'restore') {
    const fixture = JSON.parse(fs.readFileSync(manifest, 'utf8'));
    await signIn(fixture.credentials,fixture.budget.owner);
    for(const proof of fixture.proofs) {
      const bytes=fs.readFileSync(path.join(directory,proof.file));
      assert.equal(hash(bytes),proof.digest);
      const route='/storage/v1/object/'+proof.bucket+'/'+proof.objectPath;
      if(proof.objectPath.startsWith('business/')) {
        // The restored row already links this path. Only the local backup operator
        // can restore the bytes. All subsequent reads use real customer roles.
        await assert.rejects(request(route,{method:'POST',body:bytes}),/returned 4\d\d/);
        const adminKey=status.SERVICE_ROLE_KEY;
        assert.ok(adminKey);
        const restored=await fetch(new URL(route,origin),{method:'POST',redirect:'error',body:bytes,
          headers:{apikey:adminKey,Authorization:'Bearer '+adminKey,'Content-Type':'application/pdf'}});
        assert.ok(restored.ok,'Restoring the linked Business receipt failed');
      } else await request(route,{method:'POST',body:bytes});
    }
    await checkRecoverableBudget(fixture);
    console.log('Restored and reconciled USD/ZAR cash, transfers, installments, reserves, bank statement, payday plan, Family roles, Business budget and approved subscription. Four private files matched their SHA-256 checksums.');
  } else throw Error('Expected backup or restore mode');
}
run().catch(error => { console.error(error.message); process.exitCode = 1; });

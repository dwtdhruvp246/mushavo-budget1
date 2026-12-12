'use strict';

// Isolated staff checks using fictional invoices. This VM has no network.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const path = require('node:path');
const fs = require('node:fs');
const source = fs.readFileSync(path.join(__dirname, 'staff-proof.js'), 'utf8');
const buyer = '10000000-1000-4000-8000-000000000001';
const id = '20000000-2000-4000-8000-000000000002';
const file = '30000000-3000-4000-8000-000000000003';
const key = [buyer,id,file].join('/');
const route = '/object/sign/billing-proofs/' + key;
const response = route + '?token=test.only.123';
const failure = /^Error: This proof is unavailable\. Refresh the invoice and try again\.$/;

function fixture(role = 'Finance') {
  const view = {userId:'staff-one',role,invoice:{id,user_id:buyer,proof_path:key}};
  const button = {isConnected:true,dataset:{staffInvoiceProof:id}};
  const opened = [], requests = [];
  const browser = {async open({url}) {opened.push(url);}};
  const ctx = vm.createContext({
    config:{url:'https://storage.example.invalid'},
    loc:()=>'/admin', adminData:view,
    session:{user:{id:view.userId},access_token:'fixture',appAccess:{staff_role:role}},
    window:{Capacitor:{Plugins:{Browser:browser}}},
    mobileTransport:{async requireNativeBuild() {}},
    async post(url,{expiresIn}) {
      requests.push({url,expiresIn});
      return {signedURL: response};
    }
  });
  const open = vm.runInContext(source+'\nopenStaffProof', ctx);
  return {view,button,ctx,browser,requests,opened,start:()=>open(view,button)};
}

test('Staff proof • Finance and Super Admin can open the current invoice proof for 60 seconds', async ()=>{
  for (const role of ['Finance','Super Admin']) {
    const f = fixture(role);
    await f.start();
    assert.deepEqual(f.requests,[{url:'/storage/v1'+route,expiresIn:60}]);
    assert.deepEqual(f.opened,['https://storage.example.invalid/storage/v1'+response]);
  }
});

test('Staff proof • no storage request for a different role, session, screen or invoice',async ()=>{
  for (const role of ['Support',null]) {
    const f=fixture(role);
    await assert.rejects(f.start(),failure);
    assert.deepEqual(f.requests,[]);
  }
  for (const change of [
    f=>{f.ctx.session=null;},
    f=>{f.ctx.session.appAccess.staff_mfa_required=true;},
    f=>{f.ctx.session.appAccess.staff_role='Support';},
    f=>{f.ctx.loc=()=>'/workspace';},
    f=>{f.ctx.session.user.id='other';},
    f=>{f.button.dataset.staffInvoiceProof='other';},
    f=>{f.view.invoice.user_id=file;},
    f=>{f.view.invoice.proof_path=[buyer,file,id].join('/');},
    f=>{f.view.invoice.proof_path=[buyer,id,'..','extra'].join('/');},
    f=>{f.ctx.mobileTransport.requireNativeBuild=async()=>{throw Error('Wrong build');};}
  ]) {
    const f=fixture();
    change(f);
    await assert.rejects(f.start(),failure);
    assert.deepEqual(f.requests,[]);
    assert.deepEqual(f.opened,[]);
  }
});

test('Staff proof • changing accounts or leaving during signing cancels the handoff',async ()=>{
  for(const change of [
    f=>{f.ctx.adminData={...f.view};},
    f=>{f.ctx.session=null;},
    f=>{f.ctx.session.appAccess.staff_role='Support';},
    f=>{f.button.isConnected=false;},
    f=>{f.view.invoice.proof_path='replaced';}
  ]) {
    const f=fixture();
    f.ctx.post=async()=>{change(f);return {signedURL:response};};
    await assert.rejects(f.start(),failure);
    assert.deepEqual(f.opened,[]);
  }
});

test('Staff proof • signed link must be the requested proof and failures never expose tokens',async ()=>{
  for(const signedURL of [null,route,route+'?token=',response+'&other=1',
      'https://other.example.invalid'+response,response.replace('billing-proofs','payment-proofs'),
      response.replace(file,buyer)]) {
    const f=fixture();
    f.ctx.post=async()=>({signedURL});
    await assert.rejects(f.start(),failure);
    assert.deepEqual(f.opened,[]);
  }
  const f=fixture();
  f.browser.open=async({url})=>{throw Error(url);};
  await assert.rejects(f.start(),failure);
});

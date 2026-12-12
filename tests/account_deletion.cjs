'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {randomUUID} = require('node:crypto');
const publicSite = require('../dist/public-content.js');

async function run() {
  assert.match(publicSite.render('/privacy'), /href="\/sign-in\?next=privacy"/);
  assert.doesNotMatch(publicSite.render('/privacy'), /data-account-deletion/);
  assert.match(publicSite.render('/privacy',true), /data-privacy-action="open"/);
  for (const signedIn of [false,true]) {
    const notice=publicSite.render('/privacy',signedIn);
    assert.match(notice,/email address from the accepted invitation/);
    assert.match(notice,/invitation date and accepted status/);
    assert.match(notice,/shared account details, transactions, saved names and receipts/);
  }

  const forms=new Map(), clicks=new Map(), events=new Map(), calls=[];
  const active={user:{id:'fixture-owner',email:'owner@example.invalid'},access_token:'fixture-main'};
  const safe=text=>String(text).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
  const space={owned:[{id:'family',name:'Family & friends',kind:'Family',members:1,invitations:2}],
    joined:[{id:'team',name:'Other company',kind:'Business'}],signature:'fixture-signature'};
  let latest=null, proofOwner=active.user.id, refreshWait, delayedProof;
  const feedback={textContent:''};
  const host={isConnected:true,innerHTML:'',querySelector:s=>s==='h3'?{focus(){}}:feedback};
  const requestForm={isConnected:true,closest:()=>host,elements:{password:{value:''}}};
  const ctx=vm.createContext({
    publicSite, session:active, document:{addEventListener:(k,f)=>clicks.set(k,f),querySelector:()=>host},
    window:{addEventListener:(k,f)=>events.set(k,f)}, crypto:{randomUUID},pageForms:forms,
    safe,displayText:safe,field:(_label,name,type)=>`<input name="${name}" type="${type}">`,
    form:(id,fields)=>`<form data-form="${id}">${fields}</form>`,q:path=>'/rest/v1/'+path,
    post:async (url,body)=>{
      calls.push({url,body});
      if(url.endsWith('account_deletion_preview')) {
        if(refreshWait) await refreshWait;
        return {scope:space,request:latest};
      }
      assert.equal(url,'/rest/v1/rpc/cancel_account_deletion_request');
      assert.equal(body.p_id,latest.id);
      latest={...latest,status:'Cancelled',stale:false};
    },
    api:async (url,options)=>{
      calls.push({url,options});
      if(url.includes('grant_type=password')) {
        assert.equal(options.token,null);
        assert.equal(options.body.email,active.user.email);
        assert.equal(options.body.password,'fixture-password');
        if(delayedProof) await delayedProof;
        return {user:{id:proofOwner},access_token:'fixture-fresh'};
      }
      assert.equal(options.token,'fixture-fresh');
      if(url==='/rest/v1/rpc/request_account_deletion') {
        assert.equal(options.body.p_signature,space.signature);
        const keys=space.review_session?['p_id','p_review_session','p_signature']:['p_id','p_signature'];
        assert.deepEqual(Object.keys(options.body).sort(),keys);
        if (space.review_session) assert.equal(options.body.p_review_session,space.review_session);
        latest={id:options.body.p_id,status:'Pending review',stale:false};
      } else assert.equal(url,'/auth/v1/logout?scope=local');
    }
  });
  vm.runInContext(fs.readFileSync('dist/privacy-requests.js','utf8'),ctx);
  async function action(name) {
    const btn={disabled:false,dataset:{privacyAction:name},closest:()=>host};
    await clicks.get('click')({target:{closest:()=>btn}});
  }
  async function submit(impact) {
    requestForm.elements.password.value='fixture-password';
    await forms.get('account-deletion')('account-deletion',{impact,password:'fixture-password'},requestForm);
  }
  const countSubmissions=()=>calls.filter(c=>c.url.endsWith('/request_account_deletion')).length;

  assert.equal(calls.length,0,'Opening a public policy must not fetch account information');
  await action('open');
  assert.match(host.innerHTML,/Family &amp; friends/);
  assert.match(host.innerHTML,/Other company/);
  assert.doesNotMatch(host.innerHTML,/accepted Family invitation/i);
  space.joined.push({id:'joined',name:'Shared home',kind:'Family'});
  await action('open');
  assert.match(host.innerHTML,/accepted Family invitation/i);
  assert.match(host.innerHTML,/invitation date and status/);
  assert.match(host.innerHTML,/shared account details, transactions, saved names and receipts/);
  space.joined.pop();
  assert.match(host.innerHTML,/name="impact" required/);
  await assert.rejects(submit(undefined),/confirm/i);
  space.restricted=true;
  space.signature=null;
  space.review_session=null;
  await action('open');
  assert.match(host.innerHTML,/verify.*email/i);
  assert.doesNotMatch(host.innerHTML,/data-form="account-deletion"/);
  await assert.rejects(submit('on'),/verify.*email/i);
  assert.equal(calls.some(c=>c.url.includes('grant_type=password')),false);
  space.restricted=false;
  space.signature='fixture-signature';
  space.review_session='fixture-verified-session';
  await action('open');
  proofOwner='another-user';
  await assert.rejects(submit('on'),/account changed/i);
  assert.equal(countSubmissions(),0);
  assert.equal(calls.at(-1).url,'/auth/v1/logout?scope=local');
  proofOwner=active.user.id;
  await submit('on');
  assert.equal(requestForm.elements.password.value,'');
  assert.equal(active.access_token,'fixture-main');
  assert.equal(countSubmissions(),1);
  assert.match(host.innerHTML,/Pending review/);
  assert.match(host.innerHTML,/data-privacy-action="cancel"/);
  assert.doesNotMatch(host.innerHTML,/data-form="account-deletion"/);
  latest.stale=true;
  await action('open');
  assert.match(host.innerHTML,/affected workspaces or their members changed/i);
  await action('cancel');
  assert.match(host.innerHTML,/Cancelled/);
  assert.match(host.innerHTML,/data-form="account-deletion"/);
  latest={...latest,status:'Review closed'};
  await action('open');
  assert.match(host.innerHTML,/review only/i);

  let release;
  refreshWait=new Promise(resolve=>{release=resolve;});
  const old=action('open');
  events.get('storage')({key:'mb.session',newValue:null});
  release();
  await old;
  assert.doesNotMatch(host.innerHTML,/Family &amp; friends/,'A delayed preview must not reappear after sign-out in another tab');
  refreshWait=null;
  await action('open');
  delayedProof=new Promise(resolve=>{release=resolve;});
  const saving=submit('on');
  events.get('storage')({key:'mb.session',newValue:null});
  release();
  await assert.rejects(saving,/changed/i);
  assert.equal(countSubmissions(),1,'A late password proof must not submit after the session changed');
  assert.equal(calls.at(-1).url,'/auth/v1/logout?scope=local');
  console.log('Customer deletion review, consent, fresh identity checks, cancellation and cross-tab session changes passed.');
}
run().catch(error=>{console.error(error);process.exitCode=1;});

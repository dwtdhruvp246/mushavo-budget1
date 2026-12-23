'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createHash, webcrypto } = require('node:crypto');
const token = {user:{id:'fixture',email:'test@example.invalid',email_confirmed_at:'2026-01-02T00:00:00Z'},access_token:'fixture-bearer',refresh_token:'fixture-refresh'};

function harness(role, customer, saved = null, emailResponse = null, autoConfirm = false) {
  const catalogue={plans:[{plan:'Free',available:true},{plan:'Personal',available:true},{plan:'Family',available:true},{plan:'Business',available:false}],
    prices:[{id:'test-plan',plan:'Family',cycle:'Monthly',currency:'USD',amount:'10'}]};
  const app = {innerHTML:'',replaceChildren(){this.innerHTML='';}};
  const storage = new Map(saved ? [['mb.session',JSON.stringify(saved)]] : []);
  const store = {getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)};
  const events = {}, redirects = [], calls = [], requests = [], replaced = [];
  const mailbox={verified:false};
  const waits = new Map();
  function hold(path) {
    let release;
    waits.set(path,new Promise(resolve=>{release=resolve;}));
    return release;
  }
  const go = path => redirects.push(path);
  const location = {origin:'https://example.invalid',pathname:'/forgot-password',search:'',hash:'',replace:go,assign:go};
  const context = vm.createContext({
    URLSearchParams, URL, Intl, Date, console, crypto:webcrypto, TextEncoder, btoa, location, AbortController,
    history:{replaceState(_state,_title,url){ replaced.push(url); }}, navigator:{}, localStorage:store,sessionStorage:store,
    FormData:class { constructor(form) {return Object.entries(form.values);} },
    document:{querySelector:q=>q==='#app'?app:{},getElementById:()=>null,addEventListener:(event,fn)=>(events[event]||=[]).push(fn)},
    window:{MUSHAVO_CONFIG:{url:'https://fixture.invalid',key:'fixture'}},setTimeout,clearTimeout,
    fetch:async (url, opts) => {
      const parsed=new URL(url), path=parsed.pathname;
      calls.push(path);
      const request={url:parsed,body:opts.body ? JSON.parse(opts.body) : null,authorization:opts.headers.Authorization};
      requests.push(request);
      if(waits.has(path))await waits.get(path);
      if(path.startsWith('/rest/v1/') && request.authorization==='Bearer stale-bearer')
        return {ok:false,status:401,text:async()=>'{"message":"Expired token"}'};
      let payload, status=200;
      if (path==='/rest/v1/rpc/public_plan_comparison') {
        assert.equal(opts.method,'POST');
        assert.ok(!opts.headers.Authorization);
        payload=catalogue;
      } else if (path==='/auth/v1/settings') {
        assert.equal(opts.method,'GET');
        assert.ok(!opts.headers.Authorization);
        payload={mailer_autoconfirm:autoConfirm};
      } else if (path==='/auth/v1/token') {
        if(request.body?.auth_code==='invalid-code'){
          status=400; payload={error_code:'flow_state_not_found',msg:'Authorization code could not be found'};
        } else payload=token;
      } else if(['/auth/v1/signup','/auth/v1/resend','/auth/v1/recover','/auth/v1/otp'].includes(path)) {
        if(emailResponse)return emailResponse();
        payload=path==='/auth/v1/signup' && autoConfirm ? token : {};
      }
      else if (path==='/auth/v1/user') payload=token.user;
      else if (path==='/rest/v1/workspaces') {
        assert.equal(opts.headers.Authorization,'Bearer '+token.access_token);
        payload=[{id:'home',kind:'Personal',owner_id:token.user.id,name:'Fixture home'}];
      }
      else if (path==='/rest/v1/rpc/staff_navigation') {
        assert.equal(opts.headers.Authorization,'Bearer '+token.access_token);
        payload={customer,role,rows:[],total:0};
      }
      else if (path==='/rest/v1/rpc/verify_invitation_mailbox') {
        assert.equal(opts.headers.Authorization,'Bearer '+token.access_token);
        payload=true;
      }
      else if (path==='/rest/v1/rpc/invitation_mailbox_verified') {
        assert.equal(opts.headers.Authorization,'Bearer '+token.access_token);
        assert.equal(opts.method,'POST');
        assert.deepEqual(request.body,{});
        if (mailbox.unavailable) throw Error('Offline');
        payload=mailbox.verified;
      }
      else if (path==='/rest/v1/rpc/app_access') {
        assert.equal(opts.headers.Authorization,'Bearer '+token.access_token);
        payload={customer,staff_role:role};
      } else throw Error('Unexpected fixture request '+path);
      return {ok:status===200,status,text:async()=>JSON.stringify(payload)};
    }
  });
  const run=s=>vm.runInContext(s,context);
  for(const f of ['currency-data.js','currency-core.js','currencies.js','public-content.js','runtime.js','auth.js','workspace-frame.js','app.js','public-ui.js','cashbook.js','exchange.js','staff.js','shared.js','boot.js']) run(fs.readFileSync('dist/'+f,'utf8'));
  function emailForm(type) {
    const error={hidden:true},button={disabled:false};
    return {dataset:{form:type},values:{email:'test@example.invalid',password:'fixture-password',confirm:'fixture-password',currency:'KWD',selected_currencies:'KWD,EUR,JPY'},
      querySelector:q=>q==='.error'?error:button};
  }
  async function submit(type, form=emailForm(type)) {
    for(const handler of events.submit) await handler({target:form,preventDefault(){}});
    return form.querySelector('.error');
  }
  location.pathname='/signup.html';
  return {location,storage,redirects,calls,requests,replaced,run,submit,emailForm,app,catalogue,hold,mailbox};
}

async function checkSessionRenewal() {
  const refresh='/auth/v1/token', spaces='/rest/v1/workspaces', access='/rest/v1/rpc/app_access';
  const expired={...token,access_token:'stale-bearer',expires_at:Math.floor(Date.now()/1000)-60};
  const parallel=harness('Super Admin',true,expired);
  const release=parallel.hold(refresh);
  const reads=parallel.run("Promise.all([checkAccess(),api('/rest/v1/workspaces')])");
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(parallel.calls,[refresh],'Renew once before either request sends an expired token');
  assert.equal(parallel.requests[0].url.searchParams.get('grant_type'),'refresh_token');
  assert.deepEqual(parallel.requests[0].body,{refresh_token:token.refresh_token});
  release();
  await reads;
  assert.deepEqual(parallel.calls.slice(1).sort(),[access,spaces]);
  assert.ok(parallel.requests.slice(1).every(request=>request.authorization==='Bearer '+token.access_token));

  const unknown=harness(null,true,{...token,access_token:'stale-bearer'});
  await unknown.run("api('/rest/v1/workspaces')");
  assert.deepEqual(unknown.calls,[spaces,refresh,spaces],'Unknown expiry still needs the 401 retry');

  const mismatch=harness('Super Admin',true,{...expired,user:{id:'different-fixture'}});
  await assert.rejects(mismatch.run("api('/rest/v1/workspaces')"),{code:'session_expired'});
  assert.equal(JSON.parse(mismatch.storage.get('mb.session')).user.id,'different-fixture',
    'Renewal persisted an unrelated account');
  assert.deepEqual(mismatch.calls,[refresh]);

  const signedOut=harness(null,true,expired);
  const resume=signedOut.hold(refresh);
  const pending=signedOut.run("api('/rest/v1/workspaces')");
  await new Promise(resolve=>setImmediate(resolve));
  signedOut.run('setSession(null)');
  resume();
  await assert.rejects(pending,{code:'session_changed'});
  assert.deepEqual(signedOut.calls,[refresh],'A late renewal must not dispatch a signed-out request');
  assert.ok(!signedOut.storage.has('mb.session'));
}

async function checkWorkspaceEntry() {
  const role='Super Admin', access='/rest/v1/rpc/app_access', spaces='/rest/v1/workspaces';
  for(const [cached,live] of [[true,true],[true,false],[false,false]]) {
    const fixture=harness(role,live,{...token,appAccess:{customer:cached,staff_role:role}});
    fixture.location.pathname='/workspace';
    const release=fixture.hold(access);
    let settled=false;
    const read=fixture.run("beginWorkspaceRead('Dashboard')").then(scope=>{settled=true;return scope;});
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual([...fixture.calls].sort(),cached?[access,spaces]:[access],
      'Only a known customer may start a workspace read alongside the live access check');
    assert.equal(settled,false,'Workspace data returned before the live check');
    assert.ok(!fixture.run('data'));
    assert.doesNotMatch(fixture.app.innerHTML,/Fixture home/);
    release();
    const scope=await read;
    assert.deepEqual(fixture.redirects,live?[]:['/admin']);
    assert.equal(scope?.w.id,live?'home':undefined);
    assert.equal(fixture.calls.filter(path=>path===spaces).length,cached?1:0);
  }
}
async function checkInvitationEntry() {
  const lookup='/rest/v1/rpc/invitation_mailbox_verified';
  const entry='/sign-in/?next=invitations';
  const proof=entry+'&proof=deletion';
  async function open(fixture,path=entry) {
    const url=new URL(path,fixture.location.origin);
    fixture.location.pathname=url.pathname;
    fixture.location.search=url.search;
    await fixture.run('start()');
  }
  // Android opens the same URL in the browser, which may need its own sign-in.
  for (const saved of [token,null]) {
    const verified=harness(null,true,saved);
    verified.mailbox.verified=true;
    await open(verified);
    if (!saved) {
      assert.match(verified.app.innerHTML,/data-auth-mode="login"/);
      assert.deepEqual(verified.calls,[]);
      await verified.submit('login');
      assert.equal(verified.redirects.at(-1),entry);
      await open(verified,verified.redirects.at(-1));
    }
    assert.equal(verified.redirects.at(-1),'/workspace?invitations=1');
    assert.equal(verified.calls.filter(path=>path===lookup).length,1);
    assert.doesNotMatch(verified.app.innerHTML,/Send verification link/);
    assert.ok(!verified.calls.includes('/auth/v1/otp'));
    assert.ok(!verified.storage.has('mb.invitation-verifier'));
  }
  // Even a local confirmation timestamp is insufficient without a positive server answer.
  for (const status of [{verified:false},{verified:null},{verified:'true'},{unavailable:true}]) {
    const unknown=harness(null,true,token);
    Object.assign(unknown.mailbox,status);
    await open(unknown);
    assert.deepEqual(unknown.calls,[lookup]);
    assert.deepEqual(unknown.redirects,[]);
    if (status.verified===false) assert.match(unknown.app.innerHTML,/Send verification link/);
    else {
      assert.doesNotMatch(unknown.app.innerHTML,/Send verification link/);
      assert.match(unknown.app.innerHTML,/Try again/);
    }
  }
  const changed=harness(null,true,token);
  changed.mailbox.verified=true;
  const release=changed.hold(lookup);
  const reading=open(changed);
  changed.run('setSession({...session,user:{...session.user,email:"changed@example.invalid"}})');
  release();
  await reading;
  assert.deepEqual(changed.redirects,[]);
  assert.doesNotMatch(changed.app.innerHTML,/Send verification link/);
  assert.match(changed.app.innerHTML,/data-auth-mode="login"/);

  const deletion=harness(null,true);
  deletion.mailbox.verified=true;
  await open(deletion,proof);
  await deletion.submit('login');
  assert.equal(deletion.redirects.at(-1),proof);
  await open(deletion,proof);
  assert.match(deletion.app.innerHTML,/Send verification link/);
  assert.ok(!deletion.calls.includes(lookup));
  assert.deepEqual(deletion.redirects,[proof]);
  deletion.storage.set('mb.email-verifier','independent-signup-verifier');
  await deletion.submit('invitation-verification');
  const requested=deletion.requests.find(r=>r.url.pathname==='/auth/v1/otp');
  assert.equal(requested.url.searchParams.get('redirect_to'),deletion.location.origin+'/confirm-email/');
  assert.equal(requested.body.create_user,false);
  assert.equal(requested.body.code_challenge_method,'s256');
  const stored=JSON.parse(deletion.storage.get('mb.invitation-verifier'));
  assert.equal(stored.deletion,true);
  await open(deletion,'/account-link/?code=fixture-mailbox');
  const exchange=deletion.requests.find(r=>r.url.searchParams.get('grant_type')==='pkce');
  assert.equal(exchange.body.code_verifier,stored.verifier);
  assert.equal(deletion.storage.get('mb.email-verifier'),'independent-signup-verifier');
  assert.ok(!deletion.storage.has('mb.invitation-verifier'));
  assert.ok(deletion.calls.includes('/rest/v1/rpc/verify_invitation_mailbox'));
  assert.match(deletion.app.innerHTML,/href="\/privacy#requests"/);
  assert.match(deletion.app.innerHTML,/No deletion request was submitted/);
  assert.doesNotMatch(deletion.app.innerHTML,/Review invitations|delete my account/i);
  assert.ok(!deletion.calls.includes('/rest/v1/rpc/request_account_deletion'));
  for(const change of [{email:'changed@example.invalid'},{id:'different'}]){
    const mismatch=harness(null,true,token);
    mismatch.location.origin='https://mushavobudget.com';
    await open(mismatch,proof);
    await mismatch.submit('invitation-verification');
    mismatch.run('setSession({...session,user:{...session.user,...'+JSON.stringify(change)+'}})');
    await open(mismatch,'/account-link/?code=fixture-mailbox');
    assert.match(mismatch.app.innerHTML,/Verification link unavailable/);
    assert.doesNotMatch(mismatch.app.innerHTML,/Review invitations|Return to account deletion review/);
    assert.ok(!mismatch.calls.includes('/auth/v1/token') && !mismatch.calls.includes('/rest/v1/rpc/verify_invitation_mailbox'));
  }
}
async function test() {
  await checkSessionRenewal();
  await checkWorkspaceEntry();
  await checkInvitationEntry();
  const countries=harness(null,true);
  const rendered=countries.run('paymentCountryOptions()');
  const options=[...rendered.matchAll(/<option value="([A-Z]{2})">/g)].map(m=>m[1]);
  const codes=fs.readFileSync('migrations/041_payment_countries.sql','utf8').match(/string_to_array\('([A-Z ]+)'/)[1].split(' ');
  assert.equal(new Set(options).size,249);
  assert.deepEqual(options.sort(),codes);
  assert.ok(!rendered.includes(' selected'),'Do not infer the payment country from account defaults');
  assert.match(countries.run('paymentCountryOptions("ZW")'),/<option value="ZW" selected>Zimbabwe<\/option>/);
  assert.equal(countries.run('paymentCountryName("USD")'),'');
  const billingLink='workspace=82500000-0000-4000-a000-000000000001&tab=Subscription';
  const receipt='82500000-0000-4000-a000-000000000002';
  for (const query of [
    billingLink+'&renew=1&expires=2026-12-20T10%3A30%3A00.123456%2B00%3A00',
    billingLink+'&receipt='+receipt,
    billingLink+'&review='+receipt,
    'workspace='+receipt+'&tab=Cashbook',
    'workspace='+receipt+'&tab=Family+%26+Members',
    'workspace='+receipt+'&tab=Support',
    'workspace=family&tab=Payments&bill=rent&installment=2026-11-30',
    'workspace=family&tab=Settings&reminders=verify',
    'workspace=family&tab=Settings' // Verification emails sent before the dialog link was added.
  ]) {
    const opened=harness(null,true);
    opened.location.pathname='/workspace';
    opened.location.search='?'+query+(/tab=(Cashbook|Family|Support)/.test(query)?'':'&ignored=unused');
    await opened.run('start()');
    const signIn='/app.html?next=reminder&'+query, destination='/workspace?'+query;
    assert.deepEqual(opened.redirects,[signIn]);
    opened.location.pathname='/app.html';
    opened.location.search=new URL(signIn,opened.location.origin).search;
    await opened.submit('login');
    assert.equal(opened.redirects.at(-1),destination);

    const cached=harness(null,true,token);
    cached.location.pathname='/app.html';
    cached.location.search=opened.location.search;
    await cached.run('start()');
    assert.equal(cached.redirects.at(-1),destination);
    for (const entry of [destination,signIn]) {
      const expired=new URL(entry,cached.location.origin);
      cached.location.pathname=expired.pathname;
      cached.location.search=expired.search;
      assert.ok(cached.run("redirectSessionError(sessionError('Sign in again','session_expired'))"));
      assert.equal(cached.redirects.at(-1),signIn);
    }
  }
  const malformed=harness(null,true);
  malformed.location.pathname='/app.html';
  for (const query of ['?next=https://example.invalid','?next=reminder&workspace=family&tab=Payments&bill=rent',
    '?next=reminder&workspace='+receipt+'&tab=Support&tab=Cashbook',
    '?next=reminder&workspace='+receipt+'&tab=Support&redirect=outside',
    '?next=reminder&workspace=not-valid&tab=Cashbook',
    '?next=reminder&'+billingLink+'&receipt=bad',
    '?next=reminder&'+billingLink+'&review=bad',
    '?next=reminder&'+billingLink+'&review='+receipt+'&receipt='+receipt,
    '?next=reminder&'+billingLink+'&renew=1&expires=bad',
    '?next=reminder&'+billingLink+'&renew=1&receipt='+receipt,
    '?next=reminder&'+billingLink+'&renew=1&price=external',
    '?next=reminder&'+billingLink+'&receipt='+receipt+'&workspace='+receipt,
    '?next=reminder&workspace=https%3A%2F%2Fexample.invalid&tab=Settings']) {
    malformed.location.search=query;
    await malformed.submit('login');
    assert.equal(malformed.redirects.at(-1),'/workspace');
  }
  for(const role of ['Super Admin','Finance','Support',null]) {
    const settings=harness(role,!role);
    settings.location.pathname='/admin';
    settings.location.search='?tab=Payment+Methods';
    await settings.run('start()');
    assert.equal(settings.redirects.at(-1),'/app.html?next=methods');
    settings.location.pathname='/app.html';
    settings.location.search='?next=methods';
    await settings.submit('login');
    assert.equal(settings.redirects.at(-1),!role?'/workspace':role==='Super Admin'?'/admin?tab=Payment+Methods':'/admin');
  }
  const reviewPath='/admin?tab=Finance&record='+receipt;
  for(const role of ['Super Admin','Finance','Support',null]) {
    const staff=harness(role,!role);
    staff.location.pathname='/admin';
    staff.location.search='?tab=Finance&record='+receipt;
    await staff.run('start()');
    const expected='/app.html?next=finance&record='+receipt;
    assert.equal(staff.redirects.at(-1),expected);
    staff.location.pathname='/app.html';
    staff.location.search=expected.slice('/app.html'.length);
    await staff.submit('login');
    assert.equal(staff.redirects.at(-1),!role?'/workspace':role==='Support'?'/admin':reviewPath);
    if(role==='Finance'){
      staff.location.search+='&record='+receipt;
      await staff.submit('login');
      assert.equal(staff.redirects.at(-1),'/admin');
    }
  }
  const reminderStaff=harness('Finance',true);
  reminderStaff.location.pathname='/app.html';
  reminderStaff.location.search='?next=reminder&workspace=family&tab=Settings&reminders=verify';
  await reminderStaff.submit('login');
  assert.deepEqual(reminderStaff.redirects,['/admin']);
  const invited=harness(null,true,token);
  invited.location.pathname='/sign-in/';
  invited.location.search='?next=invitations';
  await invited.run('start()');
  assert.match(invited.app.innerHTML,/Send verification link/);
  await invited.submit('invitation-verification');
  const request=invited.requests.find(r=>r.url.pathname==='/auth/v1/otp');
  assert.equal(request.body.email,token.user.email);
  assert.equal(request.body.create_user,false);
  assert.equal(request.body.code_challenge_method,'s256');
  assert.equal(request.url.searchParams.get('redirect_to'),invited.location.origin+'/account-link/');
  invited.location.pathname='/account-link/';
  invited.location.search='?code=fixture-mailbox';
  await invited.run('start()');
  assert.match(invited.app.innerHTML,/Email verified/);
  assert.match(invited.app.innerHTML,/href="\/workspace\?invitations=1">Review invitations/);
  invited.location.search='?invitations=1';
  invited.storage.set('mb.workspace.fixture','previous-company');
  assert.equal(invited.run('wantedWorkspaceId()'),null);
  invited.location.search='';
  assert.equal(invited.run('wantedWorkspaceId()'),'previous-company');
  assert.ok(invited.calls.includes('/rest/v1/rpc/verify_invitation_mailbox'));
  assert.ok(!invited.storage.has('mb.invitation-verifier'));
  const productionOrigin=require('../config/production.json').siteOrigin;
  const brand='https://mushavobudget.com', legacyOrigin='https://mushavo-budget1.pages.dev';
  assert.equal(productionOrigin,brand);
  for (const returnOrigin of [productionOrigin,legacyOrigin]) {
    const branded=harness(null,true,token);
    branded.location.origin=brand;
    branded.run('config.siteOrigin='+JSON.stringify(returnOrigin));
    await branded.submit('invitation-verification');
    const sent=branded.requests.find(r=>r.url.pathname==='/auth/v1/otp');
    assert.equal(sent.url.searchParams.get('redirect_to'),returnOrigin+'/account-link/'+
      (returnOrigin===legacyOrigin?'?intent=invitation':''));
    if (returnOrigin===productionOrigin) {
      branded.location.pathname='/account-link/';
      branded.location.search='?code=fixture-mailbox';
      await branded.run('start()');
      assert.match(branded.app.innerHTML,/Email verified/);
      assert.ok(branded.calls.includes('/rest/v1/rpc/verify_invitation_mailbox'));
      assert.ok(!branded.storage.has('mb.invitation-verifier'));
    }
  }
  const otherInvitationDevice=harness(null,true,token);
  otherInvitationDevice.location.origin='https://mushavobudget.com';
  otherInvitationDevice.location.pathname='/account-link/';
  otherInvitationDevice.location.search='?code=fixture-mailbox';
  await otherInvitationDevice.run('start()');
  assert.match(otherInvitationDevice.app.innerHTML,/Verification link unavailable/);
  assert.ok(!otherInvitationDevice.calls.includes('/rest/v1/rpc/verify_invitation_mailbox'));
  const bridge=harness(null,true);
  bridge.location.origin='https://mushavo-budget1.pages.dev';
  bridge.location.pathname='/account-link/';
  bridge.location.search='?intent=invitation&code=fixture-mailbox';
  await bridge.run('start()');
  assert.match(bridge.app.innerHTML,/href="https:\/\/mushavobudget\.com\/account-link\/\?code=fixture-mailbox"/);
  assert.ok(!bridge.calls.includes('/auth/v1/token'));
  bridge.location.search='?intent=invitation&code=fixture-mailbox&type=recovery';
  await bridge.run('start()');
  assert.doesNotMatch(bridge.app.innerHTML,/Continue on mushavobudget\.com/);
  bridge.location.search='?intent=invitation&code=fixture-mailbox';
  bridge.location.hash='#access_token=fixture-token';
  await bridge.run('start()');
  assert.doesNotMatch(bridge.app.innerHTML,/Continue on mushavobudget\.com/);
  for(const type of ['signup','resend','forgot']){
    let retryAfter='120';
    const limited=harness(null,false,null,async()=>({
      ok:false,status:429,headers:new Headers(retryAfter ? {'Retry-After':retryAfter} : {}),
      text:async()=>JSON.stringify({code:'over_email_send_rate_limit',msg:'email rate limit exceeded'})
    }));
    const form=limited.emailForm(type), initialValues={...form.values};
    const endpoint='/auth/v1/'+(type==='forgot'?'recover':type);
    const emailRequests=()=>limited.calls.filter(path=>path===endpoint).length;
    limited.storage.set('mb.email-verifier','prior-request-verifier');
    await Promise.all([limited.submit(type,form),limited.submit(type,form)]);
    assert.equal(emailRequests(),1,'Repeated submit sent multiple emails for '+type);
    const alert=form.querySelector('.error');
    assert.equal(alert.hidden,false);
    assert.match(alert.textContent,/inbox/i);
    assert.match(alert.textContent,/2 minutes/);
    assert.equal(form.innerHTML,undefined,'Rate limit replaced the form');
    assert.deepEqual(form.values,initialValues);
    assert.equal(limited.storage.get('mb.email-verifier'),'prior-request-verifier');
    await limited.submit(type,form);
    assert.equal(emailRequests(),1,'Provider retry time was ignored');
    limited.run('Date = class extends Date { static now(){ return super.now() + 121000; } };');
    await limited.submit(type,form);
    assert.equal(emailRequests(),2,'Form remained delayed after the provider retry time');
    retryAfter=null;
    form.values.email='different@example.invalid';
    await limited.submit(type,form);
    assert.equal(emailRequests(),3);
    assert.match(alert.textContent,/try again later/i);
    assert.doesNotMatch(alert.textContent,/\d+ (seconds?|minutes?)/);
  }
  const retryTimes=harness(null,false);
  retryTimes.run('Date = class extends Date { static now(){ return 0; } };');
  assert.equal(retryTimes.run("emailRetryTime('Thu, 01 Jan 1970 00:01:00 GMT','')"),60000);
  assert.equal(retryTimes.run("emailRetryTime(null,'For security purposes, you can only request this after 45 seconds.')"),45000);
  assert.equal(retryTimes.run("emailRetryTime('invalid','email rate limit exceeded')"),0);
  for (const role of ['Super Admin','Finance','Support']) {
    const staff=harness(role,false);
    staff.location.pathname='/app.html';staff.location.search='?next=support';
    await staff.submit('login');
    assert.deepEqual(staff.redirects,['/admin']);
    assert.equal(JSON.parse(staff.storage.get('mb.session')).appAccess.staff_role,role);
    assert.ok(!staff.calls.includes('/rest/v1/workspaces'));
  }
  const existing=harness('Super Admin',false,token);
  existing.location.pathname='/workspace';
  await existing.run('start()');
  assert.deepEqual(existing.redirects,['/admin']);
  assert.deepEqual(existing.calls,['/rest/v1/rpc/app_access']);

  const immediate=harness(null,true,null,null,true);
  const immediateForm=immediate.emailForm('signup');
  await immediate.run('start()');
  assert.doesNotMatch(immediate.app.innerHTML,/approv/i);
  const signupAgreement={action:'create_account',...require('../dist/policy-content.js').versions};
  assert.match(immediate.app.innerHTML,/By creating an account, you agree to our <a [^>]*href="\/terms"[^>]*>Terms of use.*?and acknowledge our <a [^>]*href="\/privacy"[^>]*>Privacy policy.*?type="submit"[^>]*>Create account/s);
  assert.doesNotMatch(immediate.app.innerHTML,/After you sign in, you can confirm/);
  await immediate.submit('signup',immediateForm);
  assert.deepEqual(immediate.redirects,['/workspace']);
  assert.ok(JSON.parse(immediate.storage.get('mb.session')).appAccess.customer);
  assert.ok(!immediate.storage.has('mb.email-verifier'));
  const registration=immediate.requests.find(r=>r.url.pathname==='/auth/v1/signup');
  assert.deepEqual(registration.body.data.currencies,['KWD','EUR','JPY']);
  assert.deepEqual(registration.body.data.signup_agreement,signupAgreement);
  assert.ok(!('code_challenge' in registration.body));
  assert.ok(!('code_challenge_method' in registration.body));
  assert.deepEqual(immediate.calls,['/rest/v1/rpc/public_plan_comparison','/rest/v1/rpc/public_plan_comparison','/auth/v1/settings','/auth/v1/signup','/rest/v1/rpc/app_access']);

  for(const query of ['', '?plan=Free', '?plan=Business', '?plan=Family&price=bad',
      '?plan=Personal&price=test-plan', '?plan=Family&price=test-plan&cycle=Annual']) {
    const closed=harness(null,true);
    closed.catalogue.plans[0].available=false;
    closed.location.search=query;
    await closed.run('start()');
    assert.doesNotMatch(closed.app.innerHTML,/<form/);
    assert.match(closed.app.innerHTML,/Compare plans/);
    await closed.submit('signup');
    assert.ok(!closed.calls.includes('/auth/v1/signup'));
  }
  const paid=harness(null,true);
  paid.location.pathname='/create-account';
  paid.location.search='?plan=Family&price=test-plan&cycle=Monthly&currency=USD';
  paid.catalogue.plans[0].available=false;
  await paid.run('start()');
  assert.match(paid.app.innerHTML,/You chose <strong>Family/);
  paid.catalogue.plans[2].available=false;
  assert.match((await paid.submit('signup')).textContent,/unavailable/);
  assert.ok(!paid.calls.includes('/auth/v1/signup'),'A stale signup form must recheck availability');
  paid.catalogue.plans[2].available=true;
  await paid.submit('signup');
  const paidSignup=paid.requests.find(r=>r.url.pathname==='/auth/v1/signup').body.data;
  assert.equal(paidSignup.signup_price,'test-plan');
  assert.deepEqual(paidSignup.signup_agreement,signupAgreement);
  assert.equal(paid.storage.get('mb.intent'),'test-plan');

  const business=harness(null,true);
  business.catalogue.plans.find(row=>row.plan==='Business').available=true;
  business.catalogue.prices.push(
    {id:'old-month',plan:'Business',cycle:'Monthly',currency:'USD',amount:'10'},
    {id:'annual',plan:'Business',cycle:'Annual',currency:'USD',amount:'100'});
  for(const query of ['?plan=Business&cycle=Monthly','?price=old-month','?plan=Business&price=annual&cycle=Monthly']) {
    business.location.search=query;
    await business.run('start()');
    assert.match(business.app.innerHTML,/annual subscription only/);
    assert.doesNotMatch(business.app.innerHTML,/<form/);
    await business.submit('signup');
    assert.ok(!business.calls.includes('/auth/v1/signup'));
  }
  business.location.search='?plan=Business&price=annual&cycle=Annual&currency=USD';
  await business.run('start()');
  assert.match(business.app.innerHTML,/You chose <strong>Business/);
  await business.submit('signup');
  assert.equal(business.storage.get('mb.intent'),'annual');

  const oldBookmark=harness(null,true);
  oldBookmark.location.pathname='/app.html';
  oldBookmark.location.search='?access=pending';
  await oldBookmark.run('start()');
  assert.doesNotMatch(oldBookmark.app.innerHTML,/approv/i);
  await oldBookmark.submit('login');
  assert.deepEqual(oldBookmark.redirects,['/workspace']);

  const blocked=harness(null,false);
  blocked.location.pathname='/app.html';
  assert.match((await blocked.submit('login')).textContent,/access to this account is unavailable/i);
  assert.ok(!blocked.storage.has('mb.session'));
  assert.deepEqual(blocked.redirects,[]);
  const stale=harness(null,false,token);
  stale.location.pathname='/workspace';
  await stale.run('start()');
  assert.deepEqual(stale.redirects,['/app.html?access=unavailable']);
  assert.ok(!stale.storage.has('mb.session'));

  for (const [customer,role,path] of [[true,null,'/workspace?tab=Support'],[true,'Super Admin','/admin']]) {
    const fixture=harness(role,customer);
    fixture.location.pathname='/app.html';fixture.location.search='?next=support';
    await fixture.submit('login');
    assert.deepEqual(fixture.redirects,[path]);
  }
  const regular=harness(null,true,token);
  regular.location.pathname='/admin';
  await regular.run('start()');
  assert.deepEqual(regular.redirects,['/workspace']);

  for (const [type,role,customer,expected] of [
    ['signup','Super Admin',false,'/admin'],['signup',null,true,'/workspace'],
    ['recovery','Super Admin',false,'/admin'],['recovery',null,false,'/app.html?access=unavailable']
  ]) {
    const fixture=harness(role,customer);
    fixture.location.pathname='/account-link';
    fixture.location.hash='#access_token='+token.access_token+'&refresh_token='+token.refresh_token+'&type='+type;
    await fixture.run('start()');
    if(type==='recovery'&&role){
      assert.match(fixture.app.innerHTML,/Choose a new password/);
      await fixture.submit('reset');
    }
    if(type==='signup') {
      assert.deepEqual(fixture.redirects,[]);
      assert.match(fixture.app.innerHTML,/<h1[^>]*>Email confirmed<\/h1>/i);
      assert.ok(fixture.app.innerHTML.includes('href="'+expected+'"'));
    } else assert.deepEqual(fixture.redirects,[expected]);
  }
  for (const type of ['signup','resend']) {
    const fixture=harness(null,true);
    const form=fixture.emailForm(type);
    await fixture.submit(type,form);
    assert.match(form.innerHTML,/check your inbox/i);
    assert.doesNotMatch(form.innerHTML,/approv/i);
    assert.ok(!fixture.storage.has('mb.session'));
    const request=fixture.requests.find(r=>r.url.pathname==='/auth/v1/'+type);
    assert.ok(request,'Expected Auth '+type+' request');
    assert.equal(request.url.searchParams.get('redirect_to'),fixture.location.origin+'/confirm-email/');
    if(type==='signup'){
      assert.deepEqual(request.body.data.currencies,['KWD','EUR','JPY']);
      assert.deepEqual(request.body.data.signup_agreement,signupAgreement);
    } else assert.ok(!request.body.data?.signup_agreement,'A confirmation resend is not a new agreement.');
    const verifier=fixture.storage.get('mb.email-verifier');
    assert.match(verifier,/^[a-zA-Z0-9_-]{43,128}$/);
    assert.equal(request.body.code_challenge_method.toLowerCase(),'s256');
    assert.equal(request.body.code_challenge, createHash('sha256').update(verifier).digest('base64url'));
    assert.ok(!request.url.href.includes(verifier) && !JSON.stringify(request.body).includes(verifier));
    fixture.location.pathname='/confirm-email/';
    fixture.location.search='?code=fixture-issued-code';
    await fixture.run('start()');
    const exchange=fixture.requests.find(r=>r.url.searchParams.get('grant_type')==='pkce');
    assert.equal(exchange?.body.auth_code,'fixture-issued-code');
    assert.equal(exchange.body.code_verifier,verifier);
    assert.ok(fixture.replaced.length && !fixture.replaced.at(-1).includes('code='));
    assert.match(fixture.app.innerHTML,/<h1[^>]*>Email confirmed<\/h1>/i);
    assert.doesNotMatch(fixture.app.innerHTML,/approv/i);
    assert.ok(fixture.app.innerHTML.includes('href="/workspace"'));
    assert.deepEqual(fixture.redirects,[]);
    assert.equal(JSON.parse(fixture.storage.get('mb.session')).access_token,token.access_token);
  }

  const otherDevice=harness(null,false);
  otherDevice.location.pathname='/confirm-email/';
  otherDevice.location.search='?code=fixture-issued-on-another-device';
  await otherDevice.run('start()');
  assert.deepEqual(otherDevice.calls,[]);
  assert.match(otherDevice.app.innerHTML,/Confirmation link received/i);
  assert.doesNotMatch(otherDevice.app.innerHTML,/approv/i);
  assert.ok(!otherDevice.storage.has('mb.session'));
  const expired=harness(null,false);
  expired.location.pathname='/confirm-email/';
  expired.location.search='?error=access_denied&error_code=otp_expired&error_description=Email+link+has+expired';
  await expired.run('start()');
  assert.ok(!/<h1[^>]*>Email confirmed<\/h1>/i.test(expired.app.innerHTML));
  assert.doesNotMatch(expired.app.innerHTML,/approv/i);
  assert.match(expired.app.innerHTML,/href="\/resend\/?"/);
  assert.ok(!expired.storage.has('mb.session'));
  const forgot=harness(null,true);
  await forgot.submit('forgot');
  assert.equal(forgot.requests[0].url.searchParams.get('redirect_to'),forgot.location.origin+'/account-link/');
  const alias=harness(null,false);
  alias.run("config.siteOrigin="+JSON.stringify(productionOrigin));
  await alias.submit('resend');
  assert.equal(alias.requests[0].url.searchParams.get('redirect_to'),productionOrigin+'/confirm-email/',
    'A production deployment alias must send users to the canonical app');
  alias.location.pathname='/confirm-email/';
  alias.location.search='?code=invalid-code';
  await alias.run('start()');
  assert.match(alias.app.innerHTML,/Account link unavailable/i);
  assert.ok(!alias.storage.has('mb.session'));
  const legacy=harness(null,false);
  legacy.location.pathname='/sign-in/';
  legacy.location.hash='#error=access_denied&error_description=Your+account+is+waiting+for+access+approval.';
  await legacy.run('start()');
  assert.match(legacy.app.innerHTML,/Account link unavailable/i);
  assert.match(legacy.app.innerHTML,/href="\/resend\/?"/);
  assert.ok(!legacy.storage.has('mb.session'));
  assert.doesNotMatch(legacy.app.innerHTML,/approv/i);
  const fallback=harness(null,true);
  await fallback.submit('signup');
  fallback.location.pathname='/sign-in/';
  fallback.location.search='?code=fixture-issued-code';
  await fallback.run('start()');
  assert.match(fallback.app.innerHTML,/<h1[^>]*>Email confirmed<\/h1>/i);
  assert.deepEqual(fallback.redirects,[]);
  assert.equal(JSON.parse(fallback.storage.get('mb.session')).access_token,token.access_token);
  console.log('Self-service signup opens the customer workspace immediately or after email confirmation when enabled.');
  console.log('Signup, confirmation resend and password reset preserve form values and honor provider rate limits and in-flight requests.');
  console.log('Staff and customer sign-ins, cached sessions, deep links, expired links and recovery use the correct destinations.');
}
test().catch(error=>{console.error(error.message);process.exitCode=1;});

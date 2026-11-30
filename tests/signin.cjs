'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createHash, webcrypto } = require('node:crypto');
const token = {user:{id:'fixture',email:'test@example.invalid',email_confirmed_at:'2026-01-02T00:00:00Z'},access_token:'fixture-bearer',refresh_token:'fixture-refresh'};

function harness(role, customer, saved = null) {
  const app = {innerHTML:''};
  const storage = new Map(saved ? [['mb.session',JSON.stringify(saved)]] : []);
  const store = {getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)};
  const events = {}, redirects = [], calls = [], requests = [], replaced = [];
  const go = path => redirects.push(path);
  const location = {origin:'https://example.invalid',pathname:'/signup.html',search:'',hash:'',replace:go,assign:go};
  const context = vm.createContext({
    URLSearchParams, URL, Intl, Date, console, crypto:webcrypto, TextEncoder, btoa, location,
    history:{replaceState(_state,_title,url){ replaced.push(url); }}, navigator:{}, localStorage:store,sessionStorage:store,
    FormData:class { constructor(form) {return Object.entries(form.values);} },
    document:{querySelector:q=>q==='#app'?app:{},getElementById:()=>null,addEventListener:(event,fn)=>(events[event]||=[]).push(fn)},
    window:{MUSHAVO_CONFIG:{url:'https://fixture.invalid',key:'fixture'}},setTimeout,clearTimeout,
    fetch:async (url, opts) => {
      const parsed=new URL(url), path=parsed.pathname;
      calls.push(path);
      requests.push({url:parsed,body:opts.body ? JSON.parse(opts.body) : null});
      let payload, status=200;
      if (path==='/auth/v1/token') {
        if(requests.at(-1).body?.auth_code==='invalid-code'){
          status=400; payload={error_code:'flow_state_not_found',msg:'Authorization code could not be found'};
        } else if(parsed.searchParams.get('grant_type')==='pkce' && !role && !customer){
          status=403; payload={msg:'Your account is waiting for access approval.'};
        } else payload=token;
      } else if(['/auth/v1/signup','/auth/v1/resend','/auth/v1/recover'].includes(path)) payload={};
      else if (path==='/auth/v1/user') payload=token.user;
      else if (path==='/rest/v1/rpc/app_access') {
        assert.equal(opts.headers.Authorization,'Bearer '+token.access_token);
        payload={customer,staff_role:role};
      } else throw Error('Unexpected fixture request '+path);
      return {ok:status===200,status,text:async()=>JSON.stringify(payload)};
    }
  });
  const run=s=>vm.runInContext(s,context);
  for(const f of ['currency-data.js','currencies.js','public-content.js','app.js','public-ui.js','cashbook.js','exchange.js','staff.js','shared.js']) run(fs.readFileSync('dist/'+f,'utf8'));
  async function submit(type) {
    const error={hidden:true},button={disabled:false};
    const form={dataset:{form:type},values:{email:'test@example.invalid',password:'fixture-password',confirm:'fixture-password',currency:'KWD',selected_currencies:'KWD,EUR,JPY'},
      querySelector:q=>q==='.error'?error:button};
    for(const handler of events.submit) await handler({target:form,preventDefault(){}});
    return error;
  }
  return {location,storage,redirects,calls,requests,replaced,run,submit,app};
}
async function test() {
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

  const blocked=harness(null,false);
  blocked.location.pathname='/app.html';
  assert.match((await blocked.submit('login')).textContent,/waiting for access approval/);
  assert.ok(!blocked.storage.has('mb.session'));
  assert.deepEqual(blocked.redirects,[]);
  const stale=harness(null,false,token);
  stale.location.pathname='/workspace';
  await stale.run('start()');
  assert.deepEqual(stale.redirects,['/app.html?access=pending']);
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
    ['recovery','Super Admin',false,'/admin'],['recovery',null,false,'/app.html?access=pending']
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
    const fixture=harness(null,false);
    await fixture.submit(type);
    const request=fixture.requests.find(r=>r.url.pathname==='/auth/v1/'+type);
    assert.ok(request,'Expected Auth '+type+' request');
    assert.equal(request.url.searchParams.get('redirect_to'),fixture.location.origin+'/confirm-email/');
    if(type==='signup')assert.deepEqual(request.body.data.currencies,['KWD','EUR','JPY']);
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
    assert.match(fixture.app.innerHTML,/approv/i);
    assert.deepEqual(fixture.redirects,[]);
    assert.ok(!fixture.storage.has('mb.session'));
  }
  const approved=harness(null,true);
  await approved.submit('signup');
  approved.location.pathname='/confirm-email/';
  approved.location.search='?code=fixture-issued-code';
  await approved.run('start()');
  assert.match(approved.app.innerHTML,/<h1[^>]*>Email confirmed<\/h1>/i);
  assert.ok(approved.app.innerHTML.includes('href="/workspace"'));

  const otherDevice=harness(null,false);
  otherDevice.location.pathname='/confirm-email/';
  otherDevice.location.search='?code=fixture-issued-on-another-device';
  await otherDevice.run('start()');
  assert.deepEqual(otherDevice.calls,[]);
  assert.match(otherDevice.app.innerHTML,/Confirmation link received/i);
  assert.ok(!otherDevice.storage.has('mb.session'));
  const expired=harness(null,false);
  expired.location.pathname='/confirm-email/';
  expired.location.search='?error=access_denied&error_code=otp_expired&error_description=Email+link+has+expired';
  await expired.run('start()');
  assert.ok(!/<h1[^>]*>Email confirmed<\/h1>/i.test(expired.app.innerHTML));
  assert.match(expired.app.innerHTML,/href="\/resend\/?"/);
  assert.ok(!expired.storage.has('mb.session'));
  const forgot=harness(null,true);
  await forgot.submit('forgot');
  assert.equal(forgot.requests[0].url.searchParams.get('redirect_to'),forgot.location.origin+'/account-link/');
  const alias=harness(null,false);
  const productionOrigin='https://mushavo-budget1.pages.dev';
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
  const fallback=harness(null,false);
  await fallback.submit('signup');
  fallback.location.pathname='/sign-in/';
  fallback.location.search='?code=fixture-issued-code';
  await fallback.run('start()');
  assert.match(fallback.app.innerHTML,/<h1[^>]*>Email confirmed<\/h1>/i);
  assert.deepEqual(fallback.redirects,[]);
  assert.ok(!fallback.storage.has('mb.session'));
  console.log('Confirmation and resend callbacks preserve approval, show email status and handle expired or cross-device links.');
  console.log('Staff, customer and pending sign-ins, cached sessions, deep links and recovery use approved destinations.');
}
test().catch(error=>{console.error(error.message);process.exitCode=1;});

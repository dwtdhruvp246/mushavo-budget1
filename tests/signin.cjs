'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const token = {user:{id:'fixture',email:'test@example.invalid'},access_token:'fixture-bearer',refresh_token:'fixture-refresh'};

function harness(role, customer, saved = null) {
  const app = {innerHTML:''};
  const storage = new Map(saved ? [['mb.session',JSON.stringify(saved)]] : []);
  const store = {getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)};
  const events = {}, redirects = [], calls = [];
  const go = path => redirects.push(path);
  const location = {origin:'https://example.invalid',pathname:'/signup.html',search:'',hash:'',replace:go,assign:go};
  const context = vm.createContext({
    URLSearchParams, URL, Intl, Date, console, location, history:{replaceState(){}}, navigator:{}, localStorage:store,sessionStorage:store,
    FormData:class { constructor(form) {return Object.entries(form.values);} },
    document:{querySelector:q=>q==='#app'?app:{},getElementById:()=>null,addEventListener:(event,fn)=>(events[event]||=[]).push(fn)},
    window:{MUSHAVO_CONFIG:{url:'https://fixture.invalid',key:'fixture'}},setTimeout,clearTimeout,
    fetch:async (url, opts) => {
      const path=new URL(url).pathname; calls.push(path);
      let payload;
      if (path==='/auth/v1/token') payload=token;
      else if (path==='/auth/v1/user') payload=token.user;
      else if (path==='/rest/v1/rpc/app_access') {
        assert.equal(opts.headers.Authorization,'Bearer '+token.access_token);
        payload={customer,staff_role:role};
      } else throw Error('Unexpected fixture request '+path);
      return {ok:true,status:200,text:async()=>JSON.stringify(payload)};
    }
  });
  const run=s=>vm.runInContext(s,context);
  for(const f of ['currency-data.js','currencies.js','public-content.js','app.js','public-ui.js','cashbook.js','staff.js','shared.js']) run(fs.readFileSync('dist/'+f,'utf8'));
  async function submit(type) {
    const error={hidden:true},button={disabled:false};
    const form={dataset:{form:type},values:{email:'test@example.invalid',password:'fixture-password',confirm:'fixture-password'},
      querySelector:q=>q==='.error'?error:button};
    for(const handler of events.submit) await handler({target:form,preventDefault(){}});
    return error;
  }
  return {location,storage,redirects,calls,run,submit,app};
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
    assert.deepEqual(fixture.redirects,[expected]);
  }
  console.log('Staff, customer and pending sign-ins, cached sessions, deep links and recovery use approved destinations.');
}
test().catch(error=>{console.error(error.message);process.exitCode=1;});

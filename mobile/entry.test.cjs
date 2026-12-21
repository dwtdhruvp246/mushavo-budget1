'use strict';

// Exercise the production entry-point order and real account handlers without
// a browser, live API, saved account or Android device. The phone suite also
// exercises the rendered controls and navigation.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {test} = require('node:test');
const assert = require('node:assert/strict');
const asset = file => fs.readFileSync(path.join(__dirname,'www',file),'utf8');
const roles = ['Super Admin','Finance','Support'];

function fixture(role,customer=false) {
  const records=new Map();
  const sessionStorage={
    getItem:key=>records.get(key)??null, setItem:(key,v)=>records.set(key,v), removeItem:key=>records.delete(key)
  };
  const state={locked:!!role,reads:0};
  const user={id:'fixture',email:'operator@example.invalid'};
  const tokens=()=>({user,access_token:state.locked?'initial':'verified',refresh_token:'fixture-only'});
  const reply=(result,status=200)=>new Response(JSON.stringify(result),{status});
  async function fetch(url,options) {
    const endpoint=new URL(url).pathname;
    if(endpoint==='/rest/v1/rpc/android_release_notice' && options.method==='POST')return reply(null);
    if(endpoint==='/auth/v1/token')return reply(tokens());
    assert.equal(options.headers.Authorization,'Bearer '+tokens().access_token);
    if(endpoint==='/rest/v1/rpc/app_access')return reply({customer,staff_role:state.locked?null:role,staff_mfa_required:state.locked});
    if(endpoint==='/rest/v1/rpc/staff_navigation') {
      if(state.locked)return reply({message:'Verify sign-in',details:'staff_mfa_required'},403);
      state.reads++;
      const services=['enquiries','tickets','invoices'].map(key=>({key,count:0,buckets:[],recent:[]}));
      return reply({role,customer,overview:{now:'2026-12-01T00:00:00Z',services}});
    }
    if(endpoint==='/auth/v1/user')return reply({factors:[{id:'fake',status:'verified',factor_type:'totp'}]});
    if(endpoint==='/auth/v1/factors/fake/challenge')return reply({id:'challenge'});
    if(endpoint==='/auth/v1/factors/fake/verify') {
      const {code,challenge_id}=JSON.parse(options.body);
      if(challenge_id!=='challenge'||code!=='123456')return reply({message:'Invalid test code'},400);
      state.locked=false;
      return reply(tokens());
    }
    assert.fail(endpoint);
  }
  function screen(name) {
    const file=asset(name),location=new URL('https://localhost/'+name);
    const gate={isConnected:true,removeAttribute(){}};
    const app={querySelector:q=>q==='[data-staff-code-gate]'?gate:null};
    const document={
      body:{dataset:{}},forms:[],addEventListener(name,fn,capture){
        if(name==='click' && capture && String(fn).includes('button[data-phone-web]')) state.openPage=fn;
      },getElementById:()=>({}),
      // The update dialog is constructed at startup. These tests keep it
      // detached and exercise role entry only. The phone suite opens it.
      createElement(tag){
        assert.equal(tag,'dialog');
        return {setAttribute(){},addEventListener(){},remove(){},querySelector:()=>({addEventListener(){}})};
      },
      querySelector:q=>q==='#app'?app:q==='#dialog'?{open:false}:null
    };
    const context=vm.createContext({
      sessionStorage,document,URL,URLSearchParams,location,fetch,AbortController,navigator:{onLine:true,language:'en-ZA'},
      addEventListener(){},removeEventListener(){},setInterval(){},clearTimeout(){},
      history:{replaceState:(_a,_b,url)=>{location.href=new URL(url,location);}}
    });
    context.window=context;
    for(const [,script] of file.matchAll(/<script src="\/(.+?\.js)"><\/script>/g)) {
      vm.runInContext(asset(script),context,{filename:script});
    }
    return {app,gate,context};
  }
  const {context,app}=screen('index.html');
  assert.match(app.innerHTML,/id="mobile-login"/);
  assert.equal(context.document.body.dataset.surface,'auth');
  const login=()=>vm.runInContext("pageForms.get('login')",context)('login',{email:user.email,password:'fictional'},{
    elements:{password:{}},setAttribute(){},removeAttribute(){},querySelector:()=>({})
  });
  return {login,screen,state,context,app,session:()=>JSON.parse(sessionStorage.getItem('mb.session'))};
}

test('account forms stay in-app while subscription and sign-in handoffs use only approved website pages',async()=>{
  const {context,app,state,session}=fixture(null,true);
  for(const mode of ['signup','forgot','resend']) {
    assert.ok(app.innerHTML.includes('data-phone-account="'+mode+'"'),mode);
    assert.equal(typeof vm.runInContext("pageForms.get('phone-"+mode+"')",context),'function');
  }
  assert.doesNotMatch(app.innerHTML,/data-phone-web="signup"|Sign up on the website|href="\/(forgot-password|resend|create-account)/);
  const opened=[],messages=[];
  context.Capacitor={Plugins:{Browser:{open:async({url})=>opened.push(url)}}};
  context.notify=message=>messages.push(message);
  async function click(phoneWeb) {
    let prevented=false;
    const button={disabled:false,dataset:{phoneWeb}};
    await state.openPage({target:{closest:selector=>selector==='button[data-phone-web]'?button:null},preventDefault(){prevented=true;}});
    assert.ok(prevented);
    assert.equal(button.disabled,false);
  }
  await click('signup');
  await click('plans');
  await click('website');
  await click('https://example.invalid');
  context.navigator.onLine=false;
  await click('plans');
  assert.match(messages.at(-1),/Reconnect/);
  assert.deepEqual(opened,['https://mushavobudget.com/pricing/',
    'https://mushavobudget.com/sign-in/']);
  assert.equal(session(),null);
  context.navigator.onLine=true;
  context.Capacitor.Plugins.Browser.open=async()=>{throw Error('unavailable');};
  await click('plans');
  assert.match(messages.at(-1),/mushavobudget\.com\/pricing\//);
});

test('Android bundles the current dashboard styles, history and currency code from the website',()=>{
  for(const file of ['command-center.css','business-ledger.css','staff.css','staff-finance.css','cashbook.css','payment-history.css',
    'style.css','payment-history.js','currencies.js']) {
    assert.equal(asset(file),fs.readFileSync(path.join(__dirname,'../dist',file),'utf8'),file);
  }
});

test('Finance is confined to staff pages and the app keeps the current Cashbook and support controls',()=>{
  assert.match(asset('admin.html'),/src="\/staff-finance\.js"/);
  assert.match(asset('admin.html'),/href="\/staff-finance\.css"/);
  for(const file of ['app.html','index.html'])assert.doesNotMatch(asset(file),/staff-finance/);
  const original = fs.readFileSync(path.join(__dirname,'../dist/cashbook.js'),'utf8').replaceAll('localStorage','sessionStorage');
  const phone = asset('cashbook.js');
  assert.equal(phone.split('data-phone-web="plans"').length-1,2);
  assert.equal(phone.replaceAll(/<button type="button" data-phone-web="plans"[^>]*>View plans <span aria-hidden="true">↗<\/span><\/button>/g,
    `<a href="/workspace?workspace='+encodeURIComponent(data.w.id)+'&amp;tab=Subscription">View plans</a>`),original);
  assert.match(asset('shared.js'),/rpc\('cashbook_access'/);
  assert.match(asset('shared.js'),/rpc\('staff_ticket_reply'/);
  assert.match(asset('shared.js'),/!staff && current.status==='Closed'/);
});

test('Payment editing requires an active Personal bill in the signed-in owner’s workspace',async()=>{
  const {context,login}=fixture(null,true);
  await login();
  vm.runInContext(asset('payment-history.js'),context,{filename:'payment-history.js'});
  const bill={workspace_id:'home'};
  const owner={kind:'Personal',id:'home',owner_id:'fixture'};
  for(const [changes,row,allowed] of [
    [{},bill,true], [{owner_id:'other'},bill,false], [{kind:'Family'},bill,false],
    [{kind:'Business'},bill,false], [{suspended:true},bill,false],
    [{},{...bill,paused:true},false], [{},{...bill,plan_paused:true},false], [{},{workspace_id:'other'},false]
  ]) {
    context.workspaceFixture={...owner,...changes};
    vm.runInContext('data={w:workspaceFixture,role:"Owner"}',context);
    assert.equal(context.canEditPersonalBill(row),allowed);
  }
});

test('Shared Android entry admits customers and clears unassigned logins',async()=>{
  const admitted=fixture(null,true),denied=fixture(null,false);
  assert.equal((await admitted.login()).redirectTo,'/workspace');
  await assert.rejects(denied.login(),/unavailable/);
  assert.equal(denied.session(),null);
});

for(const role of roles)test('Android entry and MFA • '+role,async()=>{
  const f=fixture(role,role==='Super Admin');
  assert.equal((await f.login()).redirectTo,'/admin.html');
  const {context,gate,app}=f.screen('admin.html');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(context.document.body.dataset.surface,'staff');
  assert.match(gate.innerHTML,/data-staff-code/);
  assert.doesNotMatch(app.innerHTML,/staff-sections/);
  const alert={};
  const submit=code=>context.submitStaffAuthenticator({preventDefault(){},target:{
    elements:{factor:{value:'fake'},code:{value:code}},matches:()=>true,closest:()=>null,isConnected:true,
    hasAttribute:()=>false,querySelector:q=>q==='[role=alert]'?alert:{}
  }});
  await submit('000000');
  assert.match(alert.textContent,/Invalid test code/);
  assert.equal(f.state.reads,0);
  await submit('123456');
  assert.equal(f.state.reads,1);
  assert.equal(f.session().access_token,'verified');
  assert.equal(f.session().appAccess.staff_role,role);
  assert.match(app.innerHTML,/id="staff-sections"/);
  assert.match(app.innerHTML,/data-staff-bell/);
  const settings=()=>context.renderStaffPage('Settings',role,{rows:[],total:0});
  if(role==='Super Admin')assert.match(settings().body,/data-android-manage/);
  else assert.throws(settings,/does not have access/);
  for(const tab of ['Workspaces','Users','Finance','Support','Enquiries']) {
    const access=role==='Super Admin' || (role==='Finance' ? tab==='Finance' : ['Support','Enquiries'].includes(tab));
    const render=()=>context.renderStaffPage(tab,role,{rows:[],total:0},0,{query:'sample'});
    if(access)assert.match(render().body,new RegExp('data-staff-search="'+tab+'"'));
    else assert.throws(render,/does not have access/);
  }
  assert.equal(app.innerHTML.includes('tab=Payment+Methods'),role==='Super Admin');
  assert.equal(app.innerHTML.includes('tab=Enquiries'),role!=='Finance');
  assert.equal(app.innerHTML.includes('tab=Finance'),role!=='Support');
});

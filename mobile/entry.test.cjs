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
      body:{dataset:{}},forms:[],addEventListener(){},getElementById:()=>({}),
      querySelector:q=>q==='#app'?app:q==='#dialog'?{open:false}:null
    };
    const context=vm.createContext({
      sessionStorage,document,URL,URLSearchParams,location,fetch,navigator:{onLine:true,language:'en-ZA'},
      addEventListener(){},removeEventListener(){},history:{replaceState:(_a,_b,url)=>{location.href=new URL(url,location);}}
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
  return {login,screen,state,session:()=>JSON.parse(sessionStorage.getItem('mb.session'))};
}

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
  assert.equal(app.innerHTML.includes('tab=Payment+Methods'),role==='Super Admin');
  assert.equal(app.innerHTML.includes('tab=Enquiries'),role!=='Finance');
  assert.equal(app.innerHTML.includes('tab=Finance'),role!=='Support');
});

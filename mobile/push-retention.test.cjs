'use strict';
// Exercise the actual bundled push controller without a device, browser or live service.
const test=require('node:test'), assert=require('node:assert/strict');
const fs=require('node:fs'), vm=require('node:vm'), path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'www','push.js'),'utf8');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const device='10000000-0000-4000-8000-000000000001';
const testId='10000000-0000-4000-8000-000000000002';
const choices={enabled:true,bills:true,payments:false,subscription:false,grants:true,
  support:true,invitations:true,updates:false,admin:true,announcements:false};

function fixture(saved={},staff=false) {
  let binding,registration;
  const log=[], listeners={}, controls={}, form={elements:{},isConnected:true};
  const panel={
    open:false, setAttribute(){},addEventListener(){}, showModal(){this.open=true;},close(){this.open=false;},
    querySelector(name){if(name==='form')return form; if(name==='[data-phone-inbox]')return null;
      return controls[name]??={dataset:{}};},
    set innerHTML(html) {
      form.elements={};
      for(const item of html.matchAll(/role="switch" name="(\w+)"( checked)?/g)) {
        form.elements[item[1]]={checked:!!item[2]};
      }
    }
  };
  const phone={
    permission:'granted',
    async status({userId}) {return {asked:true,saved:saved[userId],device,permission:this.permission,
      enabled:binding===userId,bound:!!binding,lastTest:this.lastTest};},
    async enable({userId,interactive}) {
      log.push(interactive?'interactive':'silent');
      if(this.stall) await this.stall;
      binding=userId;
      return {device,token:'fixture'};
    },
    async disable({userId,forget}={}) {
      log.push('disable');binding=null;
      if(forget) delete saved[userId];
      return {device};
    },
    async remember({userId,prefs}){assert.equal(binding,userId);saved[userId]=structuredClone(prefs);},
    async takeTap(){return {};}, async addListener(k,fn){listeners[k]=fn;}
  };
  const window={Capacitor:{isNativePlatform:()=>true,Plugins:{MushavoPush:phone}},addEventListener(){}};
  const env={
    window,document:{body:{append(){}},createElement:()=>panel,querySelector(){return null;},
      addEventListener(k,fn){listeners[k]=fn;}},
    config:{key:'fake'},navigator:{onLine:true},sessionStorage:{getItem(){},removeItem(){}},
    leaving:false,staffDocument:staff,clearTimeout(){},setTimeout(){},AbortSignal,appVersion:()=>'1.3.15',
    mobileTransport:{async requireNativeBuild(){}},notify(){},setWorkspaceDrawer(){},backendUrl:x=>x,
    async rpc(name,args){
      if(name==='android_push_test'){log.push(args.p_send?'send':'read');return {id:testId,state:'waiting'};}
      log.push(args.p_action);
      if(args.p_action==='save')registration=structuredClone(args.p_prefs);
      return {registered:!!registration,prefs:registration};
    },
    async fetch(url,opts){log.push(JSON.parse(opts.body).p_action);registration=null;}
  };
  vm.runInNewContext(source,env);
  const push=window.androidPush;
  return {log,phone,push,env,form,panel,listeners,controls,
    async enter(id,mfa=false) {
      env.session={user:{id},access_token:'fixture',appAccess:{customer:!staff,staff_role:staff?'Finance':null,
        staff_mfa_required:mfa}};
      env.adminData={userId:id,role:'Finance'};env.data={userId:id,w:{}};
      push.ready();await tick();
    },
    async exit(){push.unlink('fixture');env.session=null;await push.settled();},
    async open(){listeners.click({target:{closest:()=>true}});await tick();},
    async submit(){await form.onsubmit({preventDefault(){}});await tick();}
  };
}
for(const staff of [false,true])test('Same account restores choices, opt-out and account isolation, staff='+staff,async()=>{
  const saved={}, f=fixture(saved,staff);
  await f.enter('first');await f.open();
  for(const [name,field] of Object.entries(f.form.elements))field.checked=choices[name];
  await f.submit();
  const original=saved.first;
  assert.equal(original.enabled,true);
  assert.equal(original.announcements,false);
  await f.exit();
  assert.deepEqual(f.log,['interactive','save','disable','remove']);
  await f.enter('second');
  assert.equal(f.log.length,4);
  await f.exit();await f.enter('first');
  assert.deepEqual(f.log.slice(-2),['silent','save']);
  assert.deepEqual(saved.first,original);
  await f.open();
  assert.equal(f.form.elements.enabled.checked,true);
  assert.equal(f.form.elements.updates.checked,false);
  f.form.elements.enabled.checked=false;
  await f.submit();
  assert.equal(saved.first,undefined);
  await f.exit();await f.enter('first');
  assert.equal(f.log.filter(x=>x==='save').length,2);
});
test('Restore waits for MFA, valid preferences, Android access and connectivity',async()=>{
  const saved={a:choices,b:{...choices,announcements:1}}, f=fixture(saved,true);
  await f.enter('a',true);
  assert.deepEqual(f.log,[]);
  f.phone.permission='denied';
  await f.enter('a');
  assert.deepEqual(f.log,[]);
  f.phone.permission='granted';f.env.navigator.onLine=false;
  f.push.resume();await tick();assert.deepEqual(f.log,[]);
  f.env.navigator.onLine=true;f.push.resume();f.push.resume();await tick();
  assert.deepEqual(f.log,['silent','save']);
  await f.exit();await f.enter('b');
  assert.deepEqual(f.log,['silent','save','disable','remove']);
});
test('Signing out while registration is pending suppresses a late save',async()=>{
  const f=fixture({a:choices});
  let release;
  f.phone.stall=new Promise(resolve=>{release=resolve;});
  await f.enter('a');await f.exit();release();await tick();
  assert.deepEqual(f.log,['silent','disable','remove']);
});
test('Only a matching native display confirms the test, without a second network request',async()=>{
  const f=fixture({a:choices});
  await f.enter('a');await f.open();
  f.controls['[data-push-test]'].onclick();await tick();
  f.phone.lastTest=device;f.listeners.pushTestShown();await tick();
  assert.equal(f.controls['[data-test-result]'].dataset.result,'waiting');
  f.phone.lastTest=testId;f.listeners.pushTestShown();await tick();
  assert.equal(f.controls['[data-test-result]'].dataset.result,'shown');
  assert.deepEqual(f.log,['silent','save','get','read','send']);
});

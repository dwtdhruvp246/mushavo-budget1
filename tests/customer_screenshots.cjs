'use strict';

// Exercise the Android bridge with only fictional sessions. Also run from the
// signed APK in android_release.cjs, independently of the checked-in copy.
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const dir=process.argv[2]||path.resolve('android-credentials/web');
const read=name=>fs.readFileSync(path.join(dir,name),'utf8');
const source=read('biometric.js');
const user='00000000-0000-4000-8000-000000000028';
const other='00000000-0000-4000-8000-000000000029';

async function test(){
  const events={},tasks=new Map(),calls=[];
  let serial=0,failures=0,sharing=false,pending,delayed=false,route=true,mail=false;
  const listen=(name,callback)=>{events[name]=callback;};
  const panel={open:false,setAttribute(){},addEventListener:listen,showModal(){this.open=true;},
    close(){this.open=false;events.close?.();},querySelector(){return {};}};
  const document={body:{dataset:{surface:'workspace'},append(){}},createElement:()=>panel,
    addEventListener:listen,querySelector:sel=>sel==='#mb-email[open]'&&mail?{}:null,hidden:false};
  const tick=()=>new Promise(ok=>setImmediate(ok));
  const native={
    access:async()=>{},status:async()=>({enabled:true,available:true}),
    screenshots:async options=>{
      calls.push({...options});
      if(!options.userId){sharing=false;return {};}
      if(failures>0){failures--;throw Error('Native window still resuming');}
      if(delayed)return new Promise(resolve=>{pending=resolve;});
      if(options.enabled!==undefined) sharing=options.enabled;
      return {enabled:sharing};
    }
  };
  const context={document,window:{Capacitor:{isNativePlatform:()=>true,Plugins:{MushavoBiometric:native}},addEventListener:listen},
    session:{user:{id:user},appAccess:{customer:true}},data:{userId:user,w:{kind:'Personal'}},
    staffDocument:false,leaving:false,isWorkspaceRoute:()=>route,settingsCard:(name,icon,body)=>name+body,
    savedSession:{start(){}},setTimeout(fn){tasks.set(++serial,fn);return serial;},clearTimeout:id=>tasks.delete(id)};
  async function retry(){
    const n=tasks.size;
    for(const [id,fn] of tasks){tasks.delete(id);fn();if(n===1)break;}
    await tick();
  }
  vm.runInNewContext(source,context,{filename:'biometric.js'});
  const lock=context.window.phoneLock;
  const checkClosed=async()=>{await lock.capture();assert.equal(sharing,false);assert.deepEqual(calls.at(-1),{});};
  const checkOpen=async id=>{
    await lock.capture();
    assert.equal(sharing,true,'An unlocked workspace must allow capture even after a previous opt-out');
    assert.deepEqual(calls.at(-1),{userId:id,enabled:true});
  };
  await checkClosed();
  await lock.enter();
  for(const kind of ['Personal','Family','Business']){
    context.data.w.kind=kind;
    sharing=false;
    await checkOpen(user);
  }
  assert.match(lock.link('settings'),/Biometric unlock/);
  assert.doesNotMatch(lock.link('settings'),/Allow screenshots|data-phone-capture|mb-capture|Privacy & Security/i);
  assert.doesNotMatch(source+read('biometric.css'),/Allow screenshots|data-phone-capture|mb-capture/i);
  await events.click({target:{closest:()=>true}});
  assert.ok(panel.open);
  await checkClosed();
  lock.back();await tick();
  assert.equal(sharing,true,'Return from the app lock dialogue');
  mail=true;await checkClosed();mail=false;
  for(const surface of ['auth','staff']){
    document.body.dataset.surface=surface;
    await checkClosed();
  }
  document.body.dataset.surface='workspace';
  context.staffDocument=true;await checkClosed();context.staffDocument=false;
  route=false;await checkClosed();route=true;
  context.session.appAccess.staff_mfa_required=true;await checkClosed();context.session.appAccess.staff_mfa_required=false;
  context.session.appAccess.customer=false;await checkClosed();context.session.appAccess.customer=true;
  context.session.user.id=other;await checkClosed();
  context.data.userId=other;await checkOpen(other);
  lock.pause();await checkClosed();
  failures=1;
  await lock.enter();await tick();
  assert.equal(sharing,false);
  await retry();
  assert.equal(sharing,true,'A temporary focus failure must recover');
  document.hidden=true;events.visibilitychange();await tick();assert.equal(sharing,false);
  document.hidden=false;events.visibilitychange();await tick();assert.equal(sharing,true);
  failures=10;
  await lock.capture();
  for(let i=0;i<6;i++)await retry();
  assert.equal(tasks.size,0,'Recovery is bounded');
  failures=0;
  events.focus();await tick();assert.equal(sharing,true);
  failures=1;await lock.capture();assert.equal(tasks.size,1);
  lock.pause();await retry();assert.equal(sharing,false);assert.equal(tasks.size,0);
  await lock.enter();await tick();assert.equal(sharing,true);
  delayed=true;
  const prior=lock.capture();
  context.leaving=true;
  lock.protect();
  pending({enabled:true});await prior;await tick();
  assert.equal(sharing,false,'Late requests cannot reopen sign-out');
  assert.equal(tasks.size,0);
  context.session=null;await checkClosed();
  if(process.argv[2]){
    const app=read('app.js');
    const marker=app.indexOf('void window.phoneLock?.capture?.()');
    assert.ok(marker>0 && marker<app.indexOf("params.get('manage')==='deletion'"),'Direct account links must also allow capture');
    assert.ok(read('runtime.js').includes('window.phoneLock?.protect?.()'));
    assert.ok(read('account-links.js').includes('window.phoneLock?.protect?.()'));
  }
  console.log('Android screenshot checks passed for all customer workspaces, previous opt-out, focus, resume, app lock, staff, sign-out and account changes.');
}
test().catch(error=>{console.error(error);process.exitCode=1;});

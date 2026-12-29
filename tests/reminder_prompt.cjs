'use strict';
// Exercise the actual client with a fictional server clock and no network.
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {test}=require('node:test'),assert=require('node:assert/strict');
const app=fs.readFileSync(path.join(process.argv[2]||path.resolve(__dirname,'../dist'),'app.js'),'utf8');
const start=app.indexOf('globalThis.reminderPrompt = (() => {');
assert.ok(start>0);
const prompt=app.slice(start,app.indexOf('function billReminderSetup(',start));
const settle=()=>new Promise(resolve=>setImmediate(resolve)),hour=3600000;

function fixture() {
  let now=Date.parse('2026-12-29T09:30:00Z'),panel;
  const events={},delays=new Map(),calls=[],timers=new Map(),urls=[],notices=[],views=[];
  const state={status:'disabled',active:true};
  const listeners=(name,fn)=>events[name]=fn;
  function button() {
    return {addEventListener(event,fn){this[event]=fn;},focus(){this.focused=true;}};
  }
  const dlg={open:false,contains:x=>panel===x,querySelector:()=>panel,close(){this.open=false;}};
  const ctx=vm.createContext({
    session:{user:{id:'owner'},appAccess:{customer:true},access_token:'fixture'},
    URLSearchParams,location:{search:''},isWorkspaceRoute:()=>true,tab:()=>new URLSearchParams(ctx.location.search).get('tab'),
    workspaceVisit:0,calendarVisit:0,loadGeneration:1,dlg,
    document:{addEventListener:listeners,querySelector:()=>!!state.busy},window:{addEventListener:listeners},
    setTimeout(fn,ms){timers.set(fn,now+ms);return fn;},clearTimeout(fn){timers.delete(fn);},
    history:{pushState(a,b,url){urls.push(url);ctx.location.search=url.split('/workspace')[1];}},
    workspaceLabel:w=>w.name,safe:x=>x.replaceAll('<','&lt;'),
    workspaceUrl:(tab,id)=>'/workspace?workspace='+id+'&tab='+tab,showWorkspaceSection(){views.push(ctx.tab());},
    notify:x=>notices.push(x),
    modal(title,html){
      assert.equal(dlg.open,false);
      const setup=button(),later=button(),error={hidden:true};
      panel={title,html,isConnected:true,setup,later,error,setAttribute(){},removeAttribute(){},
        querySelectorAll:()=>[setup,later],querySelector:selector=>({
          '[data-reminder-setup]':setup,'[data-reminder-later]':later,'[role="alert"]':error
        })[selector]};
      dlg.open=true;
    },
    async rpc(name,{p_workspace:id,p_later:save}){
      calls.push([name,ctx.session.user.id,id,save]);
      const key=ctx.session.user.id+'/'+id;
      if (state.wait)await state.wait;
      if (state.failure)throw Error('fixture failure');
      const allowed=state.active&&state.status!=='enabled';
      if(save && allowed && !(delays.get(key)>now))delays.set(key,now+72*hour);
      const delayed=allowed && delays.get(key)>now;
      return {show:allowed&&!delayed,status:state.status,server_time:new Date(now).toISOString(),
        remind_at:delayed?new Date(delays.get(key)).toISOString():null};
    }
  });
  vm.runInContext(prompt,ctx);
  const api=ctx.reminderPrompt;
  async function visit(id='home',kind='Personal',user='owner'){
    api.leave();
    ctx.session.user.id=user;
    ctx.location.search='?workspace='+id+'&tab=Dashboard';
    ctx.calendarVisit=++ctx.workspaceVisit;
    ctx.data={userId:user,generation:1,w:{id,kind,owner_id:kind==='Personal'?user:'other',name:'<household>'}};
    api.visit(ctx.data);
    await settle();
  }
  async function advance(ms) {
    now+=ms;
    for(const [fn,time] of [...timers]) if(time<=now){timers.delete(fn);fn();}
    await settle();
  }
  return {ctx,api,visit,advance,state,calls,events,delays,urls,views,notices,get panel(){return panel;}};
}

test('Wait for policy, then open the exact Settings dialog link without enabling or sending',async()=>{
  const f=fixture();
  await f.visit();
  assert.equal(f.calls.length,0);
  f.api.policyReady('other');
  f.api.policyReady('owner');
  await settle();
  assert.ok(f.ctx.dlg.open && f.panel.setup.focused);
  assert.match(f.panel.html,/Turn on email reminders/);
  assert.match(f.panel.html,/Remind me later/);
  f.panel.setup.click();
  assert.deepEqual(f.urls,['/workspace?workspace=home&tab=Settings&reminders=verify']);
  assert.deepEqual(f.views,['Settings']);
  assert.equal(f.ctx.dlg.open,false);
  assert.deepEqual(f.calls,[['reminder_prompt','owner','home',false]]);
});

test('Three days must elapse before a live check can offer setup again',async()=>{
  for (const enabled of [false,true]) {
    const f=fixture();
    f.api.policyReady('owner');
    await f.visit();
    const p=f.panel;
    await Promise.all([p.later.click(),p.later.click()]);
    assert.equal(f.calls.filter(c=>c[3]).length,1);
    assert.ok(!f.ctx.dlg.open);
    assert.match(f.notices[0],/3 days/);
    await f.advance(48*hour);
    await f.visit();
    assert.ok(!f.ctx.dlg.open);
    if(enabled) f.state.status='enabled';
    await f.advance(24*hour-1);
    assert.ok(!f.ctx.dlg.open);
    await f.advance(55);
    assert.equal(f.ctx.dlg.open,!enabled);
    assert.equal(f.calls.at(-1)[3],false);
  }
});

test('Delay belongs only to the current workspace and recipient, including a second Family member',async()=>{
  const f=fixture();
  f.api.policyReady('owner');
  await f.visit('family','Family');
  assert.match(f.panel.html,/assigned to you/);
  assert.doesNotMatch(f.panel.html,/<household>/);
  await f.panel.later.click();
  await f.visit();
  assert.ok(f.ctx.dlg.open);
  f.api.reset();
  await f.visit('family','Family','second');
  f.api.policyReady('second');await settle();
  assert.ok(f.ctx.dlg.open);
  f.panel.setup.click();
  assert.deepEqual(f.urls,['/workspace?workspace=family&tab=Settings&reminders=verify']);
  assert.deepEqual([...f.delays.keys()],['owner/family']);
});

test('Enabled, inactive, Business, locked, offline and failed checks show nothing',async()=>{
  for (const mode of ['enabled','paused','Business','busy','offline','locked','failure','staff']) {
    const f=fixture();
    if(mode==='enabled')f.state.status='enabled';
    if(mode==='paused')f.state.active=false;
    if(mode==='busy')f.state.busy=true;
    if(mode==='offline')f.ctx.navigator={onLine:false};
    if(mode==='locked')f.ctx.window.phoneLock={blocked:()=>true};
    if(mode==='staff')f.ctx.session.appAccess.staff_mfa_required=true;
    if(mode==='failure')f.state.failure=true;
    f.api.policyReady('owner');
    await f.visit('home',mode==='Business'?'Business':'Personal');
    assert.equal(f.ctx.dlg.open,false,mode);
    if(!['enabled','paused','failure'].includes(mode))assert.equal(f.calls.length,0,mode);
    assert.equal(f.delays.size,0);
  }
});

test('An old read cannot take over a new screen or another user’s session',async()=>{
  for (const change of [f=>f.ctx.workspaceVisit++,f=>f.ctx.session.user.id='other',f=>f.ctx.document.hidden=true,
      f=>f.ctx.location.search='?workspace=other&tab=Dashboard',f=>f.state.busy=true]) {
    const f=fixture();let release;
    f.state.wait=new Promise(resolve=>release=resolve);
    f.api.policyReady('owner');await f.visit();
    assert.equal(f.calls.length,1);
    change(f);release();await settle();
    assert.equal(f.ctx.dlg.open,false);
  }
});

test('Failed delay stays actionable, pending verification resumes, another device can enable',async()=>{
  const f=fixture();
  f.api.policyReady('owner');f.state.status='pending';await f.visit();
  assert.match(f.panel.html,/Finish verification/);
  f.state.failure=true;
  await f.panel.later.click();
  assert.ok(f.ctx.dlg.open && !f.panel.error.hidden && !f.panel.later.disabled);
  assert.equal(f.notices.length,0);
  f.state.failure=false;f.state.status='enabled';
  f.events.visibilitychange();await settle();
  assert.equal(f.ctx.dlg.open,false);
  assert.equal(f.delays.size,0);
});

test('Closing the prompt leaves consent unchanged and does not repeat within the session',async()=>{
  const f=fixture();f.state.status='expired';f.api.policyReady('owner');
  await f.visit();assert.ok(f.ctx.dlg.open);f.ctx.dlg.close();
  await f.visit();assert.ok(!f.ctx.dlg.open);
  assert.equal(f.delays.size,0);
  assert.equal(f.calls.length,1);
});

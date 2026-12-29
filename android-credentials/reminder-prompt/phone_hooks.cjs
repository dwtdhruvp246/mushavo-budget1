'use strict';

// Isolate the Android-only navigation and review callbacks. The shared
// reminder tests exercise the prompt itself against the same overlaid assets.
const assert = require('node:assert/strict');
const {test} = require('node:test');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const read = file => fs.readFileSync(path.join(process.argv[2], file + '.js'), 'utf8');
function part(text, first, last) {
  const start = text.indexOf(first), end = text.indexOf(last, start + 1);
  assert.ok(start >= 0 && end > start, first);
  return text.slice(start, end);
}
const app = read('app');
const route = part(read('workspace-frame'), 'const workspaceUrl =', 'function workspaceAccessLabel(') +
  part(app, 'function reminderSettingsUrl(', 'function billReminderSetup(') +
  part(app, 'async function showWorkspaceSection(', '// Called on first entry and after writes;');

function fixture() {
  const events = [];
  const ctx = vm.createContext({
    session:{user:{id:'fixture'},appAccess:{customer:true}},
    data:{userId:'fixture',w:{id:'home',kind:'Personal'},generation:1},
    workspaceVisit:0, loadGeneration:1, currency:'USD', URLSearchParams, AbortSignal,
    location:{search:'?workspace=home&tab=Dashboard'},
    history:{replaceState(_state,_title,url){ctx.location.search=url.slice(url.indexOf('?'));}},
    tab:()=>new URLSearchParams(ctx.location.search).get('tab'),
    document:{querySelector:()=>null}, sessionStorage:{setItem(){}},
    freshWorkspace:()=>true, workspaceSections:()=>['Dashboard','Settings'],
    workspaceCurrencies:()=>['USD'], myBudgetingCurrencies:()=>['USD'],
    workspaceResources:()=>[],workspaceFeature:()=>null,
    drawWorkspace(){},recordWorkspaceVisit(){},checkWorkspaceBadge(){},
    ensureWorkspaceFeature:async name=>events.push(name),
    budgetPlanner:{open:async name=>events.push(name)},
    redirectSessionError:e=>{throw e;}, clearTimeout,
    reminderPrompt:{
      visit:scope=>events.push('visit '+scope.w.id),leave:()=>events.push('leave'),
      reset:()=>events.push('reset'),policyReady:id=>events.push('ready '+id)
    }
  });
  ctx.window = ctx;
  vm.runInContext(route, ctx);
  vm.runInContext(read('phone-policy'), ctx);
  return {ctx,events};
}

test('Dashboard navigation alone visits the prompt and the Settings link opens email verification',async()=>{
  const {ctx,events} = fixture();
  await ctx.showWorkspaceSection();
  assert.deepEqual(events,['leave','visit home']);
  await ctx.showWorkspaceSection({passiveRefresh:true});
  assert.deepEqual(events,['leave','visit home']);
  const target = ctx.reminderSettingsUrl(ctx.data.w.id);
  assert.equal(target,'/workspace?workspace=home&tab=Settings&reminders=verify');
  ctx.location.search = target.slice(target.indexOf('?'));
  await ctx.showWorkspaceSection();
  assert.deepEqual(events.slice(2),['leave','budget-planner','reminders']);
  assert.equal(ctx.location.search,'?workspace=home&tab=Settings');
  await ctx.showWorkspaceSection({passiveRefresh:true});
  assert.deepEqual(events.slice(2),['leave','budget-planner','reminders']);
});

test('Unlock retries a Dashboard check that was blocked while returning to the app',async()=>{
  const {ctx} = fixture();
  const listeners={},read=[];
  ctx.document.addEventListener=(name,f)=>listeners[name]=f;
  ctx.session.access_token='fake';
  ctx.data.w.owner_id=ctx.session.user.id;
  ctx.isWorkspaceRoute=()=>true;
  ctx.dlg={open:false};
  ctx.phoneLock={blocked:()=>ctx.locked};
  ctx.locked=true;
  ctx.rpc=async(name,args)=>{
    read.push([name,args.p_workspace,args.p_later]);
    return {show:false,status:'enabled'};
  };
  ctx.drawWorkspace=()=>{ctx.calendarVisit=ctx.workspaceVisit;};
  vm.runInContext(part(app,'globalThis.reminderPrompt = (() => {','function reminderSettingsUrl('),ctx);
  ctx.reminderPrompt.policyReady('fixture');
  await ctx.showWorkspaceSection();
  listeners.visibilitychange();
  assert.deepEqual(read,[]);
  ctx.locked=false;
  listeners['phone-access-ready']();
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(read,[['reminder_prompt','home',false]]);
  ctx.reminderPrompt.leave();
  listeners['phone-access-ready']();
  assert.equal(read.length,1);
});

test('A passive refresh keeps a running delay without asking early or switching accounts',async()=>{
  for (const other of [false,true]) {
    const {ctx} = fixture();
    let count=0,wake;
    ctx.document.addEventListener=()=>{};
    ctx.session.access_token='fake';
    ctx.data.w.owner_id=ctx.session.user.id;
    ctx.isWorkspaceRoute=()=>true;
    ctx.dlg={open:false};
    ctx.setTimeout=(fn,ms)=>{
      assert.ok(ms>=72*3600000);
      wake=fn;
      return 1;
    };
    ctx.rpc=async()=>{
      count++;
      return {show:false,status:'disabled',server_time:'2026-12-28T09:00:00Z',remind_at:'2026-12-31T09:00:00Z'};
    };
    ctx.drawWorkspace=()=>{ctx.calendarVisit=ctx.workspaceVisit;};
    vm.runInContext(part(app,'globalThis.reminderPrompt = (() => {','function reminderSettingsUrl('),ctx);
    ctx.reminderPrompt.policyReady('fixture');
    await ctx.showWorkspaceSection();
    await new Promise(resolve=>setImmediate(resolve));
    ctx.data={...ctx.data,generation:++ctx.loadGeneration};
    if(other)ctx.data.userId=ctx.session.user.id='another';
    await ctx.showWorkspaceSection({passiveRefresh:true});
    assert.equal(count,1);
    wake();
    assert.equal(count,other?1:2);
  }
});

test('Only the active account gets the accepted policy result and clearing it resets prompt state',async()=>{
  for (const switched of [false,true]) {
    const {ctx,events} = fixture();
    ctx.rpc = async name=>{
      assert.equal(name,'policy_acceptance_status');
      if (switched) ctx.session.user.id='different';
      return {user_id:'fixture',terms_version:'2026-12-24.1',privacy_version:'2026-12-26.1',
        accepted_at:'2026-12-28T09:00:00Z'};
    };
    ctx.phonePolicy.mount({});
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(events,switched?['reset']:['reset','ready fixture']);
    ctx.phonePolicy.clear();
    assert.equal(events.at(-1),'reset');
  }
});

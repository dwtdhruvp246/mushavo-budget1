'use strict';
// Isolated Android overlay regressions. No native signing, web requests or timers.
const assert=require('node:assert/strict'),{test}=require('node:test');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const dir=process.argv[2]||'out/assets/public';
const source=file=>fs.readFileSync(path.join(dir,file),'utf8');
function part(script,from,to){
  const i=script.indexOf(from),j=script.indexOf(to,i+1);
  assert.ok(i>=0&&j>i,from+' to '+to);
  return script.slice(i,j);
}
const app=source('app.js');
const setup=part(app,'let workspaceVisit = 0;', 'function wantedWorkspaceId(')+
  (app.includes('function workspaceSelectionKey(') ? part(app,'function workspaceSelectionKey(', 'function freshWorkspace(') : '')+
  part(app,'async function showWorkspaceSection(', '// Called on first entry and after writes;');
const settle=()=>new Promise(resolve=>setImmediate(resolve));
function scenario(kind='Personal'){
  const listeners={},visits=[],notifications=[];
  const on=(key,func)=>(listeners[key]??=[]).push(func);
  const action=(key,data)=>{for(const fn of listeners[key]||[])fn({type:key,isTrusted:true,button:0,isPrimary:true,...data})};
  let elapsed=0;
  const w={id:'space',kind,owner_id:'customer',currency:'USD',name:'Initial'};
  const date=()=>Date.parse('2026-12-26T11:00:00Z')+elapsed;
  const ctx=vm.createContext({
    Date:{now:date,parse:Date.parse},URLSearchParams,AbortSignal,loadGeneration:1,
    document:{hidden:false,querySelector:()=>null,addEventListener:on},phoneLock:{blocked:()=>ctx.locked},
    navigator:{onLine:true},addEventListener:on,scrollTo(){},scrollX:0,scrollY:0,
    session:{user:{id:'customer'},access_token:'fixture',appAccess:{customer:true}},
    data:{checkedAt:date(),generation:1,w,role:'Owner',pending:new Map(),userId:'customer',spaces:[w]},
    location:{pathname:'/workspace',search:'?workspace=space&tab=Dashboard',href:'https://localhost/workspace?workspace=space&tab=Dashboard'},
    sessionStorage:{setItem(){}},loc:()=>ctx.location.pathname,tab:()=> 'Dashboard',
    openingWorkspace:null,workspaceDay:'2026-12-26',today:()=>ctx.workspaceDay,
    calendarVisit:0,drawWorkspace:()=>vm.runInContext('calendarVisit=workspaceVisit',ctx),
    freshWorkspace:()=>true,workspaceSections:()=>['Dashboard'],workspaceResources:()=>[],
    workspaceFeature:()=>null,ensureWorkspaceFeature:()=>{},checkWorkspaceBadge:()=>{},
    workspaceCurrencies:()=>['USD'],myBudgetingCurrencies:()=>['USD'],currency:'USD',
    redirectSessionError:e=>{throw e},unsavedWork:{hasPending:()=>false},
    safe:String,notify:text=>notifications.push(text),clearTimeout(){},setTimeout(){throw Error('unexpected timer')},
    checkAccess:async()=>({customer:true}),q:x=>x,api:async()=>[{...w,name:'Plan changed'}],
    async rpc(name,args){
      if(name==='record_workspace_visit'){visits.push([elapsed,Object.keys(args).join(),args.p_workspace]);return}
      if(name==='policy_acceptance_status')return ctx.record;
      if(name==='accept_policies'){
        assert.equal(args.p_privacy,'2026-12-26.1');
        assert.equal(args.p_terms,'2026-12-24.1');
        ctx.atSave?.();
        return {...ctx.record,accepted_at:'2026-12-26T11:01:01Z',...ctx.reply};
      }
      throw Error('unexpected endpoint '+name);
    }
  });
  ctx.window=ctx;
  vm.runInContext(setup,ctx);
  vm.runInContext(source('live-workspace.js'),ctx);
  return {ctx,action,visits,notifications,at:x=>elapsed=x};
}
test('System refresh updates a changed plan, with no idle activity and no broken next input',async()=>{
  const s=scenario();
  await s.ctx.showWorkspaceSection();
  s.at(360000);
  await s.ctx.liveWorkspace.check();
  assert.equal(s.ctx.data.w.name,'Plan changed');
  assert.deepEqual(s.visits,[[0,'p_workspace','space']]);
  s.action('pointerdown');
  assert.deepEqual(s.visits,[[0,'p_workspace','space'],[360000,'p_workspace','space']]);
});
for(const kind of ['Personal','Family','Business'])test(kind+' only reports after return from Android lock',async()=>{
  const s=scenario(kind);
  await s.ctx.showWorkspaceSection();
  s.at(120000);
  s.ctx.liveWorkspace.pause();
  s.ctx.locked=true;
  s.action('visibilitychange');
  s.action('phone-access-ready',{isTrusted:false});
  s.ctx.locked=false;
  s.ctx.document.hidden=true;
  s.action('phone-access-ready',{isTrusted:false});
  s.ctx.document.hidden=false;
  assert.equal(s.visits.length,1);
  s.action('phone-access-ready',{isTrusted:false});
  s.action('pointerdown');
  assert.deepEqual(s.visits,[[0,'p_workspace','space'],[120000,'p_workspace','space']]);
});
test('Incorrect workspace, changed customer, revoked customer and MFA challenge suppress native unlock reports',async()=>{
  for(const mutate of [
    c=>c.session.user.id='another',c=>c.session.appAccess.customer=false,c=>c.session.appAccess.staff_mfa_required=true,
    c=>c.location.search='?workspace=other',c=>c.session=null,c=>c.loadGeneration++,
  ]){
    const s=scenario();
    await s.ctx.showWorkspaceSection();
    s.at(120000);mutate(s.ctx);
    s.action('phone-access-ready',{isTrusted:false});
    s.action('pointerdown');
    assert.equal(s.visits.length,1);
  }
});
test('Android phone policy records first eligible activity only on explicit valid review',async()=>{
  for(const mode of ['accepted','stale','hidden','locked','switched','existing']){
    const s=scenario(),c=s.ctx;
    const box={checked:true},confirm={focus(){}},error={focus(){}};
    const panel={setAttribute(){},removeAttribute(){},remove(){},close(){this.open=false},showModal(){this.open=true},
      querySelector:q=>({'input':box,'[data-policy-accept]':confirm,'[role=alert]':error,'[data-signout]':{},h2:{focus(){}}})[q]||null};
    c.document.createElement=()=>panel;
    c.document.body={append(){}};
    c.record={user_id:'customer',terms_version:'2026-12-24.1',privacy_version:'2026-12-26.1',
      accepted_at:mode==='existing'?'2026-12-26T10:00:00Z':null};
    c.atSave=()=>{
      if(mode==='switched')c.session.user.id='another';
      if(mode==='hidden')c.document.hidden=true;
      if(mode==='locked')c.locked=true;
      if(mode==='stale')c.reply={privacy_version:'2026-12-24.1'};
    };
    vm.runInContext(source('phone-policy.js'),c);
    await c.showWorkspaceSection();s.at(2000);
    c.phonePolicy.mount({});await settle();
    if(mode!=='existing'){
      assert.ok(panel.open);
      assert.match(panel.innerHTML,/active days for 30 calendar days/);
      box.onchange();await confirm.onclick();
    }
    assert.equal(s.visits.length,mode==='accepted'?2:1,mode);
    if(mode==='accepted'){
      c.workspacePolicyAccepted('customer');
      assert.equal(s.visits.length,2);
      assert.deepEqual(s.notifications,['Agreement recorded.']);
    }
  }
});

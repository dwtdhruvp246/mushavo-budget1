// Exercise the shipped workspace navigation and event handlers with a fictional
// clock, session and transport. No credentials, network or real waits.
const assert=require('node:assert/strict');
const {test}=require('node:test');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const android=process.argv[3]==='--android';
const read=name=>fs.readFileSync(path.join(process.argv[2]||path.join(__dirname,'../dist'),name),'utf8');
const source=read('app.js');
function portion(start,end) {
  const i=source.indexOf(start),j=source.indexOf(end,i);
  assert.ok(i>=0&&j>i,start);
  return source.slice(i,j);
}
const code=portion('let workspaceVisit = 0;', 'function wantedWorkspaceId(')+
  (source.includes('function workspaceSelectionKey(') ? portion('function workspaceSelectionKey(', 'function freshWorkspace(') : '')+
  portion('async function showWorkspaceSection(', '// Called on first entry and after writes;')+
  portion('function refreshWorkspaceDay()', 'function drawWorkspace()');
const settle=()=>new Promise(resolve=>setImmediate(resolve));

function fixture() {
  const events={},calls=[],signals=[];
  let time=0;
  function listen(type,listener) { (events[type]??=[]).push(listener); }
  const ctx=vm.createContext({
    Date:{now:()=>Date.parse('2026-12-26T09:00:00Z')+time},URLSearchParams,loadGeneration:1,
    AbortSignal:{timeout(ms) {
      const controller=new AbortController();
      signals.push({ms,controller});
      return controller.signal;
    }},
    session:{user:{id:'first'},access_token:'fixture',appAccess:{customer:true}},
    data:{userId:'first',role:'Owner',w:{id:'personal',kind:'Personal',owner_id:'first'},generation:1},
    document:{hidden:false,querySelector:()=>null,addEventListener:listen},navigator:{onLine:true},
    window:{addEventListener:listen,phoneLock:{blocked:()=>ctx.locked},
      setInterval(fn,ms){assert.equal(ms,30000);listen('calendar',fn);}},
    calendarVisit:0,workspaceDay:'2026-12-26',today:()=>ctx.workspaceDay,
    location:{search:'',pathname:'/workspace'},loc:()=>ctx.location.pathname,
    tab:()=>new URLSearchParams(ctx.location.search).get('tab'),freshWorkspace:()=>true,
    workspaceSections:()=>[ctx.tab()],workspaceFeature:()=>null,workspaceResources:()=>[],
    writeWorkspaceScreen:()=>{ctx.calendarVisit=null;},workspaceLoading:()=>'',workspaceCurrencies:()=>['USD'],
    myBudgetingCurrencies:()=>['USD'],currency:'USD',localStorage:{setItem(){}},history:{replaceState(){}},
    drawWorkspace:()=>vm.runInContext('calendarVisit=workspaceVisit',ctx),
    showUnavailableWorkspaceLink:()=>{ctx.denied=true;},checkPageInvitations:()=>{},
    redirectSessionError:error=>{throw error;},dlg:{open:false},
    async rpc(name,params,opts) {
      if(name==='member_role')return ctx.role;
      calls.push({time,name,user:ctx.session.user.id,params:{...params},signal:opts?.signal});
      if(ctx.fail)throw Error('Fictional service failure');
      if(ctx.hang)await new Promise((_,reject)=>opts?.signal?.addEventListener('abort',()=>reject(Error('Timeout'))));
    }
  });
  if(android){
    ctx.checkWorkspaceBadge=()=>{};
    ctx.sessionStorage={setItem(){}};
  }
  vm.runInContext(code,ctx);
  function fire(type,props={}) {
    for(const fn of events[type]||[]) fn({type,isTrusted:true,button:0,isPrimary:true,...props});
  }
  return {ctx,signals,calls,fire,at:ms=>time=ms,times:()=>calls.map(c=>c.time),
    hide(hidden){ctx.document.hidden=hidden;fire('visibilitychange');},
    render(tab='Dashboard') {
      ctx.location.search='?tab='+tab+'&workspace='+ctx.data.w.id;
      return ctx.showWorkspaceSection();
    }};
}

test('One visible visit per minute per user and workspace, even with multiple tabs in the app',async()=>{
  const x=fixture();
  await x.render();
  x.at(59999);await x.render('Settings');
  assert.deepEqual(x.times(),[0]);
  x.at(60000);await x.render();
  x.ctx.data.w={id:'family',kind:'Family',owner_id:'first'};await x.render();
  x.ctx.data.role='Viewer';x.ctx.session.user.id=x.ctx.data.userId='second';await x.render();
  x.ctx.data.w={id:'business',kind:'Business',owner_id:'first'};await x.render('Overview');
  assert.deepEqual(x.calls.map(c=>[c.user,c.params]),[
    ['first',{p_workspace:'personal'}],['first',{p_workspace:'personal'}],
    ['first',{p_workspace:'family'}],['second',{p_workspace:'family'}],['second',{p_workspace:'business'}]
  ]);
  assert.ok(x.calls.every(c=>c.name==='record_workspace_visit'));
});

test('Trusted activity on a long-open screen updates usage without sending input or counting idle time',async()=>{
  const x=fixture();
  await x.render();
  x.at(60000);
  for(const type of ['calendar','focus','close','pointermove','focusin','online'])x.fire(type);
  x.fire('pointerdown',{isTrusted:false});
  x.fire('keydown',{repeat:true});
  x.fire('keydown',{key:'Shift'});
  x.ctx.drawWorkspace();
  assert.deepEqual(x.times(),[0]);
  x.fire('pointerdown');x.fire('keydown',{key:'Enter'});
  x.at(120000);x.fire('keydown',{key:'a'});
  x.at(180000);x.fire('wheel',{deltaY:40});
  x.at(2700000);x.fire('calendar');
  assert.deepEqual(x.times(),[0,60000,120000,180000]);
  assert.ok(x.calls.every(c=>JSON.stringify(c.params)==='{"p_workspace":"personal"}'));
});

test('Hidden opens and interaction are ignored until a genuine return to a settled workspace',async()=>{
  const x=fixture();
  x.hide(true);await x.render();
  x.at(90000);x.fire('pointerdown');x.fire('calendar');
  assert.deepEqual(x.times(),[]);
  x.hide(false);x.fire('focus');x.hide(true);x.hide(false);
  assert.deepEqual(x.times(),[90000]);
  x.hide(true);x.at(2700000);x.hide(false);
  assert.deepEqual(x.times(),[90000,2700000]);
});

test('No visits on locked, signed-out, switched, loading, stale or inaccessible views',async()=>{
  for(const change of [
    c=>c.locked=true,c=>c.session=null,c=>c.session.user.id='other',c=>c.session.appAccess.customer=false,
    c=>c.location.pathname='/admin',c=>c.location.search='?workspace=wrong',c=>c.calendarVisit=null,
    c=>c.loadGeneration++,c=>c.data=null
  ]) {
    const x=fixture();
    await x.render();x.at(91000);change(x.ctx);
    x.fire('pointerdown');x.hide(true);x.hide(false);
    assert.deepEqual(x.times(),[0],String(change));
  }
  const x=fixture();
  await x.render();x.at(92000);x.ctx.data.w={id:'family',kind:'Family',owner_id:'first'};
  await x.render('Settings');assert.ok(x.ctx.denied);
  x.fire('pointerdown');x.hide(true);x.hide(false);
  assert.deepEqual(x.times(),[0]);
});

test('A locked initial render is skipped',async()=>{
  const x=fixture();
  x.ctx.locked=true;
  await x.render();
  assert.deepEqual(x.times(),[]);
});

test('Failure retries follow foreground activity with bounded backoff and reset after success',async()=>{
  const x=fixture();
  x.ctx.fail=true;await x.render();await settle();
  for(const ms of [1000,14999,15000,44999,45000,104999,105000]){
    x.at(ms);x.fire('pointerdown');await settle();
  }
  assert.deepEqual(x.times(),[0,15000,45000,105000]);
  x.ctx.fail=false;x.at(165000);x.fire('keydown',{key:'Enter'});await settle();
  x.at(224999);x.fire('pointerdown');x.at(225000);x.fire('pointerdown');
  assert.deepEqual(x.times(),[0,15000,45000,105000,165000,225000]);
});

test('A stuck report has a short timeout and does not hold up the workspace',async()=>{
  const x=fixture();
  x.ctx.hang=true;await x.render();
  assert.ok(x.signals[0]?.ms>0&&x.signals[0].ms<=15000);
  assert.equal(x.calls[0].signal,x.signals[0].controller.signal);
  x.at(x.signals[0].ms);x.signals[0].controller.abort();await settle();
  x.ctx.hang=false;x.at(31000);x.fire('pointerdown');
  assert.deepEqual(x.times(),[0,31000]);
});

test('Reconnection retries recent offline activity once, never replays old activity as new',async()=>{
  for(const delay of [5000,600000]){
    const x=fixture();
    x.ctx.navigator.onLine=false;await x.render();
    assert.deepEqual(x.times(),[]);
    x.at(delay);x.ctx.navigator.onLine=true;x.fire('online');x.fire('online');
    assert.deepEqual(x.times(),delay===5000?[5000]:[]);
  }
});

test('First interaction after midnight in Zimbabwe starts a new active day inside the usual throttle',async()=>{
  const x=fixture();
  const midnight=13*60*60*1000;
  x.at(midnight-8000);await x.render();
  x.at(midnight);x.fire('keydown',{key:'Tab'});
  x.at(midnight+4000);x.fire('keydown',{key:'Enter'});
  assert.deepEqual(x.times(),[midnight-8000,midnight]);
});

if(android) test('Android resume waits for unlock, access checks and a visible workspace',async()=>{
  const x=fixture();
  x.ctx.locked=true;await x.render();
  const resume=()=>x.fire('phone-access-ready',{isTrusted:false});
  resume();assert.deepEqual(x.times(),[]);
  x.ctx.locked=false;x.hide(true);resume();assert.deepEqual(x.times(),[]);
  x.ctx.document.hidden=false;
  x.ctx.session.appAccess.staff_mfa_required=true;resume();assert.deepEqual(x.times(),[]);
  x.ctx.session.appAccess.staff_mfa_required=false;
  resume();resume();x.fire('pointerdown');
  assert.deepEqual(x.times(),[0]);
  x.at(61000);x.ctx.session.user.id='other';resume();assert.deepEqual(x.times(),[0]);
});

if(android) test('Android background refresh does not count as use',async()=>{
  const x=fixture();await x.render();
  x.at(61000);await x.ctx.showWorkspaceSection({passiveRefresh:true});
  assert.deepEqual(x.times(),[0]);
  x.fire('pointerdown');assert.deepEqual(x.times(),[0,61000]);
  const live=read('live-workspace.js');
  const refreshes=live.match(/(?:showWorkspaceSection|workspace)\s*\([^)]*\)/g)||[];
  assert.ok(refreshes.length>=2 && refreshes.every(call=>/passiveRefresh:\s*true/.test(call)),
    'Every automatic workspace refresh must identify itself');
});

// Exercise the shipped review, including account and document checks.
// A pre-existing receipt or a mere status check must not duplicate the visit.
test('Only successful acknowledgement on a visible workspace records the newly eligible day',async()=>{
  const review=read(android?'phone-policy.js':'policy-review.js');
  const {terms,privacy}=require('../dist/policy-content.js').versions;
  for(const scenario of ['accept','already','stale','wrong-account','hidden','sign-out','locked','moved']){
    const x=fixture(),c=x.ctx;
    await x.render();
    const click={},box={checked:true},button={hasAttribute:key=>key==='data-policy-accept'};
    const confirm={disabled:true,focus(){}};
    const dialog={
      setAttribute(){},removeAttribute(){},remove(){},replaceChildren(){},showModal(){this.open=true;},close(){this.open=false;},
      addEventListener(name,fn){click[name]=fn;},querySelectorAll:()=>[],
      querySelector:selector=>({'[data-policy-check]':box,'[data-policy-accept]':android?confirm:button,input:box,'[data-signout]':{},
        '[role=alert]':{},h2:{focus(){}}})[selector]||null
    };
    c.safe=String;c.clearTimeout=()=>{};c.notify=()=>{};c.Date.parse=Date.parse;
    c.localStorage.getItem=()=>JSON.stringify(c.session);
    c.document.createElement=()=>dialog;c.document.body={append(){}};
    c.document.querySelector=s=>s.startsWith('meta')?{content:terms+' '+privacy}:null;
    const stamp='2026-12-26T09:00:05Z';
    const initial={user_id:'first',terms_version:terms,privacy_version:privacy,accepted_at:scenario==='already'?stamp:null};
    const workspaceRpc=c.rpc;
    let submitted;
    c.rpc=async(name,args,opts)=>{
      if(name==='policy_acceptance_status')return initial;
      if(name!=='accept_policies')return workspaceRpc(name,args,opts);
      submitted={...args};
      if(scenario==='sign-out')c.session=null;
      if(scenario==='locked')c.locked=true;
      if(scenario==='moved')c.location.search='?workspace=elsewhere';
      if(scenario==='hidden')x.hide(true);
      return {...initial,accepted_at:stamp,
        user_id:scenario==='wrong-account'?'second':'first',
        privacy_version:scenario==='stale'?'2026-12-24.1':privacy};
    };
    vm.runInContext(review,c);
    (android?c.window.phonePolicy:c.policyReview).mount({});await settle();
    assert.deepEqual(x.times(),[0]);
    if(scenario==='already'){assert.ok(!dialog.open);continue;}
    assert.ok(dialog.open&&dialog.innerHTML.includes('data-policy-summary'));
    x.at(5000);
    if(android){
      box.checked=true;box.onchange();await confirm.onclick();
    }else click.click({target:{closest:()=>button},stopPropagation(){}});
    await settle();
    assert.deepEqual(submitted,{p_terms:terms,p_privacy:privacy});
    if(scenario==='accept')x.fire('pointerdown');
    assert.deepEqual(x.times(),scenario==='accept'?[0,5000]:[0],scenario);
    if(scenario==='hidden'){x.hide(false);assert.deepEqual(x.times(),[0,5000]);}
  }
});

test('Network recovery alone cannot turn yesterday’s offline visit into an active day',async()=>{
  const x=fixture(),midnight=13*3600000;
  x.at(midnight-5000);x.ctx.navigator.onLine=false;await x.render();
  x.at(midnight+5000);x.ctx.navigator.onLine=true;x.fire('online');
  assert.deepEqual(x.times(),[]);
  x.at(midnight+6000);x.fire('pointerdown');
  assert.deepEqual(x.times(),[midnight+6000]);
});

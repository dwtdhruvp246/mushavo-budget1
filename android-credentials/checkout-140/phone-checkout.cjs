'use strict';
// Controls 10–24, 36, 38–40, 58–59, 65–73, 83–84, 90–92, 113 and 119.
// Run the actual Android bridge, lock lifecycle and server reconciliation
// with synthetic accounts. No browser launch or connection is made.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {test}=require('node:test');
const source=name=>fs.readFileSync(path.join(process.argv[2],name+'.js'),'utf8');
const token='e22e5655-27b3-4690-b842-73295221f9cf';
const mobile=source('mobile');
const start=mobile.indexOf('  let backgroundAt;');
const end=mobile.indexOf('\n}',start);
assert.ok(start>0&&end>start);

function fixture(kind='Personal') {
  const section=kind==='Business'?'Subscription & Billing':'Subscription';
  const user='owner';
  const w={id:'space',kind,owner_id:user,plan:kind==='Personal'?'Free':kind};
  const summary={role:'Owner',id:w.id,status:'Active',plan:w.plan};
  const sent=[],reads=[],renders=[],events={},timers=new Map();
  const ctx=vm.createContext({
    session:{user:{id:user},access_token:'secret-session-fixture',appAccess:{customer:true}},
    data:{userId:user,w,spaces:[w],billing:{...summary,invoices:[{id:'previous'}]},pending:new Map(),staff:[],
      generation:1,role:'Owner',checkedAt:Date.now()},
    location:{href:'https://localhost/workspace?workspace=space&tab=Subscription'},
    document:{hidden:false,querySelector:()=>null,addEventListener(){},dispatchEvent(){}},Event:class{},
    navigator:{onLine:true},loadGeneration:1,openingWorkspace:null,workspaceVisit:1,
    workspaceDay:'2026-12-30',today:()=>ctx.workspaceDay,addEventListener(){},
    clearTimeout:id=>timers.delete(id),setTimeout:fn=>{timers.set(fn,fn);return fn;},
    isWorkspaceRoute:()=>true,unsavedWork:{hasPending:()=>!!ctx.editing,begin:()=>()=>{}},dlg:{open:false},
    phoneLock:{blocked:()=>!!ctx.locked,enter:async()=>!ctx.locked,pause(){}},
    nativeApp:{addListener:(k,fn)=>{events[k]=fn;}},staffDocument:false,savedSession:{resume(){}},
    Capacitor:{isNativePlatform:()=>true,Plugins:{Browser:{async open(arg){sent.push({...arg});}}}},
    redirectSessionError:e=>{throw e;},refreshWorkspaceDay(){},q:s=>s,
    api:async()=>{reads.push('workspaces');return [{...w}];},
    checkAccess:async()=>{reads.push('access');return {customer:true};},
    tab:()=>section,workspaceSections:()=>[section],workspaceResources:()=>['billing'],
    ensureWorkspaceFeature(){},workspaceFeature:()=>null,
    async loadWorkspaceResource(key,next){
      assert.equal(key,'billing');
      reads.push(key);
      next.billing={...summary,invoices:null};
      ctx.afterRead?.();
    },
    async showWorkspaceSection(options){assert.equal(options.passiveRefresh,true);renders.push(ctx.data);ctx.workspaceVisit++;},
    scrollX:0,scrollY:0,scrollTo(){}
  });
  ctx.window=ctx;
  vm.runInContext(source('live-workspace'),ctx);
  vm.runInContext(mobile.slice(start,end),ctx);
  const visibility=isActive=>events.appStateChange({isActive});
  return {ctx,sent,reads,renders,visibility,timers,open:t=>ctx.phoneCheckout.open(t)};
}

test('Native opener rejects non-identifiers, offline, wrong owner, wrong billing scope and stale sessions',async()=>{
  const s=fixture();
  for (const bad of ['',null,{},token+'\n',token+'?ref=private',token+'#redirect',token+'/',[token],'https://example.invalid/'+token])
    await assert.rejects(s.open(bad),/Invalid checkout/);
  assert.equal(s.sent.length,0);
  for (const change of [
    c=>c.session=null,c=>c.session.access_token=null,c=>c.session.appAccess.customer=false,
    c=>c.session.appAccess.staff_mfa_required=true,c=>c.session.user.id='different',
    c=>c.data.w.owner_id='different',c=>c.data.billing.id='other space',c=>c.data.userId='different',
    c=>c.data.billing.role='Reviewer',c=>c.data.w.suspended=true,c=>c.data.billing.status='Suspended',
    c=>c.navigator.onLine=false,c=>c.locked=true,c=>c.document.hidden=true,
    c=>c.Capacitor.isNativePlatform=()=>false,c=>c.Capacitor.Plugins.Browser=null
  ]) {
    const s=fixture();
    change(s.ctx);
    await assert.rejects(s.open(token));
    assert.equal(s.sent.length,0);
  }
});

test('Failure never exposes the token or a native error and concurrent opens cannot duplicate',async()=>{
  const s=fixture();
  let reject;
  s.ctx.Capacitor.Plugins.Browser.open=()=>new Promise((_,fail)=>{reject=fail;});
  const pending=s.open(token);
  await assert.rejects(s.open(token),/already opening/);
  reject(Error('private '+token));
  await assert.rejects(pending,e=>!e.message.includes('private')&&!e.message.includes(token));
  await s.visibility(false);await s.visibility(true);
  await s.ctx.liveWorkspace.check();
  assert.equal(s.renders.length,0);
});

for (const kind of ['Personal','Family','Business'])test(kind+' checkout rechecks access and invoices on unlocked return',async()=>{
  const s=fixture(kind);
  await s.open(token);
  assert.deepEqual(s.sent,[{url:'https://mushavobudget.com/checkout/#handoff='+token}]);
  await s.visibility(false);
  s.ctx.locked=true;
  await s.visibility(true);await s.ctx.liveWorkspace.check();
  assert.equal(s.reads.length,0);
  s.ctx.locked=false;
  s.ctx.editing=true;
  await s.visibility(true);
  assert.equal(s.timers.size,1);
  await s.ctx.liveWorkspace.check();
  assert.equal(s.reads.length,0);
  s.ctx.editing=false;
  await s.ctx.liveWorkspace.check();
  assert.deepEqual(s.reads,['workspaces','access','billing']);
  assert.equal(s.renders.length,1);
  assert.equal(s.ctx.data.billing.invoices,null,'Discard the stale list so the visible page loads updated invoices');
  assert.equal(s.ctx.data.w.plan,kind==='Personal'?'Free':kind,'Browser return alone cannot upgrade a user');
  await s.ctx.liveWorkspace.check();
  assert.equal(s.renders.length,1,'Do not replace a current page on every resume');
});

test('Offline return waits for reconnection. An account change during refresh discards the response.',async()=>{
  const s=fixture();
  await s.open(token);await s.visibility(false);
  s.ctx.navigator.onLine=false;
  await s.visibility(true);await s.ctx.liveWorkspace.check();
  assert.equal(s.reads.length,0);
  s.ctx.navigator.onLine=true;
  s.ctx.afterRead=()=>{s.ctx.session.user.id='different';};
  await s.ctx.liveWorkspace.check();
  assert.equal(s.renders.length,0);
  assert.equal(s.ctx.data.billing.invoices[0].id,'previous');
});

test('Release keeps manual status, receipts, proof and free-plan guards, with no legacy phone payment form',()=>{
  const js=source('workspace-billing');
  assert.match(js,/button\('Refresh status','refresh'\)/);
  assert.equal(js.split("button('Refresh status','refresh')").length,3);
  assert.match(js,/mobileTransport\.printReceipt/);
  assert.match(js,/mobileTransport\.openBillingProof/);
  assert.match(js,/if\(!f.isConnected \|\| !canSelect\(d,limit\)/);
  assert.doesNotMatch(source('shared'),/rpc\('submit_invoice'|form\('invoice'/);
  for (const page of ['app','index']) {
    const html=fs.readFileSync(path.join(process.argv[2],page+'.html'),'utf8');
    assert.ok(html.includes('/live-workspace.js')&&html.indexOf('/live-workspace.js')<html.indexOf('/mobile.js'));
  }
});

test('Packaged billing selection and real Android bridge pass only the returned handoff to the system browser',async()=>{
  for(const kind of ['Personal','Family','Business']) {
    const {ctx:c,sent}=fixture(kind);
    const handlers={},requests=[];
    c.document.addEventListener=(k,fn)=>{handlers[k]=fn;};
    const price={id:'selected',active:true,amount:'8.00',currency:'USD',cycle:'Annual',plan:kind};
    Object.assign(c.data.billing,{prices:[price],catalog:[{plan:kind,available:true}],cycle:'Annual',currency:'USD',seats:2});
    Object.assign(c,{annualOnly:()=>false,safe:String,displayText:String,minorUnits:()=>800n,
      crypto:require('node:crypto').webcrypto,modal(title,body){c.dlg.open=true;c.dlg.content=body;},
      rpc:async(name,args)=>{requests.push([name,args]);return token;}});
    c.dlg.close=()=>{c.dlg.open=false;};
    vm.runInContext(source('workspace-billing'),c);
    await c.openWorkspaceBilling('choose','space',kind,price.id);
    assert.match(c.dlg.content,/Continue in browser/);
    assert.doesNotMatch(c.dlg.content,/name="reference"|name="payerName"|name="proof"/);
    assert.equal(requests.length,0);
    const error={textContent:''},form={isConnected:true,elements:[],reportValidity:()=>true,
      setAttribute(){},removeAttribute(){},matches:q=>q.includes('[data-billing-purchase]')||q==='[data-start-checkout]',
      querySelector:()=>error};
    await handlers.submit({target:form,preventDefault(){}});
    assert.equal(error.textContent,'');
    assert.equal(requests.length,1);
    assert.equal(requests[0][0],'start_browser_checkout');
    assert.equal(requests[0][1].p_price,price.id);
    assert.equal(requests[0][1].p_workspace,'space');
    assert.deepEqual(sent,[{url:'https://mushavobudget.com/checkout/#handoff='+token}]);
    assert.equal(c.dlg.open,false);
  }
});

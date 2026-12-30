'use strict';
// Controls 6–24, 36, 41–47, 51–52, 58–59, 72–76, 90–92 and 119.
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const read=path=>fs.readFileSync(__dirname+'/../dist/'+path,'utf8');
const html=read('checkout/index.html');
const scripts=Array.from(html.matchAll(/src="\/([-a-z]+\.js)"/g),match=>match[1]);
for(const name of ['runtime','auth','shared','workspace-billing','policy-review','checkout']) {
  assert.equal(scripts.filter(s=>s===name+'.js').length,1);
  assert.ok(scripts.indexOf(name+'.js')<=scripts.indexOf('checkout.js'));
}
assert.doesNotMatch(html,/src="\/(boot|release-update|app)\.js"/);
assert.match(html,/name="referrer" content="no-referrer"/);
assert.match(read('_headers'),/\/checkout\*\n  X-Robots-Tag: noindex\n  X-Frame-Options: DENY\n  Cache-Control: no-store/);
assert.doesNotMatch(read('sw.js'),/checkout/);
const checkout=read('checkout.js');
const id='0fab0074-c4f0-4bec-adc5-5e2b9ad86b7c',workspace='8bb10847-0734-4bc8-ac74-775b328a521f';
const settle=()=>new Promise(resolve=>setImmediate(resolve));
async function fixture({hash='#handoff='+id,search='',state=null,role='Owner',different=false,suspended=false,
    kind='Personal',access={customer:true},redirect=false,deny=false,delayed=false,locked=false}={}) {
  const root={innerHTML:''},callbacks={},trace=[],rendered=[];
  let stored='owner',accept,resolve;
  const ready=new Promise(ok=>resolve=ok);
  const history={state,replaceState(next,_,path){this.state=next;this.path=path;}};
  const location={search,hash,replace:value=>{location.to=value;}};
  const ctx=vm.createContext({URLSearchParams,history,location,root,data:null,session:{user:{id:'owner'}},
    document:{addEventListener(){},getElementById:()=>root},
    window:{addEventListener:(key,fn)=>callbacks[key]=fn},
    dlg:{replaceChildren(){}},pageForms:new Map(),localStorage:{getItem:()=>JSON.stringify({user:{id:stored}})},
    checkAccess:async()=>{trace.push('access');return access;},
    policyReview:{mount:(_host,_notice,fn)=>{trace.push('policy');accept=()=>fn('owner');if(!locked)accept();}},
    rpc:async(name,{p_id})=>{
      trace.push(name);assert.equal(p_id,id);
      if(deny)throw Object.assign(Error('do not reveal this'),{status:403});
      if(delayed)await ready;
      return {workspace_id:workspace,request_id:'request'};
    },
    q:v=>v,
    api:async path=>{
      trace.push('spaces');
      assert.equal(path,'workspaces?select=*&id=eq.'+workspace);
      return [{id:redirect?'other':workspace,owner_id:different?'other':'owner',kind,suspended}];
    },
    workspaceBilling:{
      load:async selected=>{trace.push('billing');assert.equal(selected,workspace);return {role};},
      checkout:async (data,handoff)=>rendered.push({data,handoff})
    }});
  vm.runInContext(checkout,ctx);await settle();
  return {trace,history,root,rendered,location,ctx,accept,resolve,change(){
    stored='other';
    callbacks.storage({key:'mb.session'});
  }};
}
(async()=>{
  for(const hash of ['', '#', '#other='+id, '#handoff=unknown', '#handoff='+id+'&workspace=x', '#handoff='+id+'&handoff='+id]){
    const f=await fixture({hash});
    assert.equal(f.history.state,null);
    assert.deepEqual(f.trace,[]);
  }
  assert.deepEqual((await fixture({search:'?next=https://other.invalid'})).trace,[]);
  const initial=await fixture({locked:true});
  assert.deepEqual(initial.trace,['access','policy']);
  initial.accept();await settle();
  assert.equal(initial.rendered.length,1);
  assert.equal(initial.history.path,'/checkout/');
  assert.deepEqual({...initial.history.state},{checkoutId:id});
  assert.doesNotMatch(initial.root.innerHTML,new RegExp(id));
  for(const kind of ['Personal','Family','Business']){
    const f=await fixture({hash:'',state:initial.history.state,kind});
    assert.deepEqual(f.trace,['access','policy','read_browser_checkout','spaces','billing']);
    assert.equal(f.rendered[0].data.w.kind,kind);
    assert.equal(f.rendered[0].handoff.id,id);
    await f.ctx.browserCheckout.refresh();
    assert.equal(f.rendered.length,2);
    f.ctx.browserCheckout.finish();
    assert.equal(f.location.to,'/workspace/?workspace='+workspace+'&tab=Subscription'+(kind==='Business'?'+%26+Billing':''));
  }
  for(const opts of [{different:true},{role:'Viewer'},{redirect:true},{suspended:true},{deny:true},
    {access:{customer:true,staff_mfa_required:true}},{access:{staff_role:'Support'}}]){
    const f=await fixture(opts);
    assert.equal(f.rendered.length,0);
    assert.doesNotMatch(f.root.innerHTML,/do not reveal this/);
    if(opts.access)assert.deepEqual(f.trace,['access']);
  }
  const changed=await fixture({delayed:true});
  changed.change();changed.resolve();await settle();
  assert.match(changed.root.innerHTML,/sign-in changed/);
  assert.equal(changed.rendered.length,0);
  assert.ok(!changed.trace.includes('spaces'));
  console.log('Checkout routes passed for cleared links, reloads, policy checks, all owner workspaces, changed accounts and denied access.');
})().catch(error=>{console.error(error);process.exitCode=1;});

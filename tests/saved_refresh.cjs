'use strict';

// Controls 10–24, 36, 38–40 and 83–84. Exercise the real post-save navigation,
// identity checks and scoped reads. The only API available is this local fixture.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');

function storage(){
  const rows=new Map();
  return {get length(){return rows.size;},key:i=>Array.from(rows.keys())[i],
    getItem:k=>rows.get(k)??null,setItem:(k,v)=>rows.set(k,v),removeItem:k=>rows.delete(k)};
}

function fixture(phone,{business=false,employee=false,mfa=false}={}){
  const calls=[],painted=[],redirects=[],unexpected=[];
  const user={id:'customer'},profile=business?'business':'personal';
  const access={customer:true,...(mfa?{staff_role:'Support',staff_mfa_required:true}:{})};
  const login={user,access_token:'test-token',refresh_token:'fixture',expires_at:4102444800,
    accountType:mfa?'staff':'legacy',appAccess:access,workspaceProfile:profile,
    workspaceProfiles:['personal','business'],savedProfiles:[profile]};
  const w={id:'current',kind:business?'Business':'Personal',owner_id:employee?'someone-else':user.id,
    plan:business?'Business':'Personal',business_setup_complete:true,currency:'USD',paid_through:'2099-01-01'};
  const scope={userId:user.id,w,spaces:[w],generation:0,checkedAt:Date.now()-1000,
    workspaceProfile:profile,pending:new Map(),...(business?
      {businessBook:{version:'old'},businessAudit:{version:'old'},role:employee?'Member':'Owner'}:
      {bills:[{id:'old'}],payments:[{id:'old'}],movements:[{id:'old'}]})};
  const answers={
    app_access:access,account_context:{user_id:user.id,account_type:login.accountType,workspace_profiles:login.workspaceProfiles},
    workspaces:[w],member_role:employee?'Member':'Owner',business_book:{version:'saved'},
    bills:[{id:'new-bill',workspace_id:w.id,decimal_value:'12.45'}],
    payments:[{id:'new-payment',bill_id:'new-bill',decimal_value:'12.45'}]
  };
  const config={dualAccounts:true,businessOnboarding:true,url:'https://fixture.invalid',key:'fictional'};
  const localStorage=storage();
  if(!phone)localStorage.setItem('mb.account.v2.customer',JSON.stringify(login));
  const app={};
  let membershipChecked=false;
  const ctx=vm.createContext({Intl,URL,URLSearchParams,AbortSignal,scope,login,localStorage,sessionStorage:storage(),
    window:{MUSHAVO_CONFIG:config,addEventListener(){},Capacitor:{isNativePlatform:()=>phone}},MUSHAVO_CONFIG:config,
    document:{addEventListener(){},getElementById(){return null;},querySelector:s=>s==='#app'?app:null},
    location:{origin:'https://fixture.invalid',pathname:'/workspace',search:'?workspace=current&tab='+(business?'Overview':'Payments'),
      replace:path=>redirects.push(path)},history:{replaceState(){}},
    navigator:{onLine:true,locks:{request:(_,fn)=>fn()}},
    savedSession:{assertCurrent:id=>assert.equal(id,user.id),isCurrent:id=>id===user.id,persist(){},flush(){},abandon(){}},
    paint:d=>painted.push(business?d.businessBook?.version:[d.bills?.[0]?.id,d.payments?.[0]?.id,d.payments?.[0]?.amount]),
    fetch:async(url,opts)=>{
      const endpoint=new URL(url),name=endpoint.pathname.split('/').pop();
      calls.push(name);
      if(!Object.hasOwn(answers,name))unexpected.push(name);
      if(['payments','bills'].includes(name)&&!endpoint.search.includes('workspace_id=eq.current'))unexpected.push('unscoped '+name);
      if(name==='member_role'){
        if(JSON.parse(opts.body).w!==w.id)unexpected.push('wrong role scope');
        await new Promise(resolve=>setImmediate(resolve));
        membershipChecked=!!answers.member_role;
      }
      if(name==='business_book'&&JSON.parse(opts.body).p_workspace!==w.id)unexpected.push('wrong company');
      if(name==='business_book'&&employee&&!membershipChecked)unexpected.push('book before membership check');
      return {ok:true,status:200,headers:{get:()=> '*/'+answers[name]?.length},text:async()=>JSON.stringify(answers[name])};
    }});
  const run=code=>vm.runInContext(code,ctx);
  for(const file of ['currency-data','currency-core','runtime','currencies','workspace-frame','app','shared']){
    const dir=phone&&!['currency-data','currency-core','currencies'].includes(file)?'android-credentials/web/':'dist/';
    vm.runInContext(fs.readFileSync(dir+file+'.js','utf8'),ctx,{filename:dir+file+'.js'});
  }
  if(phone)run(`session=login;const userAccounts={customer:()=>true,button:()=>''}`);
  run(`data=scope; ensureWorkspaceFeature=async name=>loadedWorkspaceFeatures.add(name);
    drawWorkspace=()=>paint(data); writeWorkspaceScreen=()=>{}; workspaceHeader=()=>'';
    setWorkspaceDrawer=()=>{}; recordWorkspaceVisit=()=>{}; checkWorkspaceBadge=()=>{};
    if(typeof checkPageInvitations==='function')checkPageInvitations=async()=>{};`);
  async function saved(){
    await run('workspace({savedScope:data,change:"'+(business?'book':'payments')+'"})');
    assert.deepEqual(unexpected,[],'Unexpected or unscoped save refresh');
  }
  return {calls,painted,redirects,run,saved,answers,scope};
}

async function check(phone){
  const platform=phone?'Android':'Web',updated=[['new-bill','new-payment','12.45']];
  const fresh=fixture(phone),stamp=fresh.scope.checkedAt;
  await fresh.saved();
  assert.deepEqual(fresh.painted,updated,platform+' did not render the authoritative payment');
  assert.deepEqual(fresh.calls.sort(),['bills','payments'],platform+' reloaded unrelated resources after saving a payment');
  assert.equal(fresh.run('data.checkedAt'),stamp,'Saving must not extend the access check lifetime');
  assert.notEqual(fresh.run('data.movements?.[0]?.id'),'old','A linked cash entry remained stale');
  for(const allowed of [true,false]){
    const family=fixture(phone,{employee:true});
    Object.assign(family.scope.w,{kind:'Family',plan:'Family'});
    Object.assign(family.scope,{role:'Member',roster:[{id:'old'}],familyHub:{version:'old'},
      commandPersonal:{bills:[{id:'old'}]}});
    family.answers.command_roster=allowed?[{id:'current-member'}]:[];
    if(!allowed)Object.assign(family.answers,{member_role:null,workspaces:[],bills:[],payments:[]});
    await family.saved();
    assert.ok(family.calls.includes('member_role'),platform+' skipped Family membership verification');
    assert.equal(family.run('data?.familyHub'),undefined,platform+' kept a stale Family hub');
    assert.equal(family.run('data?.commandPersonal'),undefined,platform+' kept stale Personal dashboard rows');
    if(allowed){
      assert.deepEqual(family.calls.sort(),['bills','command_roster','member_role','payments']);
      assert.deepEqual(family.painted,updated,platform+' did not render the saved Family payment');
      assert.equal(family.run('data.roster[0].id'),'current-member');
    }else{
      assert.deepEqual(family.painted,[],platform+' rendered Family data after access ended');
      assert.equal(family.run('data'),null,platform+' retained the unavailable Family workspace');
    }
  }
  for(const employee of [false,true]){
    const company=fixture(phone,{business:true,employee});
    await company.saved();
    assert.deepEqual(company.painted,['saved'],platform+' used a stale company book');
    assert.deepEqual(company.calls,employee?['member_role','business_book']:['business_book'],
      platform+' must verify current employee access before reading the book');
    assert.notEqual(company.run('data.businessAudit?.version'),'old','A prior audit snapshot survived the write');
  }
  const removed=fixture(phone,{business:true,employee:true});
  removed.answers.member_role=null;
  removed.answers.workspaces=[];
  await removed.saved();
  assert.ok(removed.calls.includes('member_role')&&!removed.calls.includes('business_book'),
    platform+' read a company book after access ended');
  assert.deepEqual(removed.painted,[],platform+' rendered company data after access ended');
  for(const [reason,setup] of [
    ['expired','scope.checkedAt=0'],
    ['profile mismatch','scope.workspaceProfile="business"'],
    ['pending read','scope.pending.set("payments",Promise.resolve())'],
    ...(phone?[['mobile stale event','window.liveWorkspace={stale:()=>true}']]:[])
  ]){
    const changed=fixture(phone);
    changed.run(setup);
    await changed.saved();
    for(const name of ['app_access','account_context','workspaces'])
      assert.ok(changed.calls.includes(name),platform+' skipped '+name+' on '+reason);
    assert.deepEqual(changed.painted,updated,platform+' failed to re-read payment after '+reason);
  }
  const mfa=fixture(phone,{mfa:true});
  await mfa.saved();
  assert.ok(mfa.calls.includes('app_access')&&mfa.redirects.some(path=>path.startsWith('/admin')),
    platform+' did not recheck staff verification');
  assert.deepEqual(mfa.painted,[]);
  assert.ok(!mfa.calls.includes('payments')&&!mfa.calls.includes('bills'));
}

(async()=>{
  await check(false);
  await check(true);
  console.log('Web and Android verified scoped save refresh, membership checks, expiry, profile changes, pending reads and staff verification.');
})().catch(error=>{console.error(error);process.exitCode=1;});

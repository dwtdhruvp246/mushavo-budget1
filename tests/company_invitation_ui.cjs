'use strict';

// Controls 6–28, 41–47, 58–59, 65–76, 79–80, 119.
// Execute the shipped forms, account store and API wrappers against a local
// email/identity and membership fixture. No network, real login or mail.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const crypto=require('node:crypto').webcrypto;
const read=file=>fs.readFileSync(path.resolve(__dirname,'../dist',file+'.js'),'utf8');
const settle=()=>new Promise(resolve=>setImmediate(resolve));
const id=n=>'ab200000-1111-4222-8333-'+String(n).padStart(12,'0');
const company=id(1),other=id(2),address='person@example.invalid',token='b'.repeat(64);
const actor={id:id(3),email:address};
const credential={user:actor,access_token:'temporary',refresh_token:'fixture',expires_at:4102444800};
const invite={workspace_name:'Oak & <img src=x>',workspace_id:company,role:'Reviewer',email:address,
  initials:'OC',accent:'plum',expires_at:'2099-01-01T00:00:00.000Z'};
function storage(){
  const map=new Map();
  return {get length(){return map.size;},key:i=>Array.from(map.keys())[i]??null,
    getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k),
    asText:()=>JSON.stringify([...map])};
}
async function fixture({team=false,active=null,hash='#invite='+token,query='',response=invite}={}) {
  let html='',form;
  const config={dualAccounts:true,businessOnboarding:true,url:'https://fixture.invalid',key:'test',siteOrigin:'https://site.invalid'};
  const log=[],unexpected=[],listeners={},documentListeners={},windows={},locations=[],localStorage=storage(),sessionStorage=storage();
  const state={response,credential,fail:null};
  let now=Date.now(),timer;
  class Clock extends Date {static now(){return now;}}
  function advance(ms){
    now+=ms;
    const next=timer;
    timer=null;
    next?.();
  }
  if(active)localStorage.setItem('mb.account.v2.'+active.user.id,JSON.stringify(active));
  const app={
    addEventListener(name,listen){listeners[name]=listen;},setAttribute(){},replaceChildren(){app.innerHTML='';},
    get innerHTML(){return html;},
    set innerHTML(value){
      html=value;form=null;
      if(!value.includes('id="company-join"'))return;
      const items=Array.from(value.matchAll(/<input [^>]*name="([a-z_]+)"[^>]*>/g));
      const elements=Object.fromEntries(items.map(([_,name])=>[name,{value:'',checked:false}]));
      const alert={textContent:''};
      form={elements,alert,querySelector:selector=>selector==='[role=alert]'?alert:null};
    },
    querySelector:selector=>selector==='#company-join'?form:null,
    querySelectorAll:selector=>form && selector==='button,input'?Object.values(form.elements):[]
  };
  const dlg={open:false,showModal(){this.open=true;},close(){this.open=false;}};
  const document={addEventListener:(name,listener)=>(documentListeners[name]??=[]).push(listener),
    getElementById:()=>null,querySelector:q=>q==='#app'?app:q==='#dialog'?dlg:q.includes('policy-versions')?
      {content:'2026-12-24.1 2026-12-26.1'}:null};
  const location={origin:config.siteOrigin,pathname:team?'/workspace/':'/join-company/',search:query,hash,
    replace:url=>locations.push(url),reload:()=>locations.push('reload')};
  const fetch=async(url,opts)=>{
    const uri=new URL(url),name=uri.pathname.split('/').pop(),body=JSON.parse(opts.body||'{}'),auth=opts.headers.Authorization;
    if(uri.origin!==config.url || uri.href.includes(token) || location.hash)unexpected.push(name);
    log.push({name,body,auth,query:uri.search});
    const send=(out,status=200)=>({ok:status===200,status,headers:{get:()=>null},text:async()=>JSON.stringify(out)});
    if(state.fail?.name===name)return send({code:state.fail.code,message:'do not expose server detail'},state.fail.status??403);
    if(name==='company_invitation_preview')return send(state.response);
    if(name==='settings')return send({mailer_autoconfirm:false});
    if(name==='signup')return send({id:'new-customer'});
    if(name==='token')return send(state.credential);
    if(name==='answer_company_invitation') {
      if(state.challenge && !state.verified)return send({code:'MB428'},400);
      return send({workspace_id:company,status:body.p_accept?'Accepted':'Declined'});
    }
    if(name==='request_company_mailbox_code')return send({requested:true});
    if(name==='verify_company_mailbox_code'){
      state.verified=body.p_code==='023456';
      if(state.onProof)state.onProof();
      return send({verified:state.verified});
    }
    if(name==='app_access')return send({customer:true});
    if(name==='account_context')return send(state.mixed?
      {user_id:actor.id,account_type:'legacy',workspace_profiles:['personal','business']}:
      {user_id:actor.id,account_type:'business'});
    if(['logout','create_company_invitation','resend_company_invitation','manage_invite'].includes(name))return send(null);
    unexpected.push(name);
    return send({},400);
  };
  const ctx=vm.createContext({Intl,URL,URLSearchParams,TextEncoder,btoa,crypto,AbortSignal,location,fetch,document,localStorage,sessionStorage,
    Date:Clock,setTimeout:fn=>(timer=fn),clearTimeout:fn=>{if(timer===fn)timer=null;},
    window:{MUSHAVO_CONFIG:config,addEventListener:(event,handler)=>(windows[event]??=[]).push(handler)},MUSHAVO_CONFIG:config,
    history:{replaceState:(_,__,url)=>{assert.equal(url,'/join-company/');location.hash='';location.search='';}},
    navigator:{onLine:true,locks:{request:(name,fn)=>fn()}}});
  const run=(code,filename='fixture')=>vm.runInContext(code,ctx,{filename});
  for(const file of ['currency-data','currency-core','currencies','runtime',...(team?['workspace-frame','app','shared']:['auth','company-session','company-invitation'])])
    run(read(file),file+'.js');
  await settle();
  function click(screen){
    const button={dataset:{screen},hasAttribute:name=>screen===name};
    return listeners.click({target:{closest:()=>button}});
  }
  function submit(values){
    assert.ok(form,'Missing invitation form');
    for(const [k,v] of Object.entries(values)){
      assert.ok(form.elements[k],'Missing '+k);
      if(k==='consent')form.elements[k].checked=v;
      else form.elements[k].value=v;
    }
    return listeners.submit({target:form,preventDefault(){}});
  }
  const clean=()=>{
    assert.deepEqual(unexpected,[]);
    assert.ok(!localStorage.asText().includes(token) && !sessionStorage.asText().includes(token));
    assert.ok(!html.includes(token));
    for(const value of [localStorage.asText(),sessionStorage.asText(),html])assert.doesNotMatch(value,/023456|private-password/);
  };
  return {app,run,log,click,submit,clean,state,dlg,ctx,documentListeners,locations,
    advance,hide:()=>windows.pagehide.forEach(fn=>fn({})),
    calls:name=>log.filter(call=>call.name===name),error:()=>form.alert.textContent};
}
async function customer(){
  for(const opts of [{hash:''},{hash:'#invite='+token+'&invite='+token},{hash:'#invite=x'},{query:'?invite='+token}]){
    const f=await fixture(opts);
    assert.equal(f.log.length,0);assert.match(f.app.innerHTML,/Invitation unavailable/);f.clean();
  }
  const gone=await fixture({response:null});
  assert.match(gone.app.innerHTML,/Invitation unavailable/);gone.clean();
  const f=await fixture();
  assert.equal(f.calls('company_invitation_preview').length,1);
  assert.equal(f.log[0].auth,undefined);
  assert.deepEqual(f.log[0].body,{p_token:token});
  assert.match(f.app.innerHTML,/Oak &amp; &lt;img src=x&gt;/);
  assert.match(f.app.innerHTML,/data-accent="plum"/);
  assert.match(f.app.innerHTML,/name="email" readonly[^>]+person@example.invalid/);
  assert.match(f.app.innerHTML,/href="\/terms\//);assert.match(f.app.innerHTML,/href="\/privacy\//);
  const values={full_name:'  L. Example  ',email:'another@example.invalid',password:'fictional pass',confirm:'no'};
  await f.submit(values);
  assert.equal(f.calls('signup').length,0);
  await f.submit({...values,confirm:values.password});
  const signup=f.calls('signup')[0];
  assert.equal(signup.auth,undefined);
  assert.equal(signup.body.email,address);assert.equal(signup.body.data.full_name,'L. Example');
  assert.equal(signup.body.data.business_signup,'join');
  assert.deepEqual(signup.body.data.signup_agreement,{action:'create_account',terms:'2026-12-24.1',privacy:'2026-12-26.1'});
  for(const key of ['role','workspace_id','invite','price','signup_price'])assert.ok(!(key in signup.body.data));
  assert.match(f.app.innerHTML,/Check your inbox/);assert.equal(f.calls('answer_company_invitation').length,0);
  await f.submit({password:values.password});
  assert.equal(f.calls('token').length,0,'Consent required for existing accounts');
  await Promise.all([f.submit({email:'other@example.invalid',password:values.password,consent:true}),f.submit({})]);
  assert.equal(f.calls('token').length,1);assert.equal(f.calls('token')[0].body.email,address);
  assert.equal(f.calls('answer_company_invitation').length,1);
  assert.equal(f.calls('answer_company_invitation')[0].auth,'Bearer temporary');
  assert.deepEqual(f.calls('answer_company_invitation')[0].body,{p_token:token,p_accept:true,p_consent:true});
  assert.deepEqual(f.locations,['/workspace/?workspace='+company+'&tab=Overview']);
  assert.equal(f.calls('logout').length,0);assert.equal(f.calls('request_company_mailbox_code').length,0);f.clean();
  const prior={...credential,access_token:'prior',accountType:'personal',appAccess:{customer:true}};
  const declined=await fixture({active:prior});
  assert.match(declined.app.innerHTML,/Sign in and join/);assert.doesNotMatch(declined.app.innerHTML,/name="full_name"/);
  declined.click('decline');
  await declined.submit({password:values.password});
  assert.deepEqual(declined.calls('answer_company_invitation')[0].body,{p_token:token,p_accept:false,p_consent:false});
  assert.equal(declined.calls('logout')[0].auth,'Bearer temporary');
  assert.equal(declined.calls('logout')[0].query,'?scope=local');
  assert.equal(declined.run('session.access_token'),'prior');assert.deepEqual(declined.locations,[]);declined.clean();
  for(const code of ['MB410','MB409','MB403','staff_mfa_required']){
    const refused=await fixture({active:prior});
    refused.state.fail={name:'answer_company_invitation',code};
    await refused.submit({password:values.password,consent:true});
    assert.equal(refused.run('session.access_token'),'prior');assert.deepEqual(refused.locations,[]);
    assert.equal(refused.calls('logout').length,1);assert.equal(refused.calls('app_access').length,0);
    if(code==='MB410')assert.match(refused.app.innerHTML,/Invitation unavailable/);
    else {assert.ok(refused.error());assert.doesNotMatch(refused.error(),/do not expose/);}
    refused.clean();
  }
  const mismatch=await fixture();
  mismatch.state.credential={...credential,user:{id:'other',email:'not-the-invite@example.invalid'}};
  mismatch.click('login');
  await mismatch.submit({password:values.password,consent:true});
  assert.equal(mismatch.calls('answer_company_invitation').length,0);assert.equal(mismatch.calls('logout').length,1);
  mismatch.clean();
  const changed=await fixture();
  changed.state.response={...invite,role:'Member'};
  changed.click('login');
  await changed.submit({password:values.password,consent:true});
  assert.match(changed.app.innerHTML,/Invitation changed/);assert.equal(changed.calls('token').length,0);changed.clean();
}
async function mailbox() {
  const prior={...credential,access_token:'prior',accountType:'personal',appAccess:{customer:true}};
  async function begin(decline=false){
    const f=await fixture({active:prior});
    f.state.challenge=true;
    f.state.mixed=true;
    if(decline)f.click('decline');
    await f.submit({password:'private-password',...(!decline?{consent:true}:{})});
    assert.match(f.app.innerHTML,/Send verification code/);
    assert.doesNotMatch(f.app.innerHTML,/name="password"/);
    assert.equal(f.calls('request_company_mailbox_code').length,0,'No automatic mail on challenge');
    assert.equal(f.calls('logout').length,0);
    assert.equal(f.run('session.access_token'),'prior');
    assert.ok(!f.ctx.localStorage.asText().includes('temporary'));
    await Promise.all([f.submit({}),f.submit({})]);
    assert.equal(f.calls('request_company_mailbox_code').length,1);
    assert.deepEqual(f.calls('request_company_mailbox_code')[0].body,{p_token:token});
    assert.match(f.app.innerHTML,/autocomplete="one-time-code"/);
    assert.deepEqual(f.locations,[]);
    f.clean();
    return f;
  }
  const f=await begin();
  await f.submit({code:'1234'});
  assert.equal(f.calls('verify_company_mailbox_code').length,0);
  await f.submit({code:'000000'});
  assert.match(f.error(),/incorrect or expired/);
  assert.equal(f.calls('answer_company_invitation').length,1);
  assert.equal(f.calls('account_context').length,0);
  f.advance(59000);await f.click('data-resend-code');
  assert.equal(f.calls('request_company_mailbox_code').length,1,'Resend cooldown');
  f.advance(1000);await f.click('data-resend-code');
  assert.equal(f.calls('request_company_mailbox_code').length,2);
  await Promise.all([f.submit({code:'023456'}),f.submit({})]);
  assert.equal(f.calls('token').length,1);
  assert.equal(f.calls('answer_company_invitation').length,2);
  assert.equal(f.calls('verify_company_mailbox_code').length,2);
  for(const name of ['answer_company_invitation','request_company_mailbox_code','verify_company_mailbox_code'])
    for(const call of f.calls(name))assert.equal(call.auth,'Bearer temporary','Verification crossed sessions');
  assert.deepEqual(f.calls('verify_company_mailbox_code')[1].body,{p_token:token,p_code:'023456'});
  assert.deepEqual(f.locations,['/workspace/?workspace='+company+'&tab=Overview']);
  const saved=JSON.parse(f.ctx.localStorage.getItem('mb.account.v2.'+actor.id));
  assert.equal(saved.access_token,'prior');
  assert.deepEqual(saved.savedProfiles,['personal','business']);
  f.clean();

  const declined=await begin(true);
  await declined.submit({code:'023456'});
  assert.deepEqual(declined.calls('answer_company_invitation')[1].body,{p_token:token,p_accept:false,p_consent:false});
  assert.match(declined.app.innerHTML,/Invitation declined/);
  assert.equal(declined.calls('logout')[0].auth,'Bearer temporary');
  declined.clean();

  for(const [code,prompt] of [['MB429',/five codes an hour/],['MB503',/temporarily unavailable/]]) {
    const delayed=await begin();
    delayed.advance(60000);
    delayed.state.fail={name:'request_company_mailbox_code',code,status:400};
    await delayed.click('data-resend-code');
    assert.match(delayed.error(),prompt);
    assert.equal(delayed.calls('logout').length,0);
    assert.equal(delayed.calls('answer_company_invitation').length,1);
    delayed.state.fail=null;
    await delayed.submit({code:'023456'});
    assert.deepEqual(delayed.locations,['/workspace/?workspace='+company+'&tab=Overview']);
    delayed.clean();
  }
  for(const decline of [false,true]) {
    const rejected=await begin(decline);
    rejected.state.onProof=()=>{rejected.state.fail={name:'answer_company_invitation',code:decline?'MB403':'MB409'};};
    await rejected.submit({code:'023456'});
    assert.match(rejected.app.innerHTML,decline?/Confirm decline/:/Sign in and join/);
    assert.match(rejected.error(),decline?/Sign in again/:/one company/);
    assert.equal(rejected.calls('logout').length,1);
    assert.equal(rejected.calls('account_context').length,0);
    assert.equal(rejected.run('session.access_token'),'prior');
    rejected.clean();
  }
  for(const reason of ['changed','cancel','timeout','closed','expired','revoked']) {
    const rejected=await begin();
    if(reason==='timeout')rejected.advance(300000);
    if(reason==='cancel')await rejected.click('data-back-to-login');
    if(reason==='closed')rejected.hide();
    if(reason==='expired')rejected.state.response=null;
    if(reason==='revoked')rejected.state.fail={name:'verify_company_mailbox_code',code:'MB403'};
    if(reason==='changed')rejected.state.onProof=()=>{rejected.state.response={...invite,role:'Member'};};
    if(['changed','expired','revoked'].includes(reason))await rejected.submit({code:'023456'});
    assert.equal(rejected.calls('logout').length,1,reason);
    assert.equal(rejected.calls('logout')[0].auth,'Bearer temporary');
    assert.equal(rejected.calls('answer_company_invitation').length,1);
    assert.equal(rejected.calls('account_context').length,0);
    assert.equal(rejected.run('session.access_token'),'prior');
    assert.deepEqual(rejected.locations,[]);
    rejected.clean();
  }
}
async function owner(){
  const active={...credential,accountType:'business',appAccess:{customer:true}};
  const f=await fixture({active,team:true,hash:''});
  const scope={userId:actor.id,w:{id:company,kind:'Business',owner_id:actor.id,seats:4,paid_through:'2099-01-01'},
    roster:[{id:actor.id,name:'Owner',role:'Owner'}],
    invites:['Pending','Pending','Declined','Accepted','Cancelled'].map((status,i)=>({id:id(i+10),status,workspace_id:company,
      role:'Viewer',email:'employee'+i+'@example.invalid',expires_at:i===1?'2020-01-01':'2099-01-01'}))};
  scope.invites.push({...scope.invites[0],id:other,workspace_id:other,email:'private@example.invalid'});
  f.ctx.scope=scope;f.run('data=scope;workspace=async()=>{};notify=()=>{};');
  const view=()=>f.run("extraBody('Team','')");
  const initial=view();
  assert.match(initial,/1 active · 1 invited · 2 available places/);
  assert.match(initial,/Expired/);assert.match(initial,/Accepted/);assert.match(initial,/Declined/);
  assert.match(initial,/data-company-reinvite/);assert.match(initial,/data-company-resend/);
  assert.doesNotMatch(initial,/private@example.invalid|Personal workspace/);
  const submit=(type,v)=>f.run('pageForms.get('+JSON.stringify(type)+')')(type,v);
  await submit('invite',{workspace:company,email:'  Person@Example.invalid ',role:'Member'});
  assert.deepEqual(f.calls('create_company_invitation')[0].body,{p_workspace:company,p_email:address,p_role:'Member'});
  await submit('company-resend',{workspace:company,id:id(10)});
  assert.deepEqual(f.calls('resend_company_invitation')[0].body,{p_id:id(10)});
  await submit('company-reinvite',{workspace:company,id:id(11)});
  assert.deepEqual(f.calls('create_company_invitation')[1].body,{p_workspace:company,p_email:'employee1@example.invalid',p_role:'Viewer'});
  await submit('company-cancel',{workspace:company,id:id(10)});
  assert.deepEqual(f.calls('manage_invite')[0].body,{p_id:id(10),p_status:'Cancelled'});
  const count=f.log.length;
  await assert.rejects(submit('company-resend',{workspace:company,id:other}),/Refresh Team/);
  await assert.rejects(submit('company-resend',{workspace:company,id:id(11)}),/invitation changed/);
  await assert.rejects(submit('invite',{workspace:other,email:address,role:'Member'}),/correct company/);
  scope.w.owner_id=other;
  assert.doesNotMatch(view(),/data-form="invite"|data-company-resend/);
  await assert.rejects(submit('company-cancel',{workspace:company,id:id(10)}),/correct company/);
  assert.equal(f.log.length,count);f.clean();
}
(async()=>{
  await customer();await mailbox();await owner();
  console.log('Isolated invitation UI passed registration, consent, session-bound mailbox codes, role changes, login isolation, decline, replay guards and owner seat controls.');
})().catch(error=>{console.error(error);process.exitCode=1;});

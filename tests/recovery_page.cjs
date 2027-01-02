'use strict';

// Controls 6–9, 10–24, 58–59, 79–80, 119. Shipped route, form handlers,
// session code and API client with no external requests or stored secrets.
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const active='active@example.invalid',subject='worker@example.invalid',grant='f'.repeat(64);
const html=fs.readFileSync('dist/forgot-password/index.html','utf8');
assert.match(html,/auth\.js[\s\S]*recovery\.js[\s\S]*boot\.js/);
function fixture({legacy=false,account=active}={}){
  const documentEvents={},windowEvents={},calls=[],timers=new Map(),store=new Map();
  const login={user:{id:'current',email:account},access_token:'held-login',refresh_token:'old-login'};
  store.set('mb.session',JSON.stringify(login));
  const storage={getItem:key=>store.get(key)||null,setItem:(key,val)=>store.set(key,val),removeItem:key=>store.delete(key)};
  const listen=map=>(type,callback)=>(map[type]??=[]).push(callback);
  let now=1000000,key=0,canUpdate=true;
  const alert={},status={},input={focus(){}};
  const button={disabled:false,closest:selector=>selector==='[data-recovery-resend]'?button:null};
  const host={innerHTML:'',contains:()=>true,querySelector:selector=>{
    if(selector==='[data-recovery-resend]')return host.innerHTML.includes('data-recovery-resend')?button:null;
    return {'.error':alert,'[data-recovery-status]':status,'#recovery-code':input}[selector];
  }};
  const ctx=vm.createContext({
    URL,URLSearchParams,Intl,Date:class extends Date {static now(){return now;}},AbortSignal,console,
    location:{origin:'https://app.invalid',pathname:'/forgot-password/',search:legacy?'?staff=1':'',hash:''},
    document:{querySelector:s=>s==='[data-recovery]'?host:{},addEventListener:listen(documentEvents)},
    window:{MUSHAVO_CONFIG:{url:'https://api.invalid',key:'fixture'},addEventListener:listen(windowEvents)},
    localStorage:storage,sessionStorage:storage,
    setTimeout:fn=>{timers.set(++key,fn);return key;},clearTimeout:id=>timers.delete(id),
    FormData:class {constructor(form){return Object.entries(form.values);}},
    fetch:async (path,options)=>{
      const body=JSON.parse(options.body);
      calls.push({path,body,authorization:options.headers.Authorization});
      await new Promise(resolve=>setImmediate(resolve));
      if(body.action==='request')return Response.json({accepted:true},{status:202});
      if(body.action==='verify')return Response.json(body.code==='000042'?{grant}:{invalid:true});
      if(body.action==='reset')return Response.json(canUpdate?{updated:true,notified:true}:{invalid:true});
      throw Error('Unexpected request');
    }
  });
  const run=src=>vm.runInContext(src,ctx);
  for(const name of ['runtime','auth','recovery'])run(fs.readFileSync('dist/'+name+'.js','utf8'));
  host.innerHTML=run('authPage("forgot")');
  function form(step,values){
    const submit={disabled:false};
    const target={values,dataset:{form:'recovery-'+step},querySelector:s=>s==='.error'?alert:submit};
    return ()=>Promise.all(documentEvents.submit.map(fn=>fn({target,preventDefault(){}})));
  }
  return {host,calls,run,store,form,alert,button,
    resend:()=>Promise.all(documentEvents.click.map(fn=>fn({target:button}))),
    age:()=>{now+=60000;for(const fn of [...timers.values()])fn();},
    leave:()=>windowEvents.pagehide.forEach(fn=>fn({})),
    expire:()=>{canUpdate=false;}};
}
(async()=>{
  const staff=fixture({legacy:true});
  assert.match(staff.host.innerHTML,/password reset link/);
  assert.doesNotMatch(staff.host.innerHTML,/recovery-request/);
  const s=fixture();
  assert.match(s.host.innerHTML,/Send verification code/);
  const request=s.form('request',{email:' WORKER@example.INVALID '});
  await Promise.all([request(),request()]);
  assert.equal(s.calls.length,1);
  assert.deepEqual(s.calls[0].body,{action:'request',email:subject});
  assert.ok(s.host.innerHTML.includes('w***@example.invalid'));
  assert.ok(!s.host.innerHTML.includes(subject));
  assert.match(s.host.innerHTML,/autocomplete="one-time-code"/);
  assert.equal(s.button.disabled,true);
  await s.resend();assert.equal(s.calls.length,1);
  s.age();assert.equal(s.button.disabled,false);
  await Promise.all([s.resend(),s.resend()]);
  assert.equal(s.calls.length,2);
  await s.form('verify',{code:'1234'})();assert.equal(s.calls.length,2);
  await s.form('verify',{code:'000000'})();
  assert.match(s.alert.textContent,/incorrect or expired/);
  assert.doesNotMatch(s.host.innerHTML,/Update password/);
  await s.form('verify',{code:'000042',email:active})();
  assert.deepEqual(s.calls.at(-1).body,{email:subject,action:'verify',code:'000042'});
  assert.match(s.host.innerHTML,/Update password/);
  assert.ok(!s.host.innerHTML.includes(grant));
  await s.form('reset',{password:'different',confirm:'mismatch'})();assert.equal(s.calls.length,4);
  await s.form('reset',{email:active,password:'new-password',confirm:'new-password'})();
  assert.deepEqual(s.calls.at(-1).body,{email:subject,action:'reset',grant,password:'new-password'});
  assert.match(s.host.innerHTML,/Password updated/);
  assert.doesNotMatch(s.host.innerHTML,/new-password|000042/);
  for(const call of s.calls){
    assert.equal(call.path,'https://api.invalid/functions/v1/password-recovery');
    assert.equal(call.authorization,undefined);
  }
  assert.equal(s.store.size,1);
  assert.equal(s.run('session.user.email'),active,'An unrelated signed-in account was modified');
  for(const expires of [false,true]){
    const t=fixture({account:subject});
    await t.form('request',{email:subject})();
    await t.form('verify',{code:'000042'})();
    if(expires)t.expire();
    await t.form('reset',{password:'new-password',confirm:'new-password'})();
    if(expires){assert.match(t.host.innerHTML,/expired/);assert.equal(t.run('session.user.email'),subject);}
    else {assert.equal(t.run('session'),null);assert.equal(t.store.has('mb.session'),false);}
  }
  const stale=fixture();
  await stale.form('request',{email:subject})();
  const pending=stale.form('verify',{code:'000042'})();
  stale.leave();await pending;
  assert.equal(stale.host.innerHTML,'');
  assert.equal(stale.store.size,1);
  console.log('Website recovery passed masked email, resend timer, double taps, code validation, login isolation, expiry, departure and legacy link checks.');
})().catch(error=>{console.error(error);process.exitCode=1;});

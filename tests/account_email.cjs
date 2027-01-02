'use strict';

// Controls 6–9, 10–24, 23–28, 34–35, 44–47, 61–63 and 117–119.
// Offline only. No actual mail, account, access credential or external call.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const code=fs.readFileSync('dist/account-email.js','utf8');
const host='https://mushavobudget.com', project=require('../config/production.json').url;
const token='pkce_'+'Ht-0'.repeat(14);
const hash='#token_hash='+token;
const account={id:'fictional',email:'trial@example.invalid',email_confirmed_at:'2026-12-01T00:00:00Z'};
const valid={user:account,access_token:'temporary-access',refresh_token:'not-retained'};
const reply=(payload,status=200)=>({ok:status>=200&&status<300,status,json:async()=>payload});
class Node {
  constructor(tag){this.tag=tag;this.children=[];this.text='';this.value='';}
  append(...nodes){this.children.push(...nodes);}
  replaceChildren(...nodes){this.children=nodes;}
  setAttribute(key,value){this[key]=value;}
  focus(){}
  set textContent(value){this.text=value;this.children=[];}
  get textContent(){return this.text+this.children.map(n=>n.textContent??n).join(' ');}
  walk(){return [this,...this.children.flatMap(child=>child.walk?.()||[])];}
}
function fixture(address,opts={}) {
  const root=new Node('main'),calls=[],cleared=[],events={},timers=[];
  const location=new URL(address);
  const history={replaceState(_a,_b,path){cleared.push(path);location.href=new URL(path,location);}};
  const document={getElementById:id=>id==='app'?root:null,createElement:tag=>new Node(tag)};
  const window={
    MUSHAVO_CONFIG:{url:project,siteOrigin:host,key:'sb_publishable_fixture',...opts.config},
    addEventListener:(name,fn)=>{events[name]=fn;}
  };
  window.top=opts.frame?{}:window;
  const fetch=async(url,init)=>{
    assert.equal(location.hash,'');
    assert.equal(location.search,'');
    calls.push({url,...init,body:JSON.parse(init.body)});
    return opts.responses?.shift()?.() ?? reply(url.endsWith('verify')?valid:account);
  };
  vm.runInNewContext(code,{window,document,location,history,fetch,URL,AbortController,AbortSignal,
    setTimeout:fn=>timers.push(fn),clearTimeout:()=>{},console:undefined});
  const find=tag=>root.walk().filter(n=>n.tag===tag);
  const submit=(password='fictional-password',confirmation=password)=>{
    const [first,second]=find('input').filter(i=>i.type==='password');
    first.value=password;second.value=confirmation;
    return find('form')[0].onsubmit({preventDefault(){}});
  };
  return {root,calls,events,cleared,location,timers,find,submit,click:()=>find('button')[0].onclick()};
}
function checkResetFields(test) {
  const controls=test.find('input');
  assert.equal(controls.length,3);
  const [username,first,confirm]=controls;
  assert.equal(username.type,'email');
  assert.equal(username.name,'email');
  assert.equal(username.autocomplete,'username');
  assert.equal(username.value,account.email);
  assert(username.hidden&&username.readOnly);
  assert.deepEqual([first.name,confirm.name],['password','confirm']);
  assert([first,confirm].every(i=>i.type==='password'&&i.autocomplete==='new-password'));
}
async function run(){
  const signup=host+'/email/confirm/'+hash;
  const reset=host+'/email/reset/'+hash;
  for(const invalid of [host+'/email/confirm/',host+'/email/reset/#token_hash=short',
      reset+'&next=somewhere',reset+hash,reset+'&token_hash='+token,reset+'!',reset+'%20',
      reset.replace('https:', 'http:'),reset.replace(host,host+'.example.invalid'),
      reset.replace(host,'https://name@mushavobudget.com'),reset.replace('/reset/','/reset/?next=staff'),
      reset.replace('/reset/','/reset/?'),reset.replace('/reset/','/other/'),reset.replace('/reset/','/reset'),
      reset.replace('token_hash','access_token'),reset+'A'.repeat(161)]) {
    const f=fixture(invalid);
    assert.equal(f.location.hash,'');
    assert.equal(f.location.search,'');
    assert.equal(f.calls.length,0);
    assert.equal(f.find('button').length,0);
    assert(!f.root.textContent.includes(token));
  }
  for (const opts of [{frame:true},{config:{url:'https://example.invalid'}},{config:{siteOrigin:undefined}},{config:{key:''}}]) {
    const f=fixture(signup,opts);
    assert.equal(f.calls.length,0);
    assert.equal(f.find('button').length,0);
  }
  const s=fixture(signup);
  assert.deepEqual(s.cleared,['/email/confirm/']);
  assert.equal(s.calls.length,0,'An email preview must not consume the link');
  assert.match(s.root.textContent,/Confirm your email/);
  await Promise.all([s.click(),s.click()]);
  assert.equal(s.calls.length,1);
  const verify=s.calls[0];
  assert.equal(verify.url,project+'/auth/v1/verify');
  assert.equal(verify.method,'POST');
  assert.deepEqual(verify.body,{token_hash:token,type:'signup'});
  assert.equal(verify.headers.apikey,'sb_publishable_fixture');
  assert.equal(verify.headers.Authorization,undefined);
  assert.equal(verify.redirect,'error');
  assert.equal(verify.credentials,'omit');
  assert.equal(verify.cache,'no-store');
  assert.equal(verify.referrerPolicy,'no-referrer');
  assert.match(s.root.textContent,/Email confirmed/);
  assert.match(s.root.textContent,/choose Business and select Join company under Invitations/);
  assert(s.find('a').some(a=>a.href==='/sign-in/'));
  const r=fixture(reset);
  assert.equal(r.find('input').length,0);
  assert.match(r.root.textContent,/Reset your password/);
  await r.click();
  assert.deepEqual(r.calls[0].body,{token_hash:token,type:'recovery'});
  checkResetFields(r);
  assert(r.root.textContent.includes(account.email));
  await r.submit('short');
  await r.submit('fictional-password','other-password');
  assert.equal(r.calls.length,1);
  await Promise.all([r.submit(),r.submit()]);
  assert.equal(r.calls.length,2);
  assert.equal(r.calls[1].url,project+'/auth/v1/user');
  assert.equal(r.calls[1].method,'PUT');
  assert.deepEqual(r.calls[1].body,{password:'fictional-password'});
  assert.equal(r.calls[1].headers.Authorization,'Bearer temporary-access');
  assert.equal(r.find('input').length,0);
  assert.match(r.root.textContent,/Password updated/);
  for(const payload of [null,{}, {user:account},{...valid,user:{...account,email_confirmed_at:null}}]){
    const bad=fixture(reset,{responses:[()=>reply(payload)]});
    await bad.click();
    assert.equal(bad.find('input').length,0);
    assert(bad.find('a').some(a=>a.href==='/forgot-password/'));
  }
  const retry=fixture(signup,{responses:[()=>{throw Error('private');},()=>reply({msg:token},403)]});
  await retry.click();
  await retry.click();
  assert.equal(retry.calls.length,2);
  assert(retry.find('a').some(a=>a.href==='/resend/'));
  assert.equal(retry.find('button').length,0);
  const failed=fixture(reset,{responses:[()=>reply(valid),()=>reply({error_code:'weak_password'},422),()=>reply({id:'unknown'})]});
  await failed.click();await failed.submit();
  checkResetFields(failed);
  await failed.submit();
  assert.equal(failed.find('input').length,0);
  assert(!failed.root.textContent.includes('Password updated'));
  const stale=fixture(reset);
  const pending=stale.click();
  stale.events.pagehide();
  await pending;
  assert.equal(stale.find('input').length,0);
  const abandon=fixture(reset);
  await abandon.click();
  abandon.events.pagehide();
  assert.equal(abandon.find('input').length,0);
  assert(!abandon.root.textContent.includes(account.email));
  const expired=fixture(reset);
  await expired.click();
  expired.timers.at(-1)();
  assert.equal(expired.find('input').length,0);
  for (const test of [s,r,retry,failed,stale,abandon,expired]){
    for(const sensitive of [token,valid.access_token,valid.refresh_token,'fictional-password']) {
      assert(!test.root.textContent.includes(sensitive));
      assert(!test.find('a').some(a=>a.href.includes(sensitive)));
    }
  }
  console.log('Website email confirmation and recovery passed, including explicit verification, isolated password saves, private errors, retries, duplicate actions and expiry.');
}
// Run the real DOM handlers in Chrome without directing a request to a live
// account. Each fixture gets its own document and local verification service.
async function browserJourney(kind,width,project,runPage){
  const reset=kind==='reset',host='https://mushavobudget.com';
  const user={id:'fictional',email:'test-'.repeat(11)+'@example.invalid',email_confirmed_at:'2026-12-01T00:00:00Z'};
  const fake={MUSHAVO_CONFIG:{url:project,siteOrigin:host,key:'sb_publishable_fixture'},
    addEventListener:(...args)=>window.addEventListener(...args)};
  fake.top=fake;
  const calls=[],url=new URL(host+'/email/'+kind+'/#token_hash='+'x'.repeat(64));
  const history={replaceState(_a,_b,path){url.href=new URL(path,url);}};
  const fetch=async(path,init)=>{
    calls.push(path);
    if(path.endsWith('/verify'))return Response.json({user,access_token:'temporary'});
    if(path.endsWith('/user')&&init.method==='PUT')return Response.json(user);
    throw Error('Unexpected request');
  };
  const check=(ok,why)=>{if(!ok)throw Error(why);};
  const query=selector=>document.querySelector(selector);
  const tick=()=>new Promise(resolve=>setTimeout(resolve,40));
  const layout=()=>{
    check(document.documentElement.scrollWidth<=width+1,'Layout overflow');
    for(const control of document.querySelectorAll('input:not([hidden]),a,button')){
      const box=control.getBoundingClientRect();
      check(box.width>44&&box.height>=44&&box.left>=0&&box.right<=width+1,'Control is clipped');
    }
  };
  document.documentElement.dataset.theme=width===320?'dark':'light';
  runPage(fake,url,history,fetch);
  check(!url.hash&&!url.search&&!calls.length,'Link used before a click');
  check(query('h1').textContent===(reset?'Reset your password':'Confirm your email'),'Incorrect heading');
  layout();
  const button=query('button');
  button.click();button.click();await tick();
  check(calls.length===1,'Duplicate verification');
  if(reset){
    check(query('strong')?.textContent===user.email,'Incorrect account shown');
    layout();
    const form=query('form');
    const identity=form.elements.email;
    check(form.method==='post'&&identity?.autocomplete==='username'&&identity.value===user.email&&
      identity.readOnly&&identity.hidden&&!identity.getClientRects().length,'Incorrect reset identity hint');
    check(form.elements.password.autocomplete==='new-password'&&form.elements.confirm.autocomplete==='new-password',
      'Incorrect password update hints');
    form.elements.password.value='test-password';
    form.elements.confirm.value='test-mismatch';
    form.requestSubmit();
    check(calls.length===1&&query('[role=alert]').textContent.length>0,'Password mismatch');
    form.elements.confirm.value='test-password';
    form.requestSubmit();await tick();
    check(calls.length===2&&!query('input'),'Password save');
  }
  check(query('h1').textContent===(reset?'Password updated':'Email confirmed'),'Missing completion');
  check(query('a').getAttribute('href')==='/sign-in/','Missing sign in');
  layout();
}

function browserTests(){
  const os=require('node:os'),path=require('node:path');
  const {spawnSync}=require('node:child_process'),{pathToFileURL}=require('node:url');
  const chrome=[process.env.CHROME_BIN,'/usr/bin/google-chrome','/usr/bin/google-chrome-stable','/usr/bin/chromium']
    .find(bin=>bin&&fs.existsSync(bin));
  assert.ok(chrome,'Set CHROME_BIN to a local Chrome executable.');
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'account-email-'));
  try{
    const css=fs.readFileSync('dist/account-email.css','utf8').replace('/assets/inter-latin.woff2',
      pathToFileURL(path.resolve('dist/assets/inter-latin.woff2')).href);
    const cases=[];
    let frames='<!doctype html><meta charset="utf-8"><body><script>window.onmessage=e=>{document.getElementById(e.data.id).textContent=e.data.outcome}</script>';
    for(const kind of ['confirm','reset'])for(const width of [320,1366]){
      const id=kind+width;
      cases.push(id);
      const html='<!doctype html><meta charset="utf-8"><style>'+css+'</style><main id="app"></main><script>'+
        'const done=outcome=>parent.postMessage({id:"'+id+'",outcome},"*");'+
        '('+browserJourney.toString()+')("'+kind+'",'+width+',"'+project+'",function(window,location,history,fetch){'+
          code+'}).then(()=>done("passed")).catch(error=>done(error.message));</script>';
      fs.writeFileSync(path.join(tmp,id+'.html'),html);
      frames+='<output id="'+id+'">pending</output><iframe src="'+id+'.html" width="'+width+'" height="960"></iframe>';
    }
    fs.writeFileSync(path.join(tmp,'index.html'),frames+'</body>');
    const result=spawnSync(chrome,['--headless=new','--no-sandbox','--disable-dev-shm-usage','--disable-gpu',
      '--disable-background-networking','--allow-file-access-from-files','--user-data-dir='+path.join(tmp,'profile'),
      '--window-size=1920,4200','--virtual-time-budget=5000','--dump-dom',pathToFileURL(path.join(tmp,'index.html')).href],
      {encoding:'utf8',timeout:35000,maxBuffer:2*1024*1024});
    assert.equal(result.status,0,result.error?.message||result.stderr);
    for(const id of cases){
      const output=new RegExp('<output id="'+id+'">([^<]*)</output>').exec(result.stdout)?.[1];
      assert.equal(output,'passed','Account link '+id+' in Chrome. '+output);
    }
    console.log('Chrome verified browser confirmation and reset under both light and dark themes at 320 and 1366px.');
  }finally{
    fs.rmSync(tmp,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  }
}
run().then(()=>{if(process.env.GITHUB_ACTIONS==='true')browserTests();})
  .catch(error=>{console.error(error);process.exitCode=1;});

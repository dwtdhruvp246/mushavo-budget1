'use strict';

// Controls 6–9, 10–18, 23–28, 58–59. Exercise the real forms with synthetic
// values. Chrome's native password chooser and account sync need a device test.
const assert=require('node:assert/strict');
const fs=require('node:fs'), os=require('node:os'), path=require('node:path'), vm=require('node:vm');
const {pathToFileURL}=require('node:url');
const {spawnSync}=require('node:child_process');
const modules=['runtime','currency-data','currency-core','currencies','auth'];
const asset=name=>path.join(__dirname,'../dist',name);
const profile={id:'fixture',email:'second@example.invalid'};

// A quick, explicit rendering check for local machines without Chrome. CI
// always runs the full interaction test below with no fallback to this mode.
if(process.argv.includes('--render-only')){
  const ctx=vm.createContext({document:{querySelector(){},addEventListener(){}},window:{},navigator:{language:'en'},
    location:{search:''},localStorage:{getItem(){return null;},setItem(){}},URLSearchParams,profile});
  for(const file of modules)vm.runInContext(fs.readFileSync(asset(file+'.js'),'utf8'),ctx);
  vm.runInContext("setSession({access_token:'fixture-session',user:profile})",ctx);
  for(const mode of ['login','signup','reset']){
    const html=ctx.authPage(mode);
    assert.match(html,/<form [^>]*method="post"/i);
    assert.equal((html.match(/autocomplete="username"/g)||[]).length,1);
    assert.equal((html.match(/autocomplete="current-password"/g)||[]).length,mode==='login'?1:0);
    assert.equal((html.match(/autocomplete="new-password"/g)||[]).length,mode==='login'?0:2);
    if(mode==='reset')assert.ok(html.includes(profile.email));
  }
  console.log('Website credential form rendering passed. No browser interactions tested in render-only mode.');
  process.exit(0);
}

async function exercise(profile){
  const check=(ok,label)=>{if(!ok)throw Error(label);};
  const visible=el=>el.getClientRects().length>0&&getComputedStyle(el).visibility==='visible';
  const secrets=Array.from({length:4},()=>crypto.randomUUID());
  let signins=0,signups=0,resets=0,redirect,unexpected=false;
  const signedIn={access_token:'fixture-session',user:profile};
  window.fetch=async(url,opts)=>{
    const {origin,pathname,search}=new URL(url);
    const body=JSON.parse(opts.body||'{}');
    check(origin==='https://fixture.invalid'&&!secrets.some(v=>url.includes(v)),'Unexpected request destination');
    if(pathname==='/auth/v1/token'&&search==='?grant_type=password'&&opts.method==='POST'){
      signins++;
      check(Object.keys(body).length===2&&!opts.headers.Authorization,'Invalid login body or existing session sent');
      if(signins===1){
        check(body.email==='first@example.invalid'&&body.password===secrets[0],'First selection changed');
        return Response.json({message:'Fixture login declined'},{status:400});
      }
      check(body.email===profile.email&&body.password===secrets[1],'Old selection reused');
      return Response.json(signedIn);
    }
    if(pathname==='/rest/v1/rpc/app_access'){
      check(opts.headers.Authorization==='Bearer fixture-session','Unexpected session');
      return Response.json({customer:true});
    }
    if(pathname==='/rest/v1/rpc/public_plan_comparison')return Response.json({plans:[{plan:'Free',available:true}],prices:[]});
    if(pathname==='/auth/v1/settings')return Response.json({mailer_autoconfirm:true});
    if(pathname==='/auth/v1/signup'&&opts.method==='POST'){
      signups++;
      check(body.email==='new@example.invalid'&&body.password===secrets[2]&&!('confirm' in body),'Wrong signup payload');
      return Response.json({id:'awaiting-confirmation'});
    }
    if(pathname==='/auth/v1/user'&&opts.method==='PUT'){
      resets++;
      check(opts.headers.Authorization==='Bearer fixture-session'&&Object.keys(body).length===1&&
        body.password===secrets[3],'Reset must use the verified session and only send the new password');
      return Response.json(profile);
    }
    unexpected=true;
    throw Error('Unexpected request');
  };
  function show(mode){
    root.innerHTML=authPage(mode);
    const f=root.querySelector('form');
    check(document.forms.length===1&&f.method==='post'&&f.autocomplete!=='off'&&f.dataset.form===mode,'Form semantics '+mode);
    const {email,password,confirm}=f.elements;
    check(f.querySelectorAll('[autocomplete=username]').length===1&&email.autocomplete==='username'&&email.type==='email','Username hint '+mode);
    check(password.autocomplete===(mode==='login'?'current-password':'new-password'),'Password hint '+mode);
    if(mode==='reset')check(email.readOnly&&!visible(email)&&email.value===profile.email,'Recovery identity');
    if(mode!=='login')check(confirm.autocomplete==='new-password'&&confirm.type==='password'&&visible(confirm),'Confirmation hint '+mode);
    for(const field of mode==='reset'?[password]:[email,password]){
      field.focus();
      check(field.id&&field.labels.length&&visible(field)&&document.activeElement===field,'Unusable credential field '+mode);
    }
    check(password.type==='password'&&f.querySelector('button[type=submit]'),'Unmasked password or missing submit '+mode);
    return f;
  }
  // Capture the real post-login destination without navigating the fixture.
  for(const mode of ['login','signup','reset']){
    const save=pageForms.get(mode);
    pageForms.set(mode,async(...args)=>{redirect=(await save(...args))?.redirectTo;});
  }
  async function submit(f){
    redirect=null;
    const button=f.querySelector('button[type=submit]');
    check(f.checkValidity()&&!button.disabled,'Invalid test form');
    f.requestSubmit();
    for(let i=0;i<100&&button.disabled;i++)await new Promise(done=>setTimeout(done,10));
    check(!button.disabled&&!unexpected,'Submit did not finish');
    for(const value of secrets){
      check(![location.href,JSON.stringify(localStorage),JSON.stringify(sessionStorage),root.innerHTML]
        .some(text=>text.includes(value)),'Password leaked into the page or storage');
    }
  }
  // Autofill can replace both values without a single keypress or change event.
  let f=show('login');
  f.elements.email.value='first@example.invalid';
  f.elements.password.value=secrets[0];
  await submit(f);
  check(signins===1&&!session&&!redirect&&f.isConnected&&f.textContent.includes('Fixture login declined'),'Failed login must stay retryable');
  f.elements.email.value=profile.email;
  f.elements.password.value=secrets[1];
  await submit(f);
  check(signins===2&&session?.user.email===profile.email&&redirect==='/workspace','Second credential selection failed');

  f=show('reset');
  f.elements.password.value=secrets[3];
  f.elements.confirm.value=secrets[2];
  await submit(f);
  check(!resets&&!redirect&&!f.querySelector('.error').hidden,'Mismatched recovery confirmation');
  f.elements.confirm.value=secrets[3];
  setSession({access_token:'different-session',user:{id:'different',email:'different@example.invalid'}});
  await submit(f);
  check(!resets&&!redirect&&!f.querySelector('.error').hidden,'Old form could reset another account');
  setSession(signedIn);
  f=show('reset');
  f.elements.password.value=f.elements.confirm.value=secrets[3];
  await submit(f);
  check(resets===1&&redirect==='/workspace','Password update failed');
  setSession(null);
  f=show('signup');
  f.elements.name.value='Test customer';
  f.elements.email.value='new@example.invalid';
  f.elements.password.value=f.elements.confirm.value=secrets[2];
  await submit(f);
  check(signups===1&&!root.querySelector('input[type=password]')&&!session,'Signup did not finish');
  for(const mode of ['forgot','resend']){
    root.innerHTML=authPage(mode);
    check(!root.querySelector('input[type=password]'),'Email-only form requests a password');
  }
}

const chrome=[process.env.CHROME_BIN,'/usr/bin/google-chrome','/usr/bin/google-chrome-stable','/usr/bin/chromium']
  .find(file=>file&&fs.existsSync(file));
assert.ok(chrome,'Set CHROME_BIN to an installed Chrome executable.');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'credential-forms-'));
try{
  const file=path.join(dir,'test.html'),url=name=>pathToFileURL(asset(name)).href;
  const body='<!doctype html><meta charset="utf-8">'+
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src file: \'unsafe-inline\'; style-src file: \'unsafe-inline\'; font-src file:; img-src file: data:; form-action \'none\'">'+
    ['style','public','mushavo','theme'].map(name=>'<link rel="stylesheet" href="'+url(name+'.css')+'">').join('')+
    '<body data-surface="auth"><div id="app"></div><dialog id="dialog"></dialog><output id="out">pending</output>'+
    '<script>window.MUSHAVO_CONFIG={url:"https://fixture.invalid",key:"fictional",siteOrigin:"https://fixture.invalid"}</script>'+
    ['unsaved-work',...modules].map(name=>'<script src="'+url(name+'.js')+'"></script>').join('')+
    '<script>const report=s=>document.querySelector("#out").textContent=s;('+exercise.toString()+')('+JSON.stringify(profile)+
    ').then(()=>report("passed")).catch(e=>report(e.message));</script>';
  fs.writeFileSync(file,body);
  const result=spawnSync(chrome,['--headless=new','--no-sandbox','--disable-dev-shm-usage','--disable-gpu',
    '--disable-background-networking','--allow-file-access-from-files','--user-data-dir='+path.join(dir,'profile'),
    '--window-size=390,850','--virtual-time-budget=6000','--dump-dom',pathToFileURL(file).href],
    {encoding:'utf8',timeout:30000,maxBuffer:1024*1024});
  assert.equal(result.status,0,result.error?.message||'Chrome could not run the credential fixture');
  const outcome=result.stdout.match(/<output id="out">([^<]*)<\/output>/)?.[1];
  assert.equal(outcome,'passed','Website credentials: '+outcome);
  console.log('Chrome verified username and password hints, retry, switching fixture accounts, signup and verified password reset.');
}finally{fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});}

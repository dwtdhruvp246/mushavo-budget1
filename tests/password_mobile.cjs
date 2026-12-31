'use strict';

// Run against either the source or the four assets extracted from a signed
// APK. Drive genuine Chrome input events. Only the Android bridge and the
// app services are fakes. No password provider, network or account is used.
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {pathToFileURL}=require('node:url');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const {setTimeout:delay}=require('node:timers/promises');
const assets=process.argv[2] || path.resolve(__dirname,'../android-credentials/web');
assert.ok(path.isAbsolute(assets),'Supply the absolute path to the Android web assets');
const url=file=>pathToFileURL(path.join(assets,file)).href;

function fixture(){
  const first={email:'one@example.invalid',password:crypto.randomUUID()};
  const second={email:'two@example.invalid',password:crypto.randomUUID()};
  const changed={...second,password:crypto.randomUUID()};
  const same=(a,b)=>a?.email===b.email && a?.password===b.password;
  const identity=email=>({id:'fixture-id',email,email_confirmed_at:'fixture-date'});
  const signed=email=>({access_token:'fixture-token',user:identity(email)});
  const listeners={},query=s=>document.querySelector(s);
  const tick=()=>new Promise(resolve=>setTimeout(resolve,0));
  const test=window.test={first,second,changed,same,query,tick,choices:0,saves:[],logins:[],registrations:0,updates:0,
    failed:false,mode:'',choice:{},guards:0};
  const fail=()=>{test.failed=true;};
  window.addEventListener('error',fail);
  window.addEventListener('unhandledrejection',fail);
  window.fetch=async()=>{fail();throw Error('Unexpected network request');};
  // Never output passwords or serialized web views, even on test failure.
  const clean=value=>![first,second,changed].some(c=>value.includes(c.password));
  for(const name of ['log','info','warn','error','debug','trace','table']){
    console[name]=(...args)=>{if(!clean(JSON.stringify(args)))fail();};
  }
  const plugin={
    async choose(){
      test.choices++;
      if(test.choice==='pending')return new Promise(resolve=>test.resolve=resolve);
      if(test.choice==='unavailable')throw Error('Provider unavailable');
      return test.choice;
    },
    async save(pair){
      if(Object.keys(pair).sort().join()!=='email,password')fail();
      test.saves.push({...pair});
      if(test.mode==='decline')throw Error('Save declined');
    }
  };
  Object.assign(window,{
    Capacitor:{isNativePlatform:()=>true,Plugins:{App:{addListener(name,fn){listeners[name]=fn;}},MushavoPasswords:plugin}},
    mobileTransport:{async requireNativeBuild(){test.guards++;if(test.mode==='guard')throw Error('Build unavailable');}},
    root:query('#app'),dlg:query('#dialog'),session:null,safe:String,appVersion:()=>'fixture',pageForms:new Map(),
    // The native session controller opens the signed-in workspace in place.
    // Keep the fixture on its local file and observe which identity enters it.
    userAccounts:{resume:()=>''},
    savedSession:{
      isCurrent:id=>!!id && id===session?.user?.id,
      async signOut(){
        test.signouts++;
        setSession(null);
        root.replaceChildren();
      }
    },
    loc:()=>session?.user?'/workspace':'/app.html',isWorkspaceRoute:()=>!!session?.user,
    workspace(){test.opened.push(session?.user?.id);},
    setSession(value){window.session=value;},landingPath:()=>'/workspace',
    async checkAccess(candidate){
      if(test.mode==='blocked')throw Error('Denied');
      const access={customer:true,staff_mfa_required:test.mode==='mfa'};
      setSession({...candidate,appAccess:access});
      return access;
    },
    q:name=>'/rest/v1/'+name,currencies:new Set(['USD']),defaultBudgetingCurrency:'USD',
    currencyPreferencesFields:()=>'<input type="hidden" name="currency" value="USD">',budgetingCurrencyCodes:()=>['USD'],
    async api(route,{body,method,token}){
      if(route==='/auth/v1/token?grant_type=password' && method==='POST' && token===null){
        test.logins.push({...body});
        if(test.mode==='invalid')throw Object.assign(Error('Rejected'),{status:400,code:'invalid_credentials'});
        return signed(test.mode==='mismatch'?first.email:body.email);
      }
      if(route==='/rest/v1/rpc/public_plan_comparison')return {plans:[{plan:'Free',available:true}],prices:[]};
      if(route.startsWith('/auth/v1/signup?') && method==='POST' && same(body,changed)){
        test.registrations++;
        return test.mode==='verified'?signed(changed.email):{id:'pending'};
      }
      if(route==='/auth/v1/verify' && method==='POST' && body.type==='recovery')return signed(changed.email);
      if(route==='/auth/v1/user' && method==='PUT' && token==='fixture-token' &&
         Object.keys(body).join()==='password' && body.password===changed.password){
        test.updates++;
        return identity(test.mode==='mismatch'?first.email:changed.email);
      }
      fail();
      throw Error('Unexpected API request');
    }
  });
  const form=()=>query('#mobile-login');
  const fields=()=>form().elements;
  const submit=f=>pageForms.get(f.dataset.form)(f.dataset.form,Object.fromEntries(new FormData(f)),f);
  Object.assign(test,{
    clean:()=>!test.failed && [location.href,document.body.innerHTML,JSON.stringify(localStorage),JSON.stringify(sessionStorage)].every(clean),
    start(choice={},mode=''){
      setSession(null);
      phoneForms.clear();
      phoneEmail.clear();
      Object.assign(test,{choice,mode,choices:0,guards:0,saves:[],logins:[],opened:[],signouts:0});
      showPhoneLogin();
    },
    filled(pair){
      const {email,password}=fields();
      return email.value===pair.email && password.value===pair.password && password.type==='password';
    },
    empty:()=>fields().email.value==='' && fields().password.value==='',
    type(pair){
      for(const key of ['email','password']){
        const input=fields()[key];
        if(input.value===pair[key])continue;
        input.value=pair[key];
        input.dispatchEvent(new Event('input',{bubbles:true}));
      }
    },
    async login(pair,save=false){
      const f=form(),rejected=['invalid','blocked'].includes(test.mode);
      let result;
      try{result=await submit(f);}catch(e){
        if(!rejected || !['Denied','Check your email address and password.'].includes(e.message))throw e;
      }
      return test.logins.length===1 && same(test.logins[0],pair) && !f.hasAttribute('aria-busy') &&
        (rejected?!result && !session && !test.opened.length:
          !!result && !result.redirectTo && session?.user && !f.elements.password.value &&
          document.body.dataset.surface==='workspace' && test.opened.length===1 && test.opened[0]===session.user.id) &&
        (save?test.saves.length===1 && same(test.saves[0],pair):!test.saves.length);
    },
    async signup(verified){
      test.start({},verified?'verified':'pending');
      const before=test.registrations;
      await phoneForms.open('signup');
      const f=query('[data-form=phone-signup]');
      if(f.elements.email.autocomplete!=='username' || f.querySelectorAll('[autocomplete=new-password]').length!==2)return false;
      f.elements.name.value='Example';
      f.elements.email.value=changed.email;
      f.elements.password.value=f.elements.confirm.value=changed.password;
      await submit(f);
      return !session && test.registrations===before+1 &&
        (verified?test.saves.length===1 && same(test.saves[0],changed):!test.saves.length);
    },
    async reset(mismatch){
      test.start({},mismatch?'mismatch':'');
      const before=test.updates;
      phoneEmail.ready();
      listeners.appUrlOpen({url:'https://mushavobudget.com/email/reset/#token_hash='+crypto.randomUUID()});
      query('#mb-email form').requestSubmit();
      await tick();
      const f=query('#mb-email form');
      const email=f.elements.email;
      if(!email.hidden || !email.readOnly || email.value!==changed.email || email.autocomplete!=='username' ||
         f.querySelectorAll('[autocomplete=new-password]').length!==2)return false;
      f.elements.password.value=f.elements.confirm.value=changed.password;
      f.requestSubmit();
      await tick();
      return !session && test.updates===before+1 &&
        (mismatch?!test.saves.length:test.saves.length===1 && same(test.saves[0],changed) &&
          query('#mb-email-title').textContent==='Password updated');
    }
  });
}

// The debugging pipe stays local to the isolated Chrome child process. Only
// selector coordinates and pass/fail flags are returned by the fixture.
async function run(){
  const chrome=[process.env.CHROME_BIN,'/usr/bin/google-chrome','/usr/bin/google-chrome-stable','/usr/bin/chromium']
    .find(file=>file && fs.existsSync(file));
  assert.ok(chrome,'Set CHROME_BIN to an installed Chrome executable');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'password-mobile-'));
  const html=path.join(dir,'mobile.html');
  fs.writeFileSync(html,'<!doctype html><meta charset="utf-8">'+
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src file: \'unsafe-inline\'; style-src file: \'unsafe-inline\'; img-src data:; form-action \'none\'">'+
    '<link rel="stylesheet" href="'+url('mobile.css')+'"><style>*{box-sizing:border-box}</style>'+
    '<body class="android-pilot"><div id="app"></div><dialog id="dialog"></dialog><div id="connection"></div>'+
    '<script>('+fixture.toString()+')()</script>'+
    ['account-forms','account-links','mobile'].map(n=>'<script src="'+url(n+'.js')+'"></script>').join(''));
  const child=spawn(chrome,['--headless=new','--no-sandbox','--disable-dev-shm-usage','--disable-gpu',
    '--disable-background-networking','--disable-sync','--no-first-run','--allow-file-access-from-files',
    '--user-data-dir='+path.join(dir,'profile'),'--window-size=390,850','--remote-debugging-pipe','about:blank'],
    {stdio:['ignore','ignore','ignore','pipe','pipe']});
  let seq=0,sessionId,buffer='',waiting,loaded=false;
  const stop=()=>waiting?.reject(Error('Chrome exited while running the Android credential test'));
  child.on('exit',stop).on('error',stop);
  child.stdio[3].on('error',stop);
  child.stdio[4].setEncoding('utf8').on('data',chunk=>{
    buffer+=chunk;
    let i;
    while((i=buffer.indexOf('\0'))!==-1){
      const reply=JSON.parse(buffer.slice(0,i));
      buffer=buffer.slice(i+1);
      if(reply.method==='Page.loadEventFired' && reply.sessionId===sessionId)loaded=true;
      if(reply.id!==seq || !waiting)continue;
      if(reply.error)waiting.reject(Error('Chrome rejected '+waiting.method));
      else waiting.resolve(reply.result);
    }
  });
  async function command(method,params={}){
    let timer;
    try{
      return await new Promise((resolve,reject)=>{
        waiting={resolve,reject,method};
        timer=setTimeout(()=>reject(Error('Chrome timed out on '+method)),10000);
        child.stdio[3].write(JSON.stringify({id:++seq,method,params,sessionId})+'\0');
      });
    }finally{clearTimeout(timer);waiting=null;}
  }
  async function evaluate(expression,label){
    const reply=await command('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
    assert.ok(!reply.exceptionDetails,label+' threw an exception');
    return reply.result.value;
  }
  async function check(label,action){
    const expression='(async t=>{const ok=await ('+action.toString()+')(t);return !!ok && t.clean()})(window.test)';
    assert.equal(await evaluate(expression,label),true,label);
  }
  async function tap(selector){
    const point=await evaluate('(()=>{const el=document.querySelector('+JSON.stringify(selector)+');'+
      'el.scrollIntoView({block:"center",behavior:"instant"});const r=el.getBoundingClientRect();'+
      'return r.width && r.height && {x:r.x+r.width/2,y:r.y+r.height/2}})()',selector);
    assert.ok(point,'Missing control '+selector);
    for(const type of ['mousePressed','mouseReleased']){
      await command('Input.dispatchMouseEvent',{type,button:'left',clickCount:1,...point});
    }
  }
  try{
    const {targetId}=await command('Target.createTarget',{url:'about:blank'});
    ({sessionId}=await command('Target.attachToTarget',{targetId,flatten:true}));
    await command('Page.bringToFront');
    await command('Page.enable');
    loaded=false;
    await command('Page.navigate',{url:pathToFileURL(html).href});
    for(let i=0;i<200 && !loaded;i++)await delay(30);
    assert.ok(loaded,'Chrome did not load the Android credential test');
    await check('Only trusted taps can open the chooser',t=>{
      t.start();
      t.query('#email').click();
      return !t.choices && !t.guards && t.query('#email').autocomplete==='username' &&
        t.query('#password').autocomplete==='current-password';
    });
    await tap('#email');
    await tap('#password');
    await check('Cancellation leaves both fields available without reopening',t=>{
      t.choice=t.first;
      return t.choices===1 && t.guards===1 && t.empty() && !t.query('#use-saved-password').disabled;
    });
    await tap('#reveal');
    await tap('#use-saved-password');
    await check('Retry masks the chosen password without submitting',t=>{
      t.choice=t.second;
      return t.choices===2 && t.filled(t.first) && !t.logins.length;
    });
    await tap('#use-saved-password');
    await check('Switch accounts without an unnecessary save',t=>t.choices===3 && t.filled(t.second) && t.login(t.second));
    await check('Prepare password tap',t=>{t.start(t.second);return t.empty();});
    await tap('#password');
    await check('Editing a selected password offers the corrected pair',t=>{
      if(!t.filled(t.second))return false;
      t.type(t.changed);
      return t.login(t.changed,true);
    });
    await check('Prepare provider failure',t=>{t.start('unavailable','decline');return t.empty();});
    await tap('#email');
    await check('Provider failure and declining save allow manual login',t=>{
      if(!t.empty() || t.choices!==1)return false;
      t.type(t.changed);
      return t.login(t.changed,true);
    });
    for(const mode of ['invalid','blocked','mfa','mismatch','guard']){
      await evaluate('test.start({},'+JSON.stringify(mode)+')','Prepare manual login');
      await check('No save for '+mode,t=>{t.type(t.changed);return t.login(t.changed);});
    }
    await check('Prepare pending chooser',t=>{t.start('pending');return t.empty();});
    await tap('#email');
    await check('A late choice cannot overwrite typing',async t=>{
      t.type(t.changed);
      t.resolve(t.first);
      await t.tick();
      return t.filled(t.changed) && !t.logins.length;
    });
    await check('Prepare app lock',t=>{t.start('pending');return t.empty();});
    await tap('#password');
    await check('A choice returned while locked waits for unlock',async t=>{
      window.phoneLock={blocked:()=>true};
      t.resolve(t.second);
      await t.tick();
      if(!t.empty())return false;
      delete window.phoneLock;
      document.dispatchEvent(new Event('phone-access-ready'));
      await t.tick();
      return t.filled(t.second) && !t.logins.length;
    });
    await check('Unconfirmed registration never saves',t=>t.signup(false));
    await check('Confirmed registration offers a save',t=>t.signup(true));
    await check('Account mismatch never saves a reset',t=>t.reset(true));
    await check('Verified password update offers the new pair',t=>t.reset(false));
    await check('Prepare sign-out race',t=>{t.start('pending');return t.empty();});
    await tap('#email');
    await check('Logout invalidates pending choice',async t=>{
      const old=t.query('#mobile-login');
      await mobileSignOut();
      t.resolve(t.second);
      await t.tick();
      return t.signouts===1 && !old.isConnected && !old.elements.password.value && !session && !t.saves.length && !t.logins.length;
    });
    console.log('Chrome verified Android password interactions with a simulated password provider.');
  }finally{
    if(child.exitCode===null && child.signalCode===null){
      // Let Chrome finish writing its temporary profile before removing it.
      const ended=once(child,'close');
      const stopTimer=setTimeout(()=>child.kill('SIGKILL'),5000);
      sessionId=undefined;
      try {
        await command('Browser.close').catch(()=>{});
        await ended;
      } finally { clearTimeout(stopTimer); }
    }
    await fs.promises.rm(dir,{recursive:true,force:true,maxRetries:10,retryDelay:150});
  }
}
run().catch(e=>{console.error(e.message);process.exitCode=1;});

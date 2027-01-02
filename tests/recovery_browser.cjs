'use strict';

// Controls 6–28, 58–59, 65–76, 79–80, 119. Chrome loads the built
// website on loopback. No real mailbox, credentials or external transport.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const http=require('node:http');
const execute=require('node:util').promisify(require('node:child_process').execFile);
const dist=path.resolve(__dirname,'../dist');

function configure(){
  window.MUSHAVO_CONFIG={url:'https://fixture.invalid',key:'fixture-only',siteOrigin:location.origin,
    dualAccounts:true,businessOnboarding:true};
  window.fetch=async(url,options={})=>{
    const state=parent.state;
    const fail=label=>{state.problem=label;throw Error(label);};
    if(url!=='https://fixture.invalid/functions/v1/password-recovery'||options.headers?.Authorization||
       options.method!=='POST')fail('Unexpected API call');
    const body=JSON.parse(options.body);
    state.calls.push(body.action);
    if(body.email!==state.email)fail('Reset address changed');
    if(body.action==='request')return Response.json({accepted:true},{status:202});
    if(body.action==='verify')return Response.json(body.code==='001234'?{grant:state.grant}:{invalid:true});
    if(body.action!=='reset'||body.grant!==state.grant||body.password!==state.password)fail('Reset proof lost');
    return Response.json({updated:true,notified:true});
  };
}
async function exercise(){
  const check=(ok,label)=>{if(!ok)throw Error(label);};
  for(const width of [320,900]){
    localStorage.clear();sessionStorage.clear();
    const state=window.state={email:'employee@example.invalid',grant:'a'.repeat(64),password:'only-for-this-fixture',calls:[]};
    const frame=document.createElement('iframe');
    frame.style.cssText='width:'+width+'px;height:800px;border:0';
    frame.src='/forgot-password/';
    document.body.append(frame);
    const find=selector=>frame.contentDocument?.querySelector(selector);
    const form=()=>find('[data-recovery] form');
    const fit=()=>check(frame.contentDocument.documentElement.scrollWidth<=frame.contentWindow.innerWidth+1,
      'Recovery page overflow');
    async function until(run,label){
      for(let i=0;i<300;i++){
        if(state.problem)throw Error(state.problem);
        if(run())return;
        await new Promise(r=>setTimeout(r,10));
      }
      throw Error(label);
    }
    await until(()=>form()?.elements.email,'Request form unavailable');
    await frame.contentDocument.fonts.ready;
    fit();
    form().elements.email.value=state.email;
    form().requestSubmit();
    form().requestSubmit();
    await until(()=>form()?.elements.code,'Code screen missing');
    fit();
    check(find('[data-recovery-resend]').disabled && find('[data-recovery]').textContent.includes('e***@example.invalid'),
      'Email not masked or cooldown missing');
    check(form().elements.code.autocomplete==='one-time-code','OTP autofill unavailable');
    form().elements.code.value='999999';
    form().requestSubmit();
    await until(()=>!find('[data-recovery] .error').hidden,'Incorrect code accepted');
    form().elements.code.value='001234';
    form().requestSubmit();
    await until(()=>form()?.elements.password,'Password form missing');
    fit();
    form().elements.password.value=state.password;
    form().elements.confirm.value='wrong-password';
    form().requestSubmit();
    check(!find('[data-recovery] .error').hidden && !state.calls.includes('reset'),'Mismatched passwords accepted');
    form().elements.confirm.value=state.password;
    form().requestSubmit();
    await until(()=>find('[data-recovery] h1')?.textContent==='Password updated','Password change did not finish');
    fit();
    check(state.calls.join(',')==='request,verify,verify,reset','An operation was duplicated');
    check(find('[data-recovery] a[href="/sign-in/"]') && !form(),'Reset did not return to sign-in');
    const saved=JSON.stringify([localStorage,sessionStorage,frame.contentWindow.location.href,find('[data-recovery]').innerHTML]);
    for(const privateValue of [state.email,state.password,state.grant,'001234'])
      check(!saved.includes(privateValue),'Private recovery input persisted');
    frame.remove();
  }
}

(async()=>{
  const chrome=[process.env.CHROME_BIN,'/usr/bin/google-chrome','/usr/bin/chromium'].find(f=>f&&fs.existsSync(f));
  assert.ok(chrome,'Set CHROME_BIN to Chrome or Chromium.');
  const allowed=new Set(['theme.js','style.css','public.css','mushavo.css','theme.css','section-headers.css',
    'unsaved-work.js','runtime.js','public-content.js','auth.js','recovery.js','public-motion.js','boot.js','section-headers.js',
    'assets/mushavo-m-budget.png','assets/inter-latin.woff2','forgot-password/index.html']);
  const mime={'.woff2':'font/woff2','.js':'application/javascript','.css':'text/css','.png':'image/png','.html':'text/html'};
  const server=http.createServer((req,res)=>{
    const route=new URL(req.url,'http://127.0.0.1').pathname;
    res.setHeader('Content-Security-Policy',"default-src 'self'; connect-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; form-action 'none'");
    res.setHeader('Content-Type','text/html; charset=utf-8');
    res.setHeader('Cache-Control','no-store');
    if(route==='/')return res.end('<!doctype html><body><output id="result">pending</output><script>'+
      'const done=v=>document.querySelector("output").textContent=v;('+exercise.toString()+')().then(()=>done("passed"),e=>done(e.message))</script>');
    if(route==='/config.js'){
      res.setHeader('Content-Type','application/javascript');
      return res.end('('+configure.toString()+')()');
    }
    const file=route==='/forgot-password/'?'forgot-password/index.html':route.slice(1);
    if(!allowed.has(file)){res.statusCode=404;return res.end();}
    res.setHeader('Content-Type',mime[path.extname(file)]);
    res.end(fs.readFileSync(path.join(dist,file)));
  });
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'recovery-browser-'));
  try{
    await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
    const {stdout}=await execute(chrome,['--headless=new','--no-sandbox','--disable-dev-shm-usage','--disable-gpu',
      '--disable-background-networking','--no-first-run','--user-data-dir='+dir,'--window-size=960,900',
      '--virtual-time-budget=15000','--dump-dom','http://127.0.0.1:'+server.address().port+'/'],
      {timeout:40000,maxBuffer:1024*1024});
    const outcome=stdout.match(/<output id="result">([^<]*)<\/output>/)?.[1];
    assert.equal(outcome,'passed','Recovery in Chrome. '+outcome);
    console.log('Chrome verified recovery at 320px and 900px, including duplicate requests, leading zeroes, mismatches and private state.');
  } finally {
    server.close();fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  }
})().catch(error=>{console.error(error.message);process.exitCode=1;});

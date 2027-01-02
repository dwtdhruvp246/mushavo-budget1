'use strict';

// Controls 6–28, 41–47, 58–59, 65–76, 79–80, 119.
// The loopback server serves the built join page and the shipped scripts.
// Its only config is a fictional identity service with no outbound transport.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const http=require('node:http');
const {chromium}=require('playwright');
const dist=path.resolve(__dirname,'../dist');

function configure(){
  window.MUSHAVO_CONFIG={url:'https://fixture.invalid',key:'test',siteOrigin:location.origin,
    dualAccounts:true,businessOnboarding:true};
  window.fetch=async(url,opts={})=>{
    const {state}=parent,uri=new URL(url),name=uri.pathname.split('/').pop();
    const bad=label=>{state.problem=label;throw Error(label);};
    if(uri.origin!=='https://fixture.invalid'||location.hash||url.includes(state.ticket))bad('Unexpected request or exposed fragment');
    const body=JSON.parse(opts.body||'{}'),auth=opts.headers.Authorization;
    const send=value=>Response.json(value);
    state.calls.push(name);
    if(name==='company_invitation_preview'){
      if(auth || body.p_token!==state.ticket)bad('Wrong invitation or session');
      return send(state.offer);
    }
    if(name==='settings')return send({mailer_autoconfirm:false});
    if(name==='signup'){
      if(state.existing || auth || body.email!==state.email || body.data.full_name!=='A. Example' ||
         body.data.business_signup!=='join' || !body.data.signup_agreement?.terms || !body.data.signup_agreement?.privacy ||
         body.data.signup_price || body.data.role || !body.code_challenge)bad('Incorrect account registration');
      return send({id:state.user.id});
    }
    if(name==='token'){
      if(auth || body.email!==state.email || !state.verified || uri.search!=='?grant_type=password')
        bad('Wrong employee sign in');
      return send({access_token:'fresh',refresh_token:'fresh-refresh',expires_at:4102444800,user:state.user});
    }
    if(name==='request_company_mailbox_code'||name==='verify_company_mailbox_code'){
      if(!state.challenge || state.accepted || auth!=='Bearer fresh'||body.p_token!==state.ticket)
        bad('Unrequested verification or changed session');
      if(name==='request_company_mailbox_code'){
        state.sent=true;
        return send({requested:true});
      }
      if(!state.sent)bad('Verification attempted without code request');
      state.proof=body.p_code==='024681';
      return send({verified:state.proof});
    }
    if(name==='answer_company_invitation'){
      if(auth!=='Bearer fresh'||body.p_token!==state.ticket||!body.p_accept||!body.p_consent||state.accepted)
        bad('Missing approval or duplicate response');
      if(state.challenge && !state.proof)return Response.json({code:'MB428'},{status:400});
      state.accepted=true;
      return send({workspace_id:state.offer.workspace_id,status:'Accepted'});
    }
    if(name==='app_access'||name==='account_context'){
      if(!state.accepted || !['Bearer fresh','Bearer previous'].includes(auth))bad('Unexpected profile check');
      if(name==='app_access')return send({customer:true});
      return send({user_id:state.user.id,account_type:state.existing?'legacy':'business',
        ...(state.existing?{workspace_profiles:['personal','business']}:{})});
    }
    if(name==='logout' && uri.search==='?scope=local' && auth==='Bearer fresh' && state.existing)return send({});
    bad('Unexpected API method '+name);
  };
}

async function exercise(){
  const check=(ok,message)=>{if(!ok)throw Error(message);};
  async function until(run,label){
    for(let i=0;i<750;i++){
      if(window.state.problem)throw Error(window.state.problem);
      if(run())return;
      await new Promise(done=>setTimeout(done,10));
    }
    throw Error(label);
  }
  for(const mode of ['new','existing','mailbox']){
    const existing=mode!=='new',challenge=mode==='mailbox';
    localStorage.clear();sessionStorage.clear();
    const email='employee@example.invalid',user={id:'customer',email};
    const offer={workspace_id:'a0100000-1111-4222-8333-000000000001',
      workspace_name:'Acme & <em>Trading</em>',email,role:'Reviewer',initials:'AC',accent:'teal',expires_at:'2099-01-01'};
    const state=window.state={ticket:'a'.repeat(64),existing,challenge,email,user,offer,calls:[],verified:existing};
    const key='mb.account.v2.'+user.id;
    if(existing)localStorage.setItem(key,JSON.stringify({user,accountType:'personal',appAccess:{customer:true},
      access_token:'previous',refresh_token:'previous-refresh',expires_at:4102444800}));
    const frame=document.createElement('iframe');
    frame.style.cssText='width:320px;height:780px;border:0';
    frame.src='/join-company/#invite='+state.ticket;
    document.body.append(frame);
    const find=selector=>frame.contentDocument?.querySelector(selector);
    const form=()=>find('#company-join');
    const fit=()=>check(frame.contentDocument.documentElement.scrollWidth<=frame.contentWindow.innerWidth+1,
      'Invitation overflows a 320px viewport');
    await until(()=>form()&&!find('button:disabled'),'Missing invitation form');
    await frame.contentDocument.fonts.ready;
    fit();
    check(!frame.contentWindow.location.hash && find('h1').textContent.includes(offer.workspace_name) &&
      !find('em') && find('[data-accent=teal]'),'Unsafe company label or URL');
    check(form().elements.email.readOnly && form().elements.email.value===email,'Invited address must be locked');
    const pass='test password 123';
    if(!existing){
      check(form().elements.full_name && !form().elements.currency && !form().elements.plan,'Unexpected signup fields');
      form().elements.full_name.value=' A. Example ';
      form().elements.password.value=pass;
      form().elements.confirm.value='different';
      form().requestSubmit();
      check(find('[role=alert]').textContent && !state.calls.includes('signup'),'Password mismatch accepted');
      form().elements.confirm.value=pass;
      form().requestSubmit();
      await until(()=>form()?.elements.consent && !find('button:disabled'),'Confirmation step did not open');
      check(state.calls.includes('signup') && !state.accepted && !localStorage.getItem(key),'Signup granted access');
      state.verified=true;
    }
    fit();
    check(!form().elements.full_name && form().elements.password.autocomplete==='current-password','Wrong existing sign-in');
    form().elements.password.value=pass;
    form().requestSubmit();
    check(!state.calls.includes('token'),'Skipped explicit consent');
    form().elements.consent.checked=true;
    form().requestSubmit();
    if(challenge){
      await until(()=>find('[data-mailbox]') && !find('button:disabled'),'Missing verification prompt');
      check(!state.sent && !state.accepted && !form().elements.password,'Verification started without consent');
      check(JSON.parse(localStorage.getItem(key)).access_token==='previous','Password step replaced the active account');
      form().requestSubmit();
      await until(()=>form()?.elements.code && !form().elements.code.disabled,'Missing code entry');
      fit();
      check(find('[data-resend-code]')?.disabled && form().elements.code.autocomplete==='one-time-code','Wrong resend or input state');
      form().elements.code.value='123456';
      form().requestSubmit();
      await until(()=>find('[role=alert]')?.textContent && !form().elements.code.disabled,'Missing invalid-code message');
      check(!state.accepted && !state.calls.includes('account_context'),'Invalid code granted access');
      form().elements.code.value='024681';
      form().requestSubmit();
    }
    await until(()=>frame.contentWindow.joinResult,'Missing verified business destination');
    const result=frame.contentWindow.joinResult;
    check(result.id===user.id && result.profile==='business','Wrong account after joining');
    const url=new URL(frame.contentWindow.location.href);
    check(url.pathname==='/workspace/' && url.searchParams.get('workspace')===offer.workspace_id &&
      url.searchParams.get('tab')==='Overview','Incorrect company destination');
    const saved=JSON.parse(localStorage.getItem(key));
    if(existing)check(saved.access_token==='previous' &&
      ['personal','business'].every(x=>saved.savedProfiles.includes(x)),'Existing Personal profile was lost');
    else check(saved.accountType==='business' && !saved.workspaceProfiles,'Unexpected creation of a Personal profile');
    check(!JSON.stringify([localStorage,sessionStorage]).includes(state.ticket),'Invitation persisted in storage');
    check(state.calls.filter(x=>x==='answer_company_invitation').length===(challenge?2:1),'Unexpected invitation submission');
    check(state.calls.filter(x=>x==='token').length===1 && state.calls.includes('request_company_mailbox_code')===challenge,
      'Incorrect login or unexpected extra verification');
    check(!JSON.stringify([localStorage,sessionStorage]).includes('024681'),'Verification code persisted in storage');
    frame.remove();
  }
}

(async()=>{
  const chrome=[process.env.CHROME_BIN,'/usr/bin/google-chrome','/usr/bin/chromium'].find(f=>f&&fs.existsSync(f));
  assert.ok(chrome,'Set CHROME_BIN to Chrome or Chromium.');
  const allowed=new Set(['pwa-install.js','theme.js','currency-data.js','currency-core.js','currencies.js','runtime.js','auth.js',
    'company-invitation.js','company-session.js','company-invitation.css','account-email.css',
    'assets/mushavo-m-budget.png','assets/inter-latin.woff2','join-company/index.html']);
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
    if(route==='/workspace/')return res.end('<!doctype html><div id="app"></div><script src="/config.js"></script>'+
      '<script src="/runtime.js"></script><script>window.joinResult={id:session?.user?.id,profile:session?.workspaceProfile||session?.accountType}</script>');
    const file=route==='/join-company/'?'join-company/index.html':route.slice(1);
    if(!allowed.has(file)){res.statusCode=404;return res.end();}
    res.setHeader('Content-Type',mime[path.extname(file)]);
    res.end(fs.readFileSync(path.join(dist,file)));
  });
  let browser;
  try{
    await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
    const origin='http://127.0.0.1:'+server.address().port;
    browser=await chromium.launch({executablePath:chrome,args:['--disable-background-networking','--disable-dev-shm-usage']});
    const page=await browser.newPage({serviceWorkers:'block'});
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message.slice(0,125)));
    await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
    await page.goto(origin+'/');
    await page.waitForFunction(()=>document.querySelector('#result')?.textContent!=='pending',null,{timeout:30000});
    const outcome=await page.locator('#result').textContent();
    if(outcome!=='passed'){
      const info=await page.evaluate(()=>{
        const frame=document.querySelector('iframe'),doc=frame?.contentDocument;
        return {existing:state?.existing,challenge:state?.challenge,calls:state?.calls,accepted:!!state?.accepted,
          path:frame?.contentWindow.location.pathname,heading:doc?.querySelector('h1')?.textContent,
          alert:doc?.querySelector('[role=alert]')?.textContent};
      });
      console.error('Fictional company join',JSON.stringify({info,errors}));
    }
    assert.equal(outcome,'passed','Company invitation at 320px. '+outcome);
    assert.deepEqual(errors,[]);
    console.log('Chrome verified 320px company signup, locked invitation email, consent, mailbox verification and shared Personal to Business profile selection.');
  } finally {
    await browser?.close();
    server.close();
  }
})().catch(error=>{console.error(error.message);process.exitCode=1;});

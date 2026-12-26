'use strict';

// Exercise two independent, authenticated documents across an actual Chrome worker update.
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const fs = require('node:fs');
const {mkdtemp,readFile,rm} = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const {setTimeout:delay} = require('node:timers/promises');

const dist = path.resolve(__dirname,'../dist');
const personalPath = '/workspace?workspace=fixture-personal&tab=Payments';
const businessPath = '/workspace?workspace=fixture-business&tab=Team';
const notice = '#release-update-notice';
const nameInput = 'dialog[open] form[data-form=bill] input[name=name]';
const inviteInput = 'form[data-form=invite] input[name=email]';
const draftName = 'Update test electricity';
const session = {user:{id:'fixture-owner',email:'owner@example.invalid'},access_token:'fixture-token',refresh_token:'fixture-refresh'};
const versions = require('../dist/policy-content.js').versions;

async function until(check, label, timeout=12000) {
  const deadline=Date.now()+timeout;
  do {
    const result=await check();
    if (result) return result;
    await delay(80);
  } while (Date.now()<deadline);
  throw Error('Timed out: '+label);
}

function serve() {
  let release=1, accessChecks=0;
  const bills=[];
  const policy={accepted:'2026-12-24T09:00:00Z',reads:0,writes:[],cancellations:[],failNext:false};
  const policyState=()=>({user_id:session.user.id,terms_version:versions.terms,privacy_version:versions.privacy,accepted_at:policy.accepted});
  const personal={id:'fixture-personal',owner_id:session.user.id,kind:'Personal',name:'Personal workspace',plan:'Free',currency:'USD'};
  const business={id:'fixture-business',owner_id:session.user.id,kind:'Business',name:'Studio',plan:'Business',currency:'USD',
    seats:5,paid_through:'2099-12-31T00:00:00Z',business_setup_complete:true};
  const mime={'.html':'text/html','.css':'text/css','.js':'text/javascript','.png':'image/png','.svg':'image/svg+xml',
    '.woff2':'font/woff2','.webmanifest':'application/manifest+json'};
  const server=http.createServer(async (req,res)=>{
    const url=new URL(req.url,'http://localhost');
    const send=(body,type,status=200,headers={})=>res.writeHead(status,{'Content-Type':type,'Cache-Control':'no-cache',...headers}).end(body);
    const json=(body,status=200,headers={})=>send(JSON.stringify(body),'application/json',status,headers);
    try {
      if (url.pathname==='/auth/v1/logout' && req.method==='POST') {
        policy.logouts=(policy.logouts||0)+1;
        return json({});
      }
      if (url.pathname==='/seed') return send('<!doctype html><title>Test setup</title>','text/html');
      if (url.pathname==='/config.js') return send('window.MUSHAVO_CONFIG={url:location.origin,key:"local-test"};','text/javascript');
      if (url.pathname==='/rest/v1/rpc/public_plan_comparison' && req.method==='POST') {
        return json({plans:require('./public_pricing.cjs').livePlans,prices:[]});
      }
      if (url.pathname.startsWith('/rest/v1/')) {
        if (req.headers.authorization!=='Bearer '+session.access_token) return json({},403);
        if (url.pathname.endsWith('/rpc/app_access')) { accessChecks++; return json({customer:true,staff_role:null}); }
        if (url.pathname.endsWith('/rpc/policy_acceptance_status') && req.method==='POST') {
          policy.reads++;
          if (policy.failRead) {
            policy.failRead=false;
            return json({message:'Temporary fixture outage'},503);
          }
          return json(policyState());
        }
        if(url.pathname.endsWith('/rpc/closure_centre') && req.method==='POST'){
          const entry={kind:'workspace',status:'Scheduled',due_at:'2099-12-31T12:00:00Z',can_cancel:true};
          return json({requests:[
            {...entry,id:'closed',can_cancel:false,status:'Completed'},
            {...entry,id:'incoming',kind:'transfer',incoming:true},
            {...entry,id:'scheduled',workspace_name:'Desk <img src=x>'}
          ]});
        }
        if(url.pathname.endsWith('/rpc/closure_command') && req.method==='POST'){
          const chunks=[];
          for await(const chunk of req)chunks.push(chunk);
          const input=JSON.parse(Buffer.concat(chunks));
          policy.cancellations.push(input);
          return json({id:input.p_id,status:'Cancelled'});
        }
        if (url.pathname.endsWith('/rpc/accept_policies') && req.method==='POST') {
          const chunks=[];
          for await (const chunk of req) chunks.push(chunk);
          const input=JSON.parse(Buffer.concat(chunks));
          policy.writes.push(input);
          if (input.p_terms!==versions.terms || input.p_privacy!==versions.privacy) return json({message:'Outdated policy'},400);
          if (policy.failNext) {
            policy.failNext=false;
            return json({message:'Could not save your choice. Please retry.'},503);
          }
          policy.accepted ??= '2026-12-24T11:30:00Z';
          return json(policyState());
        }
        if (url.pathname.endsWith('/rpc/member_role')) return json('Owner');
        if (url.pathname.endsWith('/workspaces')) return json([personal,business]);
        if (url.pathname.endsWith('/bills') && req.method==='POST') {
          const chunks=[];
          for await (const chunk of req) chunks.push(chunk);
          const bill=JSON.parse(Buffer.concat(chunks));
          bills.push({...bill,id:'fixture-bill-'+bills.length,decimal_value:bill.amount});
          return json(null,201);
        }
        const rows=url.pathname.endsWith('/bills')?bills:[];
        return json(rows,200,{'Content-Range':rows.length?'0-'+(rows.length-1)+'/'+rows.length:'*/0'});
      }
      const relative=url.pathname.replace(/^\/+/, '');
      const filename=path.resolve(dist, relative=== '' || url.pathname.endsWith('/') || !path.extname(relative) ? path.join(relative,'index.html') : relative);
      if (!filename.startsWith(dist+path.sep)) return send('','text/plain',404);
      let contents=await readFile(filename);
      if (relative==='sw.js' && release===2) {
        const revised=contents.toString().replace(/mushavo-shell-[0-9a-f]{20}/,'mushavo-shell-11111111111111111111');
        assert.notEqual(revised,contents.toString(),'Missing production cache build ID');
        contents=revised;
      }
      if (path.extname(filename)==='.html') contents=contents.toString().replace(/<link rel="preconnect"[^>]*>/g,'')
        .replace('<html lang="en">','<html lang="en" data-test-release="'+release+'">');
      send(contents,mime[path.extname(filename)] || 'application/octet-stream');
    } catch { send('','text/plain',404); }
  });
  return {server, bills, policy, switchRelease:()=>{release=2;}, accessChecks:()=>accessChecks};
}

async function connectTab(port, onDialog) {
  const target=await (await fetch('http://127.0.0.1:'+port+'/json/new?about:blank',{method:'PUT'})).json();
  const socket=new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve,reject)=>{socket.addEventListener('open',resolve,{once:true});socket.addEventListener('error',reject,{once:true});});
  let seq=0;
  const pending=new Map();
  const command=(method,params={})=>new Promise((resolve,reject)=>{
    const id=++seq;
    const timer=setTimeout(()=>{pending.delete(id);reject(Error('Chrome timed out: '+method));},10000);
    pending.set(id,message=>{clearTimeout(timer);if(message.error)reject(Error(message.error.message));else resolve(message.result);});
    socket.send(JSON.stringify({id,method,params}));
  });
  socket.addEventListener('message',({data})=>{
    const message=JSON.parse(data);
    if (pending.has(message.id)) {
      const finish=pending.get(message.id);
      pending.delete(message.id); finish(message);
    } else if (message.method==='Page.javascriptDialogOpening') {
      command('Page.handleJavaScriptDialog',{accept:onDialog(message.params.type)}).catch(()=>{});
    }
  });
  await command('Page.enable');
  async function evaluate(expression) {
    const reply=await command('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true,userGesture:true});
    if (reply.exceptionDetails) throw Error(reply.exceptionDetails.exception?.description || reply.exceptionDetails.text);
    return reply.result.value;
  }
  const wait=(expression,label,timeout)=>until(async()=>{
    try { return await evaluate(expression); }
    catch (error) { if (/context (?:was destroyed|with specified id)|Cannot find context/i.test(error.message)) return false; throw error; }
  },label,timeout);
  async function click(selector) {
    const center=await evaluate(`(()=>{const el=document.querySelector(${JSON.stringify(selector)});if(!el)return null;
      el.scrollIntoView({block:'nearest'});const r=el.getBoundingClientRect(), x=r.left+r.width/2, y=r.top+r.height/2;
      return {x,y,reachable:el.contains(document.elementFromPoint(x,y))};})()`);
    assert.ok(center?.reachable,'Control is covered or missing: '+selector);
    for (const type of ['mousePressed','mouseReleased']) {
      await command('Input.dispatchMouseEvent',{type,button:'left',clickCount:1,x:center.x,y:center.y});
    }
  }
  async function type(selector,text) {
    await evaluate('document.querySelector('+JSON.stringify(selector)+').focus()');
    await command('Input.insertText',{text});
  }
  return {command, evaluate, wait, click, type, navigate:url=>command('Page.navigate',{url}), close:()=>socket.close()};
}

async function checkInstallOffer(tab,origin) {
  const profiles = [
    ['phone',390,'Linux; Android 15; Mobile','Linux armv8l'],
    ['tablet',1280,'Linux; Android 14','Linux armv8l'],
    ['ipad',1366,'Macintosh; Intel Mac OS X 10_15_7','MacIntel'],
    ['desktop-site-tablet',1366,'X11; Linux x86_64','Linux x86_64'],
    ['laptop',390,'Windows NT 10.0; Win64; x64','Win32']
  ];
  for (const [name,width,device,platform] of profiles) {
    const desktop = name==='laptop';
    await tab.command('Emulation.setUserAgentOverride',{userAgent:'Mozilla/5.0 ('+device+') AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',platform});
    await tab.command('Emulation.setTouchEmulationEnabled',desktop ? {enabled:false} : {enabled:true,maxTouchPoints:5});
    await tab.command('Emulation.setDeviceMetricsOverride',{width,height:840,deviceScaleFactor:1,mobile:!desktop});
    const url = origin+'/about/?device='+name;
    await tab.navigate(url);
    await tab.wait('location.href==='+JSON.stringify(url)+' && document.readyState==="complete"',name+' installation check');
    assert.equal(await tab.evaluate('document.querySelectorAll(\'link[rel="manifest"]\').length'),desktop?1:0,name+' manifest');
    assert.equal(await tab.evaluate('window.dispatchEvent(new Event("beforeinstallprompt",{cancelable:true}))'),desktop,name+' browser prompt');
    if (desktop) {
      const manifest = await tab.command('Page.getAppManifest');
      assert.equal(manifest.url,origin+'/manifest.webmanifest');
      assert.equal(JSON.parse(manifest.data).id,'/workspace');
    }
  }
  console.log('Chrome verified desktop PWA discovery and suppressed installation on phone, tablet, iPad and desktop-mode tablet profiles.');
}

async function checkPolicyReview(tab,origin,policy) {
  const {command,navigate,evaluate,wait}=tab;
  const prompt='document.querySelector("dialog[data-policy-review]:modal")?.getClientRects().length';
  const fits='document.documentElement.scrollWidth<=innerWidth';
  const popupFits=`(()=>{
    const dialog=document.querySelector('dialog[data-policy-review]:modal');
    const rect=dialog.getBoundingClientRect();
    return rect.left>=0 && rect.right<=innerWidth+1 && rect.top>=0 && rect.bottom<=innerHeight+1 &&
      dialog.scrollWidth<=dialog.clientWidth+1;
  })()`;
  const viewport=width=>command('Emulation.setDeviceMetricsOverride',{width,height:840,deviceScaleFactor:1,mobile:width<600});
  await command('Page.bringToFront');
  await command('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
  await navigate(origin+'/seed');
  await wait('location.pathname==="/seed"','policy test setup');
  const verified={...session,user:{...session.user,email_confirmed_at:'2026-12-20T08:00:00Z'}};
  await evaluate('localStorage.setItem("mb.session",'+JSON.stringify(JSON.stringify(verified))+')');
  policy.accepted=null;
  policy.failRead=true;
  await viewport(1280);
  await navigate(origin+personalPath);
  await wait('document.querySelector("dialog[data-policy-review]:modal [data-policy-retry]:enabled")','blocked status check with retry');
  assert.ok(await evaluate('!document.querySelector("[data-policy-accept],[data-policy-check]") && !!document.querySelector("dialog[data-policy-review] [data-signout]:enabled")'));
  assert.ok(await evaluate('!!document.querySelector("dialog[data-policy-review] [data-policy-requests]:enabled")'));
  assert.equal(policy.writes.length,0);
  await tab.click('dialog[data-policy-review] [data-policy-retry]');
  await wait('document.querySelector("dialog[data-policy-review]:modal [data-policy-check]:enabled")','desktop agreement after safe retry');
  console.log('Chrome verified safe recovery from the first failed policy check.');
  assert.ok(await evaluate(popupFits),'Desktop agreement dialog overflowed');
  const dialogState=await evaluate(`(()=>{
    const dialog=document.querySelector('dialog[data-policy-review]:modal');
    const title=dialog.getAttribute('aria-label') || document.getElementById(dialog.getAttribute('aria-labelledby'))?.textContent;
    const exit=dialog.querySelector('[data-signout]:enabled');
    document.querySelector('[data-add]').focus();
    return {named:!!title?.trim(),focusInside:dialog.contains(document.activeElement),
      signOut:exit?.getClientRects().length>0,skip:!!dialog.querySelector('[data-policy-later],[data-close]'),
      accept:dialog.querySelector('[data-policy-accept]:disabled')?.textContent.trim()};
  })()`);
  assert.deepEqual(dialogState,{named:true,focusInside:true,signOut:true,skip:false,accept:'Accept and continue'});
  for (const type of ['keyDown','keyUp']) {
    await command('Input.dispatchKeyEvent',{type,key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  }
  assert.ok(await evaluate(prompt),'Escape bypassed the required agreement');
  assert.equal(policy.writes.length,0,'Opening or trying to dismiss the dialog recorded acceptance');

  const summary=await evaluate('document.querySelector("[data-policy-summary]")?.textContent');
  assert.match(summary,/active days for 30 calendar days[\s\S]*Zimbabwe time[\s\S]*Only Super Admins[\s\S]*7 and 30 days[\s\S]*Terms of use are unchanged/);
  await tab.click('[data-policy-requests]');
  await wait('document.querySelector("[data-policy-cancel]")','review pending requests without assent');
  assert.equal(await evaluate('document.querySelectorAll("[data-policy-cancel]").length'),1);
  assert.ok(await evaluate('!document.querySelector("[data-policy-list] img")'));
  await tab.click('[data-policy-cancel]');
  await tab.click('[data-policy-keep]');
  assert.equal(policy.cancellations.length,0,'Keep request must not cancel anything');
  await tab.click('[data-policy-cancel]');
  await tab.click('[data-policy-confirm-cancel]');
  await wait('document.querySelector("[data-policy-result]")?.textContent==="Deletion request cancelled."','cancellation confirmed');
  assert.deepEqual(policy.cancellations,[{p_action:'cancel',p_id:'scheduled'}]);
  assert.equal(policy.writes.length,0,'Cancellation must never indicate acceptance');
  assert.ok(await evaluate('document.querySelector("[data-policy-accept]").disabled && !document.querySelector("[data-policy-check]").checked'));
  console.log('Chrome verified the change summary and explicit deletion cancellation without policy acceptance.');
  await tab.click('dialog[data-policy-review] [data-policy-check]');
  await tab.click('dialog[data-policy-review] [data-signout]');
  await wait('location.pathname==="/" && !localStorage.getItem("mb.session")','sign out instead of accepting');
  assert.equal(policy.logouts,1,'One explicit sign-out must reach the account service');
  assert.equal(policy.writes.length,0,'Signing out must not count as agreement');
  await evaluate('localStorage.setItem("mb.session",'+JSON.stringify(JSON.stringify(verified))+')');
  await viewport(320);
  for (const path of ['/terms/','/privacy/']) {
    const reads=policy.reads;
    await navigate(origin+path);
    await wait('location.pathname==='+JSON.stringify(path)+' && document.readyState==="complete" && document.querySelector(".policy-body #changes")','policy document '+path);
    await until(()=>policy.reads>reads,'signed-in review status on '+path);
    await evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))');
    assert.ok(await evaluate('!document.querySelector("dialog:modal") && document.querySelector(".policy-body #changes").getClientRects().length'),
      'Users must be able to read '+path+' before accepting');
  }
  await navigate(origin+personalPath);
  await wait(prompt,'automatic phone agreement dialog after reading both policies');
  const review=await evaluate(`(()=>{
    const dialog=document.querySelector('dialog[data-policy-review]:modal');
    const box=dialog.querySelector('[data-policy-check]');
    const links=Array.from(dialog.querySelectorAll('a[target="_blank"][rel~="noopener"]'),a=>a.pathname.replace(/\\/$/,''));
    return {required:box.required,checked:box.checked,links};
  })()`);
  assert.ok(review.required && !review.checked && review.links.includes('/terms') && review.links.includes('/privacy'),
    'Review must provide both notices and an unchecked choice');
  assert.ok(await evaluate(popupFits),'Phone agreement dialog overflowed');
  await evaluate('document.querySelector("[data-policy-accept]").click()');
  await delay(100);
  assert.equal(policy.writes.length,0,'Opening the policies or an unchecked submission counted as acceptance');
  policy.failNext=true;
  await tab.click('[data-policy-check]');
  await tab.click('[data-policy-accept]');
  await until(()=>policy.writes.length===1,'one failed save');
  await wait('document.querySelector("[data-policy-accept]:enabled") && document.querySelector(\'[data-policy-review] [role="alert"]\')?.textContent.trim()','retry after failed save');
  assert.equal(policy.accepted,null);
  assert.ok(await evaluate(prompt),'A failed save dismissed the review');
  await evaluate(`(()=>{
    const button=document.querySelector('[data-policy-accept]');
    button.click();
    button.click();
  })()`);
  await until(()=>policy.accepted,'confirmed policy acceptance');
  await wait('!('+prompt+')','close the dialog after successful acceptance');
  const payload={p_terms:versions.terms,p_privacy:versions.privacy};
  await navigate(origin+'/terms/');
  await wait('location.pathname==="/terms/" && document.querySelector("[data-policy-receipt]")?.getClientRects().length','Terms receipt');
  assert.ok(await evaluate(fits),'Phone Terms receipt overflowed');
  await viewport(1280);
  await navigate(origin+'/privacy/');
  await wait('location.pathname==="/privacy/" && document.querySelector("[data-policy-receipt]")?.getClientRects().length','Privacy receipt');
  const reads=policy.reads;
  await navigate(origin+personalPath);
  await wait('document.querySelector("[data-add]")','return to the accepted workspace');
  await until(()=>policy.reads>reads,'fresh check of prior acceptance');
  assert.ok(!await evaluate(prompt),'Already accepted policies were offered again');
  assert.deepEqual(policy.writes,[payload,payload],'Only one retry should reach the server, without account or timestamp fields');
  console.log('Chrome verified required policy dialogs, readable notices, explicit agreement, retry and signed-in receipts on phone and desktop.');
}

async function run() {
  const chrome=[process.env.CHROME_BIN,'/usr/bin/google-chrome','/usr/bin/google-chrome-stable','/usr/bin/chromium']
    .find(bin=>bin && fs.existsSync(bin));
  assert.ok(chrome,'Chrome is required for the release update check');
  const profile=await mkdtemp(path.join(os.tmpdir(),'mushavo-update-'));
  const mock=serve();
  await new Promise(resolve=>mock.server.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+mock.server.address().port;
  const child=spawn(chrome,['--headless=new','--no-sandbox','--disable-gpu','--disable-dev-shm-usage',
    // Headless Linux can start without a pointing device. Give the desktop fixture a mouse.
    '--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4',
    '--no-first-run','--no-default-browser-check','--disable-background-networking','--remote-debugging-port=0',
    '--window-size=1280,900','--user-data-dir='+profile,'about:blank'],{stdio:['ignore','ignore','pipe']});
  let diagnostic='', launchError;
  child.stderr.setEncoding('utf8');
  child.stderr.on('data',chunk=>{diagnostic=(diagnostic+chunk).slice(-1500);});
  child.once('error',error=>{launchError=error;});
  const ended=new Promise(resolve=>child.once('close',resolve));
  const tabs=[];
  let expectedCancel=false;
  const dialogs=[];
  try {
    let port;
    try {
      port=await until(async()=>{
        if (launchError) throw launchError;
        if (child.exitCode!==null || child.signalCode) throw Error('Chrome exited with '+(child.signalCode || child.exitCode));
        try {
          const file=await readFile(path.join(profile,'DevToolsActivePort'),'utf8');
          const [number,browserPath]=file.trim().split(/\r?\n/);
          if (!/^\d+$/.test(number) || Number(number)<1 || Number(number)>65535 ||
              !browserPath?.startsWith('/devtools/browser/')) return false;
          const status=await fetch('http://127.0.0.1:'+number+'/json/version',{signal:AbortSignal.timeout(1500)});
          return status.ok && (await status.json()).webSocketDebuggerUrl?.endsWith(browserPath) && Number(number);
        } catch { return false; }
      },'Chrome DevTools startup',45000);
    } catch (error) {
      throw Error(error.message+(diagnostic.trim()?'\nChrome stderr: '+diagnostic.trim():' (Chrome produced no stderr)'));
    }
    const personal=await connectTab(port,type=>{
      dialogs.push(type);
      const accept=!expectedCancel;
      expectedCancel=false;
      return accept;
    });
    tabs.push(personal);
    await personal.navigate(origin+'/seed');
    await personal.wait('location.pathname==="/seed"','seed page');
    await personal.evaluate('localStorage.setItem("mb.session",'+JSON.stringify(JSON.stringify(session))+')');
    await personal.navigate(origin+personalPath);
    await personal.wait('document.querySelector("[data-add]") && !!navigator.serviceWorker.controller','first install and Payments');
    assert.equal(await personal.evaluate('!!document.querySelector('+JSON.stringify(notice)+')'),false,'First installation should not offer an update');
    const registration=await personal.evaluate('(async()=>{const r=await navigator.serviceWorker.getRegistration();return [r.scope,r.updateViaCache]})()');
    assert.deepEqual(registration,[origin+'/','none']);

    const company=await connectTab(port,type=>{dialogs.push(type);return true;});
    tabs.push(company);
    await company.navigate(origin+businessPath);
    await company.wait('!!document.querySelector('+JSON.stringify(inviteInput)+') && !!navigator.serviceWorker.controller','company Team form');
    await company.type(inviteInput,'colleague@example.invalid');
    await company.evaluate('window.testDocument="original-business"');
    await personal.command('Page.bringToFront');
    await personal.click('[data-add]');
    await personal.type(nameInput,draftName);
    await personal.evaluate(`window.testDocument='original-personal';
      const promotion=document.createElement('aside');promotion.setAttribute('data-install-promotion','');document.body.append(promotion)`);
    assert.equal(await personal.evaluate('document.visibilityState'),'visible');
    mock.switchRelease();
    await personal.wait('!!document.querySelector('+JSON.stringify(notice+' button')+')','visible tab detects next worker on its scheduled check',42000);
    await company.wait('!!document.querySelector('+JSON.stringify(notice)+')','other tab sees takeover');
    assert.equal(await personal.evaluate('document.activeElement===document.querySelector('+JSON.stringify(nameInput)+')'),true,'Notice must preserve typing focus');
    assert.equal(await personal.evaluate('document.querySelector('+JSON.stringify(nameInput)+').value'),draftName);
    assert.equal(await personal.evaluate('window.testDocument'),'original-personal');
    assert.equal(await company.evaluate('window.testDocument'),'original-business');
    const presentation=await personal.evaluate(`(()=>{const n=document.querySelector('${notice}'); return {
      heading:n.querySelector('h2')?.textContent, message:n.querySelector('p')?.textContent,
      actions:[...n.querySelectorAll('button,a[href]')].map(el=>el.textContent.trim()),
      role:n.getAttribute('role'), live:n.getAttribute('aria-live'),count:document.querySelectorAll('${notice}').length};})()`);
    assert.deepEqual(presentation,{heading:'A new version is ready',message:'Refresh the page to use the latest version. This notice will remain until you refresh.',
      actions:['Refresh page'],role:'status',live:'polite',count:1});

    const button=notice+' button';
    const desktop=await personal.evaluate(`(async()=>{const n=document.querySelector('${notice}');
      // Sample the box after the allowed 12px entrance motion finishes.
      await new Promise(requestAnimationFrame);
      await Promise.all(n.getAnimations().map(animation=>animation.finished));
      const box=n.getBoundingClientRect();
      return {width:box.width,right:innerWidth-box.right,bottom:innerHeight-box.bottom,
        horizontal:n.querySelector('p').getBoundingClientRect().right<=n.querySelector('button').getBoundingClientRect().left,
        promotionHidden:document.querySelector('[data-install-promotion]').hidden};})()`);
    assert.ok(Math.abs(desktop.width-620)<1 && desktop.right>=18 && desktop.bottom>=18 && desktop.horizontal &&
      desktop.promotionHidden,'Desktop release notice '+JSON.stringify(desktop));
    await personal.command('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
    await personal.command('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
    const mobile=await personal.evaluate(`(async()=>{await new Promise(requestAnimationFrame);
      const n=document.querySelector('${notice}'), b=n.querySelector('button');
      const box=n.getBoundingClientRect(), button=b.getBoundingClientRect(), css=getComputedStyle(n);b.focus();
      return {left:Math.round(box.left),right:Math.round(innerWidth-box.right),bottom:Math.round(innerHeight-box.bottom),
        above:button.top>=n.querySelector('p').getBoundingClientRect().bottom,width:button.width,height:button.height,
        contentWidth:n.clientWidth-parseFloat(css.paddingLeft)-parseFloat(css.paddingRight),
        animation:css.animationName,focus:document.activeElement===b};})()`);
    assert.ok(mobile.left>=14 && mobile.right>=14 && mobile.bottom>=14 && mobile.above &&
      Math.abs(mobile.width-mobile.contentWidth)<=1 && mobile.height>=42,
      'Phone update notice/button geometry '+JSON.stringify(mobile));
    assert.equal(mobile.animation,'none');
    assert.equal(mobile.focus,true,'Update button must be keyboard reachable with the payment dialog open');
    await personal.evaluate('document.querySelector("dialog[open] button[type=submit]").focus()');
    let focused=false;
    for (let i=0;i<16 && !focused;i++) {
      for (const type of ['keyDown','keyUp']) {
        await personal.command('Input.dispatchKeyEvent',{type,key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
      }
      focused=await personal.evaluate('document.activeElement===document.querySelector('+JSON.stringify(button)+')');
    }
    assert.ok(focused,'Tab from the payment form must reach the update action');
    expectedCancel=true;
    await personal.click(button);
    await until(()=>dialogs.includes('beforeunload'),'native dirty-form warning');
    assert.equal(await personal.evaluate('window.testDocument'),'original-personal');
    assert.equal(await personal.evaluate('document.querySelector('+JSON.stringify(nameInput)+').value'),draftName);
    await personal.type(nameInput,' saved');
    await personal.type('dialog[open] input[name=amount]','45');
    await personal.click('dialog[open] form[data-form=bill] button[type=submit]');
    await personal.wait('!document.querySelector("dialog[open]") && document.querySelector("#bill-list")?.textContent.includes('+JSON.stringify(draftName+' saved')+')','saved bill with open notice');
    assert.equal(mock.bills.length,1);
    assert.equal(await personal.evaluate('window.testDocument'),'original-personal','Saving must not consume the refresh action');
    assert.equal(await personal.evaluate('document.querySelectorAll('+JSON.stringify(notice)+').length'),1);
    const accessBefore=mock.accessChecks();
    await personal.click(button);
    await personal.wait('document.documentElement?.dataset.testRelease==="2" && document.querySelector("#bill-list")?.textContent.includes('+JSON.stringify(draftName+' saved')+')','fresh checked workspace with saved bill');
    assert.equal(await personal.evaluate('location.pathname+location.search'),personalPath);
    assert.equal(await personal.evaluate('!!document.querySelector('+JSON.stringify(notice)+')'),false);
    assert.ok(mock.accessChecks()>accessBefore,'Reload must run the usual account check');
    assert.equal(await personal.evaluate('JSON.parse(localStorage.getItem("mb.session")).user.id'),session.user.id);
    assert.equal(dialogs.length,1,'Saved form should no longer warn');

    await company.command('Page.bringToFront');
    assert.equal(await company.evaluate('window.testDocument'),'original-business','Personal reload must not reload Business');
    assert.equal(await company.evaluate('document.querySelector('+JSON.stringify(inviteInput)+').value'),'colleague@example.invalid');
    assert.equal(await company.evaluate('document.querySelectorAll('+JSON.stringify(notice)+').length'),1);
    await company.evaluate('document.querySelector("form[data-form=invite]").reset()');
    await company.click(button);
    await company.wait('document.documentElement?.dataset.testRelease==="2" && !!document.querySelector('+JSON.stringify(inviteInput)+')','Business opt-in reload');
    assert.equal(await company.evaluate('location.pathname+location.search'),businessPath);
    assert.equal(await company.evaluate('!!document.querySelector('+JSON.stringify(notice)+')'),false);
    assert.equal(dialogs.length,1,'Reset form should no longer warn');
    console.log('Chrome discovered a new worker, preserved both signed-in tabs and an open payment draft, and refreshed each tab only on request.');
    await personal.command('Page.bringToFront');
    await require('./page_motion.cjs')(personal, origin);
    await checkInstallOffer(personal,origin);
    const review=await connectTab(port,()=>true);
    tabs.push(review);
    await checkPolicyReview(review,origin,mock.policy);
  } finally {
    for(const tab of tabs) tab.close();
    if (child.exitCode===null) child.kill();
    await ended;
    mock.server.closeAllConnections();
    await new Promise(resolve=>mock.server.close(resolve));
    await rm(profile,{recursive:true,force:true,maxRetries:4});
  }
}
module.exports={connectTab,until};
if(require.main===module) run().catch(err=>{console.error(err);process.exitCode=1;});

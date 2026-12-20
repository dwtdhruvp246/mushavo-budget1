'use strict';

// Isolated role, permission, draft and destination checks for the Android
// notice editor shared by the site and the packaged staff console.
const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'www'),origin='https://localhost';
const api=require('../config/production.json').url;
const official='https://mushavobudget.com/downloads/Mushavo-Budget-1.4.0.apk';
const github='https://github.com/dwtdhruvp246/mushavo-budget1/releases/download/v1.4.0/Mushavo-Budget-1.4.0.apk';
let browser;
before(async()=>{
  browser=await chromium.launch({executablePath:process.env.CHROME_BIN||'/usr/bin/chromium',
    args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND']});
});
after(()=>browser?.close());

async function settings(t,role='Super Admin') {
  const context=await browser.newContext({viewport:{width:320,height:720},isMobile:true,hasTouch:true,serviceWorkers:'block'});
  const state={role,reads:0,writes:[],saved:{revision:0,mode:'off',version:'',url:'',message:''}};
  const errors=[];
  t.after(async()=>{await context.close();assert.deepEqual(errors,[]);});
  const access=()=>({staff_role:state.role,staff_mfa_required:false,customer:false});
  await context.addInitScript(session=>{
    if (location.origin!=='https://localhost') return;
    sessionStorage.setItem('mb.session',JSON.stringify(session));
    window.opened=[];
    window.Capacitor={isNativePlatform:()=>true,Plugins:{
      App:{addListener:async()=>{},minimizeApp:async()=>{}},
      Browser:{open:async({url})=>window.opened.push(url)},
      Filesystem:{readdir:async()=>({files:[]})}
    }};
  },{user:{id:'operator',email:'operator@example.invalid'},appAccess:access(),
    access_token:'test-operator',refresh_token:'test-refresh',expires_at:4102444800});
  await context.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    const fail=()=>{errors.push(req.method()+' '+url.pathname);return route.abort('blockedbyclient');};
    if (url.origin===origin) {
      const file=path.resolve(root,url.pathname==='/admin'?'admin.html':url.pathname.slice(1));
      if (!file.startsWith(root+path.sep)||!fs.statSync(file,{throwIfNoEntry:false})?.isFile()) return fail();
      return route.fulfill({path:file});
    }
    if (url.origin!==api || !url.pathname.startsWith('/rest/v1/rpc/')) return fail();
    const headers={'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Methods':'POST, OPTIONS',
      'Access-Control-Allow-Headers':'apikey, authorization, content-type, prefer'};
    if (req.method()==='OPTIONS') return route.fulfill({status:204,headers});
    if (req.method()!=='POST') return fail();
    const send=(json,status=200)=>route.fulfill({json,headers,status});
    const endpoint=url.pathname.split('/').pop(),body=req.postDataJSON();
    if (endpoint==='android_release_notice') return send(null);
    if ((await req.allHeaders()).authorization!=='Bearer test-operator') return fail();
    if (endpoint==='app_access') return send(access());
    if (endpoint==='staff_notifications' && body?.p_filter==='Count') return send({role:state.role,unread:0,preferences:{}});
    if (endpoint==='staff_navigation' && body?.p_tab==='Settings') return send({role:state.role,customer:false,rows:[],total:0});
    if (endpoint==='android_release_settings') {
      state.reads++;
      if (state.notInstalled) return send({code:'PGRST202'},404);
      if (state.unavailable) return send({message:'Test failure'},503);
      return send(state.saved);
    }
    if (endpoint==='save_android_release') {
      state.writes.push(body);
      if (state.role!=='Super Admin') return send({code:'42501'},403);
      if (body.p_revision!==state.saved.revision) return send({code:'40001'},409);
      state.saved={mode:body.p_mode,version:body.p_version,message:body.p_message,url:body.p_url,revision:body.p_revision+1};
      return send(state.saved);
    }
    return fail();
  });
  const page=await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto(origin+'/admin.html?tab=Settings');
  await page.locator('#staff-content').waitFor();
  const manage=page.locator('[data-android-manage]'),editor=page.locator('#dialog[open] [data-android-editor]');
  const field=name=>editor.locator('[name="'+name+'"]');
  const submit=editor.locator('[type=submit]'),check=editor.locator('[data-android-test-link]');
  const open=async()=>{await manage.click();await editor.waitFor();};
  return {page,state,open,editor,field,submit,manage,check};
}

test('Only Super Admin can open Android settings, even on a direct link',async t=>{
  for (const role of ['Support','Finance']) {
    const {page,manage,state}=await settings(t,role);
    await page.getByText(/does not have access/).waitFor();
    assert.equal(await manage.count(),0);
    assert.equal(state.reads,0);
  }
});

test('Super Admin validates the version, checks the exact APK, previews text and can withdraw without a valid draft',async t=>{
  const {page,state,open,editor,field,submit,manage,check}=await settings(t);
  await manage.waitFor();
  await page.locator('.staff-android [role=status]').filter({hasText:'Update notices are off.'}).waitFor();
  assert.equal(state.reads,1);
  state.notInstalled=true;
  await manage.click();
  await page.getByText(/not enabled on this server/).waitFor();
  assert.equal(state.writes.length,0);
  state.notInstalled=false;
  state.unavailable=true;
  await manage.click();
  await page.getByText(/Could not load the notice/).waitFor();
  state.unavailable=false;
  await open();
  const enabled=editor.getByRole('switch',{name:'Enable update notice'});
  const remind=editor.getByRole('switch',{name:/Allow .*Remind me later/});
  assert(!await enabled.isChecked());
  const defaultVersion=await field('version').inputValue();
  assert.match(defaultVersion,/^\d+\.\d+\.\d+$/);
  const defaultLink='https://mushavobudget.com/downloads/Mushavo-Budget-'+defaultVersion+'.apk';
  assert.equal(await editor.locator('[data-android-first-link]').innerText(),defaultLink);
  assert(!await field('allowLater').isVisible());
  assert(await submit.isDisabled());
  await enabled.focus();
  await page.keyboard.press('Space');
  assert(await enabled.isChecked());
  assert(await remind.isChecked());
  assert.equal(await editor.locator('[data-android-url]').innerText(),defaultLink);
  assert(!await editor.locator('[data-android-first-link]').isVisible());
  assert.equal(await editor.locator('.android-preview span').textContent(),'Update now · Remind me later');
  assert.equal(state.writes.length,0);
  for (const version of ['01.2.3','1.2','1.3.10000','1.4.0/other']) {
    await field('version').fill(version);
    assert(await check.isDisabled());
  }
  await field('version').fill('1.4.0');
  assert(await field('verified').isDisabled());
  await check.click();
  await field('verified').check();
  await field('source').selectOption('1');
  assert(await field('verified').isDisabled());
  assert(await submit.isDisabled());
  await check.click();
  await field('verified').check();
  assert.deepEqual(await page.evaluate(()=>window.opened),[official,github]);
  await field('message').fill('🎯'.repeat(401));
  await submit.click();
  await editor.locator('[role=alert]').waitFor();
  assert.equal(state.writes.length,0);
  const message='<img src="x">'.padEnd(399,'.')+'🎯';
  await field('message').fill(message);
  assert.equal(await editor.locator('.android-preview p').textContent(),message);
  assert.equal(await editor.locator('img').count(),0);
  assert(await page.locator('#dialog').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  assert(await page.evaluate(()=>unsavedWork.hasPending()));
  await submit.click();
  await editor.waitFor({state:'hidden'});
  assert(!await page.evaluate(()=>unsavedWork.hasPending()));
  const post={p_revision:0,p_mode:'optional',p_version:'1.4.0',p_message:message,p_url:github};
  assert.deepEqual(state.writes,[post]);
  await open();
  assert.equal(await field('source').inputValue(),'1');
  assert(await field('noticeEnabled').isChecked());
  assert(await field('allowLater').isChecked());
  assert.match(await editor.locator('[data-android-status]').innerText(),/Optional update to 1.4.0 is live/);
  await field('version').fill('invalid');
  await field('message').fill('');
  await field('noticeEnabled').uncheck();
  await submit.click();
  await editor.waitFor({state:'hidden'});
  assert.deepEqual(state.writes[1],{...post,p_revision:1,p_mode:'off'});
});

test('Required update needs explicit confirmation and stale edits stay available without another write',async t=>{
  const {page,state,open,editor,field,submit,check}=await settings(t);
  state.saved={revision:2,mode:'optional',version:'1.4.0',message:'Fixes',url:official};
  await open();
  assert(await field('noticeEnabled').isChecked());
  assert(await field('allowLater').isChecked());
  await field('allowLater').uncheck();
  assert.equal(await editor.locator('.android-preview span').textContent(),'Update now');
  assert.equal(await submit.textContent(),'Require update');
  await check.click();
  await field('verified').check();
  let prompt;
  page.once('dialog',async dialog=>{prompt=dialog.message();await dialog.dismiss();});
  await submit.click();
  assert.match(prompt,/Require version 1.4.0/);
  assert.equal(state.writes.length,0);
  page.once('dialog',dialog=>dialog.accept());
  await submit.click();
  await editor.waitFor({state:'hidden'});
  assert.equal(state.saved.mode,'required');
  await open();
  assert(await field('noticeEnabled').isChecked());
  assert(!await field('allowLater').isChecked());
  await field('allowLater').check();
  assert.equal(await editor.locator('.android-preview span').textContent(),'Update now · Remind me later');
  await field('message').fill('Unsaved changes');
  await check.click();
  await field('verified').check();
  state.saved.revision++;
  await submit.click();
  await editor.getByText(/Another administrator/).waitFor();
  assert(await submit.isDisabled());
  assert.equal(state.writes.length,2);
  page.once('dialog',dialog=>dialog.dismiss());
  await page.locator('#dialog [data-close]').click();
  assert.equal(await field('message').inputValue(),'Unsaved changes');
  assert(await page.evaluate(()=>unsavedWork.hasPending()));
});

test('Revoked role on save removes the draft and controls',async t=>{
  const {page,state,open,editor,field,submit,manage}=await settings(t);
  state.saved={revision:1,mode:'optional',version:'1.4.0',message:'Fixes',url:official};
  await open();
  await field('noticeEnabled').uncheck();
  state.role='Support';
  await submit.click();
  await page.getByText(/does not have access/).waitFor();
  assert.equal(state.saved.mode,'optional');
  assert.equal(await editor.count(),0);
  assert.equal(await manage.count(),0);
});

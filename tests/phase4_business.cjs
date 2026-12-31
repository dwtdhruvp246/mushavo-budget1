'use strict';
// Use the actual workspace, ledger, session and unsaved-work scripts. Chromium
// cannot contact the Internet. Only static assets and enumerated fictional REST
// responses are served. Set CHROME_BIN to run, PHASE4_SHOTS for optional images.
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const origin='https://company-picker.invalid';
const id=n=>'b1000000-1111-4222-8333-'+String(n).padStart(12,'0');
const actor=id(1),a=id(2),b=id(3),other=id(4);
const company=(id,name,brand,owner_id=actor)=>({
  id,name,owner_id,kind:'Business',plan:'Business',currency:'USD',paid_through:'2099-12-31T00:00:00Z',
  business_setup_complete:true,business_preferences:brand?{brand}:{},additional_currencies:[],seats:5
});
const first=()=>company(a,'Cedar & Co',{accent:'plum',initials:'CC'});
const second=()=>company(b,'Willow Markets',{accent:'ocean',initials:'WM'});
const dist=path.join(__dirname,'../dist');
const html=fs.readFileSync(path.join(dist,'workspace/index.html'),'utf8')
  .replace(/<link rel="preconnect"[^>]*>/g,'')
  .replace(/<script (?:async )?src="\/(?:pwa-install|release-update)\.js"><\/script>/g,'');
const [,terms_version,privacy_version]=html.match(/name="policy-versions" content="(\S+) ([^"]+)"/);
const mime={'.js':'application/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.woff2':'font/woff2','.png':'image/png'};
const shot=async(page,name)=>{
  if(process.env.PHASE4_SHOTS)await page.screenshot({path:path.join(process.env.PHASE4_SHOTS,name+'.png')});
};
async function fixture(browser,t,options={}) {
  const state={dualAccounts:true,businessOnboarding:true,spaces:[first(),second()],role:'Member',width:1360,...options};
  const dark=[320,810].includes(state.width);
  const ctx=await browser.newContext({serviceWorkers:'block',viewport:{width:state.width,height:dark?640:870},
    timezoneId:'UTC',colorScheme:dark?'dark':'light'});
  ctx.setDefaultTimeout(6000);
  const calls=[],issues=[],page=await ctx.newPage();
  t.after(async()=>{await ctx.close();assert.deepEqual(issues,[]);});
  page.on('pageerror',e=>issues.push(e.message));
  // The pre-pilot key is intentionally used for the first visit. It also
  // exercises the unchanged login when both flags are disabled.
  await ctx.addInitScript(login=>{
    if(location.origin==='https://company-picker.invalid' && !sessionStorage.getItem('seeded')) {
      localStorage.setItem('mb.session',JSON.stringify(login));
      sessionStorage.setItem('seeded','1');
    }
  },{access_token:'fictional-login',refresh_token:'fictional-refresh',user:{id:actor,email:'owner@example.invalid',user_metadata:{name:'Robin Green'}}});
  await ctx.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url()),p=url.pathname;
    const deny=()=>{issues.push(req.method()+' '+url.href);return route.abort();};
    const send=value=>route.fulfill({json:value});
    if(url.origin!==origin)return deny();
    if(req.resourceType()==='document' && ['/workspace','/workspace/'].includes(p))
      return route.fulfill({contentType:'text/html; charset=utf-8',body:html});
    if(p==='/config.js') {
      const {dualAccounts,businessOnboarding}=state;
      const config={url:origin,key:'fixture',dualAccounts,businessOnboarding};
      return route.fulfill({contentType:mime['.js'],body:'window.MUSHAVO_CONFIG='+JSON.stringify(config)});
    }
    if(/^\/(?:assets\/)?[a-z0-9-]+\.(?:js|css|woff2|png)$/.test(p) && fs.existsSync(dist+p))
      return route.fulfill({contentType:mime[path.extname(p)],body:fs.readFileSync(dist+p)});
    if(p==='/favicon.ico')return route.fulfill({status:204});
    if(req.headers().authorization!=='Bearer fictional-login')return deny();
    const body=req.postDataJSON()||{},rpc=p.replace('/rest/v1/rpc/','');
    calls.push({rpc,body});
    if(p==='/rest/v1/workspaces')return send(state.spaces);
    if(rpc==='app_access')return send({customer:true});
    if(rpc==='account_context')return send({account_type:'business',user_id:actor});
    if(rpc==='policy_acceptance_status')return send({user_id:actor,terms_version,privacy_version,accepted_at:'2026-12-30T00:00:00Z'});
    if(rpc==='member_role')return send(state.spaces.find(w=>w.id===body.w)?.owner_id===actor?'Owner':state.role);
    if(rpc==='record_workspace_visit')return send(null);
    if(rpc==='business_notice_count')return send(body.p_workspace===a?2:5);
    if(rpc==='business_book') {
      if(body.p_workspace===b && state.holdBook)await state.holdBook;
      return send({bills:[],payments:[],requests:[],income:[],budgets:[],
        setup:{draft:{draft_title:body.p_workspace===a?'Cedar working draft':'Willow working draft'}}});
    }
    if(rpc==='save_company_brand') {
      const selected=state.spaces.find(w=>w.id===body.p_workspace);
      if(!selected || selected.owner_id!==actor || state.rejectBrand)
        return route.fulfill({status:403,json:{code:'42501',message:'Company branding cannot be changed.'}});
      if(state.conflict || JSON.stringify(body.p_expected)!==JSON.stringify(selected.business_preferences.brand??null))
        return route.fulfill({status:409,json:{code:'MB409',message:'The company appearance changed. Refresh and check it before saving.'}});
      if(body.p_brand===null)delete selected.business_preferences.brand;
      else selected.business_preferences.brand=body.p_brand;
      return send(body.p_brand);
    }
    return deny();
  });
  const open=(workspace=a,tab='Overview',extra='')=>page.goto(origin+'/workspace/?workspace='+workspace+'&tab='+tab+extra);
  const requests=name=>calls.filter(c=>c.rpc===name).map(c=>c.body);
  return {page,state,calls,requests,open};
}
const brand='[data-business-brand]',picker='select[data-company-picker]',editor='[data-brand-form]';
const currentId=page=>new URL(page.url()).searchParams.get('workspace');
async function fit(page,selector=brand) {
  assert.ok(await page.evaluate(name=>{
    const rect=document.querySelector(name).getBoundingClientRect();
    return document.documentElement.scrollWidth<=innerWidth && rect.left>=-1 && rect.right<=innerWidth+1 && rect.width>0;
  },selector),'The page and current control must fit the viewport');
}
async function overview(page,workspace) {
  const expected=workspace===a?'Cedar':'Willow',old=workspace===a?'Willow':'Cedar';
  await page.locator('main .biz-screen').getByText(expected+' working draft',{exact:true}).waitFor();
  assert.equal(currentId(page),workspace);
  assert.doesNotMatch(await page.locator('main').innerText(),new RegExp(old+' working draft'));
  const badge=workspace===a?'2':'5';
  await page.locator('[data-notification-count]').filter({hasText:badge}).first().waitFor({state:'attached'});
  assert.equal(await page.evaluate(user=>localStorage.getItem('mb.workspace.'+user),actor),workspace);
}
test('Business identity and company selection in isolated Chromium',{skip:!process.env.CHROME_BIN},async t=>{
  const browser=await require('playwright').chromium.launch({executablePath:process.env.CHROME_BIN,headless:true,
    args:['--disable-background-networking','--disable-component-update','--host-resolver-rules=MAP * ~NOTFOUND']});
  t.after(()=>browser.close());
  await t.test('feature off keeps the original workspace selector and sign-in',async sub=>{
    const {page,open,requests}=await fixture(browser,sub,{dualAccounts:false,businessOnboarding:false});
    await open();await overview(page,a);
    assert.equal(await page.locator(brand+','+picker+',[data-account-menu]').count(),0);
    const oldSelector=page.locator('select[data-space]');
    await oldSelector.selectOption(b);
    await overview(page,b);
    assert.equal(requests('account_context').length,0);
    assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('mb.session')).user.id),actor);
    await open(a,'Settings');
    await page.locator('[data-workspace-page=Settings]').waitFor();
    assert.equal(await page.locator('[data-brand-open]').count(),0);
  });
  for(const width of [1360,360,810,320])await t.test('two owned companies, independent brands and books at '+width+'px',async sub=>{
    const {page,open,requests}=await fixture(browser,sub,{width});
    await open();await overview(page,a);
    const select=page.locator(picker),header=page.locator(brand);
    await header.waitFor();await fit(page);await fit(page,picker);
    await page.locator('[data-account-menu]').waitFor();
    assert.equal(await header.getAttribute('data-accent'),'plum');
    assert.equal(await page.locator('select[data-space]').count(),0);
    assert.deepEqual(await select.locator('option').allTextContents(),[first().name,second().name]);
    assert.ok(await select.evaluate(el=>el.labels.length>0 || !!el.getAttribute('aria-label') || !!el.getAttribute('aria-labelledby')));
    assert.equal(await select.inputValue(),a);
    assert.match(await header.textContent(),/CC/);
    await shot(page,'owner-'+width);
    await page.locator('[data-account-menu]').click();
    await page.locator('dialog[open] [data-account-add]').waitFor();
    assert.equal(await page.locator('dialog[open] [data-account-switch]').count(),0);
    await page.locator('dialog[open] [data-close]').click();
    assert.equal(await select.inputValue(),a);
    await select.selectOption(b);
    await overview(page,b);await fit(page);
    assert.equal(await select.inputValue(),b);
    assert.equal(await header.getAttribute('data-accent'),'ocean');
    assert.match(await header.textContent(),/WM/);
    assert.doesNotMatch(await header.textContent(),/CC/);
    assert.ok(requests('/rest/v1/workspaces').length>=2);
    assert.ok(requests('account_context').length>=2);
    assert.deepEqual(requests('business_book').map(body=>body.p_workspace),[a,b]);
    await shot(page,'switched-'+width);
    await page.reload();await overview(page,b);
    assert.equal(await select.inputValue(),b);
  });
  await t.test('the picker distinguishes companies with the same name',async sub=>{
    const {page,open}=await fixture(browser,sub,{spaces:[first(),{...second(),name:first().name}]});
    await open();await overview(page,a);
    const names=await page.locator(picker+' option').allTextContents();
    assert.equal(new Set(names).size,2);
    assert.ok(names.every(label=>label.includes(first().name)));
    await page.locator(picker).selectOption(b);
    await overview(page,b);
  });
  await t.test('a late company book cannot repaint a different company after Back',async sub=>{
    let release;
    const holdBook=new Promise(resolve=>{release=resolve;});
    const {page,open}=await fixture(browser,sub,{holdBook});
    await open();await overview(page,a);
    const pending=page.waitForRequest(req=>req.url().endsWith('/rpc/business_book')&&req.postDataJSON().p_workspace===b);
    await page.locator(picker).selectOption(b);
    await pending;
    try {
      assert.doesNotMatch(await page.locator('main').innerText(),/Cedar working draft/);
      await page.goBack();await overview(page,a);
    } finally {release();}
    await page.waitForLoadState('networkidle');
    await overview(page,a);
    assert.equal(await page.locator(picker).inputValue(),a);
  });
  await t.test('single owner has no picker and can add a company',async sub=>{
    const {page,open}=await fixture(browser,sub,{spaces:[first()]});
    await open();await overview(page,a);
    assert.equal(await page.locator(picker+',[data-space]').count(),0);
    assert.match(await page.locator(brand).innerText(),/Cedar & Co/);
    assert.equal(await page.locator('a[href*="business=create"]').count(),1);
  });
  for(const role of ['Member','Reviewer','Viewer'])await t.test(role+' can see company identity without ownership controls',async sub=>{
    const assigned={...first(),owner_id:other};
    const {page,open,requests}=await fixture(browser,sub,{spaces:[assigned],role,width:role==='Member'?360:1360});
    await open();
    await page.locator('main .biz-screen').waitFor();
    assert.deepEqual(requests('member_role'),[{w:a}]);
    assert.match(await page.locator(brand).innerText(),/Cedar & Co/);
    assert.match(await page.locator(brand).innerText(),/CC/);
    assert.equal(await page.locator(picker+',[data-space],[data-section=Team],a[href*="business=create"]').count(),0);
    await fit(page);await shot(page,'employee-'+role);
    await open(a,'Settings');
    await page.locator('[data-workspace-page=Settings]').waitFor();
    assert.equal(await page.locator('[data-brand-open],'+editor).count(),0);
  });
  await t.test('unsaved company details stay on the original company',async sub=>{
    const {page,open,requests}=await fixture(browser,sub);
    await open(a,'Settings','&company=details');
    const field=page.locator('form[data-form=biz-company] input[name=name]');
    await field.click();await field.fill('Edited but unsaved');
    assert.equal(await page.evaluate(()=>unsavedWork.hasPending()),true);
    await page.locator(picker).selectOption(b);
    await page.locator('#toast').filter({hasText:/finish your current work/i}).waitFor();
    assert.equal(await page.locator(picker).inputValue(),a);
    assert.equal(currentId(page),a);
    assert.equal(await field.inputValue(),'Edited but unsaved');
    assert.deepEqual(requests('business_book'),[{p_workspace:a}]);
  });
  await t.test('inconsistent employee memberships or an absent role cannot open a book',async sub=>{
    const member={...first(),owner_id:other};
    const {page,state,open,requests}=await fixture(browser,sub,{role:null,spaces:[member]});
    for(const spaces of [[member],[member,second()],[member,{...second(),owner_id:other}]]) {
      state.spaces=spaces;
      await open();
      await page.locator('main [role=alert]').waitFor();
      assert.equal(await page.locator(brand+','+picker+',.biz-screen').count(),0);
      assert.equal(requests('business_book').length,0);
    }
  });
  for(const reason of ['removed','demoted'])await t.test('a '+reason+' owner cannot open the target from a stale list',async sub=>{
    const {page,state,open,requests}=await fixture(browser,sub);
    await open();await overview(page,a);
    state.spaces=reason==='removed'?[first()]:[first(),{...second(),owner_id:other}];
    await page.locator(picker).selectOption(b);
    await page.locator('main [role=alert]').filter({hasText:/no longer available/i}).waitFor();
    assert.ok(requests('/rest/v1/workspaces').length>=2);
    assert.deepEqual(requests('business_book'),[{p_workspace:a}]);
    assert.doesNotMatch(await page.locator('main').innerText(),/Willow working draft/);
    assert.equal(await page.evaluate(user=>localStorage.getItem('mb.workspace.'+user),actor),a);
    await shot(page,'denied-'+reason);
  });
  async function edit(page,open) {
    await open(a,'Settings');
    await page.locator('[data-brand-open]').click();
    const form=page.locator(editor);
    await form.waitFor();await fit(page,editor);
    await form.locator('[name=initials]').fill('c9');
    await form.locator('label[data-accent=amber]').click();
    assert.equal(await form.locator('[name=accent]:checked').inputValue(),'amber');
    assert.equal(await form.locator('[data-brand-preview] .company-monogram').innerText(),'C9');
    await shot(page,'brand-editor-'+page.viewportSize().width);
    await form.locator('[type=submit]').click();
  }
  for(const width of [1360,360,810,320])await t.test('company appearance save and refresh at '+width+'px',async sub=>{
    const initial=first();
    if(width===360)initial.business_preferences={};
    const expected=initial.business_preferences.brand||null;
    const {page,open,requests,state}=await fixture(browser,sub,{width,spaces:[initial,second()]});
    await edit(page,open);
    await page.locator(brand).filter({hasText:'C9'}).waitFor();
    assert.equal(await page.locator(brand).getAttribute('data-accent'),'amber');
    await page.locator('[data-brand-form]').waitFor({state:'detached'});
    await page.locator('.settings-card .company-settings-brand').waitFor();
    assert.equal(await page.locator('.company-settings-brand').count(),1);
    assert.equal(await page.locator('.settings-identity span').filter({hasText:initial.name}).count(),0);
    assert.deepEqual(requests('save_company_brand'),[{p_workspace:a,p_expected:expected,p_brand:{accent:'amber',initials:'C9'}}]);
    assert.deepEqual(state.spaces[1],second());
    assert.ok(requests('/rest/v1/workspaces').length>=2);
    await fit(page);await shot(page,'identity-saved-'+width);
    await page.reload();
    await page.locator(brand).filter({hasText:'C9'}).waitFor();
    await page.locator(picker).selectOption(b);await overview(page,b);
    assert.doesNotMatch(await page.locator(brand).textContent(),/C9/);
  });
  await t.test('invalid initials cannot submit and resetting restores automatic initials',async sub=>{
    const initial={...first(),name:'Cedar Trading'};
    const {page,open,requests}=await fixture(browser,sub,{spaces:[initial]});
    await open(a,'Settings');
    await page.locator('[data-brand-open]').click();
    const form=page.locator(editor);
    await form.locator('[name=initials]').fill('A!');
    await form.locator('[type=submit]').click();
    assert.equal(requests('save_company_brand').length,0);
    assert.equal(await form.locator('[name=initials]').evaluate(el=>el.validity.patternMismatch),true);
    await form.locator('[data-brand-reset]').click();
    assert.equal(await form.locator('[data-brand-preview] .company-monogram').innerText(),'CT');
    await form.locator('[type=submit]').click();
    await page.locator(brand+'[data-accent=ocean]').waitFor();
    assert.equal(await page.locator(brand+' .company-monogram').innerText(),'CT');
    assert.deepEqual(requests('save_company_brand'),[{p_workspace:a,p_expected:first().business_preferences.brand,p_brand:null}]);
  });
  for(const failure of ['conflict','rejectBrand'])await t.test('failed appearance change preserves the company mark, '+failure,async sub=>{
    const {page,open,requests,state}=await fixture(browser,sub,{[failure]:true});
    await edit(page,open);
    await page.locator(editor+' [role=alert]').filter({hasText:failure==='conflict'?/changed in another session/i:/active company owner/i}).waitFor();
    assert.equal(await page.locator(editor+' [type=submit]').isEnabled(),true);
    assert.equal(requests('save_company_brand').length,1);
    assert.match(await page.locator(brand).textContent(),/CC/);
    assert.deepEqual(state.spaces,[first(),second()]);
  });
  await t.test('expired, suspended and unconfigured companies cannot edit their appearance',async sub=>{
    const {page,state,open}=await fixture(browser,sub);
    for(const override of [{paid_through:'2001-01-01T00:00:00Z'},{suspended:true},{business_setup_complete:false}]) {
      state.spaces=[{...first(),...override}];
      await open(a,'Settings');
      await page.locator('[data-workspace-page=Settings]').waitFor();
      assert.equal(await page.locator('[data-brand-open],'+editor).count(),0);
    }
  });
  await t.test('company names remain literal text at narrow widths',async sub=>{
    const name='Seasons <i>Partners</i> & '+('W'.repeat(65));
    const {page,open}=await fixture(browser,sub,{width:320,spaces:[{...first(),name}]});
    await open();await overview(page,a);
    assert.ok((await page.locator(brand).textContent()).includes(name));
    assert.equal(await page.locator(brand+' i').count(),0);
    await fit(page);await shot(page,'long-name');
  });
});

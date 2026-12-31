'use strict';
// Fictional identities, prices and orders. Chromium handles the real signup,
// account checks, navigation, form validation and handoff, with no network.
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const origin='https://company-signup.invalid',id=n=>'cb100000-1111-4222-8333-'+String(n).padStart(12,'0');
const actor=id(1),email='company@example.invalid';
const offer={id:id(2),plan:'Business',cycle:'Annual',currency:'USD',amount:'120.00',included_seats:5};
const invite={id:id(3),workspace_id:id(4),workspace_name:'Acme & Partners',role:'Reviewer',can_accept:true};
const company={id:id(5),kind:'Business',name:'Established Co',owner_id:actor,plan:'Business'};
const pendingOrder={workspace_name:'New Company',status:'In review',amount:'120.00',currency:'USD',created_at:'2026-12-01T12:00:00Z'};
const read=file=>fs.readFileSync(path.join(__dirname,'../dist',file));
async function fixture(browser,t,options={}) {
  const ctx=await browser.newContext({serviceWorkers:'block',viewport:{width:options.width||1200,height:930}});
  ctx.setDefaultTimeout(6000);
  const calls=[],issues=[],page=await ctx.newPage();
  t.after(async()=>{await ctx.close();assert.deepEqual(issues,[]);});
  page.on('pageerror',e=>issues.push(e.message));
  const state={type:'business',confirmed:true,verified:true,offers:[{...offer}],spaces:[],orders:[],active:true,
    mode:'create',can_create:true,invitations:[],...options};
  const login={access_token:'fictional-login',refresh_token:'fictional-refresh',user:{id:actor,email}};
  const scripts={common:['unsaved-work','currency-data','currency-core','runtime','currencies'],
    signup:['plan-comparison','public-content','auth','public-ui','boot'],
    workspace:['workspace-frame','app','shared','policy-review','boot']};
  const styles=['style','mushavo','theme'];
  const assets=new Set([...Object.values(scripts).flat(),'workspace-billing'].map(s=>s+'.js')
    .concat([...styles,'workspace-billing'].map(s=>s+'.css')));
  await ctx.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url()),p=url.pathname;
    const deny=()=>{issues.push(req.method()+' '+url.href);return route.abort();};
    const send=value=>route.fulfill({json:value});
    if(url.origin!==origin)return deny();
    if(req.resourceType()==='document') {
      if(p==='/checkout/' || (p==='/workspace' && url.searchParams.has('workspace'))) {
        return route.fulfill({contentType:'text/html',body:'<!doctype html><main>Fixture destination</main>'});
      }
      const workspace=p==='/workspace'||p==='/workspace/';
      const config={url:origin,key:'fixture',dualAccounts:state.dual!==false,businessOnboarding:state.pilot!==false};
      const tags=scripts.common.concat(workspace?scripts.workspace:scripts.signup)
        .map(s=>'<script src="/'+s+'.js"></script>').join('');
      return route.fulfill({contentType:'text/html',body:'<!doctype html><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
        '<meta name="policy-versions" content="terms privacy">'+styles.map(s=>'<link rel="stylesheet" href="/'+s+'.css">').join('')+
        '<body data-surface="'+(workspace?'workspace':'auth')+'"><div id="app"></div><dialog id="dialog"></dialog><div id="toast"></div>'+
        '<script>window.MUSHAVO_CONFIG='+JSON.stringify(config)+'</script>'+tags});
    }
    if(assets.has(p.slice(1)))return route.fulfill({contentType:p.endsWith('js')?'application/javascript':'text/css',body:read(p.slice(1))});
    if(['/assets/mushavo-budget.png','/assets/mushavo-budget-wb2.png','/assets/mushavo-m-budget.png',
        '/assets/inter-latin.woff2'].includes(p) && fs.existsSync(path.join(__dirname,'../dist',p.slice(1))))
      return route.fulfill({contentType:p.endsWith('png')?'image/png':'font/woff2',body:read(p.slice(1))});
    if(p==='/favicon.ico'||p.startsWith('/assets/'))return route.fulfill({status:204});
    const body=req.postDataJSON()||{};
    const rpc=p.replace('/rest/v1/rpc/','');
    calls.push({rpc,body});
    if(p==='/auth/v1/settings')return send({mailer_autoconfirm:!state.link});
    if(p==='/auth/v1/signup')return send(state.link?{id:actor}:login);
    if(p==='/auth/v1/token')return send(login);
    if(rpc==='public_plan_comparison')return send({prices:state.offers,
      plans:['Free','Personal','Family','Business'].map(plan=>({plan,features:[],included_seats:5,available:plan!=='Business'||state.active}))});
    if(req.headers().authorization!=='Bearer fictional-login')return deny();
    if(rpc==='app_access')return send({customer:true});
    if(rpc==='account_context')return send({user_id:actor,account_type:state.type});
    if(p==='/rest/v1/workspaces')return send(state.spaces);
    if(rpc==='policy_acceptance_status')return send({user_id:actor,terms_version:'terms',privacy_version:'privacy',accepted_at:'2026-12-20T01:00:00Z'});
    if(rpc==='business_onboarding')return send({mode:state.mode,email_confirmed:state.confirmed,mailbox_verified:state.verified,
      can_create:state.can_create,invitations:state.invitations,price_id:offer.id});
    if(rpc==='business_orders')return send(state.orders);
    if(rpc==='invitation_mailbox_verified')return send(state.proof??state.verified);
    if(rpc==='accept_invite'||rpc==='manage_invite'){state.invitations=[];return send(null);}
    if(rpc==='start_company_checkout')return send(id(6));
    return deny();
  });
  const go=route=>page.goto(origin+route);
  async function authenticate(deepLink='/workspace/') {
    await go('/sign-in/');
    await page.evaluate(value=>checkAccess(value),login);
    await go(deepLink);
  }
  async function signup() {
    await page.locator('#auth-signup input[name=name]').fill('Test Member');
    await page.locator('#signup-email').fill(email);
    for(const name of ['password','confirm'])await page.locator('#signup-'+name).fill('Fictional-password-123');
    await page.locator('#auth-signup [type=submit]').click();
  }
  const requests=name=>calls.filter(c=>c.rpc===name).map(c=>c.body);
  const fit=async ()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Horizontal overflow');
  return {go,authenticate,signup,page,state,requests,fit};
}
test('Business onboarding in isolated Chromium',{skip:!process.env.CHROME_BIN},async t=>{
  const browser=await require('playwright').chromium.launch({executablePath:process.env.CHROME_BIN,
    headless:true,args:['--disable-background-networking','--disable-component-update','--host-resolver-rules=MAP * ~NOTFOUND']});
  t.after(()=>browser.close());
  await t.test('separate signup, first company, annual seats and checkout on a narrow screen',async sub=>{
    const {go,page,signup,requests,fit}=await fixture(browser,sub,{width:320});
    await go('/signup.html');
    await page.locator('.account-path').first().waitFor();
    assert.equal(await page.locator('.account-path').count(),3);
    await fit();
    await page.getByRole('link',{name:/Start a business workspace/}).click();
    await page.locator('#auth-signup').waitFor();await fit();
    assert.doesNotMatch(await page.locator('main').innerText(),/trial|Cashbook|free Personal workspace/);
    await signup();
    await page.locator('[data-form=company-start]').waitFor();await fit();
    const user=requests('/auth/v1/signup')[0];
    assert.equal(user.data.business_signup,'create');
    assert.equal(user.data.signup_price,undefined);
    assert.equal(user.data.signup_agreement.action,'create_account');
    assert.equal(requests('/auth/v1/signup').length,1);
    assert.equal(await page.locator('[name=seats]').inputValue(),'5');
    await page.locator('[name=companyName]').fill('  New Company  ');
    await page.locator('[name=seats]').fill('4');
    assert.equal(await page.locator('[name=seats]').evaluate(el=>el.validity.rangeUnderflow),true);
    await page.locator('[name=seats]').fill('7');
    await page.locator('[name=country]').selectOption('ZW');
    await page.getByRole('button',{name:'Continue to checkout'}).click();
    await page.waitForURL(origin+'/checkout/#handoff='+id(6));
    assert.deepEqual(requests('start_company_checkout'),[{p_name:'New Company',p_price:offer.id,p_seats:7,p_country:'ZW'}]);
    assert.equal(requests('billing_submit').length,0);
  });
  await t.test('the original sign-up keeps an advertised Business price through the confirmation flow',async sub=>{
    const {go,page,signup,requests}=await fixture(browser,sub,{link:true});
    await go('/signup.html?plan=Business&business=create&price='+offer.id+'&cycle=Annual&currency=USD');
    await signup();
    await page.getByText(/Check your inbox/).waitFor();
    assert.equal(requests('/auth/v1/signup')[0].data.signup_price,offer.id);
    assert.equal(requests('business_onboarding').length,0);
    assert.equal(await page.evaluate(()=>sessionStorage.getItem('mb.intent')),null);
  });
  await t.test('join while Business sales are closed, verify proof and accept the invited company only',async sub=>{
    const {go,page,signup,requests,fit}=await fixture(browser,sub,{width:320,mode:'join',active:false,can_create:false,invitations:[invite]});
    await go('/signup.html?business=join');await signup();
    await page.getByText('Acme & Partners',{exact:true}).waitFor();await fit();
    assert.equal(requests('/auth/v1/signup')[0].data.business_signup,'join');
    assert.equal(requests('public_plan_comparison').length,0);
    await page.getByRole('button',{name:'Accept invitation'}).click();
    await page.waitForURL(origin+'/workspace?workspace='+invite.workspace_id+'&tab=Overview');
    assert.deepEqual(requests('accept_invite'),[{p_id:invite.id}]);
    assert.equal(requests('invitation_mailbox_verified').length,1);
    assert.equal(requests('start_company_checkout').length,0);
  });
  await t.test('a stale mailbox or changed role prevents invitation acceptance',async sub=>{
    const {authenticate,page,state,requests}=await fixture(browser,sub,{mode:'join',proof:false,invitations:[invite]});
    await authenticate('/workspace/?invitations=1');
    const accept=page.getByRole('button',{name:'Accept invitation'});
    await accept.click();
    await page.locator('.company-entry [role=alert]').waitFor();
    state.proof=true;state.invitations=[{...invite,role:'Member'}];await accept.click();
    await page.locator('.company-entry [role=alert]').waitFor();
    assert.equal(requests('accept_invite').length,0);
  });
  await t.test('an unverified inbox discloses no invitations and a sign-in with no companies still opens Business',async sub=>{
    const {authenticate,page,state,requests}=await fixture(browser,sub,{mode:'join',verified:false,invitations:[invite]});
    await authenticate();
    await page.getByRole('link',{name:'Verify email'}).waitFor();
    assert.doesNotMatch(await page.locator('main').innerText(),/Acme/);
    state.confirmed=false;await page.reload();
    await page.getByRole('link',{name:'Resend confirmation'}).waitFor();
    assert.equal(requests('accept_invite').length,0);
  });
  await t.test('employee can decline an unavailable invitation but cannot start a second business',async sub=>{
    const {authenticate,page,requests}=await fixture(browser,sub,{mode:'join',can_create:false,
      spaces:[{...company,owner_id:id(7)}],invitations:[{...invite,can_accept:false}]});
    await authenticate('/workspace/?business=join');
    await page.getByRole('button',{name:'Decline'}).waitFor();
    assert.equal(await page.locator('[data-decision=accept], [data-form=company-start]').count(),0);
    page.once('dialog',dialog=>dialog.accept());
    await page.getByRole('button',{name:'Decline'}).click();
    await page.getByText(/No pending invitations/).waitFor();
    assert.deepEqual(requests('manage_invite'),[{p_id:invite.id,p_status:'Declined'}]);
  });
  await t.test('a pending company order blocks another start and an owner can review previous orders',async sub=>{
    const {authenticate,page,state,go,fit}=await fixture(browser,sub,{spaces:[company],can_create:false,orders:[pendingOrder]});
    await authenticate('/workspace/?business=create');
    await page.getByText('In review',{exact:true}).waitFor();
    assert.equal(await page.locator('[data-form=company-start]').count(),0);
    state.orders=[{...pendingOrder,status:'Declined',review_reason:'Check <b>reference</b>'},{...pendingOrder,status:'Approved',workspace_id:company.id}];
    state.can_create=true;
    await go('/workspace/?business=orders');
    await page.getByText('Check <b>reference</b>',{exact:true}).waitFor();
    assert.equal(await page.locator('.company-rows b').count(),0);
    await page.getByRole('link',{name:'Create company'}).click();
    await page.getByRole('heading',{name:'Add another company'}).waitFor();
    await page.locator('[data-form=company-start]').waitFor();await fit();
  });
  await t.test('offer changes, blank names and invalid seats keep the form editable and do not request checkout',async sub=>{
    const {authenticate,page,state,requests,fit}=await fixture(browser,sub,{width:320});
    await authenticate();
    const submit=page.getByRole('button',{name:'Continue to checkout'});
    await page.locator('[name=companyName]').fill('   ');await submit.click();
    await page.getByText(/Enter a company name/).waitFor();
    await page.locator('[name=companyName]').fill('Example Shop');
    await page.locator('[name=seats]').fill('101');await submit.click();
    assert.equal(await page.locator('[name=seats]').evaluate(el=>el.validity.rangeOverflow),true);
    await page.locator('[name=seats]').fill('6');
    state.offers[0].amount='140.00';await submit.click();
    await page.getByText(/price changed/).waitFor();await fit();
    assert.equal(requests('start_company_checkout').length,0);
    assert.equal(await page.locator('[name=companyName]').inputValue(),'Example Shop');
  });
  await t.test('Personal has no access to Business setup and no order RPCs fire',async sub=>{
    const {authenticate,page,requests}=await fixture(browser,sub,{type:'personal',spaces:[{...company,kind:'Personal'}]});
    await authenticate('/workspace/?business=orders');
    await page.getByRole('heading',{name:'Business sign-in required'}).waitFor();
    assert.equal(requests('business_orders').length,0);
    assert.equal(requests('business_onboarding').length,0);
  });
  await t.test('public plan links route Business, Personal and signed-out customers separately',async sub=>{
    const {go,authenticate,page,state}=await fixture(browser,sub,{offers:[offer,{...offer,id:id(7),plan:'Personal',included_seats:1}]});
    const link=name=>page.locator('[data-plan="'+name+'"] [data-plan-cta]');
    const pricing='/pricing?cycle=Annual&currency=USD';
    await go(pricing);
    await link('Business').waitFor();
    assert.match(await link('Business').getAttribute('href'),/signup.html.*business=create/);
    await authenticate(pricing);
    await link('Business').waitFor();
    assert.equal(await link('Business').getAttribute('href'),'/workspace/?business=create&price='+offer.id);
    assert.doesNotMatch(await link('Personal').getAttribute('href'),/tab=Subscription/);
    state.type='personal';
    await page.evaluate(()=>checkAccess());
    await go(pricing);
    await link('Business').waitFor();
    assert.doesNotMatch(await link('Business').getAttribute('href'),/tab=Subscription/);
    await link('Business').click();
    await page.getByRole('heading',{name:'Use a separate sign-in'}).waitFor();
    assert.equal(await page.locator('#auth-signup').count(),0);
  });
  await t.test('login preserves only known Business routes with an optional single offer',async sub=>{
    const {go,page}=await fixture(browser,sub);
    await go('/sign-in/');
    const result=await page.evaluate(price=>{
      const destination=search=>{
        history.replaceState(null,'','/workspace/?'+search);
        return reminderReturnParams()?.toString()||null;
      };
      return ['business=create&price='+price,'business=join','business=orders','business=join&price='+price,
        'business=create&business=orders','business=orders&next=reminder&url=bad','business=create&price=invalid'].map(destination);
    },offer.id);
    assert.deepEqual(result,['business=create&price='+offer.id,'business=join','business=orders',null,null,null,null]);
  });
  await t.test('both switches are required and an ordinary registration sends no Business intent',async sub=>{
    for(const flags of [{pilot:false},{dual:false},{pilot:true,dual:true}]) {
      const {go,page,signup,requests}=await fixture(browser,sub,{...flags,type:'personal',link:true});
      await go(flags.pilot&&flags.dual?'/signup.html?plan=Free':'/signup.html');
      await page.getByText(/Start with a free Personal workspace/).waitFor();
      await signup();await page.getByText(/Check your inbox/).waitFor();
      assert.equal(requests('/auth/v1/signup')[0].data.business_signup,undefined);
    }
  });
});

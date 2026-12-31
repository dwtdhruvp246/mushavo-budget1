'use strict';
// Offline Chromium to disposable PostgreSQL. Only the Auth response,
// REST transport and final workspace destination are simulated. Use run.sh, never a project URL.
const fs=require('node:fs'),assert=require('node:assert/strict');
const {chromium}=require('playwright');
const origin='https://integrated-check.invalid';
const id=n=>'122b0000-0000-4000-8000-'+String(n).padStart(12,'0');
const email=n=>'integrated-'+n+'@example.invalid';
const rpcArgs={
  app_access:[],account_context:[],policy_acceptance_status:[],business_onboarding:[],business_orders:[],
  public_plan_comparison:[],invitation_mailbox_verified:[],accept_invite:['id'],
  start_company_checkout:['price','seats','name','country'],read_browser_checkout:['id'],
  billing_quote:['workspace','price','purchase','seats','name','country'],
  billing_submit:['id','workspace','price','purchase','seats','name','quote','method','date','ref','notes','proof','payer_name']
};
async function invoke(connect,who,endpoint,statement,params) {
  const c=await connect();
  try {
    await c.query('begin');
    await c.query(who?'set local role authenticated':'set local role anon');
    if(who)await c.query("select set_config('request.jwt.claim.sub',$1,true),set_config('request.jwt.claims',$2,true),set_config('request.path',$3,true)",
      [id(who),JSON.stringify({sub:id(who),email:email(who),role:'authenticated',session_id:id(100+who),aal:who===3?'aal2':'aal1'}),endpoint]);
    await c.query('select public.check_app_request()');
    const out=await c.query(statement,params);
    await c.query('commit');
    return out.rows[0]?.value;
  } finally {await c.end();}
}
module.exports=async function integrated(connect) {
  const db=await connect(),issues=[];
  let browser;
  try {
    assert.equal((await db.query("select current_database()='pilot' and inet_server_addr()='127.0.0.1'::inet and mushavo_internal.separated() ok")).rows[0].ok,true);
    await db.query(`
      begin;
      set constraints all immediate;
      update public.billing_catalog set available=true where plan='Business';
      insert into public.prices(id,plan,cycle,currency,amount,included_seats,term_seat_price)
        values('${id(50)}','Business','Annual','USD',120,3,24);
      insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data)
        values('${id(3)}','${email(3)}',now(),'{"staff_only":true}');
      insert into public.staff(user_id,role) values('${id(3)}','Finance');
      insert into auth.mfa_factors(user_id,id,factor_type,status,created_at,updated_at)
        values('${id(3)}','${id(4)}','totp','verified',now(),now());
      insert into auth.sessions(id,user_id,created_at) values('${id(103)}','${id(3)}',now());
      commit;`);
    browser=await chromium.launch({executablePath:process.env.CHROME_BIN,headless:true,
      args:['--disable-background-networking','--disable-component-update','--host-resolver-rules=MAP * ~NOTFOUND']});
    const shot=async (page,name)=>{
      if(process.env.PHASE3_SHOTS)await page.screenshot({path:process.env.PHASE3_SHOTS+'/'+name+'.png',fullPage:true});
    };
    async function signup(who,mode){
      const ctx=await browser.newContext({serviceWorkers:'block',viewport:{width:390,height:860},timezoneId:'UTC'});
      ctx.setDefaultTimeout(7000);
      const page=await ctx.newPage();
      page.on('pageerror',e=>issues.push(e.message));
      const screens={'/signup.html':'signup.html','/workspace':'workspace/index.html','/workspace/':'workspace/index.html',
        '/checkout/':'checkout/index.html'};
      const allowed=new Set(['/plan-comparison.js','/workspace-billing.js','/workspace-billing.css']);
      await ctx.route('**/*',async route=>{
        const req=route.request(),url=new URL(req.url()),p=url.pathname;
        try {
          assert.equal(url.origin,origin);
          if(req.resourceType()==='document'){
            if(url.searchParams.has('workspace'))return route.fulfill({contentType:'text/html',body:'<main>Company destination</main>'});
            assert.ok(Object.hasOwn(screens,p));
            const html=fs.readFileSync('dist/'+screens[p],'utf8')
              .replace(/<link rel="preconnect"[^>]*>/g,'')
              .replace(/<script (?:async )?src="\/(?:pwa-install|release-update)\.js"><\/script>/g,'')
              .replace('<script src="/config.js"></script>','<script>window.MUSHAVO_CONFIG={url:location.origin,key:"test",dualAccounts:true,businessOnboarding:true}</script>');
            for(const tag of html.matchAll(/(?:src|href)="(\/[a-z0-9-]+\.(?:js|css))"/g))allowed.add(tag[1]);
            return route.fulfill({contentType:'text/html; charset=utf-8',body:html});
          }
          if(allowed.has(p))
            return route.fulfill({contentType:p.endsWith('js')?'application/javascript; charset=utf-8':'text/css; charset=utf-8',body:fs.readFileSync('dist'+p)});
          if(['/assets/mushavo-budget-wb2.png','/assets/mushavo-budget.png','/assets/mushavo-m-budget.png','/assets/inter-latin.woff2'].includes(p))
            return route.fulfill({contentType:p.endsWith('png')?'image/png':'font/woff2',body:fs.readFileSync('dist'+p)});
          if(p==='/favicon.ico'||p.startsWith('/assets/'))return route.fulfill({status:204});
          const body=req.postDataJSON()||{};
          if(p==='/auth/v1/settings')return route.fulfill({json:{mailer_autoconfirm:true}});
          if(p==='/auth/v1/signup'){
            assert.equal(body.email,email(who));
            assert.equal(body.data.business_signup,mode);
            await db.query('begin; set local role supabase_auth_admin');
            await db.query(`insert into auth.users(id,email,email_confirmed_at,confirmation_sent_at,encrypted_password,raw_app_meta_data,raw_user_meta_data)
              values($1,$2,now(),now()-interval '1 minute','fixture','{"provider":"email"}',$3)`,[id(who),body.email,body.data]);
            await db.query('commit');
            await db.query('insert into auth.sessions(id,user_id,created_at) values($1,$2,now())',[id(100+who),id(who)]);
            return route.fulfill({json:{access_token:'test-'+who,refresh_token:'refresh-'+who,user:{id:id(who),email:body.email}}});
          }
          const name=p.replace('/rest/v1/rpc/',''),actor=name==='public_plan_comparison'?null:who;
          if(actor)assert.equal(req.headers().authorization,'Bearer test-'+who);
          if(p==='/rest/v1/workspaces'){
            const rows=await invoke(connect,who,'workspaces',"select coalesce(jsonb_agg(to_jsonb(w)),'[]') value from public.workspaces w",[]);
            return route.fulfill({json:rows});
          }
          assert.ok(Object.hasOwn(rpcArgs,name),'Unexpected request '+p);
          const keys=rpcArgs[name].map(s=>'p_'+s);
          assert.deepEqual(Object.keys(body).sort(),[...keys].sort());
          const args=keys.map((key,i)=>key+'=> $'+(i+1)).join(',');
          const value=await invoke(connect,actor,'rpc/'+name,'select public.'+name+'('+args+') value',keys.map(k=>body[k]));
          return route.fulfill({contentType:'application/json',body:JSON.stringify(value??null)});
        } catch(e){issues.push(p+' '+e.message);console.error(p,e.message);return route.abort();}
      });
      await page.goto(origin+'/signup.html');
      await page.locator('.account-path').first().waitFor();
      if(who===1)await shot(page,'01-account-choice');
      await page.locator('.account-path[href*="business='+mode+'"]').click();
      await page.locator('#auth-signup input[name=name]').fill('Example Member');
      await page.locator('#signup-email').fill(email(who));
      for(const field of ['password','confirm'])await page.locator('#signup-'+field).fill('Fictional-password-123');
      await page.locator('#auth-signup [type=submit]').click();
      return page;
    }
    const owner=await signup(1,'create');
    await owner.locator('[name=companyName]').fill('Sample Stationery');
    await owner.locator('[name=seats]').fill('4');
    await owner.locator('[name=country]').selectOption('ZW');
    await shot(owner,'02-company');
    await owner.getByRole('button',{name:'Continue to checkout'}).click();
    await owner.getByText('Review your quote',{exact:true}).waitFor();
    assert.match(await owner.locator('#checkout-content').innerText(),/144\.00/);
    await shot(owner,'03-quote');
    await owner.locator('[data-billing-action=paid-reference]').click();
    await owner.locator('input[name=payerName]').fill('Sample Stationery');
    await owner.locator('input[name=reference]').fill('EXAMPLE-144');
    await owner.locator('[data-web-checkout] [type=submit]').click();
    await owner.getByText('Payment submitted for review',{exact:true}).waitFor();
    await owner.getByRole('button',{name:'View Business orders'}).click();
    await owner.getByText('In review',{exact:true}).waitFor();
    await shot(owner,'04-in-review');
    const invoices=(await db.query('select * from public.invoices where user_id=$1',[id(1)])).rows;
    assert.equal(invoices.length,1);
    assert.equal(Number(invoices[0].amount),144);
    assert.equal((await db.query('select from public.workspaces where owner_id=$1',[id(1)])).rowCount,0);
    await invoke(connect,3,'rpc/billing_review','select public.billing_review($1,true,null) value',[invoices[0].id]);
    await owner.reload();
    await owner.getByText('Approved',{exact:true}).waitFor();
    await shot(owner,'05-approved');
    const spaces=(await db.query('select * from public.workspaces where owner_id=$1',[id(1)])).rows;
    assert.equal(spaces.length,1);
    assert.equal(spaces[0].kind,'Business');
    assert.equal(spaces[0].seats,4);
    console.log('PASS Chromium + PostgreSQL, sign up to USD 144 submission, no workspace until Finance approval, four seats and refreshed orders');
    // Complete the unrelated company settings step in this fixture.
    await db.query('update public.workspaces set business_setup_complete=true where id=$1',[spaces[0].id]);
    await invoke(connect,1,'invites',"insert into public.invites(workspace_id,email,role) values($1,$2,'Reviewer') returning id value",[spaces[0].id,email(2)]);
    const employee=await signup(2,'join');
    const accept=employee.getByRole('button',{name:'Accept invitation'});
    await accept.waitFor();
    await shot(employee,'06-join');
    await accept.click();
    await employee.waitForURL(u=>u.searchParams.get('workspace')===spaces[0].id);
    assert.deepEqual((await db.query('select role,workspace_id from public.members where user_id=$1',[id(2)])).rows,
      [{role:'Reviewer',workspace_id:spaces[0].id}]);
    assert.equal((await db.query('select from public.workspaces where owner_id=$1',[id(2)])).rowCount,0);
    assert.deepEqual(issues,[]);
    console.log('PASS Chromium + PostgreSQL, owner invitation before signup, second browser joins as Reviewer without another workspace');
  } catch(e){
    if(browser)for(const ctx of browser.contexts())for(const page of ctx.pages())
      console.error(page.url(),(await page.locator('body').innerText().catch(()=>'' )).slice(-500));
    throw e;
  } finally {await db.end();await browser?.close();}
};

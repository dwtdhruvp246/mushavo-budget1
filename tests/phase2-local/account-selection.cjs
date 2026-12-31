'use strict';
// Isolated Chromium + PostgreSQL only. Auth tokens and REST transport are
// fixtures. Access, visible workspaces, roles, branding and books use the
// actual SQL paths. Skip unrelated dashboard, book and family widget markup.
const fs=require('node:fs'),assert=require('node:assert/strict');
const {chromium}=require('playwright');
const origin='https://selection-check.invalid';
const id=n=>'124b0000-0000-4000-8000-'+String(n).padStart(12,'0');
const email=n=>'selection-'+n+'@example.invalid';
const token=n=>({access_token:'fixture-'+n,refresh_token:'refresh-'+n,user:{id:id(n),email:email(n)}});
const rpcArgs={
  app_access:[],account_context:[],policy_acceptance_status:[],business_onboarding:[],business_orders:[],
  free_payment_states:['p_workspace'],member_role:['w'],business_book:['p_workspace'],
  save_company_brand:['p_workspace','p_expected','p_brand'],business_notice_count:['p_workspace'],
  record_workspace_visit:['p_workspace'],reminder_prompt:['p_workspace','p_later'],
  reports_access:['p_workspace'],cashbook_access:['p_workspace']
};
const renderers={
  '/command-center.js':"globalThis.commandCenter=()=>'<h1 data-dashboard>Dashboard</h1>'",
  '/business-ledger.js':"globalThis.businessLedger={read:(_,s)=>rpc('business_book',{p_workspace:s.w.id}),"+
    "render:()=>'<h1 data-overview>Overview</h1>'}",
  '/business-receipts.js':'globalThis.businessReceipts={}',
  '/family-hub.js':"globalThis.familyHubScreen=()=>'';globalThis.checkFamilyNotices=()=>{};"
};
async function invoke(connect,who,endpoint,sql,params=[]) {
  const c=await connect();
  try {
    await c.query('begin; set local role authenticated');
    await c.query("select set_config('request.jwt.claim.sub',$1,true),set_config('request.jwt.claims',$2,true),set_config('request.path',$3,true)",
      [id(who),JSON.stringify({sub:id(who),email:email(who),role:'authenticated',session_id:id(100+who),aal:'aal1'}),endpoint]);
    await c.query('select public.check_app_request()');
    const out=await c.query(sql,params);
    await c.query('commit');
    return out.rows[0]?.value;
  } finally {await c.end();}
}
module.exports=async function accountSelection(connect){
  const db=await connect(),issues=[],reads=[],books=[];
  let browser,logins=0;
  try {
    assert.equal((await db.query(`
      select current_database()='selection' and inet_server_addr()='127.0.0.1'::inet and mushavo_internal.separated()
        and not exists(select from mushavo_internal.notice_mail_config where enabled_at is not null)
        and not exists(select from auth.users) ok`)).rows[0].ok,true);
    await db.query('begin; set constraints all immediate');
    for(const who of [1,2,3]) {
      const metadata=who===1?{provider:'email'}:{provider:'email',account_type:'business'};
      await db.query(`insert into auth.users(id,email,email_confirmed_at,confirmation_sent_at,encrypted_password,raw_app_meta_data,raw_user_meta_data)
        values($1,$2,now(),now()-interval '1 minute','fixture',$3,$4)`,[id(who),email(who),metadata,
        {full_name:'Selection '+who,signup_agreement:{action:'create_account',terms:'2026-12-24.1',privacy:'2026-12-26.1'}}]);
      await db.query('insert into auth.sessions(id,user_id,created_at) values($1,$2,now())',[id(who+100),id(who)]);
    }
    const personal=(await db.query("select id from public.workspaces where owner_id=$1 and kind='Personal'",[id(1)])).rows[0].id;
    for(const [n,label] of [[20,'Harare Books'],[21,'Gweru & Co']])
      await db.query(`insert into public.workspaces(id,owner_id,name,kind,plan,paid_through,business_setup_complete,currency,seats)
        values($1,$2,$3,'Business','Business',now()+interval '1 year',true,'USD',4)`,[id(n),id(2),label]);
    await db.query('commit');
    const offer=await invoke(connect,2,'invites',"insert into public.invites(workspace_id,email,role) values($1,$2,'Member') returning id value",[id(20),email(3)]);
    await invoke(connect,3,'rpc/accept_invite','select public.accept_invite($1) value',[offer]);
    await invoke(connect,2,'rpc/save_company_brand','select public.save_company_brand($1,null,$2) value',[id(20),{accent:'plum',initials:'HB3'}]);

    browser=await chromium.launch({executablePath:process.env.CHROME_BIN,headless:true,
      args:['--disable-background-networking','--disable-component-update','--host-resolver-rules=MAP * ~NOTFOUND']});
    const html=fs.readFileSync('dist/workspace/index.html','utf8')
      .replace(/<link rel="preconnect"[^>]*>/g,'')
      .replace(/<script (?:async )?src="\/(?:pwa-install|release-update)\.js"><\/script>/g,'')
      .replace('<script src="/config.js"></script>','<script>window.MUSHAVO_CONFIG={url:location.origin,key:"test",dualAccounts:true,businessOnboarding:true}</script>');
    const allowed=new Set(Array.from(html.matchAll(/(?:src|href)="(\/[a-z0-9-]+\.(?:js|css))"/g),m=>m[1]));
    async function visit(initial){
      const ctx=await browser.newContext({serviceWorkers:'block',timezoneId:'UTC',viewport:{width:1366,height:900},
        storageState:{cookies:[],origins:[{origin,localStorage:[{name:'mb.session',value:JSON.stringify(token(initial))}]}]}});
      ctx.setDefaultTimeout(8000);
      const page=await ctx.newPage();
      page.on('pageerror',e=>issues.push(e.message));
      await ctx.route('**/*',async route=>{
        const req=route.request(),url=new URL(req.url()),p=url.pathname;
        try {
          assert.equal(url.origin,origin);
          if(req.resourceType()==='document') {
            assert.ok(['/workspace','/workspace/'].includes(p));
            return route.fulfill({contentType:'text/html; charset=utf-8',body:html});
          }
          if(Object.hasOwn(renderers,p))return route.fulfill({contentType:'application/javascript',body:renderers[p]});
          if(/^\/(command-center|business-ledger|family-hub)\.css$/.test(p))return route.fulfill({contentType:'text/css',body:''});
          if(allowed.has(p))return route.fulfill({contentType:p.endsWith('js')?'application/javascript; charset=utf-8':'text/css; charset=utf-8',body:fs.readFileSync('dist'+p)});
          if(['/assets/mushavo-budget-wb2.png','/assets/mushavo-m-budget.png','/assets/inter-latin.woff2'].includes(p))
            return route.fulfill({contentType:p.endsWith('png')?'image/png':'font/woff2',body:fs.readFileSync('dist'+p)});
          if(p==='/favicon.ico'||p.startsWith('/assets/'))return route.fulfill({status:204});
          const body=req.postDataJSON()||{};
          if(p==='/auth/v1/token'){
            assert.equal(initial,1);
            assert.equal(url.searchParams.get('grant_type'),'password');
            assert.deepEqual(body,{email:email(2),password:'Local-test-only!'});
            assert.doesNotMatch(req.headers().authorization||'',/fixture-/);
            ++logins;
            return route.fulfill({json:token(2)});
          }
          const who=(initial===1?[1,2]:[3]).find(n=>req.headers().authorization==='Bearer '+token(n).access_token);
          assert.ok(who,'Unexpected account token');
          if(p==='/rest/v1/workspaces'){
            const rows=await invoke(connect,who,'workspaces',"select coalesce(jsonb_agg(to_jsonb(w) order by kind desc,id),'[]') value from public.workspaces w");
            reads.push([who,rows.map(w=>w.id)]);
            return route.fulfill({json:rows});
          }
          if(['/rest/v1/bills','/rest/v1/payments'].includes(p)){
            assert.equal(who,1);
            assert.ok(url.search.includes(personal));
            return route.fulfill({json:[],headers:{'Content-Range':'*/0'}});
          }
          const name=p.replace('/rest/v1/rpc/','');
          assert.ok(Object.hasOwn(rpcArgs,name),'Unexpected request '+p);
          const keys=rpcArgs[name];
          assert.deepEqual(Object.keys(body).sort(),[...keys].sort());
          const args=keys.map((k,i)=>k+'=> $'+(i+1)).join(',');
          const query=name==='free_payment_states'
            ?"select coalesce(jsonb_agg(f),'[]') value from public.free_payment_states($1) f"
            :'select public.'+name+'('+args+') value';
          const value=await invoke(connect,who,'rpc/'+name,query,keys.map(k=>body[k]));
          if(name==='business_book'){
            assert.ok(value);
            books.push([who,body.p_workspace]);
          }
          return route.fulfill({contentType:'application/json',body:JSON.stringify(value??null)});
        } catch(e){issues.push(p+' '+e.message);console.error(p,e.message);return route.abort();}
      });
      await page.goto(origin+'/workspace/');
      return page;
    }
    const menu=page=>page.locator('[data-account-menu]:visible').first().click();
    const choose=(page,n)=>page.locator('[data-account-switch="'+id(n)+'"]').click();
    async function loaded(page,selector,who,workspace,tab) {
      await page.locator(selector).waitFor();
      await page.waitForLoadState('networkidle');
      const query=new URL(page.url()).searchParams;
      assert.equal(query.get('workspace'),workspace);
      assert.equal(query.get('tab'),tab);
      assert.equal(await page.evaluate(()=>sessionStorage.getItem('mb.active.v2')),id(who));
      assert.deepEqual(issues,[]);
    }
    const slots=page=>page.evaluate(()=>mushavoAccounts.list().sort((a,b)=>a.id.localeCompare(b.id)));
    const pair=who=>[1,2].map(n=>({id:id(n),accountType:n===1?'personal':'business',active:n===who}));
    const brand=page=>page.locator('[data-business-brand]');
    const picker=page=>page.locator('[data-company-picker]');
    const page=await visit(1);
    await loaded(page,'[data-dashboard]',1,personal,'Dashboard');
    assert.deepEqual(reads.at(-1),[1,[personal]]);
    await menu(page);
    await page.locator('[data-account-add]').click();
    const form=page.locator('[data-account-form]');
    await form.locator('[name=email]').fill(email(2));
    await form.locator('[name=password]').fill('Local-test-only!');
    await form.locator('[type=submit]').click();
    await page.locator('[data-account-switch]').waitFor();
    assert.deepEqual(await slots(page),pair(1));
    assert.equal(await page.locator('[data-account-add]').count(),0);
    await choose(page,2);
    await loaded(page,'[data-overview]',2,id(20),'Overview');
    assert.deepEqual(await slots(page),pair(2));
    assert.deepEqual(reads.at(-1),[2,[id(20),id(21)]]);
    assert.equal(await brand(page).locator('.company-role').textContent(),'Owner');
    assert.equal(await brand(page).locator('.company-monogram').textContent(),'HB3');
    assert.equal(await brand(page).getAttribute('data-accent'),'plum');
    assert.deepEqual(await picker(page).locator('option').allTextContents(),['Gweru & Co','Harare Books']);
    const before=reads.length;
    await picker(page).selectOption(id(21));
    await page.waitForURL(url=>url.searchParams.get('workspace')===id(21));
    await loaded(page,'[data-overview]',2,id(21),'Overview');
    assert.ok(reads.length>before,'Picker did not obtain fresh workspace access');
    assert.deepEqual(books.slice(-2),[[2,id(20)],[2,id(21)]]);
    assert.equal(await picker(page).inputValue(),id(21));
    assert.equal(await brand(page).getAttribute('data-accent'),'ocean');

    await page.goto(origin+'/workspace?workspace='+id(21)+'&tab=Settings');
    await loaded(page,'[data-brand-open]',2,id(21),'Settings');
    await page.locator('[data-brand-open]').click();
    const editor=page.locator('[data-brand-form]');
    await editor.locator('input[name=initials]').fill('g2');
    await editor.locator('label[data-accent=teal]').click();
    await editor.locator('[type=submit]').click();
    await loaded(page,'[data-business-brand][data-accent=teal]',2,id(21),'Settings');
    assert.equal(await brand(page).locator('.company-monogram').textContent(),'G2');
    await menu(page);
    await choose(page,1);
    await loaded(page,'[data-dashboard]',1,personal,'Dashboard');
    assert.deepEqual(await slots(page),pair(1));
    assert.equal(await brand(page).count(),0);
    assert.doesNotMatch(await page.locator('#app').textContent(),/Harare Books|Gweru & Co/);
    await menu(page);
    await choose(page,2);
    await loaded(page,'[data-overview]',2,id(21),'Overview');
    assert.equal(await brand(page).getAttribute('data-accent'),'teal');
    assert.equal(await brand(page).locator('.company-monogram').textContent(),'G2');
    assert.equal(logins,1);
    await page.context().close();

    const worker=await visit(3);
    await loaded(worker,'[data-overview]',3,id(20),'Overview');
    assert.deepEqual(reads.at(-1),[3,[id(20)]]);
    assert.equal(await picker(worker).count(),0);
    assert.equal(await brand(worker).locator('.company-role').textContent(),'Member');
    assert.equal(await brand(worker).locator('.company-monogram').textContent(),'HB3');
    assert.equal(await brand(worker).locator('strong').textContent(),'Harare Books');
    const count=books.length;
    await worker.goto(origin+'/workspace?workspace='+id(21)+'&tab=Overview');
    await worker.locator('[data-reopen-account]').waitFor();
    assert.equal(await brand(worker).count(),0);
    await invoke(connect,2,'rpc/remove_member','select public.remove_member($1,$2) value',[id(20),id(3)]);
    await worker.goto(origin+'/workspace/');
    await worker.locator('[data-entry-panel]').waitFor();
    assert.deepEqual(reads.at(-1),[3,[]]);
    assert.equal(books.length,count,'An unavailable company was read');
    assert.doesNotMatch(await worker.locator('#app').textContent(),/Harare Books|Gweru & Co/);
    assert.deepEqual(issues,[]);
    console.log('PASS Chromium + PostgreSQL two sign-ins, owner company selection, saved branding, employee scope and withdrawal');
  } finally {if(browser)await browser.close();await db.end();}
};

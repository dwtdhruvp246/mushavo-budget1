'use strict';

// One real login, reload, policy review and draft resume on loopback. The signed
// browser checkout must never treat a handoff as a login or payment approval.
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createServer}=require('node:http'),{spawn}=require('node:child_process');
const read=name=>fs.readFileSync(path.join(__dirname,'../dist',name));
const checkout='0fab0074-c4f0-4bec-adc5-5e2b9ad86b7c';
const workspace='8bb10847-0734-4bc8-ac74-775b328a521f',invoice='78d781dd-5160-40ee-9957-b924a087ea70';
const account={user:{id:'owner',email:'owner@example.invalid'},access_token:'test-customer'};
const draft={workspace_id:workspace,invoice_id:invoice,request_id:invoice,plan:'Business',currency:'ZAR',cycle:'Annual',
  name:'Example',purchase_type:'renew',requested_seats:5,amount:'99.95',status:'Awaiting payment'};
async function exercise(){
  const check=(ok,label)=>{if(!ok)throw Error(label);};
  const get=s=>document.querySelector(s);
  async function wait(s) {
    for(let i=0;i<150;i++){
      if(get(s))return get(s);
      await new Promise(resolve=>setTimeout(resolve,30));
    }
    throw Error('Missing '+s);
  }
  const step=sessionStorage.getItem('fixture');
  check(!location.hash&&!location.search&&location.pathname==='/checkout/','Expected clean URL');
  check(history.state?.checkoutId,'Missing handoff');
  if(!step){
    const f=await wait('#auth-login');
    check(!get('[data-web-checkout]')&&!session,'Checkout appeared without authentication');
    f.elements.email.value='owner@example.invalid';
    f.elements.password.value='fictional-password';
    sessionStorage.setItem('fixture','signed-in');
    f.requestSubmit();
    return;
  }
  if(step==='signed-in'){
    const agreement=await wait('[data-policy-check]');
    check(!get('[data-web-checkout]'),'Payment before policy acceptance');
    agreement.click();get('[data-policy-accept]').click();
  }
  await wait('form[data-web-checkout] input[name=reference]');
  check(data.w.kind==='Business'&&data.userId==='owner','Wrong workspace or account');
  check(get('#checkout-content').textContent.includes('99.95')&&!get('[data-injected]'),'Draft or label mismatch');
  check(get('[data-billing-action=checkout-finish]'),'Missing exit');
  check(document.documentElement.scrollWidth<=innerWidth+1,'Checkout overflow');
  if(step==='signed-in'){
    sessionStorage.setItem('fixture','restored');
    location.reload();
    return;
  }
  check(step==='restored','Expected resumed draft');
  // Cross-tab sign-out must remove checkout and its data immediately.
  localStorage.removeItem('mb.session');
  window.dispatchEvent(new StorageEvent('storage',{key:'mb.session'}));
  check(!get('[data-web-checkout]')&&!data&&!session,'Checkout active after account change');
  await fetch('/result',{method:'POST',body:'passed'});
}
async function run(){
  const chrome=[process.env.CHROME_BIN,'/usr/bin/google-chrome','/usr/bin/chromium'].find(p=>p&&fs.existsSync(p));
  assert.ok(chrome,'Install Chrome for the checkout browser test.');
  const profile=fs.mkdtempSync(path.join(os.tmpdir(),'checkout-chrome-'));
  const html=read('checkout/index.html').toString().replace(/<link rel="preconnect"[^>]*>/g,'')
    .replace('</body>','<script>('+exercise.toString()+')().catch(e=>fetch("/result",{method:"POST",body:e.stack||String(e)}));</script></body>');
  const [terms,privacy]=html.match(/name="policy-versions" content="([^"]+)"/)[1].split(' ');
  let done,fail,accepted=null,reads=0,logins=0;
  const result=new Promise((resolve,reject)=>{done=resolve;fail=reject;});
  const server=createServer(async(req,res)=>{
    const send=(value,type='application/json')=>{
      res.writeHead(200,{'content-type':type,'Cache-Control':'no-store','Referrer-Policy':'no-referrer',
        'Content-Security-Policy':"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; form-action 'none'"});
      res.end(type==='application/json'?JSON.stringify(value):value);
    };
    try{
      const u=new URL(req.url,'http://localhost'),p=u.pathname;
      assert.ok(!req.url.includes(checkout)&&!req.headers.referer?.includes(checkout),'Handoff in request URL');
      if(p==='/checkout/')return send(html,'text/html');
      if(p==='/config.js')return send('window.MUSHAVO_CONFIG={url:location.origin,key:"test"};','text/javascript');
      if(/^\/(?:assets\/)?[-\w]+\.(?:js|css|woff2|png)$/.test(p)){
        const types={'.js':'text/javascript','.css':'text/css','.woff2':'font/woff2','.png':'image/png'};
        return send(read(p.slice(1)),types[path.extname(p)]);
      }
      if(p==='/manifest.webmanifest'||p==='/favicon.ico')return res.writeHead(204).end();
      let body='';
      for await(const chunk of req)body+=chunk;
      if(p==='/result'){done(body);return send(null);}
      const args=body?JSON.parse(body):{};
      if(p==='/auth/v1/token'){
        assert.equal(args.email,account.user.email);
        assert.equal(u.searchParams.get('grant_type'),'password');
        logins++;
        return send(account);
      }
      assert.equal(req.headers.authorization,'Bearer test-customer');
      if(p==='/rest/v1/rpc/app_access')return send({customer:true});
      if(p==='/rest/v1/rpc/accept_policies'){
        assert.deepEqual(args,{p_terms:terms,p_privacy:privacy});
        accepted=new Date().toISOString();
      }
      if(['/rest/v1/rpc/policy_acceptance_status','/rest/v1/rpc/accept_policies'].includes(p))
        return send({user_id:'owner',terms_version:terms,privacy_version:privacy,accepted_at:accepted});
      assert.ok(accepted,'The checkout loaded before the policy review');
      if(p==='/rest/v1/rpc/read_browser_checkout'){
        assert.equal(req.method,'POST');assert.deepEqual(args,{p_id:checkout});reads++;
        return send(draft);
      }
      if(p==='/rest/v1/workspaces'){
        assert.equal(u.searchParams.get('id'),'eq.'+workspace);
        return send([{id:workspace,name:'Studio <em data-injected>example</em>',owner_id:'owner',kind:'Business',currency:'ZAR'}]);
      }
      if(p==='/rest/v1/prices'){res.setHeader('Content-Range','*/0');return send([]);}
      if(p==='/rest/v1/rpc/billing_summary'){
        assert.deepEqual(args,{p_workspace:workspace});
        return send({role:'Owner',status:'Active',plan:'Business'});
      }
      throw Error('Unexpected checkout route '+p);
    }catch(error){res.writeHead(500).end();fail(error);}
  });
  await new Promise((ok,no)=>{server.once('error',no);server.listen(0,'127.0.0.1',ok);});
  const child=spawn(chrome,['--headless=new','--no-sandbox','--no-first-run','--disable-gpu','--disable-dev-shm-usage',
    '--disable-background-networking','--window-size=540,900','--user-data-dir='+profile,
    'http://127.0.0.1:'+server.address().port+'/checkout/#handoff='+checkout],{stdio:'ignore'});
  child.once('error',fail);
  child.once('exit',()=>fail(Error('Chrome exited before checkout finished.')));
  const ended=new Promise(resolve=>child.once('close',resolve));
  const timer=setTimeout(()=>fail(Error('Checkout timed out. Logins '+logins+', reads '+reads)),35000);
  try {
    assert.equal(await result,'passed');
    assert.equal(logins,1);assert.equal(reads,2);
    console.log('Chrome verified the checkout link, sign-in, policy gate, owner billing, invoice reload and account change.');
  } finally {
    clearTimeout(timer);
    child.kill();await ended;
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
    // Chrome's profile writer can outlast the launcher process briefly.
    await fs.promises.rm(profile,{recursive:true,force:true,maxRetries:12,retryDelay:150});
  }
}
run().catch(error=>{console.error(error);process.exitCode=1;});

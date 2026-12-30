'use strict';
// Controls 10–24, 36, 38–40, 51–52, 58–60, 83–84, 90–92, 97, 113 and 119.
// Exercise actual selection, owner checks and async handoff without using a real account.
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict'),path=require('node:path');
const dist=path.join(__dirname,'../dist');
const phone=fs.existsSync(path.join(dist,'mobile.js'));
const uuid='d71af2c2-1173-4079-bfab-5ffba45c2b82',invoice='baa33a3a-86d8-4525-8ccd-9d6afc57d437';
const person='owner',calls=[],handlers={},links=[],errors=[],host={};
const escape=s=>String(s??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
let markup,response=()=>uuid;
const ctx=vm.createContext({Intl,crypto,URLSearchParams,navigator:{language:'en-GB',onLine:true},
  document:{addEventListener:(n,fn)=>handlers[n]=fn,body:{classList:{contains:()=>phone},dataset:{surface:'workspace'}},
    getElementById:()=>host,querySelector:()=>null},
  session:{user:{id:person},appAccess:{customer:true}},location:{search:'',assign:url=>links.push(url)},
  safe:escape,displayText:escape,annualOnly:(p,c)=>p==='Business'&&c==='Monthly',notify:t=>errors.push(t),
  dlg:{open:false,close(){this.open=false;}},modal:(t,html)=>{ctx.dlg.open=true;markup=t+html;},
  rpc:async(n,a)=>{calls.push({n,a});return response();}});
if(phone)ctx.phoneCheckout={open:async id=>links.push(id)};
const run=src=>vm.runInContext(src,ctx);
for(const f of ['currency-data','currency-core','workspace-billing'])run(fs.readFileSync(path.join(dist,f+'.js'),'utf8'));
const billing=run('const money=formattedAmount;workspaceBilling');
const prices=['Personal','Family','Business'].map((plan,i)=>({id:'price-'+i,plan,cycle:i?'Annual':'Monthly',
  currency:'USD',amount:'10.00',included_seats:i?4:1,monthly_seat_price:'2.00'}));
const catalog=prices.map(p=>({plan:p.plan,available:true,included_seats:p.included_seats}));
function scope(kind) {
  const w={kind,id:kind,plan:kind==='Personal'?'Free':kind,owner_id:person,name:'Fixture <'+kind+'>',currency:'USD'};
  return ctx.data={w,spaces:[w],role:'Owner',userId:person,billing:{id:w.id,role:'Owner',plan:w.plan,catalog,prices,
    cycle:kind==='Personal'?'Monthly':'Annual',currency:'USD',status:'Active',started_at:'2026-01-01',paid_through:'2099-01-01',seats:5,used:2}};
}
function form(extra={}) {
  const error={textContent:''};
  const f={elements:Object.assign([],extra),isConnected:true,matches:q=>!q.includes('free]')||q.includes('purchase]'),
    querySelector:s=>s==='[data-billing-error]'?error:null,reportValidity:()=>true,setAttribute(){},removeAttribute(){},error};
  return f;
}
const go=f=>handlers.submit({target:f,preventDefault(){}});
(async()=>{
  for(const kind of ['Personal','Family','Business']) {
    const d=scope(kind);
    await billing.open('renew',kind);
    assert.ok(ctx.dlg.open && markup.includes('data-start-checkout'));
    assert.doesNotMatch(markup,/name="(method|reference|paymentDate|proof)"|Fixture </);
    const before=calls.length;
    const f=form();
    await Promise.all([go(f),go(f)]);
    assert.equal(f.error.textContent,'');
    assert.equal(calls.length,before+1);
    assert.equal(calls.at(-1).a.p_workspace,d.w.id);
    assert.equal(calls.at(-1).a.p_purchase,'renew');
    assert.equal(links.at(-1),phone?uuid:'/checkout/#handoff='+uuid);
    if(kind==='Personal')continue;
    await billing.open('seats',kind);
    await go(form({seats:{value:'3'}}));
    assert.equal(calls.at(-1).a.p_purchase,'seats');
    assert.equal(calls.at(-1).a.p_seats,3);
  }
  for(const plan of ['Family','Business']) {
    scope('Personal');
    const p=prices.find(p=>p.plan===plan);
    await billing.open('choose','Personal',plan,p.id);
    const f=form({seats:{value:'7'},workspaceName:{value:'New '+plan}});
    await go(f);
    assert.deepEqual(JSON.parse(JSON.stringify(calls.at(-1).a)),{p_workspace:'Personal',p_price:p.id,p_purchase:'new',p_seats:7,p_name:'New '+plan,p_country:null});
  }
  let d=scope('Family');
  d.billing.invoices=[{id:invoice,workspace_id:d.w.id,user_id:person,status:'Awaiting payment',amount:'5.00',currency:'ZAR',plan:'Family',cycle:'Annual',purchase_type:'renew'}];
  const btn={dataset:{billingAction:'resume-invoice',id:invoice},isConnected:true,closest:()=>null};
  await handlers.click({target:{closest:()=>btn}});
  assert.match(markup,/Resume payment/);
  await go(form());
  assert.deepEqual(JSON.parse(JSON.stringify(calls.at(-1).a)),{p_workspace:d.w.id,p_invoice:invoice});
  assert.deepEqual(errors,[]);
  const count=links.length;
  response=()=>uuid+'&extra=bad';
  await billing.open('renew','Family');
  const invalid=form();
  await go(invalid);
  assert.match(invalid.error.textContent,/could not be verified/);
  response=()=>{d.billing.role='Member';return uuid;};
  await go(form());
  assert.equal(links.length,count);
  d=scope('Business');
  await billing.open('renew','Business');
  response=()=>{scope('Personal');return uuid;};
  await go(form());
  assert.equal(links.length,count);
  assert.ok(calls.every(r=>r.n==='start_browser_checkout'));
  if(!phone) {
    d=scope('Personal');
    ctx.browserCheckout={};
    const h={id:uuid,request_id:invoice,workspace_id:d.w.id,plan:'Personal',cycle:'Monthly',status:'In review'};
    for(const status of ['In review','Approved','Declined']) {
      await billing.checkout(d,{...h,status});
      assert.doesNotMatch(host.innerHTML,/<form/);
      assert.match(host.innerHTML,/submitted for review|Payment approved|Payment declined/);
    }
    await assert.rejects(billing.checkout(d,{...h,workspace_id:'Family'}));
    d.w.owner_id='stranger';
    await assert.rejects(billing.checkout(d,h));
  }
  console.log((phone?'Android':'Web')+' checkout selection passed for all plans, places, existing drafts, double taps, role changes and opaque links.');
})().catch(e=>{console.error(e);process.exitCode=1;});

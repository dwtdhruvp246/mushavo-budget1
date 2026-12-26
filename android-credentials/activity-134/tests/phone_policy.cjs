'use strict';

// Controls 5–9, 10–24, 41–47, 58–59, 61–63, 72–76, 79–80, 101–105, 117–119.
// Fictional users and local fixtures only. No policy receipts on a live account.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {spawnSync}=require('node:child_process'),os=require('node:os'),vm=require('node:vm');
const {pathToFileURL}=require('node:url');
const sourceOnly=process.argv[2]==='--source-only';
const dir=sourceOnly?path.resolve(__dirname,'../android-credentials/web'):process.argv[2];
assert.ok(dir&&path.isAbsolute(dir),'Supply the absolute directory of extracted APK assets');
const read=name=>fs.readFileSync(path.join(dir,name),'utf8');
const file=name=>pathToFileURL(path.join(dir,name)).href;
const legacy=process.argv[3]==='--legacy-1333';
const current=require('../dist/policy-content.js').versions;
const offered=legacy?{terms:'2026-12-24.1',privacy:'2026-12-24.1'}:current;
const next=legacy?current:{terms:current.terms,privacy:'2027-01-01.1'};
assert.ok(read('account-forms.js').includes("signup_agreement:{action:'create_account',terms:'"+offered.terms+"',privacy:'"+offered.privacy+"'}"));
const phone=read('phone-policy.js');
const helpers=code=>{
  const start=code.indexOf('  function canManage('),end=code.indexOf('  function policyLink(');
  assert.ok(start>0&&end>start&&code.slice(start,end).includes('  function pendingControls('));
  return code.slice(start,end);
};
assert.equal(helpers(phone),helpers(fs.readFileSync(path.resolve(__dirname,'../dist/policy-review.js'),'utf8')),
  'Limited cancellation controls must agree across clients');
const summary=vm.runInNewContext(phone.slice(phone.indexOf('  function summary('),phone.indexOf('  function canManage('))+'\nsummary');
assert.equal(summary('2026-12-21.2','2026-12-21.3'),'');
if(legacy){
  assert.match(summary(offered.terms,offered.privacy),/15 days[\s\S]*Family[\s\S]*Business[\s\S]*password manager/);
}else{
  const web=fs.readFileSync(path.resolve(__dirname,'../dist/policy-review.js'),'utf8');
  const text=source=>source.slice(source.indexOf('  function summary('),source.indexOf('  function canManage('));
  assert.equal(text(phone),text(web),'Same policy change summary on phone and web');
  assert.match(summary(offered.terms,offered.privacy),/active days[\s\S]+Zimbabwe time[\s\S]+Super Admins[\s\S]+7 and 30 days/);
  assert.equal(summary('2026-12-24.1','2026-12-24.1'),'');
}
assert.equal(summary(next.terms,next.privacy),'','Never describe a new version with a stale summary');
if(sourceOnly){
  console.log('Policy text and signup marker checks passed. Source-only mode skips APK and browser interactions.');
  process.exit(0);
}
for(const entry of ['admin.html','app.html']){
  const html=read(entry);
  assert.equal(html.split('src="/phone-policy.js"').length,2);
  assert.ok(html.includes('href="/phone-policy.css"'));
  assert.ok(html.indexOf('src="/phone-policy.js"')<html.indexOf('src="/mobile.js"'));
}
assert.match(read('staff.js'),/phonePolicy\?\.mount\(document.getElementById\(['"]staff-content['"]\)\)/);
assert.match(read('runtime.js'),/window\.phonePolicy\?\.clear\(\)/);
assert.match(read('mobile.js'),/mobileLinks = new Set\(\['\/privacy'.*'\/terms'/);

async function exercise(offered,next){
  const check=(value,label)=>{if(!value)throw Error(label);};
  const el=query=>document.querySelector(query);
  const tick=()=>new Promise(resolve=>setTimeout(resolve,0));
  const tap=async query=>{const target=el(query);check(target&&!target.disabled,'Unavailable '+query);target.click();await tick();};
  const pair={terms_version:offered.terms,privacy_version:offered.privacy,user_id:'alice',accepted_at:null};
  const request={kind:'workspace',status:'Scheduled',id:'w',workspace_name:'<script> Example',
    can_cancel:true,due_at:'2030-01-10T02:00:00Z'};
  let record=pair,locked=false,changes=0,reads=0,accepts=0,stale=false,seenRole=false,failures=2;
  const panel='#policy-dialog[open]',box='[data-policy-check]',accept='[data-policy-accept]';
  const mount=async()=>{phonePolicy.mount(el('main'));await tick();};
  const reset=()=>{phonePolicy.clear();record=pair;};
  window.session={user:{id:'alice'},appAccess:{customer:true}};
  window.data={userId:'alice'};
  window.safe=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
  window.phoneLock={blocked:()=>locked};
  window.notify=()=>{};
  window.rpc=async(name,body)=>{
    if(name==='policy_acceptance_status'){
      reads++;
      if(failures>0){failures--;throw Error('Offline fixture');}
      return record;
    }
    if(name==='closure_centre'){
      return {requests:[request,{...request,id:'x',kind:'transfer'},{...request,id:'y',can_cancel:false},
        {...request,id:'z',incoming:true},{...request,id:'b',status:'Completed'}]};
    }
    if(name==='closure_command'){
      check(Object.keys(body).length===2&&body.p_action==='cancel'&&body.p_id==='w','Unexpected cancellation scope');
      changes++;return {id:'w',status:'Cancelled'};
    }
    if(name==='accept_policies'){
      accepts++;
      check(body.p_terms===record.terms_version&&body.p_privacy===record.privacy_version,'Wrong pair submitted');
      if(stale){
        stale=false;record={...pair,terms_version:next.terms,privacy_version:next.privacy};
        throw Object.assign(Error(),{code:'22023'});
      }
      seenRole=!!session.appAccess.staff_role;
      return {...record,accepted_at:'2026-12-26T12:34:56Z'};
    }
    throw Error('Unexpected request');
  };
  await mount();
  const retry='[data-policy-retry]';
  check(el(panel)&&el(retry)&&el('[data-signout]')&&!el(box)&&!el(accept)&&!el('[data-policy-summary]')&&
    el('a[href="/terms"]')&&el('a[href="/privacy"]'),'Unavailable check offered assent or blocked the documents');
  await tap('[data-policy-requests]');
  check(el('[data-policy-cancel]')&&!accepts&&!changes,'Cancellation unavailable after failure');
  await tap('[data-policy-requests]');
  locked=true;await tap(retry);locked=false;
  check(reads===1,'Retried behind app lock');
  await tap(retry);
  check(reads===2&&el(panel)&&!el(retry).disabled&&!el(box)&&!accepts,'Repeated failure must stay recoverable');
  await tap(retry);
  check(el(panel)&&el('[data-policy-summary]')&&!el(box).checked&&el(accept).disabled,'Missing explicit review');
  check(el(panel).scrollWidth<=el(panel).clientWidth+1,'Dialog has horizontal overflow');
  check(el('a[href="/terms"]')?.textContent.includes(offered.terms)&&el('a[href="/privacy"]')?.textContent.includes(offered.privacy),
    'Document links and offered versions');
  await tap(box);
  await tap('[data-policy-requests]');
  check(el(accept).disabled&&!el(box).checked&&document.querySelectorAll('[data-policy-cancel]').length===1&&
    !el('[data-policy-list] script')&&el('[data-policy-list]').textContent.includes('<script> Example'),'Deletion scope or escaped workspace name');
  await tap('[data-policy-cancel]');
  await tap('[data-policy-keep]');
  check(changes===0&&accepts===0,'Keeping a request caused a write');
  await tap('[data-policy-cancel]');
  locked=true;await tap('[data-policy-confirm-cancel]');locked=false;
  check(changes===0,'Cancellation while locked');
  await tap('[data-policy-confirm-cancel]');
  check(changes===1&&accepts===0&&el(panel)&&el('[data-policy-result]').textContent.includes('cancelled'),'Cancellation must not accept or close review');
  await tap(box);stale=true;await tap(accept);
  check(el(panel)&&!el(box).checked&&el(accept).disabled&&!el('[data-policy-summary]')&&
    el('a[href="/terms"]').textContent.includes(next.terms)&&
    el('a[href="/privacy"]').textContent.includes(next.privacy),'A changed policy needs fresh review');
  await tap(box);await tap(accept);
  check(!el(panel)&&accepts===2,'No valid customer receipt');
  reset();
  record={...pair,terms_version:'2026-12-21.2',privacy_version:'2026-12-21.3'};
  await mount();
  check(!el('[data-policy-summary]')&&el('a[href="/privacy"]').textContent.includes('2026-12-21.3'),'Incorrect pre-release summary');
  reset();
  record={...pair,user_id:'someone-else'};
  await mount();
  check(el(panel)&&el(retry)&&!el(box)&&!el(accept),'Another customer’s agreement appeared');
  reset();
  window.adminPage=()=>{};
  window.adminData={userId:'alice',role:'Support'};
  session.appAccess={customer:false,staff_role:'Support',staff_mfa_required:true};
  const before=reads;await mount();
  session.appAccess.staff_mfa_required=false;adminData.role='Finance';await mount();
  check(before===reads,'Staff review ran before MFA or for a different staff role');
  adminData.role='Support';failures=1;await mount();
  check(el(retry)&&!el('[data-policy-requests]')&&el('[data-signout]'),'Staff-only failure exposed customer actions');
  await tap(retry);
  check(el(panel)&&!el('[data-policy-requests]')&&el('[data-signout]'),'Staff-only review exposed customer actions');
  await tap(box);session.user.id='changed';await tap(accept);
  check(accepts===2,'Previous user supplied staff receipt');
  session.user.id='alice';reset();await mount();await tap(box);await tap(accept);
  check(seenRole&&accepts===3&&!el(panel)&&changes===1,'Staff-only agreement did not complete');
  reset();record={...pair,accepted_at:'2026-12-24T12:34:56Z'};failures=1;await mount();
  await tap(retry);
  check(!el(panel)&&accepts===3,'A valid receipt should not prompt again');
}

const chrome=[process.env.CHROME_BIN,'/usr/bin/google-chrome','/usr/bin/google-chrome-stable','/usr/bin/chromium']
  .find(x=>x&&fs.existsSync(x));
assert.ok(chrome,'Set CHROME_BIN to an installed Chrome');
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'phone-policy-'));
try{
  const page=path.join(temp,'fixture.html');
  fs.writeFileSync(page,'<!doctype html><meta charset="utf-8">'+
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src file: \'unsafe-inline\'; style-src file: \'unsafe-inline\'">'+
    '<link rel="stylesheet" href="'+file('phone-policy.css')+'"><style>:root{--mb-safe-top:0px;--mb-safe-bottom:0px;--mb-font:sans-serif}</style>'+
    '<body><main></main><output>pending</output><script src="'+file('phone-policy.js')+'"></script>'+
    '<script>const report=s=>document.querySelector("output").textContent=s;('+exercise.toString()+')('+JSON.stringify(offered)+','+JSON.stringify(next)+
    ').then(()=>report("passed")).catch(e=>report(e.message));</script>');
  const result=spawnSync(chrome,['--headless=new','--no-sandbox','--disable-dev-shm-usage','--disable-gpu',
    '--disable-background-networking','--allow-file-access-from-files','--user-data-dir='+path.join(temp,'profile'),
    '--window-size=360,740','--virtual-time-budget=5000','--dump-dom',pathToFileURL(page).href],
    {encoding:'utf8',timeout:30000,maxBuffer:1024*1024});
  assert.equal(result.status,0,result.error?.message||'Chrome failed');
  const outcome=result.stdout.match(/<output>([^<]*)<\/output>/)?.[1];
  assert.equal(outcome,'passed','Android policy review checks failed at '+outcome);
  console.log('Chrome verified signed Android review, failed status retries, staff restrictions, cancellation without acceptance and version changes.');
}finally{
  fs.rmSync(temp,{recursive:true,force:true,maxRetries:10,retryDelay:150});
}

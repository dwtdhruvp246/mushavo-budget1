'use strict';

// Load the actual staff console with a fictional catalogue. No account or
// network connection is used. Database permissions are tested independently.
const assert=require('node:assert/strict');
const fs=require('node:fs'), os=require('node:os'), path=require('node:path');
const {pathToFileURL}=require('node:url');
const {spawnSync}=require('node:child_process');


async function exercise(width) {
  const errors=[];
  window.addEventListener('error',e=>errors.push(e.message+' at '+e.lineno));
  const check=(ok,message)=>{if(!ok)throw Error(message+' at '+width);};
  const find=q=>document.querySelector(q), click=q=>{const el=find(q);check(el,'Missing '+q);el.click();};
  const rows=()=>[...document.querySelectorAll('[data-feature-row]')];
  const preview=()=>find('[data-pf-cards]')?.shadowRoot;
  const pause=()=>new Promise(done=>setTimeout(done,32));
  const form=()=>find('[data-form="plan-features"]');
  const name=row=>row.querySelector('[data-pf-label]');
  const write=(input,value)=>{input.value=value;input.dispatchEvent(new Event('input',{bubbles:true}));};
  const checkWidth=()=>check(document.documentElement.scrollWidth<=width+1 && dlg.scrollWidth<=dlg.clientWidth+1,'Horizontal page overflow');
  const data={plans:Object.entries(planComparison.plans).map(([plan,info])=>({...info,plan,available:true,revision:0,display_features:null})),
    prices:[{plan:'Family',cycle:'Monthly',amount:'8.00',id:'test-f',currency:'USD',included_seats:6},
      {plan:'Business',cycle:'Annual',amount:'321.123',id:'test-b',currency:'KWD',included_seats:7}]};
  const family=data.plans[2],writes=[],unexpected=[];
  let outcome='ok',role='Super Admin',confirmations=0,release;
  session={user:{id:'fixture',email:'operator@example.invalid'},access_token:'fixture'};
  window.confirm=()=>{confirmations++;return true;};
  window.fetch=async(input,options)=>{
    const route=new URL(input).pathname.split('/').pop(), request=JSON.parse(options.body||'{}');
    if(options.headers.Authorization!=='Bearer fixture' || options.method!=='POST') unexpected.push('Unverified call');
    if(route==='staff_notifications')return Response.json({role,unread:0,total:0,watermark:'0',items:[],preferences:{}});
    if(route==='staff_navigation')return Response.json({role,customer:false,rows:[],total:0,plans:data.plans.map(p=>({plan:p.plan,available:true,priced:true}))});
    if(route==='staff_plan_features'&&role==='Super Admin')return Response.json(data);
    if(route==='save_plan_features'&&role==='Super Admin'){
      writes.push(request);
      if(outcome==='wait') await new Promise(resolve=>release=resolve);
      if(outcome==='offline') throw Error('Fictional offline');
      if(outcome==='stale') return Response.json({code:'40001',message:'Changed'},{status:409});
      if(outcome==='revoked'){role='Finance';return Response.json({message:'Denied'},{status:403});}
      if(request.p_plan!=='Family'||request.p_revision!==family.revision||Object.keys(request).sort().join()!=='p_plan,p_revision,p_rows')unexpected.push('Invalid request');
      family.revision++;
      family.display_features=request.p_rows;
      return Response.json(data);
    }
    unexpected.push(route);
    return Response.json({message:'Unexpected call'},{status:403});
  };
  await adminPage();
  check(find('[data-preview-plans]')&&document.querySelectorAll('[data-edit-features]').length===4,'Plan controls missing');
  click('[data-preview-plans]'); await pause();
  check(preview()?.querySelectorAll('.plan-card').length===4,'Plan grid missing');
  check(!preview().querySelector('a[href]')&&!form()&&!writes.length,'Preview can purchase or changed data');
  checkWidth();
  click('[data-close]');
  const open=async()=>{click('[data-edit-features="Family"]');await pause();check(form()&&!form().hidden,'Editor unavailable');};
  await open();
  // Regression for a delayed close event from a previously closed preview.
  dlg.dispatchEvent(new Event('close'));
  check(dlg.open && form()?.isConnected,'Late close removed the new editor');
  checkWidth();
  check(rows().length===10,'Default features');
  const hidden=name(rows()[0]).value;
  rows()[0].querySelector('[data-pf-visible]').click();
  rows()[1].querySelector('[data-pf="delete"]').click();
  click('[data-pf="add"]');
  write(name(rows().at(-1)),name(rows()[0]).value.toLowerCase());
  click('[data-pf="preview"]');
  check(!preview() && !name(rows().at(-1)).validity.valid,'Duplicate accepted');
  const label='Print & export "full"';
  write(name(rows().at(-1)),label);
  write(rows().at(-1).querySelector('[data-pf-scope]'),'Only on request');
  const pick=rows().at(-1).querySelector('select');
  pick.value='no';pick.dispatchEvent(new Event('input',{bubbles:true}));
  rows().at(-1).querySelector('[data-pf="up"]').click();
  check(name(rows().at(-2)).value===label,'Reorder failed');
  click('[data-pf="preview"]');await pause();
  const pane=preview();
  check(!writes.length,'Preview made a write');
  check(pane && form().hidden,'Preview unavailable '+JSON.stringify({pane:!!pane,hidden:form()?.hidden,busy:find('[data-pf="preview"]')?.disabled,errors,invalid:rows().map(r=>name(r).validationMessage).filter(Boolean),open:dlg.open}));
  const card=pane.querySelector('#family');
  const shown=[...card.querySelectorAll('[data-feature]')];
  check(shown.length===9 && !card.innerText.includes(hidden) && shown.at(-2).dataset.feature===label &&
    shown.at(-2).dataset.included==='false' && shown.at(-2).textContent.includes('Only on request'),'Draft visibility, label or note');
  check(card.querySelector('[data-plan-seats]').textContent==='6','Price-specific seats missing');
  check(!pane.querySelector('[data-plan-cta][href]')&&pane.querySelector('#free [data-plan-cta]').inert,'Preview action enabled');
  pane.querySelector('[data-annual-pricing]').click();
  check(pane.querySelector('#business [data-price]').textContent.includes('321.123'),'Annual three-place amount');
  checkWidth();
  check(unsavedWork.hasPending(),'Preview lost draft protection');
  click('[data-pf="back"]');
  check(!form().hidden && name(rows().at(-2)).value===label && !writes.length,'Back lost draft');
  outcome='offline';
  click('form[data-form="plan-features"] [type=submit]'); await pause();
  check(dlg.open && !find('[data-pf-error]').hidden && name(rows().at(-2)).value===label,'Offline failure lost draft');
  outcome='wait';
  const save=()=>click('form[data-form="plan-features"] [type=submit]');
  save();await pause();save();
  check(writes.length===2 && find('[data-close]').disabled && release,'Multiple writes during save');
  release(); await pause();
  check(!dlg.open && family.revision===1 && family.display_features[0].visible===false,'Save failed');
  await open();
  check(!rows()[0].querySelector('[data-pf-visible]').checked && name(rows().at(-2)).value===label,'Reopen lost draft');
  outcome='stale';write(name(rows()[1]),'Another change');save();await pause();
  check(dlg.open && find('[data-pf-error]').textContent.includes('elsewhere'),'Stale overwrite');
  click('[data-pf="reload"]');await pause();
  check(name(rows()[1]).value!=='Another change','Reload failed');
  for(const el of rows())el.querySelector('[data-pf="delete"]').click();
  check(!find('[data-pf-empty]').hidden,'Empty state missing');
  outcome='ok';save();await pause();
  check(family.display_features.length===0,'Clearing all restored defaults');
  await open();click('[data-pf="reset"]');save();await pause();
  check(family.display_features===null&&confirmations===2,'Default reset failed');
  await open();outcome='revoked';save();await pause();
  check(!dlg.open && !find('[data-edit-features]') && !find('[data-preview-plans]'),'Revoked role retained editor');
  check(!unexpected.length,unexpected.join('/'));
}
const chrome=[process.env.CHROME_BIN,'/usr/bin/google-chrome','/usr/bin/google-chrome-stable','/usr/bin/chromium'].find(p=>p&&fs.existsSync(p));
assert.ok(chrome,'Set CHROME_BIN to a local Chrome executable.');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'editor-check-'));
try {
  const widths=[320,375,1366];
  const asset=name=>pathToFileURL(path.join(__dirname,'../dist',name)).href;
  const styles=['style','staff','staff-finance','mushavo','theme','plan-editor'].map(n=>'<link rel="stylesheet" href="'+asset(n+'.css')+'">').join('');
  const scripts=['unsaved-work','runtime','currency-data','currency-core','currencies','plan-comparison','staff','plan-editor','shared']
    .map(n=>'<script src="'+asset(n+'.js')+'"></script>').join('');
  const frame='<!doctype html><html lang="en"><head><meta charset="utf-8">'+styles+
    '<script>window.MUSHAVO_CONFIG={url:"https://fixture.invalid",key:"fictional"}</script></head>'+
     '<body data-surface="staff"><div id="app"></div><dialog id="dialog"></dialog><div id="toast"></div>'+scripts;
  let parent='<!doctype html><html><body><script>window.addEventListener("message",event=>{'+
    'document.getElementById("result-"+event.data.width).textContent=event.data.result;});</script>';
  for (const width of widths) {
    const name='check-'+width+'.html';
    const test='const done=result=>parent.postMessage({width:'+width+',result},"*");'+
      '('+exercise.toString()+')('+width+').then(()=>done("passed")).catch(e=>done(e.stack||String(e)));';
    fs.writeFileSync(path.join(tmp,name),frame+'<script>'+test+'</script></body></html>');
    parent+='<output id="result-'+width+'">pending</output><iframe width="'+width+'" height="820" src="'+name+'?tab=Plans"></iframe>';
  }
  fs.writeFileSync(path.join(tmp,'index.html'),parent+'</body></html>');
  const result=spawnSync(chrome,['--headless=new','--no-sandbox','--disable-dev-shm-usage','--disable-gpu',
    '--disable-background-networking','--allow-file-access-from-files','--user-data-dir='+path.join(tmp,'profile'),
    '--window-size=1440,2700','--virtual-time-budget=6000','--dump-dom',pathToFileURL(path.join(tmp,'index.html')).href],
    {encoding:'utf8',timeout:35000,maxBuffer:2*1024*1024});
  assert.equal(result.status,0,result.error?.message||result.stderr);
  for(const width of widths) {
    const output=new RegExp('<output id="result-'+width+'">([^<]*)</output>').exec(result.stdout)?.[1];
    assert.equal(output,'passed','Plan editor at '+width+'px: '+output);
  }
  console.log('Plan feature editor, private draft preview, empty lists, conflicts, retries and revocation passed at 320, 375 and 1366 px in Chrome.');
} finally {
  fs.rmSync(tmp,{recursive:true,force:true,maxRetries:5,retryDelay:100});
}

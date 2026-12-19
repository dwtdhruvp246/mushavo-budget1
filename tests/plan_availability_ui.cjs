'use strict';

// Load the actual staff console with a fictional catalogue. No account or
// network connection is used. Database permissions are tested independently.
const assert=require('node:assert/strict');
const fs=require('node:fs'), os=require('node:os'), path=require('node:path');
const {pathToFileURL}=require('node:url');
const {spawnSync}=require('node:child_process');

async function exercise(width) {
  const check=(ok,message)=>{if(!ok)throw Error(message);};
  const find=selector=>document.querySelector(selector);
  const toggle=name=>find('[data-staff-plan="'+name+'"]');
  const status=name=>find('[data-plan-status="'+name+'"]')?.textContent;
  const note=name=>find('[data-plan-feedback="'+name+'"]')?.textContent;
  const active=name=>toggle(name)?.getAttribute('aria-checked');
  const flush=()=>new Promise(done=>setTimeout(done,15));
  const catalogue={Free:true,Personal:true,Family:true,Business:false};
  const prices=[{plan:'Personal'},{plan:'Family'},{plan:'Family'}];
  const writes=[],unexpected=[];
  let role='Super Admin', reads=0, outcome='ok', resume;
  session={user:{id:'fixture',email:'operator@example.invalid'},access_token:'fixture'};
  window.fetch=async (input,options)=>{
    const {pathname,searchParams:params}=new URL(input);
    const request=options.body&&JSON.parse(options.body);
    if(options.headers.Authorization!=='Bearer fixture') unexpected.push('Missing staff session');
    if(pathname==='/rest/v1/rpc/staff_notifications' && options.method==='POST' && request?.p_filter==='Count')
      return Response.json({role,unread:0,total:0,watermark:'0',items:[],preferences:{}});
    if(pathname==='/rest/v1/rpc/staff_navigation' && request?.p_tab==='Plans') {
      if(options.method!=='POST' || Object.keys(request).sort().join()!=='p_country,p_offset,p_tab' ||
          request.p_offset!==0 || request.p_country!==null) unexpected.push('Invalid Plans request');
      if(role!=='Super Admin') return Response.json({role,customer:false});
      reads++;
      // Price rows are paged separately. An empty directory page must still
      // distinguish a configured plan from one with no active price.
      const plans=Object.entries(catalogue).map(([plan,available])=>({
        plan,available,priced:prices.some(price=>price.plan===plan)
      }));
      return Response.json({role,customer:false,rows:[],total:0,plans});
    }
    if(role!=='Super Admin') unexpected.push('Read or write outside the Super Admin role');
    if(options.method==='PATCH' && pathname==='/rest/v1/billing_catalog') {
      const plan=params.get('plan')?.slice(3), next=request.available;
      writes.push(plan);
      if(!Object.hasOwn(catalogue,plan) || params.get('plan')!=='eq.'+plan ||
          params.get('available')!=='eq.'+String(!next) || options.headers.Prefer!=='return=representation' ||
          typeof next!=='boolean' || Object.keys(request).join()!=='available') unexpected.push('Unsafe catalogue write');
      if(outcome==='hold') await new Promise(done=>{resume=done;});
      if(outcome==='offline') throw Error('Fictional network failure');
      if(outcome==='revoked') {
        role='Finance';
        return Response.json({message:'Access denied'},{status:403});
      }
      if(catalogue[plan]===next) return Response.json([]);
      catalogue[plan]=next;
      return Response.json([{plan,available:next}]);
    }
    unexpected.push(options.method+' '+pathname);
    return Response.json({message:'Unexpected fixture request'},{status:400});
  };

  function verify() {
    check(!unexpected.length,unexpected.join(' / '));
    check(innerWidth===width && document.documentElement.scrollWidth<=width+1,'Page overflow');
    check(document.querySelectorAll('[data-staff-plan]').length===4,'Expected one switch per plan');
    for(const [plan,on] of Object.entries(catalogue)) {
      const control=toggle(plan), bounds=control?.getBoundingClientRect();
      check(control?.matches('button[role=switch]') && active(plan)===String(on),plan+' switch state');
      check(control.getAttribute('aria-label')?.includes(plan) && control.hasAttribute('aria-describedby'),plan+' lacks accessible context');
      check(bounds.width>0 && bounds.left>=0 && bounds.right<=width+1 && bounds.height>0,plan+' switch clipped');
      check(!control.disabled && control.textContent.includes(on?'On':'Off'),plan+' switch label');
    }
  }
  await adminPage();
  verify();
  check(reads===1,'Plans must load in one verified request');
  check(/coming soon/i.test(status('Business')),'Missing Business price must show Coming soon');
  check(!/coming soon/i.test(status('Free')+' '+status('Family')),'Free and priced Family mislabeled');

  outcome='hold';
  toggle('Business').click();
  await flush();
  check(resume && active('Business')==='false' && toggle('Business').disabled,'Unconfirmed changes must wait for the server');
  toggle('Business').click();
  resume();
  await flush();
  check(writes.join()==='Business' && catalogue.Business,'Repeated click submitted more than one update');
  check(/coming soon/i.test(status('Business')),'Enabling an unpriced plan must keep Coming soon');
  verify();
  outcome='ok';
  prices.push({plan:'Business'});
  const before=reads;
  find('[data-staff-refresh]').click();
  await flush();
  check(reads===before+1 && !/coming soon/i.test(status('Business')),'Refresh must read new prices once');
  verify();
  for(const name of ['Business','Free','Family','Personal']) {
    const old={...catalogue};
    toggle(name).click();
    await flush();
    check(writes.at(-1)===name && catalogue[name]!==old[name] && /saved/i.test(note(name)),name+' did not switch off');
    for(const other of Object.keys(old))if(other!==name)check(old[other]===catalogue[other],'Another plan changed');
    verify();
  }
  const beforeReturn=reads;
  await adminPage('navigate');
  check(reads===beforeReturn+1,'Returning to Plans must recheck the live catalogue once');
  verify();
  clearStaffView();
  await adminPage();
  verify();
  outcome='offline';
  toggle('Personal').click();
  await flush();
  check(active('Personal')==='false' && /refresh/i.test(note('Personal')),'A failed save looked successful');
  await adminPage();
  outcome='ok';
  catalogue.Family=true; // Another operator changed it after this screen loaded.
  toggle('Family').click();
  await flush();
  check(/refresh/i.test(note('Family')),'A stale update looked successful');
  await adminPage();
  verify();

  outcome='revoked';
  toggle('Business').click();
  await flush();
  check(role==='Finance' && !toggle('Business') && !catalogue.Business,'Role change left admin controls active');
  const count=reads;
  for(role of ['Support','Finance']) {
    await adminPage();
    check(!find('[data-staff-plan]') && !find('a[href*="tab=Plans"]') && reads===count,role+' gained Plans access');
  }
  check(!unexpected.length,unexpected.join(' / '));
}

const chrome=[process.env.CHROME_BIN,'/usr/bin/google-chrome','/usr/bin/google-chrome-stable','/usr/bin/chromium'].find(p=>p&&fs.existsSync(p));
assert.ok(chrome,'Set CHROME_BIN to a local Chrome executable.');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'staff-plan-check-'));
try {
  const widths=[320,375,1366];
  const asset=name=>pathToFileURL(path.join(__dirname,'../dist',name)).href;
  const styles=['style','staff'].map(n=>'<link rel="stylesheet" href="'+asset(n+'.css')+'">').join('');
  const scripts=['unsaved-work','runtime','currency-data','currency-core','currencies','plan-comparison','staff','shared']
    .map(n=>'<script src="'+asset(n+'.js')+'"></script>').join('');
  const frame='<!doctype html><html lang="en"><head><meta charset="utf-8">'+styles+
    '<script>window.MUSHAVO_CONFIG={url:"https://fixture.invalid",key:"fictional"}</script></head>'+
    '<body><div id="app"></div><dialog id="dialog"></dialog><div id="toast"></div>'+scripts;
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
    assert.equal(output,'passed','Admin plan switches at '+width+'px: '+output);
  }
  console.log('Admin plan switches, missing prices, failed and stale saves, refresh and role changes passed at 320, 375 and 1366 px in Chrome.');
} finally {
  fs.rmSync(tmp,{recursive:true,force:true,maxRetries:5,retryDelay:100});
}

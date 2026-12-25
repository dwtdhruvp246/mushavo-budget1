'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
async function main(){
const results=[];
const dist=process.argv[2];
for(const [system,dir] of [['web','dist/'],['APK',dist?dist+'/':'dist/']]){
 const read=name=>fs.readFileSync(dir+name+'.js','utf8');
 const app=read('app'),rt=read('runtime');
 const between=(file,start,stop)=>{const i=file.indexOf(start),j=file.indexOf(stop,i+start.length);assert.ok(i>=0&&j>i,start);return file.slice(i,j)};
 const session={user:{id:'person',email:'person@example.invalid'}};
 const home={id:'h',owner_id:'person',kind:'Personal',currency:'USD',additional_currencies:['EUR']};
 const family={id:'f',owner_id:'parent',kind:'Family',currency:'ZAR',paid_through:'2099-01-01'};
 const company={...family,id:'company',kind:'Business',business_setup_complete:true};
 const data={w:home,spaces:[home,family],userId:'person'};
 const callbacks={},calls=[];
 const window={Capacitor:{Plugins:{Browser:{open:async ({url})=>calls.push(url)}}},phoneForms:{open:async what=>calls.push(what)}};
 const document={addEventListener:(n,fn)=>callbacks[n]=fn,querySelector:()=>null};
 const ctx=vm.createContext({document,session,data,window,staffIcon:()=>'',form:(a,b)=>b,currencyPreferencesFields:()=>'',currencyPicker:()=>'',budgetingCurrencyCodes:c=>[c],notify:text=>calls.push(text)});
 const run=(s)=>vm.runInContext(s,ctx);
 run(between(read('workspace-frame'),'const workspaceUrl','const workspaceLogo'));
 run(between(rt,'const safe=','// ISO 3166')+between(rt,'function displayText(','const money')+between(rt,'const btn=','const loc=')+between(app,'function installmentButton(','document.addEventListener(')+between(app,'function personalCurrencyWorkspace(','function billCurrencyPicker(')+between(app,'function settingsCard(','function exchangeContents('));
 if(system==='APK'){
   const js=dist?read('mobile'):fs.readFileSync('android-credentials/web/mobile.js','utf8');
   run(between(js,'const nativeApp =','let leaving = false;')+'let leaving=false;\n'+between(js,"document.addEventListener('click',async event=>{\n  const account","function phoneBack("));
 }else{
   for(const endpoint of ['forgot-password','privacy','terms'])assert.ok(fs.existsSync(dir+endpoint+'/index.html'));
 }
 for(const [w,role] of [[home,'Owner'],...[family,company].flatMap(space=>['Owner','Reviewer','Member','Viewer'].map(r=>[space,r]))]){
   data.w=role==='Owner'?{...w,owner_id:'person'}:w;data.role=role;
   const html=run("workspaceSettings()");
   const links=[...html.matchAll(/<a [^>]*?href="([^"]*)">([^<]+)<\/a>/g)].map(m=>m[1]);
   const destinations=w===family?['/workspace?workspace=f&amp;tab=Family%20%26%20Members']:
    w===company&&role==='Owner'?['/workspace?workspace=company&amp;tab=Settings&amp;company=details','/workspace?workspace=company&amp;tab=Team']:[];
   assert.deepEqual(links,['/forgot-password','/privacy#requests','/terms',...destinations]);
   const actions={};
   for(const href of links){
    calls.length=0;let cancelled=false;
    if(system==='APK'){
     const link={getAttribute:()=>href,closest:()=>null};
     await callbacks.click({target:{closest:sel=>sel==='a[href]'?link:null},preventDefault:()=>{cancelled=true;}});
    }
    actions[href]=cancelled?(calls.length?calls[0]:'NO ACTION'):href;
   }
   if(system==='APK'){
    for(const href of destinations)assert.equal(actions[href],href);
    assert.equal(actions['/forgot-password'],'https://mushavobudget.com/forgot-password/');
    assert.match(actions['/privacy#requests'],/^https:\/\/mushavobudget.com\/privacy#requests$/);
    assert.match(actions['/terms'],/^https:\/\/mushavobudget.com\/terms$/);
   }
   results.push({system,workspace:w.kind,role,...actions});
 }
 if(system==='APK'){
    const previous=session.user;
   window.Capacitor.Plugins.Browser.open=async()=>{throw Error('Unavailable');};
   calls.length=0;
   const tap=href=>callbacks.click({target:{closest:sel=>sel==='a[href]'?{getAttribute:()=>href,closest:()=>null}:null},preventDefault(){}});
   await tap('/forgot-password');
   assert.match(calls.pop(),/mushavobudget\.com\/forgot-password/);
   await tap('/forgot-password?next=other');
   assert.equal(calls.length,0);
   assert.equal(session.user,previous);
   session.user=null;
    await callbacks.click({target:{closest:sel=>sel==='button[data-phone-account]'?{dataset:{phoneAccount:'forgot'}}:null},preventDefault(){}});
    assert.deepEqual(calls,['forgot']);
    console.log('Signed-out recovery button triggered the expected forgot form');
 }else{
   const root={innerHTML:''},location={hash:'',search:''};
   const boot=read('boot').replace(/\nstart\(\);\s*$/,'');
   const context={root,session,location,URLSearchParams,loc:()=>'/forgot-password',publicSite:{pages:{}},nav:()=>'',foot:()=>'',authPage:m=>'opening '+m};
   await vm.runInNewContext(boot+'\nstart()',context);
   assert.match(root.innerHTML,/opening forgot/);
   console.log('Signed-in website routed to the password reset request form');
 }
}
assert.equal(results.length,18);
console.log('Settings reset, privacy, terms and signed-out recovery routes passed on web and Android.');
}
main().catch(e=>{console.error(e);process.exitCode=1});

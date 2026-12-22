'use strict';
// Exercise actual scripts with a clock and fictional records, without a server.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const settle=()=>new Promise(resolve=>setImmediate(resolve));
const load=(context,...files)=>files.forEach(file=>
  vm.runInContext(fs.readFileSync('dist/'+file+'.js','utf8'),context,{filename:file+'.js'}));

async function staffTraffic(){
  let now=10000, unread=1;
  const reads=[], timers=[], events={};
  const element=()=>({isConnected:true,addEventListener(type,fn){events[type]=fn;},
    setAttribute(){},querySelector:()=>element(),replaceChildren(){}});
  const document=element(),window=element(),trigger=element(),panel=element(),badge=element();
  trigger.querySelector=()=>badge;
  const root={...element(),querySelector:key=>({'[data-staff-bell]':trigger,'[data-staff-notifications]':panel})[key]};
  const location={pathname:'/admin',search:''};
  const schedule=(_fn,delay)=>timers.push(delay);
  window.setInterval=window.setTimeout=schedule;
  const context=vm.createContext({AbortController,location,document,window,root,Intl,URLSearchParams,
    pageForms:new Map(),navigator:{onLine:true},session:{user:{id:'staff'}},q:path=>path,
    Date:class extends Date{static now(){return now;}},setInterval:schedule,setTimeout:schedule,
    rpc:async(name,args)=>{
      reads.push([name,args.p_filter]);
      return {role:'Finance',unread,preferences:{},items:[],total:0};
    }});
  load(context,'plan-comparison','staff');
  const run=source=>vm.runInContext(source,context);
  run("adminData={userId:'staff',role:'Finance'};staffBell.mount('reload')");
  await settle();
  assert.equal(badge.textContent,'1');
  now+=3600000;
  await settle();
  assert.deepEqual(timers,[],'Idle staff tabs must not schedule Supabase requests');
  assert.deepEqual(reads,[['staff_notifications','Count']]);
  unread=4;
  run("staffBell.mount('navigate')");
  assert.equal(reads.length,1,'Selecting the same staff page repeated the count');
  location.search='?tab=Finance';
  run("staffBell.mount('navigate')");
  events.focus();
  events.visibilitychange();
  await settle();
  assert.equal(badge.textContent,'4');
  location.search='?tab=Dashboard';
  run("staffBell.mount('navigate')");
  events.online();
  assert.equal(reads.length,2,'Nearby navigation and return events must share one count');
  now+=4000;
  document.hidden=true;
  events.visibilitychange();
  context.navigator.onLine=false;
  document.hidden=false;
  events.focus();
  assert.equal(reads.length,2);
  context.navigator.onLine=true;
  events.online();
  events.focus();
  await settle();
  assert.equal(reads.length,3);
  run("staffBell.mount('refresh')");
  await settle();
  assert.equal(reads.length,4,'Explicit staff refresh must still get the latest count');
  now+=4000;
  context.session.user.id='other';
  events.focus();
  assert.equal(reads.length,4,'A stale session repeated its previous account’s request');
}

async function workspaceTraffic(){
  let now=0;
  const requests=[],assets=[],app={};
  const home={kind:'Personal',plan:'Free',owner_id:'fixture',id:'home',currency:'USD'};
  const fixture={userId:'fixture',w:home,spaces:[home],bills:[],payments:[],
    generation:0,checkedAt:0,pending:new Map()};
  const context=vm.createContext({Intl,URL,URLSearchParams,fixture,assets,
    Date:class extends Date{static now(){return now;}},
    location:{origin:'https://test.invalid',pathname:'/workspace',search:'?workspace=home&tab=Dashboard'},
    document:{addEventListener(){},getElementById:()=>null,querySelector:key=>key==='#app'?app:null},
    navigator:{onLine:true},localStorage:{getItem:()=>null,setItem(){}},
    window:{addEventListener(){},MUSHAVO_CONFIG:{}},
    request:async path=>{requests.push(path);return [];}});
  load(context,'currency-data','currency-core','runtime','currencies','workspace-frame','app','shared');
  vm.runInContext("data=fixture;session={user:{id:'fixture'}};api=request;ensureWorkspaceFeature=async name=>assets.push(name)",context);
  const link={href:'https://test.invalid/workspace?workspace=home&tab=Cashbook',hasAttribute:()=>false};
  for(now of [25000,27500,31000]){
    for(const type of ['pointerover','focusin'])context.prepareWorkspaceLink({type,target:{closest:()=>link}});
    await settle();
    assert.deepEqual(requests,[],'Hover or focus fetched workspace data at '+now+' ms');
  }
  assert.ok(assets.includes('cashbook'),'Static feature preloading was lost');
}

Promise.all([staffTraffic(),workspaceTraffic()]).then(()=>{
  console.log('Staff idle, return, navigation and customer hover request limits passed.');
}).catch(error=>{console.error(error);process.exitCode=1;});

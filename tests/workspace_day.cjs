'use strict';
// Fictional dates and records only. Reuse the actual bill calculation, renderer
// and Android reconciliation code, changing neither the system clock nor data.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
process.env.TZ = 'Africa/Johannesburg';

async function exercise(android) {
  let instant = Date.parse('2026-12-31T23:59:55+02:00'), editing = false;
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [instant])); }
    static now() { return instant; }
  }
  const app = {}, listeners = {}, timers = [];
  const on = (name,fn) => (listeners[name] ||= []).push(fn);
  const emit = (name,event) => (listeners[name] || []).forEach(fn=>fn(event));
  const interval = fn => timers.push(fn);
  const home = {kind:'Personal',plan:'Free',name:'Home',owner_id:'fixture',id:'home',currency:'USD'};
  const bill = {id:'rent',workspace_id:home.id,name:'Rent',currency:'USD',amount:'100.00',
    recurrence:'Once-off',due_date:'2026-12-31'};
  const fixture = {userId:'fixture',w:home,spaces:[home],bills:[bill],payments:[],staff:[],
    generation:0,checkedAt:instant,pending:new Map()};
  const context = vm.createContext({Date:Clock,Intl,URL,URLSearchParams,fixture,
    location:{pathname:'/workspace',search:'?workspace=home&tab=Dashboard'},
    document:{hidden:false,addEventListener:on,getElementById:()=>null,
      querySelector:selector=>selector==='#app'?app:null},
    navigator:{onLine:true,language:'en-ZA'},localStorage:{getItem:()=>null,setItem(){}},
    unsavedWork:{hasPending:()=>editing},setInterval:interval,clearTimeout(){},setTimeout(){},
    window:{addEventListener:on,setInterval:interval,scrollTo(){},requestIdleCallback(){},MUSHAVO_CONFIG:{},
      Capacitor:{isNativePlatform:()=>android}}});
  const run = code => vm.runInContext(code,context);
  for (const name of ['currency-data','currency-core','runtime','currencies','workspace-frame','app',
                      'shared','exchange','command-center']) run(fs.readFileSync('dist/'+name+'.js','utf8'));
  run(`
    data=fixture;
    session={user:{id:'fixture'}};
    api=async()=>fixture.spaces;
    checkAccess=async()=>({customer:true});
    ensureWorkspaceFeature=async()=>{};
    loadWorkspaceResource=async(key,next)=>{next[key]=fixture[key]};
    recordWorkspaceVisit=()=>{};
    setWorkspaceDrawer=()=>{};
    drawWorkspace();
  `);
  if(android) run(fs.readFileSync('mobile/live-workspace.js','utf8'));
  const wake = async () => {
    if(android) return context.window.liveWorkspace.resume();
    emit('visibilitychange');
  };
  assert.match(app.innerHTML,/Due soon/);
  assert.match(app.innerHTML,/<h1>December 2026<\/h1>/);
  const first = app.innerHTML;
  if(android) context.window.liveWorkspace.pause();
  editing=true;
  instant+=10000;
  await wake();
  assert.equal(app.innerHTML,first,'a day change must wait for the draft');
  editing=false;
  await wake();
  assert.match(app.innerHTML,/<h1>January 2027<\/h1>/);
  assert.match(app.innerHTML,/Overdue/);
  assert.equal(run('commandView.next.overdue'),true);
  const selectMonth = value => emit('change',{target:{value,hasAttribute:k=>k==='data-month',closest:()=>null}});
  const tick = async () => {
    for(const runTick of timers) runTick();
    if(android) await context.window.liveWorkspace.check(false);
  };
  selectMonth('2026-12');
  instant+=32*86400000;
  await tick();
  assert.match(app.innerHTML,/<h1>December 2026<\/h1>/,'retain a deliberately selected month');
  assert.equal(run('month'),'2026-12');
  assert.equal(run('workspaceDay'),'2027-02-02','a visible tab also advances without a resume event');
  selectMonth('2027-02');
  context.navigator.onLine=false;
  instant+=28*86400000;
  await tick();
  assert.match(app.innerHTML,/<h1>March 2027<\/h1>/,'the local calendar still advances offline');
  console.log((android?'Android':'Web')+' workspace date, month rollover and draft checks passed.');
}

(async()=>{
  await exercise(false);
  // The website-only branch omits the Android sources.
  if(fs.existsSync('mobile/live-workspace.js')) await exercise(true);
})().catch(error=>{console.error(error);process.exitCode=1;});

const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const root={innerHTML:''},store=new Map(),cache={getItem:k=>store.get(k)||null,setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)};
const ctx=vm.createContext({URL,URLSearchParams,Intl,Date,console,localStorage:cache,sessionStorage:cache,navigator:{},location:{pathname:'/',search:'',hash:'',origin:'https://fixture.invalid'},document:{querySelector:s=>s==='#app'?root:{},addEventListener:()=>{}},window:{MUSHAVO_CONFIG:{}},setTimeout,clearTimeout});
for(const file of ['app.js','cashbook.js','shared.js'])vm.runInContext(fs.readFileSync('dist/'+file,'utf8'),ctx);
assert.match(root.innerHTML,/Track your bills/);
for(const p of ['/about','/contact','/app.html','/signup.html','/forgot-password']){ctx.location.pathname=p;vm.runInContext('start()',ctx);assert.match(root.innerHTML,/<main/)}
const evalJs=s=>vm.runInContext(s,ctx);
assert.equal(evalJs("datesFor({due_date:'2024-01-31',recurrence:'Monthly'},'2024-02')"),'2024-02-29');
assert.equal(evalJs("datesFor({due_date:'2024-01-31',recurrence:'Monthly'},'2024-03')"),'2024-03-31');
assert.equal(evalJs("monthDates({due_date:'2024-01-21',recurrence:'Every N days',interval_count:10},'2024-01').join(',')"),'2024-01-21,2024-01-31');
evalJs("session={user:{id:'actor',email:'fixture@example.invalid'}};data={w:{id:'fixture',kind:'Personal',plan:'Free',currency:'USD'},spaces:[],bills:[],payments:[],movements:[],tickets:[],accounts:[],staff:[],prices:[],invoices:[],invites:[],roster:[]}");
for(const tab of ['Dashboard','Payments','Cashbook','Family & Members','Reports','Subscription','Settings','Support']){ctx.location.search='?tab='+encodeURIComponent(tab);evalJs('drawWorkspace()');assert.match(root.innerHTML,/<main/)}
console.log('Public views, workspace views and anchored schedule checks passed.');

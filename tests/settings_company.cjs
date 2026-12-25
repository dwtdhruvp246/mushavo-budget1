'use strict';
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
// Controls 10–24, 36, 38–40, 58–60, 83–84, 97 and 119. No external requests.
async function suite(dir) {
const source=name=>fs.readFileSync(dir+'/'+name+'.js','utf8');
const w={id:'company',owner_id:'o',kind:'Business',name:'Company',currency:'USD',additional_currencies:[],
  paid_through:'2099-01-01',business_setup_complete:false,business_preferences:{
    categories:'Income,Operating expense',tags:'Shop',timezone:'Africa/Harare'}};
const setup={step:1,draft:{}},cashbook={accounts:[]},data={w,role:'Owner',userId:'o',businessBook:{setup,cashbook,income:[],requests:[],payments:[],bills:[],budgets:[]}};
const writes=[],session={user:{id:'o'}},pageForms=new Map(),listeners={},notices=[],routes=[];
let dialog,discard=false,questions=0;
const confirm=()=>{questions++;return discard;};
const ctx=vm.createContext({confirm,document:{addEventListener(k,f){(listeners[k]??=[]).push(f)}},navigator:{language:'en-ZA'},session,data,pageForms,
  URLSearchParams,location:{search:'?tab=Overview'},dlg:{open:false},FormData:class{constructor(f){return Object.entries(f.values);}},
  workspaceUrl:()=>'',workspaceAccessLabel:w=>w.paid_through.startsWith('2099')?'Active':'Expired',
  switchToWorkspaceScreen:async(id,tab,options)=>routes.push([id,tab,options?.companyDetails]),
  modal:(_,body)=>dialog=body,hidden:(name,value)=>'<input type="hidden" name="'+name+'" value="'+value+'">',
  workspace:async()=>{},notify(m){notices.push(m);},rpc:async(method,args)=>{writes.push({method,...args});if(method==='save_business_setup'){
  // Model 049_business_first_record.sql lines 20,38–42,49–51. No network.
  setup.step=args.p_finish?1:args.p_step;const {draft_version,...prefs}=args.p_values;
  Object.assign(setup.draft,prefs);
  if('draft_title' in prefs)setup.draft_version='fake-shared-draft-id';
  if(args.p_finish){
    w.business_setup_complete=true;
    w.currency=setup.draft.currency;
    w.additional_currencies=setup.draft.enabled.split(',').filter(Boolean);
  }
  }}});
const run=text=>vm.runInContext(text,ctx),runtime=source('runtime');
run(runtime.slice(runtime.indexOf('const safe='),runtime.indexOf('// ISO 3166')));
run(runtime.slice(runtime.indexOf('function displayText('),runtime.indexOf('const money')));
run(runtime.slice(runtime.indexOf('const field='),runtime.indexOf('const pagehead')));
for(const name of ['currency-data','currency-core','currencies','business-ledger'])run(source(name));
const render=()=>run("businessLedger.render('Overview')");
const form=values=>({values,querySelector:()=>null});
const submit=values=>pageForms.get('biz-setup')('',values,form(values));
const button=async(biz,values)=>{
  const el={dataset:{biz},form:form(values)};
  const event={target:{closest:sel=>sel==='[data-biz]'?el:null}};
  await listeners.click.at(-1)(event);
};
assert.match(render(),/data-form="biz-setup"/);
await submit({step:1,name:'Company',currency:'USD',enabled:'ZAR',timezone:'Africa/Harare',year_start:'1',period_start:'1'});
await submit({step:2,categories:'Income,Operating expense'});await submit({step:3,tags:'Shop'});
assert.match(render(),/<option >ZAR/);
assert.match(render(),/data-setup-review.*Income, Operating expense.*Shop/);
setup.draft.tags='Sales & <east>';
assert.match(render(),/Sales &amp; &lt;east&gt;/);
setup.draft.tags='';
assert.match(render(),/Organisation tags<\/strong> · None/);
setup.draft.tags='Shop';
const values={step:4,draft_type:'Company expense',draft_title:'Freight',draft_amount:'250',draft_currency:'ZAR',draft_date:'2024-01-01',draft_version:''};
await button('setup-save',values);
assert.equal(writes.at(-1).p_finish,false);assert.equal(setup.draft.draft_currency,'ZAR');
assert.match(render(),/<option selected>ZAR/);
// Older versions allowed an unfinished ZAR setup draft in a configured USD company.
// Reopen that saved state without letting the active company use the wizard again.
const pending=structuredClone(setup);
data.w={...w,business_setup_complete:true};
data.businessBook.setup=structuredClone(pending);
run('businessLedger.add()');assert.match(dialog,/data-biz="draft"/);
await button('draft');
assert.doesNotMatch(dialog,/data-form="biz-record"/);
assert.match(dialog,/ZAR/);
assert.match(dialog,/company (details|settings)/i);
assert.match(dialog,/data-biz="draft-settings"/);
await button('draft-settings');
assert.deepEqual(routes,[[w.id,'Settings',true]]);
assert.deepEqual(data.businessBook.setup,pending);
const post=payload=>pageForms.get('biz-record')('',payload,{});
const stale={key:pending.draft_version,kind:values.draft_type,setup_draft:'yes',currency:'USD',amount:'250',date:values.draft_date,owner_entry:'ready'};
await assert.rejects(post(stale),/company (details|settings)/i);
assert.equal(writes.filter(r=>r.method==='business_record').length,0);
// The unconfigured workspace can still finish setup and post in its newly enabled currency.
data.w=w;data.businessBook.setup=setup;
await submit({...values,draft_version:setup.draft_version});
assert.ok(w.business_setup_complete);
assert.deepEqual(w.additional_currencies,['ZAR']);
run('businessLedger.add()');assert.match(dialog,/data-biz="draft"/);
await button('draft');
assert.match(dialog,/<option selected>ZAR/);
assert.match(dialog,/name="amount"[^>]*data-money="ZAR"[^>]*value="250"/);
await assert.rejects(post(stale),/review the draft currency/i);
assert.equal(writes.filter(r=>r.method==='business_record').length,0);
// Read default values from actual rendered controls, using the existing owner ready-entry path.
const postFromForm={};
for(const tag of dialog.matchAll(/<input [^>]*>/g)){
  const name=tag[0].match(/name="([^"]*)"/)?.[1],value=tag[0].match(/value="([^"]*)"/)?.[1]??'';
  if(name&&(!tag[0].includes('checkbox')||tag[0].includes('checked')))postFromForm[name]=value;
}
for(const m of dialog.matchAll(/<select name="([^"]+)"[^>]*>([\s\S]*?)<\/select>/g)){
  const chosen=m[2].match(/<option selected>([^<]+)</i); if(chosen)postFromForm[m[1]]=chosen[1];
}
assert.equal(postFromForm.category,'Operating expense');assert.equal(postFromForm.owner_entry,'ready');
assert.equal(postFromForm.currency,'ZAR');assert.equal(postFromForm.amount,'250');assert.equal(postFromForm.setup_draft,'yes');
await assert.rejects(post({...postFromForm,key:'stale'}),/refresh/i);
session.user.id='someone-else';await assert.rejects(post(postFromForm),/owner|refresh/i);session.user.id='o';
postFromForm.reporting_amount='15';
await post(postFromForm);
assert.equal(writes.at(-1).method,'business_record');
assert.equal(writes.at(-1).p_values.currency,'ZAR');
assert.equal(writes.at(-1).p_values.amount,'250');
// Restart at the saved onboarding snapshot to exercise validation before completion.
w.business_setup_complete=false;
w.additional_currencies=[];
Object.assign(setup,structuredClone(pending));
const draft={...values,draft_currency:'USD',draft_version:setup.draft_version};
const future='2099-01-01';
const before=writes.length;
for(const [changes,reason] of [
  [{draft_amount:'0.001'},/2 decimal/],
  [{draft_amount:'0'},/positive|greater than zero/],
  [{draft_amount:'-25'},/positive|greater than zero/],
  [{draft_amount:'100000000000000'},/amount below/],
  [{draft_date:'2025-02-29'},/valid date/i],
  [{draft_date:future},/future/i],
  [{draft_type:'Income received',draft_date:future},/future/i],
  [{draft_amount:''},/amount and date/]
])await assert.rejects(submit({...draft,...changes}),reason);
await button('setup-save',{...draft,draft_amount:'0.001'});
assert.match(notices.at(-1),/2 decimal/);
assert.equal(writes.length,before);
await button('setup-save',{...draft,draft_amount:''});
assert.equal(writes.at(-1).p_values.draft_amount,'');
assert.equal(writes.at(-1).p_finish,false);
await submit({...draft,draft_type:'Supplier bill',draft_date:future});
assert.equal(writes.at(-1).p_values.draft_date,future);
assert.equal(writes.at(-1).p_finish,true);

w.business_setup_complete=false;
Object.assign(setup,structuredClone(pending));
for(const [step,field] of [[2,'categories'],[3,'tags']]) {
  setup.step=step;
  const original=setup.draft[field],edited=original+', New item';
  const count=writes.length,asked=questions;
  discard=false;
  await button('setup-skip',{step,[field]:edited});
  assert.equal(questions,asked+1);
  assert.equal(writes.length,count);
  discard=true;
  await button('setup-skip',{step,[field]:edited});
  assert.equal(writes.length,count+1);
  assert.equal(writes.at(-1).p_values[field],original);
  await button('setup-skip',{step,[field]:original});
  assert.equal(questions,asked+2);
  await submit({step,[field]:edited});
  assert.equal(writes.at(-1).p_values[field],edited);
}
console.log('Business setup checked draft currency, stale forms, precision, dates and skipping edited lists.');
}
suite(process.argv[2]||require('node:path').join(__dirname,'../dist')).catch(e=>{console.error(e);process.exitCode=1;});

'use strict';
// Controls 10–24, 36, 38–40, 58–60, 83–84 and 119. Fictional company and RPC sink.
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const source=name=>fs.readFileSync(__dirname+'/../dist/'+name+'.js','utf8');
const w={id:'company',owner_id:'o',kind:'Business',name:'Company',currency:'USD',additional_currencies:['KWD'],
  paid_through:'2099-01-01',business_setup_complete:false,business_preferences:{
    categories:'Income,Local delivery',tags:'Branch <West> & "East"',timezone:'Africa/Harare'}};
const setup={step:1,draft:{}},cashbook={accounts:[]},data={w,role:'Owner',businessBook:{setup,cashbook}};
const writes=[],session={user:{id:'o'}},pageForms=new Map();
const ctx=vm.createContext({document:{addEventListener(){}},navigator:{language:'en-ZA'},session,data,pageForms,
  URLSearchParams,location:{search:'?tab=Overview'},dlg:{open:false},FormData:class{constructor(f){return Object.entries(f.values);}},
  hidden:()=>'',workspace:async()=>{},notify(){},rpc:async(method,args)=>{assert.equal(method,'save_business_setup');writes.push(args);}});
const run=text=>vm.runInContext(text,ctx),runtime=source('runtime');
run(runtime.slice(runtime.indexOf('const safe='),runtime.indexOf('// ISO 3166')));
run(runtime.slice(runtime.indexOf('const field='),runtime.indexOf('const pagehead')));
for(const name of ['currency-data','currency-core','currencies','business-ledger'])run(source(name));
const render=step=>{setup.step=step;return run("businessLedger.render('Overview')");};
const submit=values=>pageForms.get('biz-setup')('',values,{values,querySelector:()=>null});
const details={step:'1',currency:'USD',enabled:'USD,kwd, KWD, zar',timezone:'Africa/Harare'};
(async()=>{
  const html=render(1);
  assert.match(html,/Make this workspace yours/);
  assert.match(html,/name="enabled" value="KWD"/);
  assert.match(html,/data-list-add/);
  assert.doesNotMatch(html,/comma-separated/);
  assert.equal(run("matchingCurrencies('south africa').some(c=>c.code==='ZAR')"),true);
  assert.equal(run("matchingCurrencies('kuwaiti dinar').some(c=>c.code==='KWD')"),true);
  setup.draft.enabled='';
  assert.match(render(1),/name="enabled" value=""/);
  assert.match(render(2),/name="categories" value="Income,Local delivery"/);
  assert.match(render(3),/Branch &lt;West&gt; &amp; &quot;East&quot;/);
  assert.doesNotMatch(render(3),/<West>/);
  setup.draft.categories='';setup.draft.tags='';
  assert.match(render(2),/name="categories" value=""/);
  assert.match(render(3),/name="tags" value=""/);
  setup.draft.draft_currency='KWD';setup.draft.draft_title='Fictional sale';
  assert.match(render(4),/Choose a currency/);
  await assert.rejects(submit({step:4,draft_title:'Fictional sale',draft_currency:''}),/currency/);
  setup.draft.enabled='ZAR,KWD';
  assert.match(render(4),/<option selected>KWD/);
  await assert.rejects(submit({...details,enabled:'XYZ'}),/unsupported currency/);
  cashbook.accounts=[{currency:'KWD',archived:false}];
  await assert.rejects(submit({...details,enabled:''}),/active account/);
  session.user.id='member';data.role='Member';
  assert.doesNotMatch(render(1),/data-setup-list/);
  await assert.rejects(submit(details),/owner/);
  session.user.id='o';data.role='Owner';data.businessBook.read_only=true;
  assert.doesNotMatch(render(1),/data-setup-list/);
  await assert.rejects(submit(details),/read-only/);
  data.businessBook.read_only=false;
  assert.equal(writes.length,0);
  await submit(details);
  assert.equal(writes[0].p_values.enabled,'KWD,ZAR');
  cashbook.accounts[0].archived=true;
  await submit({...details,enabled:''});
  assert.equal(writes[1].p_values.enabled,'');
  assert.deepEqual(w.additional_currencies,['KWD']);
  console.log('Business setup lists passed for saved values, draft currency, clear, access and active accounts.');
})().catch(error=>{console.error(error);process.exitCode=1;});

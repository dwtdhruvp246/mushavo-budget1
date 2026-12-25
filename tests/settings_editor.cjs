'use strict';
// Controls 10–24, 36, 38–40, 58–60, 83–84, 97, 119. No external calls.
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict');
const dir=process.argv[2]||path.join(__dirname,'../dist');
const source=name=>fs.readFileSync(path.join(dir,name+'.js'),'utf8');
async function editorTest() {
 const w={id:'studio',owner_id:'o',kind:'Business',name:'Old & Co',currency:'USD',additional_currencies:['ZAR','GBP'],
  paid_through:'2099-01-01',business_setup_complete:true,business_preferences:{timezone:'Africa/Harare',year_start:'4',period_start:'1',categories:'Tools, Supplies',tags:'Store <A>'}};
 const setup={step:3,draft_version:'first-record-v1',draft:{name:'Earlier title',currency:'KWD',tags:'Earlier tag',
   draft_title:'Office items',draft_currency:'ZAR',draft_amount:'250'}};
 const cashbook={accounts:[{name:'Till',currency:'GBP',archived:false},{name:'Closed',currency:'EUR',archived:true}]};
 const data={w,role:'Owner',userId:'o',businessBook:{setup,cashbook,requests:[],budgets:[],bills:[],payments:[],income:[]}};
 const writes=[],pageForms=new Map(),session={user:{id:'o'}},messages=[];
 let html,review,loads=0,respond=async()=>{},pending=false;
 const dlg={open:false,close(){this.open=false;},querySelector:()=>review};
 const ctx=vm.createContext({data,session,pageForms,dlg,document:{addEventListener(){}},navigator:{language:'en-ZA'},
   URLSearchParams,location:{search:'?tab=Settings&company=details&workspace=studio'},
   workspaceUrl:()=>'/workspace',workspaceAccessLabel:()=> 'Active',
   workspace:async()=>loads++,notify:m=>messages.push(m),hidden:(n,v)=>'<input type="hidden" name="'+n+'" value="'+v+'">',
   modal:(_,body)=>{html=body;dlg.open=true;const nodes={};review={isConnected:true,querySelector:q=>nodes[q]??={hidden:false}};},
   FormData:class{constructor(f){return Object.entries(f.values);}},
   rpc:async(method,args)=>{writes.push({method,...JSON.parse(JSON.stringify(args))});return respond();}
 });
 const run=js=>vm.runInContext(js,ctx);
 const rt=source('runtime');
 run(rt.slice(rt.indexOf('const safe='),rt.indexOf('// ISO 3166')));
 run(rt.slice(rt.indexOf('function displayText('),rt.indexOf('const money')));
 run(rt.slice(rt.indexOf('const field='),rt.indexOf('const pagehead')));
 for(const name of ['currency-data','currency-core','currencies','business-ledger'])run(source(name));
 const render=()=>run("businessLedger.render('Settings')");
 for(const role of ['Reviewer','Member','Viewer']){
   data.role=role;w.owner_id='other';assert.doesNotMatch(render(),/data-form="biz-company"/);
 }
 data.role='Owner';assert.doesNotMatch(render(),/data-form="biz-company"/);w.owner_id='o';
 w.suspended=true;assert.doesNotMatch(render(),/data-form="biz-company"/);delete w.suspended;
 w.paid_through='2000-01-01';assert.doesNotMatch(render(),/data-form="biz-company"/);w.paid_through='2099-01-01';
 const original=render();
 assert.match(original,/data-form="biz-company"/);
 assert.doesNotMatch(original,/biz-steps|data-form="biz-setup"|Finish setup|name="draft_amount"|<A>/);
 for(const name of ['name','currency','enabled','year_start','period_start','timezone','categories','tags'])
   assert.ok(original.includes('name="'+name+'"'),name);
 assert.match(original,/value="Old &amp; Co"/);
 assert.match(original,/Earlier setup edits/);assert.match(original,/Earlier tag/);assert.match(original,/ZAR 250/);
 const values={editor_id:original.match(/name="editor_id" value="(\d+)"/)[1],name:w.name,currency:w.currency,enabled:'ZAR,GBP',...w.business_preferences};
 const form={isConnected:true,querySelectorAll:()=>pending?[{value:'uncommitted',focus(){}}]:[]};
 const preview=extra=>{form.values={...values,...extra};return pageForms.get('biz-company')('',form.values,form);};
 const save=()=>pageForms.get('biz-company-confirm')('',{},review);
 for(const [change,pattern] of [[{},/No company/],[{enabled:'GBP,ZAR'},/No company/],[{name:' '},/company name/],
   [{period_start:'29'},/day/],[{year_start:'13'},/month|year/],[{timezone:'+0300'},/time zone/],
   [{enabled:'ZAR'},/Till/],[{enabled:'GBP'},/first record/],[{currency:'ERR'},/currency|currencies/],
   [{categories:'Food,food'},/duplicates/],[{tags:'a'.repeat(1001)},/length/]])assert.throws(()=>preview(change),pattern);
 pending=true;assert.throws(()=>preview({name:'Shop'}),/clear the search/);pending=false;
 assert.equal(preview({name:'New <Co>'}).keepDraft,true);
 assert.match(html,/Old &amp; Co/);assert.match(html,/New &lt;Co&gt;/);assert.match(html,/Earlier title/);
 assert.doesNotMatch(html,/Earlier tag|<Co>/);assert.equal(writes.length,0);
 dlg.close();await assert.rejects(save(),/reopen/);assert.equal(writes.length,0);
 preview({period_start:'28'});form.values.period_start='26';await assert.rejects(save(),/review them again/);
 dlg.close();preview({name:'New name'});data.role='Viewer';await assert.rejects(save(),/reopen/);data.role='Owner';
 assert.equal(writes.length,0);dlg.close();
 preview({tags:''});assert.match(html,/Store &lt;A&gt;/);assert.match(html,/Earlier tag/);
 respond=async()=>{throw Object.assign(Error('Changed in another tab'),{code:'MB409'});};
 await assert.rejects(save(),/another tab/);assert.ok(review.querySelector('[type=submit]').hidden);
 assert.ok(!review.querySelector('[data-biz="company-reload"]').hidden);
 await assert.rejects(save(),/reopen/);assert.equal(writes.length,1);assert.equal(loads,0);dlg.close();
 const change={name:'Paper shop',currency:'EUR',enabled:'ZAR,GBP,USD',timezone:'Africa/Johannesburg',period_start:'25',year_start:'7',categories:'Paper',tags:'Warehouse'};
 preview(change);assert.match(html,/July/);assert.match(html,/July[\s\S]+saved|saved budget/i);
 assert.match(html,/ZAR/);assert.match(html,/Earlier tag/);
 respond=async()=>{throw Error('Offline');};await assert.rejects(save(),/Offline/);
 assert.equal(loads,0);assert.ok(dlg.open);
 let release;respond=()=>new Promise(resolve=>{release=resolve;});
 const first=save();await assert.rejects(save(),/reopen/);release();await first;
 assert.equal(loads,1);assert.equal(writes.length,3);assert.equal(messages.at(-1),'Company changes saved.');
 assert.equal(writes.at(-1).method,'save_company_settings');
 assert.deepEqual(writes.at(-1).p_values,change);
 assert.deepEqual(writes[0].p_values,{tags:''});
 assert.deepEqual(writes.at(-1).p_expected,{name:w.name,currency:w.currency,additional_currencies:w.additional_currencies,
   business_preferences:w.business_preferences,draft:setup.draft,draft_version:setup.draft_version});
 assert.equal(writes.at(-1).p_workspace,'studio');
 delete setup.draft.draft_currency;
 values.editor_id=render().match(/name="editor_id" value="(\d+)"/)[1];
 assert.throws(()=>preview(change),/no saved currency/);
 console.log('Company editor verified direct changes, review, permissions, stale edits, duplicate saves, active accounts and first-record protection.');
}
editorTest().catch(e=>{console.error(e);process.exitCode=1;});

'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const read=file=>fs.readFileSync(path.join(__dirname,'../dist',file+'.js'),'utf8');
const listeners=new Map(), forms=new Map(),dialogs=[];
const co={id:'w',kind:'Business',owner_id:'owner',currency:'USD',business_setup_complete:true,paid_through:'2020-01-01'};
const partial={amount:'18.00',currency:'USD',id:'b',name:'Supplier test',supplier:'Office',due_date:'2019-01-01',recurrence:'Once-off'};
const book={read_role:'Owner',read_only:true,bills:[partial],payments:[],requests:[],budgets:[],income:[]};
const scope={role:'Viewer',w:co,businessBook:book};
const ctx=vm.createContext({
  navigator:{},data:scope,session:{user:{id:'owner'}},document:{addEventListener:(evt,f)=>listeners.set(evt,f)},
  URLSearchParams,location:{search:''},Intl,Date,pageForms:forms,safe:s=>String(s||''),
  displayText:String,workspaceUrl:String,dlg:{open:false},modal:(_,body)=>dialogs.push(body)
});
const run=s=>vm.runInContext(s,ctx);
const frame=read('workspace-frame'),shared=read('shared');
run(frame.slice(frame.indexOf('const companyTabs'),frame.indexOf('const workspaceIcons')));
run(frame.slice(frame.indexOf('function workspaceAccessLabel'),frame.indexOf('const workspaceLogo')));
run(shared.slice(shared.indexOf('const hidden='),shared.indexOf('function receiptAudience')));
run(shared.slice(shared.indexOf('function workspaceSections'),shared.indexOf('function workspaceResources')));
for(const script of ['currency-data','currency-core','exchange','business-ledger'])run(read(script));
run('const money=formattedAmount;');
const visible=()=>Array.from(run('workspaceSections()'));
const render=tab=>run('businessLedger.render('+JSON.stringify(tab)+')');
assert.match(render('Overview'),/Supplier test/);
assert.match(render('Overview'),/Renew Business workspace/);
assert.deepEqual(visible(),['Overview','Activity & Transactions','Bills & Recurring','Requests & Approvals','Budgets','Reports','Audit History','Settings','Subscription & Billing']);
for(const section of visible().slice(0,-1)){
  const html=render(section);
  assert.match(html,/read-only/i);
  assert.doesNotMatch(html,/data-biz="(add|budget|draft|new|decision|decline|void|settle|reverse)"/);
}
assert.match(render('Reports'),/Supplier test/);
assert.match(render('Reports'),/data-form="biz-filter"/);
listeners.get('click')({target:{closest:()=>({dataset:{biz:'view',value:'bill/b'}})}});
assert.match(dialogs[0],/Outstanding/);
assert.doesNotMatch(dialogs[0],/data-biz="settle"/);
scope.w={...co,owner_id:'other'};
scope.businessBook={...book,read_role:'Reviewer'};
assert.match(render('Reports'),/Company totals/);
assert.doesNotMatch(render('Reports'),/Renew Business workspace/);
scope.businessBook={...book,read_role:'Member',bills:[]};
assert.match(render('Reports'),/figures are private/);
assert.ok(!visible().includes('Audit History'));
scope.w={...co,suspended:true};
scope.businessBook=book;
assert.doesNotMatch(render('Overview'),/Supplier test|Renew Business workspace/);
scope.w={...co,business_setup_complete:false};
assert.doesNotMatch(render('Overview'),/biz-setup|Supplier test/);
scope.w={...co,paid_through:'2099-01-01'};
scope.role='Owner';scope.businessBook={...book,read_only:false};
assert.match(render('Overview'),/data-biz="add"/);
console.log('Business expiry preserves scoped history, filters and renewal without editing.');

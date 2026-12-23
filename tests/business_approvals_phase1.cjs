'use strict';
// Real queue, team and receipt components. All identities and transport are local.
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const read=file=>fs.readFileSync(path.join(__dirname,'../dist',file+'.js'),'utf8');
const handlers=new Map(),forms=new Map(),writes=[];
const w={id:'example',kind:'Business',owner_id:'owner',name:'Company',currency:'USD',paid_through:'2099-01-01',business_setup_complete:true,seats:4};
const request={title:'Owner order',id:'mine',amount:'15.00',currency:'USD',creator:'owner',status:'Pending',
  record_type:'Spending request',value_date:'2026-12-20',submitter_name:'Alex'};
const other={...request,id:'other',title:'Travel fare',creator:'employee',record_type:'Employee claim',claimant_name:'Staff member'};
const book={bills:[],payments:[],income:[],requests:[request,other,{...other,id:'closed',title:'Already declined',status:'Declined'}],
  budgets:[],can_submit_for_review:true};
const data={w,role:'Owner',businessBook:book,invites:[],roster:[{name:'Company owner',role:'Owner',id:'owner'},
  {name:'Alex',role:'Member',id:'employee1-12345678'},{name:'Alex',role:'Member',id:'employee2-12345678'}]};
let dialog='';
const ctx=vm.createContext({document:{addEventListener:(k,f)=>handlers.set(k,f)},navigator:{},URLSearchParams,
  location:{search:''},session:{user:{id:'owner'}},data,Intl,Date,pageForms:forms,crypto:require('node:crypto'),
  workspace:async()=>{},workspaceEmpty:String,drawWorkspace:()=>{},notify:()=>{},safe:s=>String(s??'').replaceAll('<','&lt;'),
  rpc:async(method,args)=>writes.push({method,...args}),dlg:{open:false},modal:(title,body)=>{dialog=title+body;}});
ctx.displayText=ctx.safe;
const run=s=>vm.runInContext(s,ctx);
function part(file,start,end) {
  const source=read(file),a=source.indexOf(start),b=source.indexOf(end,a);
  assert(a>=0&&b>a,'Component unavailable in '+file);
  run(source.slice(a,b));
}
part('runtime','const field=','const pagehead');
part('workspace-frame','const workspaceHome','const workspaceLogo');
part('shared','const line=','function receiptAudience');
part('shared','function companyMemberLabel','function proofButton');
const teamClick=handlers.get('click');
part('currencies','function amountInput','function setInputCurrency');
part('app','function datesFor','function groupRows');
for(const f of ['currency-data','currency-core','exchange','business-receipts','business-ledger'])run(read(f));
run('const money=formattedAmount');
const render=tab=>run('businessLedger.render('+JSON.stringify(tab)+')');
const queue=()=>render('Requests & Approvals');
async function click(biz,value) {
  dialog='';
  await handlers.get('click')({target:{closest:()=>({dataset:{biz,value}})}});
  return dialog;
}
async function test(){
  w.business_preferences={categories:'Sales, Services, Operating expense, Travel, Supplies'};
  for(const kind of ['Income received','Company expense','Employee claim','Supplier bill','Spending request']){
    const html=await click('new',kind);
    const match=html.match(/<select name="category" required>(.*?)<\/select>/);
    assert.ok(match,kind+' has no required category');
    assert.doesNotMatch(match[1],/selected>Sales/);
    if(kind!=='Income received')assert.match(match[1],/selected>Operating expense/);
    else assert.match(match[1],/<option value="">Choose a category/);
  }
  delete w.business_preferences;
  await forms.get('biz-filter')('',{screen:'Requests & Approvals',businessStatus:'Declined',search:'Already'});
  assert.match(queue(),/Already declined/);
  assert.doesNotMatch(queue(),/Travel fare/);
  assert.match(render('Overview'),/Approvals waiting<\/span><strong>1</);
  ctx.location.search='?focus=waiting';
  assert.match(queue(),/1 record<\/p>[\s\S]*Travel fare/);
  assert.doesNotMatch(queue(),/Owner order|Already declined|data-filter-form/);
  data.businessBook={...book,requests:[request,...Array.from({length:51},(_,n)=>({...other,id:'claim'+n,title:'Taxi '+n}))]};
  assert.match(render('Overview'),/Approvals waiting<\/span><strong>51</);
  assert.match(queue(),/51 records[\s\S]+Page 1 of 2/);
  await click('next','Approvals waiting');
  assert.match(queue(),/Page 2 of 2/);
  data.businessBook=book;
  ctx.location.search='';
  assert.match(queue(),/Already declined/);
  await click('reset','Requests & Approvals');
  assert.match(await click('view','request/other'),/data-biz="decision"[\s\S]+data-biz="decline"/);
  assert.equal(await click('withdraw','request/other'),'');
  for(const op of ['decision','decline'])assert.equal(await click(op,'request/mine'),'');
  const mine=await click('view','request/mine');
  assert.match(mine,/data-biz="withdraw"/);
  assert.doesNotMatch(mine,/data-biz="(decision|decline)"/);
  assert.match(await click('withdraw','request/mine'),/biz-withdraw[\s\S]+name="reason"/);
  const withdraw=(workspace,record,reason)=>forms.get('biz-withdraw')('',{workspace,record,reason});
  await assert.rejects(withdraw('stale','mine','Duplicate'),/Refresh/);
  await assert.rejects(withdraw(w.id,'other','Duplicate'),/Refresh/);
  await assert.rejects(withdraw(w.id,'mine','  '),/reason/);
  assert.equal(writes.length,0);
  await withdraw(w.id,'mine',' Duplicate ');
  assert.deepEqual(writes.pop(),{method:'withdraw_business_request',p_workspace:w.id,p_request:'mine',p_reason:'Duplicate'});
  for(const proof_path of [null,'business/request/example/retained.pdf']) {
    data.businessBook={...book,requests:[{...request,status:'Withdrawn',withdrawn_at:'2026-12-21T00:00:00Z',
      withdrawal_reason:'Duplicate <sample>',proof_path}]};
    const closed=await click('view','request/mine');
    assert.match(closed,/Withdrawn by submitter[\s\S]+Duplicate &lt;sample>/);
    assert.doesNotMatch(closed,/data-biz="(decision|withdraw|decline|attach-proof)"/);
    assert.equal(closed.includes('data-biz="view-proof"'),Boolean(proof_path));
    assert.match(render('Overview'),/Approvals waiting<\/span><strong>0</);
    await assert.rejects(withdraw(w.id,'mine','Duplicate'),/Refresh/);
  }
  data.businessBook={...book,can_submit_for_review:false};
  for(const kind of ['Employee claim','Spending request']){
    const blocked=await click('new',kind);
    assert.match(blocked,/Another reviewer is needed[\s\S]+Manage team/);
    assert.doesNotMatch(blocked,/biz-record/);
    await assert.rejects(forms.get('biz-record')('',{key:'k',kind}),/Reviewer/);
  }
  assert.match(await click('new','Company expense'),/owner_entry[\s\S]+Ready for payment/);
  await assert.rejects(forms.get('biz-record')('',{key:'k',kind:'Company expense'}),/Reviewer/);
  assert.equal(writes.length,0);
  await forms.get('biz-record')('',{key:'k',kind:'Company expense',owner_entry:'ready'});
  assert.equal(writes.pop().p_values.owner_entry,'ready');
  data.businessBook=book;
  ctx.session.user.id='employee';data.role='Member';
  assert.match(await click('new','Spending request'),/Submit for review/);
  assert.match(await click('view','request/other'),/Withdraw submission/);
  assert.equal(await click('decision','request/mine'),'');
  data.role='Viewer';
  assert.doesNotMatch(await click('view','request/other'),/Withdraw submission/);
  data.role='Reviewer';
  assert.match(await click('view','request/mine'),/data-biz="decision"/);
  data.businessBook={...book,read_only:true};
  assert.doesNotMatch(await click('view','request/other'),/Withdraw submission/);
  assert.match(render('Overview'),/Approvals waiting<\/span><strong>0</);
  ctx.session.user.id='owner';data.role='Owner';data.businessBook=book;
  const team=()=>run('extraBody("Team","")');
  const labels=run('data.roster.slice(1).map(companyMemberLabel)');
  assert.notEqual(labels[0],labels[1],'Matching names and short ID suffixes must still differ');
  for(const label of labels)assert(team().includes(label));
  const member=data.roster[1];
  data.invites=[{status:'Accepted',workspace_id:'other',recipient_id:member.id,email:'outside@example.invalid'},
    {status:'Accepted',workspace_id:w.id,recipient_id:member.id,email:'first@example.invalid'}];
  assert.match(team(),/Invited as first@example.invalid/);
  assert.doesNotMatch(team(),/outside@example.invalid/);
  for(const remove of [true,false]){
    dialog='';
    teamClick({target:{closest:()=>({dataset:{[remove?'companyRemove':'companyRole']:member.id},hasAttribute:()=>remove})}});
    assert.match(dialog,/Alex · Invited as first@example.invalid · Member/);
    if(!remove)assert.match(dialog,/Reviewers can see company finances/);
  }
  console.log('Business review queue, independent submission, withdrawal, retained receipts and team identity checks passed.');
}
test().catch(error=>{console.error(error);process.exitCode=1});

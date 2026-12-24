'use strict';
// Isolated role, reconciliation, date, export and retry checks for the shipped ledger.
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const source=name=>fs.readFileSync(__dirname+'/../dist/'+name+'.js','utf8');
const escape=value=>String(value??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const row=(id,v={})=>({id,section:'Payments',action:'Payment recorded',title:'Paper',ref:'payment/p',
  reference:'TX-'+id,actor_name:'Sam',actor_code:'ABC123',happened_at:'2026-12-01T22:40:00Z',
  currency:'USD',amount:'40.00',balance:'60.00',legacy:false,...v});
const team=row('r',{section:'Team',action:'Role changed',title:'Alex',ref:'member/person',reference:'Owner data',
  actor_code:'ZZ0001',amount:null,currency:null,balance:null,before_value:'Member',after_value:'Reviewer'});
const settings=row('s',{section:'Settings',action:'Settings saved',title:'Private routing',ref:'settings/company',
  amount:null,balance:null,currency:null,actor_code:'ZZ0001',before_value:'Primary',after_value:'Everyone'});
const change=row('v',{action:'Payment reversed',reference:'=BAD()',reason:'<img src=x> duplicate',amount:'60.00',
  actor_name:'Sam',actor_code:'ABC456',happened_at:'2026-12-03T10:00:00Z'});
const receipt=row('k',{section:'Income',action:'Income recorded',amount:'7.123',currency:'KWD',
  balance:null,ref:'income/a',title:'<b>Imported</b>',actor_name:null,actor_code:null,legacy:true,happened_at:null});
const rows=[settings,team,change,row('p'),receipt];
function fixture(role='Owner',mobile=false) {
  const w={id:'company',name:'Example & Test',kind:'Business',owner_id:'owner',currency:'USD',additional_currencies:['KWD'],
    paid_through:'2099-12-31',business_setup_complete:true,business_preferences:{timezone:'Africa/Harare'}};
  const bill={id:'b',name:'Paper',supplier:'Stationery',amount:'100.00',currency:'USD',due_date:'2026-12-01',recurrence:'Once-off'};
  const payment={id:'p',bill_id:'b',amount:'40.00',due_date:bill.due_date,paid_date:'2026-12-02',method:'Cash'};
  const request={id:'q',status:'Approved',creator:'member',title:'Paper',amount:'100.00',currency:'USD',
    bill_id:'b',value_date:'2026-12-01',record_type:'Spending request'};
  const book={bills:[bill],income:[],payments:[payment],requests:[request],budgets:[],read_role:role};
  const userId=role.toLowerCase(),data={userId,w,role,businessBook:book,businessAudit:rows};
  const forms=new Map(),handlers=new Map(),errors=[],calls=[],prints=[],csv=[],dlg={open:false,close(){this.open=false;}};
  let sheet,blob;
  const ctx=vm.createContext({data,Date,Intl,navigator:{language:'en-GB'},session:{user:{id:userId}},Blob,
    pageForms:forms,location:{search:'?tab=Audit%20History'},URLSearchParams,window:{print:()=>prints.push(sheet.innerHTML)},
    URL:{createObjectURL:b=>{blob=b;return 'blob:download';},revokeObjectURL(){}},
    workspaceUrl:String,drawWorkspace(){},safe:escape,displayText:escape,hidden:()=>'',notify:v=>errors.push(v),dlg,
    modal:(title,html)=>{dlg.html=html;dlg.open=true;},setTimeout:fn=>fn(),document:{
      addEventListener:(name,fn)=>handlers.set(name,fn),body:{appendChild:node=>{sheet=node;}},
      createElement:()=>({click:()=>csv.push(blob),remove:()=>{sheet=null;}})},
    rpc:async(name,args)=>{
      calls.push([name,args.p_record]);
      if(name==='member_role')return data.role;
      assert.equal(name,'business_audit');assert.equal(args.p_workspace,w.id);
      return args.p_record?[change,row('p')]:data.businessAudit;
    }});
  if(mobile)ctx.mobileTransport={
    shareReport:async(day,body,business)=>{assert.match(day,/^\d{4}-\d\d-\d\d$/);assert.equal(business,true);csv.push(new Blob([body]));},
    printReport:async(scope)=>{assert.equal(scope,data);prints.push(sheet.innerHTML);}
  };
  const run=text=>vm.runInContext(text,ctx);
  for(const name of ['currency-data','currency-core','exchange'])run(source(name));
  const app=source('app');run(app.slice(app.indexOf('function datesFor'),app.indexOf('function groupRows')));
  run('const money=formattedAmount;');run(source('business-ledger'));
  const api=run('businessLedger');
  const click=(biz,value='',element={})=>handlers.get('click')({target:{closest:()=>({dataset:{biz,value},...element})}});
  const apply=f=>forms.get('biz-audit')('',f);
  return {data,ctx,click,apply,show:()=>api.render('Audit History'),overview:()=>api.render('Overview'),
    errors,calls,prints,csv,dlg,clean:()=>!sheet};
}
async function register(mobile) {
  const f=fixture('Owner',mobile);
  const html=f.show();
  assert.match(html,/5 events/);assert.match(html,/Before.*Member.*After.*Reviewer/);
  assert.match(html,/Name unavailable/);assert.match(html,/Time unavailable/);assert.match(html,/ABC123/);assert.match(html,/ABC456/);
  assert.doesNotMatch(html,/<img src=x>|<b>Imported/);
  await f.click('audit-csv');await f.click('audit-print');
  const csv=await f.csv[0].text();
  assert.match(csv,/"'=BAD\(\)"/);assert.match(csv,/"KWD","7.123"/);assert.match(csv,/"USD","40.00","60.00"/);
  assert.match(f.prints[0],/Example &amp; Test/);assert.match(f.prints[0],/&lt;img src=x&gt;/);
  assert.doesNotMatch(f.prints[0],/<button|<img src=x>/);assert.ok(f.clean());
  await f.apply({section:'Payments',person:'id/ABC123',action:'Payment recorded',currency:'USD',
    min:'40',max:'40.00',search:'tx-P',from:'2026-12-02',to:'2026-12-02'});
  assert.match(f.show(),/1 event</);
  await f.click('audit-csv');await f.click('audit-print');
  const detail=await f.csv[1].text();
  assert.match(detail,/"2026-12-02","00:40:00","Africa\/Harare"/);
  for(const output of [detail,f.prints[1]]) {
    assert.match(output,/TX-p/);
    assert.doesNotMatch(output,/Owner data|Private routing|BAD\(\)|Imported/);
  }
  await assert.rejects(f.apply({min:'10.10',max:'5'}));
  await assert.rejects(f.apply({currency:'JPY',min:'4.4'}));
  await assert.rejects(f.apply({from:'2026-01-03',to:'2026-01-01'}));
  assert.match(f.show(),/TX-p/);
  await f.apply({min:'7.123',max:'7.123',currency:'KWD'});
  assert.match(f.show(),/7\.123/);assert.doesNotMatch(f.show(),/TX-p/);
  await f.click('audit-reset');
  assert.match(f.show(),/5 events/);
  await f.click('audit-trail','payment/p');
  assert.equal(f.dlg.open,true);
  assert.ok(f.dlg.html.indexOf('TX-p')<f.dlg.html.indexOf('BAD()'),'Timeline must read oldest first');
  assert.match(f.dlg.html,/USD.*60\.00/);
  assert.deepEqual(f.errors,[]);
  const before=f.overview();
  f.data.businessAudit=Array.from({length:31},(_,i)=>row('bulk'+i));
  assert.equal(f.overview(),before,'Historical events changed the cash balance');
  assert.match(f.show(),/Page 1 of 2/);assert.doesNotMatch(f.show(),/TX-bulk30/);
  await f.click('audit-next');
  assert.match(f.show(),/TX-bulk30/);assert.doesNotMatch(f.show(),/TX-bulk0</);
  await f.click('audit-csv');
  const all=await f.csv[2].text();
  assert.equal(all.split('\r\n').length,32,'Export must include matching events from every page');
}
async function access() {
  const reviewer=fixture('Reviewer');
  await reviewer.click('audit-csv');await reviewer.click('audit-print');
  for(const text of [reviewer.show(),await reviewer.csv[0].text(),reviewer.prints[0]]) {
    assert.doesNotMatch(text,/Owner data|ZZ0001|Private routing|Role changed/);assert.match(text,/TX-p/);
  }
  for(const role of ['Member','Viewer']) {
    const f=fixture(role);
    assert.doesNotMatch(f.show(),/audit-csv|audit-print|TX-p|Owner data|Private routing/);
    await f.click('audit-csv');await f.click('audit-print');
    for(const ref of ['request/stranger','bill/stranger','payment/stranger','income/a','member/person','budget/b'])await f.click('audit-trail',ref);
    assert.equal(f.calls.length,0);
    f.data.businessBook.requests[0].creator=f.data.userId;
    for(const ref of ['request/q','bill/b','payment/p']) {
      await f.click('audit-trail',ref);
      assert.match(f.dlg.html,/TX-p/);assert.doesNotMatch(f.dlg.html,/Owner data|Private routing|data-biz="view"/);
      f.dlg.close();
    }
    assert.equal(f.calls.length,3);
    assert.equal(f.csv.length+f.prints.length,0);
  }
  const expired=fixture();
  expired.data.businessBook.read_only=true;expired.data.role='Viewer';
  assert.match(expired.show(),/TX-p/);assert.doesNotMatch(expired.show(),/audit-csv|audit-print/);
  await expired.click('audit-print');await expired.click('audit-csv');
  assert.equal(expired.calls.length,0);
  const denied=fixture();
  denied.ctx.rpc=async name=>name==='member_role'?'Reviewer':rows;
  await denied.click('audit-csv');assert.equal(denied.csv.length,0);
  denied.ctx.rpc=async name=>name==='member_role'?'Owner':rows.slice(1);
  await denied.click('audit-print');assert.equal(denied.prints.length,0);
  for(const swap of [f=>f.data.w.id='other',f=>f.ctx.session.user.id='other',
    f=>f.data.role='Reviewer',f=>f.data.businessBook=null,f=>f.data.businessAudit=[],f=>f.data.w.suspended=true]) {
    const f=fixture();
    let resolve;
    f.ctx.rpc=()=>new Promise(done=>{resolve=done;});
    const request=f.click('audit-csv');swap(f);resolve(rows);await request;
    assert.equal(f.csv.length,0,'Stale export must stop on a workspace or permission change');
  }
  const f=fixture();
  let answer;
  f.ctx.rpc=()=>new Promise(done=>{answer=done;});
  const wait=f.click('audit-trail','payment/p');
  f.ctx.session.user.id='other';answer(rows);await wait;
  assert.equal(f.dlg.open,false);
}
(async()=>{
  await register(false);await register(true);await access();
  console.log('Business audit history passed for local dates, amounts, timelines, role boundaries, stale access, print and CSV.');
})().catch(e=>{console.error(e);process.exitCode=1;});

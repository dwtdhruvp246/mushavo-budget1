'use strict';
// Isolated owner/reviewer and monetary regressions. No live records or writes.
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=script=>fs.readFileSync(__dirname+'/../dist/'+script+'.js','utf8');
const esc=x=>String(x??'').replaceAll('<','&lt;').replaceAll('>','&gt;');
const type='biz-revise-budget';
function fixture() {
  let time=Date.parse('2026-12-23T08:00:00Z'),clicks=0,requests=0;
  class Clock extends Date {
    constructor(...args){super(...(args.length?args:[time]));}
    static now(){return time;}
  }
  const workspace={id:'office',kind:'Business',owner_id:'owner',currency:'USD',additional_currencies:['KWD','JPY'],
    paid_through:'2099-12-31',business_setup_complete:true,business_preferences:{timezone:'Africa/Harare',period_start:25}};
  const rows=[['past','2026-11-01','2026-11-30'],['now','2026-12-01','2027-01-24'],['next','2027-01-25','2027-02-24']];
  const budgets=rows.map(([id,start,end])=>({id,currency:'USD',business_period_start:start,business_period_end:end,
    month:start.slice(0,7)+'-01',amount:'100.00',revision_locked:id==='past',revision:0,original_amount:'100.00',revisions:[]}));
  const bills=rows.map(([id,due_date])=>({id,name:id,supplier:'Office supplier',currency:'USD',amount:'90.00',due_date,recurrence:'Once-off'}));
  const payments=[{id:'p',bill_id:'now',due_date:bills[1].due_date,paid_date:'2026-12-09',created_at:'2026-12-09',amount:'60.00',method:'Card'}];
  const office={w:workspace,userId:'owner',role:'Owner',businessBook:{budgets,bills,payments,requests:[],income:[]}};
  const pageForms=new Map(),events=new Map(),errors=[],calls=[];
  const dlg={open:false,close(){this.open=false;},querySelector(){return this.form;},contains(f){return f===this.form;}};
  const context=vm.createContext({data:office,session:{user:{id:'owner'}},Date:Clock,navigator:{language:'en-GB'},
    pageForms,location:{search:''},URLSearchParams,Intl,window:{},workspaceUrl:String,displayText:esc,safe:esc,
    crypto:{randomUUID:()=>'key-'+(++requests)},document:{addEventListener:(k,fn)=>events.set(k,fn)},
    drawWorkspace(){},workspace:async()=>{clicks++;},notify:x=>errors.push(x),form:(_,body)=>body,
    amountInput:()=>'',dlg,modal(title,html){
      dlg.open=true;dlg.html=title+html;
      const output={textContent:''};
      dlg.form={dataset:{form:type},elements:{amount:{value:'100.00'}},querySelector:()=>output,output};
    },rpc:async(name,args)=>{assert.equal(name,'revise_business_budget');calls.push({...args});return args.p_expected_revision+1;}});
  const run=s=>vm.runInContext(s,context);
  for(const file of ['currency-data','currency-core','exchange'])run(source(file));
  const app=source('app');
  run(app.slice(app.indexOf('function datesFor'),app.indexOf('function groupRows')));
  run('const money=formattedAmount;');run(source('business-ledger'));
  const api=run('businessLedger');
  const click=(biz,value='now')=>events.get('click')({target:{closest:()=>({dataset:{biz,value}})}});
  const save=(values,f=dlg.form)=>pageForms.get(type)(type,values,f);
  const refresh=changes=>{office.businessBook={...office.businessBook,...changes};};
  const screen=()=>api.render('Budgets');
  const role=name=>{office.role=name;office.userId=context.session.user.id=name.toLowerCase();};
  const preview=value=>{
    const form=dlg.form;
    form.elements.amount.value=value;
    events.get('input')({target:{form,name:'amount'}});
    return form.output.textContent;
  };
  return {api,context,office,budgets,dlg,calls,errors,click,save,refresh,screen,role,preview,reads:()=>clicks,clock:iso=>{time=Date.parse(iso);}};
}
const valid={amount:'120',reason:'  New supplier quote  '};
async function periods() {
  const f=fixture(),dates=()=>Array.from(f.screen().matchAll(/data-biz="budget-history" data-value="([^"]+)"/g),m=>m[1]);
  assert.deepEqual(dates(),['now']);assert.match(f.screen(),/1 Dec 2026 – 24 Jan 2027/);
  assert.match(f.screen(),/60\.00 · Committed.*30\.00/);assert.match(f.screen(),/10\.00 available/);
  assert.match(f.api.render('Overview'),/Budget warnings<\/span><strong>1</);
  for(const [view,list] of [['past',['past']],['upcoming',['next']],['all',['next','now','past']]]) {
    await f.click('budget-period',view);assert.deepEqual(dates(),list);
    assert.equal(f.screen().includes('data-biz="budget-revise"'),view!=='past');
  }
  f.context.location.search='?focus=warnings';assert.deepEqual(dates(),['now']);
  f.refresh({budgets:f.budgets.map(b=>b.id==='now'?{...b,amount:'120.00'}:b)});
  assert.match(f.screen(),/No budget warnings/);assert.match(f.api.render('Overview'),/Budget warnings<\/span><strong>0</);
  f.clock('2027-01-24T22:00:00Z');assert.deepEqual(dates(),['next']);
  f.context.location.search='';f.office.w.id='different';
  assert.deepEqual(dates(),['next'],'The previous company’s All periods selection must not carry over.');
  assert.equal(f.calls.length,0);
}
async function permissions() {
  const f=fixture();
  const revision={revision:1,actor:'owner',actor_name:'<b>Lee</b>',reason:'<script>note</script>',used_amount:'90.00',
    old_amount:'100.00',new_amount:'120.00',changed_at:'2026-12-21T22:06:00Z'};
  f.refresh({budgets:[{...f.budgets[1],revision:1,amount:'120.00',revisions:[revision]}]});
  for(const name of ['Owner','Reviewer','Member','Viewer']) {
    f.role(name);const canRead=name==='Reviewer'||name==='Owner';
    assert.equal(f.screen().includes('30.00 available'),canRead);
    assert.equal(f.screen().includes('budget-revise'),name==='Owner');
    assert.equal(f.api.openNotification('budget/now'),canRead);
    if(canRead) {
      assert.match(f.dlg.html,/100\.00.*→.*120\.00/);assert.match(f.dlg.html,/90\.00/);assert.match(f.dlg.html,/Change · [^<]*20\.00/);
      assert.match(f.dlg.html,/&lt;script&gt;note/);assert.doesNotMatch(f.dlg.html,/<script>|<b>Lee/);
      assert.match(f.dlg.html,/22 Dec 2026.*00:06/);assert.equal(f.dlg.html.includes('budget-revise'),name==='Owner');
      f.dlg.close();
    }
    if(name!=='Owner'){await f.click('budget-revise');assert.equal(f.dlg.open,false);}
  }
  f.role('Owner');f.refresh({read_only:true});assert.doesNotMatch(f.screen(),/budget-revise/);
  await f.click('budget-history');assert.match(f.dlg.html,/Revision history/);assert.doesNotMatch(f.dlg.html,/budget-revise/);
  f.dlg.close();await f.click('budget-revise');assert.equal(f.dlg.open,false);
  f.refresh({read_only:false,budgets:[{...f.budgets[1],revision_locked:true}]});
  assert.doesNotMatch(f.screen(),/budget-revise/);await f.click('budget-revise');assert.equal(f.dlg.open,false);
  f.refresh({budgets:[{...f.budgets[1],revision_locked:undefined}]});assert.doesNotMatch(f.screen(),/budget-revise/);
  assert.equal(f.calls.length,0);
}
async function revisions() {
  const f=fixture();
  await f.click('budget-revise');assert.ok(f.dlg.open);assert.match(f.dlg.html,/required/);
  assert.match(f.preview('120'),/30\.00/);assert.match(f.preview('80'),/Over.*10\.00/);
  for(const amount of ['','0','-10','10.005','1e3','100','123456789012345'])await assert.rejects(f.save({...valid,amount}));
  for(const reason of ['','    ',' a ', 'x'.repeat(501)])await assert.rejects(f.save({...valid,reason}),/reason/);
  assert.equal(f.calls.length,0);
  const rpc=f.context.rpc;
  f.context.rpc=async(name,args)=>{await rpc(name,args);throw Error('Connection dropped');};
  await assert.rejects(f.save(valid),/Connection dropped/);assert.ok(f.dlg.open);
  f.context.rpc=rpc;
  await f.save(valid);
  assert.deepEqual(f.calls[1],{p_workspace:'office',p_budget:'now',p_request:'key-1',p_expected_revision:0,
    p_amount:'120.00',p_reason:'New supplier quote'});
  assert.deepEqual(f.calls[0],f.calls[1],'Retry needs the same idempotency key.');
  assert.equal(f.reads(),1);assert.equal(f.dlg.open,false);await assert.rejects(f.save(valid));
  for(const [currency,amount] of [['KWD','99456789012345.678'],['JPY','5']]) {
    const g=fixture();
    g.refresh({budgets:[{...g.budgets[2],currency,revision:2}]});await g.click('budget-revise','next');
    await g.save({...valid,amount});assert.equal(g.calls[0].p_amount,amount);assert.equal(g.calls[0].p_expected_revision,2);
  }
}
async function stale() {
  for(const change of [f=>f.dlg.close(),f=>f.refresh({}),f=>{f.office.w.id='other';},
    f=>{f.context.session.user.id='new';},f=>{f.office.w.owner_id='other';},f=>{f.budgets[1].revision++;},
    f=>{f.budgets[1].revision_locked=true;},f=>{f.office.businessBook.read_only=true;},
    f=>f.clock('2027-01-24T22:00:00Z')]) {
    const f=fixture();await f.click('budget-revise');change(f);
    await assert.rejects(f.save(valid),/reopen/i);assert.equal(f.calls.length,0);
  }
  const f=fixture();await f.click('budget-revise');
  const rpc=f.context.rpc;
  f.context.rpc=async(...args)=>{f.context.data={...f.office};return rpc(...args);};
  await f.save(valid);assert.equal(f.reads(),0,'A late reply must not redraw a different workspace.');
}
(async()=>{await periods();await permissions();await revisions();await stale();
  console.log('Business budgets passed: company periods, warning scope, amounts, history, roles, stale forms and retries.');
})().catch(error=>{console.error(error);process.exitCode=1;});

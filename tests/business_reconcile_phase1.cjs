'use strict';
// Exercise the real ledger and registered event handlers against fictional rows.
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const js=name=>fs.readFileSync(path.join(__dirname,'../dist',name+'.js'),'utf8');
const listeners=new Map(),forms=new Map(),calls=[];
const safe=s=>String(s??'').replaceAll('<','&lt;').replaceAll('"','&quot;');
const w={id:'test',kind:'Business',owner_id:'owner',paid_through:'2099-01-01',business_setup_complete:true,
  currency:'USD',business_preferences:{timezone:'Africa/Harare'}};
const data={role:'Owner',w};
let dialog='';
const context=vm.createContext({Intl,Date,navigator:{},window:{},document:{addEventListener:(name,fn)=>listeners.set(name,fn)},
  location:{},URLSearchParams,pageForms:forms,session:{user:{id:'owner'}},data,dlg:{open:false},workspaceUrl:String,
  crypto:{randomUUID:()=>'cmd'},drawWorkspace(){},safe,displayText:safe,workspace:async()=>{},
  post:assert.fail,notify:s=>assert.match(s,/saved|reversed|restored/i),amountInput:()=>'',form:(_,body)=>body,
  hidden:(n,v)=>n+'='+v+' ',modal:(_,body)=>{dialog=body;},rpc:async(name,cmd)=>{calls.push({name,cmd});}});
const run=s=>vm.runInContext(s,context);
for(const name of ['currency-data','currency-core','exchange','business-ledger'])run(js(name));
const ledgerClick=listeners.get('click');
const app=js('app');
run(app.slice(app.indexOf('function datesFor'),app.indexOf('function groupRows')));
run('const money=formattedAmount;');
const render=tab=>run('businessLedger.render('+JSON.stringify(tab)+')');
const click=async (biz,value)=>{
  dialog='';
  await ledgerClick({target:{closest:()=>({dataset:{biz,value}})}});
  return dialog;
};
const earlier='2020-03-01',later='2020-03-02',timestamp='2020-03-05T10:00:00Z';
const main={id:'a',name:'Main',kind:'Cash',currency:'USD',opening_date:earlier,opening:'100.00',balance:'0.00'};
const till={...main,id:'b',name:'Till',opening:'0.00'};
const closed={id:'c',account_id:'a',as_of:earlier,status:'closed',created_at:earlier,items:[],expected:'100',actual:'100'};
const latest={...closed,id:'d',as_of:later,created_at:later,expected:'0',actual:'0',items:[{entry:'p',cleared:true}]};
const payment={id:'p',account_id:'a',kind:'payment',source_id:'p',currency:'USD',amount:'-100',value_date:later,created_at:later,label:'Supplies'};
const cash={accounts:[main,till],checks:[closed],entries:[payment]};
const rows={bills:[{id:'bill',name:'Supplies',currency:'USD',amount:'100',due_date:later,recurrence:'Once-off'}],
  payments:[{id:'p',bill_id:'bill',amount:'100',paid_date:later,due_date:later,method:'Cash'}],income:[],requests:[],budgets:[]};
const setBook=(cashbook,more={})=>{data.businessBook={...rows,cashbook,...more};};
const statement=()=>render('Accounts');
async function test(){
  setBook(cash);
  assert.match(render('Overview'),/1 entry awaiting sign-off/);
  assert.doesNotMatch(render('Overview'),/>Reconciled</);
  assert.match(await click('view','payment/p'),/Reverse payment record/);
  await click('acct-view','a');
  assert.match(statement(),/1 entry awaiting sign-off/);
  assert.doesNotMatch(statement(),/data-biz="acct-archive"/);
  assert.equal(await click('acct-archive','a'),'');
  setBook({...cash,checks:[]});
  assert.doesNotMatch(statement(),/data-biz="acct-archive"/);
  setBook({...cash,checks:[closed,latest]});
  assert.match(statement(),/data-biz="acct-archive"/);
  assert.match(render('Overview'),/>Reconciled</);
  const locked=await click('view','payment/p');
  assert.doesNotMatch(locked,/Reverse payment record/);
  assert.match(locked,/reopen the signed-off period/);
  assert.equal(await click('reverse_settlement','payment/p'),'');
  setBook({...cash,checks:[{...latest,items:[{entry:'p',cleared:false}]}]});
  assert.doesNotMatch(statement(),/data-biz="acct-archive"/);
  const unused={accounts:[{...main,opening:'0.00'},till],entries:[],checks:[]};
  const noBills={bills:[],payments:[]};
  setBook(unused,noBills);
  assert.match(statement(),/data-biz="acct-archive"/);
  setBook({...unused,checks:[{...latest,status:'draft',items:[]}]},noBills);
  assert.doesNotMatch(statement(),/data-biz="acct-archive"/);

  const archived={...main,archived:true,archived_at:timestamp},income=[{id:'i',title:'Deposit',amount:'100',currency:'USD',value_date:earlier}];
  const receipt={...payment,id:'i',kind:'income',source_id:'i',amount:'100',value_date:earlier};
  const history={accounts:[{...archived,opening:'0.00'},{...till,name:'Main'}],entries:[payment,receipt],checks:[]};
  setBook(history,{income});
  assert.match(statement(),/Restore account/);
  const restore=await click('acct-restore','a');
  assert.match(restore,/operation=restore/);
  assert.match(restore,/active account uses this name/);
  assert.match(restore,/archived_at=2020-03-05/);
  assert.match(restore,/name="reason"/);
  const old=await click('view','payment/p');
  assert.match(old,/restore the archived account/);
  assert.doesNotMatch(old,/Reverse payment record/);
  assert.doesNotMatch(await click('view','income/i'),/Void income/);
  assert.equal(await click('void','income/i'),'');
  const submit=vals=>forms.get('biz-account')('',{key:'cmd',workspace:w.id,...vals});
  await submit({operation:'restore',account:'a',name:'Original',archived_at:timestamp,reason:'Resume entries'});
  assert.equal(calls[0].name,'business_account_action');
  assert.equal(calls[0].cmd.p_action,'restore');
  assert.equal(calls[0].cmd.p_values.archived_at,timestamp);
  data.role='Reviewer';context.session.user.id='reviewer';
  assert.doesNotMatch(statement(),/Restore account/);
  assert.equal(await click('acct-restore','a'),'');
  data.role='Owner';context.session.user.id='owner';
  setBook(history,{read_only:true,income});
  assert.doesNotMatch(statement(),/Restore account/);
  setBook({...history,accounts:[{...archived,currency:'ZWG'}]},{income});
  assert.match(statement(),/Enable ZWG/);
  assert.doesNotMatch(statement(),/data-biz="acct-restore"/);

  const transfer={...payment,id:'tx',kind:'transfer',source_id:null,transfer_id:'tx',amount:'-20',label:'Transfer'};
  const other={...transfer,id:'ty',account_id:'b',amount:'20'};
  const fee={...transfer,id:'fee',amount:'-2',kind:'fee',label:'Transfer fee'};
  const feeRows={accounts:[{...main,balance:'78.00'},{...till,balance:'20.00'}],checks:[],entries:[transfer,other,fee]};
  setBook(feeRows,noBills);
  assert.match(statement(),/data-biz="acct-reverse" data-value="tx"/);
  assert.doesNotMatch(statement(),/Reverse fee/);
  setBook({...feeRows,checks:[{...latest,account_id:'b',expected:'20',actual:'20',items:[{entry:'ty',cleared:true}]}]},noBills);
  assert.doesNotMatch(statement(),/data-biz="acct-reverse"/);
  assert.equal(await click('acct-reverse','tx'),'');
  const kept={accounts:[{...main,balance:'98.00',restore_history:[{previous_name:'Old',name:'Main',restored_at:timestamp,reason:'Resume <test>'}]},till],
    entries:[{...transfer,reversed_at:timestamp},{...other,reversed_at:timestamp},fee],checks:[]};
  setBook(kept,noBills);
  assert.match(statement(),/Resume &lt;test/);
  assert.match(statement(),/Reverse fee/);
  assert.match(await click('view','fee/fee'),/Reverse fee/);
  assert.match(await click('acct-reverse','fee'),/operation=reverse_fee.*entry=fee/s);
  await submit({operation:'reverse_fee',entry:'fee',reason:'Fee entered in error'});
  assert.equal(calls[1].cmd.p_action,'reverse_fee');
  assert.equal(calls[1].cmd.p_values.entry,'fee');
  data.role='Reviewer';context.session.user.id='reviewer';
  assert.doesNotMatch(statement(),/Reverse fee/);
  assert.equal(await click('acct-reverse','fee'),'');
  data.role='Owner';context.session.user.id='owner';
  setBook({...kept,checks:[{...latest,expected:'98',actual:'98',items:[{entry:'fee',cleared:true}]}]},noBills);
  assert.doesNotMatch(statement(),/Reverse fee/);
  assert.equal(await click('acct-reverse','fee'),'');
  setBook({...kept,accounts:[{...main,balance:'100.00'},till],entries:kept.entries.map(e=>({...e,reversed_at:timestamp}))},noBills);
  assert.doesNotMatch(statement(),/Reverse fee/);
  const model=run("businessLedger.model(data.businessBook,'2020-03-05','USD')");
  assert.equal(model.settlements.some(r=>r.key==='fee/fee'),false);
  assert.equal(model.activity.find(r=>r.key==='fee/fee').status,'Reversed');
  assert.equal(calls.length,2);
  console.log('Business sign-off freshness, archive and restore, linked locks and retained fee controls passed.');
}
test().catch(e=>{console.error(e);process.exitCode=1;});

'use strict';
// Use the real form, command IDs and error handling with a fictional receipt.
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const js=name=>fs.readFileSync(path.join(__dirname,'../dist',name+'.js'),'utf8');
const handlers=new Map(),forms=new Map(),calls=[];
const safe=s=>String(s??'').replaceAll('<','&lt;').replaceAll('"','&quot;');
const w={id:'w',kind:'Business',owner_id:'o',currency:'USD',business_setup_complete:true,paid_through:'2099-01-01'};
const sale={key:'second',kind:'Income received',title:'Sale',party:'Client One',date:'2020-01-01',
  amount:'75.00',currency:'USD',source:'Bank transfer',account:'bank',reference:'REF-1'};
const original={id:'first',title:'Original <receipt>',party:'  CLIENT  One ',value_date:sale.date,
  amount:'75',currency:'USD',source:'Bank transfer',reference:' ref -1 '};
const cashbook={accounts:[{id:'bank',name:'Bank',currency:'USD',opening_date:sale.date,kind:'Current'}],
  entries:[{kind:'income',source_id:'first',account_id:'bank'}],checks:[]};
const book={income:[original],cashbook,setup:{draft_version:'draft',draft:{draft_type:sale.kind,draft_title:'Draft'}}};
const data={role:'Owner',w,businessBook:book};
let dialog='',serverError;
const ctx=vm.createContext({Intl,Date,navigator:{},window:{},document:{addEventListener:(name,fn)=>handlers.set(name,fn)},
  location:{},URLSearchParams,pageForms:forms,session:{user:{id:'o'}},data,dlg:{open:false},workspaceUrl:String,
  crypto:{randomUUID:()=>sale.key},safe,displayText:safe,workspace:async()=>{},notify:s=>assert.match(s,/saved/i),
  amountInput:()=>'',form:(_,body)=>body,hidden:(n,v)=>n+'='+v+' ',modal:(_,body)=>{dialog=body;},
  rpc:async(name,cmd)=>{assert.equal(name,'business_record');calls.push(cmd);if(serverError)throw serverError;}});
const run=s=>vm.runInContext(s,ctx);
for(const name of ['currency-data','currency-core','exchange','business-ledger'])run(js(name));
run('const money=formattedAmount;');
const open=async (biz='new',value=sale.kind)=>{
  dialog='';
  await handlers.get('click')({target:{closest:()=>({dataset:{biz,value}})}});
  return dialog;
};
function formFixture(){
  const checkbox={checked:false},detail={};
  const panel={hidden:true,querySelector:selector=>selector==='input'?checkbox:detail};
  const form={dataset:{form:'biz-record'},querySelector:selector=>selector==='[data-income-review]'?panel:null};
  const submit=fields=>forms.get('biz-record')('',{...sale,...fields,...(checkbox.checked?{separate_income:'yes'}:{})},form);
  return {checkbox,detail,panel,form,submit};
}
async function test(){
  assert.match(await open(),/data-income-review hidden[\s\S]*name="separate_income"/);
  assert.doesNotMatch(await open('new','Company expense'),/separate_income/);
  assert.match(await open('draft'),/key=draft.*setup_draft=yes/s);
  const f=formFixture();
  await assert.rejects(f.submit(),/Possible duplicate income/);
  assert.equal(calls.length,0);
  assert.equal(f.panel.hidden,false);
  assert.equal(f.checkbox.checked,false);
  assert.match(f.detail.textContent,/Original <receipt>/);
  f.checkbox.checked=true;
  await f.submit();
  await f.submit();
  assert.equal(calls.length,2);
  assert.equal(calls[0].p_id,sale.key);
  assert.equal(calls[0].p_values.separate_income,'yes');
  assert.deepEqual(calls[0],calls[1]);
  handlers.get('change')({target:{name:'reference',form:f.form}});
  assert.ok(f.panel.hidden&&!f.checkbox.checked);
  await f.submit({reference:'OTHER'});
  assert.equal(calls.at(-1).p_values.separate_income,undefined);
  // Changing a matching field invalidates the earlier decision even without a change event.
  await assert.rejects(f.submit(),/Possible duplicate income/);
  f.checkbox.checked=true;
  await assert.rejects(f.submit({source:'Card'}),/Possible duplicate income/);
  assert.equal(f.checkbox.checked,false);
  for(const different of [{date:'2020-01-02'},{amount:'75.01'},{currency:'ZAR'},{party:'Client Two'},{account:'till'},{key:'first'}]){
    await formFixture().submit(different);
    assert.equal(calls.at(-1).p_values.separate_income,undefined);
  }
  data.businessBook={...book,income:[{...original,voided_at:'2020-01-02'}]};
  await formFixture().submit();
  assert.equal(calls.at(-1).p_values.separate_income,undefined);
  data.businessBook={...book,cashbook:null,income:[{...original,reference:null}]};
  const draft=formFixture(),draftValues={key:'draft',setup_draft:'yes',reference:'',account:undefined};
  await assert.rejects(draft.submit(draftValues),/Possible duplicate income/);
  draft.checkbox.checked=true;
  await draft.submit(draftValues);
  assert.equal(calls.at(-1).p_id,'draft');
  assert.equal(calls.at(-1).p_values.setup_draft,'yes');
  assert.equal(calls.at(-1).p_values.separate_income,'yes');
  data.businessBook={...book,income:[]};
  const concurrent=formFixture();
  serverError=Object.assign(Error('Duplicate receipt'),{code:'MB412'});
  await assert.rejects(concurrent.submit(),/Possible duplicate income/);
  assert.match(concurrent.detail.textContent,/latest company records/);
  serverError=null;concurrent.checkbox.checked=true;
  await concurrent.submit();
  assert.equal(calls.at(-1).p_id,calls.at(-2).p_id);
  assert.equal(calls.at(-1).p_values.separate_income,'yes');
  serverError=Object.assign(Error('Account locked'),{code:'P0001'});
  await assert.rejects(formFixture().submit(),/Account locked/);
  console.log('Business income duplicate checks, separate receipts, original keys, setup drafts and concurrent matches passed.');
}
test().catch(e=>{console.error(e);process.exitCode=1;});

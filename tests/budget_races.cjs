'use strict';
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
module.exports=async function budgetRaces(request,workspace){
  const rpc=(name,args)=>request('/rest/v1/rpc/'+name,{method:'POST',body:args});
  const date='2024-04-01',account=randomUUID(),bill=randomUUID(),target=randomUUID();
  await rpc('create_cashbook_account',{p_request_id:account,p_workspace:workspace,p_name:'Reservation race',p_kind:'Cash',p_currency:'USD',p_opening:100,p_balance_date:'2024-01-01'});
  await rpc('save_dashboard_schedule',{p_id:bill,p_edit:false,p_workspace:workspace,p_name:'Fixture annual bill',p_amount:250,p_currency:'USD',p_category:'Insurance',
    p_responsible:null,p_recurrence:'Yearly',p_interval:1,p_due:date,p_reminder:0,p_notes:''});
  const reserve=(id,action,v)=>rpc('manage_set_aside',{p_id:id,p_bill:bill,p_due:date,p_action:action,p_values:v});
  await reserve(target,'create',{account,first:date,by:date,days:7});
  const competing=await Promise.allSettled([reserve(randomUUID(),'reserve',{amount:70}),reserve(randomUUID(),'reserve',{amount:70})]);
  assert.equal(competing.filter(r=>r.status==='fulfilled').length,1,'Two requests must not reserve the same available cash.');
  const batch=await rpc('stage_statement',{p_id:randomUUID(),p_account:account,p_digest:'7'.repeat(64),p_source:'Fictional bank',p_period:{},
    p_rows:[{date,net:'-30.00',currency:'USD',description:'Fictional purchase',provider_id:'TRX-1'}]});
  const [line]=await request('/rest/v1/statement_lines?select=id&batch_id=eq.'+batch);
  const intent=randomUUID(),args={p_id:intent,p_batch:batch,p_decisions:{[line.id]:{action:'purchase'}}};
  await Promise.all([rpc('commit_statement',args),rpc('commit_statement',args)]);
  const out=await request('/rest/v1/movements?select=id,amount&account_id=eq.'+account);
  assert.equal(out.length,1);assert.equal(Number(out[0].amount),-30);
  const [occurrence]=await request('/rest/v1/bill_occurrences?select=id&bill_id=eq.'+bill);
  assert.ok(occurrence.id);
  const pay=(id)=>rpc('pay_installment',{p_id:id,p_bill:bill,p_due:date,p_date:date,p_amount:250,p_method:'Cash',p_reference:'test',p_payer:null,p_notes:null,p_revision:0});
  const payments=await Promise.allSettled([pay(randomUUID()),pay(randomUUID())]);
  assert.equal(payments.filter(r=>r.status==='fulfilled').length,1,'Two cashiers must not pay the same remaining installment twice.');
  console.log('Concurrent reserves, duplicate statement confirmations and competing installment payments passed through the authenticated API.');
  return {account,bill,target,batch,line:line.id};
};

'use strict';

const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const nominal = '2024-02-29', effective = '2024-03-02';
const rows = (request, table, fields, filter) => request('/rest/v1/'+table+'?select='+fields+'&'+filter);
async function one(request,table,fields,filter) {
  const records=await rows(request,table,fields,filter);
  assert.equal(records.length,1,'Expected one visible '+table+' row');
  return records[0];
}
const rpc = (request,name,body) => request('/rest/v1/rpc/'+name,{method:'POST',body});

const openingAccount=(id,name,kind,opening)=>({
  id,name,kind,currency:'USD',opening,verified:true,reference:'Opening count'
});
async function saveOpening(request,company,accounts,assignments=[]) {
  const draft={p_workspace:company,p_id:randomUUID(),p_action:'save',
    p_values:{version:null,date:'2024-04-04',accounts,assignments}};
  await rpc(request,'business_opening_action',draft);
  return draft;
}

async function seedCompanyAccounts(request,company) {
  // Start the day after the last pre-account settlement. Two tabs confirm
  // the same reviewed opening, but only one may switch on tracking.
  const account=randomUUID(),to=randomUUID();
  const draft=await saveOpening(request,company,[
    openingAccount(account,'Main reserve','Cooperative savings','99.00'),
    openingAccount(to,'Office float','Cash box','10.00')
  ]);
  const confirmations=[randomUUID(),randomUUID()].map(p_id=>({
    p_workspace:company,p_id,p_action:'activate',p_values:{version:draft.p_id,confirmed:true}
  }));
  const opens=await Promise.allSettled(confirmations.map(a=>rpc(request,'business_opening_action',a)));
  assert.equal(opens.filter(r=>r.status==='fulfilled').length,1,'Expected one successful activation');
  assert.match(opens.find(r=>r.status==='rejected').reason.message,/returned 4\d\d P0001/);
  const activation=confirmations[opens.findIndex(r=>r.status==='fulfilled')];
  await rpc(request,'business_account_action',{p_workspace:company,p_id:randomUUID(),p_action:'correct_opening',
    p_values:{account,opening:'100.00',reason:'Checked statement'}});
  // Both potential transfers would fit, so only duplicate protection can reject the second.
  const attempts=[randomUUID(),randomUUID()].map(p_id=>({
    p_workspace:company,p_id,p_action:'transfer',
    p_values:{account,to,date:'2024-04-05',amount:'20.00',fee:'1.50',reference:'MOVE-42'}
  }));
  const results=await Promise.allSettled(attempts.map(a=>rpc(request,'business_account_action',a)));
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1,'Expected one of two simultaneous transfers');
  assert.match(results.find(r=>r.status==='rejected').reason.message,/returned 4\d\d P0001/);
  const companyTransfer=attempts[results.findIndex(r=>r.status==='fulfilled')];
  const {entries}=await rpc(request,'business_account_book',{p_workspace:company});
  const debit=entries.find(e=>e.account_id===account&&e.kind==='transfer').id;
  const credit=entries.find(e=>e.account_id===to&&e.kind==='transfer').id;
  const fee=entries.find(e=>e.account_id===account&&e.kind==='fee').id;
  // The bank has posted the transfer but its charge clears a day later.
  // The destination is still awaiting the incoming credit at backup time.
  const close=(account,date,basis,actual,items,prior=null)=>({
    p_workspace:company,p_id:randomUUID(),p_action:'check',
    p_values:{account,date,basis,actual,items,prior,version:prior,close:'yes',notes:'Statement '+date}
  });
  const bank=close(account,'2024-04-05','78.50','80.00',[
    {entry:debit,cleared:true},{entry:fee,cleared:false,reference:'Fee pending MOVE-42'}
  ]);
  const dailyChecks=[bank,
    close(account,'2024-04-06','78.50','78.50',[{entry:fee,cleared:true}],bank.p_id),
    close(to,'2024-04-05','30.00','10.00',[{entry:credit,cleared:false,reference:'Credit pending MOVE-42'}])
  ];
  for(const check of dailyChecks)await rpc(request,'business_account_action',check);
  return {activation,companyTransfer,dailyChecks};
}

function checkCompanyAccounts(book,transfer,dailyChecks) {
  const {account,to}=transfer.p_values;
  const {accounts,entries,corrections,checks,opening_draft}=book.cashbook;
  assert.ok(opening_draft==null);
  assert.deepEqual(corrections.map(h=>[h.account_id,Number(h.previous),Number(h.corrected),h.reason]),
    [[account,99,100,'Checked statement']]);
  assert.equal(checks.length,dailyChecks.length);
  for(const {p_id,p_values:v} of dailyChecks) {
    const c=checks.find(row=>row.id===p_id);
    assert.ok(c,'Expected the original signed check');
    assert.deepEqual([c.account_id,c.as_of,c.status,c.prior,c.notes],
      [v.account,v.date,'closed',v.prior,v.notes]);
    assert.deepEqual([Number(c.expected),Number(c.actual),Number(c.carried)],
      [Number(v.actual),Number(v.actual),Number(v.basis)-Number(v.actual)]);
    assert.equal(c.items.length,v.items.length);
    for(const original of v.items) {
      const item=c.items.find(i=>i.entry===original.entry);
      assert.ok(item,'Expected the original transaction link');
      assert.equal(item.cleared,original.cleared);
      if(!original.cleared)assert.equal(item.reference,original.reference);
    }
  }
  assert.equal(accounts.length,2);
  assert.deepEqual(Object.fromEntries(accounts.map(a=>[a.id,Number(a.balance)])),{[account]:78.50,[to]:30});
  assert.equal(entries.length,3,'Expected one transfer pair and one fee, without earlier settlements');
  assert.ok(entries.every(e=>e.transfer_id===transfer.p_id && !e.reversed_at));
  assert.deepEqual(entries.filter(e=>e.kind==='transfer').map(e=>[e.account_id,Number(e.amount)]).sort((a,b)=>a[1]-b[1]),
    [[account,-20],[to,20]]);
  assert.deepEqual(entries.filter(e=>e.kind==='fee').map(e=>[e.account_id,Number(e.amount)]),[[account,-1.50]]);
}

async function seed(request,provision,personal,owner,viewer,personalPayment) {
  const deposit=await require('./cash_retries.cjs')(request,personal,personalPayment);
  const planning=await require('./budget_races.cjs')(request,personal);
  await request('/rest/v1/workspaces?id=eq.'+personal,{method:'PATCH',body:{currency:'USD',additional_currencies:['ZAR','KWD']}});
  const payday=new Date(Date.now()+7*86400000).toISOString().slice(0,10);
  for(const [p_action,p_values] of [
    ['plan',{payday,timezone:'Africa/Johannesburg',accounts:[{id:planning.account,daily:2,reviewed:true}]}],
    ['fund',{account:planning.account,bill:planning.bill}],
    ['inflow',{account:planning.account,date:payday,label:'Fixture pay',amount:'50.00'}]
  ]) await rpc(request,'save_payday',{p_id:randomUUID(),p_workspace:personal,p_currency:'USD',p_action,p_values});

  const family=randomUUID(),company=randomUUID(),bill=randomUUID(),payment=randomUUID();
  await provision('/rest/v1/workspaces',{id:family,owner_id:owner,kind:'Family',name:'Recovery household',
    plan:'Family',currency:'USD',seats:3,monthly_expected_payments:250,paid_through:'2099-01-01T00:00:00Z'});
  await provision('/rest/v1/members',{workspace_id:family,user_id:viewer,role:'Viewer',relationship_role:'Adult'});
  await rpc(request,'save_dashboard_schedule',{p_id:bill,p_edit:false,p_workspace:family,p_name:'Family utilities',p_amount:100,
    p_currency:'USD',p_category:'Utilities',p_responsible:viewer,p_recurrence:'Monthly',p_interval:1,p_due:nominal,p_reminder:3,p_notes:''});
  await rpc(request,'edit_installment',{p_id:randomUUID(),p_bill:bill,p_due:nominal,p_revision:0,p_action:'edit',
    p_values:{date:effective,amount:90}});
  await rpc(request,'pay_installment',{p_id:payment,p_bill:bill,p_due:nominal,p_date:nominal,p_amount:35,p_method:'EFT',
    p_reference:'Fixture shared bill',p_payer:viewer,p_notes:null,p_revision:1});

  // The monthly budget input is a Business feature. Seed it through the normal owner endpoint.
  async function setupCompany(id,name) {
    await provision('/rest/v1/workspaces',{id,owner_id:owner,kind:'Business',name,
      plan:'Business',currency:'USD',seats:2,paid_through:'2099-01-01T00:00:00Z'});
    await rpc(request,'save_business_setup',{p_workspace:id,p_step:4,p_finish:true,
      p_values:{timezone:'Africa/Harare',period_start:25,year_start:1,currency:'USD'}});
  }
  await setupCompany(company,'Recovery company');
  await request('/rest/v1/budgets',{method:'POST',body:{workspace_id:company,month:'2024-03-01',currency:'USD',amount:500}});
  // A repeat in a new tab has a new command ID. Both amounts would fit the
  // open balance, so a remaining-balance check alone would not prevent this.
  const purchase=randomUUID(),date='2024-04-03';
  const record=(p_action,p_values,p_id=randomUUID())=>rpc(request,'business_record',{p_workspace:company,p_id,p_action,p_values});
  await record('Supplier bill',{title:'Paper',party:'Stationery supplier',amount:'100',currency:'USD',date},purchase);
  const values={bill:purchase,date,due:date,amount:'30',source:'Bank transfer',reference:'Bank-30'};
  const attempts=await Promise.allSettled([record('settle',values),record('settle',{...values,reference:' bank-30 '})]);
  assert.equal(attempts.filter(r=>r.status==='fulfilled').length,1,'Two tabs recorded the same supplier payment');
  assert.match(attempts.find(r=>r.status==='rejected').reason.message,/returned 4\d\d P0001/);
  const original=await one(request,'payments','id','bill_id=eq.'+purchase);
  await record('reverse_settlement',{record:original.id,reason:'Correct the payment reference'});
  const corrected=randomUUID();
  await record('settle',{...values,reference:'Bank-30-corrected'},corrected);
  const {activation,companyTransfer,dailyChecks}=await seedCompanyAccounts(request,company);
  // A second owner draft must survive backup without starting tracking.
  const pending=randomUUID(),till=randomUUID();
  await setupCompany(pending,'Opening in progress');
  await rpc(request,'save_business_setup',{p_workspace:pending,p_step:4,p_finish:true,
    p_values:{draft_type:'Income received',draft_title:'Counter sale',draft_date:'2024-04-04',draft_amount:'5.50',draft_currency:'USD'}});
  const income=(await rpc(request,'business_book',{p_workspace:pending})).setup.draft_version;
  assert.ok(income);
  const firstSale={p_workspace:pending,p_id:income,p_action:'Income received',
    p_values:{date:'2024-04-04',currency:'USD',amount:'5.50',party:'Customer',source:'Cash',title:'Counter sale',setup_draft:'yes'}};
  await Promise.all([rpc(request,'business_record',firstSale),rpc(request,'business_record',firstSale)]);
  const draft=await saveOpening(request,pending,[openingAccount(till,'Front desk','Counter','0.00')],
    [{kind:'income',source_id:income,account:till,date:'2024-04-04',amount:'5.50',currency:'USD'}]);
  return {personal,owner,viewer,company,family,bill,payment,personalPayment,deposit,planning,payday,
    purchase,original:original.id,corrected,activation,companyTransfer,dailyChecks,draft,firstSale};
}

async function checkFamily(request,f,role) {
  assert.equal(await rpc(request,'member_role',{w:f.family}),role);
  const household=await one(request,'workspaces','id,owner_id,plan,monthly_expected_payments','id=eq.'+f.family);
  assert.deepEqual(household,{id:f.family,owner_id:f.owner,plan:'Family',monthly_expected_payments:250});
  const schedule=await one(request,'bills','workspace_id,amount,currency,responsible,recurrence,plan_revision,installment_plan','id=eq.'+f.bill);
  assert.deepEqual([schedule.workspace_id,schedule.amount,schedule.currency,schedule.responsible,schedule.recurrence,schedule.plan_revision],
    [f.family,100,'USD',f.viewer,'Monthly',1]);
  assert.equal(schedule.installment_plan.versions.length,1);
  const [slot]=schedule.installment_plan.slots;
  assert.deepEqual([slot.nominal_due,slot.effective_due,Number(slot.amount)],[nominal,effective,90]);
  const entries=await rows(request,'payments','id,due_date,effective_due,paid_date,amount,occurrence_id,payer,recorder,proof_path','bill_id=eq.'+f.bill);
  assert.deepEqual(entries,[{id:f.payment,due_date:nominal,effective_due:effective,paid_date:nominal,amount:35,occurrence_id:slot.id,
    payer:f.viewer,recorder:f.owner,proof_path:f.payment+'/family.pdf'}]);
  assert.equal(Number(slot.amount)-entries[0].amount,55);
}

async function checkOwner(request,f) {
  await checkFamily(request,f,'Owner');
  const budget=await one(request,'budgets','month,currency,amount','workspace_id=eq.'+f.company);
  assert.deepEqual(budget,{month:'2024-03-01',currency:'USD',amount:500});
  const book=await rpc(request,'business_book',{p_workspace:f.company});
  assert.deepEqual(book.bills.map(b=>[b.id,Number(b.amount)]),[[f.purchase,100]]);
  assert.deepEqual(book.payments.map(p=>[p.id,p.bill_id,Number(p.amount)]),[[f.corrected,f.purchase,30]]);
  assert.deepEqual(book.reversed_payments.map(p=>[p.id,p.voided_by,p.void_reason]),
    [[f.original,f.owner,'Correct the payment reference']]);
  // Run both before and after restore. A retried command must return success
  // without duplicating either side of the transfer or charging another fee.
  checkCompanyAccounts(book,f.companyTransfer,f.dailyChecks);
  await rpc(request,'business_opening_action',f.activation);
  await rpc(request,'business_account_action',f.companyTransfer);
  for(const check of f.dailyChecks)await rpc(request,'business_account_action',check);
  await assert.rejects(rpc(request,'business_account_action',{p_workspace:f.company,p_id:randomUUID(),
    p_action:'correct_opening',p_values:{account:f.companyTransfer.p_values.account,opening:'101.00',reason:'Locked period'}}),
    /returned 4\d\d P0001/);
  checkCompanyAccounts(await rpc(request,'business_book',{p_workspace:f.company}),f.companyTransfer,f.dailyChecks);
  await rpc(request,'business_record',f.firstSale);
  const pending=await rpc(request,'business_book',{p_workspace:f.draft.p_workspace});
  assert.equal(pending.setup.draft.draft_title,undefined);
  assert.notEqual(pending.setup.draft_version,f.firstSale.p_id);
  assert.deepEqual(pending.cashbook.accounts,[]);
  assert.deepEqual(pending.cashbook.entries,[]);
  const draft=pending.cashbook.opening_draft;
  assert.equal(draft.version,f.draft.p_id);
  assert.equal(draft.date,f.draft.p_values.date);
  assert.deepEqual(draft.accounts.map(a=>[a.id,a.name,a.kind,Number(a.opening),a.verified,a.reference]),
    [[f.draft.p_values.accounts[0].id,'Front desk','Counter',0,true,'Opening count']]);
  assert.deepEqual(draft.assignments,f.draft.p_values.assignments);
  assert.deepEqual(pending.income.map(i=>i.id),[draft.assignments[0].source_id]);
  const scope='workspace_id=eq.'+f.personal, prefs=await one(request,'workspaces','currency,additional_currencies','id=eq.'+f.personal);
  assert.deepEqual([prefs.currency,[...prefs.additional_currencies].sort()],['USD',['KWD','ZAR']]);
  // Replaying the original write must use the recovered command ledger.
  await rpc(request,'cash_entry_once',f.deposit);
  const accounts=await rows(request,'accounts','id,name,currency,opening',scope);
  const movements=await rows(request,'movements','id,account_id,amount,reversal,transfer_id,payment_id',scope);
  assert.equal(accounts.length,3);
  assert.equal(movements.length,7);
  const balances=Object.fromEntries(accounts.map(a=>[a.name, Math.round(a.opening*100)+movements
    .filter(m=>m.account_id===a.id && !m.reversal).reduce((sum,m)=>sum+Math.round(m.amount*100),0)]));
  assert.deepEqual(balances,{'Fixture wallet':5766,'Fixture bank':17000,'Reservation race':7000});
  assert.deepEqual(movements.filter(m=>m.payment_id===f.personalPayment).map(m=>m.amount),[-12.34]);
  const transfers=movements.filter(m=>m.transfer_id);
  assert.equal(new Set(transfers.map(m=>m.transfer_id)).size,2);
  assert.equal(transfers.filter(m=>m.reversal).length,2);
  const p=f.planning;
  const target=await one(request,'set_aside_targets','id,account_id,occurrence_id','id=eq.'+p.target);
  const reservation=await one(request,'set_aside_entries','amount,contributor','target_id=eq.'+p.target);
  assert.deepEqual([target.account_id,reservation.amount,reservation.contributor],[p.account,70,f.owner]);
  const installment=await one(request,'payments','occurrence_id,amount','bill_id=eq.'+p.bill);
  assert.deepEqual(installment,{occurrence_id:target.occurrence_id,amount:250});
  const statement=await one(request,'statement_imports','id,state,account_id','id=eq.'+p.batch);
  const line=await one(request,'statement_lines','id,net,batch_id','id=eq.'+p.line);
  const match=await one(request,'statement_matches','movement_id,created_payment','line_id=eq.'+p.line);
  const debit=movements.find(m=>m.id===match.movement_id);
  assert.ok(debit && match.created_payment);
  assert.deepEqual([statement.state,statement.account_id,line.batch_id,line.net,debit.amount,debit.payment_id],
    ['posted',p.account,p.batch,-30,-30,match.created_payment]);
  const plan=await one(request,'payday_plans','next_payday,timezone,currency',scope);
  assert.deepEqual(plan,{next_payday:f.payday,timezone:'Africa/Johannesburg',currency:'USD'});
  const daily=await one(request,'payday_plan_accounts','account_id,daily_spend',scope);
  const fund=await one(request,'bill_funding_rules','account_id,bill_id',scope);
  const inflow=await one(request,'expected_inflows','account_id,due_on,amount',scope);
  assert.deepEqual([daily.account_id,daily.daily_spend,fund.account_id,fund.bill_id,inflow.account_id,inflow.due_on,inflow.amount],
    [p.account,2,p.account,p.bill,p.account,f.payday,50]);
}

async function checkViewer(request,f) {
  await checkFamily(request,f,'Viewer');
  await assert.rejects(rpc(request,'pay_installment',{p_id:randomUUID(),p_bill:f.bill,p_due:nominal,p_date:nominal,p_amount:1,
    p_method:'Cash',p_reference:'Viewer must not pay',p_payer:null,p_notes:null,p_revision:1}),/returned 4\d\d/);
  assert.deepEqual(await rows(request,'accounts','id','workspace_id=eq.'+f.personal),[]);
  assert.deepEqual(await rows(request,'budgets','id','workspace_id=eq.'+f.company),[]);
  assert.equal(await rpc(request,'business_book',{p_workspace:f.company}),null);
  assert.equal(await rpc(request,'business_account_book',{p_workspace:f.company}),null);
  await assert.rejects(rpc(request,'business_account_action',f.companyTransfer),/returned 4\d\d P0001/);
  assert.equal(await rpc(request,'business_book',{p_workspace:f.draft.p_workspace}),null);
  await assert.rejects(rpc(request,'business_opening_action',f.draft),/returned 4\d\d/);
}
module.exports={seed,checkOwner,checkViewer};

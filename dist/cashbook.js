'use strict';

function choiceOptions(items) {
  return items.map(([id,label])=>`<option value="${safe(id)}">${safe(label)}</option>`).join('');
}
const choice=(label,name,items)=>`<label>${label}<select required name="${name}">${choiceOptions(items)}</select></label>`;
const accountChoices=accounts=>accounts.map(a=>[a.id,a.name+' · '+a.currency]);

function accountBalance(account, movements, asOf = today()) {
  const opening = account.balance_date<=asOf ? minorUnits(account.opening,account.currency) : 0n;
  const total = movements.filter(m=>m.account_id===account.id && !m.reversal && m.value_date<=asOf)
    .reduce((sum,m)=>sum+minorUnits(m.amount,account.currency),opening);
  return decimalAmount(total,account.currency);
}
function cashBalances() {
  const {accounts,movements,rateSnapshot,ratesLoading}=data;
  if(!accounts.length)return workspaceEmpty('Add your first cash, bank or mobile money account.');
  const target=myBudgetingCurrencies()[0];
  const byAccount = groupRows(movements, movement => movement.account_id);
  const asOf = today();
  const rows=accounts.map(account=>{
    const balance=accountBalance(account,byAccount.get(account.id) || [],asOf);
    let detail=money(balance,account.currency);
    if(account.currency!==target && !ratesLoading) {
      const estimate=exchangeValue(balance,account.currency,target,rateSnapshot);
      detail+=' · '+(estimate===null?target+' estimate unavailable':'Estimated '+money(estimate,target));
    }
    return line(account.name+' · '+account.kind,detail);
  });
  if(accounts.some(a=>a.currency!==target))rows.push(ratesLoading
    ? '<p role="status">Loading exchange rates…</p>' : exchangeRateNote(rateSnapshot,exchangeDate(rateSnapshot)));
  return rows.join('');
}
function cashbook() {
  const {accounts,movements}=data;
  const buttons=accounts.some(a=>!a.archived)?['Cash In','Cash Out','Transfer'].map(t=>action(t,'cash',t)).join(''):'';
  const accountsById = new Map(accounts.map(a => [a.id, a]));
  const ledger=movements.map(m=>{
    const account=accountsById.get(m.account_id);
    const details=m.reversal?' · Reversed: '+m.reversal:m.transfer_id?' · Transfer':m.payment_id?' · Linked payment':'';
    return line(m.label+' · '+money(m.amount,m.currency),m.value_date+' · '+(account?.name||'')+details,m.reversal?'':action('Reverse','reverse',m.id));
  });
  return box(heading('Accounts',action('Add account','account'))+'<div id="workspace-exchange">'+cashBalances()+'</div>')
    +box(heading('Ledger',buttons)+(ledger.join('')||workspaceEmpty('No movements recorded.')));
}
function unlinkedPayments() {
  const linked=new Set(data.movements.filter(m=>!m.reversal&&m.payment_id).map(m=>m.payment_id));
  const bills=new Map(data.bills.map(b=>[b.id,b]));
  return data.payments.filter(p=>!linked.has(p.id)&&bills.has(p.bill_id)).map(p=>({payment:p,bill:bills.get(p.bill_id)}));
}
function paymentChoices(items,code) {
  return items.filter(({bill})=>bill.currency===code).map(({bill,payment})=>
    [payment.id,bill.name+' · '+money(payment.amount,code)+' · '+payment.paid_date]);
}
function openCashForm(kind) {
  let accounts=data.accounts.filter(a=>!a.archived);
  const payments=kind==='Cash Out'?unlinkedPayments():[];
  if(kind==='Cash Out') {
    const payable=new Set(payments.map(({bill})=>bill.currency));
    accounts=accounts.filter(a=>payable.has(a.currency));
    if(!accounts.length)return modal(kind,'<p>Choose a recorded payment and a cashbook account in the same currency. Each payment can be linked once.</p>');
  }
  if(!accounts.length)return modal(kind,'<p>Add an account to record a movement.</p>');
  if(kind==='Transfer'&&accounts.length<2)return modal(kind,'<p>Add a second account to record a transfer.</p>');
  const source=accounts[0];
  let fields=hidden('key',crypto.randomUUID())+hidden('kind',kind)+choice('Account','account',accountChoices(accounts));
  if(kind==='Cash Out') fields+=choice('Payment record','payment',paymentChoices(payments,source.currency));
  else fields+=amountInput(kind==='Transfer'?'Amount sent':'Amount','amount',source.currency)
    +field('Value date','date','date',`value="${today()}"`);
  if(kind==='Transfer')fields+=choice('Receiving account','target',accountChoices(accounts.slice(1)))
    +amountInput('Amount received','received',accounts[1].currency);
  modal(kind,form('cash',fields+field('Description','label','text','maxlength="160"'),'Save movement'));
}
document.addEventListener('change',e=>{
  const input=e.target;
  if(input.name!=='account'||input.form?.dataset.form!=='cash')return;
  const {payment,target,received}=input.form.elements;
  const account=data.accounts.find(a=>a.id===input.value);
  if(payment)payment.innerHTML=choiceOptions(paymentChoices(unlinkedPayments(),account.currency));
  if(target){
    const old=target.value;
    const destinations=data.accounts.filter(a=>!a.archived&&a.id!==account.id);
    target.innerHTML=choiceOptions(accountChoices(destinations));
    if(destinations.some(a=>a.id===old))target.value=old;
    setInputCurrency(received,destinations.find(a=>a.id===target.value).currency);
  }
});
document.addEventListener('click',e=>{
  const button=e.target.closest('button');
  if(!button)return;
  const a=button.dataset;
  if('account' in a)modal('Add account',form('account',field('Account name','name','text','maxlength="80"')
    +select('Type','kind',['Cash','Bank','Mobile money','Other'])+currencyPicker('Account currency','currency',data.w.currency,myBudgetingCurrencies())
    +amountInput('Opening balance','opening',data.w.currency,{value:'0',positive:false})
    +field('Balance date','balance_date','date',`value="${today()}"`),'Create account'));
  if('cash' in a)openCashForm(a.cash);
  if('reverse' in a)modal('Reverse this movement',form('reverse',hidden('id',a.reverse)+field('Reason','reason','text','minlength="3"'),'Confirm reversal'));
  if('print' in a)window.print();
});

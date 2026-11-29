
'use strict';
const choice=(label,name,items)=>`<label>${label}<select required name="${name}">${items.map(([id,label])=>`<option value="${safe(id)}">${safe(label)}</option>`).join('')}</select></label>`;
const accountsList=()=>data.accounts.filter(a=>!a.archived).map(a=>[a.id,a.name+' · '+a.currency]);
function accountBalance(account, movements) {
  const opening = account.balance_date<=today() ? minorUnits(account.opening,account.currency) : 0n;
  const total = movements.filter(m=>m.account_id===account.id && !m.reversal && m.value_date<=today())
    .reduce((sum,m)=>sum+minorUnits(m.amount,account.currency),opening);
  return decimalAmount(total,account.currency);
}
function cashbook(){let as=data.accounts,ms=data.movements;return box(heading('Accounts',action('Add account','account'))+(as.map(a=>line(a.name+' · '+a.kind,money(accountBalance(a,ms),a.currency))).join('')||'Add your first cash, bank or mobile money account.'))+box(heading('Ledger',as.length?['Cash In','Cash Out','Transfer'].map(t=>action(t,'cash',t)).join(''):'')+(ms.map(m=>line(m.label+' · '+money(m.amount,m.currency),m.value_date+' · '+(as.find(a=>a.id===m.account_id)?.name||'')+(m.reversal?' · Reversed: '+m.reversal:m.transfer_id?' · Transfer':m.payment_id?' · Linked payment':''),m.reversal?'':action('Reverse','reverse',m.id))).join('')||'No movements recorded.'))}
document.addEventListener('click',e=>{let b=e.target.closest('button');if(!b)return;let a=b.dataset;
if('account'in a)modal('Add account',form('account',field('Account name','name','text','maxlength="80"')+select('Type','kind',['Cash','Bank','Mobile money','Other'])+currencyPicker('Account currency','currency',data.w.currency)+amountInput('Opening balance','opening',data.w.currency,{value:'0',positive:false})+field('Balance date','balance_date','date',`value="${today()}"`),'Create account'));
if('cash'in a){const k=a.cash,as=accountsList(),p=data.payments.filter(p=>!data.movements.some(m=>m.payment_id===p.id&&!m.reversal));if(!as.length){modal(k,'<p>Add an account to record a movement.</p>');return}const source=data.accounts.find(account=>account.id===as[0][0]);const receiving=data.accounts.find(account=>as[1]&&account.id===as[1][0]);if(k==='Cash Out'&&!p.length){modal('Cash Out','<p>Record a bill payment first. Its amount and paid date will be copied into the selected cashbook account.</p>');return}if(k==='Transfer'&&as.length<2){modal('Transfer','<p>Add a second account to record a transfer.</p>');return}modal(k,form('cash',hidden('key',crypto.randomUUID())+hidden('kind',k)+choice('Account','account',as)+(k==='Cash Out'?choice('Payment record','payment',p.map(x=>{let b=data.bills.find(b=>b.id===x.bill_id);return [x.id,b.name+' · '+money(x.amount,b.currency)+' · '+x.paid_date]})):amountInput(k==='Transfer'?'Amount sent':'Amount','amount',source.currency)+field('Value date','date','date',`value="${today()}"`))+(k==='Transfer'?choice('Receiving account','target',[...as.slice(1),as[0]])+amountInput('Amount received','received',receiving.currency):'')+field('Description','label','text','maxlength="160"'),'Save movement'))}
if('reverse'in a)modal('Reverse this movement',form('reverse',hidden('id',a.reverse)+field('Reason','reason','text','minlength="3"'),'Confirm reversal'));
if('print'in a)window.print();
});


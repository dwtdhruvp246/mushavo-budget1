'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');

async function exercise() {
  const clicks=[],requests=[],saved=[];
  const status={};
  const editor={elements:{account:{},label:{focus(){}},amount:{},date:{}}};
  const dialog={
    showModal(){this.open=true;},
    contains:button=>button.isConnected,
    querySelector(selector){return selector==='form'?editor:selector==='[data-cb-edit-status]'?status:null;}
  };
  const document={querySelector:s=>s==='#dialog'?dialog:{},getElementById:()=>null,addEventListener(){}};
  const account={id:'wallet',name:'Wallet',kind:'Cash',currency:'KWD',opening:'0',balance_date:'2026-01-01'};
  const row={id:'paycheck',label:'Salary <bonus>',account_id:'wallet',currency:'KWD',amount:'9007199254740.991',
    category:'Income',value_date:'2026-11-28',notes:'<private>',edit_revision:2};
  const debit={...row,id:'school',label:'School fees',amount:'-50.100',payment_id:'first',source_name:'Fees',source_due_date:'2026-11-01'};
  const data={userId:'owner',w:{kind:'Personal',id:'mine',owner_id:'owner'},cashAccess:{allowed:true,reason:'personal'},
    accounts:[account,{...account,id:'bank',name:'Bank'},{...account,id:'archive',archived:true},{...account,id:'rand',currency:'ZAR'}],
    movements:[row,debit],bills:[{workspace_id:'mine',id:'bill',name:'School'}],
    payments:[{id:'first',bill_id:'bill',method:'EFT',reference:'REF 1',proof_path:'private/path',notes:'Payment note'}]};
  const ctx=vm.createContext({document,window:{MUSHAVO_CONFIG:{url:'https://fixture.invalid',key:'test'}},
    location:{pathname:'/workspace',search:'?tab=Cashbook'},navigator:{language:'en-US'},localStorage:{getItem:()=>null},
    sessionStorage:{getItem:()=>null},crypto:require('node:crypto').webcrypto,fixture:data,URLSearchParams,saved,editor,
    fetch:async(url,options)=>{
      const path=new URL(url).pathname;
      requests.push({path,body:JSON.parse(options.body)});
      if(path==='/rest/v1/rpc/cashbook_edit_info')return {ok:true,text:async()=>JSON.stringify(await ctx.info)};
      assert.equal(path,'/rest/v1/rpc/edit_cashbook_entry');
      return {ok:true,text:async()=>''};
    }});
  const run=source=>vm.runInContext(source,ctx);
  for(const file of ['currency-data','currency-core','currencies','runtime','app','shared']) {
    run(fs.readFileSync('dist/'+file+'.js','utf8'));
  }
  document.addEventListener=(type,handler)=>{if(type==='click')clicks.push(handler);};
  run(fs.readFileSync('dist/cashbook.js','utf8'));
  run("data=fixture;session={user:{id:'owner'},access_token:'test'};cashSaved=(...args)=>saved.push(args)");
  const click=async dataset=>{
    const button={dataset,isConnected:true,disabled:false,closest:selector=>selector==='button'?button:null};
    for(const listener of clicks)await listener({target:button});
  };
  const save=values=>{
    ctx.values=values;
    return run("pageForms.get('cash-edit')('cash-edit',values,editor)");
  };
  assert.match(run("cashIndex(data.accounts[0]).entries[0].html"),/<button [^>]*data-cb-details="paycheck"[^>]*aria-haspopup="dialog"/);
  assert.doesNotMatch(run('cashEntries(data.accounts[0]).html'),/data-reverse=/,'The main ledger must not expose reversal actions');
  assert.match(run('cashEntries(data.accounts[0]).html'),/data-cb-history="first"/,'The payment history shortcut stays on the ledger');
  let focused=false;
  const title={dataset:{cbDetails:row.id},isConnected:true,focus(){focused=true;}};
  const cell={closest:selector=>selector==='#cash-entries .cb-row'?{querySelector:()=>title}:null};
  for(const listener of clicks)await listener({target:cell});
  assert.ok(focused,'Selecting an amount should return focus to the row after dismissal');
  assert.match(dialog.innerHTML,/data-cb-edit="paycheck"/);
  assert.match(dialog.innerHTML,/data-reverse="paycheck"/);
  assert.match(dialog.innerHTML,/Salary &lt;bonus&gt;/);
  assert.doesNotMatch(dialog.innerHTML,/<private>/);
  assert.equal(requests.length,0,'Opening details needs no network read');
  ctx.info={revision:2,locked:false,account_locked:false};
  await click({cbEdit:row.id});
  assert.equal(editor.elements.amount.readOnly,false);
  assert.match(dialog.innerHTML,/value="9007199254740.991"/);
  assert.match(dialog.innerHTML,/value="bank"/);
  assert.doesNotMatch(dialog.innerHTML,/value="(archive|rand)"/);
  const changed={account:'bank',amount:'9007199254740.992',date:'2026-11-29',label:'Pay',category:'Salary',notes:'Savings'};
  await assert.rejects(save({...changed,amount:'1.1234'}),/KWD/);
  await assert.rejects(save({...changed,amount:'-1'}),/greater/);
  assert.equal(requests.length,1);
  await save(changed);
  const request=requests.at(-1).body;
  assert.deepEqual(request,{p_id:'paycheck',p_revision:2,p_request:request.p_request,p_account:'bank',
    p_amount:'9007199254740.992',p_date:'2026-11-29',p_label:'Pay',p_category:'Salary',p_notes:'Savings'});
  assert.ok(request.p_request);
  await save(changed);
  assert.deepEqual(requests.at(-1).body,request,'Retries must reuse the edit key');
  assert.equal(saved.at(-1)[2],'movements');
  assert.equal(saved.at(-1)[4],'bank');

  await click({cbDetails:debit.id});
  assert.match(dialog.innerHTML,/REF 1/);
  assert.match(dialog.innerHTML,/data-reverse="school"/);
  assert.doesNotMatch(dialog.innerHTML,/private\/path/);
  ctx.info={revision:2,locked:true,reason:'Linked payment',account_locked:true};
  await click({cbEdit:debit.id});
  assert.match(dialog.innerHTML,/value="50.100"/);
  assert.ok(editor.elements.account.disabled && editor.elements.amount.readOnly && editor.elements.date.readOnly);
  await save({...changed,amount:'50.100',date:debit.value_date});
  assert.equal(requests.at(-1).body.p_account,'wallet');
  assert.equal(requests.at(-1).body.p_amount,'50.100');
  data.bills[0].workspace_id='another-family';
  await click({cbDetails:debit.id});
  assert.doesNotMatch(dialog.innerHTML,/REF 1|Payment note/);
  for(const override of [{transfer_id:'transfer'},{reversal:'Correction'},{account_id:null}]) {
    assert.ok(!run('cashCanEdit({...fixture.movements[0],...'+JSON.stringify(override)+'})'));
  }
  const legacy={...debit,id:'legacy',account_id:null,payment_id:null};
  const transfer={...row,id:'pair',transfer_id:'transfer'};
  const reversed={...row,id:'corrected',reversal:'Reconciled'};
  data.movements=[row,debit,legacy,transfer,reversed];
  assert.doesNotMatch(run('cashAccounts()'),/data-reverse=/);
  assert.match(run('cashAccounts()'),/data-cb-details="legacy"/);
  for(const entry of [legacy,transfer]) {
    await click({cbDetails:entry.id});
    assert.ok(dialog.innerHTML.includes('data-reverse="'+entry.id+'"'));
    assert.doesNotMatch(dialog.innerHTML,/data-cb-edit=/);
    await click({reverse:entry.id});
    assert.match(dialog.innerHTML,/data-form="cash-reverse"/);
    assert.ok(dialog.innerHTML.includes('name="id" value="'+entry.id+'"'));
    if(entry.transfer_id)assert.match(dialog.innerHTML,/Both sides of this transfer/);
  }
  await click({cbDetails:reversed.id});
  assert.match(dialog.innerHTML,/Reconciled/);
  assert.doesNotMatch(dialog.innerHTML,/data-reverse=|data-cb-edit=/);
  data.cashAccess={allowed:false,reason:'expired'};
  await click({cbDetails:row.id});
  assert.match(dialog.innerHTML,/Entry details/);
  assert.doesNotMatch(dialog.innerHTML,/data-reverse=|data-cb-edit=/);
  const count=requests.length;
  await assert.rejects(save(changed));
  assert.equal(requests.length,count,'Expired access must stop a pending edit');
  data.cashAccess={allowed:true,reason:'personal'};
  ctx.location.search='?tab=Cashbook&workspace=another';
  await assert.rejects(save(changed),/Reopen/);
  assert.equal(requests.length,count,'A pending edit crossed workspaces');
  ctx.location.search='?tab=Cashbook';
  ctx.info={revision:3,locked:false,account_locked:false};
  await click({cbEdit:row.id});
  assert.match(saved.at(-1)[3],/changed/);
  assert.doesNotMatch(dialog.innerHTML,/data-form="cash-edit"/);
  ctx.info=new Promise(resolve=>{ctx.resolve=resolve;});
  const pending=click({cbEdit:row.id});
  await new Promise(resolve=>setImmediate(resolve));
  dialog.open=false;
  ctx.resolve({revision:2,locked:false,account_locked:false});
  await pending;
  assert.equal(dialog.open,false,'A late response must not reopen a closed dialog');
}
exercise().then(()=>console.log('Cashbook entry details, protected edits, exact values, access expiry and delayed replies passed.'))
  .catch(error=>{console.error(error);process.exitCode=1;});

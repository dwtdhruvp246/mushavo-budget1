'use strict';

// Exercise the shipped Cashbook form handlers against fictional, in-memory responses.
// The separate database tests check the corresponding account and payment permissions.
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {pathToFileURL}=require('node:url');
const {spawnSync}=require('node:child_process');

async function exercise(width) {
  const check=(ok,message)=>{if(!ok)throw Error(message);};
  const q=selector=>document.querySelector(selector);
  const field=name=>q('dialog[open] [name="'+name+'"]');
  const flush=()=>new Promise(done=>setTimeout(done,20));
  const click=async selector=>{
    const item=q(selector);
    check(item&&!item.disabled,'Missing or disabled '+selector);
    item.click();
    await flush();
  };
  const change=async(name,value)=>{
    const node=field(name);
    check(node,'Missing '+name);
    node.value=value;
    check(node.value===value,'Unavailable '+name+' value '+value);
    for(const type of ['input','change'])node.dispatchEvent(new Event(type,{bubbles:true}));
    await flush();
  };
  const submit=async()=>{
    const form=q('dialog[open] form'), button=form?.querySelector('button[type=submit]');
    check(form?.checkValidity() && button && !button.disabled,'Cannot save '+form?.dataset.form+' '+form?.querySelector(':invalid')?.name);
    form.requestSubmit();
    await flush();
  };
  const fits=stage=>{
    check(innerWidth===width && document.documentElement.scrollWidth<=width+1,stage+' overflows the page');
    if(dlg.open)check(dlg.scrollWidth<=dlg.clientWidth+1,stage+' overflows the dialog');
  };
  const day=today(), due=day.slice(0,7)+'-01';
  const personal={id:'personal',kind:'Personal',plan:'Free',owner_id:'user',name:'My ledger',currency:'USD'};
  const family={id:'family',kind:'Family',plan:'Family',owner_id:'relative',name:'Our home',currency:'USD',
    paid_through:'2099-12-31T00:00:00Z',suspended:false};
  const spaces=[personal,family,{...family,id:'old',paid_through:'2020-01-01T00:00:00Z'},
    {...family,id:'company',kind:'Business',plan:'Business'}];
  const account={id:'wallet',kind:'Cash',name:'Wallet',opening:'50.00',currency:'USD',balance_date:due};
  const deposit={id:'income',label:'Income',amount:'40.00',category:'Salary',value_date:day,
    notes:'Cash tip',currency:'USD',account_id:account.id,edit_revision:2};
  const ledger=[deposit,{...deposit,id:'debit',label:'Power',amount:'-15.00',
    source_name:'Power',source_due_date:due,payment_id:'posted',notes:'Private',category:'Utilities'}];
  const bill={bill_id:'water',name:'Water',category:'Household',currency:'USD',due_date:due,
    effective_due:due,amount:'12.50',revision:0,responsible_name:'Sam'};
  const paid={...bill,id:'water-1',paid_date:day,method:'EFT',reference:'REF-782',notes:'Meter payment',
    payer_name:'Sam',recorder_name:'Lee',has_receipt:true,can_link:true};
  const outstanding={...bill,bill_id:'school',name:'School fees',amount:'18.25',paid_amount:'5.00',total:'23.25',revision:4};
  const access=(allowed,reason,days)=>{
    const checkedAt=Date.now();
    return {allowed,reason,days_left:days,checkedAt,server_time:new Date(checkedAt).toISOString(),
      expires_at:new Date(checkedAt+days*86400000).toISOString()};
  };
  session={user:{id:'user',email:'sam@example.invalid',user_metadata:{full_name:'Sam'}},access_token:'fictional'};
  data={w:personal,spaces,userId:'user',accounts:[account],payments:[],bills:[],pending:new Map(),
    generation:loadGeneration,checkedAt:Date.now(),cashAccess:access(true,'family',15)};
  const render=()=>{
    data.movements=structuredClone(ledger);
    q('main').innerHTML=cashbook();
  };
  workspace=async()=>{if(dlg.open)dlg.close();render();};
  cashSaved=async()=>workspace();
  const writes=[],edits=[],reversals=[],uploads=[],proofs=[],unexpected=[];
  let delayFamily=false,releaseFamily,serverAccess;
  window.fetch=async(url,options={})=>{
    const {pathname}=new URL(url);
    if(options.headers.Authorization!=='Bearer fictional') unexpected.push('Missing fixture session');
    if(pathname.startsWith('/storage/v1/object/payment-proofs/')) {
      uploads.push(pathname);
      return Response.json({});
    }
    const rpcName=pathname.split('/').pop(),request=JSON.parse(options.body||'{}');
    if(rpcName==='business_notice_count'){
      // Changing a payment source must leave the Personal bell scoped to
      // the signed-in account, even after the workspace header is rebuilt.
      if(options.method!=='POST' || request.p_workspace!==null || Object.keys(request).length!==1)
        unexpected.push('Cashbook attempted to read another workspace’s notification count');
      return Response.json(0);
    }
    if(rpcName==='cashbook_access')return Response.json(serverAccess||data.cashAccess);
    if(rpcName==='reverse_cash'){
      reversals.push(request);
      const entry=ledger.find(row=>row.id===request.p_id);
      if(!entry || entry.reversal || !request.p_reason)return Response.json({message:'Invalid reversal'},{status:400});
      entry.reversal=request.p_reason;
      return Response.json(null);
    }
    if(rpcName==='cashbook_edit_info'){
      const entry=ledger.find(row=>row.id===request.p_id);
      return Response.json({revision:entry.edit_revision,locked:!!entry.payment_id,
        reason:entry.payment_id?'Linked payment':'',account_locked:false});
    }
    if(rpcName==='edit_cashbook_entry'){
      edits.push(request);
      if(edits.length===1)throw Error('Connection interrupted');
      Object.assign(deposit,{amount:request.p_amount,label:request.p_label,edit_revision:3});
      return Response.json(null);
    }
    if(rpcName==='cashbook_payments'){
      if(request.p_account!==account.id || ![personal.id,family.id].includes(request.p_workspace) || request.p_month!==due)
        unexpected.push('Wrong Cashbook or source workspace');
      if(request.p_workspace===personal.id)
        return Response.json({paid:[{...paid,id:'own',name:'Personal rent'}],unpaid:[]});
      if(delayFamily)await new Promise(done=>{releaseFamily=done;});
      // Return the same choices after posting to exercise the client's own duplicate filter.
      const choices=[paid,{...paid,id:'other',name:'Other payer',payer_name:'Lee',can_link:false}];
      return Response.json({paid:choices,unpaid:[outstanding]});
    }
    if(rpcName==='post_cashbook_payment'){
      writes.push(request);
      const id=request.p_payment||request.p_request;
      ledger.push({...deposit,id:'debit-'+id,payment_id:id,label:request.p_bill,
        amount:'-'+request.p_amount,value_date:request.p_date,notes:request.p_cash_notes});
      return Response.json(id);
    }
    if(rpcName==='attach_proof'){
      proofs.push(request);
      if(proofs.length===1)throw Error('Receipt response lost');
      return Response.json(null);
    }
    unexpected.push(pathname);
    return Response.json({message:'Unexpected request'},{status:400});
  };

  // Measure in the actual navigation shell with short, fictional entries.
  // The five entries must fit on desktop, and at least three on a normal phone.
  const sample=[
    ['pay','Salary','1000'],['food','Groceries','-180'],['save','To savings','-200'],
    ['return','From bank','50'],['trip','Transport','-70']
  ].map(([id,label,amount],i)=>({id,label,amount,account_id:account.id,currency:'USD',
    value_date:cashShift(day,i-4),...([2,3].includes(i)?{transfer_id:'pair-'+i}:{})}));
  data.movements=sample;
  data.accounts=[{...account,opening:'500',balance_date:cashShift(day,-5)}];
  writeWorkspaceScreen('Cashbook',cashbook());
  await document.fonts.ready;
  fits('Workspace with ledger');
  const row=id=>q('[data-cb-details="'+id+'"]').closest('.cb-row');
  const bounds=el=>el.getBoundingClientRect();
  const visible=el=>el && bounds(el).width>0 && bounds(el).height>0;
  const amount=(id,selector)=>row(id).querySelector(selector);
  check(q('.workspace-topbar') && bounds(row('trip')).top>bounds(q('.workspace-topbar')).bottom,
    'The header obscures the first transaction');
  const lastVisible=width===1366?'pay':width===390?'save':'trip';
  const firstPixel=Math.round(bounds(row('trip')).top);
  const rowsVisible=sample.filter(s=>bounds(row(s.id)).bottom<=innerHeight).length;
  check(bounds(row(lastVisible)).bottom<=innerHeight,
    'Too much scrolling at '+width+' px. Required row ends at '+bounds(row(lastVisible)).bottom);
  for(const action of ['Cash In','Cash Out','Transfer']){
    const button=q('[data-cash="'+action+'"]');
    check(visible(button) && bounds(button).bottom<=bounds(row('trip')).top,'Action below the ledger: '+action);
  }
  for(const [id,selector] of [['pay','.cb-in'],['food','.cb-out'],['save','.cb-transfer'],['return','.cb-transfer']]){
    const value=amount(id,selector), balance=amount(id,'.cb-running');
    check(visible(value)&&visible(balance)&&!value.contains(balance),'Missing separate value and balance for '+id);
    check(!amount(id,'.cb-out').textContent.includes('Balance'),'Balance is part of Cash Out');
    if(selector==='.cb-transfer'){
      check(!row(id).querySelector('.cb-in.cb-value,.cb-out.cb-value'),'A transfer appears in the cash columns');
      check(value.textContent.match(id==='return'?/\+/:/[-−]/),'Unsigned transfer '+id);
    }
  }
  if(width===1366){
    const columns=['.cb-in','.cb-out','.cb-transfer','.cb-running'];
    columns.forEach((selector,i)=>{
      const position=bounds(q('.cb-table-head').children[i+2]).right;
      const footer=q(selector==='.cb-running'?'.cb-closing bdi':'.cb-sums '+selector);
      for(const cell of [...sample.map(r=>amount(r.id,selector)),footer]){
        check(visible(cell) && Math.abs(position-bounds(cell).right)<1,'Header, amounts or footer misaligned for '+selector);
        check(getComputedStyle(cell).textAlign==='right','Amounts should align right for '+selector);
      }
    });
  }else{
    check(visible(amount('pay','.cb-in .cb-amount-label')) && visible(amount('trip','.cb-running .cb-amount-label')),
      'Phone rows need explicit movement and balance labels');
    check(!visible(q('.cb-sums .cb-transfer')) && visible(q('.cb-transfer-split')),
      'Phone totals must explain each transfer direction without counting the net amount twice');
  }
  check(!q('.cb-more').open,'Secondary tools initially expanded');
  await click('.cb-more > summary');
  check(visible(q('.cb-more [data-account]')) && q('.cb-more').textContent.includes('Import statement') &&
    q('.cb-more').textContent.includes('Payday forecast'),'Missing tools under More');
  fits('Expanded Cashbook tools');
  await click('.cb-more > summary');
  await click('[data-cb-jump="totals"]');
  check(document.activeElement===q('#cb-totals') && q('#cb-totals').textContent.includes('Closing balance'),
    'Jump to totals lost keyboard focus or closing amount');
  await click('[data-cb-jump="entries"]');
  check(document.activeElement===q('#cb-entries-top'),'Back to entries lost keyboard focus');

  const select=async(selector,value)=>{
    const el=q(selector);
    check(visible(el),'Hidden or missing control '+selector);
    el.value=value;
    check(el.value===value,'Unavailable '+value);
    el.dispatchEvent(new Event('change',{bubbles:true}));
    await flush();
  };
  check(!q('[data-cb-step]'),'All dates should not show inactive step buttons');
  await select('[data-cb-range]','Monthly');
  await click('[data-cb-step="-1"]');
  check(cashState().anchor===cashRange('Monthly',day,-1).from,'Previous month failed');
  await select('[data-cb-range]','All');
  check(!visible(q('[data-cb-filter]')) && !visible(q('[data-cb-search]')),'Collapsed tools still take up space');
  await click('.cb-filter-toggle');
  await select('[data-cb-filter]','Cash Out');
  check(q('#cash-entry-count').textContent.includes('2 of 5') &&
    document.querySelectorAll('.cb-row').length===2 && row('food') && row('trip'),
    'Transfer or unrelated entry included in Cash Out');
  check(q('#cashbook-ledger').textContent.toLowerCase().includes('hidden entries'),'Missing full-period notice');
  await click('.cb-search-toggle');
  const search=q('[data-cb-search]');
  check(visible(search),'Search did not open');
  search.value='no matches';
  search.dispatchEvent(new Event('input',{bubbles:true}));
  await flush();
  check(!q('.cb-row') && q('#cash-entry-count').textContent.includes('0 of 5') &&
    q('#cb-totals').textContent.includes(money('1100','USD')),'No-match search erased the full-period closing balance');
  await click('[data-cb-clear]');
  check(document.querySelectorAll('.cb-row').length===5 && !cashState().search && cashState().filter==='All movements',
    'Clear should restore all five rows');
  fits('Clear search and movement filters');

  if(width===320){
    const font=document.documentElement.style.fontSize;
    document.documentElement.style.fontSize='125%';
    data.movements=[{...deposit,label:'A'.repeat(160),amount:'-9876543210.99'}];
    data.accounts=[{...account,name:'Wallet'.repeat(12)}];
    q('main').innerHTML=cashbook();
    fits('Large text, long account and negative balance');
    for(const el of [amount('income','.cb-out'),amount('income','.cb-running'),q('#cb-totals')]){
      check(visible(el)&&el.scrollWidth<=el.clientWidth+1,'A long ledger amount is clipped');
    }
    document.documentElement.style.fontSize=font;
  }
  // Return to the original fixture before edits, retries and access changes.
  data.accounts=[account];
  render();
  check(cashState().period==='All' && !cashState().searchOpen && !cashState().filterOpen &&
    accountBalance(account,data.movements)==='75.00','Cashbook fixture was not restored');
  fits('Ledger');
  check(!q('#cashbook-ledger [data-reverse]'),'Reverse must only appear in entry details');
  const openEdit=async id=>{
    await click('[data-cb-details="'+id+'"]');
    check(dlg.open && dlg.textContent.includes(ledger.find(row=>row.id===id).label),'Entry details unavailable');
    check(dlg.querySelectorAll('[data-reverse]').length===1 && q('dialog [data-reverse="'+id+'"]:enabled'),
      'Expected one Reverse button for '+id+' in entry details');
    fits('Details');
    await click('[data-cb-edit="'+id+'"]');
    check(q('form[data-form=cash-edit]'),'Edit form unavailable');
    fits('Edit');
  };
  await openEdit('income');
  await change('label','Corrected earnings');
  await change('amount','41.25');
  await submit();
  check(dlg.open && edits.length===1 && field('label').value==='Corrected earnings','Failed edit lost the draft');
  await submit();
  check(!dlg.open && edits.length===2 && edits[0].p_request && edits[0].p_request===edits[1].p_request &&
    edits[1].p_revision===2 && edits[1].p_id==='income' && q('main').textContent.includes('Corrected earnings') &&
    accountBalance(account,data.movements)==='76.25','Edit retry changed identity or ledger balance');
  await openEdit('debit');
  for(const name of ['date','amount']){
    const control=field(name);
    check(!control || control.readOnly || control.disabled || control.type==='hidden','Linked payment exposed '+name+' for editing');
  }
  check(!field('notes').disabled && !field('notes').readOnly,'Linked private notes must remain editable');
  await click('dialog [data-close]');

  const openOut=async()=>{
    await click('[data-cash="Cash Out"]');
    check(q('form[data-form=cash-payment]') && field('workspace').value===personal.id,'Missing Personal payment selector');
    check(![...field('workspace').options].some(o=>['company','old'].includes(o.value)),'Ineligible workspace offered');
  };
  await openOut();
  delayFamily=true;
  await change('workspace',family.id);
  check(releaseFamily,'Family selection did not read the source');
  await change('workspace',personal.id);
  delayFamily=false;
  releaseFamily();
  await flush();
  check(field('payment').textContent.includes('Personal rent') && !field('payment').textContent.includes('Water'),
    'A late Family response replaced Personal choices');
  await change('workspace',family.id);
  await change('payment','other');
  check(q('dialog button[type=submit]')?.disabled,'Another payer could debit this account');
  await change('payment',paid.id);
  for(const value of [paid.reference,paid.notes,paid.method,paid.recorder_name,paid.payer_name,paid.paid_date])
    check(q('[data-cb-preview]').textContent.includes(value),'Paid details missing '+value);
  await change('cash_notes','My private note');
  fits('Link a paid installment');
  await submit();
  const linked=writes[0];
  check(!dlg.open && writes.length===1 && linked.p_workspace===family.id && linked.p_payment===paid.id &&
    linked.p_amount===paid.amount && linked.p_date===day && linked.p_cash_notes==='My private note' &&
    linked.p_notes===null && linked.p_remaining===null,'Incorrect link or private note sent to the Family payment');

  await openOut();
  await change('workspace',family.id);
  check(![...field('payment').options].some(option=>option.value===paid.id),'A posted payment was offered again');
  await change('status','unpaid');
  await change('payment',outstanding.bill_id+'/'+due);
  check(!field('month').disabled && field('month').value===due.slice(0,7),'Missing due month');
  check(field('amount').readOnly && field('amount').value===outstanding.amount,'Full payment ignored the remaining balance');
  await click('dialog input[name=mode][value=partial]');
  await change('amount','7.65');
  await change('method','Card');
  await change('reference','PAY-52');
  await change('notes','Shared details');
  await change('cash_notes','Only in my ledger');
  const files=new DataTransfer();
  files.items.add(new File(['fictional receipt'],'receipt.pdf',{type:'application/pdf'}));
  field('file').files=files.files;
  fits('Record a partial payment');
  await submit();
  // A close queued by the previous payment can arrive after the next save.
  dlg.dispatchEvent(new Event('close'));
  await flush();
  const created=writes[1];
  check(dlg.open && writes.length===2 && created.p_workspace===family.id && created.p_bill==='school' &&
    created.p_due===due && created.p_payment===null && created.p_revision===4 &&
    created.p_remaining==='18.25' && created.p_amount==='7.65' && created.p_method==='Card' &&
    created.p_reference==='PAY-52' && created.p_notes==='Shared details' && created.p_cash_notes==='Only in my ledger',
    'Partial payment lost the installment, amount, reference or audience');
  check(proofs.length===1 && uploads.length===1,'Receipt was not submitted for the new payment');
  await submit();
  check(!dlg.open && writes.length===2 && uploads.length===1 && proofs.length===2 &&
    proofs[1].p_id===created.p_request && proofs[1].p_path===proofs[0].p_path &&
    accountBalance(account,data.movements)==='56.10','Receipt retry duplicated an expense or changed its proof');

  // Change entitlement on an open page. The movement snapshot stays the same.
  const repaint=accessState=>{
    data.cashAccess=accessState;
    q('main').innerHTML=cashbook();
  };
  repaint(access(true,'trial',15));
  check(q('.cb-trial')?.textContent.includes('15 days left'),'Trial countdown missing');
  await click('[data-cb-section="Reports"]');
  const report=q('[data-form=cash-report]');
  check(report?.checkValidity(),'Expected enabled report during the trial');
  serverAccess=access(false,'expired',0);
  report.requestSubmit();
  await flush();
  check(!q('.cb-report') && !q('[data-form=cash-report] button[type=submit]:enabled'),
    'Expired trial still runs reports');
  await click('[data-cb-section="Ledger"]');
  for(const selector of ['[data-account]','[data-cash="Cash In"]','[data-cash="Cash Out"]','[data-cash="Transfer"]'])
    check(q(selector)?.disabled,'Expired trial still allows '+selector);
  await click('[data-cb-details="income"]');
  check(dlg.open && dlg.textContent.includes('Corrected earnings') && !q('[data-cb-edit]:enabled, [data-reverse]:enabled'),
    'Expired trial must preserve history without allowing edits or reversals');
  await click('dialog [data-close]');
  serverAccess=access(true,'family',0);
  repaint(serverAccess);
  check(q('[data-cash="Cash Out"]:enabled'),'Active Family membership did not restore Cashbook');

  // The details action opens a separate confirmation. Neither dismissing it
  // nor attempting to submit without a reason may change the balance.
  await click('[data-cb-details="income"]');
  await click('dialog [data-reverse="income"]');
  const confirmation=q('dialog[open] form[data-form=cash-reverse]');
  check(confirmation && field('reason')?.validity.valueMissing,'A reversal requires a reason');
  fits('Reversal confirmation');
  confirmation.requestSubmit();
  await flush();
  check(dlg.open && !reversals.length,'An empty reversal reason was accepted');
  await click('dialog [data-close]');
  check(!dlg.open && !reversals.length && accountBalance(account,data.movements)==='56.10',
    'Cancelling a reversal changed the ledger');
  await click('[data-cb-details="debit"]');
  await click('dialog [data-reverse="debit"]');
  await change('reason','Incorrect account');
  await submit();
  check(!dlg.open && reversals.length===1 && reversals[0].p_id==='debit' &&
    reversals[0].p_reason==='Incorrect account' && accountBalance(account,data.movements)==='71.10',
    'Reversal did not restore the selected debit exactly once');
  check(!q('#cashbook-ledger [data-reverse]'),'Refreshing the ledger restored row-level reversal buttons');
  await click('[data-cb-details="debit"]');
  check(dlg.textContent.includes('Incorrect account') && !q('dialog [data-reverse]:enabled'),
    'A reversed debit lost its reason or allowed a second reversal');
  await click('dialog [data-close]');

  data.accounts.push({...account,id:'bank',name:'Bank'});
  ledger.push({...deposit,id:'sent',amount:'-5.00',transfer_id:'pair',label:'Transfer'},
    {...deposit,id:'received',amount:'5.00',transfer_id:'pair',account_id:'bank',label:'Transfer'});
  render();
  check(!q('#cashbook-ledger [data-reverse]'),'A transfer exposed a reversal on the ledger');
  await click('[data-cb-details="sent"]');
  await click('dialog [data-reverse="sent"]');
  check(dlg.textContent.includes('Both sides of this transfer'),'Transfer reversal lost its paired warning');
  await click('dialog [data-close]');
  check(reversals.length===1,'Cancelling a transfer reversal sent a request');
  check(!unexpected.length,unexpected.join(', '));
  return 'passed '+firstPixel+'px, '+rowsVisible+' full entries';
}

const chrome=[process.env.CHROME_BIN,'/usr/bin/google-chrome','/usr/bin/google-chrome-stable','/usr/bin/chromium']
  .find(p=>p&&fs.existsSync(p));
assert.ok(chrome,'Set CHROME_BIN to a locally installed Chrome executable.');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'cashbook-ui-'));
try {
  const widths=[320,390,1366];
  const url=name=>pathToFileURL(path.join(tmp,name)).href;
  const asset=name=>pathToFileURL(path.join(__dirname,'../dist',name)).href;
  const styles=['style','exchange','workspace-content','workspace-nav','mushavo','cashbook']
    .map(name=>'<link rel="stylesheet" href="'+asset(name+'.css')+'">').join('');
  const scripts=['unsaved-work','runtime','currency-data','currency-core','currencies','workspace-frame','app','exchange','shared','cashbook']
    .map(name=>'<script src="'+asset(name+'.js')+'"></script>').join('');
  const frame='<!doctype html><html lang="en"><head><meta charset="utf-8">'+
    '<meta http-equiv="Content-Security-Policy" content="connect-src \'none\'">'+styles+
    '<script>window.MUSHAVO_CONFIG={url:"https://fixture.invalid",key:"fictional"}</script></head>'+
    '<body data-surface="workspace"><div id="app"><main id="workspace-content" class="workspace-content"></main></div>'+
    '<dialog id="dialog"></dialog><div id="toast"></div>'+scripts;
  // Use an independent browser for each width. Parallel frames steal focus
  // from each other while the keyboard jump assertions wait for the UI.
  for(const width of widths) {
    let parent='<!doctype html><html><body><script>window.addEventListener("message",event=>{'+
      'document.getElementById("result-"+event.data.width).textContent=event.data.result;});</script>';
    const height=width===1366?768:width===390?844:640;
    const name='frame-'+width+'.html';
    const code='const done=result=>parent.postMessage({width:'+width+',result},"*");'+
      '('+exercise.toString()+')('+width+').then(done).catch(e=>done(e.stack||String(e)));';
    fs.writeFileSync(path.join(tmp,name),frame+'<script>'+code+'</script></body></html>');
    parent+='<output id="result-'+width+'">pending</output><iframe width="'+width+'" height="'+height+'" src="'+name+'?tab=Cashbook"></iframe>';
    fs.writeFileSync(path.join(tmp,'index.html'),parent+'</body></html>');
    const run=spawnSync(chrome,['--headless=new','--no-sandbox','--disable-dev-shm-usage','--disable-gpu',
      '--disable-background-networking','--allow-file-access-from-files','--user-data-dir='+path.join(tmp,'profile-'+width),
      '--window-size=1440,1050','--virtual-time-budget=12000','--dump-dom',url('index.html')],
      {encoding:'utf8',timeout:35000,maxBuffer:2*1024*1024});
    assert.equal(run.status,0,run.error?.message||run.stderr);
    const output=new RegExp('<output id="result-'+width+'">([^<]*)</output>').exec(run.stdout)?.[1];
    assert.match(output||'',/^passed [0-9]+px, [0-9]+ full entries$/,'Cashbook at '+width+' px. '+output);
    console.log('Cashbook '+width+' × '+height+' first row and visible count — '+output);
  }
  console.log('Chrome verified Cashbook layout and controls at 320, 390 and 1366 px, edits, reversal confirmation, Family debits, receipt retries and trial expiry.');
} finally {
  fs.rmSync(tmp,{recursive:true,force:true,maxRetries:5,retryDelay:100});
}

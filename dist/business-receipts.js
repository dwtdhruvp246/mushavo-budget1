'use strict';

// Always save the transaction separately. A retry in this dialog can only
// upload the file and link it to an existing, visible Business record.
const businessReceipts=(()=>{
  const option='<label class="biz-check"><input name="attach_receipt" type="checkbox" value="yes"> Attach a receipt after saving</label>';
  const pending=new WeakMap();
  const types={'image/jpeg':'.jpg','image/png':'.png','image/webp':'.webp','application/pdf':'.pdf'};

  function target(key) {
    const book=data?.businessBook;
    if(!book||data.w.kind!=='Business'||data.w.suspended||!session?.user)return;
    const [kind,id]=key.split('/');
    const rows={income:book.income,request:book.requests,bill:book.bills,payment:book.payments};
    const row=rows[kind]?.find(item=>item.id===id)||
      (kind==='payment'&&book.reversed_payments?.find(item=>item.id===id));
    if(!row)return;
    const paid=data.w.paid_through&&Date.parse(data.w.paid_through)>Date.now();
    const permitted=['Owner','Reviewer'].includes(data.role)||
      (kind==='request'&&data.role==='Member'&&row.creator===session.user.id);
    const writable=permitted&&paid&&!book.read_only&&!row.voided_at&&!['Declined','Withdrawn'].includes(row.status);
    return {kind,id,row,canAttach:writable&&!row.proof_path};
  }

  function controls(record,button) {
    const [origin]=record.key.split('/');
    if(origin==='fee')return '';
    const bill=record.bill;
    const request=bill&&data.businessBook.requests.find(r=>r.bill_id===bill.id);
    // An approved claim or expense has an automatically generated payable.
    // Its evidence remains on the request. Supplier invoices and individual
    // payments each have their own proof, even for the same purchase.
    const key=origin!=='due'?record.key:request&&!bill.supplier?'request/'+request.id:'bill/'+bill.id;
    const item=target(key);
    if(!item)return '';
    let links=item.row.proof_path?button('View proof','view-proof',key):
      item.canAttach?button('Attach receipt','attach-proof',key):'';
    if(request?.proof_path&&item.kind!=='request')links+=button('View request proof','view-proof','request/'+request.id);
    if(bill?.proof_path&&item.kind!=='bill')links+=button('View bill proof','view-proof','bill/'+bill.id);
    return links?'<h3>Receipts</h3><div class="biz-dialog-actions">'+links+
      '</div><p class="error" data-proof-error role="alert" hidden></p>':'';
  }

  function prompt(key,justSaved=false) {
    const item=target(key);
    if(!item?.canAttach) {
      notify(justSaved?'Record saved. Open its details to check the receipt.':'Refresh and reopen the record to check its receipt.');
      return;
    }
    const {kind,row}=item;
    const bill=kind==='payment'&&data.businessBook.bills.find(r=>r.id===row.bill_id);
    const title=row.title||row.name||bill?.name||'Payment';
    const summary=[kind==='payment'?'Payment':null,title,money(row.amount,row.currency||bill?.currency),row.paid_date||row.value_date||row.due_date,row.reference||row.business_reference].filter(Boolean);
    if(dlg.open)dlg.close();
    modal('Attach receipt','<div class="biz-dialog">'+(justSaved?'<p role="status">Record saved. You can add the receipt now or later.</p>':'')+
      '<p>'+displayText(summary.join(' · '))+'</p>'+
      form('biz-proof','<label>Receipt or proof<input type="file" required name="file" accept="image/jpeg,image/png,image/webp,application/pdf" aria-describedby="biz-receipt-help"></label>'+
        '<small id="biz-receipt-help">Choose a JPG, PNG, WebP or PDF up to 10 MiB. People with access to this record can open its receipt. Cover unrelated details before uploading. You can attach one file and cannot replace it.</small>',
        'Upload receipt')+'</div>');
    pending.set(dlg.querySelector('form[data-form="biz-proof"]'),{key,scope:data,user:session.user.id});
  }

  async function afterSave(scope,id,action,values,refresh) {
    if(data!==scope)return;
    const user=session.user.id;
    const kind=action==='settle'?'payment':action==='Supplier bill'?'bill':action==='Income received'?'income':'request';
    // Matching an invoice completes the original approved bill in place.
    if(kind==='bill'&&values.approved_request)
      id=scope.businessBook?.requests.find(r=>r.id===values.approved_request)?.bill_id;
    await refresh('',scope);
    if(session?.user?.id!==user||dlg.open)return;
    const next=data;
    if(next&&next.w.id!==scope.w.id)return;
    // Mobile quick-add can return to Team or Billing. Those screens do
    // not normally read the ledger when rebuilding the workspace.
    if(next&&next.businessBook===undefined) {
      try {await loadWorkspaceResource('businessBook',next);}
      catch(error) {if(redirectSessionError(error))return;}
      if(next!==data||session?.user?.id!==user||dlg.open)return;
    }
    if(!next?.businessBook||!id) {
      notify('Record saved. Refresh and open its details to attach the receipt.');
      return;
    }
    prompt(kind+'/'+id,true);
  }

  async function attach(f,refresh) {
    const entry=pending.get(f);
    const current=()=>entry&&entry.scope===data&&entry.user===session?.user?.id&&dlg.open&&dlg.contains(f);
    const valid=()=>current()&&target(entry.key)?.canAttach;
    if(!valid())throw Error('Reopen this record in the correct company.');
    const {scope,key}=entry,{kind,id}=target(key),file=f.elements.file.files[0];
    validateReceipt(file);
    let message='Receipt attached.';
    try {
      const path=await uploadReceipt(f,'payment-proofs','business/'+key,file,types[file.type]);
      if(!valid())throw Error('Reopen this company to check the receipt.');
      try {
        await rpc('attach_business_proof',{p_workspace:scope.w.id,p_kind:kind,p_id:id,p_path:path});
      } catch(error) {
        if(error.code!=='MB409')throw error;
        // Only a confirmed losing upload can be discarded. A dropped reply
        // may have left our file successfully linked, so retry that same path.
        if(valid())await api('/storage/v1/object/payment-proofs',{method:'DELETE',body:{prefixes:[path]}});
        message='Another receipt is already attached. Open the record to view it.';
      }
    } catch(error) {
      if(['session_expired','account_unavailable'].includes(error.code))throw error;
      throw Error('The record is saved. We could not confirm the receipt. Retry here or reopen the record to check.');
    }
    if(current())await refresh(message,scope);
  }

  async function open(op,key,button) {
    if(op==='attach-proof')return prompt(key);
    const scope=data,user=session.user.id,path=target(key)?.row.proof_path;
    const alert=dlg.querySelector('[data-proof-error]');
    if(!path||!alert)return;
    const current=()=>data===scope&&session?.user?.id===user&&dlg.open&&dlg.contains(button)&&target(key)?.row.proof_path===path;
    alert.hidden=true;
    const popup=window.open('about:blank','_blank');
    if(!popup) {
      alert.hidden=false;
      alert.textContent='Allow a new tab to view this receipt.';
      return;
    }
    popup.opener=null;
    button.disabled=true;
    try {
      const name=path.split('/').map(encodeURIComponent).join('/');
      const result=await post('/storage/v1/object/sign/payment-proofs/'+name,{expiresIn:60});
      if(!current()||!result.signedURL?.startsWith('/object/sign/payment-proofs/'))throw Error();
      popup.location.replace(backendUrl('/storage/v1'+result.signedURL));
    } catch {
      popup.close();
      if(current()) {
        alert.hidden=false;
        alert.textContent='The receipt could not be opened. Refresh and check your access.';
      }
    } finally {button.disabled=false;}
  }

  return {option,controls,afterSave,attach,open};
})();

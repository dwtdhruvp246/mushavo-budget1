'use strict';

// Run inside the daily-check Chrome fixture. No external service or file used.
module.exports=async function receipts({width,paint,check,select,change,flush}) {
  const original={data,session,workspace,readWorkspaceResource,ensureWorkspaceFeature,fetch:window.fetch,open:window.open};
  const date='2026-01-02',day={currency:'USD',amount:'27.00'};
  const request={...day,id:'order',creator:'member',title:'Order',record_type:'Spending request',value_date:date,status:'Approved',bill_id:'invoice'};
  const bill={...day,id:'invoice',name:'Order',due_date:date,recurrence:'Once-off'};
  const old={...day,id:'older',name:'Depot',due_date:date,recurrence:'Once-off',supplier:'Store'};
  const prior={id:'previous',bill_id:'older',amount:'7.00',due_date:date,paid_date:date,method:'Cash',proof_path:'previous/legacy receipt.pdf'};
  const records={bills:[bill,old],requests:[request],payments:[prior],budgets:[],income:[]};
  const uploads=[],links=[],writes=[],reads=[],deleted=[];
  const button=(action,value)=>select('[data-biz="'+action+'"]'+(value?'[data-value="'+value+'"]':''));
  const field=name=>select('dialog[open] [name="'+name+'"]');
  const submit=async()=>{
    const form=select('dialog[open] form');
    check(form?.checkValidity(),'Invalid '+form?.dataset.form);
    const save=form.querySelector('[type=submit]');
    form.requestSubmit();
    // A conflict can take three responses before the dialog is refreshed.
    for(let i=0;i<20&&save.disabled;i++)await flush();
    check(!save.disabled,'Receipt submission did not finish');
  };
  const pick=(type='application/pdf')=>{
    const files=new DataTransfer();
    files.items.add(new File(['synthetic file'],'private name.pdf',{type}));
    field('file').files=files.files;
  };
  const view=key=>{
    if(dlg.open)dlg.close();
    paint('Activity & Transactions');
    check(button('view',key),'Expected record '+key);
    button('view',key).click();
  };
  const fits=()=>check(dlg.open&&dlg.scrollWidth<=dlg.clientWidth+1,'Receipt dialog overflows at '+width);
  let signed='',blockView=false,conflict=false,quickAdd=false;
  try {
    window.open=()=>({location:{replace:url=>{signed=url;}},close(){}});
    window.fetch=async (url,options={})=>{
      const path=new URL(url).pathname;
      if(path.endsWith('/business_record')) {
        const command=JSON.parse(options.body),v=command.p_values;
        writes.push(command);
        if(command.p_action==='Supplier bill')bill.supplier=v.party;
        if(command.p_action==='Employee claim')records.requests.push({...day,title:v.title,id:command.p_id,record_type:command.p_action,
          creator:'member',status:'Pending',value_date:date});
        if(command.p_action==='Income received')records.income.push({...day,id:command.p_id,title:v.title,party:v.party,value_date:date});
        if(command.p_action==='settle')records.payments.push({...prior,id:command.p_id,proof_path:null,bill_id:v.bill,amount:v.amount});
        return Response.json(null);
      }
      if(path.includes('/object/sign/payment-proofs/')) {
        reads.push({path,...JSON.parse(options.body)});
        if(blockView)return Response.json({message:'Refused'},{status:403});
        return Response.json({signedURL:'/object/sign/payment-proofs/previous/legacy%20receipt.pdf?token=fake'});
      }
      if(path.startsWith('/storage/v1/object/payment-proofs/business/')) {
        uploads.push(path);
        if(uploads.length===1)throw Error('Lost upload response');
        if(uploads.length===2)return Response.json({error:'Duplicate'},{status:409});
        return Response.json({});
      }
      if(path.endsWith('/attach_business_proof')){
        const v=JSON.parse(options.body);
        links.push(v);
        if(links.length===1)throw Error('Lost attachment response');
        if(conflict)return Response.json({code:'MB409',message:'Already linked'},{status:400});
        const rows={request:records.requests,bill:records.bills,income:records.income,payment:records.payments};
        rows[v.p_kind].find(r=>r.id===v.p_id).proof_path=v.p_path;
        return Response.json(null);
      }
      if(path.endsWith('/object/payment-proofs')&&options.method==='DELETE') {
        deleted.push(...JSON.parse(options.body).prefixes);
        return Response.json({});
      }
      throw Error('Unexpected request in local receipt check');
    };
    session={user:{id:'member'},access_token:'fictional'};
    data={...original.data,role:'Member',businessBook:records};
    readWorkspaceResource=async(name,scope)=>{
      check(name==='businessBook'&&scope.w.id==='company','Unexpected refresh after quick-add');
      return {...records};
    };
    workspace=async()=>{
      data={...data,businessBook:{...records},pending:new Map()};
      if(quickAdd)delete data.businessBook;
      else paint('Activity & Transactions');
    };
    paint('Activity & Transactions');
    for(const type of ['Spending request','Company expense','Employee claim']) {
      businessLedger.add();button('new',type).click();
      check(field('attach_receipt'),'Missing receipt option on '+type);
      if(type!=='Employee claim')dlg.close();
    }
    change(field('title'),'Cash fare');change(field('amount'),'27');change(field('attach_receipt'),true);
    await submit();
    check(field('file')&&dlg.textContent.includes('Record saved'),'Expected next step to attach claim proof');
    check(!Object.hasOwn(writes[0].p_values,'attach_receipt'),'Receipt checkbox leaked to accounting');
    fits();
    pick('text/plain');await submit();
    check(!uploads.length&&dlg.querySelector('.error').textContent.includes('10 MiB'),'Invalid proof accepted');
    pick();await submit();await submit();await submit();
    check(!dlg.open&&writes.length===1,'Retry duplicated claim or failed to attach');
    check(uploads.length===2&&uploads[0]===uploads[1]&&uploads[0].endsWith('.pdf')&&!uploads[0].includes('private'),'Receipt key lost on retry');
    check(links.length===2&&links[0].p_path===links[1].p_path&&links[0].p_kind==='request'&&links[0].p_id===writes[0].p_id,'Claim proof linked to wrong record');
    view('request/'+writes[0].p_id);
    check(button('view-proof')&&!button('attach-proof'),'Replacement offered for linked proof');
    view('payment/previous');button('view-proof').click();await flush();
    check(reads[0].path.endsWith('/previous/legacy%20receipt.pdf')&&reads[0].expiresIn===60&&signed.endsWith('?token=fake'),'Legacy payment link');
    signed='';blockView=true;button('view-proof').click();await flush();
    check(!signed&&select('dialog [data-proof-error]:not([hidden])'),'Denied receipt was opened');
    view('bill/older');check(!button('attach-proof'),'Member can upload against a supplier bill');
    data={...data,role:'Reviewer'};
    view('bill/older');button('attach-proof','bill/older').click();fits();pick('image/png');conflict=true;await submit();
    check(links.at(-1).p_kind==='bill'&&deleted.length===1&&deleted[0]===links.at(-1).p_path&&deleted[0].endsWith('.png'),'Conflict must discard only losing file');
    conflict=false;
    // Team and Billing can be the first screen opened, with no ledger yet.
    ensureWorkspaceFeature=async feature=>check(feature==='business-ledger','Wrong quick-add feature');
    delete data.businessBook;
    records.cashbook=original.data.businessBook.cashbook;
    select('main').innerHTML='<button data-business-quick-add>Add</button>';
    select('[data-business-quick-add]').click();await flush();
    check(data.businessBook&&button('new','Income received'),'Quick-add did not load the ledger');
    button('new','Income received').click();
    change(field('account'),'till');
    change(field('title'),'Cash sale');change(field('party'),'Walk-in');change(field('amount'),'27');change(field('attach_receipt'),true);
    quickAdd=true;await submit();quickAdd=false;
    check(field('file'),'Income receipt missing after quick-add');pick('image/webp');await submit();
    check(!dlg.open&&links.at(-1).p_kind==='income'&&links.at(-1).p_id===writes.at(-1).p_id&&
      links.at(-1).p_path.endsWith('.webp')&&writes.at(-1).p_values.account==='till','Wrong income receipt target or account');
    delete records.cashbook;delete data.businessBook.cashbook;
    businessLedger.add();button('new','Supplier bill').click();
    change(field('approved_request'),'order');change(field('party'),'Paper supplier');change(field('attach_receipt'),true);
    await submit();check(field('file'),'Matched bill upload missing');pick();await submit();
    check(!dlg.open&&links.at(-1).p_kind==='bill'&&links.at(-1).p_id==='invoice','Matched receipt must use existing invoice');
    view('bill/invoice');button('settle').click();change(field('attach_receipt'),true);await submit();
    check(field('file'),'Settlement receipt missing');pick('image/jpeg');await submit();
    check(!dlg.open&&links.at(-1).p_kind==='payment'&&links.at(-1).p_id===writes.at(-1).p_id&&
      links.at(-1).p_path.endsWith('.jpg'),'Wrong payment receipt target');
    view('payment/'+writes.at(-1).p_id);
    check(button('view-proof','payment/'+writes.at(-1).p_id)&&button('view-proof','bill/invoice'),'Invoice and payment proofs must stay distinct');
    view('bill/older');button('attach-proof','bill/older').click();pick();
    const before=uploads.length;
    data={...data,w:{...data.w,id:'another-company'}};
    await submit();
    check(dlg.open&&uploads.length===before,'Stale receipt uploaded after changing company');
    data={...data,w:original.data.w};
    data.businessBook.read_only=true;
    view('bill/older');check(!button('attach-proof'),'Expired upload available');
    view('payment/previous');check(button('view-proof'),'Expired member lost visible proof');
  }finally {
    if(dlg.open)dlg.close();
    data=original.data;session=original.session;workspace=original.workspace;
    readWorkspaceResource=original.readWorkspaceResource;ensureWorkspaceFeature=original.ensureWorkspaceFeature;
    window.fetch=original.fetch;window.open=original.open;
  }
};

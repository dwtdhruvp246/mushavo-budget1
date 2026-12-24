'use strict';
const line=(title,detail,action='')=>`<div class="entry between"><div><b>${displayText(title)}</b><div class="muted">${displayText(detail)}</div></div>${action}</div>`;
const action=(label,attr,id='')=>`<button data-${attr}="${safe(id)}">${label}</button>`;
const heading=(title,action='')=>`<div class="between"><h2>${title}</h2>${action}</div>`;
const box=content=>`<div class="panel section">${content}</div>`;
const hidden=(name,value)=>`<input type="hidden" name="${name}" value="${safe(value)}">`;
function receiptAudience(workspace) {
  return workspace.kind === 'Personal'
    ? 'This receipt stays with your Personal payment. Joining a shared workspace keeps it private from other members.'
    : 'People who can view this payment in the shared workspace can also open its receipt.';
}
function ticketAudienceNotice(workspace, id) {
  let audience='People with access to this ticket’s workspace can read your reply. In a Family workspace this includes all current members and viewers.';
  if (workspace?.kind === 'Family') {
    audience='Everyone in this Family workspace, including viewers, can read this ticket and its replies. Mushavo’s Support and Super Admin staff can also read them. <a href="/contact?topic=Support">Contact support privately</a>.';
  } else if (workspace?.kind === 'Personal') {
    audience='You and Mushavo’s Support and Super Admin staff can read this ticket and its replies.';
  } else if (workspace?.kind === 'Business') {
    audience='People with access to this Business workspace and Mushavo’s Support and Super Admin staff can read this ticket and its replies.';
  }
  return '<p class="muted" id="'+id+'">'+audience+'</p>';
}
const receiptUploads = new WeakMap();
function validateReceipt(file) {
  if (!file?.size || file.size>10485760 || !['image/jpeg','image/png','image/webp','application/pdf'].includes(file.type)) {
    throw Error('Choose a JPG, PNG, WebP or PDF up to 10 MiB.');
  }
}
async function uploadReceipt(form,bucket,prefix,file,suffix='') {
  validateReceipt(file);
  const user=session.user.id;
  let upload=receiptUploads.get(form);
  if (!upload || upload.file!==file || upload.prefix!==prefix || upload.bucket!==bucket || upload.user!==user) {
    upload={file,prefix,bucket,user,path:prefix+'/'+crypto.randomUUID()+suffix};
    receiptUploads.set(form,upload);
  }
  if (upload.ready) return upload.path;
  const retry=upload.attempted;
  upload.attempted=true;
  const response=await fetch(backendUrl('/storage/v1/object/'+bucket+'/'+upload.path),{method:'POST',
    headers:{apikey:config.key,Authorization:'Bearer '+session.access_token,'Content-Type':file.type},body:file});
  if (!response.ok) {
    const error=await response.json().catch(()=>({}));
    // A lost response may mean the exact immutable key was already written.
    const duplicate=['Duplicate','ResourceAlreadyExists','KeyAlreadyExists'].includes(error.code || error.error) ||
      error.message==='The resource already exists' || error.message==='Asset Already Exists';
    if (!retry || ![400,409].includes(response.status) || !duplicate) throw Error('The receipt could not be uploaded. Please retry.');
  }
  if (session?.user?.id!==user) throw Error('The signed-in account changed. Open the payment again.');
  upload.ready=true;
  return upload.path;
}
async function attachPaymentReceipt(form,id,file) {
  const path=await uploadReceipt(form,'payment-proofs',id,file);
  try {
    await rpc('attach_proof',{p_id:id,p_path:path});
  } catch (error) {
    if (error.code==='MB409') {
      // The database confirmed a different receipt won. Its delete policy checks
      // the same permanent link again and limits this request to the losing key.
      await api('/storage/v1/object/payment-proofs',{method:'DELETE',body:{prefixes:[path]}});
    }
    throw error;
  }
}
function choice(label,name,items) {
  return '<label>'+safe(label)+'<select required name="'+safe(name)+'">'+
    items.map(([id,text])=>'<option value="'+safe(id)+'">'+safe(text)+'</option>').join('')+'</select></label>';
}
document.addEventListener('click',event=>{
  if (!event.target.closest?.('button')?.hasAttribute('data-print')) return;
  const finish = globalThis.unsavedWork?.begin();
  try { window.print(); } finally { finish?.(); }
});
const payerSelect=()=>data.w.kind==='Family'?choice('Paid by','payer',[...data.roster].sort((a,b)=>Number(b.id===session.user.id)-Number(a.id===session.user.id)).map(m=>[m.id,m.name])):'';
const selectedTab=()=>new URLSearchParams(location.search).get('tab');
function workspaceSections(kind=data.w.kind,role=data?.role,w=data?.w) {
  if(kind!=='Business')return sections.filter(name=>kind==='Personal'||name!=='Cashbook');
  const owner=w?.owner_id===session?.user?.id || role==='Owner' && w===data?.w;
  if(w?.suspended || w && !w.paid_through)return owner ? ['Subscription & Billing'] : ['Overview','Subscription & Billing'];
  const expired=w && workspaceAccessLabel(w)==='Expired';
  if(w?.business_setup_complete===false && (expired || owner))return ['Overview','Subscription & Billing'];
  const scope=w===data?.w?data:null;
  const readRole=scope?.businessBook?.read_role || scope?.businessReadRole || role;
  const accounts=(owner || readRole==='Reviewer') && w?.business_setup_complete!==false &&
    (scope?.businessBook===undefined || !!scope.businessBook?.cashbook);
  const history=(owner || readRole==='Reviewer') && w?.business_setup_complete!==false;
  return companyTabs.filter(name=>name==='Audit History'?history:name==='Accounts'?accounts:owner && !expired || !['Team','Settings'].includes(name));
}
function workspaceResources(section,kind) {
  if(section==='Subscription' || section==='Subscription & Billing')return ['billing'];
  if(kind==='Business'&&section==='Audit History')return ['role','businessBook','businessAudit'];
  if(kind==='Business')return section==='Team'?['role','invites','roster']:['role','businessBook'];
  switch(section) {
    case 'Dashboard': return kind==='Family'?['bills','payments','roster','role','commandPersonal']:['bills','payments'];
    case 'Reports': return ['bills','payments','movements',...(kind==='Personal'?['accounts']:['roster','role'])];
    case 'Payments': return kind==='Family'?['bills','payments','roster','role']:['bills','payments'];
    case 'Cashbook': return ['bills','payments','accounts','movements','cashAccess'];
    case 'Family & Members': return ['familyHub'];
    case 'Support': return ['tickets'];
    case 'Settings': return kind==='Family'?['role']:[];
    default: return [];
  }
}

function readWorkspaceResource(name, scope) {
  const id = scope.w.id;
  const scoped = '&workspace_id=eq.' + id;
  switch (name) {
    case 'cashAccess': return rpc('cashbook_access',{p_workspace:id}).then(access=>({...access,checkedAt:Date.now()}));
    case 'commandPersonal': return ensureWorkspaceFeature('command-center').then(()=>readCommandPersonal(scope));
    case 'familyHub': return rpc('family_hub',{p_workspace:id});
    case 'businessAudit': return rpc('business_audit',{p_workspace:id,p_record:null});
    case 'businessBook': return ensureWorkspaceFeature('business-ledger').then(()=>businessLedger.read(name,scope));
    case 'billing': return ensureWorkspaceFeature('workspace-billing').then(()=>readWorkspaceBilling(id));
    case 'role':
      // Resolve an expired reviewer's navigation before the book loads, while
      // preserving the Viewer role for all write checks.
      if(scope.w.kind==='Business' && scope.w.paid_through && workspaceAccessLabel(scope.w)==='Expired')
        return rpc('business_read_role',{p_workspace:id}).then(role=>{
          scope.businessReadRole=role;
          return role?'Viewer':null;
        });
      return rpc('member_role',{w:id});
    case 'roster': return rpc(scope.w.kind==='Family'?'command_roster':'roster',{p_workspace:id});
    case 'payments': return read(name,'&bills.workspace_id=eq.'+id+'&order=paid_date.desc',',bills!inner(workspace_id)',true);
    case 'bills': {
      const extra=scope.w.kind==='Family'?',responsible_name':'';
      const get=withPlan=>read(name,scoped+'&order=due_date',extra+(withPlan?',installment_plan':''),true);
      const rows=get(scope.w.kind!=='Business').catch(error=>{
        if(/installment_plan/.test(error.message) && ['42703','PGRST204','PGRST200'].includes(error.code))return get(false);
        throw error;
      });
      if(scope.w.kind!=='Personal' || scope.w.plan!=='Free' && workspaceAccessLabel(scope.w)!=='Expired')return rows;
      return Promise.all([rows,rpc('free_payment_states',{p_workspace:id})]).then(([bills,states])=>{
        const paused=new Set(states.filter(item=>!item.active).map(item=>item.id));
        for(const bill of bills)bill.plan_paused=paused.has(bill.id);
        return bills;
      });
    }
    case 'movements': return read(name,scoped+'&order=value_date.desc','',true);
    case 'accounts': return read(name,scoped+'&order=name','',true);
    case 'tickets': return read(name,scoped+'&order=created_at.desc');
    case 'invoices': return read(name,'&user_id=eq.'+scope.userId);
    case 'invites': return read(name,scoped+'&order=created_at.desc.nullslast','',true);
    case 'prices': return read(name);
    case 'requests':
    case 'budgets': return read(name,scoped);
    default: throw Error('Unknown workspace data source.');
  }
}

function loadWorkspaceResource(name, scope) {
  if (!scope.pending.has(name)) {
    const request = readWorkspaceResource(name,scope)
      .then(rows => { scope[name] = rows; })
      .finally(() => scope.pending.delete(name));
    scope.pending.set(name,request);
  }
  return scope.pending.get(name);
}

// Only use the active owner's existing roster and invitation history. A
// person may share a display name with another member of this company.
function companyMemberLabel(member) {
  const name=member.name?.trim() || 'Team member';
  const accepted=data.invites?.find(i=>i.workspace_id===data.w.id && i.status==='Accepted' && i.recipient_id===member.id);
  if(accepted?.email && accepted.email!==name)return name+' · Invited as '+accepted.email;
  const others=data.roster.filter(m=>m.id!==member.id);
  let size=8;
  while(size<member.id.length && others.some(m=>m.id.slice(-size)===member.id.slice(-size)))size+=4;
  return name+' · ID '+member.id.slice(-size);
}
const companyRoleHelp='<p class="muted">Reviewers can see company finances, approve other people’s submissions and record payments. Members submit expenses, requests and claims. Viewers can only read records available to them.</p>';
function extraBody(section,body) {
  if(section!=='Team')return body;
  const w=data.w;
  if(w.kind!=='Business' || w.owner_id!==session.user.id || workspaceAccessLabel(w)!=='Active')
    return box(heading('Team')+workspaceEmpty('Company team management requires an active workspace and owner access.'));
  const invites=data.invites.filter(row=>row.workspace_id===w.id);
  const active=data.roster.length,pending=invites.filter(row=>row.status==='Pending').length;
  const effective=w.next_seats_at && Date.parse(w.next_seats_at)<=Date.now()?w.next_seats:w.seats;
  const places=Math.min(effective||1,w.next_seats||100)-active-pending;
  const invitation=form('invite',field('Email address','email','email','maxlength="254"')+
    select('Role','role',['Member','Viewer','Reviewer']),'Send workspace invitation');
  const people=data.roster.map(member=>line(companyMemberLabel(member),member.role,member.id!==w.owner_id?
    action('Change role','company-role',member.id)+action('Remove','company-remove',member.id):'')).join('');
  return box(heading('Company team')+'<p>'+active+' active · '+pending+' invited · '+Math.max(0,places)+' available places</p>')+
    box(heading('Invite a member')+(places>0?'<p>The recipient can accept the invitation from Notifications in their Personal workspace.</p>'+companyRoleHelp+invitation:
      workspaceEmpty('All available places are in use.')))+
    box(heading('Company invitations')+(invites.map(row=>line(row.email,row.role+' · '+row.status,
      row.status==='Pending'?action('Cancel','cancel-invite',row.id):'')).join('')||workspaceEmpty('No company invitations.')))+
    box(heading('Members')+people);
}
document.addEventListener('click',event=>{
  const button=event.target.closest?.('[data-company-role],[data-company-remove]');
  if(!button || data?.w.kind!=='Business' || data.w.owner_id!==session.user.id)return;
  const remove=button.hasAttribute('data-company-remove');
  const member=data.roster?.find(row=>row.id===(button.dataset.companyRemove || button.dataset.companyRole));
  if(!member || member.id===data.w.owner_id)return;
  const target=hidden('workspace',data.w.id)+hidden('member',member.id);
  modal(remove?'Remove team member?':'Change company role',
    '<p>'+safe(companyMemberLabel(member))+' · '+safe(member.role)+'</p>'+
    (remove?'<p>This person will lose access to this company. Their finance history will be retained.</p>':companyRoleHelp)+
    form(remove?'company-remove':'company-role',target+(remove?'':select('Role','role',['Member','Viewer','Reviewer'],member.role)),
      remove?'Remove member':'Save role'));
});
for(const operation of ['company-role','company-remove'])pageForms.set(operation,async(_,v)=>{
  const scope=data;
  if(scope?.w.id!==v.workspace || scope.w.kind!=='Business')throw Error('Reopen this company before managing its team.');
  if(operation==='company-remove')await rpc('remove_member',{p_workspace:v.workspace,p_member:v.member});
  else await rpc('company_member_role',{p_workspace:v.workspace,p_member:v.member,p_role:v.role});
  if(data!==scope)return;
  if(dlg.open)dlg.close();
  await workspace();notify('Company team updated.');
});
function proofButton(p,bill) {
  if (p.proof_path) return action('View proof','proof',p.id);
  if (p.recorder!==session.user.id) return '';
  const target=bill || data.bills.find(b=>b.id===p.bill_id);
  return target && workspaceCanRecord(target)?action('Attach proof','attach',p.id):'';
}
async function handleExtra(type,v,f){const jobs={
'account-currencies':async()=>{
  const home=personalCurrencyWorkspace();
  if(!home)throw Error('Your Personal workspace could not be loaded.');
  if(!currencies.has(v.currency))throw Error('Choose a valid default currency.');
  const list=budgetingCurrencyCodes(v.currency,v.selected_currencies);
  const updated=await api(q('workspaces?id=eq.'+home.id+'&owner_id=eq.'+session.user.id+'&kind=eq.Personal&select=id'),{
    method:'PATCH',body:{currency:v.currency,additional_currencies:list.filter(code=>code!==v.currency)},
    headers:{Prefer:'return=representation'}
  });
  if(updated.length!==1)throw Error('Your currency preferences could not be saved. Please try again.');
  if(localStorage.getItem('mb.currency.'+home.id)===home.currency)localStorage.setItem('mb.currency.'+home.id,v.currency);
},
'workspace-currency':async()=>{
  const changed=await api(q('workspaces?id=eq.'+data.w.id+'&select=id,currency'),{
    method:'PATCH',body:{currency:v.currency},headers:{Prefer:'return=representation'}
  });
  if(changed.length!==1)throw Error('Only the workspace owner can change its default currency.');
  if(currency===data.w.currency)localStorage.setItem('mb.currency.'+data.w.id,v.currency);
},
purchase:()=>rpc('record_purchase',{p_id:v.key,p_workspace:data.w.id,p_name:v.name,p_amount:v.amount,p_currency:v.currency,p_category:v.category,p_date:v.date,p_method:v.method,p_ref:v.reference,p_notes:v.notes,p_payer:v.payer||null}),
account:()=>post(q('accounts'),{...v,workspace_id:data.w.id}),
cash:()=>rpc('cash_entry_once',{p_request_id:v.key,p_account:v.account,p_kind:v.kind,p_amount:v.amount||null,p_date:v.date||null,p_label:v.label,p_payment:v.payment||null,p_target:v.target||null,p_received:v.received||null}),
reverse:()=>rpc('reverse_cash',{p_id:v.id,p_reason:v.reason}),
invite:()=>post(q('invites'),{workspace_id:data.w.id,email:v.email.trim().toLowerCase(),role:v.role}),
request:()=>post(q('requests'),{workspace_id:data.w.id,...v}),
budget:()=>post(q('budgets'),{workspace_id:data.w.id,...v,month:v.month+'-01'}),
invoice:()=>rpc('submit_invoice',{p_id:v.id,p_ref:v.reference,p_payer_name:v.payerName?.trim() || null}),
price:()=>writeStaffPrice(v),
reply:()=>loc()==='/admin'
  ? rpc('staff_ticket_reply',{p_id:v.id,p_body:v.body,p_status:v.status,p_expected_status:v.expected_status})
  : post(q('ticket_messages'),{ticket_id:v.id,body:v.body}),
proof:()=>attachPaymentReceipt(f,v.id,f.elements.file.files[0])};
if(!jobs[type])return false;
let message='Saved successfully.';
try { await jobs[type](); }
catch(error) {
  if(type==='reply' && error.code==='MB410') {
    // A reply written before closure may still be useful in a new ticket.
    f.elements.body.readOnly=true;
    f.querySelector('button[type=submit]')?.remove();
    throw Error('This ticket is closed. Your reply was not sent. You can copy it into a new ticket.');
  }
  if(type!=='proof' || error.code!=='MB409')throw error;
  message='Another receipt is already attached. Open payment history to view it.';
}
if(dlg.open)dlg.close();await (loc()==='/admin'?adminPage():workspace());notify(message);return true}
document.addEventListener('change',e=>{if(e.target.hasAttribute('data-space'))void switchToWorkspaceScreen(e.target.value,undefined,{userNavigation:true})});
document.addEventListener('click',async e=>{let b=e.target.closest('button');if(!b)return;let a=b.dataset;
let finish;
try{if('purchase'in a)modal('Record a payment already made',form('purchase',hidden('key',crypto.randomUUID())+field('Purchase name','name','text','maxlength="160"')+currencyPicker('Purchase currency','currency',data.w.currency,myBudgetingCurrencies())+amountInput('Amount paid','amount',data.w.currency)+select('Category','category',['Groceries','Transport','Entertainment',...cats])+field('Paid date','date','date',`value="${today()}" max="${today()}"`)+select('Method','method',['Cash','EFT','Card','Bank deposit','Other'])+payerSelect()+'<label>Reference (optional)<input name="reference" maxlength="160"></label><label>Notes (optional)<textarea name="notes" maxlength="1000"></textarea></label>','Save purchase'));
if('budget'in a)modal('Add a monthly budget',form('budget',field('Month','month','month',`value="${month}"`)+currencyPicker('Budget currency','currency',data.w.currency,myBudgetingCurrencies())+amountInput('Planned amount','amount',data.w.currency),'Save budget'));
if('request'in a)modal('New company request',form('request',field('Description','title')+currencyPicker('Request currency','currency',data.w.currency,myBudgetingCurrencies())+amountInput('Amount','amount',data.w.currency),'Submit request'));
if('invoice'in a)modal('Submit a subscription payment',form('invoice',hidden('id',a.invoice)+(a.paymentRequired==='false'?'':field('Name on payment (person or company)','payerName','text','maxlength="160"'))+field('External payment reference','reference','text','minlength="2"'),'Submit for review'));
if('price'in a && typeof staffPriceForm==='function')staffPriceForm(a.price);
if('attach'in a){dlg.close();modal('Attach proof',form('proof',hidden('id',a.attach)+field('Receipt (up to 10 MiB)','file','file','accept="image/jpeg,image/png,image/webp,application/pdf" aria-describedby="receipt-audience"')+'<small id="receipt-audience">'+receiptAudience(data.w)+'</small>','Upload proof'))}
if('proof'in a){let p=data.payments.find(p=>p.id===a.proof),v=await post('/storage/v1/object/sign/payment-proofs/'+p.proof_path,{expiresIn:60});let link=document.createElement('a');link.href=config.url+'/storage/v1'+v.signedURL;link.target='_blank';link.rel='noopener';link.click()}
if ('thread' in a) {
  const staff = loc() === '/admin';
  const source = staff ? adminData : data;
  const ticket = source?.tickets?.find(row => row.id === a.thread);
  if (!ticket) return;
  const userId = session?.user?.id;
  const url = location.href;
  const scope = staff ? '' : '&workspace_id=eq.' + source.w.id;
  const [[current],messages] = await Promise.all([
    api(q('tickets?select=status&id=eq.' + ticket.id + scope)),
    read('ticket_messages','&ticket_id=eq.' + ticket.id + '&order=created_at')
  ]);
  if (session?.user?.id !== userId || location.href !== url || (staff ? adminData : data) !== source) return;
  if (!current) throw Error('This ticket is no longer available. Refresh your ticket list.');
  if (!staff && ticket.status !== current.status) {
    ticket.status = current.status;
    const label = b.closest?.('.entry')?.querySelector('.muted');
    if (label) label.textContent = current.status;
  }
  const response = !staff && current.status==='Closed'
    ? '<p role="status"><strong>This ticket is closed.</strong> If you still need help, open a new support ticket.</p>'
    : form('reply',hidden('id',ticket.id) + ticketAudienceNotice(staff ? null : source.w,'reply-audience') +
      '<label>Reply<textarea name="body" required minlength="1" maxlength="5000" aria-describedby="reply-audience"></textarea></label>' +
      (staff ? hidden('expected_status',current.status) +
        select('Status','status',['Open','Waiting for customer','Closed'],current.status) : ''),'Send reply');
  modal(displayText(ticket.subject), `<p>${displayText(ticket.message)}</p>` +
    messages.map(m => line(m.created_at.slice(0,10),m.body)).join('') + response);
}
let op='cancelInvite'in a||'declineInvite'in a?['manage_invite',{p_id:a.cancelInvite||a.declineInvite,p_status:a.cancelInvite?'Cancelled':'Declined'}]:'accept'in a?['accept_invite',{p_id:a.accept}]:'quote'in a?['quote',{p_price:a.quote,p_id:crypto.randomUUID()}]:'approveRequest'in a||'declineRequest'in a?['review_request',{p_id:a.approveRequest||a.declineRequest,p_approve:'approveRequest'in a}]:'approveInvoice'in a||'declineInvoice'in a?['review_invoice',{p_id:a.approveInvoice||a.declineInvoice,p_approve:'approveInvoice'in a}]:null;
if(op||'closeEnquiry'in a){
  b.disabled=true;finish=globalThis.unsavedWork?.begin();
  if(op)await rpc(...op);else await api(q('enquiries?id=eq.'+a.closeEnquiry),{method:'PATCH',body:{status:'Closed'}});
  await (loc()==='/admin'?adminPage():workspace());notify('Saved successfully.');
}
}catch(e){notify(e.message)}finally{finish?.();b.disabled=false}});

pageForms.set('*', async (type,v,f) => {
if(await handleExtra(type,v,f))return;
if(type==='bill'){await post(q('bills'),{...v,workspace_id:data.w.id})}
if(type==='record'){await post(q('rpc/'+(Number(v.revision)>0?'pay_installment':'record_payment')),{...(Number(v.revision)>0?{p_revision:Number(v.revision),p_notes:null}:{}),p_id:v.key,p_bill:v.id,p_due:v.due,p_date:v.paid,p_amount:v.amount,p_method:v.method,p_reference:v.reference,p_payer:v.payer||null})}
if(type==='movement'){await post(q('movements'),{workspace_id:data.w.id,label:v.label,amount:v.direction==='Cash In'?v.amount:'-'+v.amount,currency:v.currency,value_date:v.date})}
if(type==='ticket'){await post(q('tickets'),{workspace_id:data.w.id,...v})}
if(dlg.open)dlg.close();await workspace();notify('Saved successfully.')
});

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
document.addEventListener('click',async event=>{
  if (!event.target.closest?.('button')?.hasAttribute('data-print')) return;
  const finish = globalThis.unsavedWork?.begin();
  try {
    if (data.w.kind==='Personal' && !await globalThis.reportsTrial.authorize(data)) return;
    window.print();
  } finally { finish?.(); }
});
const payerSelect=()=>data.w.kind==='Family'?choice('Paid by','payer',[...data.roster].sort((a,b)=>Number(b.id===session.user.id)-Number(a.id===session.user.id)).map(m=>[m.id,m.name])):'';
const selectedTab=()=>new URLSearchParams(location.search).get('tab');
function workspaceSections(kind=data.w.kind,role=data?.role,w=data?.w) {
  if(kind!=='Business')return sections.filter(name=>kind==='Personal'||name!=='Cashbook');
  const owner=w?.owner_id===session?.user?.id || role==='Owner' && w===data?.w;
  if(w?.suspended || w && !w.paid_through)return owner ? ['Subscription & Billing','Settings'] : ['Overview','Settings','Subscription & Billing'];
  const expired=w && workspaceAccessLabel(w)==='Expired';
  if(w?.business_setup_complete===false && (expired || owner))return ['Overview','Settings','Subscription & Billing'];
  const scope=w===data?.w?data:null;
  const readRole=scope?.businessBook?.read_role || scope?.businessReadRole || role;
  const accounts=(owner || readRole==='Reviewer') && w?.business_setup_complete!==false &&
    (scope?.businessBook===undefined || !!scope.businessBook?.cashbook);
  const history=(owner || readRole==='Reviewer') && w?.business_setup_complete!==false;
  return companyTabs.filter(name=>name==='Audit History'?history:name==='Accounts'?accounts:name!=='Team'||owner && !expired);
}
function workspaceResources(section,kind) {
  if(section==='Subscription' || section==='Subscription & Billing')return ['billing'];
  if(kind==='Business'&&section==='Audit History')return ['role','businessBook','businessAudit'];
  if(kind==='Business'&&section==='Settings'&&!companyEditorOpen())return ['role'];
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
    case 'familyHub': return rpc('family_hub',{p_workspace:id}).then(hub=>
      scope.workspaceProfile==='personal' && Array.isArray(hub?.invitations)?
        {...hub,invitations:hub.invitations.filter(invite=>invite.kind!=='Business')}:hub);
    case 'businessAudit': return rpc('business_audit',{p_workspace:id,p_record:null});
    case 'businessBook': return rpc('business_book',{p_workspace:id});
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
    case 'invoices': return read(name,'&user_id=eq.'+scope.userId+
      (scope.workspaceProfile==='business'?'&plan=eq.Business':scope.workspaceProfile==='personal'?'&plan=in.(Free,Personal,Family)':''));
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
function companyInvitationStatus(row) {
  return row.status==='Pending' && Date.parse(row.expires_at)<=Date.now()?'Expired':row.status;
}
function teamOwner(scope){
  return scope?.w?.kind==='Business' && scope.w.owner_id===session?.user?.id && workspaceAccessLabel(scope.w)==='Active';
}
function extraBody(section,body) {
  if(section!=='Team')return body;
  const w=data.w;
  if(!teamOwner(data))
    return box(heading('Team')+workspaceEmpty('Company team management requires an active workspace and owner access.'));
  const invites=data.invites.filter(row=>row.workspace_id===w.id);
  const active=data.roster.length,pending=invites.filter(row=>companyInvitationStatus(row)==='Pending').length;
  const effective=w.next_seats_at && Date.parse(w.next_seats_at)<=Date.now()?w.next_seats:w.seats;
  const places=Math.min(effective||1,w.next_seats||100)-active-pending;
  const invitation=form('invite',hidden('workspace',w.id)+field('Email address','email','email','maxlength="254"')+
    select('Role','role',['Member','Viewer','Reviewer']),'Send workspace invitation');
  const people=data.roster.map(member=>line(companyMemberLabel(member),member.role,member.id!==w.owner_id?
    action('Change role','company-role',member.id)+action('Remove','company-remove',member.id):'')).join('');
  // Invitations are loaded newest first. Keep old history visible without
  // offering another invitation while a newer one is active.
  const shown=new Set();
  const offers=invites.map(row=>{
    const status=companyInvitationStatus(row);
    const latest=!shown.has(row.email);
    shown.add(row.email);
    let controls='',detail=row.role+' · '+status;
    if(status==='Pending') {
      if(row.expires_at)detail+=' · Expires '+new Date(row.expires_at).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'});
      controls='<div class="row">'+action('Resend','company-resend',row.id)+action('Cancel','company-cancel',row.id)+'</div>';
    } else if(latest && places>0 && ['Expired','Declined','Cancelled'].includes(status)) {
      controls=action('Reinvite','company-reinvite',row.id);
    }
    return line(row.email,detail,controls);
  }).join('');
  return box(heading('Company team')+'<p>'+active+' active · '+pending+' invited · '+Math.max(0,places)+' available places</p>')+
    box(heading('Invite a member')+(places>0?
      '<p>We’ll email a link to join this company. Any email address is welcome. The invitation reserves one place for 7 days.</p>'+
      companyRoleHelp+invitation:workspaceEmpty('All available places are in use.')))+
    box(heading('Company invitations')+(offers||workspaceEmpty('No company invitations.')))+
    box(heading('Members')+people);
}
document.addEventListener('click',event=>{
  const button=event.target.closest?.('[data-company-resend],[data-company-cancel],[data-company-reinvite]');
  if(!button || !teamOwner(data))return;
  const {companyResend,companyCancel,companyReinvite}=button.dataset;
  const row=data.invites?.find(i=>i.workspace_id===data.w.id && i.id===(companyResend||companyCancel||companyReinvite));
  if(!row)return;
  const status=companyInvitationStatus(row);
  if(companyReinvite?!['Expired','Declined','Cancelled'].includes(status):status!=='Pending')
    return notify('The invitation changed. Refresh the Team page.');
  const label=companyCancel?'Cancel invitation':companyResend?'Resend invitation':'Reinvite member';
  const text=companyCancel?'This frees the reserved place and cancels the link.':
    companyResend?'The previous link will stop working. Send a new link valid for 7 days?':
    'Send a new invitation valid for 7 days with this role?';
  modal(label,'<p>'+displayText(row.email)+' · '+safe(row.role)+'</p><p>'+text+'</p>'+
    form(companyCancel?'company-cancel':companyResend?'company-resend':'company-reinvite',
      hidden('workspace',data.w.id)+hidden('id',row.id),label));
});
for(const operation of ['invite','company-cancel','company-resend','company-reinvite'])pageForms.set(operation,async(_,v)=>{
  const scope=data;
  if(!teamOwner(scope) || scope.w.id!==v.workspace)throw Error('Reopen Team in the correct company.');
  const item=operation==='invite'?v:scope.invites?.find(i=>i.workspace_id===v.workspace && i.id===v.id);
  if(!item)throw Error('Refresh Team and check the invitation.');
  if(operation!=='invite' && (operation==='company-reinvite'?
    !['Expired','Declined','Cancelled'].includes(companyInvitationStatus(item)):companyInvitationStatus(item)!=='Pending'))
    throw Error('The invitation changed. Refresh Team.');
  try {
    if(operation==='company-cancel')await rpc('manage_invite',{p_id:item.id,p_status:'Cancelled'});
    else if(operation==='company-resend')await rpc('resend_company_invitation',{p_id:item.id});
    else await rpc('create_company_invitation',{p_workspace:scope.w.id,p_email:item.email.trim().toLowerCase(),p_role:item.role});
  } catch(error) {
    if(error.code==='MB429')throw Error('Wait before sending another invitation. You can resend once a minute.');
    if(error.code==='MB409')throw Error('Check the available places and whether this address already has an invitation or company role.');
    if(error.code==='MB410')throw Error('This invitation has expired or changed. Refresh Team.');
    throw error;
  }
  if(data!==scope || !teamOwner(scope))return;
  if(dlg.open)dlg.close();
  await workspace();
  notify(operation==='company-cancel'?'Invitation cancelled.':'Invitation queued for email.');
});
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
async function saveCurrencySettings(type,v,f) {
  const scope=data, personal=type==='account-currencies';
  const target=personal ? personalCurrencyWorkspace() : scope.w;
  if(!target)throw Error('Your Personal workspace could not be loaded.');
  if(!personal && (target.kind!=='Family'||scope.role!=='Owner'))throw Error('Only the workspace owner can change its default currency.');
  if(!currencies.has(v.currency))throw Error('Choose a valid default currency.');
  const body={currency:v.currency}, previous=target.currency;
  if(personal)body.additional_currencies=budgetingCurrencyCodes(v.currency,v.selected_currencies).slice(1);
  const suffix=personal ? '&owner_id=eq.'+session.user.id+'&kind=eq.Personal&select=id' : '&select=id,currency';
  if(f)f.inert=true;
  try {
    const updated=await api(q('workspaces?id=eq.'+target.id+suffix),{
      method:'PATCH',body,headers:{Prefer:'return=representation'}
    });
    if(scope!==data || session?.user?.id!==scope.userId)return;
    if(updated.length!==1 || updated[0].id!==target.id)throw Error(personal
      ? 'Your currency preferences could not be saved. Please try again.'
      : 'Only the workspace owner can change its default currency.');
    const key='mb.currency.'+target.id;
    if(localStorage.getItem(key)===previous || !personal && currency===previous)localStorage.setItem(key,v.currency);
    // Refresh the saved card only. The other form may still have edits or a pending save.
    if(scope.w.id===target.id && currency===previous)currency=v.currency;
    Object.assign(target,body);
    scope.checkedAt=0; // Reload permissions, rates and workspace data on the next visit.
    if(f && !f.isConnected)return;
    if(f)f.outerHTML=personal ? budgetingCurrencyForm(target) : sharedCurrencyForm(target);
    notify(personal?'Your budgeting currencies were saved.':'Family workspace default saved.');
  } finally { if(f)f.inert=false; }
}
async function handleExtra(type,v,f){
if(type==='account-currencies'||type==='workspace-currency'){
  await saveCurrencySettings(type,v,f);
  return true;
}
const jobs={
purchase:()=>rpc('record_purchase',{p_id:v.key,p_workspace:data.w.id,p_name:v.name,p_amount:v.amount,p_currency:v.currency,p_category:v.category,p_date:v.date,p_method:v.method,p_ref:v.reference,p_notes:v.notes,p_payer:v.payer||null}),
account:()=>post(q('accounts'),{...v,workspace_id:data.w.id}),
cash:()=>rpc('cash_entry_once',{p_request_id:v.key,p_account:v.account,p_kind:v.kind,p_amount:v.amount||null,p_date:v.date||null,p_label:v.label,p_payment:v.payment||null,p_target:v.target||null,p_received:v.received||null}),
reverse:()=>rpc('reverse_cash',{p_id:v.id,p_reason:v.reason}),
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
const savedScope=data;
if(type==='bill'){await post(q('bills'),{...v,workspace_id:data.w.id})}
if(type==='record'){await post(q('rpc/'+(Number(v.revision)>0?'pay_installment':'record_payment')),{...(Number(v.revision)>0?{p_revision:Number(v.revision),p_notes:null}:{}),p_id:v.key,p_bill:v.id,p_due:v.due,p_date:v.paid,p_amount:v.amount,p_method:v.method,p_reference:v.reference,p_payer:v.payer||null})}
if(type==='movement'){await post(q('movements'),{workspace_id:data.w.id,label:v.label,amount:v.direction==='Cash In'?v.amount:'-'+v.amount,currency:v.currency,value_date:v.date})}
if(type==='ticket'){await post(q('tickets'),{workspace_id:data.w.id,...v})}
if(dlg.open)dlg.close();
await workspace(['bill','record','movement'].includes(type)?{savedScope,change:'payments'}:undefined);
notify('Saved successfully.')
});

// Account changes use a fresh, per-dialog server snapshot, never workspace caches.
const accountClosure = (() => {
  const labels={account:'Delete my account',workspace:'Delete workspace',transfer:'Transfer ownership',
    accept:'Accept ownership',leave:'Leave workspace'};
  const stamp=value=>value&&Number.isFinite(Date.parse(value))?
    new Date(value).toLocaleString('en-GB',{dateStyle:'medium',timeStyle:'short'}):'';
  const command=(action,label,key='',style='')=>'<button type="button" data-closure="'+safe(action)+
    '" data-key="'+safe(key)+'" class="'+style+'">'+safe(label)+'</button>';
  const row=content=>content?'<div class="closure-actions">'+content+'</div>':'';
  const block=items=>items?.length?'<div class="closure-block"><strong>Resolve before continuing</strong><ul>'+
    items.map(text=>'<li>'+safe(text)+'</li>').join('')+'</ul></div>':'';
  const itemName=w=>'<bdi>'+safe(w.name)+'</bdi> · '+safe(w.kind)+
    (w.owned&&w.kind!=='Personal'&&Number.isInteger(w.member_count)?' · Other members '+w.member_count+' · Pending invitations '+w.invitations:'');
  const eventHistory=r=>r.events?.length?'<details><summary>Activity history</summary><ol>'+
    r.events.map(e=>'<li>'+safe(e.action)+' · '+safe(stamp(e.at))+'</li>').join('')+'</ol></details>':'';
  const back=()=>command('back','Back to requests');
  const retention='<p>Shared payments and proof can remain available to authorised members. Restricted financial, audit and support records may be retained. Backups may contain earlier data.</p>';
  let current=null;
  function active(s) {
    return s&&current===s&&s.host.isConnected&&dlg.open&&s.id===session?.user?.id&&s.profile===session.workspaceProfile&&
      (!s.source||s.source.scope===data&&s.source.visit===workspaceVisit&&data?.userId===s.id&&
        data.w?.id===s.source.key&&data.w.kind===s.source.kind)&&
      (!s.staff||s.role===adminData?.role&&s.id===adminData.userId);
  }
  function paint(s,html,msg='') {
    if(!active(s))return;
    s.host.innerHTML='<p role="status" tabindex="-1" class="closure-status">'+safe(msg)+'</p>'+html+
      '<p role="alert" class="error" hidden></p>';
    dlg.scrollTop=0;
    const focus=s.host.querySelector(msg?'[role=status]':'h3,button');
    focus?.focus({preventScroll:true});
  }
  function requestCard(r,staff) {
    const actions=[];
    if(!staff) {
      if(r.can_confirm)actions.push(command('code','Enter email code',r.id,'dark'));
      if(r.incoming&&r.status==='Awaiting acceptance')actions.push(command('accept','Review offer',r.id),command('decline','Decline',r.id));
      if(r.can_cancel)actions.push(command('cancel','Cancel request',r.id));
    }
    const label=({account:'Account deletion',workspace:'Workspace deletion',transfer:'Ownership transfer',
      accept:'Ownership acceptance',leave:'Leaving a workspace'})[r.kind]||'Account request';
    const reference=staff?' · '+safe(r.user_code)+' · '+safe(r.id):'';
    return '<article><span class="closure-state">'+safe(r.status)+'</span><h4>'+label+'</h4>'+
      (r.workspace_name?'<p>'+safe(r.workspace_name)+'</p>':'')+
      '<small>Requested '+safe(stamp(r.created_at))+reference+'</small>'+
      (r.due_at?'<p>'+(r.status==='Scheduled'?'Scheduled for ':'Due date ')+safe(stamp(r.due_at))+'</p>':'')+
      (r.detail?'<p>'+safe(r.detail)+'</p>':'')+row(actions.join(''))+eventHistory(r)+'</article>';
  }
  function staffView(s) {
    const results=s.filter?s.requests.filter(r=>r.status===s.filter):s.requests;
    const choices=['Pending verification','Awaiting acceptance','Scheduled','Processing','Needs confirmation','Cancelled','Completed','Expired'];
    const statuses=[...new Set([...choices,...s.requests.map(r=>r.status)])];
    const menu='<label>Request status<select data-closure-filter><option value="">All statuses</option>'+
      statuses.map(name=>'<option '+(name===s.filter?'selected':'')+'>'+safe(name)+'</option>').join('')+'</select></label>';
    paint(s,'<h3 tabindex="-1">Deletion centre</h3><p>Read-only review. Customers confirm their own changes. Earlier support reviews remain in Enquiries.</p>'+
      menu+row(command('refresh','Refresh'))+'<p>'+results.length+' matching requests</p>'+results.map(r=>requestCard(r,true)).join(''));
  }
  function workspaceCard(w) {
    const blockers=w.owned?w.blockers:w.leave_blockers;
    const controls=w.owned?(w.members?.length?command('transfer','Transfer ownership',w.id):'')+
      (blockers?.length?'':command('workspace','Delete workspace',w.id,'closure-risk')):
      (blockers?.length?'':command('leave','Leave workspace',w.id));
    return '<article><small>'+(w.owned?'You own':'You belong to')+'</small><h4>'+itemName(w)+'</h4>'+
      block(blockers)+row(controls)+'</article>';
  }
  function privateCopy(s) {
    s.intent=null;
    paint(s,'<h3 tabindex="-1">Save a private copy</h3><p>The JSON file includes account details and authorised financial history.'+
      (s.profile?' This includes all workspaces on this sign-in across both Personal &amp; Family and Business.':'')+' It excludes attached files. Save it somewhere private and only share with people you trust.</p>'+
      row(command('export',typeof mobileTransport==='undefined'?'Download JSON':'Save or share JSON','','dark')+back()));
  }
  function membership(s) {
    const {key,kind}=s.source;
    const w=s.snapshot.workspaces.find(w=>w.id===key&&w.kind===kind);
    if(!w?.signature||w.owned!==(data.w.owner_id===s.id)||!Array.isArray(w.owned?w.members:w.leave_blockers))
      return paint(s,row(back()),'Workspace access changed. Refresh this workspace before continuing.');
    const action=w.owned?'transfer':'leave';
    // Owner blockers in this snapshot concern deletion. Transfer eligibility comes from
    // the server's current candidate list and is checked again with the password proof.
    const issues=w.owned?(w.members.length?[]:['No eligible member can take ownership right now.']):
      [...w.leave_blockers];
    const pending=s.snapshot.requests.some(r=>(r.workspace_id===key||r.kind==='account')&&
      (['Scheduled','Processing','Awaiting acceptance'].includes(r.status)||r.kind===action&&r.status==='Pending verification'));
    if(pending)issues.push('Check the open request in Your requests before starting another.');
    s.source.allowed=issues.length?null:action;
    paint(s,'<h3 tabindex="-1">Workspace membership</h3><p>'+itemName(w)+'</p><p>'+
      (w.owned?'You own this workspace. Transfer ownership before leaving.':
        'Leaving ends access to this workspace. You keep your account and your other workspaces.')+
      '</p>'+block(issues)+row((issues.length?'':command(action,labels[action],key))+back()));
  }
  function home(s,message) {
    s.intent=null;s.source=null;
    const {account,workspaces,requests,notices}=s.snapshot;
    const shared=workspaces.filter(w=>w.kind!=='Personal');
    const company=(s.profile||session?.accountType)==='business';
    const open=requests.filter(r=>!['Completed','Cancelled','Expired'].includes(r.status));
    const past=requests.filter(r=>!open.includes(r));
    const inbox=(notices||[]).map(n=>'<li>'+safe(n.message)+' <small>'+safe(stamp(n.at))+'</small></li>').join('');
    paint(s,'<h3 tabindex="-1">Your requests</h3>'+
      row(command('refresh','Refresh status')+command('download','Download my data'))+
      (open.length?open.map(r=>requestCard(r,false)).join(''):'<p>No open requests.</p>')+
      (past.length?'<details><summary>Previous requests ('+past.length+')</summary>'+past.map(r=>requestCard(r,false)).join('')+'</details>':'')+
      (inbox?'<details><summary>Updates ('+notices.length+')</summary><ul>'+inbox+'</ul></details>':'')+
      (shared.length?'<h3>'+(company?'Business workspaces':s.profile?'Family workspaces':'Family and Business')+'</h3><p>Manage a single workspace here. You keep your account and your other workspaces.</p>'+
        shared.map(workspaceCard).join(''):'')+
      '<h3>Delete my account</h3><p>'+(s.profile?
        'Deleting this sign-in removes both Personal &amp; Family and Business access. All workspaces you own will close.':company?'This closes your Business sign-in and any companies you still own. Your separate Personal account stays active.':
        'This includes your Personal workspace and any Family or Business workspaces you still own.')+' You can cancel during the 15-day waiting period.</p>'+
      block(account.blockers)+(account.blockers?.length?'':row(command('account','Review account deletion','','closure-risk'))),message);
  }
  async function load(s,message) {
    if(!active(s))return;
    s.intent=null;
    paint(s,'','Checking requests…');
    try {
      const result=await rpc(s.staff?'closure_admin':'closure_centre',{});
      if(!active(s))return;
      if(s.staff) {
        s.requests=result;
        staffView(s);
      } else {
        if(!result?.account||!Array.isArray(result.workspaces)||!Array.isArray(result.requests))throw Error('Refresh to check your account.');
        // A single-workspace action is scoped to this view. Account deletion
        // and export still cover the entire sign-in, including the other view.
        s.snapshot=result;
        if(s.profile) {
          const workspaces=result.workspaces.filter(w=>s.profile==='business'?w.kind==='Business':['Family','Personal'].includes(w.kind));
          const requests=result.requests.filter(r=>r.kind==='account'||workspaces.some(w=>w.id===r.workspace_id));
          s.snapshot={...result,workspaces,requests,allAffected:result.workspaces};
        }
        if(s.source?.action==='data')privateCopy(s);
        else if(s.source?.action==='membership')membership(s);
        else home(s,message);
      }
    } catch(error) {
      if(!active(s))return;
      s.snapshot=null;s.requests=null;
      paint(s,row(command('refresh','Retry')),error.message||'Could not check requests.');
    }
  }
  async function open(staff=false,action='',key='') {
    const id=session?.user?.id;
    if(!id||dlg.open)return;
    if(staff&&(!['Support','Super Admin'].includes(adminData?.role)||adminData.userId!==id))return;
    let source=null;
    if(action) {
      if(staff||!data?.w?.id||data.userId!==id)return;
      if(action==='membership'&&(!['Family','Business'].includes(data.w.kind)||key!==data.w.id))return;
      source={action,scope:data,visit:workspaceVisit,key:data.w.id,kind:data.w.kind};
    }
    if(!staff&&typeof setWorkspaceDrawer==='function')setWorkspaceDrawer(false);
    modal(staff?'Account requests':'Account and workspaces','<section class="closure-view"></section>');
    const s=current={host:dlg.querySelector('.closure-view'),id,staff,source,profile:session.workspaceProfile,role:staff?adminData.role:null,filter:''};
    const cleanup=()=>{
      // A previous dialog may deliver its queued close after this one opens.
      if(current===s&&dlg.open&&s.host.isConnected)return;
      dlg.removeEventListener('close',cleanup);
      if(current!==s)return;
      current=null;
      s.host.replaceChildren();
    };
    dlg.addEventListener('close',cleanup);
    await load(s);
  }
  function review(s,action,key) {
    const {account,workspaces,requests}=s.snapshot;
    const offer=action==='accept'&&requests.find(r=>r.id===key&&r.incoming&&r.status==='Awaiting acceptance');
    const w=action==='account'?null:workspaces.find(w=>w.id===(offer?offer.workspace_id:key));
    const target=w||account;
    if(!target.signature||action!=='account'&&!w||action==='accept'&&!offer||
       action==='account'&&account.blockers?.length||action==='workspace'&&(!w.owned||w.kind==='Personal'||w.blockers?.length)||
       action==='transfer'&&(!w.owned||!w.members?.length)||action==='leave'&&(w.owned||w.leave_blockers?.length))
      throw Error('Refresh the list to review your current access.');
    s.intent={p_action:action,p_signature:target.signature,...(w?{p_workspace:w.id}:{}),...(offer?{p_id:offer.id}:{})};
    const closing=['account','workspace'].includes(action);
    const impact={
      account:s.profile?
        'You will lose both Personal &amp; Family and Business access. Every workspace you own will close for all members. You will leave all other workspaces.':
        session?.accountType==='business'?
        'Your Business sign-in will be removed. Every company you own will close for all members. You will leave any company you joined.':
        'Your sign-in and Personal workspace will be removed. Every workspace you own will close for all members. You will leave all other workspaces.',
      workspace:'This workspace will close for everyone. Your other workspaces and your sign-in stay active.',
      leave:'You will lose access as soon as you verify the code. Other members will keep their shared history.',
      transfer:'The selected member has seven days to accept. You remain the owner until they confirm. You then become a member and can leave separately. Ownership includes control of workspace finances, settings and membership.',
      accept:'You will become the owner as soon as you verify the code. You will take responsibility for the workspace, its members and billing.'
    }[action];
    const people=action==='transfer'?'<label>New owner<select name="target" required><option value="">Choose a member</option>'+
      w.members.map(m=>'<option value="'+safe(m.id)+'">'+safe(m.name)+' · '+safe(String(m.id).slice(-8))+'</option>').join('')+'</select></label>':'';
    const scope=w?'<p><strong>'+itemName(w)+'</strong></p>':'<ul>'+(s.snapshot.allAffected||workspaces).map(item=>'<li>'+itemName(item)+(item.owned?' · closes':' · you leave')+'</li>').join('')+'</ul>';
    paint(s,'<h3 tabindex="-1">'+labels[action]+'</h3>'+scope+
      '<p>'+impact+'</p>'+(closing?'<p>Deletion is permanent after 15 days. Cancel before the scheduled time. Affected members will be notified.</p>':'')+
      (closing||action==='leave'?retention+row(command('download','Download my data')):'')+
      form('closure-proof',people+'<label class="closure-agree"><input type="checkbox" name="reviewed" required> I have reviewed who is affected and want to proceed.</label>'+
        field('Current password','password','password','autocomplete="current-password"'),'Send verification code')+row(back()));
  }
  function verify(s,r) {
    s.intent={p_id:r.id,p_action:'confirm'};
    const action=labels[r.kind]||'Confirm request';
    paint(s,'<h3 tabindex="-1">'+action+'</h3>'+(r.workspace_name?'<p>'+safe(r.workspace_name)+'</p>':'')+
      '<p>Check your email. Enter the eight-digit code within 15 minutes. Never share this code.</p>'+
      form('closure-code',field('Email code','code','text','inputmode="numeric" pattern="[0-9]{8}" maxlength="8" autocomplete="one-time-code"'),
        ['account','workspace'].includes(r.kind)?'Schedule deletion in 15 days':action)+row(command('refresh','Back to requests')));
  }
  async function result(s,response,action) {
    if(!active(s))return;
    if(response?.status==='Invalid code')throw Error('That code was not accepted. Check your email and try again.');
    if(response?.status==='Pending verification'&&response.id&&labels[action]) {
      const w=s.snapshot.workspaces.find(w=>w.id===s.intent.p_workspace);
      verify(s,{id:response.id,kind:action,workspace_name:w?.name});
      return;
    }
    s.source=null;
    const message={
      Scheduled:'Deletion scheduled. You can cancel before the scheduled time.',
      Completed:'Change completed. Your workspace access has been updated.',
      Cancelled:'Request cancelled.',
      'Awaiting acceptance':'Offer sent. The new owner has seven days to accept.',
      'Needs confirmation':'Workspace access changed. Review the updated information.',
      Expired:'This request has expired. Review your choices before starting again.'
    }[response?.status]||'Review the latest status below.';
    if(response?.status==='Completed'&&typeof workspace==='function') {
      // Never keep a departed member's old workspace snapshot on screen.
      if(typeof data!=='undefined')data=null;
      if(typeof root!=='undefined')root.replaceChildren();
      history.replaceState(null,'',location.pathname);
      await workspace();
    }
    await load(s,message);
  }
  async function submit(type,v,f) {
    const s=current;
    if(!active(s)||s.staff||s.busy||!s.intent||!s.host.contains(f))throw Error('Reopen this request.');
    const body={...s.intent};
    const isCode=type==='closure-code';
    if(isCode!==(body.p_action==='confirm'))throw Error('Review the request again.');
    s.busy=true;
    const lock=dlg.querySelector('[data-close]');
    const wait=e=>e.preventDefault();
    lock.disabled=true;
    dlg.addEventListener('cancel',wait);
    let proof;
    try {
      let response;
      if(isCode) {
        f.elements.code.value='';
        if(!/^\d{8}$/.test(v.code))throw Error('Enter the eight-digit code from your email.');
        response=await rpc('closure_command',{...body,p_code:v.code});
      } else {
        const email=session.user.email;
        f.elements.password.value='';
        if(v.reviewed!=='on'||!email||!v.password)throw Error('Review the impact and enter your current password.');
        if(body.p_action==='transfer') {
          if(!s.snapshot.workspaces.find(w=>w.id===body.p_workspace)?.members?.some(m=>m.id===v.target))
            throw Error('Choose a current member.');
          body.p_target=v.target;
        }
        proof=await api('/auth/v1/token?grant_type=password',{method:'POST',token:null,body:{email,password:v.password}},false);
        if(!active(s)||!s.host.contains(f)||!proof?.access_token||proof.user?.id!==s.id)
          throw Error('The signed-in account changed. Review the request again.');
        response=await api(q('rpc/closure_command'),{method:'POST',token:proof.access_token,body},false);
      }
      await result(s,response,body.p_action);
    } finally {
      if(proof?.access_token)await api('/auth/v1/logout?scope=local',{method:'POST',token:proof.access_token},false).catch(()=>{});
      s.busy=false;lock.disabled=false;
      dlg.removeEventListener('cancel',wait);
    }
  }
  pageForms.set('closure-proof',submit);
  pageForms.set('closure-code',submit);
  async function download(s) {
    const payload=await rpc('closure_export',{});
    if(!active(s)||!payload)throw Error('Refresh your account before downloading.');
    const json=JSON.stringify(payload,null,2);
    if(typeof mobileTransport!=='undefined')await mobileTransport.shareAccountData(json,()=>active(s));
    else {
      const url=URL.createObjectURL(new Blob([json],{type:'application/json'}));
      const a=document.createElement('a');a.href=url;a.download='Mushavo-Budget-data.json';
      try { a.click(); } finally { setTimeout(()=>URL.revokeObjectURL(url),30000); }
    }
  }
  document.addEventListener('change',event=>{
    const s=current;
    if(active(s)&&s.staff&&s.requests&&event.target.matches?.('[data-closure-filter]')&&s.host.contains(event.target)) {
      s.filter=event.target.value;staffView(s);
    }
  });
  document.addEventListener('click',async event=>{
    const button=event.target.closest?.('button[data-closure]');
    if(!button||button.disabled||button.isConnected===false)return;
    const {closure:action,key}=button.dataset;
    if(action==='open'||action==='admin')return open(action==='admin');
    if(action==='data'||action==='membership')return open(false,action,key);
    const s=current;
    if(!active(s)||s.busy||!s.host.contains(button))return;
    s.busy=true;
    let finish;
    try {
      if(action==='refresh'){
        if(s.snapshot)s.source=null;
        return await load(s);
      }
      if(s.staff||!s.snapshot)return;
      const request=s.snapshot.requests.find(r=>r.id===key);
      if(action==='back')home(s);
      else if(action==='download')privateCopy(s);
      else if(action==='export') {
        await download(s);
        if(active(s))s.host.querySelector('[role=status]').textContent='Export prepared. Check your selected destination.';
      } else if(action==='code'&&request?.can_confirm)verify(s,request);
      else if(Object.hasOwn(labels,action)&&(!s.source||s.source.key===key&&s.source.allowed===action))review(s,action,key);
      else if((action==='cancel'&&request?.can_cancel)||(action==='decline'&&request?.incoming)) {
        paint(s,'<h3 tabindex="-1">'+(action==='decline'?'Decline transfer?':'Cancel this request?')+'</h3>'+requestCard({...request,can_confirm:false,can_cancel:false,incoming:false},false)+
          row(command('finish-'+action,action==='decline'?'Decline offer':'Yes, cancel request',key)+back()));
      } else if((action==='finish-cancel'&&request?.can_cancel)||(action==='finish-decline'&&request?.incoming)) {
        finish=globalThis.unsavedWork?.begin();
        const response=await rpc('closure_command',{p_action:action.slice(7),p_id:key});
        await result(s,response,action.slice(7));
      }
    } catch(error) {
      if(active(s)) {
        const alert=s.host.querySelector('.error:last-child');
        alert.textContent=error.message||'Refresh the list and try again.';alert.hidden=false;
      }
    } finally {
      finish?.();s.busy=false;
    }
  });
  return Object.freeze({open});
})();

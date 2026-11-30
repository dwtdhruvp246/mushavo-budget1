
'use strict';
const financialColumns = {accounts:'opening',bills:'amount',payments:'amount',movements:'amount',budgets:'amount',requests:'amount',prices:'amount',invoices:'amount'};
async function read(table, query='', embed='', allPages=false) {
  const column = financialColumns[table];
  const exact = column ? ',decimal_value:'+column+'::text' : '';
  const path=q(table+'?select=*'+exact+embed+query);
  let rows;
  if(allPages) {
    // Stable ordering and the exact total also handle installations with a lower PostgREST page cap.
    const ordered=path+',id&limit=500';
    const first=await api(ordered,{headers:{Prefer:'count=exact'},withTotal:true});
    rows=first.rows;
    const ids=new Set(rows.map(row=>row.id));
    while(rows.length<first.total) {
      const next=await api(ordered+'&offset='+rows.length);
      if(!next.length || rows.length+next.length>first.total || next.some(row=>ids.has(row.id))) {
        throw Error('The records changed during loading. Please retry.');
      }
      for(const row of next)ids.add(row.id);
      rows.push(...next);
    }
  } else rows=await api(path);
  if (column) for (const row of rows) {
    if (typeof row.decimal_value === 'string') row[column] = row.decimal_value;
    delete row.decimal_value;
  }
  return rows;
}
const rpc=(name,args)=>post(q('rpc/'+name),args);
const line=(title,detail,action='')=>`<div class="entry between"><div><b>${safe(title)}</b><div class="muted">${safe(detail)}</div></div>${action}</div>`;
const action=(label,attr,id='')=>`<button data-${attr}="${safe(id)}">${label}</button>`;
const heading=(title,action='')=>`<div class="between"><h2>${title}</h2>${action}</div>`;
const box=content=>`<div class="panel section">${content}</div>`;
const hidden=(name,value)=>`<input type="hidden" name="${name}" value="${safe(value)}">`;
const payerSelect=()=>data.w.kind==='Family'?choice('Paid by','payer',[...data.roster].sort((a,b)=>Number(b.id===session.user.id)-Number(a.id===session.user.id)).map(m=>[m.id,m.name])):'';
const selectedTab=()=>new URLSearchParams(location.search).get('tab');
function workspaceSections(){if(data.w.kind==='Business')return ['Dashboard','Payments','Requests & Approvals','Budgets','Reports','Team','Settings','Subscription','Support'];return sections.filter(n=>data.w.kind==='Personal'||n!=='Cashbook')}
async function extraData(w){const scoped='&workspace_id=eq.'+w.id;let [invites,invoices,prices,staff,requests,budgets,role]=await Promise.all([read('invites'),read('invoices','&user_id=eq.'+session.user.id),read('prices'),read('staff'),w.kind==='Business'?read('requests',scoped):[],w.kind==='Business'?read('budgets',scoped):[],rpc('member_role',{w:w.id})]);const accounts=w.kind==='Personal'?await read('accounts',scoped+'&order=name', '', true):[];const roster=w.kind==='Personal'?[]:await rpc('roster',{p_workspace:w.id});return {invites,invoices,prices,staff,requests,budgets,role,accounts,roster}}
function extraBody(t,body){let d=data;
if(t==='Settings'&&d.staff.length)body+=box(btn('Open platform console','/admin'));
if(t==='Settings'&&d.w.kind==='Business')body+=box('Powered by Mushavo Budget');
if(t==='Subscription'){
  const selectedPriceId=new URLSearchParams(location.search).get('price');
  const eligiblePrices=d.prices.filter(price=>price.plan!=='Business');
  const selectedPrice=eligiblePrices.find(price=>price.id===selectedPriceId);
  if(selectedPrice)eligiblePrices.sort((a,b)=>Number(b.id===selectedPriceId)-Number(a.id===selectedPriceId));
  body=box(heading('Workspace subscription')+`<p>${safe(d.w.plan)} · ${safe(d.w.paid_through?.slice(0,10)||'Free access')}</p>`+eligiblePrices.map(p=>line(p.plan,(p===selectedPrice?'Your selected plan · ':'')+p.cycle+' · '+money(p.amount,p.currency),action('Create invoice','quote',p.id))).join('')+(!d.prices.length?'<p>Paid pricing is available by enquiry.</p>'+btn('Contact sales','/contact?topic=Sales'):''))
+box(heading('Invoices and receipts')+(d.invoices.map(i=>line(i.plan+' · '+money(i.amount,i.currency),i.status+(i.receipt?' · Receipt '+i.receipt:''),i.status==='Awaiting payment'?action('Submit payment reference','invoice',i.id):'')).join('')||'No invoices yet.'))}
if(t==='Family & Members'||t==='Team'){const pending=d.invites.filter(i=>i.status==='Pending'&&i.email.toLowerCase()===session.user.email.toLowerCase());body=box(heading('Workspace invitations')+(pending.map(i=>line(i.role,'Invitation for '+i.email,action('Accept invitation','accept',i.id)+action('Decline','decline-invite',i.id))).join('')||'You have no pending invitations.'));if(d.w.kind!=='Personal'&&d.role==='Owner')body+=box(heading('Invite a member')+form('invite',field('Registered email','email','email')+select('Role','role',d.w.kind==='Business'?['Member','Viewer','Reviewer']:['Member']),'Send workspace invitation')+d.invites.filter(i=>i.workspace_id===d.w.id).map(i=>line(i.email,i.role+' · '+i.status,i.status==='Pending'?action('Cancel','cancel-invite',i.id):'')).join(''));else if(d.w.kind==='Personal')body+=box('<h2>Family plans</h2><p>Family plans include a shared workspace and invitations.</p>'+btn('View plans','/pricing'))}
if(t==='Requests & Approvals'){body=box(heading('Company requests',d.role!=='Viewer'?action('New request','request'):'')+(d.requests.map(r=>line(r.title,money(r.amount,r.currency)+' · '+r.status,(r.status==='Pending'&&r.creator!==session.user.id&&['Owner','Reviewer'].includes(d.role))?action('Approve','approve-request',r.id)+action('Decline','decline-request',r.id):'')).join('')||'No requests yet.'))}
if (t === 'Budgets') {
  const budgets = d.budgets.map(budget => {
    const budgetMonth = budget.month.slice(0, 7);
    const { paid, remaining } = monthlyTotals(monthOccurrences(budgetMonth, budget.currency),budget.currency);
    const available = decimalAmount(minorUnits(budget.amount,budget.currency) - minorUnits(paid,budget.currency) - minorUnits(remaining,budget.currency),budget.currency);
    return line(budgetMonth + ' · ' + money(budget.amount, budget.currency),
      'Paid ' + money(paid, budget.currency) + ' · Committed ' + money(remaining, budget.currency) + ' · Available ' + money(available, budget.currency));
  });
  body = box(heading('Monthly budgets', d.role === 'Owner' ? action('Add budget', 'budget') : '') + (budgets.join('') || 'No budgets set.'));
}
if(t==='Support'&&d.tickets.length)body+=box(heading('Ticket conversations')+d.tickets.map(x=>line(x.subject,x.status,action('Open thread','thread',x.id))).join(''));
if(t==='Dashboard'){let prev=[];for(let b of d.bills.filter(b=>b.currency===currency&&!b.paused)){let iter=b.due_date.slice(0,7);while(iter<month){for(let date of monthDates(b,iter)){let o=occurrence(b,date);if(o.status!=='Paid')prev.push(o)}let next=new Date(iter+'-01T12:00:00Z');next.setUTCMonth(next.getUTCMonth()+1);iter=next.toISOString().slice(0,7)}}if(prev.length)body+=box('<details><summary>Previous unpaid · '+prev.length+'</summary>'+prev.map(billrow).join('')+'</details>')}
if(t==='Cashbook')body=cashbook();if(t==='Reports')body+=box(action('Print / Save PDF','print'));if((t==='Team'||t==='Family & Members')&&d.w.kind!=='Personal')body+=box(heading('Members')+d.roster.map(m=>line(m.name,m.role)).join(''));return body}
function proofButton(p){return p.proof_path?action('View proof','proof',p.id):p.recorder===session.user.id?action('Attach proof','attach',p.id):''}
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
invoice:()=>rpc('submit_invoice',{p_id:v.id,p_ref:v.reference}),
grant:()=>rpc('staff_grant',{p_email:v.email,p_kind:v.kind,p_name:v.name,p_until:v.until,p_seats:v.seats}),
price:()=>post(q('prices'),v),
reply:async()=>{await post(q('ticket_messages'),{ticket_id:v.id,body:v.body});if(v.status)await api(q('tickets?id=eq.'+v.id),{method:'PATCH',body:{status:v.status}})},
proof:async()=>{let file=f.elements.file.files[0];if(!file||file.size>10485760||!['image/jpeg','image/png','image/webp','application/pdf'].includes(file.type))throw Error('Choose a JPG, PNG, WebP or PDF up to 10 MiB.');let path=v.id+'/'+crypto.randomUUID();let response=await fetch(backendUrl('/storage/v1/object/payment-proofs/'+path),{method:'POST',headers:{apikey:config.key,Authorization:'Bearer '+session.access_token,'Content-Type':file.type},body:file});if(!response.ok)throw Error('Upload failed. Please retry.');await rpc('attach_proof',{p_id:v.id,p_path:path})}};
if(!jobs[type])return false;await jobs[type]();if(dlg.open)dlg.close();await (loc()==='/admin'?adminPage():workspace());notify('Saved successfully.');return true}
document.addEventListener('change',e=>{if(e.target.hasAttribute('data-space')){localStorage.setItem('mb.workspace.'+session.user.id,e.target.value);location.assign('/workspace')}});
document.addEventListener('click',async e=>{let b=e.target.closest('button');if(!b)return;let a=b.dataset;
try{if('purchase'in a)modal('Record a payment already made',form('purchase',hidden('key',crypto.randomUUID())+field('Purchase name','name','text','maxlength="160"')+currencyPicker('Purchase currency','currency',data.w.currency,myBudgetingCurrencies())+amountInput('Amount paid','amount',data.w.currency)+select('Category','category',['Groceries','Transport','Entertainment',...cats])+field('Paid date','date','date',`value="${today()}" max="${today()}"`)+select('Method','method',['Cash','EFT','Card','Bank deposit','Other'])+payerSelect()+'<label>Reference (optional)<input name="reference" maxlength="160"></label><label>Notes (optional)<textarea name="notes" maxlength="1000"></textarea></label>','Save purchase'));
if('budget'in a)modal('Add a monthly budget',form('budget',field('Month','month','month',`value="${month}"`)+currencyPicker('Budget currency','currency',data.w.currency,myBudgetingCurrencies())+amountInput('Planned amount','amount',data.w.currency),'Save budget'));
if('request'in a)modal('New company request',form('request',field('Description','title')+currencyPicker('Request currency','currency',data.w.currency,myBudgetingCurrencies())+amountInput('Amount','amount',data.w.currency),'Submit request'));
if('invoice'in a)modal('Submit a subscription payment',form('invoice',hidden('id',a.invoice)+field('External payment reference','reference','text','minlength="2"'),'Submit for review'));
if('grant'in a)modal('Grant a workspace plan',form('grant',field('Verified owner email','email','email')+select('Workspace type','kind',names)+field('Workspace name','name')+field('Paid through','until','date')+field('Total places','seats','number','min="1" max="100" value="5"'),'Grant plan'));
if('price'in a)modal('Publish a plan price',form('price',select('Plan','plan',names)+select('Cycle','cycle',['Monthly','Annual'])+currencyPicker('Billing currency','currency','USD')+amountInput('Price','amount','USD'),'Publish price'));
if('attach'in a){dlg.close();modal('Attach proof',form('proof',hidden('id',a.attach)+field('Receipt (up to 10 MiB)','file','file','accept="image/jpeg,image/png,image/webp,application/pdf"'),'Upload proof'))}
if('proof'in a){let p=data.payments.find(p=>p.id===a.proof),v=await post('/storage/v1/object/sign/payment-proofs/'+p.proof_path,{expiresIn:60});let link=document.createElement('a');link.href=config.url+'/storage/v1'+v.signedURL;link.target='_blank';link.rel='noopener';link.click()}
if('thread'in a){let t=(loc()==='/admin'?adminData:data).tickets.find(x=>x.id===a.thread),msgs=await read('ticket_messages','&ticket_id=eq.'+t.id+'&order=created_at');modal(safe(t.subject),`<p>${safe(t.message)}</p>${msgs.map(m=>line(m.created_at.slice(0,10),m.body)).join('')}`+form('reply',hidden('id',t.id)+area('Reply','body')+(loc()==='/admin'?select('Status','status',['Open','Waiting for customer','Closed'],t.status):''),'Send reply'))}
let op='approveCustomer'in a?['approve_customer',{p_user_id:a.approveCustomer}]:'cancelInvite'in a||'declineInvite'in a?['manage_invite',{p_id:a.cancelInvite||a.declineInvite,p_status:a.cancelInvite?'Cancelled':'Declined'}]:'accept'in a?['accept_invite',{p_id:a.accept}]:'quote'in a?['quote',{p_price:a.quote,p_id:crypto.randomUUID()}]:'approveRequest'in a||'declineRequest'in a?['review_request',{p_id:a.approveRequest||a.declineRequest,p_approve:'approveRequest'in a}]:'approveInvoice'in a||'declineInvoice'in a?['review_invoice',{p_id:a.approveInvoice||a.declineInvoice,p_approve:'approveInvoice'in a}]:null;
if(op||'closeEnquiry'in a){b.disabled=true;if(op)await rpc(...op);else await api(q('enquiries?id=eq.'+a.closeEnquiry),{method:'PATCH',body:{status:'Closed'}});await (loc()==='/admin'?adminPage():workspace());notify('Saved successfully.')}
}catch(e){notify(e.message)}finally{b.disabled=false}});
start();

if('serviceWorker'in navigator)navigator.serviceWorker.register('/sw.js').catch(()=>{});

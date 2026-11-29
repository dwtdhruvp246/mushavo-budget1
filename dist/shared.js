
'use strict';
const financialColumns = {accounts:'opening',bills:'amount',payments:'amount',movements:'amount',budgets:'amount',requests:'amount',prices:'amount',invoices:'amount'};
async function read(table, query='', embed='') {
  const column = financialColumns[table];
  const exact = column ? ',decimal_value:'+column+'::text' : '';
  const rows = await api(q(table+'?select=*'+exact+embed+query));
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
async function extraData(w){const scoped='&workspace_id=eq.'+w.id;let [invites,invoices,prices,staff,requests,budgets,role]=await Promise.all([read('invites'),read('invoices','&user_id=eq.'+session.user.id),read('prices'),read('staff'),w.kind==='Business'?read('requests',scoped):[],w.kind==='Business'?read('budgets',scoped):[],rpc('member_role',{w:w.id})]);const accounts=w.kind==='Personal'?await read('accounts',scoped):[];const roster=w.kind==='Personal'?[]:await rpc('roster',{p_workspace:w.id});return {invites,invoices,prices,staff,requests,budgets,role,accounts,roster}}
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
const adminTabs=['Dashboard','Analytics','Workspaces','Users','Plans','Finance','Enquiries','Support','Settings'];
let adminData;

function staffHeader() {
  return `<a class="pub-skip" href="#staff-content">Skip to content</a>
    <header class="staff-header"><div class="wrap staff-header-inner">
      <span class="staff-identity"><img class="compact-logo" src="/assets/mushavo-m-budget.png" alt="Mushavo Budget"><strong>Platform Admin</strong></span>
      <button type="button" data-signout>Sign out</button>
    </div></header>`;
}

function staffLayout(role, allowed, tab, body) {
  const links = allowed.map(item =>
    `<a href="/admin?tab=${encodeURIComponent(item)}"${item === tab ? ' aria-current="page"' : ''}>${safe(item)}</a>`
  ).join('');
  return `${staffHeader()}<div class="wrap staff-layout">
    <aside class="staff-sidebar" aria-label="Platform administration">
      <div class="staff-sidebar-title">
        <h2>Navigation</h2>
        <button type="button" class="staff-menu-toggle" aria-expanded="false" aria-controls="staff-sections">Sections</button>
        <span class="staff-role">${safe(role)}</span>
      </div>
      <nav id="staff-sections" aria-label="Admin sections">${links}</nav>
    </aside>
    <main class="staff-content" id="staff-content" tabindex="-1"><h1>${safe(tab)}</h1>${body}</main>
  </div>`;
}

function staffNotice(error) {
  const content = error
    ? `<h1>Unable to open this section</h1><p role="alert">${safe(error.message)}</p><a class="btn" href="/admin">Open dashboard</a>`
    : '<p role="status">Loading staff console…</p>';
  return `${staffHeader()}<main class="staff-notice wrap" id="staff-content" tabindex="-1">${content}</main>`;
}

document.addEventListener('click', event => {
  const button = event.target.closest('.staff-menu-toggle');
  if (button) button.setAttribute('aria-expanded', String(button.getAttribute('aria-expanded') !== 'true'));
});



async function adminPage(){if(!session){location.replace('/app.html');return}root.innerHTML=staffNotice();try{const access=await checkAccess();if(!access.staff_role){location.replace('/workspace');return}let role=access.staff_role,allowed=adminTabs.filter(t=>t==='Dashboard'||role==='Super Admin'||(role==='Finance'&&t==='Finance')||(role==='Support'&&['Enquiries','Support'].includes(t)));let tab=selectedTab()||'Dashboard';if(!allowed.includes(tab))throw Error('This page requires additional staff access.');
let [enquiries,tickets,prices,invoices]=await Promise.all([allowed.includes('Enquiries')?read('enquiries','&order=created_at.desc'):[],allowed.includes('Support')?read('tickets','&order=created_at.desc'):[],read('prices'),allowed.includes('Finance')?read('invoices','&order=created_at.desc'):[]]);adminData={enquiries,tickets,prices,invoices};let body='';const directory=role==='Super Admin'&&['Analytics','Workspaces'].includes(tab)?await rpc('platform_directory',{}):[];
if(tab==='Analytics')body='<div class="grid">'+names.map(n=>summary(n+' workspaces',directory.filter(x=>x.kind===n).length)).join('')+'</div>';
if(tab==='Workspaces')body=box(heading('Workspace directory',action('Grant plan','grant'))+(directory.map(x=>line(x.workspace,x.kind+' · '+x.plan+' · '+x.email)).join('')||'No workspaces.'));
if (tab === 'Users') {
  const users = await rpc('customer_access_directory',{});
  const pending = users.filter(user => !user.approved);
  const approved = users.filter(user => user.approved);
  body = box(heading('Awaiting customer approval') + (pending.map(user => line(user.email,
    user.confirmed ? 'Email confirmed' : 'Email confirmation pending', action('Approve customer','approve-customer',user.user_id))).join('') || '<p>No accounts are waiting for approval.</p>'))
    + box(heading('Approved customers') + (approved.map(user => line(user.email,
      user.confirmed ? 'Email confirmed' : 'Email confirmation pending')).join('') || '<p>No approved customers yet.</p>'));
}
if(tab==='Settings')body=box(heading('Platform settings')+line('Staff access',role)+line('Version','1.0.0')+line('Published prices',prices.length));
if(tab==='Dashboard')body='<div class="grid">'+[['New enquiries',enquiries.filter(i=>i.status==='New').length],['Open tickets',tickets.filter(i=>i.status==='Open').length],['Invoices in review',invoices.filter(i=>i.status==='In review').length]].map(([l,v])=>summary(l,v)).join('')+'</div>';
if(tab==='Enquiries')body=box(enquiries.map(i=>line(i.name+' · '+i.topic,i.email+' · '+i.country+' · '+i.status+' · '+i.message,i.status!=='Closed'?action('Close enquiry','close-enquiry',i.id):'')).join('')||'No enquiries.');
if(tab==='Support')body=box(tickets.map(i=>line(i.subject,i.status,action('Open thread','thread',i.id))).join('')||'No tickets.');
if(tab==='Plans')body=box(heading('Published prices',action('Add price','price'))+(prices.map(i=>line(i.plan,i.cycle+' · '+money(i.amount,i.currency))).join('')||'No paid prices published.'));
if(tab==='Finance')body=box(invoices.map(i=>line(i.plan+' · '+money(i.amount,i.currency),i.status+' · '+(i.reference||i.id),i.status==='In review'?action('Approve','approve-invoice',i.id)+action('Decline','decline-invoice',i.id):'')).join('')||'No subscription invoices.');
root.innerHTML = staffLayout(role, allowed, tab, body);
} catch (error) {
  if (redirectSessionError(error)) return;
  root.innerHTML = staffNotice(error);
}}
async function handleExtra(type,v,f){const jobs={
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
try{if('purchase'in a)modal('Record a payment already made',form('purchase',hidden('key',crypto.randomUUID())+field('Purchase name','name','text','maxlength="160"')+currencyPicker('Purchase currency','currency',data.w.currency)+amountInput('Amount paid','amount',data.w.currency)+select('Category','category',['Groceries','Transport','Entertainment',...cats])+field('Paid date','date','date',`value="${today()}" max="${today()}"`)+select('Method','method',['Cash','EFT','Card','Bank deposit','Other'])+payerSelect()+'<label>Reference (optional)<input name="reference" maxlength="160"></label><label>Notes (optional)<textarea name="notes" maxlength="1000"></textarea></label>','Save purchase'));
if('budget'in a)modal('Add a monthly budget',form('budget',field('Month','month','month',`value="${month}"`)+currencyPicker('Budget currency','currency',data.w.currency)+amountInput('Planned amount','amount',data.w.currency),'Save budget'));
if('request'in a)modal('New company request',form('request',field('Description','title')+currencyPicker('Request currency','currency',data.w.currency)+amountInput('Amount','amount',data.w.currency),'Submit request'));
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

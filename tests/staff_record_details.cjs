'use strict';

const ids = {
  invoice:'26000000-0000-4000-a000-000000000020', legacy:'26000000-0000-4000-a000-000000000021',
  user:'26000000-0000-4000-a000-000000000003',workspace:'26000000-0000-4000-a000-000000000010'
};
const account={id:ids.user,name:'Eli Subscriber',email:'subscriber@example.invalid',profile_available:true};
const workspace={id:ids.workspace,name:'Riverside household',kind:'Family',plan:'Family',role:'Owner',
  joined_at:'2025-04-03T12:00:00Z'};
const summary={id:ids.invoice,plan:'Family',cycle:'Monthly',amount:'10.005',currency:'KWD',status:'Approved',
  reference:'Account payment 1648',payment_date:'2026-08-02',created_at:'2026-08-03T12:00:00Z',
  workspace_id:workspace.id,workspace_name:workspace.name,purchase_type:'renew'};
const historical={...summary,id:ids.legacy,payment_date:null,status:'In review',reference:'Older payment'};
const invoices=[summary,historical,...Array.from({length:19},(_,i)=>({...historical,
  id:'26000000-0000-4000-a000-'+String(100+i).padStart(12,'0'),reference:'Archive payment '+(i+1)}))];

function staffRecordLists(base) {
  return {...base,platform_directory:[{wid:workspace.id,workspace:workspace.name,kind:'Family',plan:'Family',email:account.email}],
    customer_access_directory:[{user_id:account.id,email:account.email,confirmed:true}],
    invoices:invoices.map(row=>({...row,account_email:account.email,payer_name:row===summary?'Taylor <Payer>':null}))};
}
function staffRecordReply(endpoint,params,role) {
  if(endpoint==='staff_directory_detail') {
    const empty={role,customer:false,record:null,invoices:[],invoice_total:0};
    if(role!=='Super Admin') return empty;
    const member={...account,role:'Owner',joined_at:workspace.joined_at};
    let record;
    if(params.p_kind==='workspace' && params.p_id===workspace.id)
      record={...workspace,owner_id:account.id,owner_email:account.email,owner_name:account.name,owner_profile_available:true,
        created_at:workspace.joined_at,member_count:1,members:[member],seats:5,currency:'USD',
        status:'Active',billing_currency:'KWD',billing_cycle:'Monthly',last_used_at:'2026-10-08T08:31:00Z'};
    if(params.p_kind==='user' && params.p_id===account.id)
      record={...account,confirmed:true,joined_at:workspace.joined_at,last_used_at:null,last_sign_in_at:null,
        workspace_count:1,workspaces:[workspace]};
    const offset=params.p_offset||0;
    return record?{...empty,record,invoices:invoices.slice(offset,offset+20),invoice_total:invoices.length}:empty;
  }
  const row=invoices.find(r=>r.id===params.p_id);
  return row?{...row,role,customer:false,account,payer_name:row===summary?'Taylor <Payer>':null,
    method:row===summary?'EFT':null,reviewer:row===summary?{id:'26000000-0000-4000-a000-000000000002',
      name:'Rhea Reviewer',email:'finance@example.invalid'}:null,reviewed_at:row===summary?'2026-08-04T12:00:00Z':null,
    source_workspace_id:workspace.id,source_workspace_name:workspace.name}:null;
}

// Serialized by the Chrome layout harness and run in its real, same-origin application frame.
async function checkStaffRecordDetails({frame,doc,q,go,until,expect,resize,fits},keys) {
  const detail=()=>q('[data-staff-detail]');
  const link=id=>q('main a[data-staff-record][href*="'+id+'"]');
  const contains=text=>detail()?.textContent.includes(text);
  async function clickRecord(id,marker) {
    const row=link(id);
    expect(row && row.href.includes('record='+id),'Missing a real detail URL for '+id);
    row.focus();
    expect(doc().activeElement===row,'Record link cannot receive keyboard focus');
    row.click();
    await until(()=>contains(marker) && doc().location.search.includes('record='+id),'Did not open detail for '+marker);
    expect(doc().activeElement===q('.staff-record-name'),'Record heading did not receive focus on navigation');
  }
  async function openList(tab) { await go('/admin?tab='+tab,tab); }
  document.cookie='staff_details_fixture=1; path=/';
  await openList('Workspaces');
  await clickRecord(keys.workspace,'Riverside household');
  expect(contains('subscriber@example.invalid') && contains('Last used') && contains('Account payment 1648'),
    'Workspace detail is missing account, activity or billing history');
  expect(fits(320),'Workspace record overflows at 320px');
  detail().querySelector('a[href*="payments=20"]').click();
  await until(()=>contains('Archive payment 19') && !contains('Account payment 1648'),'Next invoice history page did not replace its first page');
  detail().querySelector('nav[aria-label="Subscription invoice history"] a').click();
  await until(()=>contains('Account payment 1648') && !contains('Archive payment 19'),'Previous invoice history page did not restore its records');
  await clickRecord(keys.invoice,'Taylor <Payer>');
  expect(contains('subscriber@example.invalid') && contains('Rhea Reviewer') && contains('10.005') &&
    contains('Account payment 1648') && !detail().querySelector('payer'),
    'Invoice lost precision, escaped payer, account, reference or reviewer');
  const invoiceAddress=doc().location.pathname+doc().location.search;
  const original=doc();
  frame.contentWindow.history.back();
  await until(()=>contains('Riverside household') && doc().location.search.includes('record='+keys.workspace),
    'Back did not restore the workspace detail');
  expect(doc()===original,'Viewing details replaced the console document');
  await resize(1440);
  await openList('Users');
  await clickRecord(keys.user,'Eli Subscriber');
  expect(contains('Riverside household') && contains('Account payment 1648') && contains('Joined') &&
    contains('No usage recorded') && contains('No sign-in recorded') && fits(1440),
    'User profile is missing membership, dates, billing or unknown activity states');
  q('.staff-record-back').click();
  await until(()=>!detail() && link(keys.user) && !doc().location.search.includes('record='),
    'Back-to-list did not return to the user directory');

  document.cookie='staff_fixture_role=Finance; path=/';
  await openList('Finance');
  expect(q('main').textContent.includes('subscriber@example.invalid'),'Finance list is missing the submitting account');
  await clickRecord(keys.legacy,'Older payment');
  const payerField=[...detail().querySelectorAll('dt')].find(el=>el.textContent==='Payer name (reported)');
  expect(payerField?.nextElementSibling?.textContent==='Not recorded' && contains('subscriber@example.invalid'),
    'Legacy invoice did not explicitly identify the missing payer');
  q('[data-staff-start-payment-review]').click();
  const form=q('dialog[open] form[data-staff-payment-review]');
  expect(form?.dataset.staffPaymentReview===keys.legacy,'Finance review form lost the selected invoice');
  form.querySelector('[value="decline"]').click();
  expect(form.querySelector('[role="alert"]').textContent.includes('reason'),'Review did not validate a missing decline reason');
  q('dialog [data-close]').click();
  await go(invoiceAddress,'Finance');
  await until(()=>contains('Taylor <Payer>'),'Finance deep link did not reload the selected invoice');
  expect(!detail().querySelector('a[href*="tab=Users"],a[href*="tab=Workspaces"]'),
    'Finance was given links to the private admin directories');
  document.cookie='staff_fixture_role=Support; path=/';
  await go(invoiceAddress,'Finance');
  await until(()=>q('main [role="alert"]') && q('.staff-role')?.textContent==='Support','Restricted deep link lacked an access error');
  expect(!detail() && !q('main').textContent.includes('Taylor <Payer>'),'A Support account saw a Finance deep link');
  document.cookie='staff_details_fixture=; path=/; max-age=0';
  document.cookie='staff_fixture_role=SuperAdmin; path=/';
}
module.exports={ids,staffRecordLists,staffRecordReply,checkStaffRecordDetails};

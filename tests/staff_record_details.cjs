'use strict';

const {livePlans} = require('./public_pricing.cjs');

const ids = {
  familyPrice:'26000000-0000-4000-a000-000000000041', businessPrice:'26000000-0000-4000-a000-000000000042',
  retiredPrice:'26000000-0000-4000-a000-000000000043',
  invoice:'26000000-0000-4000-a000-000000000020', legacy:'26000000-0000-4000-a000-000000000021',
  activeUser:'26000000-0000-4000-a000-000000000004',
  user:'26000000-0000-4000-a000-000000000003',workspace:'26000000-0000-4000-a000-000000000010'
};
const account={id:ids.user,name:'Eli Subscriber',email:'subscriber@example.invalid',profile_available:true};
const activeUser={id:ids.activeUser,name:'Alex Member',email:'member@example.invalid',confirmed:true,
  joined_at:'2026-12-15T22:20:00Z',last_used_at:'2026-12-25T22:01:00Z',last_sign_in_at:'2026-12-25T21:59:00Z',
  activity:{days_7:3,days_30:6,since:'2026-12-16',today:'2026-12-26'},workspace_count:0,workspaces:[]};
const workspace={id:ids.workspace,name:'Riverside household',kind:'Family',plan:'Family',role:'Owner',
  joined_at:'2025-04-03T12:00:00Z'};
const summary={id:ids.invoice,plan:'Family',cycle:'Monthly',amount:'10.005',currency:'KWD',status:'Approved',
  reference:'Account payment 1648',payment_date:'2026-08-02',created_at:'2026-08-03T12:00:00Z',
  workspace_id:workspace.id,workspace_name:workspace.name,purchase_type:'renew'};
const historical={...summary,id:ids.legacy,payment_date:null,status:'In review',reference:'Older payment'};
const invoices=[summary,historical,...Array.from({length:19},(_,i)=>({...historical,
  id:'26000000-0000-4000-a000-'+String(100+i).padStart(12,'0'),reference:'Archive payment '+(i+1)}))];

const prices = [
  {id:ids.familyPrice,active:true,plan:'Family',cycle:'Monthly',currency:'KWD',amount:'12.345',
    included_seats:7,monthly_seat_price:'1.025',term_seat_price:null,payment_instructions:'Use the household payment reference.'},
  {id:ids.businessPrice,active:true,plan:'Business',cycle:'Annual',currency:'JPY',amount:'12000',
    included_seats:null,monthly_seat_price:null,term_seat_price:'999',payment_instructions:''},
  {id:ids.retiredPrice,active:false,plan:'Family',cycle:'Monthly',currency:'USD',amount:'99.00'}
];

function staffRecordLists(base) {
  return {...base,prices,platform_directory:[{wid:workspace.id,workspace:workspace.name,kind:'Family',plan:'Family',email:account.email}],
    customer_access_directory:[account,activeUser].map(u=>({user_id:u.id,email:u.email,confirmed:true})),
    invoices:invoices.map(row=>({...row,account_email:account.email,payer_name:row===summary?'Taylor <Payer>':null}))};
}
function staffRecordReply(endpoint,params,role) {
  if(endpoint==='staff_price_detail') {
    const record=role==='Super Admin' && prices.find(p=>p.id===params.p_id && p.active) || null;
    const plan=record && livePlans.find(c=>c.plan===record.plan);
    const catalog=plan && {...plan,available:true,title:plan.plan,description:plan.plan+' subscription'};
    return {role,customer:false,record,catalog};
  }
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
      record={...account,confirmed:true,joined_at:workspace.joined_at,last_used_at:null,last_sign_in_at:null,activity:null,
        workspace_count:1,workspaces:[workspace]};
    if(params.p_kind==='user' && params.p_id===activeUser.id) return {...empty,record:activeUser};
    const offset=params.p_offset||0;
    return record?{...empty,record,invoices:invoices.slice(offset,offset+20),invoice_total:invoices.length}:empty;
  }
  const row=invoices.find(r=>r.id===params.p_id);
  return row?{...row,role,customer:false,account,payer_name:row===summary?'Taylor <Payer>':null,
    method:row===summary?'EFT':null,payment_country:row===summary?'ZW':null,reviewer:row===summary?{id:'26000000-0000-4000-a000-000000000002',
      name:'Rhea Reviewer',email:'finance@example.invalid'}:null,reviewed_at:row===summary?'2026-08-04T12:00:00Z':null,
    source_workspace_id:workspace.id,source_workspace_name:workspace.name}:null;
}

// Serialized by the Chrome layout harness and run in its real, same-origin application frame.
async function checkStaffRecordDetails({frame,doc,q,go,until,expect,resize,fits,preview},keys) {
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
  expect(contains('subscriber@example.invalid') && contains('Last used by any member') &&
    contains('10:31 CAT') && contains('Account payment 1648'),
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
    contains('No usage recorded') && contains('No sign-in recorded') && contains('Available after privacy review') &&
    !contains('0 active days') && fits(1440),
    'User profile is missing membership, dates, billing or unknown activity states');
  q('.staff-record-back').click();
  await until(()=>!detail() && link(keys.user) && !doc().location.search.includes('record='),
    'Back-to-list did not return to the user directory');

  await resize(320);
  await clickRecord(keys.activeUser,'Alex Member');
  expect(contains('26 Dec 2026, 00:01 CAT') && contains('25 Dec 2026, 23:59 CAT') &&
    contains('Last 7 days') && contains('3 active days') && contains('Last 30 days') && contains('6 active days') &&
    contains('Partial history since') && contains('Android 1.3.34') && fits(320),
    'User activity needs distinct local times, active days and coverage that fit on a phone');
  await openList('Plans');
  expect(!link(keys.retiredPrice),'Inactive price appeared in the published list');
  await clickRecord(keys.familyPrice,'request instructions from the team');
  expect(!contains('Use the household payment reference.'),'An obsolete per-price direction was shown');
  expect(contains('12.345') && contains('1.025') && contains('Recurring payment schedules') &&
    contains('CSV export') && contains('Not included') && fits(320),'Published price facts or features missing on mobile');
  const feature = label => [...detail().querySelectorAll('.staff-plan-features li')].find(row=>row.textContent.includes(label));
  expect(feature('CSV export')?.dataset.included==='false' && feature('Member invitations')?.dataset.included==='true',
    'Family detail must show the live feature entitlements for this price');
  const priceAddress=doc().location.pathname+doc().location.search;
  const priceDocument=doc();
  detail().querySelector('[data-price]').click();
  expect(q('dialog[open] [name="amount"]')?.value==='12.345' &&
    q('dialog[open] [name="included_seats"]')?.value==='7','Detail opened the wrong price for editing');
  expect(!q('dialog [name="payment_instructions"]') && q('#dialog[open]').textContent.includes('Payment Methods'),
    'The old price editor must direct staff to Payment Methods');
  q('dialog [data-close]').click();
  frame.contentWindow.history.back();
  await until(()=>link(keys.familyPrice) && !detail(),'Back failed to restore the published price list');
  expect(doc()===priceDocument,'Published price navigation reloaded the document');
  await clickRecord(keys.businessPrice,'Approval controls');
  expect(contains('999') && feature('Approval controls')?.dataset.included==='true' && !contains('Use the household payment reference.'),'Business price reused Family details');
  await go(priceAddress,'Plans');
  await until(()=>contains('12.345') && contains('request instructions from the team'),'Direct price URL did not open its current detail');
  await go('/admin?tab=Plans&record='+keys.retiredPrice,'Plans');
  await until(()=>!q('#staff-content[aria-busy=true]') && /unavailable|no longer published/i.test(q('main').textContent),
    'Inactive price deep link did not show its unavailable state');
  expect(!q('main').textContent.includes('99.00'),'Inactive price details were shown');
  await resize(1440);
  document.cookie='staff_fixture_role=Finance; path=/';
  await go(priceAddress,'Plans');
  await until(()=>q('main [role="alert"]') && q('.staff-role')?.textContent==='Finance','Restricted price link lacked an access error');
  expect(!detail() && !q('main').textContent.includes('Use the household payment reference.'),'Restricted staff saw price details');
  await openList('Finance');
  expect(q('main').textContent.includes('subscriber@example.invalid'),'Finance list is missing the submitting account');
  await resize(320);
  const queue=q('[data-staff-requests]');
  expect(queue?.textContent.includes('fixture+request@example.invalid') && queue.textContent.includes('South Africa') &&
    queue.textContent.includes('Family') && queue.textContent.includes('Annual') && queue.textContent.includes('USD') && fits(320),
    'Payment request details are missing or overflow on a phone');
  const answer=q('[data-staff-answer-request="fixture-request"]');
  expect(answer && answer.textContent==='Mark answered','Missing manual instruction request action');
  await preview('staff-requests-desktop',1440,920);
  await preview('staff-requests-mobile',375,900);
  answer.click();
  await until(()=>!q('[data-staff-requests]') && link(keys.legacy) && !q('main[aria-busy]'),
    'Answered requests should disappear without losing subscription invoices');
  await resize(1440);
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
  expect(contains('Payment country') && contains('Zimbabwe'),'Finance did not show the recorded payment country');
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

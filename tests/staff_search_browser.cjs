'use strict';

// Fictional list pages served only by staff_layout.cjs. Match and count before
// slicing so a client that merely hides the first page's rows cannot pass.
function searchFixture(ids,forbidden) {
  const workspaces=[
    ...Array.from({length:50},(_,i)=>({wid:'office'+i,workspace:'Office '+i,kind:'Business',plan:'Business'})),
    {wid:'other',workspace:'Other household',kind:'Family',plan:'Family'},
    ...Array.from({length:50},(_,i)=>({wid:'river'+i,workspace:'River '+i,kind:'Family',plan:'Family'})),
    {wid:ids.workspace,workspace:'Riverside household',kind:'Family',plan:'Family',email:'subscriber@example.invalid'}
  ];
  const users=[
    {user_id:ids.user,email:'subscriber@example.invalid',confirmed:true},
    {user_id:'pending',email:'waiting@example.invalid',confirmed:false}
  ];
  const invoices=[
    {id:ids.legacy,plan:'Family',currency:'USD',amount:'25.00',status:'In review',reference:'Transfer 8114',
      workspace_name:'Mavambo household',payer_name:'Takunda Moyo',account_email:'tmoyo@example.invalid'},
    {id:ids.invoice,plan:'Family',currency:'KWD',amount:'10.005',status:'Approved',reference:'Account payment 1648',
      workspace_name:'Riverside household',payer_name:'Taylor <Payer>',account_email:'subscriber@example.invalid'},
    {id:'draft',plan:'Business',currency:'USD',amount:'100.00',status:'Awaiting payment',
      workspace_name:'Sunrise Architectural Design and Manufacturing Cooperative',account_email:'accounts@cooperative.example.invalid'},
    {id:'declined',plan:'Personal',currency:'ZAR',amount:'75.00',status:'Declined',
      reference:'BUDGET-'+('1234567890'.repeat(6)),account_email:'budget@example.invalid'}
  ];
  const requests=Array.from({length:51},(_,i)=>({id:'request'+i,email:'billing'+i+'@example.invalid',
    country:'ZW',plan:'Business',cycle:'Annual',currency:'USD',created_at:'2026-12-01T10:30:00Z'}));
  const enquiries=[
    {id:'contact',name:'Jo',topic:'Seat upgrade',email:'seats@example.invalid',country:'ZW',status:'Open',message:'Extra places'},
    {id:'closed',name:'Eli',topic:'Billing',email:'seats@example.invalid',country:'ZW',status:'Closed',message:'Received'}
  ];
  const tickets=[
    {id:'thread',subject:'Duplicate transfer',message:'Check the receipt please.',status:'Waiting for customer'},
    {id:'other-thread',subject:'Previous transfer',message:'Thanks for checking.',status:'Closed'}
  ];
  function page(request,role,authorization) {
    const {p_tab:tab,p_offset:offset,p_query:term='',p_filter:filter='',p_plan:plan=''}=request;
    const result={role,customer:false,total:0,rows:[]};
    const admin=role==='Super Admin',finance=admin || role==='Finance',support=admin || role==='Support';
    const list={Workspaces:admin && workspaces,Users:admin && users,Finance:finance && invoices,
      Enquiries:support && enquiries,Support:support && tickets}[tab];
    const searching=term || filter || plan;
    if(authorization!=='Bearer fixture-access' || (searching && (!list ||
      !['p_query','p_filter','p_plan'].every(name=>typeof request[name]==='string')))) {
      forbidden.push('Invalid staff search for '+tab);
      return result;
    }
    if(!list)return result;
    const match=row=>(!plan || row.plan===plan) &&
      Object.values(row).some(value=>String(value).toLowerCase().includes(term.toLowerCase()));
    const rows=list.filter(row=>match(row) && (!filter ||
      (row.kind || row.status || (row.confirmed?'Confirmed':'Pending'))===filter));
    result.rows=rows.slice(offset,offset+50);
    result.total=rows.length;
    if(tab==='Finance' && (!filter || filter==='Requests')) {
      const open=requests.filter(match);
      result.payment_requests=!offset || filter==='Requests'?open.slice(offset,offset+50):[];
      result.payment_request_count=open.length;
    }
    return result;
  }
  function answer(id) {
    const index=requests.findIndex(row=>row.id===id);
    if(index<0)return false;
    requests.splice(index,1);
    return true;
  }
  return {page,answer};
}

async function checkStaffSearch({frame,doc,q,go,until,expect,resize,fits,widths,preview},ids) {
  const form=()=>q('form[data-staff-search]');
  const field=name=>form()?.querySelector('[name="'+name+'"]');
  const all=selector=>[...doc().querySelectorAll('main '+selector)];
  const rows=()=>all('.entry');
  const shows=s=>rows().some(row=>row.textContent.includes(s));
  const choose=(name,value)=>{
    const input=field(name);
    input.value=value;
    expect(input.value===value,'Missing '+name+' filter option '+value);
    input.dispatchEvent(new frame.contentWindow.Event('change',{bubbles:true}));
  };
  const search=value=>{
    const input=field('query');
    input.value=value;
    input.dispatchEvent(new frame.contentWindow.Event('input',{bubbles:true}));
    expect(!frame.contentWindow.unsavedWork.hasPending(),'Search text should not register an unsaved financial draft');
    form().requestSubmit();
  };
  const clear=()=>q('[data-staff-clear]').click();
  const arrives=async(test,description)=>{
    await until(()=>form() && !q('#staff-content[aria-busy=true]') && test(),description);
    expect(fits(frame.contentWindow.innerWidth),'Search results overflow after '+description);
  };
  async function open(tab,role) {
    document.cookie='staff_fixture_role='+role+'; path=/';
    await resize(320);
    await go('/admin?tab='+tab,tab);
    expect(field('query') && field('filter') && form().querySelector('button[type=submit]') &&
      form().querySelector('[data-staff-clear]'),'Missing search controls for '+tab);
    expect(Boolean(field('plan'))===['Workspaces','Finance'].includes(tab),'Incorrect plan filters for '+tab);
    for(const el of form().querySelectorAll('input,select,button')) {
      const rect=el.getBoundingClientRect();
      expect(rect.width && rect.left>=0 && rect.right<=321 && (el.labels?.length || el.textContent.trim() ||
        el.getAttribute('aria-label') || el.getAttribute('aria-labelledby')),tab+' has an unnamed or clipped '+el.tagName);
    }
    expect(fits(320) && !field('query').value && !field('filter').value,'Initial search state incorrect for '+tab);
  }

  document.cookie='staff_search_fixture=1; path=/';
  await open('Workspaces','SuperAdmin');
  expect(rows().length===50 && !shows('Riverside household'),'Expected the target outside page one');
  choose('filter','Family');
  await arrives(()=>shows('Other household') && !shows('Office 0'),'workspace type filter');
  search('RiVeR');
  await arrives(()=>shows('River 0') && !shows('Other household') && q('.staff-pagination')?.textContent.includes('51'),
    'filtered workspace count and first page');
  q('[data-staff-offset="50"]').click();
  await arrives(()=>rows().length===1 && shows('Riverside household'),'filtered workspace page two');
  q('[data-staff-record]').click();
  await until(()=>q('[data-staff-detail]')?.textContent.includes('Riverside household'),'Wrong workspace opened after search');
  q('.staff-record-back').click();
  await arrives(()=>shows('Riverside household') && field('filter').value==='Family' &&
    field('query').value.toLowerCase()==='river','preserving search and offset on return');
  clear();
  await arrives(()=>shows('Office 0') && !field('filter').value && !field('query').value,'clearing filters reset page one');

  await open('Users','SuperAdmin');
  choose('filter','Pending');
  await arrives(()=>rows().length===1 && shows('waiting@example.invalid'),'pending users only');
  search('subscriber@example.invalid');
  await arrives(()=>!rows().length && /no .*match|no .*found|no results/i.test(q('main').textContent),'empty filtered users');
  expect(!decodeURIComponent(doc().location.href).includes('subscriber') &&
    !JSON.stringify(localStorage).includes('subscriber@example.invalid'),'Customer search leaked into the URL or browser storage');
  choose('filter','Confirmed');
  await arrives(()=>rows().length===1 && shows('subscriber@example.invalid') &&
    q('[data-family-allowance="'+ids.user+'"]'),'confirmed user and correct record action');
  const literal='"><b id=unsafe>literal</b>';
  search(literal);
  await arrives(()=>!rows().length && field('query').value===literal,'literal search characters and preserved value');
  expect(!q('#unsafe'),'Search was interpreted as HTML');

  await open('Finance','Finance');
  q('[data-staff-requests] summary').click();
  for(const width of widths) {
    await resize(width);
    const badges=all('.staff-invoice-status');
    expect(badges.map(el=>el.textContent.trim()).join('|')==='In review|Approved|Awaiting payment|Declined' &&
      fits(width),'Invoice statuses missing or clipped at '+width);
    for(const badge of badges) {
      const item=badge.closest('.staff-record-row'), bounds=item.getBoundingClientRect(), box=badge.getBoundingClientRect();
      const text=item.querySelector('.muted');
      expect(!text.textContent.includes(badge.textContent.trim()) && box.width>0 && box.height>0 &&
        box.left+box.width/2>bounds.left+bounds.width/2 && box.right<=bounds.right+1 && bounds.right-box.right<=24 &&
        badge.scrollWidth<=badge.clientWidth+1,'Invoice status must stay visible on the right at '+width);
    }
  }
  await preview('staff-search-desktop',1440,950);
  await preview('staff-search-mobile',375,1460);
  await preview('staff-search-narrow',320,1650);
  expect(shows('Taylor <Payer>') && !q('main payer'),'Reported payer was lost or interpreted as HTML');
  choose('plan','Family');
  await arrives(()=>rows().length===2 && !q('[data-staff-requests]'),'combined Finance sections by plan');
  choose('filter','Approved');
  await arrives(()=>rows().length===1 && shows('10.005') && q('[data-staff-invoice="'+ids.invoice+'"]'),
    'approved Family invoices and exact currency precision');
  search('8114');
  await arrives(()=>!rows().length,'payment reference must respect plan and approval filters');
  search('1648');
  await arrives(()=>rows().length===1 && shows('1648') && field('plan').value==='Family','invoice reference search');
  clear();
  await arrives(()=>rows().length===4 && q('[data-staff-requests]'),'clearing invoice filters');
  search('billing50@example.invalid');
  await arrives(()=>!rows().length && q('[data-staff-answer-request="request50"]'),'payment instruction search beyond 50 rows');
  clear();
  await arrives(()=>rows().length===4 && q('[data-staff-answer-request="request0"]'),'clearing instruction search');
  q('[data-staff-all-requests]').click();
  await arrives(()=>!rows().length && field('filter').value==='Requests' &&
    q('[data-staff-answer-request="request0"]') && q('[data-staff-offset="50"]'),
    'separate request filter');
  q('[data-staff-offset="50"]').click();
  await arrives(()=>q('[data-staff-answer-request="request50"]') && all('[data-staff-answer-request]').length===1,
    'second page of open requests');
  q('[data-staff-answer-request="request50"]').click();
  await arrives(()=>field('filter').value==='Requests' && all('[data-staff-answer-request]').length===50 &&
    !doc().location.search.includes('offset=50'),'answering last request returns to remaining filtered results');

  await open('Enquiries','Support');
  search('Extra places');
  await arrives(()=>rows().length===1 && shows('Seat upgrade'),'enquiry message search');
  choose('filter','Open');
  await arrives(()=>rows().length===1 && field('filter').value==='Open' && shows('Seat upgrade') &&
    q('[data-close-enquiry="contact"]'),'actionable matching enquiry');
  await open('Support','Support');
  search('receipt');
  await arrives(()=>rows().length===1 && shows('Duplicate transfer'),'search inside ticket bodies');
  choose('filter','Waiting for customer');
  await arrives(()=>rows().length===1 && q('[data-thread="thread"]'),'scoped ticket action');
  q('[data-thread="thread"]').click();
  await until(()=>q('#dialog[open]')?.textContent.includes('Check the receipt please.'),'Filtered ticket lost its thread');
  q('#dialog [data-close]').click();
  await go('/admin?tab=Finance','Finance');
  expect(!form() && !q('.staff-invoice-status') && q('main [role=alert]'),'Support account gained Finance search');
  document.cookie='staff_search_fixture=; path=/; max-age=0';
  document.cookie='staff_fixture_role=SuperAdmin; path=/';
}
module.exports={searchFixture,checkStaffSearch};

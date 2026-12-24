'use strict';

// Fictional records only. Run at each width in the disposable Business frame.
module.exports=async function audit({width,paint,check,select,change,flush}) {
  const w={id:'audit',owner_id:'owner',kind:'Business',name:'Workshop',currency:'USD',business_setup_complete:true,
    paid_through:'2099-12-31',business_preferences:{timezone:'Africa/Harare',period_start:1}};
  const payment={id:'pay',bill_id:'bill',currency:'USD',amount:'40.00',method:'Cash',reference:'PAY-40',
    paid_date:'2026-12-02',due_date:'2026-12-01',created_at:'2026-12-01T22:40:00Z'};
  const book={requests:[],budgets:[],income:[],payments:[payment],bills:[
    {id:'bill',name:'Paper',supplier:'Supplies',amount:'100.00',currency:'USD',recurrence:'Once-off',due_date:payment.due_date}]};
  const record={id:'a',section:'Payments',action:'Payment recorded',ref:'payment/pay',title:'Paper',actor_name:'Sam',
    actor_code:'PERSON-1234',happened_at:payment.created_at,amount:'40.00',currency:'USD',balance:'60.00',reference:'PAY-40'};
  const reversed={...record,id:'b',ref:'payment/reversed',action:'Payment reversed',actor_code:'PERSON-5678',
    happened_at:'2026-12-03T13:00:00Z',reason:'<em>Duplicate</em> '+'x'.repeat(270),amount:'60.00',reference:'=FORMULA()'};
  const team={id:'t',section:'Team',action:'Role changed',ref:'member/friend',actor_name:'Supervisor',
    actor_code:'ADMIN-1234',happened_at:'2026-12-05T00:00:00Z',title:'Team only',before_value:'Member',after_value:'Reviewer'};
  const rows=[team,reversed,record];
  const role=name=>{
    const userId=name.toLowerCase();
    session={user:{id:userId},access_token:'fictional'};
    data={userId,w,role:name,businessBook:{...book,read_role:name},businessAudit:rows};
    root.innerHTML='<div class="workspace-screen business-frame"><main id="workspace-content" class="workspace-content"></main></div>';
    paint('Audit History');
  };
  drawWorkspace=()=>paint('Audit History');
  const initialFetch=window.fetch,oldClick=HTMLAnchorElement.prototype.click,oldPrint=window.print,OldBlob=window.Blob;
  let csv='',sheet='';
  window.fetch=async(url,options)=>{
    const endpoint=String(url).split('/').pop();
    if(endpoint==='member_role')return Response.json(data.role);
    check(endpoint==='business_audit','Unexpected audit request');
    const body=JSON.parse(options.body);
    check(body.p_workspace===w.id,'Unexpected company');
    return Response.json(body.p_record?[reversed,record]:rows);
  };
  const fits=stage=>check(document.documentElement.scrollWidth<=width+1&&(!dlg.open||dlg.scrollWidth<=dlg.clientWidth+1),
    'Audit '+stage+' overflowed at '+width);
  const tap=async op=>{
    const btn=select('[data-biz="audit-'+op+'"]');
    check(btn,'Missing audit action '+op);btn.click();await flush();
  };
  try {
    window.Blob=class extends OldBlob {constructor(parts,options){super(parts,options);csv=parts.join('');}};
    HTMLAnchorElement.prototype.click=function(){};
    window.print=()=>{sheet=select('section.biz-report-print')?.textContent||'';};
    role('Owner');
    check(select('main').textContent.includes('Team only'),'Missing owner history');
    const form=select('[data-form=biz-audit]');
    form.querySelector('details').open=true;
    fits('filters');
    for(const [name,v] of Object.entries({from:'2026-12-02',to:'2026-12-02',search:'pay-40',person:'id/PERSON-1234',
      section:'Payments',action:'Payment recorded',currency:'USD',min:'40',max:'40.00'}))change(form.elements.namedItem(name),v);
    form.requestSubmit();await flush();
    check(document.querySelectorAll('.biz-audit-event').length===1&&select('.biz-audit-event').textContent.includes('PAY-40'),
      'Audit filters did not match company date and amount');
    await tap('csv');await tap('print');
    for(const out of [csv,sheet])check(out.includes('PAY-40')&&!out.includes('Team only')&&!out.includes('FORMULA'),'Export filter mismatch');
    check(!select('section.biz-report-print'),'Audit print sheet remained in page');
    await tap('trail');
    check(dlg.open&&dlg.textContent.includes(reversed.reason)&&!dlg.querySelector('em'),'Timeline missing or incorrectly escaped');
    check(dlg.textContent.indexOf('PAY-40')<dlg.textContent.indexOf('FORMULA'),'Wrong timeline order');
    fits('timeline');
    const open=select('dialog [data-biz="view"][data-value="payment/pay"]');
    check(open,'Missing linked payment');open.click();await flush();
    check(dlg.open&&dlg.textContent.includes('PAY-40'),'Linked record did not open');
    dlg.close();
    await tap('reset');
    check(document.querySelectorAll('.biz-audit-event').length===3,'Audit filters did not reset');
    role('Reviewer');
    check(!select('main').textContent.includes('Team only')&&select('main').textContent.includes('PAY-40'),'Reviewer privacy');
    await tap('csv');
    check(csv.includes("'=FORMULA()")&&!csv.includes('Team only'),'Audit CSV protection or privacy');
    for(const name of ['Member','Viewer']) {
      role(name);
      check(!select('[data-biz="audit-csv"]')&&!select('.biz-audit-event'),'Restricted role opened central history');
    }
  } finally {
    window.fetch=initialFetch;window.Blob=OldBlob;window.print=oldPrint;HTMLAnchorElement.prototype.click=oldClick;
  }
};

'use strict';

// Run after the notification checks in a local HTML frame with fictional data.
module.exports=async function budgetRevisions({paint,check,select,change,flush}) {
  const w={id:'plans',owner_id:'owner',kind:'Business',name:'Workshop',currency:'USD',business_setup_complete:true,
    paid_through:'2099-12-31',business_preferences:{timezone:'Africa/Harare',period_start:1}};
  const today=new Intl.DateTimeFormat('en-CA',{timeZone:w.business_preferences.timezone}).format(new Date());
  const month=offset=>{
    const date=new Date(today.slice(0,7)+'-01T00:00:00Z');
    date.setUTCMonth(date.getUTCMonth()+offset);
    return date.toISOString().slice(0,10);
  };
  const budgets=['past','now','next'].map((id,i)=>({id,currency:'USD',month:month(i-1),amount:'100.00',revision:0,
    revision_locked:i===0,original_amount:'100.00',revisions:[]}));
  const book={income:[],payments:[],requests:[],budgets,bills:[
    {id:'bill',name:'Paper',supplier:'Stationery',amount:'90.00',currency:'USD',recurrence:'Once-off',due_date:today}]};
  const role=name=>{
    const userId=name.toLowerCase();
    session={user:{id:userId},access_token:'fictional-token'};
    // Each sign-in obtains its own server snapshot. Never reuse the owner's
    // cached book after the mock server commits a revision.
    data={userId,w,role:name,businessBook:{...book,budgets:[...budgets]}};
    root.innerHTML='<div class="workspace-screen business-frame"><main class="workspace-content" id="workspace-content"></main></div>';
    paint('Budgets');
  };
  const control=(action,id)=>select('[data-biz="budget-'+action+'"][data-value="'+id+'"]');
  const tap=async(action,id)=>{
    const button=control(action,id);check(button,'Missing budget control '+action+' '+id);
    button.click();await flush();
  };
  const fits=stage=>check(document.documentElement.scrollWidth<=innerWidth+1&&(!dlg.open||dlg.scrollWidth<=dlg.clientWidth+1),
    'Budget '+stage+' overflowed');
  const figures=()=>select('main').textContent.replaceAll(',','.');
  const writes=[];
  drawWorkspace=()=>paint('Budgets');
  workspace=async()=>{data={...data,businessBook:{...book}};paint('Budgets');};
  window.fetch=async(url,opts)=>{
    check(String(url).endsWith('/revise_business_budget'),'Unexpected budget request');
    const v=JSON.parse(opts.body);writes.push(v);
    budgets[1]={...budgets[1],amount:v.p_amount,revision:1,revisions:[{actor_name:'<b>Director</b>',revision:1,
      old_amount:'100.00',new_amount:v.p_amount,reason:v.p_reason,used_amount:'90.00',changed_at:today+'T08:00:00Z'}]};
    return Response.json(1);
  };
  role('Owner');
  check(control('history','now')&&!control('history','next')&&figures().includes('10.00 available'),'Current budget');
  await tap('period','past');check(control('history','past')&&!control('revise','past'),'Past period lock');
  await tap('period','upcoming');check(control('revise','next'),'Upcoming period editable');
  await tap('period','all');check(document.querySelectorAll('[data-biz=budget-history]').length===3,'All periods');
  fits('period selector');
  await tap('period','current');await tap('revise','now');
  const f=select('dialog[open] [data-form=biz-revise-budget]');
  check(f&&f.elements.reason.required,'Missing budget reason');
  change(f.elements.amount,'80');
  const preview=()=>f.querySelector('output').textContent.replaceAll(',','.');
  check(preview().includes('10.00')&&preview().includes('Over'),'Over budget preview');
  change(f.elements.amount,'120');change(f.elements.reason,'   ');
  check(preview().includes('30.00'),'New budget preview');
  f.requestSubmit();await flush();
  check(!writes.length&&dlg.open&&!f.querySelector('.error').hidden,'Blank revision reason accepted');
  fits('revision form');
  const reason='<em>Updated quote</em> '+'x'.repeat(260);
  change(f.elements.reason,reason);f.requestSubmit();await flush();
  check(writes.length===1&&writes[0].p_amount==='120.00'&&writes[0].p_budget==='now'&&writes[0].p_expected_revision===0,
    'Budget revision payload '+(f.querySelector('.error')?.textContent||''));
  check(!dlg.open&&figures().includes('30.00 available')&&!figures().includes('Budget warning'),'Revised balance');
  role('Reviewer');check(!control('revise','now'),'Reviewer could revise');
  await tap('history','now');
  check(dlg.open&&dlg.textContent.includes(reason),'Reviewer missing saved reason');
  check(!dlg.querySelector('em')&&dlg.textContent.includes('<b>Director</b>'),'History escaping');
  check(!control('revise','now'),'Reviewer can edit from history');
  fits('history');dlg.close();
  role('Member');check(!control('history','now')&&!figures().includes('30.00'),'Budget visible to member');
};

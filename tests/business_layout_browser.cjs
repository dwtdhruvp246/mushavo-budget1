'use strict';

// Runs inside each local frame with the same Business shell and shortcuts as the app.
module.exports=async function layout({width,paint,check,select,change,flush}) {
  const original={...data},fetchFixture=window.fetch;
  const saves=[];
  window.fetch=async (url,opts)=>{
    if(!String(url).endsWith('/save_business_setup'))return fetchFixture(url,opts);
    const command=JSON.parse(opts.body);
    saves.push(command);
    const draft={...data.businessBook.setup?.draft,...command.p_values};
    data.businessBook.setup={step:command.p_step,draft};
    return Response.json(null);
  };
  const zone=()=>select('select[name="timezone"]');
  const save=()=>select('[data-biz="setup-save"]').click();
  const fits=()=>check(document.documentElement.scrollWidth<=innerWidth+1,'Business layout overflowed the viewport');
  try {
    data.businessBook={...original.businessBook,setup:null,
      income:[{id:'sale',title:'Services',currency:'USD',amount:'1200.00',value_date:'2025-11-05'}]};
    select('#app').innerHTML='<div class="workspace-screen business-frame"><div class="shell workspace-shell">'+
      '<main id="workspace-content" class="workspace-content"></main></div>'+workspaceBottomBar('Overview')+'</div>';
    paint('Overview');
    await document.fonts.ready;
    const rect=selector=>select(selector).getBoundingClientRect();
    const metrics=rect('.biz-metrics'),accounts=rect('.biz-cash-line'),attention=rect('.biz-attention');
    check(metrics.top-rect('.biz-screen').top<=60,'Overview title has excessive space above totals');
    check(metrics.height<=(width>=1241?145:width===320?310:275),'Overview totals push account balances down at '+width);
    check(accounts.height<=(width>=1241?75:width===320?165:145),'Cash breakdown is too tall at '+width);
    check(attention.height>=44&&rect('[data-biz-alerts] button').height>=44,'Compact overview reduced action sizes');
    check(!select('[data-planner="forecast"]'),'Business overview offered a Personal forecast');
    if(width>=1241)check(rect('.biz-overview-grid').top<850,'Activity is too far below the account checks');
    const amount=select('.biz-metric:nth-child(2) strong'),range=document.createRange();
    for(const font of ['', '"DejaVu Sans", monospace']) {
      amount.style.fontFamily=font;
      await document.fonts.ready;
      range.selectNodeContents(amount);
      check(amount.textContent===money('1200.00','USD')&&range.getClientRects().length===1&&
        amount.scrollWidth<=amount.clientWidth+1,'Income of USD 1,200.00 split or clipped with '+(font||'default font'));
    }
    amount.style.removeProperty('font-family');
    fits();
    // The first-time wizard appears on Overview for a company awaiting setup.
    data.w={...original.w,business_setup_complete:false};
    paint('Overview');
    const steps=document.querySelectorAll('.biz-steps li');
    check(steps.length===4,'Expected four setup steps');
    for(const step of steps) {
      const text=step.lastChild;
      for(const word of text.textContent.matchAll(/\S+/g)) {
        range.setStart(text,word.index);
        range.setEnd(text,word.index+word[0].length);
        check(range.getClientRects().length===1&&step.scrollWidth<=step.clientWidth+1,'Split setup label '+word[0]);
      }
    }
    fits();
    check(zone()?.required&&zone().value==='Africa/Harare','Company time zone not selected');
    data.w={...data.w,business_preferences:{}};
    paint('Overview');
    check(zone().value===Intl.DateTimeFormat().resolvedOptions().timeZone,'Missing device time zone default');
    data.businessBook.setup={step:1,draft:{timezone:'US/Eastern'}};
    paint('Overview');
    check(zone().value==='US/Eastern','Saved time zone alias was lost');
    data.businessBook.setup={step:4,draft:{timezone:'Harare'}};
    paint('Overview');
    check(zone()?.value===''&&!zone().checkValidity(),'Invalid draft should require a replacement on the first step');
    zone().form.requestSubmit();
    save();
    await flush();
    check(!saves.length&&select('#toast').textContent.includes('time zone'),'Invalid zone reached draft save');
    change(zone(),'Africa/Harare');
    save();
    await flush();
    check(saves.length===1&&saves[0].p_values.timezone==='Africa/Harare'&&zone().value==='Africa/Harare',
      'Missing time zone in saved draft');
    const toast=select('#toast');
    check(toast.textContent==='Setup draft saved.','Expected visible save confirmation');
    if(width<=760) {
      const nav=select('.business-bottom');
      const hittable=el=>{
        const r=el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
      };
      check(toast.getBoundingClientRect().bottom<=nav.getBoundingClientRect().top,'Save notice overlaps shortcuts');
      check(!hittable(toast),'Plain confirmation intercepted taps');
      for(const shortcut of nav.children)check(hittable(shortcut),'Blocked shortcut '+shortcut.textContent);
      toast.innerHTML='<button type="button">Review</button>';
      check(hittable(toast.firstElementChild),'Notification action blocked');
    }
    change(zone(),'Asia/Tokyo');
    zone().form.requestSubmit();
    await flush();
    check(saves.length===2&&saves[1].p_values.timezone==='Asia/Tokyo'&&saves[1].p_step===2,
      'Save and continue did not submit the chosen time zone');
  } finally {
    window.fetch=fetchFixture;
    Object.assign(data,original);
  }
};

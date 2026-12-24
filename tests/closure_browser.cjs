'use strict';

// Real forms in the disposable Chrome harness. No account credentials, mail or network.
module.exports=async function closureTests({width,check,flush,change}) {
  const prior={session,data,adminData,fetch:window.fetch};
  const owner={id:'owner',email:'fixture@example.invalid'};
  const w={id:'business-id',name:'Example <company>',kind:'Business',owned:true,signature:'only-business',
    blockers:[],members:[{id:'target',name:'Member <example>'}]};
  const snapshot={account:{signature:'all-spaces',blockers:[]},requests:[],notices:[],workspaces:[w,
    {kind:'Personal',id:'personal',name:'Private',owned:true,signature:'personal'},
    {kind:'Family',id:'family',name:'Other family',owned:false,signature:'family',leave_blockers:['Reassign an open payment.']}]};
  let started=0,confirmed=0,revoked=0,staffReads=0;
  const find=selector=>dlg.querySelector(selector);
  const fits=()=>check(dlg.scrollWidth<=dlg.clientWidth+1&&document.documentElement.scrollWidth<=width+1,'Account modal overflowed at '+width);
  const tap=async name=>{
    const button=find('[data-closure="'+name+'"]');
    check(button,'Missing account action '+name);
    button.click();await flush();
  };
  const send=async name=>{
    const f=find('form[data-form='+name+']');
    check(f,'Missing '+name);
    f.requestSubmit();f.requestSubmit();await flush();
  };
  try {
    session={user:owner,access_token:'fixture'};
    data={userId:'owner',w};
    window.fetch=async(url,opts)=>{
      const body=JSON.parse(opts.body||'{}');
      const ok=v=>Response.json(v);
      if(url.endsWith('/closure_centre'))return ok(snapshot);
      if(url.endsWith('/closure_admin')) {
        staffReads++;
        return ok([...snapshot.requests,{kind:'workspace',status:'Completed',id:'prior',user_code:'Account-X',
          events:[{at:'2026-01-01T10:00:00Z',action:'Access removed'}]}]);
      }
      if(url.includes('/token?grant_type=password'))return ok({user:owner,access_token:'extra'});
      if(url.includes('/logout?scope=local')) {
        check(opts.headers.Authorization==='Bearer extra','Wrong session revoked');
        revoked++;return ok({});
      }
      check(url.endsWith('/closure_command'),'Unexpected RPC in closure fixture');
      if(body.p_action==='account') {
        check(opts.headers.Authorization==='Bearer extra'&&body.p_signature==='all-spaces'&&!body.password&&!body.p_workspace,'Invalid deletion scope or proof');
        started++;
        return ok({id:'request',status:'Pending verification'});
      }
      check(body.p_id==='request'&&opts.headers.Authorization==='Bearer fixture','Wrong confirmation identity');
      if(body.p_action==='confirm') {
        if(body.p_code!=='01234567')return ok({status:'Invalid code'});
        confirmed++;
        snapshot.requests=[{id:'request',kind:'account',status:'Scheduled',can_cancel:true,due_at:'2026-12-31T10:00:00Z'}];
        return ok(snapshot.requests[0]);
      }
      check(body.p_action==='cancel','Unexpected change');
      snapshot.requests[0].status='Cancelled';snapshot.requests[0].can_cancel=false;
      return ok(snapshot.requests[0]);
    };
    await accountClosure.open();
    check(dlg.textContent.includes('15-day waiting period'),'Account cancellation period missing');
    check(!find('company')&&dlg.textContent.includes('Example <company>'),'Workspace name was not escaped');
    check(!find('[data-closure=leave]')&&dlg.textContent.includes('Reassign'),'Blocked leave allowed');
    fits();
    await tap('transfer');
    check(find('[name=target] option[value=target]')&&!find('example'),'Missing transfer target or unsafe markup');
    await tap('back');await tap('workspace');
    check(!dlg.textContent.includes('Other family')&&dlg.textContent.includes('15 days'),'Independent closure scope');
    await tap('back');await tap('account');
    check(dlg.textContent.includes('Other family')&&dlg.textContent.includes('Private'),'Account scope hidden');
    change(find('[name=reviewed]'),true);change(find('[name=password]'),'fictional input');
    await send('closure-proof');
    check(dlg.textContent.includes('Schedule deletion in 15 days'),'Verification shows the wrong deadline');
    check(started===1&&revoked===1&&confirmed===0&&session.access_token==='fixture','Reauthentication must be temporary and single-use');
    fits();
    change(find('[name=code]'),'11111111');await send('closure-code');
    check(confirmed===0&&find('form .error').textContent.includes('not accepted'),'Incorrect code should remain retryable');
    change(find('[name=code]'),'01234567');await send('closure-code');
    check(confirmed===1&&dlg.textContent.includes('Scheduled'),'Missing scheduled deletion');
    await tap('cancel');await tap('finish-cancel');
    check(dlg.textContent.includes('Cancelled'),'Cancellation missing');
    dlg.close();
    adminData={userId:'owner',role:'Finance'};
    await accountClosure.open(true);
    check(!dlg.open&&!staffReads,'Finance opened deletion administration');
    adminData.role='Support';
    const loading=accountClosure.open(true);
    // Deliver the previous dialog's queued close while the new read is in flight.
    dlg.dispatchEvent(new Event('close'));
    await loading;
    check(staffReads===1&&dlg.textContent.includes('Cancelled'),'Support history missing');
    change(find('[data-closure-filter]'),'Completed');
    check(find('article')?.textContent.includes('Access removed')&&find('article').textContent.includes('Account-X')&&
      !find('article button')&&dlg.querySelectorAll('article').length===1,'Read-only deletion filter');
    fits();
  } finally {
    if(dlg.open)dlg.close();
    await flush();
    session=prior.session;data=prior.data;adminData=prior.adminData;window.fetch=prior.fetch;
  }
};

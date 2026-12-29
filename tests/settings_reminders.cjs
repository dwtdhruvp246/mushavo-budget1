'use strict';

// Exercise both the website and signed APK handlers with fictional verification state.
const path=require('node:path'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const dir=process.argv[2]||path.resolve(__dirname,'../dist');
const planner=fs.readFileSync(path.join(dir,'budget-planner.js'),'utf8');

async function audit(kind,role){
  const w={id:kind+'-fixture',kind,owner_id:'Owner'},toasts=[];
  const state={status:'disabled',active:true,retry_seconds:0};
  let now=Date.parse('2026-12-25T06:00:00Z'),sender=true,html='',codes=0,failRead=false,delay=false,release,countdown,submit;
  const ctx=vm.createContext({
    session:{user:{id:role}},data:{role,userId:role,w},workspaceVisit:0,crypto:global.crypto,
    Date:class extends Date{static now(){return now;}},setTimeout(fn){countdown=fn;},
    document:{addEventListener(){}},dlg:{open:false,close(){this.open=false;},querySelector:()=>submit},
    pageForms:new Map(),safe:String,hidden:()=>'',redirectSessionError:()=>false,
    modal(title,body){
      assert.equal(title,'Email reminders');
      ctx.dlg.open=true;html=body;
      if(submit)submit.isConnected=false;
      submit={isConnected:true,disabled:false,textContent:'Request a new code'};
    },
    notify:msg=>toasts.push(msg),
    form:(id,body,label)=>'<form data-form="'+id+'">'+body+'<button>'+label+'</button></form>',
    // Old clients read a disabled row with no information about pending verification.
    read:async table=>{
      assert.equal(table,'reminder_preferences');
      return [{enabled:false,timezone:'Africa/Harare',local_time:'08:15:00'}];
    },
    rpc:async(name,args)=>{
      if(name==='reminder_sender_available')return sender;
      if(name==='reminder_zone_offsets')return [{zone:'UTC',minutes:0},{zone:'Africa/Harare',minutes:120},{zone:'Africa/Johannesburg',minutes:120}];
      if(name==='reminder_time_zones')return ['UTC','Africa/Harare','Africa/Johannesburg'];
      assert.equal(args.p_workspace,w.id);
      if(name==='reminder_status'){
        if(failRead)throw Error('Offline after saving');
        return {...state};
      }
      assert.equal(name,'reminder_settings');
      if(delay)await new Promise(done=>release=done);
      if(args.p_action==='off'){
        state.status='disabled';state.retry_seconds=0;return state.status;
      }
      assert.ok(state.active);
      if(args.p_action==='request'){
        state.timezone=args.p_zone;state.local_time=args.p_time+':00';
        if(state.status!=='enabled'){
          codes++;state.status='pending';state.retry_seconds=120;
        }
        return state.status;
      }
      assert.equal(args.p_action,'confirm');
      if(state.status!=='pending')return 'expired';
      if(args.p_code!=='000777')return 'incorrect';
      state.status='enabled';state.retry_seconds=0;return state.status;
    }
  });
  vm.runInContext(planner+';globalThis.planner=budgetPlanner;',ctx);
  const open=()=>ctx.planner.open('reminders');
  const act=(action,v={})=>ctx.pageForms.get('bp-reminder-'+action)(null,v,{isConnected:true});
  const when={zone:'Africa/Harare',time:'08:15'},correct={code:'000777'};
  const noWindow=()=>assert.doesNotMatch(html,/Next daily window|window is open/);
  const off=()=>{
    assert.match(html,/Email reminders are off/);
    assert.doesNotMatch(html,/bp-reminder-confirm|bp-reminder-off/);
    noWindow();
  };
  await open();off();
  assert.equal(html.includes('Family bills assigned to you'),kind==='Family');
  await act('request',when);
  assert.match(html,/bp-reminder-confirm/);
  noWindow();
  assert.match(submit.textContent,/120s/);
  assert.ok(submit.disabled);
  await assert.rejects(act('request',when),/countdown/);
  assert.equal(codes,1);assert.equal(toasts.length,1);
  now+=121000;countdown();assert.ok(!submit.disabled);
  await act('off');off();
  await act('request',when);
  await assert.rejects(act('confirm',{code:'000778'}),/Check the verification code/);
  state.status='expired';state.retry_seconds=0;
  await act('confirm',correct);
  assert.match(html,/no longer valid/);assert.doesNotMatch(html,/bp-reminder-confirm/);
  noWindow();
  await act('request',when);await act('confirm',correct);
  assert.match(html,/enabled for this workspace/);
  assert.match(html,/Africa\/Harare" selected/);assert.match(html,/08:15/);
  assert.match(html,/Saved delivery time · 08:15 \(Africa\/Harare\)/);
  assert.match(html,/Next daily window · 25 Dec 2026, 08:15/);
  assert.match(html,/eligible unpaid bills/);
  assert.match(html,/reminders run daily/);
  ctx.session.appAccess={staff_role:'Super Admin'};await open();
  assert.match(html,/off for Super Admin/);noWindow();
  delete ctx.session.appAccess;await open();
  assert.doesNotMatch(html,/window is open/);
  now=Date.parse('2026-12-25T06:15:00Z');await open();
  assert.match(html,/window is open.*Next daily window · 26 Dec 2026, 08:15/);
  await act('request',{...when,time:'10:32'});assert.match(html,/10:32/);
  assert.match(html,/Next daily window · 25 Dec 2026, 10:32/);
  if(kind==='Personal'){
    for(const [instant,zone,time,opening] of [
      ['2026-12-31T21:59:59Z','Africa/Johannesburg','00:00','1 Jan 2027, 00:00'],
      ['2026-12-31T22:00:00Z','Africa/Johannesburg','00:00','2 Jan 2027, 00:00'],
      ['2026-12-31T18:15:00Z','Asia/Kathmandu','00:05','1 Jan 2027, 00:05'],
      // Local 02:30 never occurs on the spring transition day. The threshold is met at 03:00.
      ['2026-03-08T06:59:00Z','America/New_York','02:30','8 Mar 2026, 03:00'],
      // First and second 01:20 on the fall transition day are both before the local threshold.
      ['2026-11-01T05:20:00Z','America/New_York','01:30','1 Nov 2026, 01:30'],
      ['2026-11-01T06:20:00Z','America/New_York','01:30','1 Nov 2026, 01:30']
    ]){
      now=Date.parse(instant);state.timezone=zone;state.local_time=time;await open();
      assert.ok(html.includes('Next daily window · '+opening),instant+' '+zone+' '+opening);
    }
    state.timezone='Invalid/Zone';await open();noWindow();
    assert.match(html,/Turn off reminders/);
    state.timezone=when.zone;state.local_time='10:32:00';
  }
  sender=false;await open();
  noWindow();
  assert.doesNotMatch(html,/Save delivery time/);assert.match(html,/Turn off reminders/);
  sender=true;state.active=false;await open();
  noWindow();
  assert.match(html,/Paused/);assert.doesNotMatch(html,/bp-reminder-request|bp-reminder-confirm/);
  assert.match(html,/Turn off reminders/);
  await act('off');assert.doesNotMatch(html,/bp-reminder-/);
  state.active=true;await open();off();
  await act('request',when);
  failRead=true;await act('confirm',correct);
  assert.equal(state.status,'enabled');assert.match(html,/Reminder settings saved\..*Could not refresh/);
  assert.match(html,/Refresh status/);assert.doesNotMatch(html,/bp-reminder-/);
  failRead=false;await open();assert.match(html,/Turn off reminders/);
  const before=toasts.length;
  delay=true;const prior=act('off');
  ctx.data={...ctx.data,w:{...w,id:'other'}};ctx.workspaceVisit++;html='';
  release();await prior;
  assert.equal(html,'');assert.equal(toasts.length,before);
}
(async()=>{
  await audit('Personal','Owner');
  for(const role of ['Owner','Member','Viewer'])await audit('Family',role);
  console.log('Reminder settings passed for off, pending, expiry, cooldown, paused access, opt-out, refresh failure and workspace changes.');
})().catch(error=>{console.error(error);process.exitCode=1;});

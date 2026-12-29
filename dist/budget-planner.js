'use strict';
const budgetPlanner=(()=>{
  let current, serial=0;
  const button=(label,event)=>'<button type="button" data-plan-action="'+safe(event)+'">'+safe(label)+'</button>';
  const option=(value,label,selected)=>'<option value="'+safe(value)+'"'+(String(value)===String(selected)?' selected':'')+'>'+safe(label)+'</option>';
  const pick=(label,name,items,value,required=true)=>'<label>'+safe(label)+'<select name="'+safe(name)+'"'+(required?' required':'')+'>'+items.map(([v,t])=>option(v,t,value)).join('')+'</select></label>';
  const input=(label,name,type,value='',extra='',required=true)=>'<label>'+safe(label)+'<input name="'+safe(name)+'" type="'+type+'" value="'+safe(value??'')+'" '+extra+(required?' required':'')+'></label>';
  const check=(name,label,checked=false)=>'<label class="bp-check"><input type="checkbox" name="'+safe(name)+'"'+(checked?' checked':'')+'>'+safe(label)+'</label>';
  const block=(title,content)=>'<section class="bp-block"><h3>'+safe(title)+'</h3>'+content+'</section>';
  const info=text=>'<p class="muted">'+safe(text)+'</p>';
  const nativeZone=()=>Intl.DateTimeFormat().resolvedOptions().timeZone||'UTC';
  const key=()=>hidden('intent',crypto.randomUUID());
  const minor=(n,c)=>minorUnits(n??'0',c);
  const display=(units,c)=>money(decimalAmount(units,c),c);
  async function byWorkspace(table,space) {
    const filter='&workspace_id=eq.'+space;
    if(table==='payday_plans')return read(table,filter);
    if(table==='expected_inflows')return listRows(table,filter,'due_on','amount');
    const keys={payday_plan_accounts:'account_id',bill_funding_rules:'bill_id',payment_cash_treatments:'payment_id'};
    const sort=keys[table];
    if(!sort)throw Error('Unknown planning table.');
    const exact=table==='payday_plan_accounts'?',exact_daily:daily_spend::text':'';
    const path=q(table+'?select=*'+exact+filter+'&order='+sort+'&limit=500');
    const first=await api(path,{headers:{Prefer:'count=exact'},withTotal:true}),rows=first.rows,seen=new Set(rows.map(r=>r[sort]));
    while(rows.length<first.total){
      const next=await api(path+'&offset='+rows.length);
      if(!next.length||rows.length+next.length>first.total||next.some(r=>seen.has(r[sort])))throw Error('Planning records changed. Refresh and retry.');
      for(const row of next){seen.add(row[sort]);rows.push(row);}
    }
    for(const row of rows)if(row.exact_daily!=null)row.daily_spend=row.exact_daily;
    return rows;
  }
  const alive=s=>current===s && data===s.scope && session?.user?.id===s.user && s.visit===workspaceVisit;
  function show(s,title,body){
    if(!alive(s))return;
    if(dlg.open)dlg.close();
    modal(safe(title),'<div class="bp">'+body+'</div>');
  }
  function recordForm(type,fn) {
    pageForms.set('bp-'+type,async(_,values,formElement)=>{
      const s=current;
      if(!s||!alive(s)||!formElement.isConnected)throw Error('Open this form again in the current workspace.');
      return fn(s,values,formElement);
    });
  }
  const makeForm=(type,body,save)=>form('bp-'+type,key()+body,save);
  async function refresh(){
    if(dlg.open)dlg.close();
    await workspace();notify('Saved successfully.');
  }
  async function source(s,name) {
    if(s.scope[name])return s.scope[name];
    return readWorkspaceResource(name,s.scope);
  }
  function listRows(table,condition,order,decimalFields='') {
    const fields=decimalFields.split(' ').filter(Boolean);
    const embed=fields.map(f=>',exact_'+f+':'+f+'::text').join('');
    return read(table,condition+'&order='+order,embed,true).then(rows=>rows.map(row=>{
      for(const f of fields)if(row['exact_'+f]!=null)row[f]=row['exact_'+f];
      return row;
    }));
  }
  function datePlus(day,n){const date=new Date(day+'T12:00:00Z');date.setUTCDate(date.getUTCDate()+n);return date.toISOString().slice(0,10);}
  function suggested(need,first,deadline,days,now,unit='days') {
    if(unit==='monthly'){
      const base=new Date(first+'T12:00:00Z');
      const monthsTo=day=>{const d=new Date(day+'T12:00:00Z');return (d.getUTCFullYear()-base.getUTCFullYear())*12+d.getUTCMonth()-base.getUTCMonth();};
      const at=n=>{const date=new Date(Date.UTC(base.getUTCFullYear(),base.getUTCMonth()+n,1,12));const end=new Date(date);end.setUTCMonth(end.getUTCMonth()+1,0);
        date.setUTCDate(Math.min(base.getUTCDate(),end.getUTCDate()));return date.toISOString().slice(0,10);};
      let start=Math.max(0,monthsTo(now)),end=monthsTo(deadline);
      if(at(start)<now)start++;if(end>=0&&at(end)>deadline)end--;
      const count=Math.max(0,end-start+1),parts=BigInt(count||1);
      return {count,first:at(start),dayAt:i=>at(start+i),amount:need/parts+(need%parts?1n:0n),last:need/parts};
    }
    const start=first<now?Math.max(0,Math.ceil((Date.parse(now)-Date.parse(first))/(86400000*days))):0;
    const firstRemaining=datePlus(first,start*days);
    const count=Math.max(0,Math.floor((Date.parse(deadline)-Date.parse(firstRemaining))/(86400000*days))+1);
    if(!count||need<=0n)return {count,first:firstRemaining,amount:need,last:0n};
    const divisor=BigInt(count);
    return {count,first:firstRemaining,dayAt:i=>datePlus(firstRemaining,i*days),amount:need/divisor+(need%divisor?1n:0n),last:need/divisor};
  }
  async function installment(s,id,date,savedSlot=null){
    const bills=await source(s,'bills'),b=bills.find(x=>x.id===id && x.workspace_id===s.scope.w.id);
    if(!b||(!savedSlot&&!monthDates(b,date.slice(0,7)).includes(date)))throw Error('This installment is unavailable. Refresh the bill schedule.');
    const slot=savedSlot?{nominal:savedSlot.nominal_due,amount:savedSlot.amount,estimated:savedSlot.estimated}:installmentSlot(b,date), payments=await source(s,'payments');
    const item=occurrence(b,date,payments.filter(p=>p.bill_id===id&&p.due_date===slot.nominal));
    const [saved]=await read('bill_occurrences','&bill_id=eq.'+id+'&nominal_due=eq.'+slot.nominal);
    const [target]=saved?await read('set_aside_targets','&occurrence_id=eq.'+saved.id):[];
    const entries=target?await listRows('set_aside_entries','&target_id=eq.'+target.id,'created_at','amount'):[];
    const period=b.installment_plan?.versions.filter(v=>v.starts<=slot.nominal).at(-1);
    const basis=period?.due_basis||b.due_basis||'scheduled';
    s.item={b,date,slot,item,target,entries,payments,saved,period,basis};const currency=b.currency;
    const held=entries.reduce((n,e)=>n+minor(e.amount,currency),0n),left=minor(item.left,currency);
    const can=!b.archived_at && workspaceCanRecord(b),mayRelease=workspaceCanRecord(),manage=mayRelease && (s.scope.w.kind==='Personal'||['Owner','Reviewer'].includes(s.scope.role));
    const rows=[['Due date',date],[slot.estimated?'Estimated amount':'Amount due',money(slot.amount,currency)],['Recorded',money(item.paid,currency)],['Remaining',money(item.left,currency)]];
    let body='<dl class="bp-facts">'+rows.map(([k,v])=>'<div><dt>'+safe(k)+'</dt><dd>'+safe(v)+'</dd></div>').join('')+'</dl>';
    if(can) {
      const renewal=basis==='payment',unpaid=left===minor(slot.amount,currency);
      body+=block('Recurring bill',button('Edit this installment','edit-one')+
        (renewal && !unpaid?'':button('Change this and future installments','edit-future'))+
        (renewal?info('Each full payment starts the next period. If you do not renew, no further charges are added.'):
          unpaid?button('Skip this installment','skip'):''));
    }
    if(target){
      const need=left>held?left-held:0n,proposal=suggested(need,target.first_contribution,target.fund_by,target.every_days,today(),target.contribution_unit);
      const own=entries.filter(e=>e.contributor===s.user).reduce((n,e)=>n+minor(e.amount,currency),0n);
      let details='<p><strong>'+display(held,currency)+'</strong> '+(s.scope.w.kind==='Family'?'reported set aside':'held in Cashbook')+' · '+display(need,currency)+' still to reserve</p>';
      if(!target.closed && need>0n)details+=info(proposal.count?'Next contribution '+display(proposal.amount,currency)+' on '+proposal.first+' · '+proposal.count+' contribution dates through '+target.fund_by+'.':'Funding deadline reached. The remaining amount is due now.');
      if(!target.closed && proposal.count && need>0n){
        const extra=need%BigInt(proposal.count);
        const installments=Array.from({length:Math.min(12,proposal.count)},(_,i)=>'<li>'+safe(proposal.dayAt(i))+' · '+display(proposal.last+(BigInt(i)<extra?1n:0n),currency)+'</li>').join('');
        details+='<details><summary>Suggested contributions</summary><ol>'+installments+'</ol>'+(proposal.count>12?info('Showing the next 12 of '+proposal.count+' contribution dates.'):'')+'</details>';
      }
      if(target.closed)details+=info('Target closed.');
      else if(mayRelease){
        const opts=[...(can?[['reserve','Set aside']]:[]),['release','Release my funds']];
        if(can&&s.scope.w.kind==='Family')opts.push(['use','Apply my contribution to my payment']);
        const ownPayments=payments.filter(p=>p.occurrence_id===saved.id&&p.payer===s.user&&!p.voided_at);
        details+=makeForm('reserve',pick('Action','action',opts)+amountInput('Amount','amount',currency)+
          (s.scope.w.kind==='Family'?pick('Family payment, when applying funds','payment',[['','Choose a payment'],...ownPayments.map(p=>[p.id,p.paid_date+' · '+money(p.amount,currency)])],'',false):'')+
          info('Your amount held is '+display(own,currency)+'.'),'Save contribution');
        if(manage)details+=button('Close target and release remaining funds','close-target');
      }
      body+=block('Set-aside target',details);
    }else if(can&&manage&&left>0n)body+=block('Set-aside target',button('Set money aside for this bill','new-target'));
    if(!b.archived_at)body+=block('Bill reminders',info('The reminder window starts '+(b.reminder??3)+' days before the due date. Verify your email in this workspace to receive daily reminders.')+button('Email reminder settings','reminders'));
    show(s,b.name,body);
  }
  async function targets(s){
    const rows=await read('set_aside_targets','&workspace_id=eq.'+s.scope.w.id+'&order=fund_by',',bill_occurrences!inner(bill_id,nominal_due,effective_due,amount,exact_amount:amount::text,estimated,bills!inner(name))',true);
    s.targets=new Map(rows.map(t=>[t.id,t.bill_occurrences]));
    const items=rows.map(t=>block(t.bill_occurrences.bills.name,info('Funding deadline '+t.fund_by+' · '+(t.closed?'Closed':'Open'))+button('View target','target-'+t.id))).join('');
    show(s,'Set-aside targets',items||info('Open a bill installment and choose “Set money aside for this bill” to create your first target.'));
  }
  function editForm(s,future) {
    const {b,date,slot,item,period,basis,payments}=s.item;
    const cadence=period?.renewal_cadence||period?.cadence||b.recurrence;
    const fixed=minor(item.paid,b.currency)>0n;
    const lockBasis=future && (date!==slot.nominal || fixed ||
      payments.some(p=>p.bill_id===b.id && !p.voided_at && p.due_date>slot.nominal) ||
      b.installment_plan?.slots.some(o=>o.nominal_due>slot.nominal));
    const cadences=['Once-off','Monthly','Quarterly','Yearly','Every N months','Every N days'];
    let fields=input(future?'New first due date':'Due date','date','date',date,future?'min="'+slot.nominal+'"':fixed?'readonly':'')+
      amountInput('Amount due','amount',b.currency,{value:slot.amount})+check('estimated','Amount is an estimate',!!slot.estimated);
    if(future)fields+=pick('Recurrence','cadence',cadences.map(x=>[x,x]),cadence)+
      dueBasisField(cadence,basis,lockBasis)+
      (lockBasis?info('To change how due dates are calculated, choose an unpaid installment with its original date and no later payments or saved dates.'):'')+
      '<div data-custom-interval'+(cadence.startsWith('Every N')?'':' hidden')+'>'+
        input('Interval for custom schedules','interval','number',period?.interval_count||b.interval_count||1,
          'min="1" max="'+(cadence==='Every N months'?120:3650)+'"'+(cadence.startsWith('Every N')?'':' disabled'))+'</div>'+
      '<div data-anchor-day'+(basis==='payment'?' hidden':'')+'>'+
        input('Monthly anchor day','day','number',period?.anchor_day||b.schedule_day||+date.slice(-2),'min="1" max="31"'+(basis==='payment'?' disabled':''))+'</div>'+
      info('Starts at the selected installment. Previously paid, individually edited and targeted installments keep their dates and amounts.');
    else if(fixed)fields+=input('Reason for the amount correction','reason','text','','maxlength="500"');
    show(s,future?'Change this and future installments':'Edit this installment',makeForm('edit',hidden('mode',future?'future':'edit')+fields+
      '<p class="bp-preview" data-preview-change aria-live="polite"></p>','Save change'));
    updatePreview();
  }
  function updatePreview(){
    const preview=dlg.querySelector('[data-preview-change]');if(!preview||!current?.item)return;
    const f=preview.closest('form'),v=Object.fromEntries(new FormData(f)),{b,date,slot}=current.item;
    preview.textContent=(v.mode==='future'?'Future schedule begins ':'Due date '+date+' → ')+v.date+' · '+b.currency+' '+slot.amount+' → '+v.amount+(v.mode==='future'?' · '+v.cadence:'');
  }
  document.addEventListener('input',event=>{if(event.target.closest?.('[data-form="bp-edit"]'))updatePreview();});
  recordForm('edit',async(s,v)=>{const {b,slot,basis}=s.item;await rpc('edit_installment',{p_id:v.intent,p_bill:b.id,p_due:slot.nominal,p_revision:b.plan_revision||0,p_action:v.mode,
    p_values:{date:v.date,amount:v.amount,estimated:!!v.estimated,reason:v.reason||null,cadence:v.cadence,interval:v.interval,
      day:v.due_basis==='payment'?Number(v.date.slice(-2)):v.day,
      ...(v.mode==='future'?{due_basis:v.cadence==='Once-off'?'scheduled':v.due_basis||basis}:{})}});await refresh();});
  recordForm('skip',async(s,v)=>{const {b,slot}=s.item;await rpc('edit_installment',{p_id:v.intent,p_bill:b.id,p_due:slot.nominal,p_revision:b.plan_revision||0,p_action:'skip',p_values:{}});await refresh();});
  async function targetForm(s){
    const {b,date}=s.item;
    const ac=s.scope.w.kind==='Personal'?(await source(s,'accounts')).filter(a=>!a.archived&&a.currency===b.currency):[];
    if(s.scope.w.kind==='Personal'&&!ac.length){show(s,'Set-aside target',info('Add a Cashbook account in '+b.currency+' to fund this target.'));return;}
    show(s,'Create set-aside target',makeForm('create-target',(ac.length?pick('Funding account','account',ac.map(a=>[a.id,a.name])):'')+
      input('First contribution date','first','date',today()>date?date:today())+input('Funding deadline','by','date',date,'max="'+date+'"')+
      pick('Contribution schedule','unit',[['days','Every N days'],['monthly','Monthly on my contribution date']])+input('Days between contributions, for every N days','days','number',7,'min="1" max="366"'),'Create target'));
  }
  for(const [name,act] of [['create-target','create'],['reserve',null],['close-target','close']]){
    recordForm(name,async(s,v)=>{const {b,slot}=s.item;await rpc('manage_set_aside',{p_id:v.intent,p_bill:b.id,p_due:slot.nominal,
      p_action:act||v.action,p_values:{account:v.account||null,first:v.first,by:v.by,days:v.days,unit:v.unit,amount:v.amount,payment:v.payment||null}});await installment(s,b.id,s.item.date,s.item.saved);});
  }
  const reminderRegions=new Set(['Africa','America','Antarctica','Arctic','Asia','Atlantic','Australia','Europe','Indian','Pacific']);
  // The sender uses the database's time zone rules. Fetch a fresh snapshot
  // whenever the dialog opens, including after a seasonal clock change.
  async function loadReminderZones(){
    const rows=await rpc('reminder_zone_offsets',{}).catch(()=>null);
    if(Array.isArray(rows) && rows.every(r=>typeof r?.zone==='string' &&
        Number.isInteger(r.minutes) && Math.abs(r.minutes)<=14*60)){
      const offsets=new Map(rows.map(r=>[r.zone,r.minutes]));
      if(offsets.get('UTC')===0)return offsets;
    }
    // A previous server revision supplies only zone identifiers.
    const names=await rpc('reminder_time_zones',{});
    if(!Array.isArray(names)||!names.includes('UTC'))throw Error('Time zones could not be loaded.');
    return new Map(names.map(zone=>[zone,zone==='UTC'?0:null]));
  }
  function deviceOffset(zone,instant){
    try{
      const parts=new Intl.DateTimeFormat('en-GB',{timeZone:zone,year:'numeric',month:'2-digit',
        day:'2-digit',hourCycle:'h23',hour:'2-digit',minute:'2-digit'}).formatToParts(instant);
      const v=Object.fromEntries(parts.map(p=>[p.type,p.value]));
      return (Date.UTC(v.year,v.month-1,v.day,v.hour,v.minute)-instant)/60000;
    }catch{return null;}
  }
  function gmtOffset(minutes){
    if(!Number.isInteger(minutes))return 'offset unavailable';
    const n=Math.abs(minutes),pad=v=>String(v).padStart(2,'0');
    return 'GMT'+(minutes<0?'-':'+')+pad(Math.floor(n/60))+':'+pad(n%60);
  }
  function reminderZoneSelect(zones,saved){
    const preferred=saved||nativeZone();
    const fallback=saved?'':'UTC';
    const selected=zones.has(preferred)?preferred:fallback;
    const instant=Math.floor(Date.now()/60000)*60000;
    const entry=(zone,label)=>option(zone,label+' ('+gmtOffset(zones.get(zone)??deviceOffset(zone,instant))+')',selected);
    const regions=new Map();
    let options=option('','Choose a time zone',selected)+entry('UTC','UTC');
    for(const zone of zones.keys()){
      const [region,...places]=zone.split('/');
      if(!places.length||!reminderRegions.has(region)){
        if(zone===selected&&zone!=='UTC')options+=entry(zone,zone);
        continue;
      }
      if(!regions.has(region))regions.set(region,[]);
      const city=places.pop().replaceAll('_',' ');
      const label=places.length?city+' ('+places.join(' / ').replaceAll('_',' ')+')':city;
      regions.get(region).push([zone,label]);
    }
    for(const [region,entries] of regions){
      entries.sort((a,b)=>a[1].localeCompare(b[1]));
      options+='<optgroup label="'+safe(region)+'">'+entries.map(([zone,label])=>entry(zone,label)).join('')+'</optgroup>';
    }
    return '<label>Time zone<select name="zone" required>'+options+'</select></label>'+
      '<small class="muted">GMT offsets are current. Delivery follows the local time you choose, including daylight saving changes.</small>';
  }
  function reminderCountdown(s){
    const submit=dlg.querySelector?.('[data-form="bp-reminder-request"] button[type=submit]');
    if(!submit||s.retryAt<=Date.now())return;
    const label=submit.textContent;
    function update(){
      if(!alive(s)||!dlg.open||!submit.isConnected)return;
      const seconds=Math.max(0,Math.ceil((s.retryAt-Date.now())/1000));
      submit.disabled=seconds>0;
      submit.textContent=seconds?'Request a new code in '+seconds+'s':label;
      if(seconds)setTimeout(update,1000);
    }
    update();
  }
  function reminderDelivery(p,ready){
    if(!p.timezone||!/^([01]\d|2[0-3]):[0-5]\d(:00)?$/.test(p.local_time))return '';
    const time=p.local_time.slice(0,5),saved='Saved delivery time · '+time+' ('+p.timezone+')';
    if(!ready||!p.active||p.status!=='enabled')return info(saved);
    try{
      // The sender checks the local wall clock at or after the saved time.
      // Use UTC fields as calendar coordinates so the device zone never affects the result.
      const format=new Intl.DateTimeFormat('en-GB',{timeZone:p.timezone,year:'numeric',month:'2-digit',day:'2-digit',
        hourCycle:'h23',hour:'2-digit',minute:'2-digit'});
      function local(at){
        const v=Object.fromEntries(format.formatToParts(at).map(part=>[part.type,part.value]));
        return Date.UTC(v.year,v.month-1,v.day,v.hour,v.minute);
      }
      const minute=60000,day=1440*minute,now=Math.floor(Date.now()/minute)*minute,here=local(now);
      const [hour,min]=time.split(':').map(Number);
      const start=here-here%day+(hour*60+min)*minute,open=here>=start,target=start+(open?day:0);
      let next=now+(target-here);
      // A change in offset can skip the chosen minute or repeat it. Find the first
      // real minute meeting the local threshold, or omit the estimate if uncertain.
      if(local(next)!==target){
        const limit=now+26*60*minute;
        for(next=now+minute;next<=limit&&local(next)<target;next+=minute){}
        if(next>limit)return info(saved);
      }
      const label=new Intl.DateTimeFormat('en-GB',{timeZone:p.timezone,year:'numeric',month:'short',day:'numeric',
        hourCycle:'h23',hour:'2-digit',minute:'2-digit'}).format(next);
      return block(saved,info((open?'Today’s window is open. ':'')+'Next daily window · '+label+' (estimated).')+
        info('Only eligible unpaid bills can trigger an email.'));
    }catch{return info(saved);} // An older device may not recognise a saved time zone.
  }
  async function reminders(s,message='',sourceElement){
    const visible=()=>alive(s)&&(!sourceElement||dlg.open&&sourceElement.isConnected);
    let p,ready,zones;
    try{
      [p,ready,zones]=await Promise.all([
        rpc('reminder_status',{p_workspace:s.scope.w.id}),
        rpc('reminder_sender_available',{}).catch(()=>false),loadReminderZones().catch(()=>null)]);
      if(!p||typeof p.active!=='boolean'||!['enabled','disabled','pending','expired'].includes(p.status))
        throw Error('Reminder status unavailable.');
    }catch(error){
      if(!visible()||redirectSessionError(error))return;
      show(s,'Email reminders',info(message+' Could not refresh reminder settings. Check the latest status before making changes.')+button('Refresh status','reminders'));
      return;
    }
    if(!visible())return;
    const enabled=p.status==='enabled',pending=p.status==='pending';
    const admin=session.appAccess?.staff_role==='Super Admin';
    s.retryAt=Date.now()+1000*p.retry_seconds;
    let body=info(admin?'Automated bill emails are off for Super Admin accounts. You can still view upcoming bills here.':
      !p.active?'Paused. Email reminders need an active workspace.':
      enabled?'Email reminders are enabled for this workspace.':
      pending?'Awaiting email verification. Enter the latest code from your email to turn reminders on.':
      p.status==='expired'?'Email reminders are off. The verification is no longer valid. Request a new code and enter it here to turn reminders on.':
      'Email reminders are off. Verify your email to receive bill reminders for this workspace.');
    if(s.scope.w.kind==='Family')body+=info('You receive reminders only for Family bills assigned to you.');
    if(!admin && p.active)body+=info('Your bill settings determine when emails start. For unpaid bills, reminders run daily through the due date. Paying the bill stops its reminders.');
    if(!admin && (enabled||pending))body+=reminderDelivery(p,ready);
    if(p.active&&!ready)body+=info('Reminder email delivery is temporarily unavailable. You can still check upcoming bills in your workspace.');
    if(p.active&&pending){
      const code=input('6-digit code from your email','code','text','',
        'inputmode="numeric" autocomplete="one-time-code" maxlength="10" pattern="[0-9]{6}|[0-9A-Fa-f]{10}" title="Enter the code from your email."');
      body+=makeForm('reminder-confirm',info('Each code expires after 30 minutes.')+code,'Verify email');
    }
    if(p.active&&ready&&zones)body+=makeForm('reminder-request',reminderZoneSelect(zones,p.timezone)+input('Delivery time','time','time',p.local_time?.slice(0,5)||'09:00'),
      enabled?'Save delivery time':pending?'Request a new code':'Request verification code');
    else if(p.active&&ready)body+=info('Time zones could not be loaded.')+button('Retry time zones','reminders');
    if(enabled||pending)body+=makeForm('reminder-off','',enabled?'Turn off reminders':'Cancel verification request');
    show(s,'Email reminders',body);
    reminderCountdown(s);
    if(message)notify(message);
  }
  for(const act of ['request','confirm','off'])recordForm('reminder-'+act,async(s,v,el)=>{
    if(s.changingReminder)throw Error('A reminder change is already in progress.');
    if(act==='request'&&s.retryAt>Date.now())throw Error('Wait for the countdown before requesting another code.');
    s.changingReminder=true;
    try{
      const result=await rpc('reminder_settings',{p_workspace:s.scope.w.id,p_action:act,p_zone:v.zone||null,p_time:v.time||null,p_code:v.code||null});
      if(!alive(s)||!dlg.open||!el.isConnected)return;
      if(result==='incorrect')throw Error('Check the verification code.');
      const message=result==='pending'?'Verification pending. Check your email for the latest code.':
        result==='disabled'?'Reminders turned off.':result==='expired'?'Request a new code.':'Reminder settings saved.';
      await reminders(s,message,el);
    }finally{s.changingReminder=false;}
  });

async function forecast(s,code=s.code||s.scope.w.currency){
    s.code=code;s.todayInputs||={};
    const scope=s.scope.w.id;
    const [accounts,plans,result]=await Promise.all([source(s,'accounts'),byWorkspace('payday_plans',scope),
      rpc('payday_forecast',{p_workspace:scope,p_currency:code,p_today:s.todayInputs[code]||{}})]);
    s.accounts=accounts;s.plans=plans;
    const codes=[...new Set([code,...accounts.map(a=>a.currency)])];
    let body=pick('Forecast currency','forecast_currency',codes.map(x=>[x,x]),code)+button('Set payday and accounts','payday-settings');
    if(result.state==='setup'||result.state==='renew'){
      body+=info(result.state==='renew'?'Your payday has arrived. Confirm the money in Cashbook and choose the next payday.':'Choose the next payday and the accounts you expect to spend from.');
      show(s,'Will I have enough until payday?',body);return;
    }
    const days=result.days||[];
    const lowest=days.reduce((min,d)=>!min||minor(d.low,code)<minor(min.low,code)?d:min,null);
    const first=days.find(d=>minor(d.low,code)<0n);
    const status=result.state==='estimate'?'Estimate · review the items below':first?'Short before payday':'Covered under this plan';
    body+=block(status,info('Through '+datePlus(result.payday,-1))+ (lowest?'<p><strong>'+money(lowest.low,code)+'</strong> lowest available · '+displayText(lowest.name)+' · '+safe(lowest.day)+'</p>':'')+
      (first?info('First shortfall '+display(-minor(first.low,code),code)+' on '+first.day+' in '+first.name+'.'):''));
    const todayRows=days.filter(d=>d.day===result.today);
    body+=makeForm('today',todayRows.map(d=>input('Still to spend today from '+d.name,'today_'+d.account,'text',s.todayInputs[code]?.[d.account]??'','inputmode="decimal"')).join(''),'Update today’s spending');
    body+=button('Assign bills and expected income','payday-funding');
    if(result.issues?.length)body+=block('Items to review','<ul>'+result.issues.map(i=>'<li>'+displayText(i.reason)+' · '+displayText(i.item)+'</li>').join('')+'</ul>');
    if(result.on_payday?.length)body+=block('Due on payday',result.on_payday.map(i=>'<p>'+displayText(i.name)+' · '+money(i.amount,code)+'</p>').join(''));
    body+=block('Daily balances',days.map(d=>'<details><summary>'+safe(d.day)+' · '+displayText(d.name)+' · '+money(d.available,code)+' available</summary>'+
      '<p>Cash '+money(d.cash,code)+' · Held '+money(d.held,code)+' · Everyday spending '+money(d.spending,code)+'</p>'+
      (d.items||[]).map(i=>'<div>'+displayText(i.label)+' · '+money(i.amount,code)+'</div>').join('')+'</details>').join(''));
    show(s,'Will I have enough until payday?',body);
  }
  async function paydaySettings(s){
    const accounts=s.accounts.filter(a=>!a.archived&&a.currency===s.code),p=s.plans.find(p=>p.currency===s.code);
    if(!accounts.length){show(s,'Payday settings',info('Add an active Cashbook account in '+s.code+' first.'));return;}
    const selected=await byWorkspace('payday_plan_accounts',s.scope.w.id);
    const body=accounts.map(a=>{
      const prev=selected.find(x=>x.account_id===a.id);
      return block(a.name,check('use_'+a.id,'Include this account',!!prev||!p)+
        input('Everyday spending per day','daily_'+a.id,'text',prev?.daily_spend??'','inputmode="decimal"',false)+
        check('checked_'+a.id,'I checked this account balance today'));
    }).join('');
    show(s,'Payday settings',makeForm('payday-settings',input('Next payday','payday','date',p?.next_payday||datePlus(today(),14))+
      input('Time zone','timezone','text',p?.timezone||nativeZone())+body,'Save payday plan'));
  }
  recordForm('payday-settings',async(s,v)=>{
    await rpc('save_payday',{p_id:v.intent,p_workspace:s.scope.w.id,p_currency:s.code,p_action:'plan',p_values:{
      payday:v.payday,timezone:v.timezone,accounts:s.accounts.filter(a=>v['use_'+a.id]).map(a=>({id:a.id,daily:v['daily_'+a.id]||null,reviewed:!!v['checked_'+a.id]}))}});
    await forecast(s);
  });
  recordForm('today',async(s,v)=>{
    s.todayInputs[s.code]=Object.fromEntries(Object.entries(v).filter(([k])=>k.startsWith('today_')).map(([k,v])=>[k.slice(6),v]));
    await forecast(s);
  });
  async function funding(s){
    const id=s.scope.w.id, code=s.code;
    const [bills,allPaid,allMovements,rules,inflows,covered]=await Promise.all([source(s,'bills'),source(s,'payments'),source(s,'movements'),
      byWorkspace('bill_funding_rules',id),byWorkspace('expected_inflows',id),byWorkspace('payment_cash_treatments',id)]);
    const accounts=s.accounts.filter(a=>a.currency===code&&!a.archived).map(a=>[a.id,a.name]);
    let body=button('Back to forecast','forecast');
    for(const b of bills.filter(b=>!b.paused&&!b.purchase&&b.currency===code)){
      body+=makeForm('fund',hidden('bill',b.id)+pick(b.name+' is paid from','account',[['','Unassigned'],...accounts],rules.find(r=>r.bill_id===b.id)?.account_id||'',false),'Save paying account');
    }
    if(accounts.length)body+=block('Expected income',makeForm('inflow',pick('Receiving account','account',accounts)+input('Description','label','text','','maxlength="160"')+
      input('Expected date','date','date',today())+amountInput('Confirmed amount','amount',code),'Add expected income'));
    for(const i of inflows.filter(i=>i.currency===code && !i.cancelled)){
      const candidates=allMovements.filter(m=>!m.reversal&&!m.transfer_id&&m.account_id===i.account_id&&minor(m.amount,code)===minor(i.amount,code));
      const actual=candidates.some(m=>m.id===i.movement_id);
      body+=block(i.label,info(i.due_on+' · '+money(i.amount,code)+(actual?' · matched to Cash In':''))+
        (!actual&&candidates.length?makeForm('realize',hidden('inflow',i.id)+pick('Received Cash In','movement',candidates.map(m=>[m.id,m.value_date+' · '+m.label])),'Match income'):'')+
        (!actual?makeForm('cancel',hidden('inflow',i.id),'Cancel expected income'):''));
    }
    const accounted=new Set(allMovements.filter(m=>!m.reversal&&m.payment_id).map(m=>m.payment_id));
    for(const p of allPaid.filter(p=>!p.voided_at&&!accounted.has(p.id)&&!covered.some(x=>x.payment_id===p.id))){
      const bill=bills.find(b=>b.id===p.bill_id && b.currency===code);if(!bill)continue;
      body+=block(bill.name,info(p.paid_date+' · '+money(p.amount,code)+' · recorded payment without a Cashbook debit')+
        makeForm('treatment',hidden('payment',p.id)+pick('How was this funded?','account',[['','Paid outside my tracked accounts'],...accounts.map(([id,n])=>[id,'Already in opening balance · '+n])],'',false),'Confirm funding'));
    }
    show(s,'Bills and expected income',body);
  }
  for(const act of ['fund','inflow','realize','cancel','treatment'])recordForm(act,async(s,v)=>{
    const values={...v,account:v.account||null};
    if(act==='treatment')values.kind=v.account?'opening balance':'outside accounts';
    await rpc('save_payday',{p_id:v.intent,p_workspace:s.scope.w.id,p_currency:s.code,p_action:act,p_values:values});
    await funding(s);
  });

async function imports(s){
    const [accounts,batches]=await Promise.all([source(s,'accounts'),listRows('statement_imports','&workspace_id=eq.'+s.scope.w.id,'created_at.desc')]);
    s.accounts=accounts;
    const active=accounts.filter(a=>!a.archived);
    const chosen=s.account?.id||(typeof cashAccount==='function'&&s.scope.movements?cashAccount()?.id:null);
    let body=active.length?makeForm('file',pick('Cashbook account','account',active.map(a=>[a.id,a.name+' · '+a.currency]),chosen)+
      input('Bank or mobile-money statement','file','file','','accept=".csv,text/csv"')+input('Bank or wallet name','source','text','','maxlength="80"')+
      pick('Column separator','separator',[[',','Comma'],[';','Semicolon'],['tab','Tab']]),'Read column headers'):info('Add an active Cashbook account before importing a statement.');
    if(batches.length)body+=block('Previous imports',batches.map(i=>'<p>'+button(i.source+' · '+i.state+' · '+i.created_at.slice(0,10),'batch-'+i.id)+'</p>').join(''));
    show(s,'Import a statement',body);
  }
  async function sendFile(s,extra){
    const res=await fetch('/api/statement-import',{method:'POST',credentials:'omit',redirect:'error',headers:{Authorization:'Bearer '+session.access_token,'Content-Type':'application/json'},
      body:JSON.stringify({account:s.account.id,id:s.fileId,source:s.source,csv:s.csv,settings:s.settings,...extra})});
    const result=await res.json();if(!res.ok)throw Error(result.error||'Import failed.');return result;
  }
  recordForm('file',async(s,v,f)=>{
    const file=f.elements.file.files[0];if(!file||file.size>2097152)throw Error('Choose a CSV up to 2 MiB.');
    s.account=s.accounts.find(a=>a.id===v.account);s.fileId=v.intent;s.source=v.source;
    s.csv=await file.text();s.settings={separator:v.separator==='tab'?'\t':v.separator};
    const data=await sendFile(s,{headersOnly:true});
    const fields=[['date','Transaction date'],['description','Description'],['net','Signed amount'],['debit','Debit'],['credit','Credit'],
      ['fee','Fee'],['currency','Currency'],['reference','Reference'],['provider','Unique provider transaction ID']];
    const choices=[['','Choose a column'],...data.headers.map((h,i)=>[String(i),h+' · '+String(data.sample[i]).slice(0,50)])];
    let mapping=fields.map(([k,label])=>{
      const defaults={date:/^(date|booking date|transaction date)$/i,description:/^(description|narration|details|merchant)$/i,net:/^(amount|signed amount|net)$/i,
        credit:/^credit$/i,debit:/^debit$/i,fee:/^(fee|charge)$/i,currency:/^currency$/i,reference:/^reference$/i,provider:/^(transaction id|transaction_id)$/i};
      const idx=data.headers.findIndex(x=>defaults[k].test(x.trim()));
      return pick(label,'map_'+k,choices,idx>=0?idx:'',['date','description'].includes(k));
    }).join('');
    mapping+=pick('Dates in this file','format',[['','Choose a date format'],['YMD','Year / Month / Day'],['DMY','Day / Month / Year'],['MDY','Month / Day / Year']])+
      pick('Decimal mark','decimal',[['.','Point'],[',','Comma']])+pick('Fee convention','fees',[['','Choose if there are fees'],['included','Signed total already includes fees'],['separate','Deduct the fee from the given amount']],'',false)+
      check('stable','The provider guarantees that its transaction IDs are unique for this account')+
      '<details><summary>Statement reconciliation balances</summary>'+input('Period start','start','date','','',false)+input('Period end','end','date','','',false)+
      input('Opening balance','opening','text','','inputmode="decimal"',false)+input('Closing balance','closing','text','','inputmode="decimal"',false)+'</details>';
    show(s,'Map statement columns',makeForm('map',mapping,'Preview transactions'));
  });
  recordForm('map',async(s,v)=>{
    const map=Object.fromEntries(Object.entries(v).filter(([k])=>k.startsWith('map_')).map(([k,val])=>[k.slice(4),val]));
    Object.assign(s.settings,{date:v.format,decimal:v.decimal,fees:v.fees,stableIds:!!v.stable});
    const {batch}=await sendFile(s,{map,period:{start:v.start||null,end:v.end||null,opening:v.opening||null,closing:v.closing||null}});
    s.csv='';await review(s,batch);
  });
  async function review(s,id){
    const [batch]=await read('statement_imports','&id=eq.'+id);if(!batch||batch.workspace_id!==s.scope.w.id)throw Error('Import unavailable.');
    const [lines,movements,payments,bills,history]=await Promise.all([
      listRows('statement_lines','&batch_id=eq.'+id,'row_no','net fee'),source(s,'movements'),source(s,'payments'),source(s,'bills'),
      listRows('statement_lines','&account_id=eq.'+batch.account_id+'&decision=not.is.null','booked.desc','net fee')]);
    s.account=s.accounts.find(a=>a.id===batch.account_id);s.batch={batch,lines,movements,payments,bills,history};
    s.decisions={};s.repost=null;s.page=0;s.postKey=crypto.randomUUID();renderPage(s);
  }
  function matchOptions(s,l) {
    const {batch,movements,payments,bills,history}=s.batch,code=batch.currency,delta=minor(l.net,code)+minor(l.fee,code);
    const existing=movements.filter(m=>m.account_id===batch.account_id&&!m.reversal&&minor(m.amount,code)===delta);
    const distance=m=>Math.abs(Date.parse(m.value_date)-Date.parse(l.booked));
    existing.sort((a,b)=>distance(a)-distance(b));
    const opts=[['','Choose how to handle this row'],...existing.map(m=>['m:'+m.id,'Match '+m.value_date+' · '+m.label])];
    for(const d of history)if(d.id!==l.id&&minor(d.net,code)===minor(l.net,code)&&!['corrected','duplicate','ignore'].includes(d.decision)&&
        ((l.provider_id&&d.provider_id===l.provider_id&&d.source===l.source)||d.booked===l.booked))opts.push(['d:'+d.id,'Duplicate of '+d.booked+' · '+d.description]);
    if(delta<0n){
      for(const p of payments.filter(p=>!p.voided_at)){
        const b=bills.find(b=>b.id===p.bill_id&&b.currency===code);
        if(b&&minor(p.amount,code)===-delta)opts.push(['p:'+p.id,'Recorded payment · '+b.name+' · '+p.paid_date]);
      }
      for(const b of bills.filter(b=>!b.paused&&!b.plan_paused&&!b.purchase&&b.currency===code))opts.push(['b:'+b.id,'Pay installment · '+b.name]);
      opts.push(['purchase','Record a new purchase']);
    }else opts.push(['income','Record income'],['refund','Record a refund']);
    for(const a of s.accounts.filter(a=>!a.archived&&a.id!==batch.account_id))opts.push(['t:'+a.id,'Transfer · '+a.name+' ('+a.currency+')']);
    if(l.booked<=s.account.balance_date)opts.push(['opening','Already included in the opening balance']);
    opts.push(['ignore','Exclude this row']);
    return {opts,existing};
  }
  function rowDetails(s,l) {
    const {batch}=s.batch,choice=s.decisions[l.id]||{},val=choice.value||'',{opts,existing}=matchOptions(s,l);
    let controls=pick('Posting decision','choice',opts,val);
    if(val.startsWith('b:')){
      const b=s.batch.bills.find(b=>b.id===val.slice(2)),day=choice.nominal||installmentSlot(b,monthDates(b,l.booked.slice(0,7))[0]||b.due_date).nominal;
      controls+=input('Original installment due date','nominal','date',day);
    }
    if(val.startsWith('t:'))controls+=input('Amount in the other account','other_amount','text',choice.other_amount||decimalAmount((minor(l.net,batch.currency)+minor(l.fee,batch.currency))*(minor(l.net,batch.currency)<0n?-1n:1n),batch.currency),'inputmode="decimal"');
    if(val.startsWith('p:')||val.startsWith('b:')||val==='purchase')
      controls+=pick('Convert an existing manual Cash Out, if applicable','movement',[['','Create or use its linked Cash Out'],...existing.filter(m=>!m.payment_id&&!m.transfer_id&&!m.source_name).map(m=>[m.id,m.value_date+' · '+m.label])],choice.movement||'',false);
    if(minor(l.fee,batch.currency)>0n&&!['ignore','opening'].includes(val)&&!val.startsWith('d:')){
      const matches=s.batch.movements.filter(m=>m.account_id===batch.account_id&&!m.reversal&&minor(m.amount,batch.currency)===-minor(l.fee,batch.currency));
      controls+=pick('Fee '+money(l.fee,batch.currency),'fee_movement',[['','Record a fee purchase'],...matches.map(m=>[m.id,'Match '+m.value_date+' · '+m.label])],choice.fee_movement||'',false);
    }
    if(l.booked<=s.account.balance_date&&val&&!['opening','ignore'].includes(val)&&!val.startsWith('d:'))
      controls+=check('outside_opening','This row is outside the opening balance',!!choice.outside_opening);
    return '<section class="bp-block" data-statement-row="'+safe(l.id)+'"><h3>'+safe(l.row_no)+'. '+displayText(l.description)+'</h3><p>'+safe(l.booked)+
      ' · '+money(l.net,batch.currency)+(l.reference?' · '+displayText(l.reference):'')+'</p>'+controls+'</section>';
  }
  function renderPage(s){
    const {batch,lines}=s.batch,start=s.page*20;
    const nav=(s.page?button('Previous rows','prev'):'')+(start+20<lines.length?button('Next rows','next'):'');
    if(batch.state==='posted'){
      const list=lines.slice(start,start+20).map(l=>'<section class="bp-block">'+displayText(l.description)+' · '+money(l.net,batch.currency)+' · '+safe(l.decision)+
        (!['opening','duplicate','ignore','corrected'].includes(l.decision)?button('Correct posting','correct-'+l.id):button('Review this row again','repost-'+l.id))+'</section>').join('');
      show(s,'Posted statement',info(batch.reconciled?'Reconciled to Cashbook.':'Posting receipt')+list+nav);return;
    }
    const done=Object.values(s.decisions).filter(x=>x.value).length;
    show(s,'Review statement',info(done+' of '+lines.length+' decisions saved in this preview. Cashbook changes when you confirm.')+
      lines.slice(start,start+20).map(l=>rowDetails(s,l)).join('')+nav+
      makeForm('commit',check('reviewed','I reviewed the selected postings'),'Post reviewed statement'));
  }
  function rowValues(row){
    return Object.fromEntries([...row.querySelectorAll('select,input')].map(x=>[x.name==='choice'?'value':x.name,x.type==='checkbox'?x.checked:x.value]));
  }
  function captureRows(s){for(const row of dlg.querySelectorAll('[data-statement-row]'))s.decisions[row.dataset.statementRow]=rowValues(row);}
  document.addEventListener('change',event=>{
    const s=current;if(!s||!alive(s))return;
    const row=event.target.closest?.('[data-statement-row]');
    if(row){
      s.decisions[row.dataset.statementRow]=rowValues(row);
      if(event.target.name==='choice'){
        const selected=s.decisions[row.dataset.statementRow].value;
        s.decisions[row.dataset.statementRow]={value:selected};
        const l=s.batch.lines.find(l=>l.id===row.dataset.statementRow);
        row.outerHTML=rowDetails(s,l);
      }
    }else if(event.target.name==='forecast_currency')forecast(s,event.target.value).catch(e=>notify(e.message));
  });
  recordForm('commit',async(s,v)=>{
    captureRows(s);if(!v.reviewed)throw Error('Confirm the postings after review.');
    const result={};
    for(const l of s.repost?[s.repost]:s.batch.lines){
      const d=s.decisions[l.id],val=d?.value;if(!val)throw Error('Review row '+l.row_no+' before posting.');
      const [kind,id]=val.split(':');
      const actions={m:'match',p:'payment',b:'bill',d:'duplicate',t:'transfer'};
      const bill=kind==='b'?s.batch.bills.find(b=>b.id===id):null;
      result[l.id]={action:actions[kind]||val,movement:kind==='m'?id:d.movement||null,payment:kind==='p'?id:null,original:kind==='d'?id:null,
        bill:bill?.id,nominal:d.nominal,revision:bill?.plan_revision||0,other:kind==='t'?id:null,other_amount:d.other_amount,outside_opening:!!d.outside_opening,
        ...(d.fee_movement?{fee_match:{action:'match',movement:d.fee_movement}}:{})};
    }
    if(s.repost)await rpc('repost_statement_line',{p_id:s.postKey,p_line:s.repost.id,p_decision:result[s.repost.id]});
    else await rpc('commit_statement',{p_id:s.postKey,p_batch:s.batch.batch.id,p_decisions:result});
    await refresh();
  });
  recordForm('correct',async(s,v)=>{await rpc('correct_statement_line',{p_id:v.intent,p_line:v.line,p_reason:v.reason});await refresh();});
  async function action(s,a,control){
    if(a.startsWith('target-')){
      const slot=s.targets.get(a.slice(7));
      return installment(s,slot.bill_id,slot.effective_due,{...slot,amount:slot.exact_amount??slot.amount});
    }
    if(a==='edit-one'||a==='edit-future')return editForm(s,a==='edit-future');
    if(a==='new-target')return targetForm(s);
    if(a==='skip')return show(s,'Skip this installment?',makeForm('skip',info('The unpaid amount and reminders for '+s.item.date+' will be removed from the schedule.'),'Skip installment'));
    if(a==='close-target')return show(s,'Close this set-aside target?',makeForm('close-target',info('Any remaining earmarks will become available again.'),'Close target'));
    if(a==='forecast')return forecast(s);
    if(a==='reminders')return reminders(s,'',control);
    if(a==='payday-settings')return paydaySettings(s);
    if(a==='payday-funding')return funding(s);
    if(a.startsWith('batch-'))return review(s,a.slice(6));
    if(a==='prev'||a==='next'){captureRows(s);s.page+=a==='next'?1:-1;return renderPage(s);}
    if(a.startsWith('repost-')){
      s.repost=s.batch.lines.find(row=>row.id===a.slice(7));s.postKey=crypto.randomUUID();s.decisions={};
      return show(s,'Review statement row',rowDetails(s,s.repost)+makeForm('commit',check('reviewed','I reviewed this posting'),'Confirm this row'));
    }
    if(a.startsWith('correct-'))return show(s,'Correct statement posting',makeForm('correct',hidden('line',a.slice(8))+
      info('Evidence is detached from existing entries. Entries created by this import are reversed when they have no later dependencies.')+
      input('Reason','reason','text','','minlength="3" maxlength="500"'),'Confirm correction'));
  }
  document.addEventListener('click',async event=>{
    const control=event.target.closest?.('[data-plan-action]'),s=current;
    if(!control?.dataset?.planAction||!s||!alive(s))return;
    try{await action(s,control.dataset.planAction,control);}catch(error){notify(error.message);}
  });
  return {suggested,async open(mode,id,day){
    const s=current={scope:data,user:session.user.id,sequence:++serial,visit:workspaceVisit};
    if(mode==='installment')return installment(s,id,day);
    if(mode==='reminders')return reminders(s);
    if(mode==='targets')return targets(s);
    if(data.w.kind!=='Personal')return;
    if(mode==='imports')return imports(s);
    if(mode==='forecast')return forecast(s);
  }};
})();

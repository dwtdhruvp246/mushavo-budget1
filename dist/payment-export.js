'use strict';

// This report uses the payment history already loaded for the selected workspace.
// The monthly bill breakdown continues to group installments by due date.
globalThis.paymentExport = (() => {
  const views = new WeakMap();
  const mobile = () => document.body?.classList?.contains('android-pilot') ||
    window.Capacitor?.isNativePlatform?.() === true;
  const changed = 'Your report or access changed. Reopen Reports and try again.';
  const fields = ['start','end','currency','category','payer','status'];
  const filters = panel => Object.fromEntries(fields.map(key=>[key,panel.querySelector('[data-pe="'+key+'"]').value]));
  let renderNumber = 0;

  function allowed(scope,w=scope?.w,role=scope?.role) {
    if (!scope?.userId || !w?.id || scope.userId!==session?.user?.id || !session.access_token ||
        !session.appAccess?.customer || session.appAccess.staff_mfa_required || w.suspended) return false;
    if (w.kind==='Personal' && w.plan==='Free') return w===scope.w && globalThis.reportsTrial?.allowed(scope)===true;
    if (w.plan!==w.kind || !(Date.parse(w.paid_through)>Date.now())) return false;
    if (w.kind==='Personal') return w.owner_id===scope.userId && (!role || role==='Owner');
    return w.kind==='Family' && (w.owner_id===scope.userId ? role==='Owner' :
      ['Member','Reviewer','Viewer'].includes(role));
  }

  function model(scope,code) {
    const {w,userId,role,payments,bills:source}=scope, {id,kind,owner_id}=w;
    const unchanged=()=>scope.w===w && scope.userId===userId && scope.role===role && scope.bills===source &&
      scope.payments===payments && w.id===id && w.kind===kind && w.owner_id===owner_id;
    const bills = new Map(scope.bills.filter(b=>b.workspace_id===scope.w.id).map(b=>[b.id,b]));
    const codes = new Set([code]), categories = new Set(), people = new Map(), rows = [];
    for (const p of scope.payments) {
      const bill = bills.get(p.bill_id);
      if (!bill || (p.bills && p.bills.workspace_id!==scope.w.id)) continue;
      codes.add(bill.currency);
      const category = bill.category || 'Uncategorised';
      categories.add(category);
      // Group renamed payers by account. Option values are local ordinals.
      const key = p.payer || 'legacy/'+(p.payer_name||'');
      if (!people.has(key)) people.set(key,{value:String(people.size+1),name:''});
      const payer = people.get(key);
      if (!payer.name && p.payer_name) payer.name=p.payer_name;
      rows.push({p,bill,category,payer,status:p.voided_at?'Reversed':'Paid'});
    }
    const counts = new Map();
    for (const person of people.values()) {
      const name=person.name || 'Name not recorded';
      const number=(counts.get(name)||0)+1;
      counts.set(name,number);
      person.label=name+(number>1?' ('+number+')':'');
    }
    return {rows,codes:[...codes].sort(),categories:[...categories].sort(),people:[...people.values()],unchanged};
  }

  function validDate(value) {
    return /^\d{4}-\d\d-\d\d$/.test(value) && Number.isFinite(Date.parse(value)) &&
      new Date(value).toISOString().slice(0,10)===value;
  }

  function selectRows(view,f) {
    if (!validDate(f.start) || !validDate(f.end)) return {message:'Choose both payment dates.'};
    if (f.end<f.start) return {message:'The end date must be on or after the start date.'};
    const amounts = new Map(), rows = [];
    let reversed=0;
    for (const row of view.rows) {
      const {p,bill,category,payer,status}=row, code=bill.currency;
      if (p.paid_date<f.start || p.paid_date>f.end || f.currency && f.currency!==code ||
          f.category && f.category!==category || f.payer && f.payer!==payer.value ||
          f.status && f.status!==status) continue;
      const units=minorUnits(p.amount,code);
      const net=p.voided_at ? 0n : units;
      if (p.voided_at) reversed++;
      amounts.set(code,(amounts.get(code)||0n)+net);
      rows.push({...row,amount:decimalAmount(units,code),net:decimalAmount(net,code)});
    }
    if (!rows.length) return {message:'No payments match these filters.'};
    const totals=[...amounts.keys()].sort().map(code=>money(decimalAmount(amounts.get(code),code),code));
    const summary=rows.length+(rows.length===1?' record':' records')+(reversed?' · '+reversed+' reversed':'');
    return {rows,message:summary+' · Net paid '+totals.join(' · ')};
  }

  function cell(value) {
    const text=String(value??'');
    const guarded=/^[\t\r\n]|^[\s\u0000-\u001f\u200b-\u200f]*[=+@＝＋－＠-]/u.test(text) ? "'"+text : text;
    return '"'+guarded.replaceAll('"','""')+'"';
  }
  function csv(records) {
    const lines=[['Paid date','Type','Name','Category','Payer','Method','Reference','Status','Currency',
      'Payment amount','Net paid','Original due date','Effective due date','Recorded by','Reversed at (UTC)']];
    for (const {p,bill,category,status,amount,net} of records) {
      lines.push([p.paid_date,bill.purchase?'Purchase':'Bill',bill.name,category,p.payer_name,p.method,p.reference,
        status,bill.currency,amount,net,p.due_date,recordedEffectiveDate(bill,p.due_date,[p]),p.recorder_name,
        p.voided_at && new Date(p.voided_at).toISOString()]);
    }
    return '\uFEFF'+lines.map(row=>row.map(cell).join(',')).join('\r\n');
  }

  function render(scope,period,code) {
    if (!allowed(scope) || !validDate(period+'-01')) return '';
    const last=new Date(period+'-01');
    last.setUTCMonth(last.getUTCMonth()+1,0);
    const f={start:period+'-01',end:last.toISOString().slice(0,10),currency:code};
    const view=model(scope,code);
    const initial=selectRows(view,f);
    view.number=String(++renderNumber);
    views.set(scope,view);
    const date=(key,label)=>'<label>'+label+'<input type="date" required data-pe="'+key+'" value="'+f[key]+'"></label>';
    function choices(key,label,all,options) {
      return '<label>'+label+'<select data-pe="'+key+'"><option value="">'+all+'</option>'+
        options.map(option=>{
          const value=option.value??option;
          return '<option value="'+safe(value)+'"'+(value===f[key]?' selected':'')+'>'+safe(option.label??option)+'</option>';
        }).join('')+'</select></label>';
    }
    return '<section class="panel payment-export" data-payment-export="'+view.number+'">'+
      '<h2>Payment history CSV</h2><p class="muted">Filter by the date each bill or purchase was paid. Amounts stay in their original currencies. Reversed payments count as zero in net paid.</p>'+
      '<div class="pe-fields">'+date('start','Paid from')+date('end','Paid through')+
      choices('currency','Currency','All currencies',view.codes)+choices('category','Category','All categories',view.categories)+
      choices('payer','Payer','All payers',view.people)+choices('status','Status','All statuses',['Paid','Reversed'])+'</div>'+
      '<div class="between pe-actions"><div><span data-pe-preview role="status">'+safe(initial.message)+'</span>'+
      '<small class="muted">The file includes payer names and payment references.</small></div>'+
      '<button type="button" data-pe-download'+(initial.rows?'':' disabled')+'>'+
      (mobile()?'Share':'Export')+' payments CSV</button></div></section>';
  }

  function current(scope,panel,view) {
    return panel.isConnected && data===scope && selectedTab()==='Reports' && allowed(scope) &&
      view && views.get(scope)===view && view.number===panel.dataset.paymentExport && view.unchanged();
  }
  function preview(panel) {
    const view=views.get(data);
    const result=current(data,panel,view) ? selectRows(view,filters(panel)) : {message:changed};
    panel.querySelector('[data-pe-preview]').textContent=result.message;
    panel.querySelector('[data-pe-download]').disabled=!result.rows || !!view?.busy;
  }
  document.addEventListener('change',event=>{
    const panel=event.target.closest?.('.payment-export');
    if (panel && event.target.hasAttribute('data-pe')) preview(panel);
  });

  document.addEventListener('click',async event=>{
    const button=event.target.closest?.('[data-pe-download]');
    if (!button || button.disabled) return;
    const scope=data, view=views.get(scope), panel=button.closest('.payment-export');
    if (!panel || !current(scope,panel,view)) return notify(changed);
    if (view.busy) return;
    const f=filters(panel), {w,role}=scope, id=w.id;
    const active=()=>current(scope,panel,view) && JSON.stringify(filters(panel))===JSON.stringify(f);
    const finish=globalThis.unsavedWork?.begin();
    view.busy=button.disabled=true;
    panel.setAttribute('aria-busy','true');
    try {
      const report=selectRows(view,f);
      if (!report.rows) return;
      if (w.kind==='Personal' && w.plan==='Free') {
        if (!await globalThis.reportsTrial.authorize(scope) || !active()) return;
      } else {
        // Recheck membership and paid access on the server, including expiry at
        // server time, before releasing a previously rendered workspace snapshot.
        const [spaces,verifiedRole]=await Promise.all([
          api(q('workspaces?id=eq.'+encodeURIComponent(id)+'&paid_through=gt.now&select=id,kind,owner_id,plan,paid_through,suspended')),
          rpc('member_role',{w:id})
        ]);
        const fresh=spaces[0];
        if (!active() || !fresh || fresh.id!==id || fresh.kind!==w.kind || fresh.owner_id!==w.owner_id ||
            verifiedRole!==(w.kind==='Personal'?'Owner':role) || !allowed(scope,fresh,verifiedRole)) return notify(changed);
      }
      const text=csv(report.rows);
      if (mobile()) {
        if (typeof mobileTransport==='undefined' || !mobileTransport.sharePayments)
          return notify('Sharing is unavailable. Reopen the app and try again.');
        await mobileTransport.sharePayments(f.start,f.end,text,active);
      } else {
        const url=URL.createObjectURL(new Blob([text],{type:'text/csv;charset=utf-8'}));
        const anchor=document.createElement('a');
        anchor.href=url;
        anchor.download='mushavo-payments-'+f.start+'-to-'+f.end+'.csv';
        try {anchor.click();} finally {setTimeout(()=>URL.revokeObjectURL(url),1000);}
      }
    } catch {
      if (panel.isConnected && scope===data)
        notify(mobile()?'Could not share the payments CSV. Check your connection and try again.':
          'Could not export the payments CSV. Check your connection and try again.');
    } finally {
      view.busy=false;
      panel.removeAttribute('aria-busy');
      finish?.();
      if (panel.isConnected) preview(panel);
    }
  });
  return Object.freeze({render});
})();

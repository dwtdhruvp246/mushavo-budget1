'use strict';

const workspaceBilling = (() => {
  const methodLabels={bank_transfer:'Bank transfer',ecocash:'EcoCash',innbucks:'InnBucks',cash:'Cash',other:'Other'};
  const invoicePageSize = 20;
  const prefs = new Map();
  const dates = new Intl.DateTimeFormat(undefined,{year:'numeric',month:'short',day:'numeric',timeZone:'UTC'});
  let intent;
  let publicIntentKey;
  const date = value => value && Number.isFinite(Date.parse(value)) ? dates.format(new Date(value)) : '—';
  const opt = (value,selected,label=value) => '<option value="'+safe(value)+'"'+(selected===value?' selected':'')+'>'+safe(label)+'</option>';
  const button = (label,action,extra='',disabled=false,primary=false) => '<button type="button" data-billing-action="'+safe(action)+'" '+extra+(disabled?' disabled':'')+' class="'+(primary?'primary':'')+'">'+displayText(label)+'</button>';
  const eyebrow = text => '<span class="bl-eyebrow">'+safe(text)+'</span>';
  const badge = (label,good) => '<span class="bl-badge '+(good?'good':'attention')+'">'+safe(label)+'</span>';
  const fact = (label,value,hint='') => '<div class="bl-fact"><dt>'+safe(label)+'</dt><dd>'+displayText(value)+(hint?'<small>'+safe(hint)+'</small>':'')+'</dd></div>';
  const activeStatus = w => w.suspended?'Suspended':w.paid_through && Date.parse(w.paid_through)<=Date.now()?'Expired':'Active';
  const heading = (tag,title,sub,level='h2') => '<div>'+eyebrow(tag)+'<'+level+'>'+safe(title)+'</'+level+'><p>'+safe(sub)+'</p></div>';
  const purchaseName = type => ({new:'New workspace',seats:'Additional places',renew:'Subscription term'})[type] || type || 'Plan payment';
  const owned = w => w && w.owner_id === session.user.id;
  const personal = d => d.spaces.find(w=>w.kind==='Personal' && owned(w));
  function published(p) {
    if(!p.id || p.active===false || p.amount==null)return false;
    try {return minorUnits(p.amount,p.currency)>0n;} catch {return false;}
  }
  const separateBusiness=()=>typeof config!=='undefined' && config?.dualAccounts===true && config?.businessOnboarding===true;
  const rowsFor = (b,plan,cycle,currency) => b.prices.filter(p=>(!plan || p.plan===plan) &&
    (b.plan==='Business' || !annualOnly(p.plan,p.cycle)) &&
    (!cycle || p.cycle===cycle) && (!currency || p.currency===currency) && published(p));
  // Free upgrades use the same API action as renewals. Only an existing
  // paid plan, including an expired term, can renew while sales are off.
  const canSubscribe = (w,p) => p.plan!=='Free' && (p.available===true || w?.kind===p.plan && w.plan===p.plan);
  const purchasePlans = (b,w) => (b.catalog || []).filter(p=>(w?.kind==='Personal' || w?.kind===p.plan) &&
    canSubscribe(w,p) && rowsFor(b,p.plan).length).map(p=>p.plan);
  const uniq = values => [...new Set(values)];
  function optionsFor(d) {
    const key=session.user.id+'/'+d.w.id;
    if(!prefs.has(key)) {
      const codes=uniq(rowsFor(d.billing).map(p=>p.currency));
      const preferred=d.billing.currency || d.w.currency;
      prefs.set(key,{cycle:d.billing.cycle || 'Monthly',currency:codes.includes(preferred) || !codes.length ? preferred : codes[0]});
    }
    return prefs.get(key);
  }
  function profileInvoices(params) {
    const profile=session.workspaceProfile;
    if (profile) params.set('plan',profile==='business'?'eq.Business':'in.(Free,Personal,Family)');
    return row=>!profile || (profile==='business'?row.plan==='Business':['Free','Personal','Family'].includes(row.plan));
  }
  async function invoicePage(id,page) {
    const params=new URLSearchParams({select:'*,amount:amount::text',user_id:'eq.'+session.user.id,
      or:'(workspace_id.eq.'+id+',and(source_workspace_id.eq.'+id+',workspace_id.is.null,status.neq.Approved))',
      order:'created_at.desc,id.desc',offset:String(page*invoicePageSize),limit:String(invoicePageSize)});
    const matches=profileInvoices(params);
    const result=await api(q('invoices?'+params),{headers:{Prefer:'count=exact'},withTotal:true});
    return {invoices:result.rows.filter(matches),invoiceTotal:result.total,invoicePage:page};
  }
  // A link identifies a record but never grants access. Look up the exact invoice even
  // if it has dropped off the first page. An unapproved new workspace has no target ID.
  async function linkedInvoice(d,id,approved) {
    if (!owned(d.w) || d.billing.role!=='Owner') return null;
    const owner=session.user.id, workspace=d.w.id;
    const status=approved?'Approved':'Declined';
    const params=new URLSearchParams({
      select:'id,user_id,workspace_id,source_workspace_id,workspace_name,receipt,status,plan,cycle,currency,amount:amount::text,purchase_type,seats,created_at,payment_date,method,payer_name,reference,term_start,term_end'+(approved?'':',review_reason'),
      user_id:'eq.'+owner,status:'eq.'+status,limit:'1',
      ...(approved?{workspace_id:'eq.'+workspace,receipt:'eq.'+id}:
        {id:'eq.'+id,or:'(workspace_id.eq.'+workspace+',and(workspace_id.is.null,purchase_type.eq.new,source_workspace_id.eq.'+workspace+'))'})
    });
    const matches=profileInvoices(params);
    const [row]=await api(q('invoices?'+params));
    if (!row || !matches(row) || row.user_id!==owner || row.status!==status || (approved?row.receipt:row.id)!==id) return null;
    const newRequest=!approved && row.workspace_id===null && row.purchase_type==='new' && row.source_workspace_id===workspace;
    return row.workspace_id===workspace || newRequest ? row : null;
  }
  const readReceipt=(d,id)=>linkedInvoice(d,id,true);
  const readReview=(d,id)=>linkedInvoice(d,id,false);
  async function load(id) {
    const [summary,allPrices]=await Promise.all([
      rpc('billing_summary',{p_workspace:id}),
      read('prices','&active=eq.true&order=plan,cycle,currency',',monthly_seat_price:monthly_seat_price::text,term_seat_price:term_seat_price::text',true)
    ]);
    let prices=allPrices;
    if(session.workspaceProfile==='business') {
      prices=prices.filter(p=>p.plan==='Business');
      summary.catalog=(summary.catalog||[]).filter(p=>p.plan==='Business');
      summary.pending_new_family=false;
    } else if((separateBusiness() || session.workspaceProfile==='personal') && summary.plan!=='Business') {
      prices=prices.filter(p=>p.plan!=='Business');
      summary.catalog=(summary.catalog||[]).filter(p=>p.plan!=='Business');
      if(session.workspaceProfile==='personal')summary.pending_plans=(summary.pending_plans||[]).filter(p=>p!=='Business');
    }
    return {...summary,id,prices,invoices:null,invoiceTotal:0,invoicePage:0};
  }
  function remaining(end) {
    if(!end) return {label:'No expiry',tone:'normal'};
    const delta=Date.parse(end)-Date.now();
    if(delta<=0) return {label:'Expired',tone:'late'};
    const days=Math.floor(delta/86400000);
    return {label:days>0?days+(days===1?' day left':' days left'):'Less than 1 day left',tone:delta<=7*86400000?'soon':'normal'};
  }
  function accessNotice(d) {
    const b=d.billing;
    let title,description;
    if(b.status==='Suspended') {
      title='Workspace suspended.'; description='Contact support so an administrator can review and restore access.';
    } else if(b.status==='Expired' && d.w.kind==='Personal') {
      title='Personal plan expired.'; description='Choose five payments to keep active on Free. Additional payments keep their history while editing, recording and reminders are paused.';
    } else if(b.status==='Expired') {
      title='Subscription expired.'; description=owned(d.w)?'Your workspace is read-only. Renew the subscription to restore access.':'This workspace is read-only. Ask the workspace owner to renew the subscription.';
    }
    return title?'<aside class="bl-notice"><strong>'+safe(title)+'</strong> '+safe(description)+'</aside>':'';
  }
  function selected(d) {
    const {w,billing:b}=d, family=w.kind==='Family', state=remaining(b.paid_through);
    const free=w.kind==='Personal' && (b.plan==='Free' || b.status==='Expired');
    const plan=b.catalog?.find(p=>p.plan===(free?'Free':b.plan));
    const use=family?b.used+' of '+b.seats+' places used':plan?.item_limit!=null?b.active_items+' of '+plan.item_limit+' active':b.active_items+' active';
    const caption=family ? b.active+' active · '+b.pending+' pending · '+Math.max(0,b.seats-b.used)+' available' : 'Payment items';
    return '<section class="bl-card"><header class="bl-split"><div>'+eyebrow('Selected workspace')+'<h2>'+displayText(w.name)+'</h2><p>'+safe(w.kind)+' workspace · '+(owned(w)?'Your subscription':'Plan managed and paid for by the family owner')+'</p></div><div class="bl-plan-tag"><strong>'+safe(b.plan)+'</strong>'+badge(b.status,b.status==='Active')+'</div></header><div class="bl-term"><div class="bl-countdown '+state.tone+'"><span>Time until plan expires</span><strong>'+safe(state.label)+'</strong></div><dl class="bl-facts">'+fact('Subscription started',b.started_at?date(b.started_at):b.plan==='Free'?'No paid subscription':'Not recorded')+fact('Paid through',b.paid_through?date(b.paid_through):'No expiry')+fact('Billing period',b.cycle || (b.started_at?'Not recorded':'No recurring billing'))+fact('Plan usage',use,caption)+'</dl></div></section>';
  }
  function ownPlans(d) {
    const home=personal(d),families=d.spaces.filter(w=>w.kind==='Family' && owned(w));
    const text=w=>[w.plan,activeStatus(w),w.billing_cycle,w.paid_through?'Paid through '+date(w.paid_through):'No expiry'].filter(Boolean).join(' · ');
    const hasFamily=home && purchasePlans(d.billing,home).includes('Family');
    return '<section class="bl-section"><h2>Your plans and family access</h2><p>Choose a workspace from the workspace selector to view its subscription.</p>'+
      (home?'<article class="bl-ownership"><div><h3>Personal workspace</h3><p>'+safe(text(home))+'</p></div></article>':'')+
      '<article class="bl-ownership"><div><h3>Family workspaces you own</h3><p>'+safe(families.length>1?families.length+' Family workspaces':families[0]?.plan || 'None')+'</p>'+
      families.map(w=>'<div class="bl-inset"><strong>'+displayText(w.name)+'</strong><small>'+safe(text(w))+'</small></div>').join('')+'</div>'+
      (hasFamily || home && d.billing.pending_new_family ?
        button(d.billing.pending_new_family?'Payment review history':families.length?'Start another Family plan':'Start your own Family plan','new-family'):'')+'</article>'+
      (d.w.kind==='Family' && !owned(d.w)?'<article class="bl-ownership"><div><h3>Family access through membership</h3><strong>'+displayText(d.w.name)+'</strong><p>The family owner manages and pays for this plan. Your Personal subscription continues separately.</p></div></article>':'')+'</section>';
  }
  const changingSchedules=new WeakSet();
  function canSelect(d,limit) {
    return d?.w?.kind==='Personal' && d.w.owner_id===d.userId && !d.w.suspended &&
      d.userId===session?.user?.id && d.billing?.id===d.w.id && d.billing.role==='Owner' &&
      (d.billing.status==='Expired' || d.billing.status==='Active' && d.billing.plan==='Free') &&
      Number.isSafeInteger(limit) && limit>0 && limit===d.billing.catalog?.find(p=>p.plan==='Free')?.item_limit &&
      d.billing.free_items?.length>limit && !changingSchedules.has(d);
  }
  function freePanel(d) {
    const b=d.billing, limit=b.catalog?.find(p=>p.plan==='Free')?.item_limit;
    if(!canSelect(d,limit))return '';
    const count=b.free_items.filter(p=>p.active).length;
    return '<section class="bl-card"><h2>Choose '+limit+' active payments</h2><p>Paused payments keep their history and can be deleted. Editing, recording and reminders pause.</p><form data-billing-free data-workspace="'+safe(d.w.id)+'" data-limit="'+safe(limit)+'">'+b.free_items.map(p=>'<div class="bl-check"><label><input type="checkbox" name="payment" value="'+safe(p.id)+'"'+(p.active?' checked':'')+'><span>'+displayText(p.name)+'</span></label><small>'+safe(p.active?'Active':'Paused by plan limit')+'</small>'+(!p.active?button('Delete','remove-item','data-id="'+safe(p.id)+'"'):'')+'</div>').join('')+'<footer class="bl-split"><output aria-live="polite">'+count+' of '+limit+' selected</output><button type="submit" class="primary"'+(count!==limit?' disabled':'')+'>Save selection</button></footer></form></section>';
  }
  function comparisonTarget(d) { return owned(d.w)?d.w:personal(d); }
  function activeBusinesses(d) {return d.spaces.filter(w=>w.kind==='Business' && owned(w) && activeStatus(w)==='Active');}
  const firstPersonalUpgrade=(workspace,plan)=>workspace?.plan==='Free' && plan==='Personal';
  function planCard(d,plan,choice) {
    const b=d.billing,selected=comparisonTarget(d),target=plan.plan==='Personal' && selected?.kind!=='Personal'?personal(d):selected;
    const price=rowsFor(b,plan.plan,choice.cycle,choice.currency)[0];
    const free=plan.plan==='Free',business=plan.plan==='Business',isCurrent=target && target===selected && (target.plan===plan.plan && activeStatus(target)==='Active' || free && target.kind==='Personal' && activeStatus(target)==='Expired') &&
      (free || (target.id===d.w.id?b.cycle:target.next_seats_at && Date.parse(target.next_seats_at)<=Date.now()?target.next_cycle:target.billing_cycle)===choice.cycle);
    const awaiting=target?.id===d.w.id && (b.pending_plans || []).includes(plan.plan) || (target?.kind==='Personal' && plan.plan==='Family' && b.pending_new_family);
    const closed=free?!isCurrent && !plan.available:!canSubscribe(target,plan);
    const showAnnual=!closed && annualOnly(plan.plan,choice.cycle);
    const annualPrice=showAnnual && rowsFor(b,plan.plan,'Annual',choice.currency)[0];
    const notice=showAnnual?planComparison.annualNotice.price:
      closed && (free || rowsFor(b,plan.plan).length)?'Unavailable':!free && !price?'Coming soon':'';
    const tag=awaiting?'Awaiting approval':isCurrent?'Current plan':'';
    const canBuy=!free && !notice && target && !target.suspended && !awaiting;
    const purchaseLabel=firstPersonalUpgrade(target,plan.plan)?'Upgrade to Personal':target?.kind===plan.plan?'Renew plan':plan.plan==='Family'?'Start Family plan':'Choose plan';
    const label=awaiting?'Awaiting approval':notice || (free?isCurrent?'Current plan':'Included on Personal':purchaseLabel);
    const included=(!closed?(annualPrice || price)?.included_seats:null) ?? plan.included_seats;
    const extraPrice=closed?null:business && price?.term_seat_price!=null?money(price.term_seat_price,choice.currency)+' / '+(choice.cycle==='Annual'?'year':'month'):price?.monthly_seat_price!=null?money(price.monthly_seat_price,choice.currency)+' / month':null;
    const features=planComparison.featureRows(plan.plan,plan.features,plan.display_features).map(({label,available,scope})=>
      '<li><span class="'+(available?'yes':'no')+'" role="img" aria-label="'+(available?'Included':'Not included')+'">'+
      (available?'✓':'×')+'</span> '+safe(label)+(scope?'<small class="bl-feature-scope">'+safe(scope)+'</small>':'')+'</li>').join('');
    const instructions=canBuy?'<p class="bl-plan-activation" id="billing-activation-'+safe(plan.plan)+'">'+safe(planComparison.paidActivation)+'</p>':'';
    const choiceAttrs='data-plan="'+safe(plan.plan)+'"'+(notice && !awaiting?' hidden':'')+(canBuy?' aria-describedby="billing-activation-'+safe(plan.plan)+'"':'');
    const rate=notice?'<strong>'+safe(notice)+'</strong>':'<strong>'+safe(money(free?0:price.amount,choice.currency))+'</strong><small> / '+(choice.cycle==='Annual'?'year':'month')+'</small>';
    const explanation=showAnnual?'<p>'+safe(planComparison.annualNotice.term)+'</p>':'';
    const switchPeriod=annualPrice?button(planComparison.annualNotice.action,'view-annual'):'';
    return '<article class="bl-plan '+(awaiting?'waiting':isCurrent?'current':notice && !showAnnual?'closed':'')+'"><header>'+eyebrow(free?'Personal':plan.plan)+(tag?badge(tag,isCurrent):'')+'</header><h3>'+safe(plan.title)+'</h3><p>'+safe(plan.description)+'</p><div class="bl-price">'+rate+explanation+'</div><dl class="bl-plan-limits">'+fact('Included people',included??'Not configured')+fact('Payment items',plan.item_limit??'Unlimited')+(extraPrice?fact('Extra person',extraPrice):'')+'</dl><ul class="bl-features">'+features+'</ul><footer>'+instructions+switchPeriod+button(label,'choose',choiceAttrs,!canBuy,isCurrent && canBuy)+(business && activeBusinesses(d).length?button('Go to active business workspace','go-business'):'')+'</footer></article>';
  }
  function catalogue(d) {
    const options=optionsFor(d),b=d.billing,target=comparisonTarget(d);
    const codes=uniq([options.currency,...rowsFor(b).map(p=>p.currency)]).sort();
    return '<section class="bl-section bl-catalog">'+heading('Compare plans','Subscription plans','Viewing your '+(target?.kind || d.w.kind).toLowerCase()+' workspace. Each workspace has its own subscription.')+
      '<p>'+safe(planComparison.reportsTrial)+'</p>'+
      '<p>'+safe(planComparison.cashbookTrial)+'</p>'+
      '<div class="bl-controls"><div class="bl-toggle" role="group" aria-label="Billing period">'+['Monthly','Annual'].map(c=>button(c,'cycle','data-cycle="'+c+'" aria-pressed="'+(options.cycle===c)+'"')).join('')+'</div><label>Currency<select data-billing-currency>'+codes.map(c=>opt(c,options.currency)).join('')+'</select></label><p>Showing '+safe(options.cycle)+' prices in '+safe(options.currency)+'.</p></div><div class="bl-plan-grid">'+(b.catalog||[]).map(p=>planCard(d,p,options)).join('')+'</div></section>';
  }
  function ownerHistory(d) {
    const b=d.billing;
    const list=(b.history||[]).map(h=>'<article class="bl-inset"><strong>'+safe(h.plan)+'</strong><small>'+safe([purchaseName(h.purchase_type),h.reason,h.cycle,date(h.started_at),h.status || (h.started_at && Date.parse(h.started_at)>Date.now()?'Scheduled':h.paid_through && Date.parse(h.paid_through)<=Date.now()?'Expired':'Active'),h.paid_through?'Through '+date(h.paid_through):'No expiry'].filter(Boolean).join(' · '))+'</small></article>').join('');
    return '<section class="bl-disclosures"><details data-billing-history><summary>Payment review history</summary><div data-invoice-list>'+invoiceList(b)+'</div></details><details><summary>Plan history</summary>'+ (list || '<h3>No plan history</h3>')+'</details></section>';
  }
  function invoiceFacts(i) {
    return [ ['Invoice',i.id],['Purchase',purchaseName(i.purchase_type)],['Seats',i.seats],['Billing period',i.cycle],
      ['Submitted',date(i.created_at)],['Payment date',i.payment_date && date(i.payment_date)],['Payment method',i.method],
      ['Name on payment',i.payer_name],['Reference',i.reference],['Term (UTC)',i.term_end && (date(i.term_start)+' – '+date(i.term_end))],['Review reason',i.review_reason],['Receipt',i.receipt]
    ].filter(([,v])=>v!=null && v!=='').map(([k,v])=>fact(k,v)).join('');
  }
  function canSubmitDraft(b,i) {
    if (i.status!=='Awaiting payment') return false;
    if (i.purchase_type!=='new' && !(i.plan==='Personal' && b.plan==='Free')) return true;
    return b.catalog?.some(p=>p.plan===i.plan && p.available===true) &&
      rowsFor(b,i.plan,i.cycle,i.currency).some(p=>p.id===i.price_id);
  }
  function invoiceList(b) {
    if(b.invoiceError)return '<p role="alert">'+safe(b.invoiceError)+'</p>'+button('Retry','page','data-page="'+b.invoicePage+'"');
    if(!b.invoices)return '<p role="status">Loading payment requests…</p>';
    if(!b.invoices.length)return '<h3>No payment requests</h3>';
    const start=b.invoicePage*invoicePageSize+1;
    return b.invoices.map(i=>'<article class="bl-invoice"><header class="bl-split"><strong>'+safe(i.plan)+' · '+safe(money(i.amount,i.currency))+'</strong>'+badge(i.status,i.status==='Approved')+'</header><dl class="bl-invoice-facts">'+invoiceFacts(i)+'</dl><div class="bl-actions">'+
      (i.receipt && i.status==='Approved'?button('Print / Save receipt PDF','receipt','data-id="'+safe(i.id)+'"'):'')+
      (canSubmitDraft(b,i) ? i.currency==='USD' && minorUnits(i.amount,i.currency)>0n
        ? button('Get a current quote','requote','data-id="'+safe(i.id)+'"')
        : useCheckout() ? button('Resume payment','resume-invoice','data-id="'+safe(i.id)+'"')
        : '<button type="button" data-invoice="'+safe(i.id)+'" data-payment-required="'+(minorUnits(i.amount,i.currency)>0n)+'">Submit payment reference</button>' : '')+
      (i.proof_path?button('View proof','proof','data-id="'+safe(i.id)+'"'):'')+'</div></article>').join('')+
      '<nav class="bl-page" aria-label="Billing history pages">'+button('Previous','page','data-page="'+(b.invoicePage-1)+'"',b.invoicePage===0)+'<span>'+start+'–'+(start+b.invoices.length-1)+' of '+b.invoiceTotal+'</span>'+button('Next','page','data-page="'+(b.invoicePage+1)+'"',start+b.invoices.length>b.invoiceTotal)+'</nav>';
  }
  function loadInvoices(d,page=0) {
    const b=d.billing;
    if(b.fetching)return b.fetching;
    b.fetching=(async()=>{
      try { Object.assign(b,await invoicePage(d.w.id,page),{invoiceError:null}); }
      catch(e) { b.invoiceError=e.message; }
      finally { b.fetching=null; }
      if(data===d && document.querySelector('[data-billing-root]')?.dataset.billingRoot===d.w.id) {
        const node=document.querySelector('[data-invoice-list]');
        if(node)node.innerHTML=invoiceList(b);
      }
    })();
    return b.fetching;
  }
  function availability(d,action) {
    const b=d.billing,prices=rowsFor(b,d.w.kind);
    if(!owned(d.w))return 'The workspace owner manages this subscription.';
    if(b.status==='Suspended')return 'An administrator must restore this workspace before billing changes.';
    if(b.has_pending)return 'A payment is awaiting review.';
    if(b.next_seats_at && Date.parse(b.next_seats_at)>Date.now())return 'A renewal is scheduled for '+date(b.next_seats_at)+'.';
    if(action==='seats') {
      if(b.status!=='Active')return 'Renew the subscription before adding places.';
      if(b.seats>=100)return 'Place limit reached.';
      if(!b.cycle || !b.started_at || !b.paid_through || !rowsFor(b,d.w.kind,b.cycle,b.currency).some(p=>p.monthly_seat_price!=null || d.w.kind==='Business' && p.term_seat_price!=null))return 'Additional places are unavailable for this billing period and currency.';
    }
    return prices.length?'':'No billing price has been published.';
  }
  // Only an owner quote for the explicitly selected country can supply a destination.
  function offeredMethods(q,country) {
    if (!country || q.payment_country!==country || q.currency!=='USD' || !Array.isArray(q.payment_methods)) return [];
    return q.payment_methods.filter(m=>m && m.country===country && Object.hasOwn(methodLabels,m.key) &&
      methodLabels[m.key]===m.label && m.details && typeof m.details==='object');
  }
  function paymentSummary(d) {
    if (!owned(d.w)) return '';
    return '<section class="bl-card"><h2>Manual payment and review</h2>'+
      '<p>Choose the country you’re paying from on your quote to see payment options or request instructions from Finance. After paying, submit your reference for review.</p></section>';
  }
  function business(d) {
    const b=d.billing,owner=owned(d.w);
    const renew=availability(d,'renew'),seats=availability(d,'seats');
    if(owner && !b.invoices && !b.invoiceError)queueMicrotask(()=>{if(data===d)void loadInvoices(d);});
    const rows=[['Activation date',b.started_at?date(b.started_at):'Not recorded'],['Billing cycle',b.cycle || 'Not recorded'],['Paid through',b.paid_through?date(b.paid_through):'No expiry'],['Time remaining',remaining(b.paid_through).label],['Current seats',owner?b.seats+' purchased · '+b.used+' used or reserved':b.seats],...(owner && b.next_seats_at?[['Scheduled seats',b.next_seats+' from '+date(b.next_seats_at)]]:[])];
    return heading('Plan & access','Subscription & Billing','Subscription dates, status, and renewal access.','h1')+'<section class="bl-section">'+heading('Plan & access','Subscription & Billing','Business subscription ownership, billing cycle, access state, and renewal date.')+accessNotice(d)+'<div class="bl-business-grid"><article class="bl-card">'+eyebrow('Current access')+'<header class="bl-split"><h2>'+safe(b.plan)+'</h2>'+badge(b.status,b.status==='Active')+'</header><dl class="bl-rows">'+rows.map(([k,v])=>fact(k,v)).join('')+'</dl></article><article class="bl-card">'+eyebrow('Owner billing')+'<h2>Plan and capacity</h2><p>'+safe(renew || 'Renew your term or request additional seats.')+'</p><div class="bl-actions">'+button('Renew subscription','renew','',!!renew,true)+button('Purchase more seats','seats','',!!seats)+button('Refresh status','refresh')+'</div>'+(seats && seats!==renew?'<small>'+safe(seats)+'</small>':'')+'</article></div></section>'+
      paymentSummary(d)+(owner?'<section class="bl-card">'+eyebrow('Invoices and receipts')+'<h2>Billing history</h2><div data-invoice-list>'+invoiceList(b)+'</div></section>':'');
  }
  function render(d) {
    if(!d?.billing || !d.w || d.billing.id!==d.w.id || d.userId!==session?.user?.id)return '';
    const owner=owned(d.w),b=d.billing;
    const selectedPrice=new URLSearchParams(location.search).get('price');
    const external=rowsFor(b).find(p=>p.id===selectedPrice);
    const key=session.user.id+'/'+d.w.id+'/'+selectedPrice;
    if(owner && external && publicIntentKey!==key) {
      publicIntentKey=key;
      queueMicrotask(()=>{if(data===d && document.querySelector('[data-billing-root]'))void open('choose',d.w.id,external.plan,external.id).catch(e=>notify(e.message));});
    }
    const contents=d.w.kind==='Business'?business(d):
      '<header class="bl-split bl-heading">'+heading('Subscription','Plan and billing','Your selected workspace, billing dates and other plans.','h1')+
      '<div class="bl-actions">'+(owner?button('Submit payment','pay','',b.status==='Suspended' || !purchasePlans(b,d.w).length,true):'')+
      button('Refresh status','refresh')+'</div></header>'+
      selected(d)+accessNotice(d)+paymentSummary(d)+ownPlans(d)+freePanel(d)+catalogue(d)+(owner?ownerHistory(d):'');
    return '<div class="bl-workspace" data-billing-root="'+safe(d.w.id)+'">'+contents+'</div>';
  }
  function showDialog(title,body) {
    if(dlg.open)dlg.close();
    modal(title,body);
  }
  function showEmailLink(d,params) {
    const {w,billing:b}=d;
    if (data!==d || !owned(w) || b.role!=='Owner' || params.get('workspace')!==w.id) return;
    if (params.has('review')) {
      const review=b.linkedReview;
      if (!review || review.id!==params.get('review') || review.status!=='Declined') return;
      return showDialog('Payment declined','<div class="bl-workspace"><div><strong>'+displayText(review.workspace_name||w.name)+
        '</strong><p>'+safe(review.plan)+' · '+safe(money(review.amount,review.currency))+'</p></div>'+
        '<aside class="bl-notice"><strong>Reason for declining</strong><p class="bl-instructions">'+
        displayText(review.review_reason || 'Contact the billing team with your invoice number.')+'</p></aside>'+
        '<dl class="bl-invoice-facts">'+invoiceFacts({...review,review_reason:null})+'</dl>'+
        '<p>If you have already paid, check with the billing team before paying again.</p>'+
        button('View payment history','history','',false,true)+'</div>');
    }
    const row=b.linkedReceipt;
    if (params.has('receipt')) {
      if (!row || row.receipt!==params.get('receipt')) return;
      return showDialog('Payment receipt','<div class="bl-workspace"><div><strong>'+displayText(row.workspace_name||w.name)+
        '</strong><p>'+safe(row.plan)+' · '+safe(money(row.amount,row.currency))+' · Approved</p></div>'+
        '<dl class="bl-invoice-facts">'+invoiceFacts(row)+'</dl>'+
        button('Print / Save receipt PDF','receipt','data-id="'+safe(row.id)+'"',false,true)+'</div>');
    }
    const current=Date.parse(b.paid_through)===Date.parse(params.get('expires')) && b.plan===w.kind;
    const price=rowsFor(b,w.kind,b.cycle,b.currency)[0];
    const reason=!current ? 'The subscription has changed since this reminder was sent. Check the current paid-through date before paying.'
      : availability(d,'renew') || (!price && 'The previous billing period or currency is unavailable. Check the current plans before paying.');
    if (reason) return showDialog('Subscription update','<p>'+safe(reason)+'</p><button data-close>View subscription</button>');
    // Only open the existing manual quote. Nothing is submitted by following a link.
    return open('renew',w.id,w.kind,price.id).catch(error=>{
      if (data!==d) return;
      const alert=dlg.querySelector('[data-billing-error]');
      if (dlg.open && alert) alert.textContent=error.message;
      else notify(error.message);
    });
  }
  const effectivePlan = (i,w) => i.checkout?.business_order===true?'new':i.mode==='seats'?'seats':w.kind===i.plan?'renew':'new';
  function draftArgs(i) {
    return {p_workspace:i.workspace.id,p_price:i.price?.id,p_purchase:effectivePlan(i,i.workspace),
      p_seats:Number(i.seats),p_name:i.name.trim() || null};
  }
  function titleFor(i) {
    if(i.mode==='seats') return i.plan==='Family'?'Buy more places':'Purchase more seats';
    if(i.checkout?.business_order)return 'Start a Business plan';
    if(i.workspace.kind==='Business')return 'Renew subscription';
    if(firstPersonalUpgrade(i.workspace,i.plan))return 'Upgrade to Personal';
    return effectivePlan(i,i.workspace)==='new'?'Start a '+i.plan+' plan':'Submit payment for review';
  }
  const includedSeats = i => i.price?.included_seats ?? i.billing.catalog.find(p=>p.plan===i.plan)?.included_seats ?? 1;
  function intentControls(i) {
    const b=i.billing, shared=i.plan!=='Personal',business=i.workspace.kind==='Business',extra=i.mode==='seats';
    const plans=purchasePlans(b,i.workspace);
    const cycles=uniq(rowsFor(b,i.plan).map(p=>p.cycle)),codes=uniq(rowsFor(b,i.plan,i.cycle).map(p=>p.currency));
    const next=effectivePlan(i,i.workspace)==='new';
    return (!business && !extra?'<label>Plan<select name="plan">'+plans.map(p=>opt(p,i.plan)).join('')+'</select></label>':'')+
      '<label>'+(business?'Billing cycle':'Billing period')+'<select name="cycle"'+(extra?' disabled':'')+'>'+cycles.map(c=>opt(c,i.cycle)).join('')+'</select></label>'+
      (next?'<label>'+i.plan+' name<input name="workspaceName" required maxlength="100" value="'+safe(i.name)+'"></label>':'')+
      (shared?'<label>'+(extra?(business?'Additional seats':'Additional places'):business?'Total seats for next term':'Total people on this '+i.plan+' plan')+
        '<input type="number" name="seats" min="'+(extra?1:Math.max(includedSeats(i),next?1:b.used || 1))+'" max="'+(extra?100-b.seats:100)+'" step="1" required value="'+safe(i.seats)+'">'+
        (next && i.plan==='Family'?'<small>Include the Family Head in your total.</small>':'')+'</label>':'')+
      '<label>Currency<select name="currency"'+(extra?' disabled':'')+'>'+codes.map(c=>opt(c,i.currency)).join('')+'</select></label>'+
      (!i.forward && !business && !extra?'<label>Amount due<input readonly name="amount" value="'+(i.quote?safe(money(i.quote.amount,i.currency)):'Get an exact quote')+'"></label>':'');
  }
  function normalize(i,resetSeats=false) {
    const prices=rowsFor(i.billing,i.plan);
    if(!prices.some(p=>p.cycle===i.cycle))i.cycle=prices[0]?.cycle;
    const period=prices.filter(p=>p.cycle===i.cycle);
    if(!period.some(p=>p.currency===i.currency))i.currency=period[0]?.currency;
    i.price=period.find(p=>p.currency===i.currency);
    if(resetSeats)i.seats=i.mode==='seats'?1:Math.max(includedSeats(i),effectivePlan(i,i.workspace)==='renew'?i.billing.seats??1:1);
    if(i.plan==='Personal')i.seats=1;
  }
  // Workspace pages choose the subscription. Only the browser checks the
  // live quote, shows payment instructions and collects the payment proof.
  const onPhone=()=>true;
  const useCheckout=()=>onPhone() || document.body?.dataset?.surface==='workspace';
  const ticketPattern=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
  function ownerCurrent(d,user) {
    return d===data && !!user && session?.user?.id===user && d.userId===user && owned(d.w) &&
      (d.workspaceProfile||null)===(session.workspaceProfile||null) &&
      !d.w.suspended && d.billing?.role==='Owner' && d.billing.status!=='Suspended' &&
      session.appAccess?.customer===true && !session.appAccess.staff_mfa_required;
  }
  function selectPayment(i) {
    const phone=onPhone(),draft=i.draft;
    const controls=draft?'<dl class="bl-rows">'+fact('Plan',draft.plan+' · '+draft.cycle)+
      fact('Invoice amount',money(draft.amount,draft.currency))+'</dl>':
      '<div class="bl-fields" data-billing-controls>'+intentControls(i)+'</div>';
    const explanation=phone?'Your browser will open mushavobudget.com. If asked, sign in with this same account.':
      'Continue to the payment page to review the amount and payment instructions.';
    const text=draft?'Resume payment':titleFor(i);
    showDialog(eyebrow('Subscription checkout')+'<span data-billing-title>'+safe(text)+'</span>',
      '<form data-billing-purchase data-start-checkout><p class="bl-checkout-workspace">'+
      safe(i.workspace.name)+' · '+safe(i.workspace.kind)+'</p>'+controls+
      '<p class="bl-checkout-info">'+explanation+' No automatic charge. Access changes after approval.</p>'+
      '<p class="error" role="alert" data-billing-error></p><footer class="bl-actions">'+
      '<button type="submit" class="primary">'+(phone?'Continue in browser':'Continue to checkout')+'</button>'+
      '<button type="button" data-close>Cancel</button></footer></form>');
  }
  async function startCheckout(i,f) {
    if(!i?.forward || i.busy)return;
    requireIntent(i,f);
    const d=data,phone=onPhone();
    if(!ownerCurrent(d,i.userId))throw Error('Only the workspace owner can start checkout.');
    if(phone&&!globalThis.phoneCheckout?.open)throw Error('Could not open the browser. Please reopen the app and try again.');
    observe(i,f);
    const args=i.draft?{p_workspace:i.workspace.id,p_invoice:i.draft.id}:quoteArgs(i);
    if(!i.draft&&(!i.price||args.p_purchase==='new'&&!args.p_name))throw Error('Check the selected plan and workspace name.');
    const finish=globalThis.unsavedWork?.begin(f);
    const fields=Array.from(f.elements).filter(el=>!el.disabled);
    fields.forEach(el=>el.disabled=true);
    f.setAttribute('aria-busy','true');
    i.busy=true;
    try {
      const id=await rpc('start_browser_checkout',args);
      requireIntent(i,f);
      if(!ownerCurrent(d,i.userId)||typeof id!=='string'||!ticketPattern.test(id))
        throw Error('Checkout could not be verified. Reopen your subscription and try again.');
      if(phone) {
        await globalThis.phoneCheckout.open(id);
        finish?.(true);
        if(current(i,f))dlg.close();
      } else {
        finish?.(true);
        location.assign('/checkout/#handoff='+id);
      }
    } finally {
      finish?.();
      i.busy=false;
      f.removeAttribute('aria-busy');
      fields.forEach(el=>el.disabled=false);
    }
  }

  // The first subscription has no source workspace. Match the same signed-in
  // Business customer on both sides of the asynchronous handoff.
  let companyOpening=false;
  async function startCompany({price,seats,name,country=null}) {
    const buyer=session?.user?.id,form=document.querySelector('[data-form="company-start"]');
    const eligible=()=>separateBusiness() && buyer && session?.user?.id===buyer && session.access_token &&
      session.accountType==='business' && session.appAccess?.customer===true &&
      !session.appAccess.staff_mfa_required && !session.appAccess.staff_role &&
      globalThis.mushavoAccounts?.isCurrent(buyer) && form?.isConnected &&
      !data && isWorkspaceRoute() && !document.hidden && !window.phoneLock?.blocked?.();
    if(!eligible())throw Error('Sign in to your Business account to start checkout.');
    if(companyOpening)throw Error('Checkout is already opening.');
    if(!navigator.onLine)throw Error('Reconnect to open checkout.');
    const browser=window.Capacitor?.Plugins?.Browser;
    if(!window.Capacitor?.isNativePlatform?.() || !browser?.open)
      throw Error('Could not open the browser. Please reopen the app and try again.');
    companyOpening=true;
    try {
      const id=await rpc('start_company_checkout',{p_price:price,p_seats:seats,p_name:name,p_country:country});
      if(!eligible() || !navigator.onLine || typeof id!=='string' || id.length!==36 || !ticketPattern.test(id))
        throw Error('Check your account and start a new checkout.');
      // There is no source workspace yet. Keep renewals and seat purchases on
      // phoneCheckout, which independently verifies their current owner.
      try {await browser.open({url:'https://mushavobudget.com/checkout/#handoff='+id});}
      catch {throw Error('Could not open checkout. Try again or sign in at mushavobudget.com.');}
      return {opened:true};
    } finally {companyOpening=false;}
  }
  function checkoutStatus(d,h) {
    const approved=h.status==='Approved',pending=h.status==='In review';
    const title=approved?'Payment approved':pending?'Payment submitted for review':h.status==='Declined'?'Payment declined':'Payment status changed';
    const note=approved?'Open your subscription to check access and view your receipt.':
      pending?'Finance will check your payment. You can return to the app now. Your access will update after approval.':
      'Check billing history for the latest details. If you have already paid, contact Finance before paying again.';
    return '<section class="bl-workspace bl-checkout"><div class="bl-card" role="status">'+eyebrow('Subscription checkout')+
      '<h1>'+title+'</h1><p>'+safe(d.w.name)+' · '+safe(h.plan)+' · '+safe(h.cycle)+'</p>'+
      '<p>'+note+'</p><div class="bl-actions">'+(pending?button('Refresh status','checkout-refresh'):'')+
      button(h.business_order?'View Business orders':'Back to subscription','checkout-finish','',false,true)+'</div></div></section>';
  }
  async function checkout(d,h) {
    const host=document.getElementById('checkout-content');
    if(!host || !globalThis.browserCheckout || onPhone() || !ownerCurrent(d,d.userId) ||
      !h || h.workspace_id!==d.w.id || !ticketPattern.test(h.id) || !ticketPattern.test(h.request_id))
      throw Error('Sign in with the workspace owner account to continue.');
    intent=null;
    if(h.status&&h.status!=='Awaiting payment') {
      host.innerHTML=checkoutStatus(d,h);
      return;
    }
    const existing=h.status==='Awaiting payment';
    const price=rowsFor(d.billing,h.plan,h.cycle,h.currency).find(p=>p.id===h.price_id);
    const next=h.purchase_type==='new',extra=h.purchase_type==='seats';
    const i={workspace:d.w,billing:d.billing,scope:d,userId:d.userId,checkout:h,price,
      plan:h.plan,cycle:h.cycle,currency:h.currency,mode:extra?'seats':'choose',seats:h.requested_seats,
      country:h.payment_country||null,revision:0,requestId:h.request_id,name:h.name||'',notes:{}};
    if(existing ? !h.invoice_id || h.invoice_id!==h.request_id :
      !price || effectivePlan(i,d.w)!==h.purchase_type || !Number.isInteger(i.seats) ||
      i.seats<1 || i.seats>100 || (next&&!i.name.trim()))
      throw Error('The selection is no longer available. Open a new checkout from your subscription.');
    const detail=fact(next?'New workspace':'Workspace',next?i.name:d.w.name)+
      fact('Plan',i.plan+' · '+i.cycle)+fact('Currency',i.currency)+
      (i.plan!=='Personal'&&i.seats?fact(extra?'Additional places':'Total people',String(i.seats)):'');
    const draft=existing?'<section class="bl-quote"><h3>Existing invoice</h3><dl class="bl-rows">'+
      fact('Amount due',money(h.amount,h.currency))+'</dl><p>Submit the reference for this invoice only once.</p></section>'+
      '<div class="bl-fields">'+(minorUnits(h.amount,h.currency)>0n?'<label>Name on payment (person or company)<input name="payerName" required maxlength="160"></label>':'')+
      '<label>Payment reference<input name="reference" required minlength="2" maxlength="200"></label></div>':'';
    intent=i;
    host.innerHTML='<div class="bl-workspace bl-checkout"><header>'+eyebrow('Subscription checkout')+
      '<h1>'+safe(existing?'Resume payment':titleFor(i))+'</h1>'+
      '<p>Manual payment · No automatic charge. Finance reviews your payment before access changes.</p></header>'+
      '<section class="bl-card"><h2>Selected subscription</h2><dl class="bl-rows">'+detail+'</dl></section>'+
      '<form class="bl-card" data-billing-purchase data-web-checkout>'+
      (existing?draft:'<div data-billing-details><p role="status">Checking your quote…</p></div>'+
        '<div class="bl-actions">'+button('Refresh quote','quote')+'</div>')+
      '<p class="error" role="alert" data-billing-error></p><footer class="bl-actions">'+
      '<button class="primary" type="submit"'+(existing?'':' hidden')+'>Submit for review</button>'+
      button(h.business_order?'Back to Business':'Back to subscription','checkout-finish')+'</footer></form></div>';
    if(existing)return;
    const form=host.querySelector('[data-web-checkout]');
    form.querySelector('[data-billing-action=quote]').hidden=true;
    try {await getQuote(i,form);}
    catch(error) {
      if(!current(i,form))return;
      form.querySelector('[data-billing-details]').replaceChildren();
      form.querySelector('[data-billing-error]').textContent=error.message;
    }
  }
  async function checkBeforeSubmit(i,f) {
    requireIntent(i,f);
    const h=await rpc('read_browser_checkout',{p_id:i.checkout.id});
    requireIntent(i,f);
    if(h?.request_id!==i.requestId||h.workspace_id!==i.workspace.id ||
        (i.checkout.business_order && (h.business_order!==true || h.buyer_id!==i.userId)))
      throw Error('Checkout has changed. Reopen your subscription.');
    if(h.status!==i.checkout.status) {
      await globalThis.browserCheckout.refresh();
      return false;
    }
    return true;
  }
  async function submitted(i,f) {
    if(!current(i,f))return;
    if(i.checkout) {
      // Never leave another editable submit button after a confirmed write.
      document.getElementById('checkout-content').innerHTML=checkoutStatus(data,{...i.checkout,status:'In review'});
      intent=null;
      await globalThis.browserCheckout.refresh();
      return;
    }
    dlg.close();
    notify('Payment request submitted for review.');
    await workspace();
  }
  async function submitDraft(i,f) {
    if(i.busy)return;
    const finish=globalThis.unsavedWork?.begin(f),fields=Array.from(f.elements);
    i.busy=true;
    fields.forEach(el=>el.disabled=true);
    try {
      if(!await checkBeforeSubmit(i,f))return;
      await rpc('submit_invoice',{p_id:i.checkout.invoice_id,p_ref:f.elements.reference.value.trim(),
        p_payer_name:f.elements.payerName?.value.trim()||null});
      finish?.(true);
      await submitted(i,f);
    } finally {
      finish?.();
      fields.forEach(el=>el.disabled=false);
      i.busy=false;
    }
  }

  function showPurchase(i) {
    const body='<form data-billing-purchase><div class="bl-fields" data-billing-controls>'+intentControls(i)+'</div>'+
      '<div class="bl-actions"><button type="button" data-billing-action="quote">Get exact quote</button></div>'+
      '<div data-billing-details></div><p class="error" role="alert" data-billing-error></p><footer class="bl-actions"><button type="submit" class="primary" hidden>Submit for review</button><button type="button" data-close>Cancel</button></footer></form>';
    showDialog(eyebrow('Subscription payment')+'<span data-billing-title>'+safe(titleFor(i))+'</span>',body);
  }
  function destination(method) {
    if (!method) return '';
    const d=method.details;
    const lines=method.key==='bank_transfer'
      ? [['Bank',d.bank],['Account name',d.account_name],['Account number',d.account_number],['Branch',d.branch]]
      : ['ecocash','innbucks'].includes(method.key) ? [['Recipient',d.name],[method.label+' number',d.number]] : [];
    return '<div class="bl-destination"><strong>'+safe(method.label)+'</strong>'+
      (lines.length ? '<dl>'+lines.filter(([,value])=>value).map(([label,value])=>fact(label,value)).join('')+'</dl>'
        : '<p class="bl-instructions">'+displayText(d.instructions)+'</p>')+
      (d.note ? '<p class="bl-instructions">'+displayText(d.note)+'</p>' : '')+'</div>';
  }
  function methodSelector(list,chosen) {
    return '<div class="bl-method"><label>Payment method<select name="method" data-select-payment required aria-controls="bl-destination">'+
      '<option value="">Choose a payment method</option>'+list.map(m=>opt(m.label,chosen)).join('')+'</select></label>'+
      '<div id="bl-destination" data-payment-destination aria-live="polite" aria-atomic="true">'+
      destination(list.find(m=>m.label===chosen))+'</div>'+
      '<p>Pay outside Mushavo Budget, then enter your payment details below.</p></div>';
  }
  function countrySelector(i) {
    return '<div class="bl-country"><label>Paying from<select name="paymentCountry" autocomplete="off" required aria-controls="bl-payment-options">'+
      '<option value="">Choose a country</option>'+paymentCountryOptions(i.country)+'</select></label></div>';
  }
  const requestReceived='Finance received the request and can reply to your account email.';
  function requestInstructions(i) {
    return '<div class="bl-finance">'+(i.requested ? '<p role="status">'+requestReceived+'</p>' :
      '<p>Ask Finance how to pay from '+safe(paymentCountryName(i.country))+'. Finance can see your account email, payment country and selected plan.</p>'+
      button('Request instructions from Finance','request-instructions','',false,true)+'<p role="status" data-request-status></p>')+'</div>';
  }
  function quoteFields(i,q,f) {
    const extra=i.mode==='seats',b=i.billing,business=i.workspace.kind==='Business',shared=i.plan!=='Personal';
    const amounts=(v)=>money(v,q.currency);
    const positive=minorUnits(q.amount,q.currency)>0n;
    const extraCharge=extra?null:decimalAmount(minorUnits(q.amount,q.currency)-minorUnits(q.base_amount,q.currency),q.currency);
    const entries=extra?[
      [business?'Business plan':'Family plan',q.plan],['Current places → after approval',q.current_seats+' → '+(Number(q.current_seats)+Number(i.seats))],
      ...(business?[['Current term',date(q.term_start)+' – '+date(q.term_end)],['Full-term price per seat',amounts(q.term_seat_price)]]:[['Current billing month',date(q.billing_month_start)+' – '+date(q.billing_month_end)],['Full months remaining',q.full_months],['Monthly price per additional place',amounts(q.monthly_seat_price)]]),
      ['Existing renewal date',date(q.term_end)],['Due now',amounts(q.amount)]
    ]:[
      ['Term',date(q.term_start)+' – '+date(q.term_end)],...(shared?[['Total people',i.seats],['Included people',q.included_seats]]:[]),
      ['Base plan',amounts(q.base_amount)],...(shared?[['Additional people',Math.max(0,Number(i.seats)-q.included_seats)+' · '+amounts(extraCharge)]]:[]),
      ['Amount due',amounts(q.amount)]];
    if(extra && business)entries.push(['Total to pay',amounts(q.amount)]);
    const list=offeredMethods(q,i.country);
    const needsCountry=positive && !i.country;
    const needsInstructions=positive && i.country && !list.length;
    const instructions=positive ? countrySelector(i)+'<div id="bl-payment-options">'+
      (needsCountry ? '' : needsInstructions ? requestInstructions(i) : methodSelector(list,i.notes.method))+'</div>' : '';
    const summary='<section class="bl-quote">'+eyebrow('Invoice summary')+'<h3>Review your quote</h3><dl class="bl-rows">'+entries.map(([k,v])=>fact(k,v)).join('')+'</dl>'+instructions+'<small>Quote expires '+safe(new Date(q.expires_at).toLocaleString())+'</small></section>';
    const offlineMethod=needsInstructions ? '<label>Payment method<select name="method" required><option value="Other">Arranged with Finance</option></select></label>' : '';
    const fields='<div class="bl-fields">'+(positive?'<label>Name on payment (person or company)<input name="payerName" required maxlength="160" value="'+safe(i.notes.payerName || '')+'"></label>'+offlineMethod+
      '<label>Payment date<input type="date" name="paymentDate" required max="'+safe(today())+'" value="'+safe(i.notes.paymentDate || today())+'"></label><label>Payment reference<input required minlength="2" maxlength="200" name="reference" value="'+safe(i.notes.reference || '')+'"></label><label>Proof of payment (optional)<input name="proof" type="file" aria-describedby="billing-proof-audience" accept="image/jpeg,image/png,image/webp,application/pdf"><small id="billing-proof-audience">JPG, PNG, WebP or PDF up to 10 MiB. You and authorised Finance or Super Admin staff can view proof attached to this invoice.</small></label>':'')+
      '<label class="bl-full">Notes (optional)<textarea name="notes" maxlength="2000">'+safe(i.notes.notes || '')+'</textarea></label></div>';
    const existingProof=f.elements.proof;
    const deferReference=needsInstructions && !i.alreadyPaid;
    f.querySelector('[data-billing-details]').innerHTML=summary+
      '<div data-reference-fields>'+(needsCountry?'':deferReference?button('I’ve already paid','paid-reference'):fields)+'</div>';
    if(f.elements.proof && existingProof?.files[0])f.elements.proof.replaceWith(existingProof);
    f.querySelector('[data-billing-action=quote]').hidden=true;
    if(f.elements.amount)f.elements.amount.value=amounts(q.amount);
    const submit=f.querySelector('[type=submit]');
    submit.hidden=needsCountry || deferReference;
    submit.textContent=positive?business?'Submit for admin review':extra?'Submit payment for review':'Submit for review':extra && !business?'Request free remaining days':'Request no-charge admin approval';
  }
  function observe(i,f) {
    for(const k of ['payerName','method','paymentDate','reference','notes'])if(f.elements[k])i.notes[k]=f.elements[k].value;
    if(f.elements.workspaceName)i.name=f.elements.workspaceName.value;
    if(f.elements.seats)i.seats=f.elements.seats.value;
  }
  function invalidate(i,f) {
    ++i.revision;
    i.alreadyPaid=false;
    i.requested=false;
    i.country=null;
    delete i.notes.method;
    i.quote=null;
    if(!i.checkout)i.requestId=crypto.randomUUID();
    f.querySelector('[data-billing-details]').replaceChildren();
    f.querySelector('[type=submit]').hidden=true;
    f.querySelector('[data-billing-action=quote]').hidden=false;
    if(f.elements.amount)f.elements.amount.value='Get an exact quote';
    f.querySelector('[data-billing-error]').textContent='';
  }
  const current = (i,f) => intent===i && session?.user?.id===i.userId && data?.w?.id===i.workspace.id &&
    i.forward===true && !i.checkout && owned(data.w) && data.userId===i.userId && data.billing===i.billing && i.billing.role==='Owner' && dlg.open && f.isConnected;
  const quoteArgs=i=>({...draftArgs(i),p_country:i.country || null});
  async function quoteFor(i) {
    if(!purchasePlans(i.billing,i.workspace).includes(i.plan) || !rowsFor(i.billing,i.plan,i.cycle,i.currency).includes(i.price))
      throw Error('This plan or price is unavailable. Refresh your subscription details.');
    const args=quoteArgs(i);
    try {
      const result=await rpc('billing_quote',args);
      if(i.checkout?.business_order && (result?.business_order!==true || result.buyer_id!==i.userId ||
        result.workspace_id!==null || result.purchase_type!=='new' || result.plan!=='Business' ||
        result.cycle!=='Annual' || result.price_id!==args.p_price || result.name!==args.p_name ||
        result.seats!==args.p_seats || result.currency!==i.currency))throw Error('Check the selected Business offer and reopen checkout.');
      return result;
    } catch(error) {
      // An older installation can quote the price only. Never show its unscoped
      // instructions or receiving details, even after a country is selected.
      if(i.checkout?.business_order || error.code!=='PGRST202')throw error;
      const {p_country,...legacy}=args;
      return rpc('billing_quote',legacy);
    }
  }
  function checkCountry(i,q) {
    if(Object.hasOwn(q,'payment_country') && q.payment_country!==(i.country || null) && minorUnits(q.amount,q.currency)>0n)
      throw Error('The payment country could not be confirmed. Please get a new quote.');
  }
  async function getQuote(i,f) {
    observe(i,f);
    for(const field of f.querySelectorAll('[data-billing-controls] input,[data-billing-controls] select'))if(!field.reportValidity())return;
    if(!i.price)throw Error('This price is unavailable.');
    const version=++i.revision;
    try {
      const q=await quoteFor(i);
      if(!current(i,f) || version!==i.revision)return;
      checkCountry(i,q);
      const focusCountry=f.elements.paymentCountry===document.activeElement;
      i.quote=q;
      quoteFields(i,q,f);
      if(focusCountry)f.elements.paymentCountry?.focus({preventScroll:true});
    } catch(error) {
      if(!current(i,f) || version!==i.revision)return;
      f.querySelector('#bl-payment-options')?.replaceChildren();
      f.querySelector('[data-billing-action=quote]').hidden=false;
      throw error;
    }
  }
  function changeCountry(i,f,code) {
    i.country=code || null;
    i.quote=null;
    i.requested=false;
    i.alreadyPaid=false;
    i.notes={};
    if(!i.checkout)i.requestId=crypto.randomUUID();
    f.querySelector('[data-reference-fields]').replaceChildren();
    f.querySelector('#bl-payment-options').innerHTML='<p role="status">Checking payment options…</p>';
    f.querySelector('[data-billing-error]').textContent='';
    f.querySelector('[type=submit]').hidden=true;
    f.querySelector('[data-billing-action=quote]').hidden=true;
    void getQuote(i,f).catch(error=>{if(current(i,f))f.querySelector('[data-billing-error]').textContent=error.message;});
  }
  async function askFinance(i,f,a) {
    requireIntent(i,f);
    const quote=i.quote;
    if(!quote || !i.country || i.requested || i.busy || i.payload || offeredMethods(quote,i.country).length)return;
    a.disabled=true;
    const paid=f.querySelector('[data-billing-action=paid-reference]');
    if(paid)paid.disabled=true;
    const status=f.querySelector('[data-request-status]');
    status.textContent='Sending request…';
    try {
      const result=await rpc('request_payment_instructions',quoteArgs(i));
      if(!current(i,f) || quote!==i.quote || !a.isConnected)return;
      if(result?.requested!==true)throw Error('Request not confirmed.');
      i.requested=true;
      status.textContent=requestReceived;
      a.hidden=true;
    } catch(error) {
      if(!current(i,f) || quote!==i.quote || !a.isConnected)return;
      if(error.code==='PT400') {
        // Finance may have published a method since this quote was issued.
        changeCountry(i,f,i.country);
        return;
      }
      status.textContent=error.code==='PT429' || error.status===429
        ? 'You can make four new requests per hour. Please try again later.'
        : 'We could not confirm your request. Try again or contact support before paying.';
      a.disabled=false;
    } finally {
      if(paid)paid.disabled=false;
    }
  }
  function comparableQuote(q) {
    // A live new term may start a few seconds later. Monetary values remain exact.
    return JSON.stringify([q.price_id,q.currency,q.plan,q.cycle,q.purchase_type,q.name,q.seats,q.included_seats,q.current_seats,
      q.amount,q.base_amount,q.monthly_seat_price,q.term_seat_price,q.full_months,q.term_start?.slice(0,10),q.term_end?.slice(0,10),
      q.billing_month_start?.slice(0,10),q.billing_month_end?.slice(0,10),q.instructions,q.payment_country,q.payment_methods]);
  }
  function requireIntent(i,f) {
    if(!current(i,f))throw Error('The selected workspace changed. Open a new quote in your current workspace.');
  }
  async function submit(i,f) {
    if(!i || !current(i,f))return;
    if(i.forward)return startCheckout(i,f);
    if(onPhone())throw Error('Continue in your browser to submit this payment.');
    if(i.checkout?.invoice_id)return submitDraft(i,f);
    if(!i.quote || i.busy || f.querySelector('[data-billing-action="paid-reference"]'))return;
    if(minorUnits(i.quote.amount,i.quote.currency)>0n && (!i.country || f.elements.paymentCountry?.value!==i.country))return;
    observe(i,f);
    if(f.elements.reference?.value.trim())i.alreadyPaid=true;
    const sent=i.payload;
    i.busy=true;
    f.setAttribute('aria-busy','true');
    const locked=Array.from(f.elements).filter(field=>!field.disabled && !field.matches('[data-close]'));
    const file=f.elements.proof?.files[0];
    locked.forEach(field=>field.disabled=true);
    const finish=globalThis.unsavedWork?.begin(f);
    try {
      if(i.checkout && !await checkBeforeSubmit(i,f))return;
      let payload=sent;
      if(!payload) {
        const args=draftArgs(i);
        const fresh=await quoteFor(i);
        requireIntent(i,f);
        try {checkCountry(i,fresh);} catch(error) {invalidate(i,f);throw error;}
        const methodsChanged=fresh.payment_country!==i.quote.payment_country || JSON.stringify(fresh.payment_methods)!==JSON.stringify(i.quote.payment_methods);
        // A Business seat rate is prorated to the second. Its issued price stays locked
        // until expiry, but any destination change requires a new review immediately.
        const lockedRate=i.workspace.kind==='Business' && i.mode==='seats';
        if(Date.parse(i.quote.expires_at)<=Date.now() || methodsChanged || !lockedRate && comparableQuote(fresh)!==comparableQuote(i.quote)) {
          if(methodsChanged) {
            delete i.notes.method;
            i.alreadyPaid=false;
          }
          i.quote=fresh;quoteFields(i,fresh,f);
          if(methodsChanged && f.elements.method) f.elements.method.focus();
          throw Error('Your quote has been updated. Review the new details before submitting.');
        }
        const proof=file ? await uploadReceipt(f,'billing-proofs',i.userId+'/'+i.requestId,file) : null;
        requireIntent(i,f);
        const positive=minorUnits(i.quote.amount,i.quote.currency)>0n;
        payload={...args,p_quote:i.quote,p_id:i.requestId,p_payer_name:positive?i.notes.payerName.trim():null,p_method:positive?i.notes.method:null,p_date:positive?i.notes.paymentDate:null,p_ref:positive?i.notes.reference:null,p_proof:proof,p_notes:i.notes.notes || null};
        i.payload=payload;
      }
      await rpc('billing_submit',payload);
      finish?.(true);
      await submitted(i,f);
    } catch(error) {
      // Replay the identical request after an ambiguous transport failure.
      if(error.status && error.status<500) {
        i.payload=null;
        // An administrator may disable a destination while proof is being uploaded.
        if(current(i,f) && /payment instructions changed|currently available payment method|purchase is unavailable|plan or price is unavailable/i.test(error.message)) {
          invalidate(i,f);
        }
      }
      throw error;
    } finally {
      finish?.();
      i.busy=false;
      f.removeAttribute('aria-busy');
      for(const field of locked)if(!i.payload || field.type==='submit')field.disabled=false;
    }
  }
  async function open(action,id,requestedPlan,priceId,previous) {
    const startId=data?.w.id,subject=session?.user?.id;
    if(!startId || (id && startId!==id))return;
    const home=personal(data),w=data.w;
    let target=w;
    if(action==='new-family' || (action==='choose' && (!owned(w) || requestedPlan==='Personal' || requestedPlan==='Business' && w.kind!=='Business')))target=home;
    if(!target || !owned(target))return;
    if(target.id!==w.id || action==='new-family' && !document.querySelector('[data-billing-root]'))await switchToWorkspaceScreen(target.id,'Subscription');
    if(data?.w.id!==target.id || session?.user?.id!==subject)return;
    const d=data,b=d.billing || await load(target.id);
    if(data!==d || subject!==session?.user?.id)return;
    if(b.id!==d.w.id || b.role!=='Owner' || d.userId!==subject || !owned(d.w))return;
    d.billing=b;
    if(action==='new-family' && b.pending_new_family) {
      if(!document.querySelector('[data-billing-history]'))await switchToWorkspaceScreen(target.id,'Subscription');
      const history=document.querySelector('[data-billing-history]');
      if(history){history.open=true;history.scrollIntoView({block:'nearest'});history.querySelector('summary').focus();}return;
    }
    const choice=optionsFor(d), selectedPrice=rowsFor(b,requestedPlan).find(p=>p.id===priceId);
    if(priceId && !selectedPrice)throw Error('This price is unavailable. Refresh your subscription details.');
    const plans=purchasePlans(b,target);
    let plan=selectedPrice?.plan || requestedPlan || (action==='new-family'?'Family':target.kind);
    if(action==='pay' && !plans.includes(plan))plan=plans[0];
    if(!plans.includes(plan))throw Error('This plan is unavailable for the selected workspace.');
    if(b.status==='Suspended')throw Error('An administrator must restore this workspace before billing changes.');
    if(action==='seats' || target.kind==='Business' || target.kind==='Family' && plan==='Family') {
      const reason=availability(d,action);
      if(reason)throw Error(reason);
    }
    const i={workspace:target,billing:b,plan,mode:action,userId:subject,country:null,name:'',notes:{},revision:0,requestId:crypto.randomUUID(),
      cycle:selectedPrice?.cycle || (action==='seats'?b.cycle:choice.cycle),currency:selectedPrice?.currency || (action==='seats'?b.currency:choice.currency)};
    normalize(i,true);
    if(previous) {
      if(previous.purchase_type==='new')i.name=previous.workspace_name||'';
      const requested=previous.quote_snapshot?.requested_seats;
      if(Number.isInteger(requested))i.seats=requested;
    }
    intent=i;
    if(useCheckout()) {
      if(!ownerCurrent(d,subject))throw Error('Sign in with the workspace owner account.');
      i.forward=true;
      return selectPayment(i);
    }
    showPurchase(i);
    if(target.kind!=='Business' && effectivePlan(i,target)!=='new')await getQuote(i,dlg.querySelector('form'));
  }
  function redrawCatalog(d) {
    const old=document.querySelector('.bl-catalog');
    if(old)old.outerHTML=catalogue(d);
  }
  async function click(a) {
    const d=data,action=a.dataset.billingAction;
    if(!d?.w)return;
    if(action==='checkout-refresh')return globalThis.browserCheckout?.refresh();
    if(action==='checkout-finish')return globalThis.browserCheckout?.finish();
    if(action==='resume-invoice' && ownerCurrent(d,d.userId)) {
      const row=d.billing.invoices?.find(r=>r.id===a.dataset.id);
      if(!row||row.user_id!==d.userId||(row.workspace_id||row.source_workspace_id)!==d.w.id||
        !canSubmitDraft(d.billing,row))throw Error('This payment draft is no longer available.');
      intent={forward:true,workspace:d.w,billing:d.billing,userId:d.userId,draft:row,notes:{}};
      return selectPayment(intent);
    }
    if(action==='quote') {
      const f=a.closest('form');
      f.querySelector('[data-billing-error]').textContent='';
      return getQuote(intent,f);
    }
    if(action==='request-instructions')return askFinance(intent,a.closest('form'),a);
    if(action==='paid-reference') {
      const f=a.closest('form');
      requireIntent(intent,f);
      intent.alreadyPaid=true;
      quoteFields(intent,intent.quote,f);
      f.elements.payerName.focus();
      return;
    }
    if(action==='cycle' || action==='view-annual') {
      const annual=action==='view-annual';
      optionsFor(d).cycle=annual?'Annual':a.dataset.cycle;
      redrawCatalog(d);
      if(annual) {
        const card=document.querySelector('.bl-plan [data-billing-action="choose"][data-plan="Business"]')?.closest('article');
        card?.scrollIntoView({block:'nearest'});
        card?.querySelector('button:not([disabled]):not([hidden])')?.focus({preventScroll:true});
        return;
      }
      document.querySelector('.bl-toggle [aria-pressed="true"]')?.focus({preventScroll:true});return;
    }
    if(action==='remove-item' || action==='confirm-remove') {
      if(!a.isConnected || !canSelect(d,d.billing.catalog?.find(p=>p.plan==='Free')?.item_limit))return;
      const bill=d.billing.free_items?.find(p=>p.id===a.dataset.id && !p.active);
      if(!bill || !owned(d.w) || d.w.kind!=='Personal' || a.dataset.workspaceId && a.dataset.workspaceId!==d.w.id)return;
      if(action==='remove-item') {
        showDialog('Delete '+displayText(bill.name)+'?','<p>This removes the payment from your schedules. Previous installments stay in your payment history.</p><div class="bl-actions">'+button('Delete payment','confirm-remove','data-workspace-id="'+safe(d.w.id)+'" data-id="'+safe(bill.id)+'"')+'<button type="button" data-close>Cancel</button></div>');
      } else {
        a.disabled=true;
        const finish=globalThis.unsavedWork?.begin();
        changingSchedules.add(d);
        try {await rpc('remove_free_payment',{p_workspace:d.w.id,p_bill:bill.id});if(data===d){dlg.close();notify('Payment removed from your schedules.');await workspace();}}
        finally {changingSchedules.delete(d);finish?.();a.disabled=false;}
      }
      return;
    }
    if(action==='refresh') {
      if(!navigator.onLine)return notify('Reconnect to refresh your plan.');
      if(globalThis.unsavedWork?.hasPending())return notify('Save your changes before refreshing your plan.');
      return workspace();
    }
    if(action==='requote' && owned(d.w)) {
      const row=d.billing.invoices?.find(i=>i.id===a.dataset.id && i.status==='Awaiting payment');
      if(!row || (row.workspace_id||row.source_workspace_id)!==d.w.id || row.user_id!==session.user.id)return;
      const price=rowsFor(d.billing,row.plan,row.cycle,row.currency)[0];
      if(!price)throw Error('This price is no longer available. Contact the billing team with your invoice number.');
      if(d.billing.has_pending || d.billing.pending_plans?.includes(row.plan))throw Error('A payment is already under review.');
      return open(row.purchase_type==='seats'?'seats':'choose',d.w.id,row.plan,price.id,row);
    }
    if(action==='history' && owned(d.w)) {
      dlg.close();
      const history=document.querySelector('[data-billing-history]');
      if(history) history.open=true;
      const target=history?.querySelector('summary') || document.querySelector('[data-invoice-list]');
      if(target) {
        if(!history) target.tabIndex=-1;
        target.focus({preventScroll:true});
        target.scrollIntoView({block:'start'});
      }
      return;
    }
    if(action==='page')return loadInvoices(d,Math.max(0,Number(a.dataset.page)||0));
    if(action==='receipt' || action==='proof') {
      const row=action==='receipt' && d.billing.linkedReceipt?.id===a.dataset.id
        ? d.billing.linkedReceipt : d.billing.invoices?.find(i=>i.id===a.dataset.id);
      if(!row || !owned(d.w))return;
      if(action==='proof')return mobileTransport.openBillingProof(d,row,a);
      if(row.status==='Approved' && row.receipt) {
        const html='<main><h1>Mushavo Budget</h1><h2>Payment receipt</h2><p>'+displayText(row.workspace_name||d.w.name)+
          '</p><p>'+safe(row.plan)+' · '+safe(money(row.amount,row.currency))+' · Approved</p><dl>'+invoiceFacts(row)+'</dl></main>';
        return mobileTransport.printReceipt(d,row,a,html);
      }
      return;
    }
    if(action==='go-business') {
      const spaces=activeBusinesses(d);
      if(spaces.length===1)return switchToWorkspaceScreen(spaces[0].id,'Overview');
      showDialog('Choose a Business workspace','<div class="bl-actions">'+spaces.map(w=>button(w.name,'switch-business','data-id="'+safe(w.id)+'"')).join('')+'</div>');return;
    }
    if(action==='switch-business') {
      if(activeBusinesses(d).some(w=>w.id===a.dataset.id)){dlg.close();await switchToWorkspaceScreen(a.dataset.id,'Overview');}return;
    }
    const choice=action==='choose'?optionsFor(d):null;
    const selectedPrice=choice && rowsFor(d.billing,a.dataset.plan,choice.cycle,choice.currency)[0];
    return open(action,a.dataset.workspaceId || d.w.id,a.dataset.plan,selectedPrice?.id);
  }
  document.addEventListener('click',async event=>{
    const a=event.target.closest?.('[data-billing-action]');
    if(!a || a.disabled)return;
    const f=a.closest('[data-billing-purchase]');
    try {await click(a);} catch(error) {if(f?.isConnected)f.querySelector('[data-billing-error]').textContent=error.message;else notify(error.message);}
  });
  document.addEventListener('toggle',event=>{
    if(event.target.matches?.('[data-billing-history]') && event.target.open && data?.billing && !data.billing.invoices)void loadInvoices(data);
  },true);
  document.addEventListener('change',event=>{
    const el=event.target;
    if(el.matches('[data-billing-purchase] [name=paymentCountry]') && intent && !intent.busy && !intent.payload && current(intent,el.form)) {
      changeCountry(intent,el.form,el.value);
      return;
    }
    if(el.matches('[data-select-payment]') && intent?.quote && current(intent,el.form)) {
      const choice=offeredMethods(intent.quote,intent.country).find(m=>m.label===el.value);
      el.form.querySelector('[data-payment-destination]').innerHTML=destination(choice);
      return;
    }
    if(el.matches('[data-billing-currency]')) {
      optionsFor(data).currency=el.value;redrawCatalog(data);document.querySelector('select[data-billing-currency]')?.focus({preventScroll:true});return;
    }
    const freeForm=el.closest('[data-billing-free]');
    if(freeForm) {
      const size=freeForm.querySelectorAll(':checked').length,limit=Number(freeForm.dataset.limit);
      freeForm.querySelector('output').textContent=size+' of '+limit+' selected';
      freeForm.querySelector('[type=submit]').disabled=size!==limit;return;
    }
    const controls=el.closest('[data-billing-controls]'),f=el.form;
    if(!controls || !intent || intent.busy)return;
    const i=intent;
    if(!current(i,f))return;
    observe(i,f);
    if(i.forward)f.querySelector('[data-billing-error]').textContent='';
    else invalidate(i,f);
    if(['plan','cycle','currency'].includes(el.name)) {
      if(el.name==='plan')i.name='';
      i[el.name]=el.value;
      normalize(i,el.name==='plan');controls.innerHTML=intentControls(i);
      dlg.querySelector('[data-billing-title]').textContent=titleFor(i);
      f.elements[el.name]?.focus({preventScroll:true});
    }
    if(!i.forward && i.workspace.kind!=='Business' && f.checkValidity())void getQuote(i,f).catch(e=>{if(current(i,f))f.querySelector('[data-billing-error]').textContent=e.message;});
  });
  document.addEventListener('submit',async event=>{
    const f=event.target;
    if(!f.matches('[data-billing-purchase],[data-billing-free]'))return;
    event.preventDefault();
    if(!f.reportValidity())return;
    try {
      if(f.matches('[data-billing-free]')) {
        const d=data,limit=Number(f.dataset.limit),id=f.dataset.workspace;
        if(!f.isConnected || !canSelect(d,limit) || d.w.id!==id)return;
        const ids=new FormData(f).getAll('payment');
        if(ids.length!==limit || new Set(ids).size!==limit || ids.some(id=>!d.billing.free_items.some(item=>item.id===id)))
          throw Error('Choose '+limit+' different payments.');
        const save=f.querySelector('[type=submit]');if(save.disabled)return;
        save.disabled=true;
        changingSchedules.add(d);
        const finish=globalThis.unsavedWork?.begin(f);
        try {
          await rpc('save_free_payments',{p_workspace:id,p_bills:ids});
          finish?.(true);
          if(data===d && session?.user?.id===d.userId){notify('Active payments saved.');await workspace();}
        } finally {changingSchedules.delete(d);finish?.();save.disabled=false;}
      } else await submit(intent,f);
    } catch(e) {
      if(f.querySelector('[data-billing-error]'))f.querySelector('[data-billing-error]').textContent=e.message;
      else notify(e.message);
    }
  });
  return {load,render,open,checkout,startCompany,readReceipt,readReview,showEmailLink};
})();

function readWorkspaceBilling(workspaceId) { return workspaceBilling.load(workspaceId); }
function renderWorkspaceBilling(scope) { return workspaceBilling.render(scope); }
function openWorkspaceBilling(action,workspaceId,plan,priceId) { return workspaceBilling.open(action,workspaceId,plan,priceId); }

// Onboarding also runs before a workspace exists.
globalThis.workspaceBilling=workspaceBilling;

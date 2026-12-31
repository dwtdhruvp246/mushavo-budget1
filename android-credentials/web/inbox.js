'use strict';

// Private inbox for the signed-in account. Tap IDs are lookup hints only.
// Both the list and each detail must come from a new, authorized server read.
window.androidInbox = (() => {
  if (!window.Capacitor?.isNativePlatform?.()) return;
  const panel=document.createElement('dialog');
  panel.id='mb-inbox';
  panel.setAttribute('aria-labelledby','mb-inbox-title');
  const uuid=id=>typeof id==='string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id);
  const clock=new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'});
  const dates=new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeZone:'UTC'});
  const date=(v,calendar=false)=>v && Number.isFinite(Date.parse(v))
    ? (calendar?dates:clock).format(new Date(v)) : '';
  const icons={
    back:'M20 12H4m7-7-7 7 7 7',
    close:'m6 6 12 12M18 6 6 18',
    next:'m9 6 6 6-6 6',
    announcements:'M3 6h18v13H3z M3 7l9 7 9-7',
    payments:'M5 3h14v18l-3.5-2.5L12 21l-3.5-2.5L5 21z M9 8h6m-6 5h4'
  };
  const icon=k=>'<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="'+icons[k]+'"/></svg>';
  let view, revision=0;
  function current(owner) {
    const a=session?.appAccess;
    return owner && !leaving && !!session?.access_token && session.user?.id===owner &&
      a && !a.staff_mfa_required && (staffDocument
        ? adminData?.userId===owner && !!adminData?.role && adminData.role===a.staff_role
        : a.customer===true && data?.userId===owner && !!data?.w);
  }
  function clear() {
    revision++;
    view=null;
    if (panel.open) panel.close();
    panel.replaceChildren();
    panel.remove();
  }
  function show(content) {
    const back=view.id?'<button type="button" data-inbox-back aria-label="Back to inbox">'+icon('back')+'</button>':'';
    panel.innerHTML='<div class="mi-head">'+back+'<h2 tabindex="-1" id="mb-inbox-title">Notification inbox</h2>'+
      '<button type="button" data-inbox-close aria-label="Close inbox">'+icon('close')+'</button></div>'+
      '<div class="mi-content">'+content+'</div>';
    if (!panel.open) {
      document.body.append(panel);
      panel.showModal();
    }
    panel.scrollTop=0;
    panel.querySelector('#mb-inbox-title').focus({preventScroll:true});
  }
  const action=(key,label)=>'<button type="button" data-inbox-'+key+'>'+label+'</button>';
  function empty(message,retry=false) {
    return '<div class="mi-empty"><p role="'+(retry?'alert':'status')+'">'+message+'</p>'+
      (retry?action('refresh','Try again'):view.id?action('back','View inbox'):action('refresh','Refresh'))+'</div>';
  }
  function list(items,more) {
    if (!items.length && !view.offset && !more) return empty(session.appAccess.customer
      ? 'Your subscription updates and announcements will appear here.'
      : 'Announcements for your account will appear here.');
    const rows=items.map(item=>{
      const subtitle=item.kind==='payments' ? item.workspace_name||item.plan : 'Announcement';
      return '<li><button type="button" data-inbox-id="'+safe(item.id)+'">'+
        '<span class="mi-type">'+icon(item.kind)+'</span><span class="mi-row"><strong dir="auto">'+safe(item.title)+'</strong>'+
        '<span dir="auto">'+safe(subtitle)+'</span><small>'+safe(date(item.created_at))+'</small></span>'+icon('next')+'</button></li>';
    }).join('');
    return (rows?'<ol class="mi-list">'+rows+'</ol>':'<p>No notifications for this workspace type on this page.</p>')+'<div class="mi-pages">'+
      (view.offset?action('newer','Newer'):'')+action('refresh','Refresh')+(more?action('older','Older'):'')+'</div>';
  }
  function detail(item) {
    const heading='<h3 dir="auto">'+safe(item.title)+'</h3><small>'+safe(date(item.created_at))+'</small>';
    const body='<p class="mi-message" dir="auto">'+safe(item.body)+'</p>';
    if (item.kind==='announcements') return '<article><span class="mi-tag">Announcement</span>'+
      heading+body+'</article>';
    const approved=item.status==='Approved', declined=item.status==='Declined';
    const free=minorUnits(item.amount,item.currency)===0n;
    const row=(label,value)=>value!=null && value!==''?'<div><dt>'+label+'</dt><dd dir="auto">'+safe(value)+'</dd></div>':'';
    const reason=declined && item.review_reason?'<div class="mi-reason"><strong>Reason for decline</strong>'+
      '<p class="mi-message" dir="auto">'+safe(item.review_reason)+'</p></div>':'';
    const receipt=approved && item.receipt;
    const guidance=declined ? 'Contact Support in your workspace if you have questions about this decision.' :
      approved ? '' : 'You can check the decision here once the review is complete.';
    return '<article><span class="mi-tag '+(declined?'mi-declined':approved?'':'mi-waiting')+'">'+
      (free?'No-charge request':'Subscription')+'</span>'+heading+reason+
      (guidance?'<p class="mi-message">'+guidance+'</p>':'')+
      '<h4>'+(receipt&&!free?'Payment receipt':'Subscription details')+'</h4><dl>'+
      row('Workspace',item.workspace_name)+row('Plan',[item.plan,item.cycle].filter(Boolean).join(' · '))+
      row('Places',item.seats>1?item.seats:null)+row('Amount',money(item.amount,item.currency))+
      row('Payment method',item.method)+row('Payment date',date(item.payment_date,true))+
      row('Submitted',date(item.submitted_at))+
      (approved?row('Term starts (UTC)',date(item.term_start,true)):'')+
      (approved?row('Paid through (UTC)',date(item.term_end,true)):'')+
      (receipt?row('Receipt number',receipt):'')+'</dl></article>';
  }
  function valid(item) {
    if (!uuid(item?.id) || typeof item.title!=='string' || typeof item.body!=='string') return false;
    if (item.kind==='announcements') return true;
    return item.kind==='payments' && session.appAccess.customer===true &&
      ['In review','Approved','Declined'].includes(item.status);
  }
  async function read() {
    if (!view || !current(view.owner)) return clear();
    const {owner,id,offset,profile}=view, ticket=++revision;
    const active=()=>{
      if (ticket!==revision) return false;
      if (!current(owner) || profile!==session.workspaceProfile) { clear(); return false; }
      return panel.open && !document.hidden;
    };
    show('<p class="mi-loading" role="status">Loading…</p>');
    if (document.hidden) return;
    try {
      if (!navigator.onLine) throw Error();
      await mobileTransport.requireNativeBuild();
      if (!active()) return;
      const result=await rpc('android_inbox',{p_id:id,p_offset:id?0:offset},{signal:AbortSignal.timeout(12000)});
      if (!active()) return;
      const items=result?.items;
      if (!Array.isArray(items) || items.length>(id?1:20) || !items.every(valid)) throw Error();
      const rows=items.filter(item=>!profile || item.kind==='announcements' ||
        (profile==='business'?item.plan==='Business':['Free','Personal','Family'].includes(item.plan)));
      show(id ? rows.length ? detail(rows[0]) : empty('This notification is no longer available.') :
        list(rows,result.has_more===true));
    } catch (error) {
      if (!active()) return;
      if (redirectSessionError(error)) return clear();
      if ([401,403].includes(error.status) || error.code==='staff_mfa_required') return show(empty('This inbox is unavailable. Please sign in again.'));
      show(empty('Could not load your inbox. Check your connection and try again.',true));
    }
  }
  function open(tap) {
    const owner=session?.user?.id;
    if (!current(owner) || document.hidden || document.querySelector('dialog[open],[data-staff-code-gate]')) return;
    if (staffDocument) document.querySelector('.staff-menu-toggle[aria-expanded="true"]')?.click();
    else setWorkspaceDrawer(false);
    view={owner,profile:session.workspaceProfile,id:uuid(tap?.id)?tap.id:null,offset:0};
    return read();
  }
  function back() {
    if (!panel.open || !view) return false;
    if (view.id) { view.id=null; void read(); }
    else clear();
    return true;
  }
  panel.addEventListener('cancel',event=>{event.preventDefault();back();});
  panel.addEventListener('close',()=>{if (!panel.open) clear();});
  panel.addEventListener('click',event=>{
    const b=event.target.closest('button')?.dataset;
    if (!b || !view) return;
    if ('inboxClose' in b) return clear();
    if ('inboxBack' in b) return back();
    if (uuid(b.inboxId)) view.id=b.inboxId;
    else if ('inboxOlder' in b) view.offset+=20;
    else if ('inboxNewer' in b) view.offset=Math.max(0,view.offset-20);
    else if (!('inboxRefresh' in b)) return;
    void read();
  });
  document.addEventListener('click',event=>{
    if (event.target.closest?.('[data-phone-inbox]') && !event.target.closest('dialog')) void open();
  });
  // Keep only the current position while backgrounded. Do not store receipt
  // data, announcement text or decline reasons in browser or device storage.
  document.addEventListener('visibilitychange',()=>{
    if (!view || !panel.open) return;
    if (document.hidden) { revision++; panel.replaceChildren(); }
    else void read();
  });
  window.addEventListener('pagehide',clear);
  return Object.freeze({open,back,clear});
})();

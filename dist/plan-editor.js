'use strict';

// The draft stays in the active Super Admin dialog. No API call is made by
// changing a control or opening the preview. Publication is one revisioned save.
globalThis.planEditor = (() => {
  let active;
  const names = Object.keys(planComparison.plans);
  const permitted = view => view && adminData===view && view.role==='Super Admin' &&
    view.userId===session?.user?.id && !session?.appAccess?.staff_mfa_required &&
    (!session?.appAccess?.staff_role || session.appAccess.staff_role==='Super Admin');
  const current = s => active===s && dlg.open && s.host.isConnected && s.button.isConnected && permitted(s.view);
  const button = (name,label,extra='') => '<button type="button" data-pf="'+name+'" '+extra+'>'+label+'</button>';
  const lookup = (s,selector) => s.host.querySelector(selector);
  const items = s => Array.from(s.host.querySelectorAll('[data-feature-row]'));
  const dataFor = (s,name) => s.data.plans.find(p=>p.plan===name);
  const defaults = p => planComparison.featureRows(p.plan,p.features).map(r=>({...r,visible:true}));
  const label = s => s.name+' plan features';
  const trim = str => str.replace(/^[\s\u200b]+|[\s\u200b]+$/gu,'');
  const forbidden = /[\u0000-\u001f\u007f-\u009f<>\u2028-\u202e\u2066-\u2069]/u;

  function row(value) {
    return '<li data-feature-row>'+
      '<div class="pf-copy"><label>Feature<input data-pf-label type="text" maxlength="100" required value="'+safe(value.label)+'"></label>'+
      '<label>Note <span>(optional)</span><input data-pf-scope type="text" maxlength="160" value="'+safe(value.scope)+'"></label></div>'+
      '<div class="pf-options"><label class="pf-show"><input type="checkbox" data-pf-visible '+(value.visible?'checked':'')+'>Show</label>'+
      '<label>Mark as<select data-pf-available><option value="yes">Included</option><option value="no" '+(!value.available?'selected':'')+'>Not included</option></select></label></div>'+
      '<div class="pf-actions">'+button('up','↑')+button('down','↓')+button('delete','Delete')+'</div></li>';
  }
  function sync(s) {
    const nodes=items(s);
    let shown=0;
    nodes.forEach((el,i)=>{
      const visible=el.querySelector('[data-pf-visible]').checked;
      if (visible) shown++;
      el.classList.toggle('pf-hidden',!visible);
      const name=trim(el.querySelector('[data-pf-label]').value)||'feature '+(i+1);
      for (const [op,caption,disabled] of [['up','Move '+name+' up',!i],['down','Move '+name+' down',i===nodes.length-1],['delete','Delete '+name,false]]) {
        const control=el.querySelector('[data-pf="'+op+'"]');
        control.setAttribute('aria-label',caption);
        control.disabled=disabled;
      }
    });
    lookup(s,'[data-pf-count]').textContent=shown+' of '+nodes.length+' shown';
    lookup(s,'[data-pf="add"]').disabled=nodes.length>=40;
    lookup(s,'[data-pf-empty]').hidden=nodes.length>0;
    lookup(s,'[data-pf-reset]').hidden=!s.reset;
  }
  function changed(s,reset=false) {
    s.reset=reset;
    s.form.dispatchEvent(new Event('input',{bubbles:true}));
    sync(s);
  }
  function readRows(s) {
    const rows=[],seen=new Set();
    for (const el of items(s)) {
      const title=el.querySelector('[data-pf-label]'),note=el.querySelector('[data-pf-scope]');
      const name=trim(title.value),key=name.toLowerCase();
      for (const control of [title,note]) {
        const error=control===title && !name ? 'Enter a feature name.' :
          control===title && seen.has(key) ? 'Use a different feature name.' :
          forbidden.test(control.value) ? 'Use plain text without angle brackets or control characters.' : '';
        control.setCustomValidity(error);
        if (error) {control.reportValidity();return;}
      }
      seen.add(key);
      rows.push({label:name,scope:trim(note.value),available:el.querySelector('[data-pf-available]').value==='yes',
        visible:el.querySelector('[data-pf-visible]').checked});
    }
    return s.reset?null:rows;
  }
  function editor(s) {
    const p=dataFor(s,s.name);
    s.reset=false;
    s.host.innerHTML='<form data-form="plan-features" autocomplete="off">'+
      '<p class="pf-intro">Choose what customers see for '+p.plan+' across all billing periods and currencies. These edits change the comparison only. Prices and access stay the same.</p>'+
      '<fieldset><div class="pf-bar"><span role="status" data-pf-count></span>'+button('reset','Restore defaults')+'</div>'+
      '<p data-pf-reset hidden>Default features selected. Save to apply.</p>'+
      '<ol class="pf-list">'+(p.display_features??defaults(p)).map(row).join('')+'</ol>'+
      '<p data-pf-empty hidden>No features to show. Add a feature or restore the defaults.</p>'+
      '<div class="pf-bottom">'+button('add','+ Add feature')+'<small>Up to 40 features</small></div></fieldset>'+
      '<footer><div role="alert" data-pf-error hidden></div>'+button('reload','Reload saved features','hidden')+
      button('preview','Preview plans')+'<button type="submit" class="dark">Save features</button></footer></form>';
    s.form=lookup(s,'form');
    s.form.addEventListener('input',e=>{
      if (e.target===s.form) return;
      s.reset=false;
      for (const field of s.form.querySelectorAll('input:invalid')) field.setCustomValidity('');
      sync(s);
    });
    s.form.addEventListener('submit',e=>{e.preventDefault();e.stopPropagation();void save(s);});
    sync(s);
    dlg.scrollTop=0;
  }
  function preview(s) {
    const draft=s.form?readRows(s):null;
    if (draft===undefined) return;
    const details=new Map(s.data.plans.map(p=>[p.plan,p.plan===s.name?{...p,display_features:draft}:p]));
    const prices=s.data.prices.map(p=>({...p,amount:p.decimal_value??p.amount})).filter(planComparison.hasPublishedPrice);
    if (s.form) {
      s.top=dlg.scrollTop;
      s.finishPreview=globalThis.unsavedWork?.begin();
      s.form.hidden=true;
    }
    s.host.dataset.preview='true';
    dlg.querySelector('#dialog-title').textContent='Plan preview';
    s.host.insertAdjacentHTML('beforeend','<div data-pf-preview><div class="pf-bar">'+
      (s.form?button('back','← Back to editing'):'')+
      '<span>'+(s.form?'Previewing '+s.name+' with your edits. ':'')+'Purchases are disabled.</span></div><div data-pf-cards></div></div>');
    const pane=lookup(s,'[data-pf-cards]').attachShadow({mode:'open'});
    const base=document.querySelector('link[href$="staff.css"]').href;
    for (const file of ['style','public','mushavo','plan-editor']) {
      const link=document.createElement('link');
      link.rel='stylesheet';
      link.href=new URL(file+'.css',base).href;
      pane.append(link);
    }
    const page=document.createElement('div');
    page.className='public-page pf-public';
    page.innerHTML=planComparison.grid();
    pane.append(page);
    let currency='USD';
    const draw=()=>planComparison.renderPricing(pane,prices,details,currency,'ready',false,true);
    pane.addEventListener('change',event=>{
      if (event.target.name==='currency') currency=event.target.value;
      draw();
    });
    pane.addEventListener('click',event=>{
      const annual=event.target.closest('[data-annual-pricing]');
      if (!annual) return;
      pane.querySelector('input[value="Annual"]').checked=true;
      currency=annual.dataset.currency||currency;
      draw();
    });
    draw();
    dlg.scrollTop=0;
    lookup(s,'[data-pf="back"]')?.focus({preventScroll:true});
  }
  function back() {
    const s=active;
    if (!s || !current(s) || !s.form?.hidden) return false;
    lookup(s,'[data-pf-preview]').remove();
    delete s.host.dataset.preview;
    dlg.querySelector('#dialog-title').textContent=label(s);
    s.form.hidden=false;
    s.finishPreview?.();
    s.finishPreview=null;
    dlg.scrollTop=s.top;
    lookup(s,'[data-pf="preview"]').focus({preventScroll:true});
    return true;
  }
  function denied(s,error) {
    if (error.status!==403 && error.status!==401) return false;
    dlg.close();
    void adminPage();
    return true;
  }
  async function load(s) {
    s.host.innerHTML='<p role="status">Loading plans…</p>';
    try {
      const data=await rpc('staff_plan_features',{});
      if (!current(s)) return;
      if (!Array.isArray(data?.prices) || !names.every(name=>data.plans.some(p=>p.plan===name &&
        Number.isInteger(p.revision) && Array.isArray(p.features) && typeof p.available==='boolean' &&
        (p.display_features===null || Array.isArray(p.display_features))))) throw Error('Incomplete catalogue');
      s.data=data;
      if (s.name) editor(s);
      else preview(s);
    } catch(error) {
      if (current(s) && !denied(s,error)) s.host.innerHTML='<p role="alert">Couldn’t load the plans.</p>'+button('retry','Try again');
    }
  }
  async function save(s) {
    if (!current(s) || s.busy || s.form.hidden) return;
    const rows=readRows(s);
    if (rows===undefined) return;
    const revision=dataFor(s,s.name).revision;
    const finish=globalThis.unsavedWork?.begin(s.form);
    const errorBox=lookup(s,'[data-pf-error]');
    errorBox.hidden=true;
    const controls=[...s.form.querySelectorAll('fieldset,footer button'),dlg.querySelector('[data-close]')].filter(el=>!el.disabled);
    const submit=lookup(s,'button[type="submit"]');
    s.busy=true;
    controls.forEach(el=>el.disabled=true);
    submit.textContent='Saving…';
    let saved=false;
    try {
      const response=await rpc('save_plan_features',{p_plan:s.name,p_revision:revision,p_rows:rows});
      if (!current(s)) return;
      const fresh=response?.plans?.find(p=>p.plan===s.name);
      if (fresh?.revision!==revision+1) throw Error('Unconfirmed save');
      saved=true;
      const detail=root.querySelector('[data-feature-detail]');
      if (detail) detail.outerHTML=staffPlanFeatures(s.name,fresh);
      dlg.close();
      notify(s.name+' features saved.');
    } catch(error) {
      if (!current(s) || denied(s,error)) return;
      const conflict=error.code==='40001';
      errorBox.textContent=conflict?'This plan was changed elsewhere. Your edits are still here. Reload before saving again.':
        error.code==='22023'?error.message:'Couldn’t confirm the save. Your edits are still here. Retry or reload to check the saved version.';
      errorBox.hidden=false;
      lookup(s,'[data-pf="reload"]').hidden=false;
      if (conflict) controls.splice(controls.indexOf(submit),1);
    } finally {
      finish?.(saved);
      s.busy=false;
      controls.forEach(el=>el.disabled=false);
      submit.textContent='Save features';
    }
  }
  function action(s,control) {
    if (!current(s) || s.busy || control.disabled) return;
    const kind=control.dataset.pf;
    if (kind==='retry') return void load(s);
    if (kind==='back') return back();
    if (kind==='preview') return preview(s);
    if (kind==='reload') {
      if (confirm('Discard this draft and reload the saved features?')) void load(s);
      return;
    }
    const list=lookup(s,'.pf-list'),el=control.closest('[data-feature-row]');
    if (kind==='reset') {
      if (!confirm('Replace this draft with the default features? You can preview before saving.')) return;
      list.innerHTML=defaults(dataFor(s,s.name)).map(row).join('');
      changed(s,true);
      dlg.scrollTop=0;
      return;
    }
    if (kind==='add') {
      if (items(s).length>=40) return;
      list.insertAdjacentHTML('beforeend',row({label:'',scope:'',visible:true,available:true}));
      changed(s);
      list.lastElementChild.querySelector('input').focus();
      return;
    }
    if (!el) return;
    const target=kind==='up'?el.previousElementSibling:el.nextElementSibling;
    if (kind==='delete') {
      const next=target||el.previousElementSibling;
      el.remove();
      changed(s);
      (next?.querySelector('input')||lookup(s,'[data-pf="add"]')).focus();
    } else if (target) {
      if (kind==='up') target.before(el); else target.after(el);
      changed(s);
      (control.disabled?el.querySelector('input'):control).focus();
    }
  }
  function open(trigger) {
    if (!permitted(adminData) || !trigger.isConnected || dlg.open) return;
    const name=trigger.dataset.editFeatures;
    if (name!==undefined && !names.includes(name)) return;
    modal(name?name+' plan features':'Plan preview','<div class="plan-editor" data-no-section-pin></div>');
    const s=active={button:trigger,view:adminData,host:dlg.querySelector('.plan-editor'),name};
    s.host.addEventListener('click',event=>{
      const c=event.target.closest('[data-pf]');
      if (c) {event.stopPropagation();action(s,c);}
    });
    const watcher=new MutationObserver(()=>{if (dlg.open && s.host.isConnected && !current(s)) dlg.close();});
    watcher.observe(root,{childList:true,subtree:true});
    // A native close event can arrive after the same dialog has reopened.
    // Only clean up the host from the session that actually closed.
    function cleanup() {
      if (dlg.open && s.host.isConnected) return;
      dlg.removeEventListener('close',cleanup);
      watcher.disconnect();
      s.finishPreview?.();
      s.host.remove();
      if (active===s) active=null;
    }
    dlg.addEventListener('close',cleanup);
    void load(s);
  }
  document.addEventListener('click',event=>{
    const trigger=event.target.closest?.('[data-edit-features],[data-preview-plans]');
    if (!trigger || trigger.disabled || !root.contains(trigger)) return;
    event.stopImmediatePropagation();
    open(trigger);
  });
  window.addEventListener('cancel',event=>{
    if (event.target===dlg && back()) {event.preventDefault();event.stopImmediatePropagation();}
  },true);
  return {back};
})();


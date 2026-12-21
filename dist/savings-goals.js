'use strict';

// Savings progress is self-reported. No account, bill or payment is selected.
const savingsGoals=(()=>{
  let current;
  const active=s=>s && current===s && data===s.scope && workspaceVisit===s.visit &&
    session?.user?.id===s.user && dlg.open && dlg.contains(s.panel);
  const button=(label,action,goal,primary=false)=>'<button type="button" data-savings="'+action+'"'+
    (goal?' data-goal="'+safe(goal.id)+'"':'')+(primary?' class="primary"':'')+'>'+label+'</button>';
  const dateLabel=day=>new Intl.DateTimeFormat(undefined,{month:'short',day:'numeric',year:'numeric',timeZone:'UTC'}).format(new Date(day+'T12:00:00Z'));
  const amount=(units,code)=>money(decimalAmount(units,code),code);
  const choices={create:'Create goal',edit:'Save changes',add:'Add progress',reduce:'Reduce my progress',archive:'Archive goal',reopen:'Restore goal'};
  const note='<p class="sg-note">Track what you’ve saved manually. These entries don’t move money, reserve funds or change your Cashbook balance.</p>';
  function card(s,g){
    const c=g.currency,target=minorUnits(g.target,c),saved=minorUnits(g.saved,c),mine=minorUnits(g.mine,c);
    const left=target-saved,complete=left===0n,late=g.due_on && g.due_on<today() && !complete;
    const basis=saved*10000n/target;
    const percent=saved>0n && basis<100n?'Less than 1%':String(basis/100n)+'%';
    const status=g.archived?'Archived':complete?'Goal reached':late?'Target date passed':g.due_on===today()?'Due today':saved?'In progress':'Just started';
    const controls=[];
    if(!g.archived && s.write){
      if(!complete)controls.push(button(choices.add,'add',g,true));
      if(mine>0n)controls.push(button(choices.reduce,'reduce',g));
      if(s.manage)controls.push(button('Edit goal','edit',g));
    }
    if(s.manage)controls.push(g.archived?button(choices.reopen,'reopen',g):button('Archive','archive',g));
    const recent=g.recent.length?'<details><summary>Recent progress</summary><ol>'+g.recent.map(row=>{
      const delta=minorUnits(row.amount,c),day=new Date(row.at).toLocaleDateString(undefined,{day:'numeric',month:'short',year:'numeric'});
      return '<li><span>'+safe(day)+' · '+(row.by_me?'You':'Another member')+'</span><b>'+(delta>0n?'+':'')+amount(delta,c)+'</b></li>';
    }).join('')+'</ol></details>':'';
    return '<section class="sg-card"><header><h3>'+safe(g.name)+'</h3><span class="sg-status'+(complete?' done':late?' late':'')+'">'+status+'</span></header>'+
      '<div class="sg-line"><span><strong>'+amount(saved,c)+'</strong> of '+amount(target,c)+'</span><b>'+percent+'</b></div>'+
      '<progress max="10000" value="'+basis+'" aria-label="'+safe(g.name)+'" aria-valuetext="'+percent+'">'+percent+'</progress>'+
      '<div class="sg-line sg-meta"><span>'+amount(left,c)+' remaining</span>'+(g.due_on?'<span>Target '+safe(dateLabel(g.due_on))+'</span>':'')+'</div>'+
      (s.scope.w.kind==='Family'?'<p class="sg-meta">Your share of the recorded total is '+amount(mine,c)+'.</p>':'')+recent+
      (controls.length?'<div class="sg-actions">'+controls.join('')+'</div>':'')+'</section>';
  }
  function display(s,response,notice=''){
    if(!active(s))return;
    if(response?.workspace!==s.scope.w.id || !Array.isArray(response.goals) ||
        !['Owner','Reviewer','Member','Viewer'].includes(response.role))throw Error('Refresh savings goals for the current workspace.');
    s.write=response.role!=='Viewer';
    s.manage=['Owner','Reviewer'].includes(response.role);
    s.goals=response.goals;
    s.editor=null;
    const open=s.goals.filter(g=>!g.archived),archived=s.goals.filter(g=>g.archived);
    const count=open.filter(g=>minorUnits(g.saved,g.currency)===minorUnits(g.target,g.currency)).length;
    const intro=open.length?count+' of '+open.length+' goals reached':archived.length?'No active goals':'No goals yet';
    const hint=!s.write?'You have read-only access.':!s.manage?'You can add progress and reduce your own entries.':
      !open.length?'Choose a goal, like an emergency fund or a holiday, then record progress as you save.':'';
    s.panel.innerHTML=(notice?'<p class="sg-success" role="status">'+safe(notice)+'</p>':'')+
      '<div class="sg-line"><b>'+intro+'</b><div class="sg-actions">'+button('Refresh','refresh')+
      (s.manage?button('New goal','create',null,true):'')+'</div></div>'+
      (hint?'<p>'+hint+'</p>':'')+note+open.map(g=>card(s,g)).join('')+
      (archived.length?'<details class="sg-archived"><summary>Archived goals ('+archived.length+')</summary>'+
        archived.map(g=>card(s,g)).join('')+'</details>':'');
    dlg.scrollTop=0;
    s.panel.focus({preventScroll:true});
  }
  async function reload(s){
    if(!active(s))return;
    s.editor=null;
    s.panel.innerHTML='<p role="status">Loading savings goals…</p>';
    try { display(s,await rpc('savings_goals',{p_workspace:s.scope.w.id})); }
    catch(error){
      if(active(s))s.panel.innerHTML='<p role="alert">'+safe(error.message||'Could not load savings goals.')+'</p>'+button('Retry','refresh');
    }
  }
  function edit(s,action,g){
    const creating=action==='create',contribution=action==='add'||action==='reduce';
    if(!s.write || !Object.hasOwn(choices,action) || (!s.manage && !contribution) || (!creating && !g) ||
      (g && g.archived!==(action==='reopen')))return;
    const code=g?.currency||s.scope.w.currency;
    let fields='';
    if(creating || action==='edit'){
      const personal=s.scope.w.kind==='Personal';
      fields=field('Goal name','name','text','maxlength="100" value="'+safe(g?.name)+'"')+
        (creating?currencyPicker('Goal currency','currency',code,personal?
          budgetingCurrencyCodes(code,s.scope.w.additional_currencies):myBudgetingCurrencies(),{budgetOnly:personal}):
          '<p>Goal currency · '+safe(code)+'</p>')+
        amountInput('Target amount','target',code,{value:g?.target||''})+
        '<label>Target date (optional)<input type="date" name="due_on" max="9999-12-31" value="'+safe(g?.due_on)+'"></label>';
    }else if(contribution){
      const adding=action==='add';
      const limit=adding?minorUnits(g.target,code)-minorUnits(g.saved,code):minorUnits(g.mine,code);
      fields='<p>'+(adding?'Still needed':'Your recorded savings')+' · '+amount(limit,code)+'</p>'+
        amountInput((adding?'Amount saved':'Amount to subtract')+' ('+safe(code)+')','amount',code,{max:decimalAmount(limit,code)});
    }else{
      fields='<p>'+(action==='archive'?'Progress will stay on record. Restore this goal to make more changes.':
        'This goal will return to your active list with all its recorded progress.')+'</p>';
    }
    s.panel.innerHTML=button('Back to goals','back')+'<h3>'+safe(g?.name||'New savings goal')+'</h3>'+
      form('savings-goal',fields+note,choices[action]);
    const element=s.panel.querySelector('form');
    s.editor={element,action,g,request:crypto.randomUUID()};
    dlg.scrollTop=0;
    element.querySelector('input:not([type=hidden]),button[type=submit]').focus({preventScroll:true});
  }
  function decimal(value,code){
    if(!currencies.has(code))throw Error('Choose a valid currency.');
    const units=minorUnits(value,code);
    if(units<=0n)throw Error('Enter a positive amount.');
    return decimalAmount(units,code);
  }
  pageForms.set('savings-goal',async(_,v,f)=>{
    const s=current;
    if(!active(s) || !s.editor || s.editor.element!==f || s.saving)throw Error('Reopen savings goals in the current workspace.');
    const {action,g,request}=s.editor;
    let values={};
    if(action==='create'||action==='edit'){
      const code=g?.currency||v.currency;
      if(!v.name.trim())throw Error('Enter a goal name.');
      values={name:v.name.trim(),currency:code,target:decimal(v.target,code),due_on:v.due_on||null};
      if(g && minorUnits(values.target,code)<minorUnits(g.saved,code))throw Error('The target cannot be below the amount already recorded.');
    }else if(action==='add'||action==='reduce'){
      values={currency:g.currency,amount:decimal(v.amount,g.currency)};
    }
    s.saving=true;
    const fields=[...f.querySelectorAll('input:enabled,button:enabled')];
    fields.forEach(field=>field.disabled=true);
    try {
      const result=await rpc('save_savings_goal',{p_workspace:s.scope.w.id,p_goal:g?.id||request,p_revision:g?.revision||0,
        p_request:request,p_action:action,p_values:values});
      if(active(s) && s.editor?.element===f)display(s,result,({create:'Goal created.',edit:'Goal updated.',add:'Progress recorded.',
        reduce:'Progress reduced.',archive:'Goal archived.',reopen:'Goal restored.'})[action]);
    } finally {
      fields.forEach(field=>field.disabled=false);
      s.saving=false;
    }
  });
  return {async open(){
    if(!session?.user?.id || !['Personal','Family'].includes(data?.w?.kind) || dlg.open)return;
    modal('Savings goals','<div class="sg" tabindex="-1"></div>');
    const s=current={scope:data,visit:workspaceVisit,user:session.user.id,panel:dlg.querySelector('.sg')};
    s.panel.addEventListener('click',event=>{
      const button=event.target.closest?.('[data-savings]');
      if(!button || !active(s) || s.saving)return;
      const action=button.dataset.savings;
      if(action==='back' && globalThis.unsavedWork?.canDismiss?.(dlg)===false)return;
      if(action==='refresh' || action==='back')return reload(s);
      edit(s,action,s.goals.find(g=>g.id===button.dataset.goal));
    });
    dlg.addEventListener('close',()=>{if(current===s)current=null;},{once:true});
    await reload(s);
  }};
})();

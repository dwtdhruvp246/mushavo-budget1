'use strict';

// New company onboarding in the isolated Business frame at each supported width.
module.exports=async function setupLists({width,paint,check,select,change,flush}) {
  const prior={data,session,workspace,drawWorkspace,fetch:window.fetch,children:[...root.childNodes]};
  const w={id:'company-lists',owner_id:'owner',kind:'Business',name:'Sunrise Supplies',currency:'USD',
    additional_currencies:['KWD'],paid_through:'2099-12-31',business_setup_complete:false,
    business_preferences:{timezone:'Africa/Harare',period_start:1}};
  const setup={step:1,draft:{categories:'Sales, Local delivery',tags:'Store A'}};
  const writes=[];
  const form=()=>select('form[data-form=biz-setup]');
  const list=()=>form().querySelector('[data-setup-list]');
  const input=()=>list().querySelector('input[role=combobox]');
  const choice=value=>[...list().querySelectorAll('[role=option][data-value]')].find(o=>o.dataset.value===value);
  const split=s=>s.split(',').map(s=>s.trim()).filter(Boolean).sort();
  const expect=(key,...items)=>{
    const field=list()?.querySelector('input[type=hidden][name="'+key+'"]');
    check(list()?.dataset.setupList===key&&field&&JSON.stringify(split(field.value))===JSON.stringify(items.sort()),
      'Unexpected '+key+' selection '+field?.value);
    const shown=[...list().querySelectorAll('[data-list-remove]')].map(b=>b.dataset.listRemove).sort();
    check(JSON.stringify(shown)===JSON.stringify(items.sort()),'Visible choices differ from submitted '+key);
    check(document.documentElement.scrollWidth<=width+1,key+' overflow at '+width);
  };
  const key=key=>input().dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
  const search=term=>{
    input().focus();
    change(input(),term);
  };
  const add=(term,value)=>{
    const plus=list().querySelector('[data-list-add]');
    check(plus?.type==='button','Missing add button for '+value);
    plus.click();
    check(input().getAttribute('aria-expanded')==='true','Plus did not open '+value);
    search(term);
    const item=choice(value);
    check(input().getAttribute('aria-expanded')==='true'&&item?.getClientRects().length,'Missing option '+value+' for '+term);
    check(document.documentElement.scrollWidth<=width+1,'Suggestions overflow at '+width);
    item.click();
  };
  const remove=value=>{
    const button=[...list().querySelectorAll('[data-list-remove]')].find(b=>b.dataset.listRemove===value);
    check(button?.type==='button','No removal control for '+value);
    button.click();
  };
  const save=async(step,op)=>{
    const count=writes.length;
    if(op)form().querySelector('[data-biz="setup-'+op+'"]').click();
    else form().requestSubmit();
    await flush();
    check(writes.length===count+1&&writes[count].p_step===step,'Setup did not reach step '+step);
    return writes[count].p_values;
  };
  try {
    session={user:{id:'owner'},access_token:'fictional'};
    data={userId:'owner',w,role:'Owner',businessBook:{income:[],payments:[],requests:[],budgets:[],bills:[],setup}};
    root.innerHTML='<div class="workspace-screen business-frame"><main id="workspace-content" class="workspace-content"></main></div>';
    drawWorkspace=()=>paint('Overview');
    workspace=async()=>paint('Overview');
    window.fetch=async(url,options)=>{
      check(String(url).endsWith('/save_business_setup'),'Unexpected setup request');
      const body=JSON.parse(options.body);
      check(body.p_workspace===w.id&&!body.p_finish,'Unexpected workspace or final submission');
      writes.push(body);
      setup.step=body.p_step;
      Object.assign(setup.draft,body.p_values);
      return Response.json(null);
    };
    paint('Overview');
    check(form()&&select('.biz-steps li[aria-current=step]'),'Onboarding did not open at Overview');
    expect('enabled','KWD');
    add('south africa','ZAR');
    expect('enabled','KWD','ZAR');
    search('USD');check(!choice('USD'),'Reporting currency duplicated as an extra');
    search('zar');check(!choice('ZAR'),'Currency already enabled offered again');
    search('no such currency');key('Enter');key('Escape');
    expect('enabled','KWD','ZAR');
    remove('KWD');expect('enabled','ZAR');
    search('kwd');key('ArrowDown');key('Enter');
    expect('enabled','KWD','ZAR');
    const primary=form().querySelector('.currency-query[data-selected]');
    change(primary,'ZAR');
    form().querySelector('.currency-options [data-code="ZAR"]').click();
    expect('enabled','KWD','USD');
    check(!writes.length,'Picking a currency submitted the company form');
    const details=await save(1,'save');
    check(details.currency==='ZAR'&&split(details.enabled).join()==='KWD,USD','Incorrect saved currency choices');
    expect('enabled','KWD','USD');
    await save(2);
    for(const [field,initial,suggestion,custom,step] of [
      ['categories',['Sales','Local delivery'],'Travel','Repairs & painting',3],
      ['tags',['Store A'],'Operations','Project East',4]
    ]) {
      expect(field,...initial);
      search('One, Two');key('Enter');key('Escape');
      expect(field,...initial);
      add(suggestion.slice(0,4).toLowerCase(),suggestion);
      expect(field,...initial,suggestion);
      search(custom);
      if(field==='categories')list().querySelector('[data-list-add]').click();
      else key('Enter');
      expect(field,...initial,suggestion,custom);
      search(custom.toLowerCase());key('Enter');key('Escape');
      expect(field,...initial,suggestion,custom);
      remove(suggestion);
      expect(field,...initial,custom);
      const count=writes.length,priorConfirm=window.confirm;
      let warned=false;
      try {
        window.confirm=()=>{warned=true;return false;};
        form().querySelector('[data-biz="setup-skip"]').click();
        await flush();
        check(warned&&writes.length===count,'An edited list was skipped without confirmation.');
        expect(field,...initial,custom);
      } finally {window.confirm=priorConfirm;}
      const values=await save(step);
      check(split(values[field]).join()===[...initial,custom].sort().join(),'Uncommitted search or removed '+field+' saved');
    }
    const review=form().querySelector('[data-setup-review]')?.textContent;
    check(review?.includes('Repairs & painting')&&review.includes('Project East')&&
      !review.includes('Travel')&&!review.includes('Operations'),'The final review lost the saved categories or tags.');
    const first=form().querySelector('select[name=draft_currency]');
    check(first&&[...first.options].map(x=>x.value).sort().join()==='KWD,USD,ZAR','Wrong first-record currencies');
    const {draft_amount:amount,draft_type:type,draft_date:date}=form().elements;
    change(first,'USD');change(amount,'0.001');
    check(!amount.checkValidity(),'Expense draft allowed fractional USD cents');
    change(first,'KWD');
    check(amount.checkValidity(),'A three-decimal KWD draft was refused');
    const today=date.value;
    change(type,'Company expense');change(date,'2099-01-01');
    check(!date.checkValidity(),'Future expense accepted');
    change(type,'Supplier bill');
    check(date.checkValidity(),'Future supplier due date rejected');
    change(date,today);change(amount,'');
    await save(3,'back');
    expect('tags','Store A','Project East');
    await save(2,'back');
    expect('categories','Sales','Local delivery','Repairs & painting');
    // A full legacy list must survive an unsuccessful attempt to add another value.
    const full=Array.from({length:25},(_,i)=>String(i).padStart(2,'0')+'x'.repeat(37));
    setup.draft.categories=full.join(',');
    paint('Overview');
    search('Overflow item');key('Enter');
    expect('categories',...full);
    setup.step=1;
    setup.draft.currency='USD';
    setup.draft.enabled='';
    paint('Overview');
    expect('enabled');
    add('South Africa','ZAR');
    expect('enabled','ZAR');
    for(const role of ['Reviewer','Member','Viewer']) {
      session={user:{id:role},access_token:'fictional'};
      data={...data,userId:role,role};
      paint('Overview');
      check(!form()&&!select('[data-setup-list]'),role+' obtained company setup controls');
    }
  } finally {
    data=prior.data;session=prior.session;workspace=prior.workspace;drawWorkspace=prior.drawWorkspace;window.fetch=prior.fetch;
    root.replaceChildren(...prior.children);
  }
};

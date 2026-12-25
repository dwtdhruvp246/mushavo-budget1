'use strict';

// Exercise the same controllers from both the website and the signed Android archive.
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const dist=process.argv[2] || path.join(__dirname,'../dist');

function fixture() {
  const handlers=[],writes=[],store=new Map(),messages=[];
  let script;
  const document={
    addEventListener(name,fn){handlers.push({script,name,fn});},
    querySelector:selector=>selector==='#dialog'?{open:false,addEventListener(){}}:null,
    forms:[]
  };
  function fire(source,event,target) {
    for (const h of handlers) if (h.name===event && h.script===source) h.fn({target});
  }
  const storage={getItem:key=>store.get(key)??null,setItem:(key,value)=>store.set(key,value)};
  const window={MUSHAVO_CONFIG:{},addEventListener(){},removeEventListener(){},setInterval(){}};
  const customer={id:'customer',email:'customer@example.invalid'};
  const home={id:'personal',owner_id:customer.id,kind:'Personal',currency:'USD',additional_currencies:['EUR']};
  const family={id:'family',owner_id:customer.id,kind:'Family',currency:'ZAR',paid_through:'2099-01-01'};
  const scope={w:family,userId:customer.id,spaces:[home,family],role:'Owner',roster:[{id:customer.id,role:'Owner',name:'Fictional'}],
    bills:[{id:'rent',workspace_id:family.id,category:'Housing',name:'Rent',currency:'ZAR',amount:'90.00',recurrence:'Once-off',due_date:'2026-12-01'}],
    payments:[],rateSnapshot:{base:'USD',as_of:new Date(Date.now()-50*3600000).toISOString(),rates:{ZAR:'18',EUR:'0.9'}}};
  const ctx=vm.createContext({
    Intl,Date,Event,URL,URLSearchParams,queueMicrotask,crypto:{randomUUID:()=>'id'},
    document,window,navigator:{language:'en-GB'},location:{pathname:'/workspace',search:'?tab=Settings&workspace=family'},
    localStorage:storage,sessionStorage:storage,getComputedStyle:()=>({visibility:'visible'}),customer,scope,
    save:async(url,opts)=>{
      assert.equal(opts.method,'PATCH');writes.push({url,opts});
      const target=scope.spaces.find(w=>url.includes('id=eq.'+w.id+'&'));
      return target?[{id:target.id}]:[];
    },
    toast:msg=>messages.push(msg)
  });
  const run=src=>vm.runInContext(src,ctx,{filename:script+'.js'});
  for(script of ['currency-data','currency-core','runtime','currencies','workspace-frame','app','shared','exchange','command-center','unsaved-work'])
    run(fs.readFileSync(path.join(dist,script+'.js'),'utf8'));
  script='fixture';
  run("session={user:customer};data=scope;currency=scope.w.currency;month='2026-12';api=save;notify=toast;workspace=()=>{throw Error('A save discarded both forms')}");
  function form(name) {
    const primary={value:'USD',defaultValue:'USD',dataset:{initial:'USD',selected:'USD'}};
    const f={dataset:{form:name},isConnected:true,closest:()=>null,getClientRects:()=>[{}],querySelector:()=>primary,
      elements:{currency:{value:'USD'},selected_currencies:{value:'USD,EUR',dataset:{initial:'USD,EUR'}}},
      set outerHTML(html){this.isConnected=false;this.replacement=html;}
    };
    const field=f.elements.selected_currencies;
    field.form=f;
    field.dispatchEvent=e=>{assert.equal(e.bubbles,true);fire('unsaved-work',e.type,field);};
    document.forms.push(f);
    return f;
  }
  return {run,ctx,home,family,scope,form,fire,writes,messages,store,document};
}

function estimates(kind) {
  const {run,scope,home,fire,store,document}=fixture();
  if (kind==='Personal') {
    scope.w=home;home.additional_currencies=['EUR','ZAR'];scope.bills[0].workspace_id=home.id;
  }
  run('currency=data.w.currency;drawWorkspace=()=>{}');
  const check=()=>{
    const dashboard=run('commandCenter()').replace(/\s/g,' ');
    assert.match(dashboard,/USD 5\.00/);
    assert.match(dashboard,/Converted to USD/);
    assert.match(dashboard,/Stale rates/);
    const reports=run('exchangeContents()').replace(/\s/g,' ');
    assert.match(reports,/<dt>Due<\/dt><dd>USD 5\.00/);
    assert.match(reports,/Stale rates/);
  };
  check();
  fire('app','change',{name:'viewCurrency',value:'EUR',hasAttribute:()=>false});
  assert.equal(store.get('mb.currency.'+scope.w.id),'EUR');
  check();
  assert.equal(scope.bills[0].currency,'ZAR');
  assert.equal(scope.bills[0].amount,'90.00');
  // A dashboard open before the network response must refresh its date and stale warning too.
  const note={},metrics={};
  document.getElementById=()=>({querySelector:key=>key==='[data-cc-rate-note]'?note:key==='.cc-metrics'?metrics:null,querySelectorAll:()=>[]});
  const original=scope.rateSnapshot;
  scope.rateSnapshot=null;scope.ratesLoading=true;
  run('refreshCommandRates()');
  assert.match(note.innerHTML,/Loading exchange rates/);
  assert.match(metrics.innerHTML,/ZAR 90\.00/);
  scope.rateSnapshot=original;scope.ratesLoading=false;
  run('refreshCommandRates()');
  assert.match(note.innerHTML,/Stale rates/);assert.match(metrics.innerHTML,/USD 5\.00/);
  original.as_of=new Date(Date.now()-3600000).toISOString();
  run('refreshCommandRates()');
  assert.match(note.innerHTML,/Rates as of/);assert.doesNotMatch(note.innerHTML,/Stale rates/);
}

function chipEdits() {
  const {run,form,fire,ctx}=fixture(),f=form('account-currencies');
  const field=f.elements.selected_currencies;
  const remove={focus(){},dataset:{removeCurrency:'EUR'},closest:sel=>sel==='[data-remove-currency]'?remove:group};
  const group={querySelector:s=>s==='[name=selected_currencies]'?field:s==='[data-selected]'?f.querySelector(s):{},querySelectorAll:()=>[remove]};
  ctx.add={form:f,closest:()=>group,focus(){},value:'',setCustomValidity(){},hasAttribute:k=>k==='data-add-currency',
    setAttribute(){},removeAttribute(){},parentElement:{querySelector:()=>({})}};
  const pending=()=>run('unsavedWork.hasPending()');
  assert.equal(pending(),false);
  fire('currencies','click',remove);
  assert.equal(field.value,'USD');assert.equal(pending(),true);
  run("chooseCurrency(add,'EUR')");
  assert.equal(field.value,'USD,EUR');assert.equal(pending(),false);
  run("chooseCurrency(add,'JPY')");
  assert.equal(field.value,'USD,EUR,JPY');assert.equal(pending(),true);
}

async function saveOne(personal) {
  const {run,ctx,scope,form,fire,home,family,writes,messages}=fixture();
  const a=form('account-currencies'),b=form('workspace-currency');
  const saved=personal?a:b,other=personal?b:a;
  a.elements.selected_currencies.value='USD,EUR,JPY';
  b.elements.currency.value='GBP';
  for(const f of [a,b])fire('unsaved-work','change',{form:f});
  ctx.saved=saved;
  ctx.values=personal?{currency:'USD',selected_currencies:'USD,EUR,JPY,JPY'}:{currency:'GBP'};
  const interrupted=run('unsavedWork.begin(saved)');
  run("api=async()=>{throw Error('Connection interrupted')}");
  await assert.rejects(run('handleExtra(saved.dataset.form,values,saved)'),/Connection interrupted/);
  interrupted(false);
  assert.ok(a.isConnected&&b.isConnected&&!a.inert&&!b.inert);
  assert.equal(a.elements.selected_currencies.value,'USD,EUR,JPY');
  assert.equal(b.elements.currency.value,'GBP');
  assert.equal(home.additional_currencies.join(','),'EUR');
  assert.equal(family.currency,'ZAR');
  assert.equal(run('unsavedWork.hasPending()'),true);
  assert.equal(messages.length,0);
  run('api=save');
  const finish=run('unsavedWork.begin(saved)');
  await run('handleExtra(saved.dataset.form,values,saved)');
  finish(true);
  assert.equal(writes.length,1);
  assert.ok(writes[0].url.includes('id=eq.'+(personal?home:family).id+'&'));
  assert.equal(home.additional_currencies.join(','),personal?'EUR,JPY':'EUR');
  assert.equal(family.currency,personal?'ZAR':'GBP');
  assert.ok(saved.replacement.includes('data-form="'+saved.dataset.form+'"'));
  assert.equal(other.isConnected,true);
  assert.equal(other.elements[personal?'currency':'selected_currencies'].value,personal?'GBP':'USD,EUR,JPY');
  assert.equal(run('unsavedWork.hasPending()'),true);
  assert.match(messages[0],personal?/budgeting currencies/:/Family workspace/);
  assert.equal(scope.checkedAt,0);
  scope.role='Viewer';
  await assert.rejects(run("handleExtra('workspace-currency',{currency:'USD'})"),/owner/);
  assert.equal(writes.length,1);
}

(async()=>{
  estimates('Personal');estimates('Family');chipEdits();
  await saveOne(true);await saveOne(false);
  console.log('Currency Settings passed for consistent estimates, stale rates, chip edits and both Family save orders.');
})().catch(e=>{console.error(e);process.exitCode=1;});

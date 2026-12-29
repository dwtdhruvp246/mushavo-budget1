'use strict';
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict');
const home=path.join(__dirname,'../dist');
const read=n=>fs.readFileSync(path.join(home,n+'.js'),'utf8');
const ctx=vm.createContext({navigator:{language:'en-ZA'},URLSearchParams});
ctx.window=ctx;
for (const f of ['currency-data','currency-core'])vm.runInContext(read(f),ctx);
const runtime=read('runtime');
vm.runInContext([runtime.match(/const safe=.*;$/m)[0],runtime.match(/const annualOnly = .*;$/m)[0]].join('\n'),ctx);
vm.runInContext(read('plan-comparison')+'\nthis.plans=planComparison;',ctx);
const plans=['Free','Personal','Family','Business'];
const features=[
  {label:'Approved & shown',available:true,scope:'Preview only',visible:true},
  {label:'Excluded <test>',available:false,scope:'Not granted',visible:true},
  {label:'Restricted',available:true,scope:'Private',visible:false}
];
const detail=new Map(plans.map(name=>[name,{...ctx.plans.plans[name],available:true,display_features:features}]));
const prices=plans.slice(1).flatMap((plan,i)=>['Monthly','Annual'].flatMap(cycle=>['USD','ZAR'].map(currency=>({
  id:plan+currency+cycle,plan,amount:String(5+i+(cycle==='Annual'?10:0)+(currency==='ZAR'?200:0))+'.50',
  included_seats:i+7,currency,cycle
}))));
const element=()=>({dataset:{},style:{setProperty(k,v){this[k]=v}},attrs:{},closest(){return this;},
  setAttribute(k,v){this.attrs[k]=v;},removeAttribute(k){delete this.attrs[k];delete this[k];}});
function make(){
  const cards=plans.map(plan=>{const fields={},card={dataset:{plan},querySelector(s){return fields[s]??=element()}};
    card.querySelector('[data-plan-cta]').setAttribute('aria-disabled','true');
    return card;
  });
  const fields={};
  return {querySelector(s){return fields[s]??=element()},querySelectorAll(s){assert.equal(s,'[data-plan]');return cards},cards};
}
const live=make(),preview=make();
for(const cycle of ['Monthly','Annual','Monthly'])for(const currency of ['USD','ZAR']){
  for(const ui of [live,preview]){
    ui.querySelector('input[name="cycle"]:checked').value=cycle;
    ctx.plans.renderPricing(ui,prices,detail,currency,'ready',false,ui===preview);
  }
  for(const [i,name] of plans.entries()){
    const a=s=>live.cards[i].querySelector(s);
    const b=s=>preview.cards[i].querySelector(s);
    for(const s of ['[data-price]','[data-term]','[data-plan-seats]','[data-plan-limit]','[data-plan-cta]']){
      assert.equal(a(s).textContent,b(s).textContent,name+' '+s);
    }
    const list=b('[data-plan-features]').innerHTML;
    assert.equal(a('[data-plan-features]').innerHTML,list);
    assert.ok(list.includes('Approved &amp; shown')&&list.includes('Excluded &lt;test&gt;')&&!list.includes('Restricted'));
    const published=a('[data-plan-cta]'),draft=b('[data-plan-cta]');
    assert.equal(draft.hidden,published.hidden);
    assert.equal(draft.href,undefined);
    if(published.href)assert.ok('inert' in draft.attrs);
    assert.equal(draft.attrs['aria-disabled'],published.attrs['aria-disabled'],name+' preview price and link styling must match');
    if(name==='Business'&&cycle==='Monthly')assert.equal(b('[data-price]').textContent,'Annual only');
  }
}
console.log('Plan preview has no purchase destinations and matches the public plan cards, hidden rows, prices, labels, limits and button appearance for USD/ZAR and monthly/annual cycles.');

for(const name of plans) {
  assert.equal(ctx.plans.planFeatures(name,[],[]),'');
  assert.ok(ctx.plans.planFeatures(name,[],null).includes('Personal Cashbook'));
  assert.equal(ctx.plans.planFeatures(name,[],features.slice(-1)),'');
  const rows=ctx.plans.featureRows(name,ctx.plans.plans[name].features);
  for(const label of ['Advanced reports','CSV export','Print and PDF reports']) {
    const row=rows.find(r=>r.label===label);
    assert.ok(row.available,label+' missing from '+name);
    assert.equal(row.scope,name==='Free'?'30-day trial from signup':'',name+' '+label);
  }
  assert.equal(rows.find(r=>r.label==='Finance analytics').scope,'','Dashboard stays available');
}
assert.equal(ctx.plans.featureRows('Personal',[]).find(r=>r.label==='CSV export').available,false,
  'Free trial must not override paid plan feature flags');
assert.ok(!ctx.plans.grid().includes('data-feature='),'Static or unavailable pricing must not flash hidden defaults.');

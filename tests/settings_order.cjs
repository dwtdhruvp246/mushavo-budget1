'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const dist=process.argv[2] || path.join(__dirname,'../dist');
const app=fs.readFileSync(path.join(dist,'app.js'),'utf8');
function functions(first,next) {
  const start=app.indexOf('function '+first+'('), end=app.indexOf('function '+next+'(');
  assert.ok(start>=0 && end>start,first);
  return app.slice(start,end);
}
const render=new vm.Script(functions('personalCurrencyWorkspace','billCurrencyPicker')+
  functions('settingsCard','exchangeContents')+functions('drawWorkspace','paymentList')+'drawWorkspace();');
const home={kind:'Personal',currency:'USD',owner_id:'customer'};
const family={kind:'Family',currency:'ZAR'};
const business={kind:'Business',currency:'ZAR'};
const settings=(w,role,spaces)=>render.runInNewContext({
  data:{w,role,spaces},session:{user:{id:'customer',email:'customer@example.invalid'}},
  tab:()=>'Settings',today:()=>'2026-01-01',workspaceDay:'2026-01-01',
  writeWorkspaceScreen:(_,body)=>body,businessLedger:{render:()=>'<section>Company settings</section>'},
  window:{androidPush:{link:()=>'Push settings'},phoneLock:{link:()=>'Phone lock'}},
  safe:String,displayText:String,staffIcon:()=>'',btn:()=>'',installmentButton:()=>'',
  form:(key,fields)=>'<form data-form="'+key+'">'+fields+'</form>',
  currencyPreferencesFields:String,currencyPicker:()=>'',budgetingCurrencyCodes:code=>[code]
});
function check(html,columns,headings) {
  assert.equal(html.split('class="settings-column"').length-1,columns);
  assert.equal(html.split('data-closure="open"').length-1,1);
  assert.match(html,/<button type="button" data-closure="open">/);
  const danger=html.indexOf('<section class="closure-entry">');
  assert.ok(danger>html.lastIndexOf('</form>') && danger===html.lastIndexOf('<section'),
    'Danger zone should follow all currency forms and be the last section');
  if(columns) assert.ok(html.slice(html.lastIndexOf('class="settings-column"')).includes('</section><section class="closure-entry">'),
    'Danger zone should share the final card’s column');
  assert.deepEqual([...html.matchAll(/<h2>(.*?)<\/h2>/g)].map(match=>match[1]),[...headings,'Danger zone']);
}
const general=['Account settings','Bill reminders'], personal=[...general,'My budgeting currencies'];
check(settings(home,'Owner',[home]),2,personal);
check(settings(home,'Owner',[]),1,general);
for(const role of ['Owner','Viewer']) {
  const html=settings(family,role,[family,home]);
  check(html,2,[...personal,'Shared workspace currency']);
  assert.equal(html.includes('data-form="workspace-currency"'),role==='Owner');
  check(settings(family,role,[family]),2,[...general,'Shared workspace currency']);
  const company=settings(business,role,[business,home]);
  assert.ok(company.startsWith('<section>Company settings</section>'));
  check(company,0,[]);
}
console.log('Settings order passed for Personal, Family and Business, including missing personal currencies.');

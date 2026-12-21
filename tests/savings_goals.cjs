'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const crypto=require('node:crypto');
const source=name=>fs.readFileSync('dist/'+name+'.js','utf8');
let panel,editor,onClose,click,readStub,writeStub;
const writes=[];
const dlg={
  open:false,querySelector:()=>panel,contains:p=>panel===p,
  addEventListener(event,fn){assert.equal(event,'close');onClose=fn;},
  close(){this.open=false;onClose?.();}
};
const context=vm.createContext({
  crypto,Intl,Date,Map,Set,navigator:{language:'en-ZA'},pageForms:new Map(),workspaceVisit:3,
  session:{user:{id:'owner'}},data:{w:{id:'home',kind:'Personal',currency:'KWD',additional_currencies:['JPY']}},dlg,
  today:()=>'2028-04-09',document:{addEventListener(){}},
  modal(title,html){
    assert.equal(title,'Savings goals');assert.match(html,/class="sg"/);
    dlg.open=true;
    panel={
      innerHTML:'',focus(){},addEventListener(event,fn){assert.equal(event,'click');click=fn;},
      querySelector(selector){
        assert.equal(selector,'form');
        editor={querySelector:()=>({focus(){}}),querySelectorAll:()=>[]};
        return editor;
      }
    };
  },
  rpc:async(name,args)=>{
    if(name==='savings_goals')return readStub(args);
    assert.equal(name,'save_savings_goal');
    writes.push(JSON.parse(JSON.stringify(args)));
    return writeStub(args);
  },
  myBudgetingCurrencies:()=>['KWD','JPY']
});
const runtime=source('runtime');
vm.runInContext([runtime.slice(runtime.indexOf('const safe='),runtime.indexOf('// ISO')),
  runtime.slice(runtime.indexOf('const money'),runtime.indexOf('const today')),
  runtime.slice(runtime.indexOf('const field='),runtime.indexOf('const pagehead=')),
  source('currency-data'),source('currency-core'),source('currencies'),source('savings-goals')].join('\n'),context);
const open=()=>vm.runInContext('savingsGoals.open()',context);
const press=(savings,goal)=>click({target:{closest:()=>({dataset:{savings,goal}})}});
const save=(v,element=editor)=>context.pageForms.get('savings-goal')('savings-goal',v,element);
const model=(goals=[],role='Owner',workspace=context.data.w.id)=>({workspace,role,goals});
const goal={id:'goal',name:'<Beach> & travel',revision:3,currency:'KWD',target:'10.005',saved:'5.003',
  mine:'0.001',archived:false,due_on:'2028-04-08',recent:[{at:'2028-04-07T10:14:00Z',amount:'0.001',by_me:false}]};

(async()=>{
  readStub=args=>{assert.equal(args.p_workspace,'home');return model();};
  await open();
  assert.match(panel.innerHTML,/No goals yet/);assert.match(panel.innerHTML,/don’t move money/);
  press('create');
  assert.match(panel.innerHTML,/data-budget-only/);
  assert.match(panel.innerHTML,/step="0.001"/);
  await assert.rejects(save({name:'Test',target:'1.2',currency:'JPY'}),/decimal places/);
  await assert.rejects(save({name:'Test',target:'0',currency:'KWD'}),/positive amount/);
  assert.equal(writes.length,0);
  const entry={name:' Beach ',target:'99999999999999.999',currency:'KWD',due_on:'2030-06-01'};
  writeStub=()=>{throw Error('Offline');};
  await assert.rejects(save(entry),/Offline/);
  writeStub=()=>model([goal]);
  await save(entry);
  assert.deepEqual(writes[0],writes[1]);assert.equal(writes[0].p_goal,writes[0].p_request);
  assert.deepEqual(writes[0].p_values,{...entry,name:'Beach'});
  assert.match(panel.innerHTML,/Goal created/);
  assert.match(panel.innerHTML,/&lt;Beach&gt; &amp; travel/);assert.doesNotMatch(panel.innerHTML,/<Beach>/);
  assert.match(panel.innerHTML,/Target date passed/);assert.match(panel.innerHTML,/50%/);
  assert.match(panel.innerHTML,/value="5000"/);
  press('edit','goal');
  assert.doesNotMatch(panel.innerHTML,/currency-query/);
  await assert.rejects(save({name:'Goal',target:'5'}),/below/);
  await press('back');
  dlg.close();

  context.data={w:{id:'family',kind:'Family',currency:'USD'}};
  readStub=()=>model([goal],'Member');
  await open();
  assert.match(panel.innerHTML,/Another member/);assert.match(panel.innerHTML,/Your share/);
  assert.doesNotMatch(panel.innerHTML,/data-savings="(create|edit|archive)"/);
  assert.match(panel.innerHTML,/data-savings="reduce"/);
  press('reduce','goal');
  assert.match(panel.innerHTML,/max="0.001"/);
  writeStub=()=>model([{...goal,saved:'5.002',mine:'0',revision:4}],'Member');
  await save({amount:'0.001'});
  assert.equal(writes.at(-1).p_revision,3);
  assert.deepEqual(writes.at(-1).p_values,{amount:'0.001',currency:'KWD'});
  assert.doesNotMatch(panel.innerHTML,/data-savings="reduce"/);
  press('add','goal');assert.match(panel.innerHTML,/max="5.003"/);
  writeStub=()=>model([{...goal,saved:goal.target,revision:5}],'Member');
  await save({amount:'5.003'});
  assert.equal(writes.at(-1).p_revision,4);assert.match(panel.innerHTML,/Goal reached/);
  assert.match(panel.innerHTML,/100%/);assert.doesNotMatch(panel.innerHTML,/data-savings="add"/);
  readStub=()=>model([{...goal,saved:'0.001'}],'Viewer');
  await press('refresh');
  assert.match(panel.innerHTML,/Less than 1%/);assert.match(panel.innerHTML,/read-only/);
  assert.doesNotMatch(panel.innerHTML,/data-savings="(create|add|reduce|archive|edit)"/);
  readStub=()=>model([{...goal,archived:true}],'Reviewer');
  await press('refresh');
  assert.match(panel.innerHTML,/Archived goals/);assert.match(panel.innerHTML,/Restore goal/);
  press('reopen','goal');
  writeStub=()=>model([goal],'Reviewer');
  await save({});
  assert.equal(writes.at(-1).p_action,'reopen');assert.match(panel.innerHTML,/Goal restored/);
  press('archive','goal');
  context.workspaceVisit++;
  await assert.rejects(save({}),/current workspace/);
  dlg.close();

  readStub=()=>model([goal],'Owner','other');
  await open();assert.doesNotMatch(panel.innerHTML,/Beach/);assert.match(panel.innerHTML,/Retry/);
  let resolve;
  readStub=()=>new Promise(done=>{resolve=done;});
  const loading=press('refresh');
  context.session.user.id='other-user';
  resolve(model([goal]));
  await loading;assert.doesNotMatch(panel.innerHTML,/Beach/);
  dlg.close();
  context.data={w:{kind:'Business'}};
  await open();assert.equal(dlg.open,false);
  console.log('Savings goals UI, precision, role controls, retry and workspace checks passed.');
})().catch(error=>{console.error(error);process.exitCode=1;});

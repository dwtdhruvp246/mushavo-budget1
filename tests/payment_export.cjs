'use strict';

// Controls 10–24, 36, 38–40, 51–52, 58–60, 79–80, 83–84, 90–92 and 97.
// Run the same customer-side formatter, amount arithmetic, UI handlers and
// access requests for the website and the Android shell, entirely offline.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const {test}=require('node:test');

function fixture({kind='Family',android=false}={}) {
  const w={id:'home',owner_id:kind==='Family'?'other':'fixture',kind,plan:kind,
    currency:'USD',name:'Private household',suspended:false,paid_through:'2099-04-30T12:00:00Z'};
  const bills=[
    {id:'power',workspace_id:w.id,name:' =Power "West"',currency:'USD',category:'Fuel',
      installment_plan:{slots:[{nominal_due:'2024-01-30',effective_due:'2024-03-01'}]}},
    {id:'coffee',workspace_id:w.id,name:'Café, lunch',currency:'KWD',category:'<Tea>',purchase:true},
    {id:'ticket',workspace_id:w.id,name:'Ticket',currency:'JPY',category:'Travel'},
    {id:'wrong',workspace_id:'another',name:'Private rent',currency:'JPY',category:'Private category'}
  ];
  const pay=(bill_id,paid_date,amount,extra={})=>({bill_id,paid_date,amount,method:'Card',due_date:'2024-01-30',
    payer:'uuid-payer',payer_name:'Jo',recorder_name:'Bill',notes:'Private notes',proof_path:'private-proof',...extra});
  const payments=[
    pay('power','2024-03-01','100.00',{reference:'Later'}),
    pay('coffee','2024-02-29','3.005',{payer:'another-uuid',payer_name:'<Sam>',reference:'\t＃Coffee'}),
    pay('ticket','2024-02-21','201',{method:'＠card',payer:'third-person',reference:'\u0001+formula'}),
    pay('power','2024-02-18','0.01',{payer_name:'Old name',reference:'＋2'}),
    pay('power','2024-02-15','12.00',{voided_at:'2024-03-01T01:00:00+02:00'}),
    pay('power','2024-02-01','19.99',{reference:'=2+2'}),
    pay('wrong','2024-02-01','5',{payer_name:'Other workspace'}),
    pay('power','2024-02-01','5',{bills:{workspace_id:'another'},reference:'Other workspace'}),
    pay('power','2024-01-31','10',{reference:'Earlier'})
  ];
  const scope={w,bills,payments,userId:'fixture',role:kind==='Family'?'Member':undefined};
  const session={user:{id:'fixture'},access_token:'fictional',appAccess:{customer:true}};
  const calls=[],files=[],done=[],toast={},hooks={},controls={},preview={};
  const response={space:{...w},role:scope.role||'Owner'};
  const button={closest:selector=>selector==='[data-pe-download]'?button:panel,disabled:false};
  const panel={
    isConnected:true,dataset:{},setAttribute(){},removeAttribute(){},
    querySelector(selector){
      if(selector==='[data-pe-preview]') return preview;
      if(selector==='[data-pe-download]') return button;
      return controls[selector.match(/"(\w+)"/)[1]];
    }
  };
  let blob;
  class Download extends URL {
    static createObjectURL(value) {blob=value;return 'blob:fake';}
    static revokeObjectURL(url) {assert.equal(url,'blob:fake');done.push('revoked');}
  }
  const context=vm.createContext({
    scope,account:session,Blob,URL:Download,URLSearchParams,navigator:{language:'en-ZA'},
    location:{search:'?workspace=home&tab=Reports',pathname:'/workspace'},
    localStorage:{getItem:()=>null},clearTimeout(){},setTimeout(fn,ms){if(ms===1000)fn();},
    window:{MUSHAVO_CONFIG:{url:'https://fixture.invalid',key:'test'}},
    document:{
      querySelector:selector=>selector==='#toast'?toast:{},addEventListener(event,fn){hooks[event]=fn;},
      createElement:tag=>({click(){files.push({name:this.download,href:this.href,tag,blob});}}),
      body:{classList:{contains:name=>android && name==='android-pilot'}}
    },
    unsavedWork:{begin(){done.push('started');return ()=>done.push('finished');}},
    async fetch(url,options) {
      const path=new URL(url);
      calls.push({path,options});
      // Let the test simulate losing access while the request is in flight.
      await Promise.resolve();
      if(response.error)throw Error('private network detail');
      const result=path.pathname.endsWith('/member_role')?response.role:response.space?[response.space]:[];
      return {ok:true,status:200,text:async()=>JSON.stringify(result)};
    }
  });
  const run=code=>vm.runInContext(code,context);
  for (const file of ['currency-data','currency-core','runtime','app','shared','payment-export'])
    run(fs.readFileSync('dist/'+file+'.js','utf8'));
  run('session=account;data=scope');
  function render(period='2024-02') {
    const html=context.paymentExport.render(scope,period,'USD');
    if (!html) return '';
    panel.dataset.paymentExport=html.match(/data-payment-export="(\d+)"/)[1];
    for(const key of ['start','end','currency','category','payer','status']) {
      assert.match(html,new RegExp('data-pe="'+key+'"'));
      controls[key]={value:key==='currency'?'USD':'',closest:()=>panel,hasAttribute:attr=>attr==='data-pe'};
    }
    for(const key of ['start','end'])controls[key].value=html.match(new RegExp('data-pe="'+key+'" value="([0-9-]+)"'))[1];
    hooks.change({target:controls.start});
    return html;
  }
  function update(key,value) {
    controls[key].value=value;
    hooks.change({target:controls[key]});
  }
  const click=()=>hooks.click({target:button});
  return {scope,session,context,calls,response,files,done,toast,panel,button,preview,render,update,click};
}

test('Paid dates include both boundaries and preserve original, effective and reversed values',async()=>{
  const x=fixture();
  const html=x.render();
  assert.match(html,/Export payments CSV/);
  assert.match(html,/2024-02-29/);
  assert.match(html,/&lt;Sam&gt;/);
  assert.match(html,/&lt;Tea&gt;/);
  assert.doesNotMatch(html,/<Sam>|<Tea>|Private|Other workspace|uuid-payer/);
  assert.match(x.preview.textContent,/3 records · 1 reversed · Net paid USD\s*20[.,]00/);
  x.update('currency','');
  assert.match(x.preview.textContent,/5 records · 1 reversed · Net paid JPY\s*201 · KWD\s*3[.,]005 · USD\s*20[.,]00/);
  await x.click();
  assert.equal(x.calls.length,2);
  assert.equal(x.calls[0].path.searchParams.get('id'),'eq.home');
  assert.equal(x.calls[0].path.searchParams.get('paid_through'),'gt.now');
  assert.equal(x.calls[1].path.pathname,'/rest/v1/rpc/member_role');
  assert.deepEqual(JSON.parse(x.calls[1].options.body),{w:'home'});
  const file=x.files[0],csv=await file.blob.text();
  assert.equal(file.name,'mushavo-payments-2024-02-01-to-2024-02-29.csv');
  assert.equal(file.tag,'a');
  assert.equal(file.href,'blob:fake');
  assert.deepEqual(x.done,['started','revoked','finished']);
  assert.equal(csv.split('\r\n').length,6);
  assert.match(csv,/"2024-02-01","Bill","' =Power ""West""","Fuel","Jo","Card","'=2\+2","Paid","USD","19.99","19.99","2024-01-30","2024-03-01"/);
  assert.match(csv,/"2024-02-29","Purchase","Café, lunch","<Tea>","<Sam>","Card","'\t＃Coffee","Paid","KWD","3.005","3.005"/);
  assert.match(csv,/"'＠card","'\u0001\+formula","Paid","JPY","201","201"/);
  assert.match(csv,/"'＋2","Paid","USD","0.01","0.01"/);
  assert.match(csv,/"Reversed","USD","12.00","0.00","2024-01-30","2024-03-01","Bill","2024-02-29T23:00:00.000Z"/);
  assert.doesNotMatch(csv,/Earlier|Later|uuid|Private|private-proof|Other workspace/);
});

test('Category, payer identity, reversal and range controls compose without mixing currencies',async()=>{
  const x=fixture();
  x.render();
  x.update('currency','');
  x.update('payer','1');
  assert.match(x.preview.textContent,/3 records/); // same payer under an old name, excluding another Jo
  x.update('status','Paid');
  assert.match(x.preview.textContent,/2 records/);
  x.update('status','Reversed');
  assert.match(x.preview.textContent,/1 record · 1 reversed · Net paid USD\s*0[.,]00/);
  x.update('category','Travel');
  assert.match(x.preview.textContent,/No payments match/);
  assert.ok(x.button.disabled);
  x.update('payer','');
  x.update('status','');
  assert.match(x.preview.textContent,/1 record · Net paid JPY\s*201/);
  x.update('start','2024-03-01');
  assert.ok(x.button.disabled);
  assert.match(x.preview.textContent,/end date/);
  x.update('start','2024-02-30');
  assert.ok(x.button.disabled);
  await x.click();
  assert.equal(x.calls.length,0);
  x.update('start','2024-02-21');
  x.update('end','2024-02-21');
  await x.click();
  const csv=await x.files[0].blob.text();
  assert.equal(csv.split('\r\n').length,2);
  assert.match(csv,/Ticket/);
});

test('Free, expired, suspended, other-account, staff-only and Business workspaces have no detailed control',()=>{
  for(const change of [
    x=>x.scope.w.plan='Free',x=>x.scope.w.suspended=true,x=>x.scope.w.paid_through=null,
    x=>x.scope.w.paid_through='2001-01-01',x=>x.session.user.id='another',
    x=>x.session.appAccess.customer=false,x=>x.session.appAccess.staff_mfa_required=true,
    x=>x.scope.role=null,x=>x.scope.w.kind=x.scope.w.plan='Business'
  ]) {
    const x=fixture();
    change(x);
    assert.equal(x.render(),'');
  }
  const personal=fixture({kind:'Personal'});
  personal.scope.w.owner_id='another';
  assert.equal(personal.render(),'');
});

test('Role removal, plan changes and stale screens stop a pending export without disclosing server errors',async()=>{
  for (const change of [
    x=>x.response.role=null,x=>x.response.role='Viewer',x=>x.response.space=null,x=>x.response.space.id='another',
    x=>x.response.space.plan='Free',x=>x.response.space.suspended=true,x=>x.response.space.paid_through='2000-01-01',
    x=>x.response.error=true,x=>x.session.user.id='another',x=>x.scope.w.id='another',x=>x.panel.isConnected=false,
    x=>x.context.location.search='?tab=Payments',x=>x.scope.payments=[],x=>x.update('status','Paid')
  ]) {
    const x=fixture();
    x.render();
    const result=x.click();
    change(x);
    await result;
    assert.equal(x.files.length,0,String(change));
    assert.doesNotMatch(x.toast.textContent||'',/private network detail/);
    assert.deepEqual(x.done,['started','finished']);
  }
});

test('Android keeps payment CSV in the native flow and refuses a missing transport',async()=>{
  const x=fixture({kind:'Personal',android:true});
  assert.match(x.render(),/Share payments CSV/);
  await x.click();
  assert.match(x.toast.textContent,/Sharing is unavailable/);
  const shares=[];
  x.context.mobileTransport={sharePayments(...args){shares.push(args);}};
  await Promise.all([x.click(),x.click()]);
  assert.equal(shares.length,1);
  const [start,end,csv,active]=shares[0];
  assert.equal(start,'2024-02-01');
  assert.equal(end,'2024-02-29');
  assert.match(csv,/^\uFEFF"Paid date"/);
  assert.equal(active(),true);
  x.scope.w.suspended=true;
  assert.equal(active(),false);
  assert.equal(x.files.length,0);
});

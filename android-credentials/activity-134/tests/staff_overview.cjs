'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');

const context=vm.createContext({Intl,URLSearchParams,Date,pageForms:new Map(),document:{addEventListener(){}},q:path=>'/rest/v1/'+path});
const run=source=>vm.runInContext(source,context);
run(fs.readFileSync('dist/plan-comparison.js','utf8'));
run(fs.readFileSync('dist/staff.js','utf8'));
const json=source=>JSON.parse(run(`JSON.stringify(${source})`));
async function test(){
  const now=new Date('2026-11-01T00:05:00.000Z');
  context.now=now;
  context.services=[{key:'tickets',buckets:[
    {day:'2026-10-02',count:50},{day:'2026-10-03',count:2},{day:'2026-10-25',count:7},
    {day:'2026-10-26',count:3},{day:'2026-11-01',count:4},{day:'2026-11-02',count:8}]}];
  const week=json('staffActivityBuckets(services,now,7)');
  assert.deepEqual(week.map(bin=>bin.total),[3,0,0,0,0,0,4]);
  const month=json('staffActivityBuckets(services,now,30)');
  assert.equal(month.reduce((sum,b)=>sum+b.total,0),16);
  assert.equal(month[0].start,Date.parse('2026-10-03T00:00:00Z'));
  const leap=json("staffActivityBuckets([{buckets:[{day:'2024-02-29',count:5}]}],new Date('2024-03-01T00:01:00Z'),7)");
  assert.deepEqual(leap.map(bin=>bin.total),[0,0,0,0,0,5,0]);
  context.anchor=new Date('2024-03-01T00:05:20.000Z');
  context.sparse=[{key:'tickets',label:'Tickets',buckets:[],extended:{
    days:[['2023-12-02',1000],['2023-12-03',100],['2024-01-31',1],['2024-02-01',2],
      ['2024-02-25',3],['2024-02-26',4],['2024-02-29',5],['2024-03-01',6],['2024-03-02',1000]]
      .map(([day,count])=>({day,count})),
    months:[['2023-12-01',100],['2024-01-01',1],['2024-02-01',14],['2024-03-01',6],['2024-04-01',1000]]
      .map(([month,count])=>({month,count})),
    hours:[{slot:0,count:5},{slot:5,count:6}]
  }}];
  const bins=period=>json('staffActivityBuckets(sparse,anchor,"'+period+'")');
  const hours=bins('24h');
  assert.deepEqual(hours.map(b=>b.total),[5,0,0,0,0,6]);
  assert.equal(hours[0].start,Date.parse('2024-02-29T00:05:20Z'));
  assert.equal(hours.at(-1).end,context.anchor.getTime());
  assert.deepEqual(bins('week').map(b=>b.total),[4,0,0,5,6],'Weeks start on Monday UTC');
  assert.deepEqual(bins('today').map(b=>b.total),[6]);
  assert.deepEqual(bins('yesterday').map(b=>b.total),[5]);
  assert.deepEqual(bins('month').map(b=>b.total),[6],'The first day must not include future rows');
  const previous=bins('last-month');
  assert.equal(previous.at(-1).end,Date.parse('2024-02-29T00:00:00Z'));
  assert.equal(previous.reduce((sum,b)=>sum+b.total,0),14);
  assert.equal(bins('90').length,6);
  assert.equal(bins('90').reduce((sum,b)=>sum+b.total,0),121);
  assert.deepEqual(bins('year').map(b=>b.total),[1,14,6]);
  const december=json("staffActivityBuckets(sparse,new Date('2024-01-01T00:00:00Z'),'last-month')");
  assert.equal(december[0].start,Date.parse('2023-12-01T00:00:00Z'));
  assert.equal(december.at(-1).end,Date.parse('2023-12-31T00:00:00Z'));
  assert.equal(december.reduce((sum,b)=>sum+b.total,0),1100);
  assert.deepEqual(json("permittedStaffTabs('Support')"),['Dashboard','Enquiries','Support']);
  assert.deepEqual(json("permittedStaffTabs('Finance')"),['Dashboard','Finance']);
  assert.deepEqual(json("permittedStaffTabs('other')"),[]);
  assert.ok(json("permittedStaffTabs('Super Admin')").includes('Payment Methods'));
  for (const role of ['Support','Finance']) {
    assert.throws(()=>run("renderStaffPage('Payment Methods','"+role+"',[])"),/does not have access/);
  }

  const users=[{user_id:'one',email:'one@example.invalid',confirmed:false},
    {user_id:'two',email:'two@example.invalid',confirmed:true}];
  context.heading=(title,control='')=>title+control;
  context.action=(label,attr,id)=>label+' '+attr+' '+id;
  context.box=content=>content;
  context.safe=value=>String(value??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
  context.displayText=context.safe;
  context.exampleWorkspace={wid:'demo',workspace:'A & B',kind:'Family',plan:'Premium',email:'<member>@example.invalid'};
  const workspaceList=run("renderStaffPage('Workspaces','Super Admin',{rows:[exampleWorkspace],total:51},50).body");
  const preview=run('directoryPreview({directory:[exampleWorkspace]})');
  for (const view of [workspaceList,preview]) {
    for (const label of ['Workspace','Type','Plan']) {
      assert.ok(view.includes('<th scope="col">'+label+'</th>') && view.includes('data-label="'+label+'"'),label);
    }
    assert.ok(view.includes('A &amp; B') && view.includes('tab=Workspaces&amp;record=demo'));
  }
  assert.match(workspaceList,/record=demo&amp;offset=50/);
  assert.match(workspaceList,/data-label="Email".*&lt;member&gt;@example.invalid/);
  assert.doesNotMatch(preview,/Email|example.invalid/);
  assert.match(run("renderStaffPage('Workspaces','Super Admin',{rows:[],total:0}).body"),/No workspaces have been created/);
  for (const role of ['Support','Finance']) {
    for (const tab of ['Analytics','Workspaces']) {
      assert.throws(()=>run("renderStaffPage('"+tab+"','"+role+"',{})"),/does not have access/);
    }
  }
  context.money=(amount,currency)=>currency+' '+amount;
  context.users={rows:users,total:2};
  const directory=run("renderStaffPage('Users','Super Admin',users)");
  assert.match(directory.body,/Customer accounts/);
  assert.ok(!directory.body.includes('pagination'));
  for (const [id,confirmation] of [['one','Email confirmation pending'],['two','Email confirmed']]) {
    assert.ok(directory.body.includes('href="/admin?tab=Users&amp;record='+id+'"'));
    assert.ok(directory.body.includes(id+'@example.invalid') && directory.body.includes(confirmation));
    assert.ok(directory.body.includes('Family ownership allowance family-allowance '+id));
  }
  context.accountsPage={rows:users,total:52};
  const lastPage=run("renderStaffPage('Users','Super Admin',accountsPage,50).body");
  assert.match(lastPage,/51–52 of 52/);
  assert.match(lastPage,/data-staff-offset="0">Previous/);
  assert.match(lastPage,/data-staff-offset="100" disabled>Next/);
  assert.match(lastPage,/record=one&amp;offset=50/,'A record link retains its directory page');
  assert.throws(()=>run("renderStaffPage('Users','Support',users)"),/does not have access/);
  const price={id:'offer-two',plan:'Business',cycle:'Annual',currency:'KWD',amount:'512.345',included_seats:null,
    monthly_seat_price:'1.111',term_seat_price:'10.000',payment_instructions:'Include <reference>'};
  const catalog={plan:'Business',title:'Business',description:'Team spending',available:false,
    included_seats:8,item_limit:null,features:['Finance analytics','Approval controls','New <feature>','New <feature>']};
  Object.assign(context,{price,catalog});
  const priceList=run("renderStaffPage('Plans','Super Admin',{rows:[price],total:51},50)");
  assert.ok(priceList.body.includes('tab=Plans&amp;record=offer-two&amp;offset=50') && priceList.body.includes('512.345'));
  assert.ok(priceList.body.includes('Edit price price offer-two') && priceList.body.includes('Add price'));
  const details=run("renderStaffRecord('Plans','Super Admin',{record:price,catalog},price.id,50,0)");
  assert.equal(details.prices[0],price,'The detail view keeps the raw offer for the existing edit form');
  assert.ok(details.body.includes('tab=Plans&amp;offset=50') && details.body.includes('Edit price price offer-two'));
  for (const value of ['512.345','10.000 per year','1.111','8 (plan default)','Unlimited','Closed to new purchases','request instructions from the team'])
    assert.ok(details.body.includes(value),'Missing offer detail '+value);
  assert.ok(details.body.includes('data-feature="Approval controls" data-included="true"'));
  assert.ok(details.body.includes('data-feature="Full audit history" data-included="false"'));
  assert.equal(details.body.split('data-feature="New &lt;feature&gt;"').length,2,'Every extra live feature appears once');
  assert.ok(!details.body.includes('<feature>') && !details.body.includes('reference'));
  assert.ok(run("staffPriceDetail({...price,currency:'USD'},catalog).body").includes('tab=Payment+Methods'));
  const override=run("staffPriceDetail({...price,included_seats:3,term_seat_price:null,monthly_seat_price:'0.000'},{...catalog,item_limit:25}).body");
  assert.ok(override.includes('<dd>3</dd>') && override.includes('<dd>25</dd>') && override.includes('0.000 per month'));
  const missing=run("staffPriceDetail(price,null).body");
  assert.ok(missing.includes('Feature catalogue unavailable') && !missing.includes('Unlimited') && !missing.includes('data-included'));
  assert.match(run("renderStaffRecord('Plans','Super Admin',{record:null},'gone',0,0).body"),/record is unavailable/);
  for(const role of ['Finance','Support'])
    assert.throws(()=>run("renderStaffRecord('Plans','"+role+"',{record:price,catalog},price.id,0,0)"),/does not have access/);
  context.invoice={id:'invoice-a',user_id:'buyer',workspace_id:'space-a',workspace_name:'Fixture space',
    plan:'Family',currency:'KWD',amount:'123.456',status:'In review',account:{id:'buyer',email:'buyer@example.invalid',profile_available:true},
    payer_name:'Someone <else>',created_at:'2026-11-04T00:00:00Z',payment_date:'2026-11-02'};
  const full=run("staffInvoiceDetail(invoice,'Super Admin').body");
  assert.match(full,/Someone &lt;else&gt;/);
  assert.ok(!full.includes('<else>'));
  assert.ok(full.includes('buyer@example.invalid') && full.includes('123.456'));
  assert.ok(full.includes('tab=Users&amp;record=buyer') && full.includes('tab=Workspaces&amp;record=space-a'));
  const former=run("staffInvoiceDetail({...invoice,account:{...invoice.account,profile_available:false}},'Super Admin').body");
  assert.ok(former.includes('buyer@example.invalid') && !former.includes('tab=Users&amp;record=buyer'));
  const finance=run("staffInvoiceDetail(invoice,'Finance').body");
  assert.ok(!finance.includes('tab=Users') && !finance.includes('tab=Workspaces'));
  context.paymentCountryName=code=>({ZW:'Zimbabwe',ZA:'South Africa'})[code];
  assert.match(run("staffInvoiceDetail({...invoice,payment_country:'ZA'},'Finance').body"),/Payment country<\/dt><dd>South Africa/);
  assert.match(run("staffInvoiceDetail({...invoice,quote_snapshot:{payment_country:'ZW'}},'Super Admin').body"),/Payment country<\/dt><dd>Zimbabwe/);
  assert.match(finance,/Payment country<\/dt><dd><span class="muted">Not recorded/);
  context.requests={rows:[],total:0,payment_request_count:53,payment_requests:[
    {id:'oldest',email:'fixture+first@example.invalid',country:'ZA',plan:'Family',cycle:'Monthly',currency:'USD',created_at:'2026-12-01T08:00:00Z'},
    {id:'second',email:'<blocked>@example.invalid',country:'ZW',plan:'Business',cycle:'Annual',currency:'USD',created_at:'2026-12-02T08:00:00Z'}
  ]};
  for (const role of ['Finance','Super Admin']) {
    const requests=run("renderStaffPage('Finance','"+role+"',requests).body");
    assert.ok(requests.includes('53') && requests.includes('South Africa') && requests.includes('Zimbabwe'));
    assert.ok(requests.includes('data-staff-answer-request="oldest"') && requests.includes('fixture+first@example.invalid'));
    assert.ok(!requests.includes('<blocked>') && requests.includes('&lt;blocked&gt;'));
  }
  assert.ok(!run("renderStaffPage('Finance','Finance',requests,50).body").includes('data-staff-answer-request'));
  assert.throws(()=>run("renderStaffPage('Finance','Support',requests)"),/does not have access/);
  assert.match(run("staffInvoiceDetail({...invoice,payer_name:null},'Finance').body"),/Payer name \(reported\)<\/dt><dd><span class="muted">Not recorded/);
  assert.match(run("staffInvoiceDetail({...invoice,payer_name:null,amount:'0.000'},'Finance').body"),/No payment required/);
  const opened=new Date('2026-10-31T23:59:40.000Z');
  const pages=new Map([['Users',{result:directory,fetchedAt:opened}]]);
  context.pages=pages;
  assert.equal(run("cachedStaffSection(pages,'Users',new Date('2026-10-31T23:59:59.000Z'))"),directory);
  assert.equal(run("cachedStaffSection(pages,'Users',new Date('2026-11-01T00:00:01.000Z'))"),null,
    'A saved UTC activity period must expire at midnight');
  pages.get('Users').fetchedAt=new Date(now.getTime()-30000);
  assert.equal(run("cachedStaffSection(pages,'Users',now)"),null,'Section freshness expires after 30 seconds');

  const services=['enquiries','tickets','invoices'].map(key=>({key,count:2,buckets:[{day:'2026-11-01',count:2}],recent:[]}));
  const workspaces={mix:[{kind:'Personal',count:1},{kind:'Family',count:0},{kind:'Business',count:0}],
    total:1,customers:1,prices:0,directory:[]};
  context.snapshot={overview:{now:now.toISOString(),services,workspaces}};
  const analytics=run("renderStaffPage('Analytics','Super Admin',snapshot).overview");
  assert.equal(analytics.workspaces,workspaces);
  assert.equal(analytics.now.toISOString(),now.toISOString());
  assert.deepEqual(Array.from(analytics.services,s=>s.label),['Enquiries','Tickets','Invoices']);
  assert.deepEqual(json("renderStaffPage('Dashboard','Finance',snapshot).overview.services.map(s=>s.tab)"),['Finance']);
  assert.equal(run("renderStaffPage('Dashboard','Support',snapshot).overview.workspaces"),null);
  context.location={search:'?tab=Dashboard&period=__proto__'};
  assert.equal(String(run('activityPeriod()')),'7');
  const chart=(role,period)=>run("activityChart(renderStaffPage('Dashboard','"+role+"',snapshot).overview,'"+period+"')");
  assert.match(chart('Super Admin','7'),/<b>6<\/b>/);
  assert.match(chart('Super Admin','30'),/<b>6<\/b>/);
  assert.match(chart('Super Admin','90'),/unavailable/i);
  assert.doesNotMatch(chart('Super Admin','90'),/No new activity|staff-chart-total/);
  services.forEach((service,i)=>service.extended={days:[],hours:[],months:[{month:'2026-01-01',count:2**i}]});
  assert.match(chart('Super Admin','24h'),/No new activity/);
  assert.match(chart('Super Admin','year'),/<b>7<\/b>/);
  assert.match(chart('Support','year'),/<b>3<\/b>/);
  assert.doesNotMatch(chart('Support','year'),/Invoices/);
  assert.match(chart('Finance','year'),/<b>4<\/b>/);
  assert.doesNotMatch(chart('Finance','year'),/Enquiries|Tickets/);
  const stored={access_token:'current',user:{id:'fixture-one'},appAccess:{staff_role:'Support'}};
  const state={stored:JSON.stringify(stored),clears:0,closes:0,redirect:null,opens:0};
  Object.assign(context,{state,loc:()=>'/admin',root:{replaceChildren(){state.clears++;}},
    dlg:{open:true,close(){this.open=false;state.closes++;}},session:stored,
    localStorage:{getItem:()=>state.stored},location:{replace(path){state.redirect=path;}},
    adminData:{pages:new Map()}});
  if (process.argv[2]==='--android') {
    context.sessionStorage=context.localStorage;
    delete context.localStorage;
    context.savedSession={flush:async()=>{state.flushes=(state.flushes||0)+1;}};
  }
  run("adminPage = async () => { state.opens++; };");
  const initialRevision=run('staffRequest');
  state.stored=JSON.stringify({...stored,access_token:'refreshed'});
  await run('syncStaffSession()');
  assert.equal(run('session.access_token'),'refreshed');
  assert.equal(state.clears,0,'A normal same-account token rotation retains the current section');
  await run('syncStaffSession(true)');
  assert.equal(state.opens,1,'A back-forward cache restore requires fresh access');
  assert.equal(state.clears,1);
  assert.equal(run('adminData'),null);
  state.stored=JSON.stringify({...stored,user:{id:'different-person'}});
  await run('syncStaffSession()');
  assert.equal(state.redirect,'/app.html');
  assert.equal(state.closes,1);
  assert.equal(run('staffRequest'),initialRevision+2,'A response started for the earlier identity cannot repaint');
  state.stored=null;
  state.redirect=null;
  await run('syncStaffSession()');
  assert.equal(state.redirect,'/app.html');
  assert.equal(run('session'),null,'External sign-out clears the in-memory staff identity');
  const codeGate={isConnected:true,removeAttribute(){}}, submit={disabled:false}, errorText={textContent:''};
  Object.assign(context,{root:{querySelector:()=>codeGate},session:stored,dlg:{open:false,close(){}},
    api:async()=>({factors:[{id:'first',status:'unverified',factor_type:'totp'},
      {id:'backup',status:'verified',factor_type:'totp',friendly_name:'Backup authenticator'}]})});
  await run('staffCodeGate(()=>true)');
  assert.equal(context.adminData,null);
  assert.match(codeGate.innerHTML,/value="backup"/);
  assert.ok(!codeGate.innerHTML.includes('value="first"'));
  const form={isConnected:true,elements:{factor:{value:'backup'},code:{value:'123456'}},
    matches:()=>true,closest:()=>null,hasAttribute:()=>false,querySelector:sel=>sel==='[role=alert]'?errorText:submit};
  const steps=[];
  Object.assign(context,{subject:{target:form,preventDefault(){}},setSession(value){context.session=value;},
    api:async(path,options)=>{
      steps.push({path,body:options.body});
      return path.endsWith('/challenge')?{id:'fixture-challenge'}:{access_token:'second-factor',refresh_token:'rotated'};
    }});
  const opens=state.opens;
  await run('submitStaffAuthenticator(subject)');
  assert.deepEqual(steps.map(step=>step.path),['/auth/v1/factors/backup/challenge','/auth/v1/factors/backup/verify']);
  assert.equal(steps[1].body.challenge_id,'fixture-challenge');
  assert.equal(context.session.user.id,stored.user.id);
  assert.equal(context.session.refresh_token,'rotated');
  if (process.argv[2]==='--android') assert.equal(state.flushes,1,'Android must persist the verified session');
  assert.equal(state.opens,opens+1);
  for(const max of [0,1,3,5,9,11,51,111,999]){
    const scale=run(`chartScale(${max})`);
    assert.ok(scale>=max && Number.isInteger(scale/2));
  }
  const allowance=context.pageForms.get('staff-family-allowance'),writes=[];
  Object.assign(context,{adminData:{role:'Finance'},rpc:async(name,args)=>writes.push([name,args]),notify(){}});
  await assert.rejects(allowance(null,{user_id:'account',limit:'3'}),/Super Admin/);
  context.adminData.role='Super Admin';
  await assert.rejects(allowance(null,{user_id:'account',limit:'-1'}),/whole number/);
  await allowance(null,{user_id:'account',limit:'3'});
  assert.equal(writes.length,1);
  assert.equal(writes[0][0],'staff_family_allowance');
  assert.equal(writes[0][1].p_user_id,'account');
  assert.equal(writes[0][1].p_limit,3);
  const priceWrites=[];
  Object.assign(context,{adminData:{role:'Super Admin',prices:[price]},currencies:new Set(['KWD']),
    minorUnits:value=>BigInt(value.replace('.','')),decimalAmount:units=>String(units/1000n)+'.'+String(units%1000n).padStart(3,'0'),
    api:async(path,{body})=>{priceWrites.push({path,body});return [{id:price.id}];},
    post:async(path,body)=>priceWrites.push({path,body})});
  await run('writeStaffPrice(price)');
  await run("writeStaffPrice({...price,id:null,plan:'Personal'})");
  assert.equal(priceWrites.length,2);
  assert.equal(priceWrites[0].path,'/rest/v1/prices?id=eq.offer-two&select=id');
  assert.equal(priceWrites[0].body.term_seat_price,'10.000');
  assert.equal(priceWrites[1].body.included_seats,1);
  for (const {body} of priceWrites) {
    assert.equal(body.amount,'512.345');
    assert.ok(!Object.hasOwn(body,'payment_instructions'),'Pricing must not overwrite payment instructions');
  }
  console.log('Staff analytics, role-specific views, pricing and Payment Methods access passed.');
}
test().catch(error=>{console.error(error.message);process.exitCode=1;});

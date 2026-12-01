'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');

const context=vm.createContext({Intl,URLSearchParams,Date,pageForms:new Map(),document:{addEventListener(){}},q:path=>'/rest/v1/'+path});
const run=source=>vm.runInContext(source,context);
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
  assert.deepEqual(json("permittedStaffTabs('Support')"),['Dashboard','Enquiries','Support']);
  assert.deepEqual(json("permittedStaffTabs('Finance')"),['Dashboard','Finance']);
  assert.deepEqual(json("permittedStaffTabs('other')"),[]);

  const users=[{user_id:'one',email:'one@example.invalid',confirmed:false},
    {user_id:'two',email:'two@example.invalid',confirmed:true}];
  context.heading=title=>title;
  context.action=(label,attr,id)=>label+' '+attr+' '+id;
  context.box=content=>content;
  context.safe=value=>String(value??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
  context.displayText=context.safe;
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
  const stored={access_token:'current',user:{id:'fixture-one'},appAccess:{staff_role:'Support'}};
  const state={stored:JSON.stringify(stored),clears:0,closes:0,redirect:null,opens:0};
  Object.assign(context,{state,loc:()=>'/admin',root:{replaceChildren(){state.clears++;}},
    dlg:{open:true,close(){this.open=false;state.closes++;}},session:stored,
    localStorage:{getItem:()=>state.stored},location:{replace(path){state.redirect=path;}},
    adminData:{pages:new Map()}});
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
  console.log('Staff analytics: exact paginated totals, role-specific views and UTC activity periods passed.');
}
test().catch(error=>{console.error(error.message);process.exitCode=1;});

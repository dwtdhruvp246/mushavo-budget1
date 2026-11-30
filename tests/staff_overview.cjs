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
  context.services=[{key:'tickets',records:[
    {created_at:'2026-10-02T23:59:59.999Z'},{created_at:'2026-10-03T00:00:00Z'},
    {created_at:'2026-10-25T23:59:59.999Z'},{created_at:'2026-10-26T00:00:00Z'},
    {created_at:'2026-11-01T00:05:00Z'},{created_at:'2026-11-01T00:05:01Z'}]}];
  const week=json('staffActivityBuckets(services,now,7)');
  assert.deepEqual(week.map(bin=>bin.total),[1,0,0,0,0,0,1]);
  const month=json('staffActivityBuckets(services,now,30)');
  assert.equal(month.reduce((sum,b)=>sum+b.total,0),4);
  assert.equal(month[0].start,Date.parse('2026-10-03T00:00:00Z'));
  assert.deepEqual(json("permittedStaffTabs('Support')"),['Dashboard','Enquiries','Support']);
  assert.deepEqual(json("permittedStaffTabs('Finance')"),['Dashboard','Finance']);
  assert.deepEqual(json("permittedStaffTabs('other')"),[]);

  const items=[1,2,3,4,5], offsets=[];
  context.api=async (url,options)=>{
    const path=new URL(url,'https://fixture.invalid');
    const offset=Number(path.searchParams.get('offset'));
    offsets.push(offset);
    const rows=items.slice(offset,offset+2);
    return options?.withTotal?{rows,total:items.length}:rows;
  };
  const all=await run("staffRows('tickets',{select:'id',order:'id.asc'})");
  assert.deepEqual(Array.from(all),items);
  assert.deepEqual(offsets,[0,2,4],'Use server page size and finish reading every matching row');

  const users=[{user_id:'one',email:'one@example.invalid',confirmed:false},
    {user_id:'two',email:'two@example.invalid',confirmed:true}];
  const entries=[];
  context.line=(...args)=>{entries.push(args);return args.join(' ');};
  context.heading=title=>title;
  context.action=(label,attr,id)=>label+' '+attr+' '+id;
  context.box=content=>content;
  context.api=async url=>{
    const path=new URL(url,'https://fixture.invalid');
    assert.equal(path.pathname,'/rest/v1/rpc/customer_access_directory');
    assert.equal(path.searchParams.get('order'),'email.asc,user_id.asc');
    assert.equal(path.searchParams.has('approved'),false);
    return {rows:users.slice(),total:users.length};
  };
  const directory=await run("staffSection('Users','Super Admin',now)");
  assert.match(directory.body,/Customer accounts/);
  assert.deepEqual(entries,[['one@example.invalid','Email confirmation pending','Family ownership allowance family-allowance one'],
    ['two@example.invalid','Email confirmed','Family ownership allowance family-allowance two']]);
  const opened=new Date('2026-10-31T23:59:40.000Z');
  const pages=new Map([['Users',{result:directory,fetchedAt:opened}]]);
  context.pages=pages;
  assert.equal(run("cachedStaffSection(pages,'Users',new Date('2026-10-31T23:59:59.000Z'))"),directory);
  assert.equal(run("cachedStaffSection(pages,'Users',new Date('2026-11-01T00:00:01.000Z'))"),null,
    'A saved UTC activity period must expire at midnight');
  pages.get('Users').fetchedAt=new Date(now.getTime()-30000);
  assert.equal(run("cachedStaffSection(pages,'Users',now)"),null,'Section freshness expires after 30 seconds');

  context.names=['Personal','Family','Business'];
  const analyticsReads=[];
  context.api=async (url,options)=>{
    analyticsReads.push(new URL(url,'https://fixture.invalid').pathname.split('/').pop());
    return options?.withTotal ? {rows:[],total:0} : [];
  };
  context.dashboard={now,services:[],workspaces:null};
  const overview=await run("loadStaffOverview(permittedStaffTabs('Super Admin'),'Analytics',now,dashboard)");
  assert.equal(overview.services,context.dashboard.services);
  assert.equal(analyticsReads.length,6);
  assert.ok(analyticsReads.every(resource=>['platform_directory','customer_access_directory','prices'].includes(resource)),
    'Analytics reuses fresh Dashboard queue counts and activity for the same user and role');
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

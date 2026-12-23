'use strict';
// Test the production client against deterministic in-memory replies. The
// browser suite separately exercises the HTML forms, layout and native dialog.
const fs=require('node:fs'),assert=require('node:assert/strict'),vm=require('node:vm');
const source=name=>fs.readFileSync(__dirname+'/../dist/'+name+'.js','utf8');
const wait=()=>new Promise(done=>setImmediate(done));
let panel,badge,enabled=false,reads=0,requests=0,resolveRead,apiReply;
const form={elements:{push:{checked:false,focus(){}},email:{checked:true}},querySelector:()=>({})};
const fresh=()=>({isConnected:true,inert:false,setAttribute(){},querySelector:s=>s==='form'?form:{focus(){}}});
const node={closest:()=>({setAttribute:(_,label)=>badge=label})};
const dialog={open:false,querySelector:()=>panel,close(){this.open=false;panel.isConnected=false;}};
const company={kind:'Business',name:'A & B',id:'aaaaaaaa-2222-4444-aaaa-222222222222',owner_id:'owner',paid_through:'2099-01-01'};
const scope={w:company,userId:'owner',role:'Owner'};
const document={addEventListener(){},querySelectorAll:()=>[node],querySelector:s=>s==='[data-workspace-bell]'?{}:s==='#dialog'?dialog:null};
const ctx=vm.createContext({scope,document,navigator:{onLine:true},URLSearchParams,Intl,
  location:{pathname:'/workspace',search:''},localStorage:{getItem:()=>null},
  window:{addEventListener(){}},fakeModal:()=>{dialog.open=true;panel=fresh();},
  fakeApi:async(path,{body})=>{
    if(path.endsWith('business_notice_count')){
      reads++;
      return new Promise(resolve=>resolveRead=resolve);
    }
    assert.equal(path,'/rest/v1/rpc/business_notifications');
    assert.equal(body.p_workspace,company.id);
    requests++;
    if(!enabled)throw new Error('No backend');
    const {p_preferences:changes,p_read:read}=body;
    if(changes)Object.assign(apiReply.preferences,changes);
    for(const row of apiReply.items)if(read==='all'||read===row.id)row.unread=false;
    apiReply.unread=apiReply.items.filter(r=>r.unread).length;
    return apiReply;
  }});
const run=s=>vm.runInContext(s,ctx);
for(const file of ['runtime','workspace-frame','business-notices'])run(source(file));
run("data=scope;session={user:{id:'owner'}};api=fakeApi;modal=fakeModal;");
const click=async(notices,id)=>{
  panel.onclick({target:{closest:()=>({dataset:{notices,id}})}});
  await wait();
};
(async()=>{
  const base='?workspace='+company.id+'&tab=Overview&notices=1';
  ctx.location.search=base;
  assert.equal(run('workspaceSignInPath()'),'/app.html?next=reminder&'+base.slice(1));
  ctx.location.search='?invitations=1';
  assert.equal(run('workspaceSignInPath()'),'/app.html?next=reminder&invitations=1');
  for(const query of [base+'&tab=Team',base+'&notices=1',base+'&payment=bad',base.replace('Overview','Team'),base.replace(company.id,'wrong')]) {
    ctx.location.search=query;assert.equal(run('reminderReturnParams()'),null);
  }
  assert.match(run('workspaceHeader(data.w)'),/data-workspace-bell/);
  run('checkWorkspaceBadge();checkWorkspaceBadge()');assert.equal(reads,1);
  run("data={...scope,noticeRequest:null,w:{...scope.w,id:'other'}}");
  resolveRead(12);await wait();assert.equal(badge,undefined);
  run("data=scope;delete data.noticeChecked;checkWorkspaceBadge()");assert.equal(reads,2);
  await run('businessNotices.open(data)');
  assert.match(panel.innerHTML,/Try again/);
  apiReply={preferences:{mode:'primary',email:true},items:[
    {id:'one',title:'<img>',body:'Travel claim',action:true,unread:true,tab:'Requests & Approvals',ref:'request/demo'},
    {id:'two',title:'Threshold',body:'Budget warning',action:false,unread:false,tab:'unknown'}],actions:1};
  enabled=true;
  await click('refresh');
  assert.match(panel.innerHTML,/&lt;img&gt;/);
  assert.doesNotMatch(panel.innerHTML,/<img|Open unknown/);
  assert.equal(badge,'Notifications (1)');
  resolveRead(15);await wait();assert.equal(badge,'Notifications (1)','Old badge response replaced the fresh inbox count');
  await click('clear');
  assert.equal(badge,'Notifications');assert.match(panel.innerHTML,/Needs action 1/);
  await click('filter','unread');assert.doesNotMatch(panel.innerHTML,/Travel claim/);
  await click('filter','action');assert.match(panel.innerHTML,/Travel claim/);assert.doesNotMatch(panel.innerHTML,/Budget warning/);
  await click('filter','updates');assert.match(panel.innerHTML,/Budget warning/);assert.doesNotMatch(panel.innerHTML,/Travel claim/);
  await click('settings');
  assert.match(panel.innerHTML,/value="primary" selected/);assert.match(panel.innerHTML,/Everyone eligible/);
  assert.match(panel.innerHTML,/name="bills"/);
  const before=requests;
  run("session.user.id='different'");
  await click('refresh');assert.equal(requests,before);
  console.log('Business bell, account isolation, stale counts, role routing defaults, read state, links and failure recovery passed.');
})().catch(error=>{console.error(error);process.exitCode=1;});

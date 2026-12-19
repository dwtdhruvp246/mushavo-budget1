'use strict';
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');

const clicks = [], writes = [], toast = {};
const dialog = {showModal(){this.open=true;}, close(){this.open=false;}};
const ticket = {id:'question', subject:'Reminder', message:'When is it due?', status:'Open'};
let status = 'Closed';
const ctx = vm.createContext({
  URL, URLSearchParams, setTimeout:()=>0, clearTimeout, ticket,
  location:new URL('https://fixture.invalid/workspace'), localStorage:{getItem:()=>null},
  window:{MUSHAVO_CONFIG:{url:'https://api.invalid',key:'fixture'}}, adminPage:async()=>{},
  document:{
    querySelector:selector=>selector==='#dialog'?dialog:toast,
    addEventListener(type,handler){if(type==='click')clicks.push(handler);}
  },
  async fetch(path,{method,body}) {
    const {pathname,searchParams}=new URL(path);
    if(method!=='GET') {
      writes.push([method,pathname,JSON.parse(body)]);
      return Response.json(null);
    }
    if(pathname==='/rest/v1/tickets') {
      assert.equal(searchParams.get('id'),'eq.question');
      if(ctx.location.pathname==='/workspace')assert.equal(searchParams.get('workspace_id'),'eq.home');
      return Response.json([{status}]);
    }
    assert.equal(pathname,'/rest/v1/ticket_messages');
    assert.equal(searchParams.get('ticket_id'),'eq.question');
    return Response.json([{body:'Friday afternoon',created_at:'2026-12-18T12:00:00Z'}]);
  }
});
const run=code=>vm.runInContext(code,ctx);
for(const file of ['runtime','shared'])run(fs.readFileSync('dist/'+file+'.js','utf8'));
run("session={user:{id:'actor'}}; data={w:{id:'home',kind:'Personal'},tickets:[ticket]}; adminData={tickets:[ticket]}");

async function openThread() {
  dialog.close();
  const button={dataset:{thread:ticket.id},hasAttribute:()=>false};
  const target={closest:selector=>selector==='button'?button:null};
  await Promise.all(clicks.map(click=>click({target,button:0})));
}

(async()=>{
  // The list still says Open after staff have closed the ticket.
  await openThread();
  assert.ok(dialog.open,toast.textContent);
  assert.match(dialog.innerHTML,/When is it due\?/);
  assert.match(dialog.innerHTML,/Friday afternoon/);
  assert.doesNotMatch(dialog.innerHTML,/data-form="reply"|<textarea|Send reply/);
  assert.match(dialog.innerHTML,/closed/i);
  for(status of ['Open','Waiting for customer']) {
    await openThread();
    assert.ok(dialog.open,toast.textContent);
    assert.match(dialog.innerHTML,/data-form="reply"/);
    assert.doesNotMatch(dialog.innerHTML,/name="status"/);
  }
  const pending=openThread();
  run('data=null');
  await pending;
  assert.equal(dialog.open,false,'A previous workspace displayed a late thread');

  ctx.location.pathname='/admin';
  status='Closed';
  await openThread();
  assert.ok(dialog.open,toast.textContent);
  assert.match(dialog.innerHTML,/name="expected_status" value="Closed"/);
  assert.match(dialog.innerHTML,/name="status".*<option selected>Closed/);
  await run("handleExtra('reply',{id:ticket.id,body:'Further details',status:'Open',expected_status:'Closed'})");
  assert.deepEqual(writes,[['POST','/rest/v1/rpc/staff_ticket_reply',
    {p_id:ticket.id,p_body:'Further details',p_status:'Open',p_expected_status:'Closed'}]]);
  console.log('Support history, closed and active threads, workspace switches and atomic staff replies passed.');
})().catch(error=>{console.error(error);process.exitCode=1;});

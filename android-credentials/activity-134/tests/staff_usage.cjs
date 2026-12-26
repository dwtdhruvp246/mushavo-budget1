'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const safe=value=>String(value??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;');
const ctx=vm.createContext({Intl,URLSearchParams,Date,pageForms:new Map(),document:{addEventListener(){}},
  safe,displayText:safe,action:()=>''});
vm.runInContext(fs.readFileSync(path.join(__dirname,'../dist/staff.js'),'utf8'),ctx);
const activity={days_7:1,days_30:4,since:'2026-11-27',today:'2026-12-26'};
const user={id:'customer',name:'Fixture',email:'fixture@example.invalid',confirmed:true,activity,
  joined_at:'2025-12-31T22:15:00Z',last_used_at:'2026-12-25T22:01:00Z',last_sign_in_at:'2026-12-25T21:59:00Z',
  workspace_count:1,workspaces:[{id:'home',name:'Home',role:'Owner',joined_at:'2026-10-01T23:45:00Z'}]};
function detail(changes={},role='Super Admin') {
  return ctx.renderStaffRecord('Users',role,{record:{...user,...changes},invoices:[],invoice_total:0},user.id,0,0).body;
}
test('Usage, authentication and joining are distinct Harare times across midnight',()=>{
  const html=detail();
  assert.match(html,/<dt>Last used<\/dt><dd><time datetime="2026-12-25T22:01:00Z">26 Dec 2026, 00:01 CAT/);
  assert.match(html,/<dt>Last sign-in<\/dt><dd><time [^>]+>25 Dec 2026, 23:59 CAT/);
  assert.match(html,/1 Jan 2026, 00:15 CAT/);
  assert.match(html,/2 Oct 2026, 01:45 CAT/);
  assert.match(html,/UTC\+2/);
  assert.match(html,/about a minute/);
  assert.match(html,/Android 1\.3\.34 activity can lag/);
  assert.match(html,/Earlier Android versions report only workspace page loads/);
  assert.match(detail({last_used_at:null}),/No usage recorded/);
  assert.match(detail({last_sign_in_at:null}),/No sign-in recorded/);
  assert.doesNotMatch(html,/online now|live now/i);
  // Financial and date-only records retain their original format.
  assert.match(ctx.staffRecordDate(user.last_used_at),/UTC/);
  assert.doesNotMatch(ctx.staffRecordDate('2026-12-25'),/CAT|UTC/);
});
test('Active days use server coverage, include today and never list individual days',()=>{
  const html=detail({activity:{...activity,dates:['2026-12-18']}});
  assert.match(html,/Last 7 days<\/dt><dd>1 active day</);
  assert.match(html,/Last 30 days<\/dt><dd>4 active days</);
  assert.match(html,/including today/);
  assert.doesNotMatch(html,/Partial history|2026-12-18|History unavailable/);
  const first=detail({activity:{...activity,since:activity.today,days_7:0,days_30:0}});
  assert.match(first,/Partial history since/);
  assert.equal(first.match(/0 active days/g).length,2);
  assert.match(detail({activity:{...activity,since:'2026-11-28'}}),/Partial history since/);
});
test('A pending review, older response or inconsistent counts never imply zero use',()=>{
  assert.match(detail({activity:null}),/Available after privacy review/);
  for (const missing of [undefined,{}, {...activity,days_7:5},{...activity,days_30:null},
    {...activity,since:'2026-12-27'},{...activity,since:'<img src=x>'}]) {
    const html=detail({activity:missing});
    assert.match(html,/History unavailable/);
    assert.doesNotMatch(html,/\d+ active days?|<img/);
  }
  for (const role of ['Support','Finance']) assert.throws(()=>detail({},role),/does not have access/);
});
test('Workspace use covers any member and excludes personal activity counts',()=>{
  const html=ctx.staffWorkspaceDetail({id:'home',name:'Home',member_count:1,activity,
    last_used_at:user.last_used_at,members:[{...user,role:'Owner'}]}).body;
  assert.match(html,/Last used by any member/);
  assert.match(html,/26 Dec 2026, 00:01 CAT/);
  assert.match(html,/1 Jan 2026, 00:15 CAT/);
  assert.doesNotMatch(html,/active days?|Last sign-in/i);
});

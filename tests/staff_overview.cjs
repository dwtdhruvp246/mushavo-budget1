'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');

const context=vm.createContext({Intl,URLSearchParams,Date,document:{addEventListener(){}},q:path=>'/rest/v1/'+path});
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
  for(const max of [0,1,3,5,9,11,51,111,999]){
    const scale=run(`chartScale(${max})`);
    assert.ok(scale>=max && Number.isInteger(scale/2));
  }
  console.log('Staff analytics: exact paginated totals, role-specific views and UTC activity periods passed.');
}
test().catch(error=>{console.error(error.message);process.exitCode=1;});

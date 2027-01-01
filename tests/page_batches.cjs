'use strict';

// Exercise each real runtime, including authentication, count parsing and
// decimal conversion. Each group of unresolved requests is one network turn.
// Release pages in reverse order without relying on wall-clock thresholds.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const settle=()=>new Promise(resolve=>setImmediate(resolve));

async function load(source,{total=11,cap=2,fault='',paged=true}={}) {
  const config={url:'https://fixture.invalid',key:'test'};
  const storage={getItem:()=>null,setItem(){},removeItem(){}};
  const pending=[],turns=[];
  const context=vm.createContext({
    window:{MUSHAVO_CONFIG:config},MUSHAVO_CONFIG:config,Intl,URL,URLSearchParams,
    document:{querySelector(){},addEventListener(){}},navigator:{},
    location:{pathname:'/workspace',search:''},localStorage:storage,sessionStorage:storage,
    savedSession:{assertCurrent(){},isCurrent:()=>true},
    fetch:(url,options)=>{
      const {pathname,searchParams:q}=new URL(url);
      const offset=Number(q.get('offset')||0);
      assert.equal(pathname,'/rest/v1/bills');
      assert.equal(q.get('workspace_id'),'eq.p');
      assert.equal(q.get('order'),paged?'due_date,id':'due_date');
      assert.equal(q.get('select'),'*,decimal_value:amount::text,installment_plan');
      assert.equal(options.headers.Authorization,'Bearer test-token');
      assert.equal(options.headers.Prefer,paged&&!offset?'count=exact':undefined);
      if(!paged)assert.equal(q.has('limit'),false);
      const size=Math.min(Number(q.get('limit')||cap),cap,Math.max(total-offset,0));
      const rows=Array.from({length:size},(_,i)=>({
        id:offset+i,amount:1,decimal_value:'99999999999999.'+String((offset+i)%1000).padStart(3,'0')
      }));
      if(fault==='duplicate-first' && !offset)rows[1]=rows[0];
      if(fault==='empty-first' && !offset)rows.length=0;
      if(fault==='duplicate-within' && offset===2)rows[1]=rows[0];
      if(fault==='duplicate-between' && offset===4)rows[1].id=3;
      if(fault==='duplicate-prior' && offset===6)rows[0].id=1;
      if(fault==='empty' && offset===2)rows.length=0;
      if(fault==='short' && offset===4)rows.pop();
      if(fault==='long' && offset===10)rows.push({id:11});
      const failed=fault==='http' && offset===4;
      const count=fault==='count'||offset||!paged?'*':total;
      const range=(rows.length?offset+'-'+(offset+rows.length-1):'*')+'/'+count;
      return new Promise(resolve=>pending.push({offset,finish:()=>resolve({
        ok:!failed,status:failed?503:200,headers:{get:name=>name==='Content-Range'?range:null},
        text:async()=>JSON.stringify(failed?{message:'Unavailable'}:rows)
      })}));
    }
  });
  vm.runInContext(fs.readFileSync(path.resolve(__dirname,'..',source),'utf8'),context,{filename:source});
  vm.runInContext("session={user:{id:'owner'},access_token:'test-token'}",context);
  let finished=false,result,error;
  vm.runInContext("read('bills','&workspace_id=eq.p&order=due_date',',installment_plan',"+paged+")",context)
    .then(rows=>{finished=true;result=rows;},e=>{finished=true;error=e;});
  await settle();
  while(!finished) {
    assert.ok(pending.length && turns.length<20,'Pagination stalled');
    const group=pending.splice(0);
    turns.push(group.map(call=>call.offset));
    if(fault==='session' && turns.length===2)vm.runInContext("session.user.id='different'",context);
    for(const call of group.reverse())call.finish();
    await settle();
  }
  if(error)throw error;
  const expected=paged?total:Math.min(total,cap);
  assert.equal(result.length,expected);
  result.forEach((row,id)=>{
    assert.equal(row.id,id,'Rows must retain query order');
    assert.equal(row.amount,'99999999999999.'+String(id%1000).padStart(3,'0'));
    assert.ok(!Object.hasOwn(row,'decimal_value'));
  });
  return turns;
}

(async()=>{
  for(const source of ['dist/runtime.js','android-credentials/web/runtime.js']){
    assert.deepEqual(await load(source),[[0],[2,4],[6,8],[10]],'Use observed server cap and overlap just two offsets');
    assert.deepEqual(await load(source,{total:1501,cap:500}),[[0],[500,1000],[1500]]);
    assert.deepEqual(await load(source,{total:5,cap:1}),[[0],[1,2],[3,4]]);
    for(const total of [0,1,2])assert.deepEqual(await load(source,{total}),[[0]]);
    assert.deepEqual(await load(source,{paged:false}),[[0]]);
    for(const fault of ['duplicate-first','duplicate-within','duplicate-between','duplicate-prior',
      'empty-first','empty','short','long']){
      await assert.rejects(load(source,{fault}),/records changed/,source+' '+fault);
    }
    await assert.rejects(load(source,{fault:'count'}),/record count/);
    await assert.rejects(load(source,{fault:'http'}),/Unavailable/);
    await assert.rejects(load(source,{fault:'session'}),/account changed/);
    console.log(source+' preserves page order, exact amounts and account checks across paired requests.');
  }
})().catch(error=>{console.error(error);process.exitCode=1;});

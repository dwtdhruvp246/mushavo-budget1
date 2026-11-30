import assert from 'node:assert/strict';
import {readFileSync, mkdtempSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {refresh,parseSnapshot} from '../workers/exchange-rates/worker.mjs';
import {readRates} from '../workers/exchange-rates/read.mjs';

// D1 uses SQLite. Exercise the slot claim and last-good snapshot against a real temporary database.
const temp=mkdtempSync(join(process.cwd(),'mushavo-rate-cache-'));
const db=join(temp,'fixture.sqlite');
const driver=`import sqlite3, json, sys
con=sqlite3.connect(sys.argv[1])
con.row_factory=sqlite3.Row
query, args, script=json.load(sys.stdin)
if script:
    con.executescript(query)
    result={}
else:
    cur=con.execute(query,args)
    result={'meta':{'changes':cur.rowcount},'rows':[dict(row) for row in cur.fetchall()]}
con.commit()
print(json.dumps(result))
`;
function sql(query,args=[],script=false) {
  const output=execFileSync('python3',['-c',driver,db],{input:JSON.stringify([query,args,script]),encoding:'utf8'});
  return JSON.parse(output);
}
const binding={prepare:query=>({bind:(...values)=>({run:async()=>sql(query,values)})})};
const env={FX_RATES:binding,CURRENCYAPI_KEY:'fixture-credential'};
const tick=Date.parse('2026-01-07T07:00:00Z');
const twelve=12*3600000;
const sample=JSON.stringify({meta:{last_updated_at:new Date(tick).toISOString(),base_currency:'USD'},
  data:{EUR:{code:'EUR',value:'0.90426000000000001'},JPY:{code:'JPY',value:123.7},KWD:{code:'KWD',value:'3.25e-1'}}});
const read=()=>sql('SELECT * FROM exchange_cache').rows[0];
let calls=0;
const provider=async(url,options)=>{
  calls++;
  assert.equal(url,'https://api.currencyapi.com/v3/latest?base_currency=USD');
  assert.deepEqual(options.headers,{apikey:env.CURRENCYAPI_KEY});
  assert.equal(options.redirect,'manual');
  return new Response(sample);
};
try {
  sql(readFileSync(new URL('../workers/exchange-rates/schema.sql',import.meta.url),'utf8'),[],true);
  const snap=parseSnapshot(sample,tick);
  assert.deepEqual(snap.rates,{EUR:'0.90426000000000001',JPY:'123.7',KWD:'0.325',USD:'1'});
  await Promise.all([refresh(env,tick,provider),refresh(env,tick+500,provider)]);
  assert.equal(calls,1);
  assert.deepEqual(JSON.parse(read().snapshot),snap);
  const failure=async()=>{calls++;return new Response('',{status:429})};
  await assert.rejects(refresh(env,tick+twelve,failure),/http_429/);
  await refresh(env,tick+twelve+1000,provider);
  assert.equal(calls,2);
  assert.equal(read().outcome,'http_429');
  assert.deepEqual(JSON.parse(read().snapshot),snap);
  await assert.rejects(refresh(env,tick+2*twelve,async()=>new Response('{}')),/invalid_snapshot/);
  assert.deepEqual(JSON.parse(read().snapshot),snap);
  await refresh(env,tick+3*twelve,async()=>new Response(sample.replace('2026-01-07','2026-01-06')));
  assert.equal(read().outcome,'older_snapshot');
  assert.deepEqual(JSON.parse(read().snapshot),snap);
  await assert.rejects(refresh(env,tick+4*twelve,async()=>new Response(null,{status:302,
    headers:{Location:'https://other.example.invalid'}})),/http_302/);
  assert.deepEqual(JSON.parse(read().snapshot),snap);
  const realFetch=globalThis.fetch;
  const cache={prepare:query=>({first:()=>sql(query).rows[0]})};
  const getRates=(token,codes='EUR,JPY',env={FX_RATES:cache})=>readRates({
    request:new Request('https://app.example.invalid/api/exchange-rates?currencies='+encodeURIComponent(codes),
      {headers:token?{Authorization:'Bearer '+token}:{}}),env
  },{url:'https://fixture.invalid',key:'fixture-publishable'});
  let authCalls=0;
  try {
    globalThis.fetch=async(url,options)=>{
      authCalls++;
      assert.ok(url.endsWith('/rest/v1/rpc/app_access'));
      assert.equal(options.redirect,'manual');
      return Response.json({customer:options.headers.Authorization==='Bearer customer-fixture'});
    };
    assert.equal((await getRates(null)).status,401);
    assert.equal((await getRates('customer-fixture','USD',{})).status,503);
    assert.equal((await getRates('customer-fixture','bad')).status,400);
    assert.equal(authCalls,0);
    assert.equal((await getRates('staff-fixture')).status,403);
    const reply=await getRates('customer-fixture');
    assert.equal(reply.status,200);
    assert.equal(reply.headers.get('Cache-Control'),'private, no-store');
    assert.deepEqual(await reply.json(),{base:'USD',as_of:snap.as_of,rates:{EUR:snap.rates.EUR,JPY:snap.rates.JPY}});
    assert.equal(authCalls,2);
  } finally { globalThis.fetch=realFetch; }
  const newMorning=tick+6*twelve;
  const oneTime={...env,FX_INITIAL_RECOVERY_SLOT:String(Math.floor(newMorning/twelve))};
  sql("UPDATE exchange_cache SET last_slot=-1, snapshot=NULL, as_of=NULL, outcome=NULL");
  let recoveryCalls=0;
  await assert.rejects(refresh(env,newMorning,async()=>{recoveryCalls++;throw Error('network');}),/provider_unavailable/);
  const recovered=async()=>{recoveryCalls++;return new Response(sample);};
  await Promise.all([refresh(oneTime,newMorning+1000,recovered),refresh(oneTime,newMorning+2000,recovered)]);
  await refresh(env,newMorning+twelve,recovered);
  assert.equal(recoveryCalls,2);
  assert.deepEqual(JSON.parse(read().snapshot),snap);
  await refresh(env,newMorning+2*twelve,recovered);
  assert.equal(recoveryCalls,3);
  console.log('Shared rate cache caps requests at two per day, handles first-install recovery and retains dated rates.');
} finally { rmSync(temp,{recursive:true,force:true}); }

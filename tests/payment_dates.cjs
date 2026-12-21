'use strict';
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const requests = [];
const context = vm.createContext({
  window:{MUSHAVO_CONFIG:{url:'https://calendar.example.invalid',key:'fixture'}},
  document:{addEventListener(){},querySelector(){return {};}},
  localStorage:{getItem(){return null;},setItem(){}},
  Date:class extends Date {
    constructor(...args) { super(...(args.length ? args : ['2026-12-20T22:30:00Z'])); }
  },
  Intl,
  async fetch(url,options) {
    requests.push({url,...options});
    if (requests.length===1) return Response.json({}, {status:401});
    if (url.includes('/auth/v1/token')) return Response.json({
      access_token:'new-token',refresh_token:'new-refresh',user:{id:'test'}
    });
    return Response.json({});
  }
});
const run = code=>vm.runInContext(code,context);
const original = process.env.TZ;
async function check() {
  process.env.TZ='Africa/Johannesburg';
  run(fs.readFileSync(path.join(__dirname,'../dist/runtime.js'),'utf8'));
  run("session={user:{id:'test'},access_token:'old-token',refresh_token:'old-refresh'}");
  assert.equal(run('today()'),'2026-12-21');
  const body = "{p_method:'Cash',p_date:today()}";
  await run("post(q('rpc/record_payment'),"+body+")");
  assert.equal(requests.length,3);
  const [first,refresh,retry]=requests;
  assert.equal(refresh.headers['X-Client-Info'],undefined);
  assert.equal(retry.headers.Authorization,'Bearer new-token');
  assert.equal(retry.body,first.body);
  assert.equal(JSON.parse(retry.body).p_date,'2026-12-21');
  for (const method of ['pay_installment','record_purchase','edit_personal_payment','post_cashbook_payment','billing_submit']) {
    await run("rpc('"+method+"',"+body+")");
  }
  for (const request of requests.filter(r=>r!==refresh)) {
    assert.equal(request.headers['X-Client-Info'],'mushavo-budget/1 tz=Africa/Johannesburg');
  }
  await run("rpc('save_cashbook_entry',{p_date:today()})");
  assert.equal(requests.at(-1).headers['X-Client-Info'],undefined);
  await run("rpc('billing_submit',{p_date:null,p_method:null})");
  assert.equal(requests.at(-1).headers['X-Client-Info'],undefined);
  process.env.TZ='America/Los_Angeles';
  await run("rpc('record_payment',"+body+")");
  assert.equal(requests.at(-1).headers['X-Client-Info'],'mushavo-budget/1 tz=America/Los_Angeles');
  assert.equal(JSON.parse(requests.at(-1).body).p_date,'2026-12-20');
  context.Intl={DateTimeFormat(){throw Error('Unavailable');}};
  await run("rpc('record_payment',"+body+")");
  assert.equal(requests.at(-1).headers['X-Client-Info'],undefined);
  console.log('Payment dates, device time zones, session retry and UTC fallback passed.');
}
check().finally(()=>{
  if (original===undefined) delete process.env.TZ;
  else process.env.TZ=original;
}).catch(error=>{console.error(error);process.exitCode=1;});

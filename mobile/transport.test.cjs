'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {webcrypto} = require('node:crypto');
const {test} = require('node:test');
const production = require('../config/production.json');
const adapt = require('./transport.cjs');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(__dirname, 'test-transport-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  for (const file of ['app.js', 'shared.js', 'command-center.js', 'business-ledger.js', 'budget-planner.js']) {
    fs.copyFileSync(path.join(__dirname, '../dist', file), path.join(dir, file));
  }
  const read = name => fs.readFileSync(path.join(dir, name), 'utf8');
  adapt(dir);
  const actions = [];
  const plugins = {
    CapacitorHttp: {request: async req => {
      actions.push(req);
      return {status: 200, data: {as_of: '2026-01-01', rates: {USD: 1, ZAR: 17}}};
    }},
    Filesystem: {
      readdir: async () => ({files: []}),
      writeFile: async req => {actions.push(req); return {uri: 'file:///cache/' + req.path};},
      deleteFile: async req => {actions.push({remove: req.path});}
    },
    Browser: {open: async req => {actions.push(req);}},
    Share: {share: async req => {actions.push(req);}}
  };
  const payment = {id: 'payment-1', proof_path: 'payment-1/test-object'};
  const session = {user:{id:'fixture'},access_token:'test-only',appAccess:{customer:true}};
  const config = {...production};
  const callbacks = [];
  const context = vm.createContext({
    config, session, data: {userId:'fixture',payments:[payment]}, TextEncoder, crypto: webcrypto,
    URL, URLSearchParams, setTimeout: fn => callbacks.push(fn),
    window: {Capacitor: {isNativePlatform: () => true, Plugins: plugins}},
    async post(url, request) {
      actions.push({url, request});
      return {signedURL: url.slice('/storage/v1'.length) + '?token=fake.token.only'};
    }
  });
  const bridge = vm.runInContext(read('transport.js') + '\nmobileTransport',context);
  return {context, plugins, config, callbacks, actions, bridge, payment, read, dir};
}

test('Customer bundle routes only the intended worker calls and keeps the CSV formula guard', t => {
  const {read,dir} = fixture(t);
  const source = ['app.js','business-ledger.js','command-center.js','budget-planner.js','shared.js'].map(read).join('\n');
  assert.doesNotMatch(source, /fetch\('\/api\/|link\.download|window\.print\(|\.signedURL|data-print/);
  assert.match(source, /const guarded =/);
  assert.equal(source.match(/mobileTransport\.rates\(/g).length, 2);
  assert.equal(source.match(/mobileTransport\.openProof\(/g).length, 2);
  assert.match(source, /mobileTransport\.shareReport\(month, csv\)/);
  assert.match(source, /mobileTransport\.importStatement\(/);
  assert.ok(!read('transport.js').includes(production.key));
  assert.throws(() => adapt(dir), /app\.js/);
});

test('Rates and CSV staging use explicit HTTPS endpoints with no redirects or cross-account results', async t => {
  const {bridge,context,plugins,actions} = fixture(t);
  assert.equal((await bridge.rates('USD,ZAR')).rates.ZAR, 17);
  assert.equal(actions[0].url, 'https://mushavobudget.com/api/exchange-rates?currencies=USD%2CZAR');
  assert.equal(actions[0].disableRedirects, true);
  assert.equal(actions[0].headers.Authorization, 'Bearer test-only');
  await assert.rejects(bridge.rates('USD&other=1'));
  const sample = {csv:'date,amount\r\n2026-01-01,20',headersOnly:true};
  await bridge.importStatement(sample);
  assert.equal(actions[1].method, 'POST');
  assert.equal(actions[1].url, 'https://mushavobudget.com/api/statement-import');
  assert.equal(actions[1].data.csv, sample.csv);
  plugins.CapacitorHttp.request = async () => ({status:307,data:{}});
  await assert.rejects(bridge.importStatement(sample));
  plugins.CapacitorHttp.request = async () => {
    context.session = null;
    return {status:200,data:{batch:'fictional'}};
  };
  await assert.rejects(bridge.importStatement(sample));
});

test('Preview and non-native environments cannot send data to live services', async t => {
  const {plugins,actions,config,bridge,payment,context} = fixture(t);
  config.url='https://fixture.invalid';
  await assert.rejects(bridge.rates('ZAR'));
  await assert.rejects(bridge.openProof(payment));
  Object.assign(config,production,{key:'sb_publishable_test'});
  await assert.rejects(bridge.importStatement({csv:'private'}));
  Object.assign(config,production);
  context.window.Capacitor.isNativePlatform = () => false;
  await assert.rejects(bridge.rates('USD'));
  assert.equal(actions.length,0);
  assert.ok(plugins);
});

test('Only the payment’s own short-lived, signed storage URL may open', async t => {
  const {actions,context,bridge,payment} = fixture(t);
  await bridge.openProof(payment);
  assert.equal(actions[0].request.expiresIn,60);
  assert.equal(actions[1].url,production.url+'/storage/v1/object/sign/payment-proofs/payment-1/test-object?token=fake.token.only');
  for (const signedURL of ['https://example.invalid/?token=test','/object/sign/payment-proofs/other/test?token=test',
    '/object/sign/payment-proofs/payment-1/test-object?token=bad&next=other']) {
    context.post = async () => ({signedURL});
    await assert.rejects(bridge.openProof(payment));
  }
  context.post = async () => {
    context.data = {userId:'fixture',payments:[]};
    return {signedURL:'/object/sign/payment-proofs/payment-1/test-object?token=test'};
  };
  await assert.rejects(bridge.openProof(payment));
  assert.equal(actions.length,2);
});

test('CSV sharing uses a unique private cache file with delayed deletion and validates the month',async t => {
  const {actions,callbacks,bridge} = fixture(t);
  await assert.rejects(bridge.shareReport('../2026-09', 'bad path'));
  const csv = '"Name","Amount"\r\n"Café","19.20"';
  await bridge.shareReport('2026-09', csv);
  assert.equal(actions[0].directory,'CACHE');
  assert.equal(actions[0].encoding,'utf8');
  assert.equal(actions[0].data,csv);
  assert.equal(actions[1].files[0],'file:///cache/'+actions[0].path);
  assert.equal(actions.length,2);
  for (const cleanup of callbacks) await cleanup();
  assert.equal(actions[2].remove,actions[0].path);
});

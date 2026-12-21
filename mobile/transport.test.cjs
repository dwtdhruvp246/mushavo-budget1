'use strict';
// Release checks 23–32, 36, 44–49, 75, 83–89 and 104. Synthetic native
// plugins and payment records only. The VM has no network implementation.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {webcrypto} = require('node:crypto');
const {test} = require('node:test');
const production = require('../config/production.json');
const adapt = require('./transport.cjs');

function fixture(t, files = []) {
  const dir = fs.mkdtempSync(path.join(__dirname, 'test-transport-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  for (const file of ['app.js', 'shared.js', 'command-center.js', 'business-ledger.js', 'business-receipts.js', 'budget-planner.js', 'staff-finance.js']) {
    fs.copyFileSync(path.join(__dirname, '../dist', file), path.join(dir, file));
  }
  const read = name => fs.readFileSync(path.join(dir, name), 'utf8');
  adapt(dir);
  const actions = [];
  const sweep = Promise.withResolvers();
  const plugins = {
    CapacitorHttp: {request: async req => {
      actions.push(req);
      return {status: 200, data: {as_of: '2026-01-01', rates: {USD: 1, ZAR: 17}}};
    }},
    Filesystem: {
      readdir: async () => { setImmediate(sweep.resolve); return {files}; },
      writeFile: async req => {actions.push(req); return {uri: 'file:///cache/' + req.path};},
      deleteFile: async req => {actions.push({remove: req.path});}
    },
    Browser: {open: async req => {actions.push(req);}},
    MushavoPrint: {print:async () => {actions.push({print:true});}},
    Share: {share: async req => {actions.push(req);}}
  };
  const payment = {id: 'payment-1', proof_path: 'payment-1/test-object'};
  const session = {user:{id:'fixture'},access_token:'test-only',appAccess:{customer:true}};
  const config = {...production};
  const callbacks = [];
  const context = vm.createContext({
    config, session, data: {userId:'fixture',payments:[payment]}, TextEncoder, crypto: webcrypto, selectedTab:()=> 'Reports',
    URL, URLSearchParams, setTimeout: fn => callbacks.push(fn),
    window: {Capacitor: {isNativePlatform: () => true, Plugins: plugins}},
    async post(url, request) {
      actions.push({url, request});
      return {signedURL: url.slice('/storage/v1'.length) + '?token=fake.token.only'};
    }
  });
  const bridge = vm.runInContext(read('transport.js') + '\nmobileTransport',context);
  return {context, plugins, config, callbacks, actions, bridge, payment, read, dir, swept:sweep.promise};
}

test('Customer bundle routes only the intended worker calls and keeps the CSV formula guard', t => {
  const {read,dir} = fixture(t);
  const source = ['app.js','business-ledger.js','business-receipts.js','command-center.js','budget-planner.js','shared.js'].map(read).join('\n');
  assert.doesNotMatch(source, /fetch\('\/api\/|link\.download|window\.print\(|\.signedURL|window\.open\(/);
  assert.equal(source.match(/mobileTransport\.printReport\(/g).length,2);
  assert.match(source,/mobileTransport\.openBusinessProof\(scope,key,path,current\)/);
  assert.match(source,/mobileTransport\.shareReport\(d.asOf,reportCSV\(d\),true\)/);
  assert.match(source, /const guarded =/);
  assert.match(read('staff-finance.js'),/mobileTransport\.shareAudit\(/);
  assert.doesNotMatch(read('staff-finance.js'),/anchor\.download/);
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
  const {actions,config,bridge,payment,context} = fixture(t);
  config.url='https://fixture.invalid';
  await assert.rejects(bridge.rates('ZAR'));
  await assert.rejects(bridge.openProof(payment));
  Object.assign(config,production,{key:'sb_publishable_test'});
  await assert.rejects(bridge.importStatement({csv:'private'}));
  await assert.rejects(bridge.shareReport('2026-10','sample'));
  Object.assign(config,production);
  context.session.appAccess.staff_mfa_required = true;
  await assert.rejects(bridge.rates('USD'));
  context.session.appAccess.staff_mfa_required = false;
  context.window.Capacitor.isNativePlatform = () => false;
  await assert.rejects(bridge.rates('USD'));
  assert.equal(actions.length,0);
});

test('Statement size is measured in UTF-8 bytes and native exceptions are redacted', async t => {
  const {actions,bridge,plugins} = fixture(t);
  await assert.rejects(bridge.importStatement({csv:'€'.repeat(700000)}),/2 MiB/);
  assert.equal(actions.length,0);
  plugins.CapacitorHttp.request = async req => { throw Error(req.headers.Authorization); };
  await assert.rejects(bridge.importStatement({csv:'sample'}),/could not connect/);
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

test('Business proofs require the matching open record before and after signing',async t => {
  const {context,read,bridge,actions} = fixture(t);
  const id=webcrypto.randomUUID(), key='income/'+id, path='business/'+key+'/'+webcrypto.randomUUID()+'.pdf';
  const alert={},button={};
  const scope=context.data;
  scope.w={kind:'Business',paid_through:'2099-12-01'};
  scope.businessBook={income:[{id,proof_path:path}]};
  context.dlg={open:true,contains:b=>b===button,querySelector:()=>alert};
  const receipts=vm.runInContext(read('business-receipts.js')+'\nbusinessReceipts',context);
  await receipts.open('view-proof',key,button);
  assert.equal(button.disabled,false);
  assert.equal(actions[0].request.expiresIn,60);
  assert.equal(actions[1].url,production.url+'/storage/v1/object/sign/payment-proofs/'+path+'?token=fake.token.only');
  await assert.rejects(bridge.openBusinessProof(scope,'bill/'+id,path,()=>true));
  await assert.rejects(bridge.openBusinessProof(scope,key,path+'/../other',()=>true));
  context.post=async url=>{
    context.dlg.open=false;
    return {signedURL:url.slice('/storage/v1'.length)+'?token=fake.token.only'};
  };
  await receipts.open('view-proof',key,button);
  assert.equal(actions.length,2);
});

test('Android printing only opens on the same signed-in report, and Business CSV files use private cache',async t => {
  const {context,actions,bridge}=fixture(t);
  context.data.w={kind:'Business'};
  await bridge.shareReport('2026-11-17','amount\r\n52.00',true);
  assert.equal(actions[0].directory,'CACHE');
  assert.match(actions[0].path,/^mushavo-business-2026-11-17-[a-f0-9-]+\.csv$/);
  await bridge.printReport(context.data);
  assert.deepEqual(actions[2],{print:true});
  await assert.rejects(bridge.printReport({...context.data}));
  context.selectedTab=()=> 'Dashboard';
  await assert.rejects(bridge.printReport(context.data));
  context.data.w.kind='Personal';
  await assert.rejects(bridge.shareReport('2026-11-17','sample',true));
  assert.equal(actions.length,3);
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

test('The packaged report preserves installment totals, formula escaping, dates and currency scope', async t => {
  const {context,actions,read} = fixture(t);
  const clicks = [];
  context.document = {addEventListener:(event,handler) => {if (event === 'click') clicks.push(handler);}};
  context.navigator = {language:'en-ZA'};
  context.today = () => '2026-12-12';
  context.notify = message => assert.fail(message);
  const bill = {id:'power',name:'=Power "West"',due_date:'2026-12-15',currency:'ZAR',amount:'120.00',recurrence:'Once-off'};
  context.data.bills = [bill, {...bill,id:'foreign',currency:'USD'}, {...bill,id:'old',due_date:'2026-11-15'}];
  context.data.payments = [{bill_id:bill.id,due_date:bill.due_date,amount:'35.25',paid_date:'2026-12-12'}];
  for (const file of ['currency-data.js','currency-core.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname,'../dist',file),'utf8'),context);
  }
  vm.runInContext(read('app.js') + "\ncurrency='ZAR';",context);
  const share = clicks.find(handler => String(handler).includes('mobileTransport.shareReport('));
  await share({target:{closest:()=>({dataset:{export:''}})}});
  assert.equal(actions[0].data,
    '"Name","Due date","Currency","Due","Recorded","Remaining"\r\n' +
    '"\'=Power ""West""","2026-12-15","ZAR","120.00","35.25","84.75"');
  assert.equal(actions[1].files[0],'file:///cache/' + actions[0].path);
});

test('An account change while preparing an export discards the file without opening the share chooser', async t => {
  const {context,actions,bridge,plugins} = fixture(t);
  const write = plugins.Filesystem.writeFile;
  plugins.Filesystem.writeFile = async req => {
    context.session.user.id = 'other-account';
    return write(req);
  };
  await assert.rejects(bridge.shareReport('2026-09', 'sample'));
  assert.equal(actions.length,2);
  assert.equal(actions[1].remove,actions[0].path);
});

test('Process restart cleans only Mushavo report files and respects the handoff delay',async t => {
  const past = 'mushavo-2026-06-' + webcrypto.randomUUID() + '.csv';
  const payments = 'mushavo-payments-2026-06-01-to-2026-06-30-' + webcrypto.randomUUID() + '.csv';
  const current = 'mushavo-2026-07-' + webcrypto.randomUUID() + '.csv';
  const {actions,callbacks,swept} = fixture(t,[
    {type:'file',name:past,mtime:1},
    {type:'file',name:payments,mtime:1},
    {type:'file',name:current,mtime:Date.now()},
    {type:'file',name:'foreign-file.csv',mtime:1},
    {type:'directory',name:current,mtime:1}
  ]);
  await swept;
  assert.deepEqual(actions.filter(a=>a.remove).map(a=>a.remove),[past,payments]);
  assert.equal(callbacks.length,1);
  await callbacks[0]();
  assert.equal(actions.at(-1).remove,current);
});

test('Payment CSV shares only within the current paid report and clears failed handoffs',async t=>{
  const {bridge,actions,context,plugins,callbacks}=fixture(t);
  const w=context.data.w={kind:'Family',plan:'Family',name:'Private family',paid_through:'2099-12-31'};
  const start='2026-08-01',end='2026-08-31',csv='"Paid date","Net paid"\r\n"2026-08-02","19.20"';
  let active=true;
  const share=()=>bridge.sharePayments(start,end,csv,()=>active);
  for(const [a,b] of [[end,start],['../'+start,end],[start,'2026-09-31']])
    await assert.rejects(bridge.sharePayments(a,b,csv,()=>true));
  context.selectedTab=()=> 'Payments';
  await assert.rejects(share());
  context.selectedTab=()=> 'Reports';
  w.suspended=true;
  await assert.rejects(share());
  w.suspended=false;
  w.plan='Free';
  await assert.rejects(share());
  w.kind=w.plan='Personal';
  active=false;
  await assert.rejects(share());
  assert.equal(actions.length,0);
  active=true;
  await share();
  assert.match(actions[0].path,/^mushavo-payments-2026-08-01-to-2026-08-31-[a-f0-9-]{36}\.csv$/);
  assert.equal(actions[0].directory,'CACHE');
  assert.equal(actions[0].data,csv);
  assert.deepEqual([...actions[1].files],['file:///cache/'+actions[0].path]);
  await callbacks[0]();
  assert.equal(actions[2].remove,actions[0].path);
  const write=plugins.Filesystem.writeFile;
  plugins.Filesystem.writeFile=async file=>{active=false;return write(file);};
  await assert.rejects(share());
  assert.equal(actions.length,5);
  assert.equal(actions[4].remove,actions[3].path);
  active=true;
  plugins.Filesystem.writeFile=async file=>{context.session.user.id='other';return write(file);};
  await assert.rejects(share());
  assert.equal(actions.length,7);
  assert.equal(actions[6].remove,actions[5].path);
});

test('Audit exports require the same verified Super Admin and active report before and after writing',async t=>{
  const {bridge,actions,context,plugins}=fixture(t);
  const report={start:'2026-08-01',end:'2026-08-31'};
  context.adminData={userId:'fixture',role:'Super Admin',finance:report};
  context.selectedTab=()=> 'Analytics';
  const share=()=>bridge.shareAudit(report,'sample',()=>true);
  context.session.appAccess.staff_role='Finance';
  await assert.rejects(share());
  context.session.appAccess.staff_role='Super Admin';
  context.session.appAccess.staff_mfa_required=true;
  await assert.rejects(share());
  context.session.appAccess.staff_mfa_required=false;
  await assert.rejects(bridge.shareAudit(report,'sample',()=>false));
  await assert.rejects(bridge.shareAudit({...report,end:'../2026-01-01'},'sample',()=>true));
  assert.equal(actions.length,0);
  await share();
  assert.match(actions[0].path,/^mushavo-invoice-audit-2026-08-01-to-2026-08-31-[a-f0-9-]+\.csv$/);
  assert.equal(actions[0].directory,'CACHE');
  assert.equal(actions[1].files[0],'file:///cache/'+actions[0].path);
  const write=plugins.Filesystem.writeFile;
  plugins.Filesystem.writeFile=async file=>{context.adminData=null;return write(file);};
  await assert.rejects(share());
  assert.equal(actions.length,4);
  assert.equal(actions[3].remove,actions[2].path);
});

// Isolated customer billing fixtures. Exercise private storage, ownership and
// print cleanup without sending any upload or payment to a service.
function billingFixture(t) {
  const f=fixture(t);
  const {actions,plugins,context}=f;
  const buyer='11111111-1111-4111-8111-111111111111';
  const id='22222222-2222-4222-8222-222222222222';
  const workspace='33333333-3333-4333-8333-333333333333';
  const row={id,user_id:buyer,workspace_id:workspace,status:'Approved',receipt:'receipt-1',
    proof_path:buyer+'/'+id+'/44444444-4444-4444-8444-444444444444'};
  const scope={userId:buyer,w:{id:workspace,owner_id:buyer,kind:'Personal'},
    billing:{id:workspace,role:'Owner',invoices:[row]}};
  const button={isConnected:true,dataset:{id}};
  context.session.user.id=buyer;
  context.data=scope;
  context.selectedTab=()=> 'Subscription';
  context.dlg={open:false};
  context.document={hidden:false};
  context.AbortSignal=AbortSignal;
  context.FileReader=class {
    readAsDataURL(blob) {
      this.result='data:'+blob.type+';base64,YWJj';
      this.onload();
    }
  };
  context.validateReceipt=blob=>assert.equal(blob.type,'application/pdf');
  context.fetch=async(url,opts)=>{
    assert.equal(opts.credentials,'omit');
    assert.equal(opts.cache,'no-store');
    assert.equal(opts.redirect,'error');
    assert.equal(opts.referrerPolicy,'no-referrer');
    assert.equal(opts.headers,undefined);
    assert.equal(url,production.url+'/storage/v1/object/sign/billing-proofs/'+row.proof_path+'?token=fake.token.only');
    return new Response('abc',{headers:{'Content-Type':'application/pdf'}});
  };
  plugins.MushavoProof={showPdf:async (req)=>{actions.push({preview:req.path});}};
  f.view=()=>f.bridge.openBillingProof(scope,row,button);
  f.print=()=>f.bridge.printReceipt(scope,row,button,'<main>Only one invoice</main>');
  return Object.assign(f,{row,scope,button});
}

test('Subscription proofs stay in a private preview, delete temporary files and redact errors',async t=>{
  const f=billingFixture(t);
  await f.view();
  const [sign,write,preview,cleanup]=f.actions;
  assert.equal(sign.url,'/storage/v1/object/sign/billing-proofs/'+f.row.proof_path);
  assert.equal(sign.request.expiresIn,60);
  assert.match(write.path,/^mushavo-proof-[a-f0-9-]{36}\.pdf$/);
  assert.equal(write.directory,'CACHE');
  assert.equal(write.data,'YWJj');
  assert.equal(preview.preview,write.path);
  assert.equal(cleanup.remove,write.path);
  f.plugins.MushavoProof.showPdf=async()=>{throw Error('private details should stay hidden');};
  await assert.rejects(f.view(),/^Error: Could not display this proof. Reopen the invoice and try again\.$/);
  assert.equal(f.actions.at(-1).remove,f.actions.at(-2).path);
});

test('No subscription handoff on a stale account, foreign invoice, redirected object or changed workspace',async t=>{
  for (const change of [
    f=>{f.context.session=null;},
    f=>{f.scope.billing.role='Member';},
    f=>{f.scope.w.owner_id='other-owner';},
    f=>{f.scope.billing.invoices=[];},
    f=>{f.row.workspace_id='another-workspace';},
    f=>{f.button.isConnected=false;},
    f=>{f.context.selectedTab=()=> 'Reports';},
    f=>{f.context.document.hidden=true;},
    f=>{f.context.session.appAccess.staff_mfa_required=true;}
  ]) {
    const f=billingFixture(t);
    f.context.document.body={classList:{remove(){}}};
    change(f);
    await assert.rejects(f.view(),/Could not display/);
    await assert.rejects(f.print(),/Could not print/);
    assert.equal(f.actions.length,0);
  }
  for (const change of [
    f=>{f.row.proof_path+='/.pdf';},
    f=>{f.row.proof_path=f.row.proof_path.replace(f.row.id,f.row.user_id);},
    f=>{f.context.post=async()=>({signedURL:'https://example.invalid/?token=discard'});},
    f=>{const post=f.context.post; f.context.post=async(...args)=>{f.context.data=null;return post(...args);};}
  ]) {
    const f=billingFixture(t);
    change(f);
    let fetched=false;
    f.context.fetch=async()=>{fetched=true;};
    await assert.rejects(f.view(),/Could not display/);
    assert.equal(fetched,false);
    assert.equal(f.actions.filter(a=>a.preview || a.directory).length,0);
  }
});

test('Android receipt printing requires one approved owner invoice and cleans up even on cancellation',async t=>{
  const f=billingFixture(t);
  const state=new Set();
  let sheet,printed=0;
  f.context.document.createElement=()=>({remove(){sheet=null;}});
  f.context.document.body={
    append(s){sheet=s;},
    classList:{add:name=>state.add(name),remove:name=>state.delete(name)}
  };
  f.plugins.MushavoPrint.printReceipt=async()=>{
    assert.equal(sheet.innerHTML,'<main>Only one invoice</main>');
    assert.equal(sheet.className,'bl-print phone-receipt');
    assert.ok(state.has('phone-print-receipt'));
    if(++printed===2)throw Error('canceled');
  };
  await f.print();
  assert.equal(sheet,null);
  assert.equal(state.size,0);
  f.scope.w.kind='Business';
  f.context.selectedTab=()=> 'Subscription & Billing';
  await assert.rejects(f.print(),/Could not print/);
  assert.equal(sheet,null);
  assert.equal(state.size,0);
  f.row.status='In review';
  await assert.rejects(f.print(),/Could not print/);
  assert.equal(printed,2);
});
